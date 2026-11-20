/**
 * **零干扰**的 token 观测器（不打开浏览器）
 *
 * ## 为什么必须是「零干扰」
 *
 * 2026-11-20 的决定性证据：
 *
 * ```
 * chatglm_token 的 iat（**站点签发** token 的时刻）= 2026-11-20T10:15:46.000Z
 * cookie 库的 creation_utc（**写入** cookie 的时刻）= 2026-11-20T10:15:46.973Z
 * ⇒ 相差 973 毫秒
 * ```
 *
 * ⇒ **打开页面这个动作本身**就会让站点重新签发并写下游客版 token。
 *
 * ⇒ 那么用「打开浏览器读 token」来观测 = **观测行为改变了被观测的状态** ⇒
 *   观测到的"变成游客版"可能**正是观测自己造成的** ⇒ **结论不可信**。
 *
 * ⇒ 所以本模块**只读 cookie 库的元数据**（不碰浏览器）：
 *   `creation_utc` / `expires_utc` / `is_persistent` / `length(encrypted_value)`
 *
 * ## 读元数据够不够
 *
 * 够。**不需要 token 的载荷**：
 * - `creation_utc` 变了 ⇒ 这条 cookie **被重新写入了**（重建/覆盖）；
 * - `expires_utc` 变了 ⇒ 它**被重新签发**了（换了一张新票）。
 *
 * ⇒ 这两个信号合起来，能回答 N71⑥ 的核心问题：
 *   「cookie 库什么时候被改了」+（由 N71① 的事件日志）「那时候谁开过 profile」。
 *
 * ## 零干扰的具体保证
 *
 * ① **不开浏览器** —— 不触发页面加载 ⇒ 不触发站点重签。
 * ② **不写 cookie 库** —— 只把 `Default/Cookies` **复制**到临时文件再读
 *    （与 `credential-fingerprint.mjs` 同一手法）⇒ 连 sqlite 的并发读锁都不碰。
 * ③ **不读 value** —— 只读元数据 ⇒ 不解密、不碰凭据内容。
 *
 * ⚠️ 唯一的"副作用"是**读磁盘**：这也让观测与被观测**完全解耦**。
 *
 * ## 用法
 *
 * ```bash
 * node tests/real-machine/token-watch-offline.mjs --interval 5   # 5 分钟一次
 * node tests/real-machine/token-watch-offline.mjs --once
 * ```
 */

import { readCookieFingerprint } from "./credential-fingerprint.mjs";
import { ALL_CREDENTIALS } from "./login-credential-verdict.mjs";
import { readProfileEvents } from "./profile-lock.mjs";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const OUT_DIR = `${REPO_ROOT}collaboration/results/real-machine-runs/evidence`;
const DEFAULT_PROFILE =
  process.env.PROFILE || `${process.env.HOME}/Library/Application Support/rm-qianwen-l2-profile`;

const argv = process.argv.slice(2);
const argOf = (name, dflt) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.split("=")[1];
  const i = argv.indexOf(`--${name}`);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--")) return argv[i + 1];
  return dflt;
};
const ONCE = argv.includes("--once");
const INTERVAL_MIN = Number(argOf("interval", 5));
const PROFILE = argOf("profile", DEFAULT_PROFILE);

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

/**
 * 读一份 cookie 库的**元数据指纹**（不含 value）。
 *
 * @param {string} profilePath
 * @returns {{ok: boolean, reason?: string, items?: object[]}}
 */
export function readCookieMetaFingerprint(profilePath) {
  const fp = readCookieFingerprint(profilePath);
  if (!fp.ok) return { ok: false, reason: fp.reason };

  // ⚠️ 只保留**关键凭据**的元数据 —— 其余 cookie 与本观测无关，
  //   记进来只会把文件撑大、也会让人误读成"别的 cookie 也在动"。
  const items = fp.cookies
    .filter((c) => c.name && KEY_META_NAMES.has(c.name))
    .map((c) => ({
      host: c.host,
      name: c.name,
      createdAt: c.createdAt,
      expiresAt: c.expiresAt,
      persistent: c.persistent,
      // 密文长度：变了 ⇒ 载荷变了（换了一张新票），但**不记录内容**
      encLen: c.encryptedLen,
    }))
    .sort((a, b) => `${a.host}|${a.name}`.localeCompare(`${b.host}|${b.name}`));

  return { ok: true, items };
}

/**
 * 值得观测的 cookie 名。
 *
 * ⚠️ **只此一份** —— 与 `login-credential-verdict.mjs` 的 `ALL_CREDENTIALS` 同源，
 *   别处自己抄会漂移（台账里这类病犯过好几次）。
 */
const KEY_META_NAMES = new Set(ALL_CREDENTIALS);

/**
 * 对比两次采样，找出**变化点**。
 *
 * @param {object[]} before
 * @param {object[]} after
 * @returns {Array<object>}
 */
export function diffCookieMeta(before = [], after = []) {
  const key = (x) => `${x.host}|${x.name}`;
  const beforeMap = new Map(before.map((x) => [key(x), x]));
  const afterMap = new Map(after.map((x) => [key(x), x]));
  const changes = [];

  for (const [k, a] of afterMap) {
    const b = beforeMap.get(k);
    if (!b) {
      changes.push({ kind: "appeared", host: a.host, name: a.name, after: a });
      continue;
    }
    if (b.createdAt !== a.createdAt) {
      changes.push({
        kind: "rewritten",
        host: a.host,
        name: a.name,
        from: b.createdAt,
        to: a.createdAt,
        detail: "creation_utc 变了 ⇒ 这条 cookie 被重新写入（重建或覆盖）",
      });
    }
    if (b.expiresAt !== a.expiresAt) {
      changes.push({
        kind: "reissued",
        host: a.host,
        name: a.name,
        from: b.expiresAt,
        to: a.expiresAt,
        detail: "expires_utc 变了 ⇒ 它被**重新签发**了（换了一张新票）",
      });
    }
  }
  for (const [k, b] of beforeMap) {
    if (!afterMap.has(k)) {
      changes.push({
        kind: "vanished",
        host: b.host,
        name: b.name,
        before: b,
        detail: "这条 cookie 不见了（被删或被登出清掉）",
      });
    }
  }
  return changes;
}

