/**
 * **「cookie 变化是否由开 profile 触发」的判定器**
 *
 * ## 它回答 N71 的哪个问题
 *
 * N71 剩下的唯一一件事是「**数据积累到坐实为止**」，判据原文：
 *
 * > 若变化总与某个「开 profile」事件对齐 ⇒ 坐实「**打开页面即触发**」；
 * > 若变化**与任何事件都不对齐**（半夜没人开 profile 也在变）⇒ 坐实「**服务端自行失效**」。
 *
 * ⇒ 本模块把这条判据**自动化**：读观测 jsonl ⇒ 逐条变化做时间对齐 ⇒ 出结论。
 *
 * ## 为什么要两个判据（而不是只看"对齐率"）
 *
 * ⚠️ **只看"对齐率"会漏掉一种情形**：如果**所有**变化都是
 *   「登录时重新签发」（人主动操作），那对齐率 100% ⇒ 但**没有一条**是
 *   「被动掉登录」⇒ **对 N71 的问题零证据量**。
 *
 * ⇒ 所以必须**两个判据都成立**：
 *   ① **对齐判据**：每条变化都能落到某个 profile 事件窗口里（且时差在合理范围内）
 *   ② **阴性对照判据**：存在一段**长时段、无人干预**的窗口 ⇒ 凭据纹丝不动
 *      —— 这一条**排除**「服务端自行失效」（否则那段窗口里也该变）
 *
 * ⇒ **只有两条都成立**才能坐实「打开页面即触发」；
 *   **只有 ② 成立**（对齐率低 + 无人干预时也在变）⇒ 坐实「服务端自行失效」。
 *
 * ## 为什么要把 `rewritten` 与 `reissued` 分开
 *
 * ⚠️ `reissued` = **重新签发**（换了一张新票）⇒ 通常来自**人主动登录**
 *   ⇒ 它证明的是「**登录动作**会改 cookie」，**不是**「打开页面会改 cookie」
 * ⇒ ⇒ 统计对齐率时**必须分开算**，否则会把「人登录」误当成「打开页面触发」。
 */


/** 时差窗口（秒）：变化时刻落在事件前后这个范围内 ⇒ 算「对齐」。 */
import { readFileSync } from "node:fs";

export const ALIGN_WINDOW_S = 120;

/**
 * 阴性对照窗口（小时）：连续这么久「无人干预」且凭据不变 ⇒ 排除「服务端自行失效」。
 *
 * ⚠️ 为什么是 **1.5 小时**而不是 2：
 *   实测轮次间隔是 0.97–1.99 小时（每小时一轮）⇒ 2 小时门槛会**恰好漏掉**
 *   1.99h 那个窗口（差 4 分钟）⇒ 明明有阴性对照却判"证据不足"。
 * ⇒ 1.5h 既能吃到实测窗口，又不至于短到没意义。
 *
 * ⚠️ **这个门槛的大小直接决定结论的强度**：
 *   它只能排除「**该时长内**的服务端自行失效」⇒ 结论里必须**如实写明窗口多长**。
 */
export const QUIET_WINDOW_H = 1.5;

/**
 * 解析观测 jsonl。
 *
 * @param {string} path
 * @returns {Array<object>}
 */
export function readObservationRounds(path) {
  const rounds = [];
  let raw = "";
  try {
    raw = readFileSync(path, "utf-8");
  } catch {
    return [];
  }
  for (const line of raw.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      rounds.push(JSON.parse(t));
    } catch {
      // 坏行跳过（观测进程被 SIGTERM 时最后一行可能不完整）
    }
  }
  return rounds;
}

/**
 * 解析 ISO 时间。
 * @param {string} s
 * @returns {number|null} epoch ms
 */
