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

/**
 * `phaseS` / `toEndS` 各自量的是什么——**写进证据**，不只写在注释里。
 *
 * 存在的理由（2026-11-21 第七轮，见台账 N71）：
 * 报告里把 `phaseS` 写成「打开页面后 N 秒」，而它算的是「距 `acquire`」。
 * 一个名字读错一次，就把「页面开了多久」说成了「站点多久换一次票」，
 * 而这两件事的处置正好相反（一个该调采样、一个该改关闭流程）。
 *
 * ⇒ 让每条证据自带口径字段：读数据的人不用去翻实现。
 */
export const PHASE_FROM = "acquire";
export const TO_END_FROM = "release";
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
 * 把 `acquire` / `release` / `stolen` 事件配对成**会话区间**。
 *
 * ## 为什么必须有「区间」这个概念（2026-11-21 加）
 *
 * ⚠️ ★★★ 原来的关联器只找 `acquire` 这一个**瞬间**（±120s 窗口）
 *   ⇒ ⇒ **看不见「cookie 是在一个会话开着的时候被写的」**。
 *
 *   实测踩到：chatglm 的两条 token 在 `07:10:28.668Z` 被重写，
 *   而那个会话是 `07:07:16.183Z` acquire、`07:10:33.717Z` release（**197 秒**）
 *   ⇒ 写入点落在**会话内的第 192 秒**。
 *   但 acquire 距写入 **192.5 秒 > 120 秒窗口** ⇒ 旧关联器算出 `candidates: []`
 *   ⇒ 判定器只能看到一个「晚 39 秒」的事件 ⇒ 误判成「因果倒置」。
 *
 *   ⇒ 真实情况不是「我们没到场」，而是「**我们一直在场**」。
 *   会话是有**长度**的，用「瞬间」去对账，长会话里的写入天然对不上。
 *
 * ## 为什么「没配对到 release 的会话」要单独标成 `closed: false`
 *
 * 实测有 4 个会话（pid 29549 / 78792 / 92739 / 42334）**从 acquire 之后再没有 release**
 * （日志里出现 `stolen` = 锁被抢，说明持有者没释放）。
 * ⇒ 如果把它们也当「覆盖」，那么**当天之后的所有写入都会被它们「解释」掉**
 *   ⇒ 区间模型退化成「什么都对得上」⇒ 比没有模型更糟。
 * ⇒ ⇒ 所以只有 **`closed: true`** 的会话能当证据；
 *   未关闭的单独计数（`pseudoCoverage`）作为**数据质量信号**暴露出来。
 *
 * @param {object[]} events - profile 事件日志
 * @returns {Array<{pid:number, purpose:string, from:number, fromAt:string,
 *   to:number|null, toAt:string|null, closed:boolean, stolen:boolean}>}
 */
export function buildSessions(events = []) {
  // ⚠️ 默认参数只管 `undefined`，**不管 `null`** ——
  //   `correlateWithEvents(changes, null)` 是真实调用（测试钉着「没有 events 也不会崩」）。
  const list = Array.isArray(events) ? events : [];
  const open = new Map();
  const sessions = [];
  for (const e of list) {
    const t = e?.at ? Date.parse(e.at) : NaN;
    if (!Number.isFinite(t)) continue;
    if (e.event === "acquire") {
      open.set(e.pid, {
        pid: e.pid,
        purpose: e.purpose || "",
        from: t,
        fromAt: e.at,
        to: null,
        toAt: null,
        closed: false,
        stolen: false,
      });
    } else if (e.event === "release" || e.event === "stolen") {
      // ★★★ 2026-11-21 修：`stolen` 的 `pid` 是**小偷**，不是受害者。
      //
      // ⚠️ 实测踩到：日志里 11 条 `stolen` 全部形如
      //     { pid: 30064, previousPid: 29549, event: "stolen", why: "持有进程已不存在" }
      //   即 **pid = 抢到锁的人**，`previousPid` = **被抢的人**。
      //
      //   而旧实现按 `e.pid` 去配对 ⇒
      //     ① 受害者的会话**永远关不上**（看起来像「泄漏」）
      //     ② 小偷的 `stolen` 事件**配不到自己的 acquire** ⇒ 被 `continue` 丢掉
      //     ③ 小偷之后的 `release` 也没有 acquire 可配 ⇒ 也丢掉
      //   ⇒ ⇒ **11 条 stolen 一条都没被用上**，所有 stolen 之后的会话在模型里都是隐身的。
      //
      //   ⇒ 正确语义：**关掉 `previousPid` 的会话，然后给小偷开一个新会话**
      //     （小偷在这一刻确实拿到了锁 —— 这是同一次事件里的两件事）。
      const victimPid = e.event === "stolen" ? (e.previousPid ?? e.pid) : e.pid;
      const s = open.get(victimPid);
      if (s) {
        s.to = t;
        s.toAt = e.at;
        s.closed = true;
        s.stolen = e.event === "stolen";
        sessions.push(s);
        open.delete(victimPid);
      }
      // 小偷从这一刻开始持锁 ⇒ 开新会话（若它本来就在持锁，保留更早的那个）
      if (e.event === "stolen" && victimPid !== e.pid && !open.has(e.pid)) {
        open.set(e.pid, {
          pid: e.pid,
          purpose: e.purpose || "",
          from: t,
          fromAt: e.at,
          to: null,
          toAt: null,
          closed: false,
          stolen: false,
        });
      }
    }
  }
  // 剩下的 = 从未 release 的会话（锁泄漏）
  for (const s of open.values()) sessions.push(s);
  return sessions;
}

/**
 * 给每条变化算「它是否落在某个会话区间内」。
 *
 * @param {object} ch - 一条变化
 * @param {Array<object>} sessions - `buildSessions` 的输出
 * @returns {{coverage: object|null, pseudoCoverage: number}}
 */
