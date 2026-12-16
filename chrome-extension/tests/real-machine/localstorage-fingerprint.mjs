/**
 * localStorage 离线指纹：**只读键名，绝不读 value**。
 *
 * ## 为什么需要它（2026-12-15 r376 取证）
 *
 * 零干扰凭据观测器盯了 200+ 轮 `items=0`。根因不是探测器坏了，而是
 * **它只读 cookie，而好几站的凭据主载体是 localStorage**：
 *
 * | 站 | 凭据载体 | cookie 里有没有 | localStorage 里有没有 |
 * |---|---|---|---|
 * | 元宝 yuanbao | `yb_token` / `yb_user_id` | ❌ 没有 | localStorage 键名（登录态在，游客态不在） |
 * | deepseek | `userToken` / `settingsJwt` | ❌ 没有 | localStorage 键名 |
 * | stepfun | `Oasis-Token` | ❌ 没有（实测 `chat.stepfun.com` 上只有 `oasis-token` 键） | localStorage 键名 |
 * | kimi | `refresh_token` | ❌ 没有 | localStorage 键名 |
 *
 * ⇒ **只读 cookie 的尺子，量不到这些站的凭据在不在**。
 * `credential-fingerprint.mjs` 的文档早就承诺了「localStorage / sessionStorage：只读**键名**」，
 * 但实现里**只有 cookie 那条路** ⇒ 承诺与实现不符。本模块补上缺的那一半。
 *
 * ## 口径（与 cookie 侧一致，且更严）
 *
 * - **只取键名**（`_https://<origin>\x00\x01<key>` 里的 `<key>`），**不取 value**。
 * - **不做登录判定**：键在 ≠ 已登录。判定仍以页面判据为准（见
 *   `login-credential-verdict.mjs` 的 `PLATFORM_INDISTINCTIVE`）。
 * - **离线读，不开浏览器** ⇒ 零干扰，不会触发站点重新签发。
 *
 * ## 实现要点（都是踩过的坑）
 *
 * 1. Chrome 的 localStorage 是 LevelDB（`Default/Local Storage/leveldb`），
 *    文件有 `.ldb`（SST）与 `.log`（WAL）。
 * 2. **SST 里的 data block 是 Snappy 压缩的** ⇒ 必须解压才能看到键名。
 *    本模块自带一个纯 JS 的 Snappy raw 解压器（不引第三方依赖）。
 * 3. **键名在解压产物里是「完整」的**（Chrome 的 localStorage 用的是
 *    `_origin\x00\x01key` 的定长分隔，不是 LevelDB 原生的前缀压缩）⇒
 *    按正则直接抽即可，**不要**做前缀累积（做了反而会截断）。
 * 4. **`.log`（WAL）里记录的是 WriteBatch**（`[type][key][value]`，type=1 是写、
 *    type=0 是删）⇒ 也能抽出键名，但**不区分增删** ⇒
 *    只把它当「曾经出现过」的补充，**当前是否存活以 `.ldb` 为准**。
 *
 * @typedef {object} StorageKeyHit
 * @property {string} origin  例如 `https://yuanbao.tencent.com`
 * @property {string} key     例如 `yb_token`
 * @property {number} valueLen  value 的**长度**（不读内容）—— 长度本身有信息量
 * @property {string[]} files  出现在哪些文件里
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * 纯 JS Snappy raw 解压器（leveldb 的 block 压缩用的就是 snappy raw format）。
 *
 * @returns {{buf: Buffer, consumed: number}|null} `consumed` = 压缩流实际占用的字节数
 *   （**不是**解压后长度 —— 用来定位文件里的块边界）。
 */
function snappyDecompress(src) {
  if (!src || src.length < 2) return null;
  let p = 0;
  // 变长长度前缀
  let len = 0;
  let shift = 0;
  for (;;) {
    if (p >= src.length) return null;
    const b = src[p++];
    len |= (b & 0x7f) << shift;
    if (!(b & 0x80)) break;
    shift += 7;
    if (shift > 28) return null;
  }
  const out = Buffer.allocUnsafe(len);
  let o = 0;
  while (p < src.length && o < len) {
    const tag = src[p++];
    const t = tag & 0x03;
    if (t === 0) {
      // literal
      let n = tag >> 2;
      let ln;
      if (n < 60) {
        ln = n + 1;
      } else {
        const nb = n - 59;
        if (p + nb > src.length) return null;
        ln = src.readUIntLE(p, nb) + 1;
        p += nb;
      }
      if (p + ln > src.length) return null;
      src.copy(out, o, p, p + ln);
      p += ln;
      o += ln;
    } else {
      let ln;
      let off;
      if (t === 1) {
        ln = 4 + ((tag >> 2) & 0x07);
        off = ((tag >> 5) << 8) | src[p];
        p += 1;
      } else if (t === 2) {
        ln = (tag >> 2) + 1;
        off = src.readUInt16LE(p);
        p += 2;
      } else {
        ln = (tag >> 2) + 1;
        off = src.readUInt32LE(p);
        p += 4;
      }
      if (off === 0 || off > o) return null;
      // 重叠拷贝要逐字节
      for (let i = 0; i < ln && o < len; i++) {
        out[o] = out[o - off];
        o++;
      }
    }
  }
  if (o !== len) return null;
  return { buf: out, consumed: p };
}