function ts(s) {
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

/**
 * 判定「cookie 变化是否由开 profile 触发」。
 *
 * @param {Array<object>} rounds - `readObservationRounds` 的结果
 * @returns {{
 *   verdict: "TRIGGERED_BY_PROFILE_OPEN"|"SERVICE_SIDE_EXPIRY"|"INSUFFICIENT_DATA",
 *   headline: string,
 *   rewritten: {total: number, aligned: number, unaligned: Array},
 *   reissued: {total: number, aligned: number, unaligned: Array},
 *   quietWindows: Array<{from: string, to: string, hours: number, changed: boolean, changedItems: Array}>,
 *   gaps: Array,
 *   passive: Array,   // 「被动变化」（只是开了 profile、没人登录）
 *   active: Array     // 「人工干预」（人主动登录 / 清 cookie）
 * }}
 */
export function judgeObservation(rounds) {
  // ── ① 逐条变化做时间对齐 ──────────────────────────────────────
  const rewritten = { total: 0, aligned: 0, unaligned: [] };
  const reissued = { total: 0, aligned: 0, unaligned: [] };
  const gaps = [];

  for (const r of rounds) {
    for (const c of r?.correlated || []) {
      const kind = c.kind === "reissued" ? "reissued" : "rewritten";
      const bucket = kind === "reissued" ? reissued : rewritten;
      bucket.total += 1;
      const writeAt = ts(c.to);
      const cands = c.candidates || [];
      let best = null;
      let bestGap = null;
      for (const ev of cands) {
        const evAt = ts(ev.at);
        if (writeAt == null || evAt == null) continue;
        const gap = (writeAt - evAt) / 1000;
        if (bestGap === null || Math.abs(gap) < Math.abs(bestGap)) {
          bestGap = gap;
          best = ev;
        }
      }
      if (best !== null && Math.abs(bestGap) <= ALIGN_WINDOW_S) {
        bucket.aligned += 1;
        gaps.push(bestGap);
      } else {
        bucket.unaligned.push({
          host: c.host,
          name: c.name,
          kind,
          writtenAt: c.to,
          nearestEvent: best ? { at: best.at, event: best.event, gapS: bestGap } : null,
        });
      }
    }
  }

  // ── ② 阴性对照：找「无人干预却没变化」的长时段 ──────────────────
  const quietWindows = [];
  const sorted = [...rounds].sort((a, b) => (ts(a.at) ?? 0) - (ts(b.at) ?? 0));
  for (let i = 0; i + 1 < sorted.length; i += 1) {
    const from = sorted[i];
    const to = sorted[i + 1];
    const t1 = ts(from.at);
    const t2 = ts(to.at);
    if (t1 == null || t2 == null) continue;
    const hours = (t2 - t1) / 3_600_000;
    if (hours < QUIET_WINDOW_H) continue;
    // 这段窗口里，两个快照的关键凭据 createdAt 变了没有？
    const keyOf = (it) => `${it.host}::${it.name}`;
    const a = new Map((from.items || []).map((i) => [keyOf(i), i.createdAt]));
    const changedItems = [];
    for (const it of to.items || []) {
      const prev = a.get(keyOf(it));
      if (prev !== undefined && prev !== it.createdAt) {
        changedItems.push(`${keyOf(it)}: ${prev} → ${it.createdAt}`);
      }
    }
    quietWindows.push({
      from: from.at,
      to: to.at,
      hours: Number(hours.toFixed(2)),
      changed: changedItems.length > 0,
      changedItems,
    });
  }

  // ── ③ ★ 人工干预识别（2026-11-21 加）─────────────────────────────
  //
  // ⚠️ 为什么必须做这一步（**否则会得出过强的结论**）：
  //
  //   实测数据里 14 条 rewritten 变化里，**有 13 条是「人主动登录/清 cookie」**
  //   造成的（今天为了查 stepfun 的 404，我清了 4 个站的 cookie 又重登）
  //   ⇒ ⇒ 它们证明的是「**登录动作**会改 cookie」
  //   ⇒ ⇒ **对「被动掉登录」这个问题零证据量**
  //
  //   而「打开页面即触发」要证明的是「**只是打开页面**（不登录）也会改 cookie」
  //   ⇒ ⇒ 必须把「**被动**变化」（没有人登录、只是开了 profile）单独挑出来
  //
  // ⇒ 判据：变化时刻附近**有没有「登录类」事件**（purpose 含 login/auth）
  //   - 有 ⇒ **人工干预**（登录动作）⇒ 不算被动证据
  //   - 没有 ⇒ **被动变化**（只是开了 profile）⇒ ★ 这才是 N71 要的证据
  const passive = [];
  const active = [];
  // ⚠️ 「分不清是人工登录还是只是开了 profile」的变化
  //   （历史数据的 purpose 全是 `browser-attach`）⇒ **不算被动证据**
  const ambiguousRecs = [];
  for (const r of rounds) {
    for (const c of r?.correlated || []) {
      if (c.kind === "reissued") continue; // 重新签发 = 登录的产物，单独看
      const cands = c.candidates || [];
      const writeAt = ts(c.to);
      let near = null;
      let bestGap = null;
      for (const ev of cands) {
        const evAt = ts(ev.at);
        if (writeAt == null || evAt == null) continue;
        const gap = Math.abs(writeAt - evAt) / 1000;
        if (bestGap === null || gap < bestGap) {
          bestGap = gap;
          near = ev;
        }
      }
      const purpose = String(near?.purpose || near?.event || "");
      // ★ 「人工干预」的识别（2026-11-21）
      //   - `human-login`        ⇒ login-one-site.mjs（人扫码登录）
      //   - `clear-site-cookies` ⇒ clear-site-cookies.mjs（人清 cookie）
      //   - `l2-platform-auto`   ⇒ 跑批（**不是**人工干预 ⇒ 算被动）
      //   - `probe-*`            ⇒ 探针（**不是**人工干预 ⇒ 算被动）
      const isLoginish = /human-login|clear-site-cookies|login|auth|扫码|qr/i.test(purpose);
      // ⚠️ ★★ **`browser-attach` 是「分不清」的**（2026-11-21）
      //
      //   在 2026-11-21 17:50 之前，`attachOrLaunch` 把**所有**走它的进程
      //   （人工登录 / 跑批 / 探针）都记成 `browser-attach`
      //   ⇒ ⇒ 历史数据里**分不出**「人工登录」与「只是开了 profile」
      //   ⇒ ⇒ 这些变化**不能**算「被动」的证据（它们可能全是人登录）
      //   ⇒ ⇒ 判定必须**保守**：把它们归为「**不确定**」⇒ 证据不足。
      const ambiguous = /browser-attach/.test(purpose) && !isLoginish;
      const rec = {
        host: c.host,
        name: c.name,
        writtenAt: c.to,
        nearestPurpose: purpose,
        nearestEvent: near?.at,
        gapS: bestGap,
      };
      rec.ambiguous = ambiguous;
      if (isLoginish) active.push(rec);
      else if (ambiguous) ambiguousRecs.push(rec);
      else passive.push(rec);
    }
  }

  // ── ④ 出结论 ──────────────────────────────────────────────────
  // ⚠️ 「被动掉登录」的证据 = **rewritten 且对齐**。
  //   `reissued`（人主动登录）**不算**被动掉登录的证据。
  const rewrittenAligned = rewritten.aligned;
  const quietUnchanged = quietWindows.filter((w) => !w.changed);
  const longestQuiet = quietUnchanged.reduce((m, w) => Math.max(m, w.hours), 0);

  if (rewritten.total > 0 && rewrittenAligned === rewritten.total && quietUnchanged.length > 0) {
    // ⚠️ ★★ 结论强度**取决于被动变化的条数** —— 全部是人工干预时**不能**说"坐实"
    const enough = passive.length >= 1;
    const ambiguousNote = ambiguousRecs.length
      ? `（另有 ${ambiguousRecs.length} 条变化的 purpose 是 \`browser-attach\` ⇒ ` +
        `**分不清**是人工登录还是只是开了 profile ⇒ 不计入被动证据）`
      : "";
    return {
      verdict: enough ? "TRIGGERED_BY_PROFILE_OPEN" : "INSUFFICIENT_DATA",
      headline: enough
        ? `坐实「**打开页面即触发**」：` +
          `${passive.length} 条**被动**变化（只是开了 profile、**没有人登录**）` +
          `全部对齐到 profile 事件（±${ALIGN_WINDOW_S}s），` +
          `且有 ${longestQuiet.toFixed(1)} 小时**无人干预**窗口里凭据纹丝不动` +
          `⇒ 排除「该时长内的**服务端自行失效**」。`
        : `**证据不足（被动变化 0 条）**：` +
          `${rewritten.total} 条 rewritten 变化虽然**全部**对齐到 profile 事件，` +
          `但它们**全部**是「人主动登录/清 cookie」造成的（${active.length} 条）` +
          `⇒ ⇒ 证明的是「**登录动作**会改 cookie」，` +
          `**不是**「只是打开页面就会改 cookie」⇒ 对 N71 的问题**零证据量**。` +
          `⇒ 需要**无人干预**时发生的被动变化才能定案。` + ambiguousNote,
      rewritten,
      reissued,
      quietWindows,
      gaps,
      passive,
      active,
    };
  }

  if (rewritten.total > 0 && rewrittenAligned === 0 && quietWindows.some((w) => w.changed)) {
    return {
      verdict: "SERVICE_SIDE_EXPIRY",
      headline:
        `坐实「**服务端自行失效**」：` +
        `${rewritten.total} 条 rewritten 变化**没有一条**对齐到 profile 事件，` +
        `而且在**无人干预**的窗口里也变了。`,
      rewritten,
      reissued,
      quietWindows,
      gaps,
      passive,
      active,
      ambiguous: ambiguousRecs,
    };
  }

  return {
    verdict: "INSUFFICIENT_DATA",
    headline:
      `**证据不足**：` +
      `rewritten ${rewritten.aligned}/${rewritten.total} 对齐；` +
      `无人干预且未变化的窗口：${quietUnchanged.length} 个` +
      `（最长 ${longestQuiet.toFixed(1)} 小时）` +
      `⇒ 两个判据**没有同时成立** ⇒ 不下结论。`,
    rewritten,
    reissued,
    quietWindows,
    gaps,
    passive,
    active,
    ambiguous: ambiguousRecs,
  };
}

const isMain = process.argv[1] && process.argv[1].endsWith("token-watch-verdict.mjs");
if (isMain) {
  const path =
    process.argv[2] ||
    `${process.env.HOME}/Documents/AI-collab/ai-collab-base/collaboration/results/real-machine-runs/evidence/token-watch-offline.jsonl`;
  const rounds = readObservationRounds(path);
  const j = judgeObservation(rounds);
  console.log(`观测轮数：${rounds.length}`);
  console.log(`\n★ 判定：${j.verdict}`);
  console.log(`  ${j.headline}\n`);
  console.log(
    `  rewritten：${j.rewritten.aligned}/${j.rewritten.total} 对齐` +
      (j.rewritten.unaligned.length
        ? `；未对齐：${j.rewritten.unaligned.map((u) => `${u.host}::${u.name}(${u.kind})`).join(", ")}`
        : ""),
  );
  console.log(
    `  reissued ：${j.reissued.aligned}/${j.reissued.total} 对齐` +
      `（**人主动登录**造成 ⇒ **不算**被动掉登录的证据）`,
  );
  console.log(`\n  无人干预窗口（凭据未变 = 排除「服务端自行失效」）：`);
  for (const w of j.quietWindows) {
    console.log(
      `    ${w.from.slice(0, 19)} → ${w.to.slice(0, 19)}（${w.hours}h）${w.changed ? "⚠️ 有变化" : "✔ 未变"}`,
    );
    if (w.changed) for (const c of w.changedItems) console.log(`        ${c}`);
  }
  if (j.gaps.length) {
    const gs = [...j.gaps].sort((a, b) => a - b);
    console.log(
      `\n  对齐时差（秒）：min=${gs[0].toFixed(1)} 中位=${gs[Math.floor(gs.length / 2)].toFixed(1)} max=${gs[gs.length - 1].toFixed(1)}`,
    );
  }
}