/**
 * 把「cookie 的变化时刻」与「谁开过 profile」对齐。
 *
 * @param {Array<object>} changes - `diffCookieMeta` 的输出
 * @param {object[]} events - profile 事件日志
 * @param {number} [windowMs=120000]
 * @returns {Array<object>}
 */
export function correlateWithEvents(changes = [], events = [], windowMs = 120_000) {
  const out = [];
  for (const ch of changes) {
    const t = ch.to ? new Date(ch.to).getTime() : null;
    if (t === null || Number.isNaN(t)) continue;
    const near = events
      .filter((e) => e.event === "acquire" || e.event === "stolen")
      .map((e) => ({ ...e, deltaMs: Math.abs(new Date(e.at).getTime() - t) }))
      .filter((e) => e.deltaMs <= windowMs)
      .sort((a, b) => a.deltaMs - b.deltaMs);
    out.push({ ...ch, candidates: near });
  }
  return out;
}

/**
 * 读**上一次**落盘的采样（用于对比）。
 *
 * ⚠️ 2026-11-20 实测踩到：观测器是**跨进程**跑的（automation 每次起一个新进程）
 *   ⇒ 若把「上一次」只放在内存里，**每次都是首轮** ⇒ **永远检测不到变化**。
 *
 * ⇒ 「上一次」必须从**磁盘**读。
 *
 * @param {string} outFile
 * @returns {object[]|null}
 */
/**
 * 数一数这个文件里已经有多少轮（用于跨进程续编号）。
 *
 * @param {string} outFile
 * @returns {number}
 */
export function countSamples(outFile) {
  try {
    return readFileSync(outFile, "utf8").split("\n").filter(Boolean).length;
  } catch {
    return 0;
  }
}

export function readLastSample(outFile) {
  try {
    const lines = readFileSync(outFile, "utf8").split("\n").filter(Boolean);
    // ⚠️ 2026-11-20 实测踩到：**最后一行可能是半行**（进程被 kill 时）⇒
    //   直接 `JSON.parse(lines.at(-1))` 会抛错 ⇒ 整个 catch ⇒ 返回 null
    //   ⇒ **观测直接失效**（连"没有变化"都报不出来）。
    //
    // ⇒ 从后往前找**第一个能解析的行**。
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const row = JSON.parse(lines[i]);
        if (Array.isArray(row.items)) return row.items;
      } catch {
        // 半行 ⇒ 跳过，继续往前找
      }
    }
    return null;
  } catch {
    return null;
  }
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  // ⚠️ 跨天要能续上（实测：UTC 日期比本地日期慢 8 小时 ⇒ 本地 11-21 凌晨
  //   仍会写进「11-20」那个文件；一旦跨过 UTC 午夜就会**换成新文件**，
  //   而新文件里没有上次的采样 ⇒ 第一轮必然「无变化」⇒ **漏掉那一段的变化**）。
  //
  // ⇒ 固定用一个文件（`token-watch-offline.jsonl`），跨天也续得上。
  //   历史按 `at` 字段自带日期，查询时自己按天筛。
  const outFile = join(OUT_DIR, "token-watch-offline.jsonl");

  // ★ 上一次采样从**磁盘**读（跨进程 ⇒ 内存里的 prev 不可用）
  let prev = readLastSample(outFile);
  // 轮次编号也从磁盘续（跨进程 ⇒ 内存里的计数也不可靠）
  let round = countSamples(outFile);
  for (;; round++) {
    const sample = readCookieMetaFingerprint(PROFILE);
    const at = new Date().toISOString();

    if (!sample.ok) {
      log(`⚠️ ${round + 1} 轮读不到 cookie 库：${sample.reason}`);
    } else {
      const changes = prev ? diffCookieMeta(prev, sample.items) : [];
      const events = readProfileEvents(PROFILE);
      const correlated = correlateWithEvents(changes, events);

      const row = {
        at,
        round: round + 1,
        mode: "offline-metadata",
        items: sample.items,
        changes,
        correlated,
        events: events.length,
      };
      appendFileSync(outFile, JSON.stringify(row) + "\n", "utf8");

      if (changes.length) {
        log(`🚨 ${changes.length} 处变化：`);
        for (const c of changes) {
          log(`   ${c.kind} ${c.host} ${c.name} ${c.from || ""} → ${c.to || ""}`);
          for (const cand of c.candidates || []) {
            log(`      ↳ 相隔 ${cand.deltaMs}ms 有 pid ${cand.pid}（${cand.purpose}）开过 profile`);
          }
        }
      } else {
        log(`第 ${round} 轮：无变化（${sample.items.length} 条关键凭据）`);
      }
      prev = sample.items;
    }

    if (ONCE) break;
    await new Promise((r) => setTimeout(r, INTERVAL_MIN * 60 * 1000));
  }
  log("观测记录写入:", outFile);
}

// 只有直接运行时才开跑 —— 被 import 时绝不能启动循环。
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().catch((e) => {
    console.error("失败:", e.message);
    process.exit(1);
  });
}