/** 读一个 varint，返回 [值, 新位置]；失败返回 null。 */
function readVarint(buf, p) {
  let r = 0;
  let shift = 0;
  for (;;) {
    if (p >= buf.length) return null;
    const b = buf[p++];
    r |= (b & 0x7f) << shift;
    if (!(b & 0x80)) break;
    shift += 7;
    if (shift > 35) return null;
  }
  return [r, p];
}

/**
 * 解析一个 leveldb data block 的 entry 序列。
 *
 * ⚠️ 只在**解压后**的块上调用。返回 `[key, value]` 列表（value 只看长度）。
 */
function parseBlockEntries(block) {
  const out = [];
  if (!block || block.length < 8) return out;
  const numRestarts = block.readUInt32LE(block.length - 4);
  if (numRestarts === 0 || numRestarts * 4 + 4 > block.length) return out;
  const restartOff = block.length - 4 - numRestarts * 4;
  if (restartOff < 0) return out;
  let p = 0;
  // ⚠️ entry 头是**三个** varint：`shared` / `non_shared` / `value_len`。
  //   漏掉 `non_shared` 会让整个解析错位（表现为「一条都解析不出来」）。
  let prevKey = Buffer.alloc(0);
  while (p < restartOff) {
    const a = readVarint(block, p);
    if (!a) break;
    const shared = a[0];
    p = a[1];
    const b = readVarint(block, p);
    if (!b) break;
    const nonShared = b[0];
    p = b[1];
    const c = readVarint(block, p);
    if (!c) break;
    const valueLen = c[0];
    p = c[1];
    if (shared > prevKey.length) break;
    if (p + nonShared + valueLen > block.length) break;
    // 前缀压缩：key = 上一条 key 的前 shared 字节 + 本条的非共享后缀
    const key = Buffer.concat([prevKey.subarray(0, shared), block.subarray(p, p + nonShared)]);
    p += nonShared;
    p += valueLen;
    prevKey = key;
    out.push([key, valueLen]);
  }
  return out;
}

/**
 * Chrome localStorage 的键：`_https://<origin>\x00\x01<key>`（也兼容 `\x00\x00`）。
 *
 * ⚠️ 键名字符类**故意放宽**：实测存在 `LOCAL_AUTH_INFO_KEY_J)`（Chrome 把 origin
 * 编码进了键名尾部）、`qw_cache_sidebar:...:first-page-top-sessions`（含冒号）、
 * `__appKit_@deepseek/chat_lastSessionValue`（含 @ 与 /）这类名字。
 * 用严格字符类会把它们整条漏掉 ⇒ 观测器就会「看不见正在用的凭据」。
 * 只排除控制字符与分隔符（\x00 / \x01 / \x02-\x1f）。
 *
 * ⚠️ **必须排除 `META:` 前缀**：SST 里还有 `META:https://<origin>` 这种
 * **站点级元数据行**（Chrome 给每个 origin 记一条），它长得像键但**不是**
 * localStorage 条目。若不排除，会把「访问过这个站」误读成「这个站存过凭据」。
 * （实测：`META:https://longcat.chat` 会让 `longcat.chat` 凭空多出一个
 *   `dfp_timestamp` 键 —— 那其实来自 `passport.meituan.com` 的邻近字节。）
 */
const KEY_RE =
  /(?<!META:)_+(https?:\/\/[^\x00\x01]{3,60})\x00[\x00\x01]([^\x00\x01\x02-\x1f]{1,120})/g;

/**
 * 从一段字节里抽 (origin, key)。
 *
 * @param {Buffer} buf
 * @param {Array<[number,number]>} [exclude] 要**排除**的字节区间（压缩块覆盖区）。
 *   落在这些区间内的匹配一律丢弃 —— 压缩流碎片里的字样不是真键。
 * @returns {Array<[string,string]>}
 */
function extractKeys(buf, exclude) {
  const out = [];
  const s = buf.toString("latin1");
  KEY_RE.lastIndex = 0;
  let m;
  while ((m = KEY_RE.exec(s))) {
    if (exclude && exclude.some(([a, b]) => m.index >= a && m.index < b)) continue;
    out.push([m[1], m[2]]);
  }
  return out;
}

/**
 * 扫一个 SST 文件（`.ldb`）：把每个 Snappy 块解压，抽键名。
 *
 * @param {string} file
 * @returns {Array<{origin:string,key:string,valueLen:number}>}
 */
