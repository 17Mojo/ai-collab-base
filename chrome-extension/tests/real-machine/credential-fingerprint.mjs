/**
 * 凭据指纹：只读，不碰任何 value。
 *
 * ## 为什么需要
 * 掉登录时最耗时间的不是"发现掉了"，而是"判断掉的是凭据还是别的"。
 * 2026-11-19 那次就是因为没有指纹，只能靠人翻 sqlite，才把两个多小时花在
 * 错误的方向上（怀疑 TTL、怀疑服务商）。
 *
 * ## 口径
 * - cookie：只读 **name / domain / 创建时刻 / 是否持久 / 到期时刻**，**绝不读 value**。
 * - localStorage / sessionStorage：只读 **键名**。
 * - 判据型：`chatglm_token` 的 JWT payload 里 `is_guest`（只解 base64，不验签）、
 *   `BDUSS` 在不在、`Oasis-Token` / `hy_token` 在不在。
 *
 * 这些都是「不点登录、不发包、不输入」的只读动作，可以在任何时候安全跑。
 */

import { ALL_CREDENTIALS } from "./login-credential-verdict.mjs";
import { readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_PROFILE =
  process.env.PROFILE || `${homedir()}/Library/Application Support/rm-qianwen-l2-profile`;

/** 值得单独点名的凭据 cookie。 */
/**
 * 值得单独点名的凭据 cookie。
 *
 * ⚠️ 2026-11-20：**这份清单原来在这里自己抄了一份**，而
 *   `login-credential-verdict.mjs` 又有 `PLATFORM_CREDENTIALS`、
 *   `token-watch.mjs` 又有 `RELEVANT` ⇒ **三份清单互相漂移**
 *   （token-watch 的 yiyan 少了 `hy_token`；这里多了 `chatglm_user_id`/`hy_user`）。
 *
 * ⇒ 统一到 `login-credential-verdict.mjs` 的 `ALL_CREDENTIALS`，
 *   并且**把这里原有的三个额外名字并进去**（它们也是真凭据）。
 *
 * ⚠️ 依赖方向注意：`login-credential-verdict.mjs` **不**依赖本模块
 *   （否则成环）⇒ 由本模块单向 import 它。
 */
export const KEY_COOKIES = ALL_CREDENTIALS;

/** 只读解码 JWT payload（base64，不验签——我们要的是 `is_guest` 这个事实，不是真伪）。 */
export function decodeJwtPayload(token) {
  try {
    const part = String(token).split(".")[1];
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(Buffer.from(b64, "base64").toString("utf8"));
  } catch {
    return null;
  }
}

/**
 * 从 cookie 库里读指纹（不启动浏览器，纯读文件）。
 * @param {string} [profile]
 * @returns {{ok:boolean, reason?:string, cookies?:Array, byName?:object}}
 */
export function readCookieFingerprint(profile = DEFAULT_PROFILE) {
  const db = join(profile, "Default", "Cookies");
  let raw;
  try {
    raw = readFileSync(db);
  } catch (e) {
    return { ok: false, reason: `读不到 ${db}: ${e.message}` };
  }
  // sqlite 不能直接读已落盘的文件内容；借 python3 的 sqlite3 模块做只读查询。
  const tmp = `/tmp/ck-fingerprint-${process.pid}.db`;
  try {
    writeFileSync(tmp, raw);
    const out = execFileSync(
      "python3",
      [
        "-c",
        `import sqlite3,json,sys
con=sqlite3.connect(sys.argv[1])
rows=con.execute("select host_key,name,creation_utc,expires_utc,is_persistent,length(encrypted_value),is_httponly from cookies").fetchall()
print(json.dumps(rows))`,
        tmp,
      ],
      { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
    );
    const rows = JSON.parse(out);
    const toTime = (us) => {
      if (!us) return null;
      return new Date(Date.UTC(1601, 0, 1) + us / 1000).toISOString();
    };
    const cookies = rows.map(([host, name, creation, expires, persistent, encLen, httpOnly]) => ({
      host,
      name,
      createdAt: toTime(creation),
      expiresAt: toTime(expires),
      persistent: persistent === 1,
      encryptedLen: encLen,
      // ★ HttpOnly 的 cookie 在页面里 document.cookie **读不到**（N148 补）。
      //   不带这一个字段，`credentialLive.present: []` 就会被读成「凭据不在」，
      //   而真相可能是「在，但页面看不见」。
      httpOnly: httpOnly === 1,
    }));
    const byName = {};
    for (const c of cookies) {
      if (!KEY_COOKIES.includes(c.name)) continue;
      (byName[c.name] ||= []).push(c);
    }
    return { ok: true, cookies, byName, total: cookies.length };
  } catch (e) {
    return { ok: false, reason: `解析 cookie 库失败: ${e.message}` };
  } finally {
    try {
      unlinkSync(tmp);
    } catch {}
  }
}

/**
 * 把指纹压成一行能读懂的话，直接进回执。
 * @param {string} [profile]
 */
export function credentialFingerprintLine(profile = DEFAULT_PROFILE) {
  const fp = readCookieFingerprint(profile);
  if (!fp.ok) return `凭据指纹: 读取失败（${fp.reason}）`;
  const present = Object.entries(fp.byName)
    .map(([n, list]) => `${n}×${list.length}`)
    .sort();
  const sessionCount = fp.cookies.filter((c) => !c.persistent).length;
  return (
    `凭据指纹: 共 ${fp.total} 条 cookie（会话型 ${sessionCount}）｜` +
    (present.length ? present.join(" ") : "关键凭据 0 条")
  );
}


/**
 * **结构化**的凭据指纹 —— 直接进回执（N71 ②）。
 *
 * ## 为什么不能只有那一行文本
 *
 * `credentialFingerprintLine()` 是给人看的；回执是给**机器**和**事后追溯**用的。
 * 掉登录时最耗时间的不是「发现掉了」，而是「判断掉的是凭据还是别的」
 * —— 这需要能**回查**的结构化事实。
 *
 * ## 这份指纹要能回答三个问题
 *
 * 1. **凭据在不在？** ⇒ `byName`（各关键 cookie 的条数）+ `byHost`（各域的条数）
 * 2. **凭据是不是被**整体重写**过？** ⇒ `createdAt`（罐级重写的证据就在这里：
 *    N71 测到 chatglm.cn / .baidu.com / .www.kimi.com / chat.deepseek.com
 *    在**同一瞬间**重建）
 * 3. **凭据还在有效期内？** ⇒ `expiresAt` + `persistent`
 *
 * ⚠️ **绝不读 value** —— 这是本模块的硬红线（见文件头）。
 *   `is_guest` 那类字段**必须**由浏览器里的 `document.cookie` 读
 *   （cookie 非 HttpOnly 时页面 JS 能读到），静态读库拿不到。
 *
 * @param {string} [profile]
 * @returns {object}
 */
export function credentialFingerprint(profile = DEFAULT_PROFILE) {
  const fp = readCookieFingerprint(profile);
  if (!fp.ok) {
    return { ok: false, reason: fp.reason };
  }

  // 按域统计（掉登录时「哪一域的凭据少了」一眼可见）
  const byHost = {};
  for (const c of fp.cookies) {
    byHost[c.host] = (byHost[c.host] || 0) + 1;
  }

  // 关键凭据：条数 + 创建时刻 + 到期时刻 + 是否持久
  const byName = {};
  for (const [name, list] of Object.entries(fp.byName)) {
    byName[name] = {
      count: list.length,
      // ⚠️ 创建时刻是「罐级重写」的证据 —— 各域同时重建 ⇒ 有人重写了整罐
      createdAt: list.map((c) => c.createdAt).sort(),
      expiresAt: list.map((c) => c.expiresAt).sort(),
      persistent: list.every((c) => c.persistent),
      // ★ HttpOnly 的 cookie 页面 `document.cookie` 读不到（N148）。
      //   记条数而不是布尔：同一名字可能在不同域上有的 HttpOnly、有的不是
      //   （实测 BDUSS：.baidu.com/.yoojia.com 是，.apollo.auto 不是）。
      httpOnlyCount: list.filter((c) => c.httpOnly === true).length,
    };
  }

  // 「各域凭据是不是同一瞬间重建」—— 这正是 N71 第 3 条的判据
  const credHosts = [...new Set(fp.cookies.map((c) => c.host))];
  const credCreated = credHosts
    .flatMap((h) => fp.cookies.filter((c) => c.host === h).map((c) => c.createdAt))
    .filter(Boolean)
    .sort();
  const spanMs =
    credCreated.length >= 2
      ? new Date(credCreated[credCreated.length - 1]) - new Date(credCreated[0])
      : null;

  return {
    ok: true,
    total: fp.total,
    sessionCount: fp.cookies.filter((c) => !c.persistent).length,
    byHost,
    byName,
    // 同一瞬间重建 ⇒ 整罐被重写（不是各自过期）
    credHosts,
    credCreatedSpanMs: spanMs,
    bulkRewriteSuspected: spanMs !== null && spanMs < 60_000,
    note: "只读 name/domain/时刻，**绝不读 value**；is_guest 需浏览器内读 document.cookie",
  };
}