function coverageOf(ch, sessions) {
  const t = ch.to ? Date.parse(ch.to) : NaN;
  if (!Number.isFinite(t)) return { coverage: null, pseudoCoverage: 0 };
  // 只认**已关闭**的会话；多个命中时取**最短**的那个（最贴近、最不容易是背景长会话）
  const covering = sessions
    .filter((s) => s.closed && t >= s.from && t <= s.to)
    .sort((a, b) => a.to - a.from - (b.to - b.from));
  const pseudo = sessions.filter((s) => !s.closed && t >= s.from);
  if (!covering.length) return { coverage: null, pseudoCoverage: pseudo.length };
  const s = covering[0];
  return {
    coverage: {
      pid: s.pid,
      purpose: s.purpose,
      fromAt: s.fromAt,
      toAt: s.toAt,
      sessionS: Math.round((s.to - s.from) / 1000),
      /**
       * 写入发生在会话内第几秒。
       *
       * ⚠️ **起算点是 `acquire`（进程拿到 profile 锁），不是「页面打开」。**
       * 这两件事可以差很远：`browser-attach` 接的是**已经开着**的浏览器，
       * 页面早在 acquire 之前就加载完了。把 `phaseS` 读成「距开页」，
       * 就会把「页面开了多久」当成「站点多久换一次票」——那是口径错。
       *
       * ⇒ 口径写进数据（`phaseFrom`），不靠注释提醒人。
       */
      phaseS: Math.round((t - s.from) / 1000),
      phaseFrom: PHASE_FROM,
      /**
       * 写入点距**会话结束**还有几秒（2026-11-21 加）。
       *
       * ## 它回答的是「换票的锚点在哪一头」
       *
       * 同一个现象有两种完全不同的解释：
       * - **锚在开头**（开页后按时间推进）⇒ `phaseS` 稳定、`toEndS` 随会话长度变化
       * - **锚在结尾**（关闭前的收尾动作触发）⇒ `toEndS` 稳定、`phaseS` 随会话长度变化
       *
       * ⚠️ **2026-11-21 第七轮：本注释原先写的「实测 ⇒ 锚点在尾段」已作废。**
       * 作废理由有两条，都必须一起读：
       * ① 那次统计里的多数条目**没有会话覆盖**（16 轮里 15 条 `rewritten` 只有 1 条有覆盖）；
       * ② 即便有覆盖，`phaseS` 与「距开页」也不是同一个量。
       * 现行结论：改写发生在**页面加载/attach 之后的最初几秒**，由站点自己的首批请求带出；
       * 一个什么都不做的会话 4–6 分钟内不会自己换票。
       */
      toEndS: Math.round((s.to - t) / 1000),
      toEndFrom: TO_END_FROM,
    },
    pseudoCoverage: pseudo.length,
  };
}

/**
 * 把「cookie 的变化时刻」与「谁开过 profile」对齐。
 *
 * ## 两条腿（2026-11-21 起）
 *
 * ① **区间覆盖**（`coverage`）：写入落在某个**已关闭**会话的区间内 ⇒ 最硬的证据。
 * ② **近邻事件**（`candidates`）：±`windowMs` 内的 `acquire`/`stolen` 瞬间 ⇒ 兜底。
 *
 * ⚠️ 为什么保留 ②：短会话/瞬时操作（例如直接清 cookie）可能没有区间可言；
 *   而且**历史数据**里没有 ① 这一栏，保留 ② 才不至于让旧回执失去意义。
 *
 * @param {Array<object>} changes - `diffCookieMeta` 的输出
 * @param {object[]} events - profile 事件日志
 * @param {number} [windowMs=120000]
 * @returns {Array<object>}
 */
export function correlateWithEvents(changes = [], events = [], windowMs = 120_000) {
  const sessions = buildSessions(events);
  const out = [];
  for (const ch of changes) {
    const t = ch.to ? new Date(ch.to).getTime() : null;
    if (t === null || Number.isNaN(t)) continue;
    const near = events
      .filter((e) => e.event === "acquire" || e.event === "stolen")
      .map((e) => ({ ...e, deltaMs: Math.abs(new Date(e.at).getTime() - t) }))
      .filter((e) => e.deltaMs <= windowMs)
      .sort((a, b) => a.deltaMs - b.deltaMs);
    const { coverage, pseudoCoverage } = coverageOf(ch, sessions);
    out.push({ ...ch, candidates: near, coverage, pseudoCoverage });
  }
  return out;
}

/**
 * 给**已落盘的历史轮次**补算「会话区间覆盖」（只读推导，不回写证据文件）。
 *
 * ## 为什么是「读时推导」而不是「重写 jsonl」
 *
 * 那 15 轮是在**区间模型存在之前**写的，里面没有 `coverage` 字段。
 * 事件日志是**累积**的（当天 218 条），所以覆盖关系**可以事后算出来**
 * ⇒ 但**不能把推导结果写回证据文件** —— 证据是「当时看到了什么」，
 * 补算只是「现在怎么解读」。
 *
 * ⇒ ⇒ 本函数返回**新的** rounds 数组，原文件一个字节都不动。
 *
 * @param {Array<object>} rounds
 * @param {object[]} events
 * @returns {Array<object>}
 */
export function attachSessionCoverage(rounds = [], events = []) {
  const sessions = buildSessions(events);
  return rounds.map((r) => {
    if (!r || !Array.isArray(r.correlated)) return r;
    const correlated = r.correlated.map((c) => {
      if (c.coverage !== undefined) return c; // 新数据已经有了
      const { coverage, pseudoCoverage } = coverageOf(c, sessions);
      return { ...c, coverage, pseudoCoverage };
    });
    return { ...r, correlated };
  });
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