function scanSst(file) {
  let data;
  try {
    data = readFileSync(file);
  } catch {
    return [];
  }
  const hits = [];
  let i = 0;
  // ★ 记录**压缩块覆盖的字节区间** —— 区间内的原始字节是压缩流碎片，
  //   直接拿它做正则匹配会产生**假阳性**（碎片里偶然出现的
  //   `_https://x\x00\x01y` 字样会被当成真键）。
  //   ⇒ 未压缩区扫描只认**不在任何压缩块内**的位置。
  const covered = [];
  while (i < data.length - 8) {
    let res = null;
    try {
      res = snappyDecompress(data.subarray(i));
    } catch {
      res = null;
    }
    if (res && res.buf.length > 16 && res.consumed < data.length - i) {
      const dec = res.buf;
      // ── 主路径：**精确 entry 框架**（零假阳性，键名完整）──
      for (const [key, valueLen] of parseBlockEntries(dec)) {
        for (const [origin, k] of extractKeys(key)) {
          hits.push({ origin, key: k, valueLen });
        }
      }
      // ⚠️ 覆盖区用**压缩流实际长度**（consumed），不是解压后长度 ——
      //   用解压长度会把后面一大片真实数据误判成「压缩块内」⇒ 漏键。
      covered.push([i, i + res.consumed]);
      i += res.consumed;
      continue;
    }
    i += 1;
  }
  // ★ **未压缩区也要扫**：SST 里有些 entry 是以「未压缩」形式直接躺在文件里的
  //   （实测 `_https://studio.stepfun.com\x00\x01_ranger-test-key` 肉眼可见）。
  //   只扫解压产物 ⇒ 这类键**整条丢失** ⇒ 观测器看不见正在用的凭据。
  //   但**必须排除压缩块覆盖的字节**（那是碎片，会假阳性）。
  for (const [origin, key] of extractKeys(data, covered)) {
    hits.push({ origin, key, valueLen: 0 });
  }
  return hits;
}

/**
 * 扫一个 WAL 文件（`.log`）：解析 WriteBatch，抽键名（只当「曾经出现过」）。
 * @param {string} file
 * @returns {Array<{origin:string,key:string,valueLen:number}>}
 */
function scanWal(file) {
  let data;
  try {
    data = readFileSync(file);
  } catch {
    return [];
  }
  const hits = [];
  let p = 0;
  while (p + 7 <= data.length) {
    const len = data.readUInt16LE(p + 4);
    if (len === 0 || p + 7 + len > data.length) break;
    const type = data[p + 6];
    const payload = data.subarray(p + 7, p + 7 + len);
    p += 7 + len;
    if (type !== 1) continue; // 只认 FULL record
    // WriteBatch: [seq(8)][count(4)][entries]
    if (payload.length < 12) continue;
    const count = payload.readUInt32LE(8);
    let q = 12;
    for (let i = 0; i < count && q < payload.length; i++) {
      const etype = payload[q++];
      const kl = readVarint(payload, q);
      if (!kl) break;
      q = kl[1];
      const key = payload.subarray(q, q + kl[0]);
      q += kl[0];
      let valueLen = 0;
      if (etype === 1) {
        const vl = readVarint(payload, q);
        if (!vl) break;
        q = vl[1];
        valueLen = vl[0];
        q += vl[0];
      } else if (etype !== 0) {
        break;
      }
      for (const [origin, key2] of extractKeys(key)) {
        hits.push({ origin, key: key2, valueLen });
      }
    }
  }
  return hits;
}

/**
 * 读一个 profile 的 localStorage **键名**指纹。
 *
 * @param {string} profilePath profile 根目录（含 `Default/`）
 * @returns {{ok:boolean, reason?:string, keys?:Array<{origin:string,key:string,valueLen:number,files:string[]}>, origins?:object, total?:number}}
 */
export function readLocalStorageKeyFingerprint(profilePath) {
  const dir = join(profilePath, "Default", "Local Storage", "leveldb");
  let names;
  try {
    names = readdirSync(dir);
  } catch (e) {
    return { ok: false, reason: `读不到 ${dir}: ${e.message}` };
  }
  const map = new Map(); // "origin|key" -> {origin,key,valueLen,files:Set}
  for (const name of names) {
    const file = join(dir, name);
    let st;
    try {
      st = statSync(file);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    let hits = [];
    if (name.endsWith(".ldb")) hits = scanSst(file);
    else if (name.endsWith(".log")) hits = scanWal(file);
    for (const h of hits) {
      const key = `${h.origin}|${h.key}`;
      if (!map.has(key)) {
        map.set(key, { origin: h.origin, key: h.key, valueLen: h.valueLen, files: new Set() });
      }
      const rec = map.get(key);
      rec.files.add(name);
      if (h.valueLen > rec.valueLen) rec.valueLen = h.valueLen;
    }
  }
  const keys = [...map.values()].map((r) => ({ ...r, files: [...r.files] }));
  const origins = {};
  for (const k of keys) {
    (origins[k.origin] ||= []).push(k.key);
  }
  for (const o of Object.keys(origins)) origins[o].sort();
  return { ok: true, keys, origins, total: keys.length };
}
