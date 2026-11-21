/**
 * 「cookie 变化是否由开 profile 触发」的**判定器**（N71 的最后一环）
 *
 * ## 它回答什么
 *
 * N71 判据原文：
 * > 若变化总与某个「开 profile」事件对齐 ⇒ 坐实「打开页面即触发」；
 * > 若变化**与任何事件都不对齐** ⇒ 坐实「服务端自行失效」。
 *
 * ## 为什么判据不止一个
 *
 * ⚠️ **只看"对齐率"会得出过强的结论**：如果所有变化都是「**人主动登录**」造成的，
 *   对齐率 100% ⇒ 但**没有一条**是「被动掉登录」⇒ **对 N71 的问题零证据量**。
 *
 * ⇒ 必须**两个判据同时成立**：
 *   ① **对齐判据**：每条变化都落到某个 profile 事件窗口里
 *   ② **被动判据**：变化里**有**「没有人登录、只是开了 profile」的那种
 *   ③ **阴性对照**：存在长时段无人干预且凭据不变 ⇒ 排除「服务端自行失效」
 *
 * ## 为什么把 `rewritten` 与 `reissued` 分开
 *
 * `reissued` = 重新签发 ⇒ 通常来自**人主动登录**
 * ⇒ 它证明的是「**登录动作**会改 cookie」，**不是**「打开页面会改 cookie」
 */

import { test } from "node:test";
import { writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import {
  judgeObservation,
  readObservationRounds,
  ALIGN_WINDOW_S,
  ALIGN_PRE_TOLERANCE_S,
  LOGIN_PHASE_MAX_S,
  CLUSTER_WINDOW_S,
  clusterEvents,
  anchoringOf,
  QUIET_WINDOW_H,
} from "./real-machine/token-watch-verdict.mjs";
import {
  buildSessions,
  correlateWithEvents,
  attachSessionCoverage,
} from "./real-machine/token-watch-offline.mjs";

/** 造一条观测轮次。 */
function round(at, items, changes = [], correlated = []) {
  return { at, round: 1, items, changes, correlated, events: 0 };
}

/** 造一条变化 + 它的候选事件。 */
function ch(kind, host, name, to, events) {
  return {
    kind,
    host,
    name,
    from: "2026-01-01T00:00:00.000Z",
    to,
    detail: "",
    candidates: events.map((e) => ({ at: e.at, pid: 1, event: "acquire", purpose: e.purpose })),
  };
}

const ITEM = { host: "chatglm.cn", name: "chatglm_token", createdAt: "2026-01-01T00:00:00.000Z" };

/**
 * 造一组「3 次被动变化 + 1 条 browser-attach（不确定）」的数据。
 *
 * 时间线：00:00（初始）→ 03:00（未变 ⇒ 阴性对照）→ 04:00 / 05:00 / 06:00 各变一次。
 * 每次变化的事件都在写入**之前** 2 秒（`l2-platform-auto` = 被动）。
 */
function threePassiveRounds() {
  const at = (h) => `2026-01-01T0${h}:00:00.000Z`;
  const before = (h) => `2026-01-01T0${h}:59:58.000Z`;
  const mk = (h, purpose) =>
    ch("rewritten", "chatglm.cn", "chatglm_token", at(h), [{ at: before(h - 1), purpose }]);
  return [
    round(at(0), [ITEM]),
    round(at(3), [ITEM]), // 3 小时没变 ⇒ 阴性对照
    round(at(4), [{ ...ITEM, createdAt: at(4) }], [], [mk(4, "l2-platform-auto")]),
    round(at(5), [{ ...ITEM, createdAt: at(5) }], [], [mk(5, "probe-guest")]),
    round(at(6), [{ ...ITEM, createdAt: at(6) }], [], [mk(6, "l2-platform-auto")]),
  ];
}

test("★ 3 个被动事件（只是开 profile，没人登录）⇒ 坐实「打开页面即触发」", () => {
  const rounds = threePassiveRounds();
  const j = judgeObservation(rounds);
  assert.equal(j.verdict, "TRIGGERED_BY_PROFILE_OPEN", j.headline);
  assert.equal(j.passiveEvents.length, 3, "应有 3 个不同时刻的被动事件");
  assert.match(j.headline, /被动事件/);
});

test("★★ 只有 1 个被动事件 ⇒ **只给「方向明确」，不给「坐实」**（2026-11-21 加）", () => {
  // ⚠️ 这条是旧行为的反转：旧判据 `passive.length >= 1` ⇒ 1 条就能写「坐实」。
  //   1 次偶发事件分不清「站点换票 / 第三方请求 / 我们的探针」⇒ 不够。
  const rounds = [
    round("2026-01-01T00:00:00.000Z", [ITEM]),
    round("2026-01-01T03:00:00.000Z", [ITEM]),
    round(
      "2026-01-01T04:00:00.000Z",
      [{ ...ITEM, createdAt: "2026-01-01T04:00:00.000Z" }],
      [],
      [ch("rewritten", "chatglm.cn", "chatglm_token", "2026-01-01T04:00:00.000Z",
          [{ at: "2026-01-01T03:59:58.000Z", purpose: "l2-platform-auto" }])],
    ),
  ];
  const j = judgeObservation(rounds);
  assert.equal(j.verdict, "DIRECTIONAL_EVIDENCE", j.headline);
  assert.match(j.headline, /样本不足/);
  assert.equal(j.passiveEvents.length, 1, "1 个事件");
  // ⚠️ 不能用 `doesNotMatch(/坐实/)` —— headline 里**应当**出现「不足以坐实」这种话；
  //   要钉的是它**不以「坐实」开头**（那才是下结论的句式）。
  assert.doesNotMatch(j.headline, /^坐实/);
});

test("★★ 同一秒写的多条 cookie 只算 **1 个事件**（不是 2 条样本）", () => {
  // chatglm 实测就是两条 token 同一秒（07:10:28.668）一起被重写
  const rounds = [
    round("2026-01-01T00:00:00.000Z", [ITEM]),
    round("2026-01-01T03:00:00.000Z", [ITEM]),
    round(
      "2026-01-01T04:00:00.000Z",
      [{ ...ITEM, createdAt: "2026-01-01T04:00:00.000Z" }],
      [],
      [
        ch("rewritten", "chatglm.cn", "chatglm_token", "2026-01-01T04:00:00.000Z",
           [{ at: "2026-01-01T03:59:58.000Z", purpose: "l2-platform-auto" }]),
        ch("rewritten", "chatglm.cn", "chatglm_refresh_token", "2026-01-01T04:00:00.000Z",
           [{ at: "2026-01-01T03:59:58.000Z", purpose: "l2-platform-auto" }]),
      ],
    ),
  ];
  const j = judgeObservation(rounds);
  assert.equal(j.passive.length, 2, "2 条变化");
  assert.equal(j.passiveEvents.length, 1, "但只有 1 个事件");
  assert.equal(j.verdict, "DIRECTIONAL_EVIDENCE", j.headline);
});

test("★★★ 事件发生在写入**之后** 39 秒 ⇒ **不算对齐**（不能把结果当原因）", () => {
  // ★ 2026-11-21 实测：chatglm token 在 07:10:28.668 被写，
  //   最近的 probe-guest 事件是 07:11:08.033 ⇒ **晚 39.4 秒**。
  //   旧的双向判据 `|gap| <= 120` 把它当「对齐」⇒ 判定器输出「坐实」。
  const rounds = [
    round("2026-01-01T00:00:00.000Z", [ITEM]),
    round("2026-01-01T03:00:00.000Z", [ITEM]),
    round(
      "2026-01-01T04:00:00.000Z",
      [{ ...ITEM, createdAt: "2026-01-01T04:00:00.000Z" }],
      [],
      [ch("rewritten", "chatglm.cn", "chatglm_token", "2026-01-01T04:00:00.000Z",
          [{ at: "2026-01-01T04:00:39.000Z", purpose: "probe-guest" }])],
    ),
  ];
  const j = judgeObservation(rounds);
  assert.equal(j.rewritten.aligned, 0, "事后事件不能算对齐");
  assert.equal(j.rewritten.unaligned[0].alignKind, "after", "要标成 after，不能悄悄归为 unaligned");
  assert.equal(j.passive.length, 0, "事后事件不能当被动证据");
  assert.equal(j.verdict, "INSUFFICIENT_DATA", j.headline);
  assert.match(j.headline, /来得比变化晚/);
});

test("★ 事件比写入晚 ≤10s（时钟误差内）仍算对齐", () => {
  const rounds = [
    round("2026-01-01T00:00:00.000Z", [ITEM]),
    round("2026-01-01T03:00:00.000Z", [ITEM]),
    round(
      "2026-01-01T04:00:00.000Z",
      [{ ...ITEM, createdAt: "2026-01-01T04:00:00.000Z" }],
      [],
      [ch("rewritten", "chatglm.cn", "chatglm_token", "2026-01-01T04:00:00.000Z",
          [{ at: "2026-01-01T04:00:05.000Z", purpose: "l2-platform-auto" }])],
    ),
  ];
  const j = judgeObservation(rounds);
  assert.equal(j.rewritten.aligned, 1, "5s 时钟误差要容忍");
  assert.equal(ALIGN_PRE_TOLERANCE_S, 10);
});

test("★★ 「分不清」的变化必须出现在 headline 里（不能因为结论成立就隐形）", () => {
  // ★ 2026-11-21：`ambiguousNote` 原先只拼在「证据不足」分支
  //   ⇒ 一旦判成「坐实」，13 条 `browser-attach` 就**从报告里消失了**。
  const rounds = threePassiveRounds();
  rounds.push(
    round(
      "2026-01-01T07:00:00.000Z",
      [{ ...ITEM, createdAt: "2026-01-01T07:00:00.000Z" }],
      [],
      [ch("rewritten", "chatglm.cn", "chatglm_token", "2026-01-01T07:00:00.000Z",
          [{ at: "2026-01-01T06:59:58.000Z", purpose: "browser-attach" }])],
    ),
  );
  const j = judgeObservation(rounds);
  assert.equal(j.verdict, "TRIGGERED_BY_PROFILE_OPEN", j.headline);
  assert.equal(j.ambiguous.length, 1, "返回值里必须带 ambiguous");
  assert.match(j.headline, /不计入被动证据/, "结论成立时也要如实说出被排除的条数");
});

test("★ ★ 全部是人工登录 ⇒ **不下结论**（零证据量）", () => {
  const rounds = [
    round("2026-01-01T00:00:00.000Z", [ITEM]),
    round("2026-01-01T03:00:00.000Z", [ITEM]),
    round(
      "2026-01-01T04:00:00.000Z",
      [{ ...ITEM, createdAt: "2026-01-01T04:00:00.000Z" }],
      [],
      [ch("rewritten", "chatglm.cn", "chatglm_token", "2026-01-01T04:00:00.000Z",
          [{ at: "2026-01-01T03:59:58.000Z", purpose: "human-login" }])],
    ),
  ];
  const j = judgeObservation(rounds);
  assert.equal(j.verdict, "INSUFFICIENT_DATA", "全是人工登录 ⇒ 不能说坐实");
  assert.match(j.headline, /零证据量|被动变化 0 条/);
  assert.equal(j.active.length, 1, "应归为人工干预");
});

test("★ `reissued` 不算被动证据（那是登录的产物）", () => {
  const rounds = [
    round("2026-01-01T00:00:00.000Z", [ITEM]),
    round("2026-01-01T03:00:00.000Z", [ITEM]),
    round(
      "2026-01-01T04:00:00.000Z",
      [{ ...ITEM, createdAt: "2026-01-01T04:00:00.000Z" }],
      [],
      [ch("reissued", "chatglm.cn", "chatglm_token", "2026-01-01T04:00:00.000Z",
          [{ at: "2026-01-01T03:59:58.000Z", purpose: "human-login" }])],
    ),
  ];
  const j = judgeObservation(rounds);
  assert.equal(j.passive.length, 0, "reissued 不算被动");
  assert.equal(j.reissued.total, 1);
});

test("★ 无人干预时也在变 ⇒ 坐实「服务端自行失效」", () => {
  const rounds = [
    round("2026-01-01T00:00:00.000Z", [ITEM]),
    round(
      "2026-01-01T03:00:00.000Z",
      [{ ...ITEM, createdAt: "2026-01-01T03:00:00.000Z" }],
      [],
      [ch("rewritten", "chatglm.cn", "chatglm_token", "2026-01-01T03:00:00.000Z", [])],
    ),
  ];
  const j = judgeObservation(rounds);
  assert.equal(j.verdict, "SERVICE_SIDE_EXPIRY", j.headline);
});

test("★ 变化与任何事件都不对齐且窗口内未变 ⇒ 证据不足（不下结论）", () => {
  const rounds = [
    round("2026-01-01T00:00:00.000Z", [ITEM]),
    round("2026-01-01T00:10:00.000Z", [ITEM]),   // 间隔太短 ⇒ 没有阴性对照
    round(
      "2026-01-01T00:20:00.000Z",
      [{ ...ITEM, createdAt: "2026-01-01T00:20:00.000Z" }],
      [],
      [ch("rewritten", "chatglm.cn", "chatglm_token", "2026-01-01T00:20:00.000Z",
          [{ at: "2026-01-01T00:19:00.000Z", purpose: "l2-platform-auto" }])],
    ),
  ];
  const j = judgeObservation(rounds);
  assert.equal(j.verdict, "INSUFFICIENT_DATA", j.headline);
});

test("★ 阴性对照窗口的门槛是 1.5 小时（实测轮次间隔 0.97–1.99h）", () => {
  assert.equal(QUIET_WINDOW_H, 1.5, "2 小时会恰好漏掉 1.99h 的窗口");
  assert.equal(ALIGN_WINDOW_S, 120);
  assert.equal(ALIGN_PRE_TOLERANCE_S, 10, "事件可以比写入晚一点，但只能一点点");
});

test("★ `readObservationRounds` 能读真实文件（坏行跳过）", () => {
  // ★ 顺带把「坏行跳过」这条行为钉住（观测进程被 SIGTERM 时最后一行常不完整）
  const tmp = join(tmpdir(), `twv-${process.pid}-${Date.now()}.jsonl`);
  writeFileSync(
    tmp,
    [
      JSON.stringify(round("2026-01-01T00:00:00.000Z", [ITEM])),
      "{ 这行不是合法 JSON",
      "",
      JSON.stringify(round("2026-01-01T00:10:00.000Z", [ITEM])),
    ].join("\n"),
    "utf-8",
  );
  try {
    const rounds = readObservationRounds(tmp);
    assert.equal(rounds.length, 2, "坏行与空行都要跳过");
    assert.ok(judgeObservation(rounds).verdict);
  } finally {
    unlinkSync(tmp);
  }
});

test("★ 坏行不能让整个判定崩掉", () => {
  const rounds = [
    round("2026-01-01T00:00:00.000Z", [ITEM]),
    null,
    undefined,
  ];
  const j = judgeObservation(rounds.filter(Boolean));
  assert.ok(j.verdict);
});


// ─────────────────────────────────────────────────────────────
// ★★★ 会话**区间**模型（2026-11-21）
//
// 背景：旧关联器只找 `acquire` 这一个**瞬间**（±120s）。实测踩到 ——
// chatglm 的 token 写在一个 **197 秒长**的会话的**第 192 秒**，
// 而 acquire 距写入 192.5s > 120s ⇒ 关联器算出「没有候选」
// ⇒ 判定器只看到一个「晚 39 秒」的事件 ⇒ 误判成「因果倒置」。
// 真实情况不是「我们没到场」，而是「**我们一直在场**」。
// ─────────────────────────────────────────────────────────────

test("★ `buildSessions` 把 acquire/release 配成区间；没 release 的标 `closed:false`", () => {
  const events = [
    { at: "2026-01-01T00:00:00.000Z", pid: 1, event: "acquire", purpose: "l2-platform-auto" },
    { at: "2026-01-01T00:03:00.000Z", pid: 1, event: "release", purpose: "l2-platform-auto" },
    { at: "2026-01-01T01:00:00.000Z", pid: 2, event: "acquire", purpose: "probe-guest" },
    // ↑ pid 2 从未 release（锁泄漏）
  ];
  const s = buildSessions(events);
  assert.equal(s.length, 2);
  const a = s.find((x) => x.pid === 1);
  assert.equal(a.closed, true);
  assert.equal(a.sessionS ?? (a.to - a.from) / 1000, 180);
  const b = s.find((x) => x.pid === 2);
  assert.equal(b.closed, false, "没 release 的会话必须标成未关闭");
});

test("★★★ 写入落在**长会话中间** ⇒ 算对齐（旧的点窗口看不到它）", () => {
  const events = [
    { at: "2026-01-01T00:00:00.000Z", pid: 7, event: "acquire", purpose: "l2-platform-auto" },
    { at: "2026-01-01T00:05:00.000Z", pid: 7, event: "release", purpose: "l2-platform-auto" },
  ];
  // 写入在 acquire 之后 192 秒 —— 远超 120s 点窗口
  const [c] = correlateWithEvents(
    [{ kind: "rewritten", host: "chatglm.cn", name: "chatglm_token", to: "2026-01-01T00:03:12.000Z" }],
    events,
  );
  assert.equal(c.candidates.length, 0, "点窗口确实看不到（这就是旧模型的盲区）");
  assert.ok(c.coverage, "但区间模型能覆盖到它");
  assert.equal(c.coverage.phaseS, 192, "写入发生在会话内第 192 秒");
  assert.equal(c.coverage.sessionS, 300);

  // 判定器要据此判「对齐」
  const rounds = [
    round("2026-01-01T00:00:00.000Z", [ITEM]),
    round("2026-01-01T03:00:00.000Z", [ITEM]), // 阴性对照
    { ...round("2026-01-01T04:00:00.000Z", [{ ...ITEM, createdAt: "2026-01-01T00:03:12.000Z" }]), correlated: [c] },
  ];
  const j = judgeObservation(rounds);
  assert.equal(j.rewritten.aligned, 1, j.headline);
  assert.equal(j.passive.length, 1, "会话中途的写入 = 被动证据");
});

test("★★ 未关闭会话**不算覆盖**（否则整天每一笔都能被「解释」掉）", () => {
  const events = [
    { at: "2026-01-01T00:00:00.000Z", pid: 9, event: "acquire", purpose: "browser-attach" },
    // 从未 release
  ];
  const [c] = correlateWithEvents(
    [{ kind: "rewritten", host: "x.com", name: "tok", to: "2026-01-01T06:00:00.000Z" }],
    events,
  );
  assert.equal(c.coverage, null, "泄漏的会话不能当覆盖证据");
  assert.equal(c.pseudoCoverage, 1, "但要把它数出来，作为数据质量信号");
});

test("★★ 相位判据：会话**开头**的写入不算被动证据（可能是登录那一刻）", () => {
  const events = [
    { at: "2026-01-01T00:00:00.000Z", pid: 3, event: "acquire", purpose: "browser-attach" },
    { at: "2026-01-01T00:10:00.000Z", pid: 3, event: "release", purpose: "browser-attach" },
  ];
  // 会话开始第 1 秒就写 ⇒ purpose 又是分不清的 browser-attach ⇒ 不能算被动
  const [c] = correlateWithEvents(
    [{ kind: "rewritten", host: "chatglm.cn", name: "chatglm_token", to: "2026-01-01T00:00:01.000Z" }],
    events,
  );
  assert.equal(c.coverage.phaseS, 1);
  const rounds = [
    round("2026-01-01T00:00:00.000Z", [ITEM]),
    round("2026-01-01T03:00:00.000Z", [ITEM]),
    { ...round("2026-01-01T04:00:00.000Z", [ITEM]), correlated: [c] },
  ];
  const j = judgeObservation(rounds);
  assert.equal(j.passive.length, 0, "会话开头的写入可能是登录 ⇒ 不算被动");
  assert.equal((j.ambiguous || []).length, 1);
  assert.equal(LOGIN_PHASE_MAX_S, 60);
});

test("★ `attachSessionCoverage` 是**纯函数**：不改原 rounds（证据不回写）", () => {
  const rounds = [
    round("2026-01-01T00:00:00.000Z", [ITEM], [], [
      { kind: "rewritten", host: "h", name: "n", to: "2026-01-01T00:03:12.000Z", candidates: [] },
    ]),
  ];
  const events = [
    { at: "2026-01-01T00:00:00.000Z", pid: 5, event: "acquire", purpose: "p" },
    { at: "2026-01-01T00:05:00.000Z", pid: 5, event: "release", purpose: "p" },
  ];
  const out = attachSessionCoverage(rounds, events);
  assert.equal(out[0].correlated[0].coverage.phaseS, 192, "补算出覆盖");
  assert.equal(
    rounds[0].correlated[0].coverage,
    undefined,
    "原数组必须保持原样 —— 证据记的是「当时看到了什么」",
  );
});


// ─────────────────────────────────────────────────────────────
// ★★★ `stolen` 的 pid 语义（2026-11-21 再修）
//
// 日志实测：11 条 stolen 全部形如
//   { pid: 30064, previousPid: 29549, event: "stolen" }
// ⇒ **pid = 抢到锁的人**，`previousPid` = **被抢的人**。
// 旧实现按 `e.pid` 配对 ⇒ 受害者会话永不关闭（误判成「泄漏」），
// 小偷的 stolen 事件配不到自己的 acquire ⇒ 被丢弃 ⇒ 11 条一条没用上。
// ─────────────────────────────────────────────────────────────

test("★★★ `stolen` 关的是**被抢的人**（previousPid），同时给小偷开会话", () => {
  const events = [
    { at: "2026-01-01T00:00:00.000Z", pid: 111, event: "acquire", purpose: "victim" },
    // 111 没有 release —— 它挂了，被 222 抢走
    { at: "2026-01-01T00:10:00.000Z", pid: 222, event: "stolen", previousPid: 111, purpose: "thief" },
    { at: "2026-01-01T00:20:00.000Z", pid: 222, event: "release", purpose: "thief" },
  ];
  const ss = buildSessions(events);
  assert.equal(ss.filter((x) => !x.closed).length, 0, "不许再有「泄漏」的会话");
  const victim = ss.find((x) => x.pid === 111);
  assert.equal(victim.closed, true, "受害者的会话被 stolen 关掉");
  assert.equal(victim.stolen, true);
  assert.equal(victim.toAt, "2026-01-01T00:10:00.000Z");
  const thief = ss.find((x) => x.pid === 222);
  assert.ok(thief, "小偷必须有自己的会话");
  assert.equal(thief.fromAt, "2026-01-01T00:10:00.000Z", "小偷从 stolen 那一刻开始持锁");
  assert.equal(thief.closed, true);
});

test("★★ `stolen` 之后小偷的会话能被覆盖判定看见", () => {
  const events = [
    { at: "2026-01-01T00:00:00.000Z", pid: 111, event: "acquire", purpose: "victim" },
    { at: "2026-01-01T00:10:00.000Z", pid: 222, event: "stolen", previousPid: 111, purpose: "thief" },
    { at: "2026-01-01T00:20:00.000Z", pid: 222, event: "release", purpose: "thief" },
  ];
  const [c] = correlateWithEvents(
    [{ kind: "rewritten", host: "a.com", name: "tok", to: "2026-01-01T00:15:00.000Z" }],
    events,
  );
  assert.ok(c.coverage, "写入在小偷持锁期间 ⇒ 必须能覆盖到");
  assert.equal(c.coverage.pid, 222);
  assert.equal(c.coverage.phaseS, 300);
});

// ─────────────────────────────────────────────────────────────
// ★★★ 事件簇：同一会话内的连续写入是**一次换票**，不是多个样本
//
// 实测：stepfun 的 3 条 cookie 写在同一会话内、跨度 27 秒
// （08:36:43 / 08:37:09 / 08:37:10）⇒ 按时刻去重会数成 3 个独立样本
// ⇒ 门槛被悄悄绕过。
// ─────────────────────────────────────────────────────────────

test("★★★ 同一会话内 27 秒的 3 条 ⇒ 只算 **1 个事件簇**", () => {
  const clusters = clusterEvents([
    { writtenAt: "2026-01-01T00:36:43.000Z", sessionPid: 46931 },
    { writtenAt: "2026-01-01T00:37:09.000Z", sessionPid: 46931 },
    { writtenAt: "2026-01-01T00:37:10.000Z", sessionPid: 46931 },
  ]);
  assert.equal(clusters.length, 1, "一次换票只算一次");
  assert.equal(clusters[0].items.length, 3);
  assert.equal(clusters[0].sessionPid, 46931);
});

test("★ 不同会话的两次写入 ⇒ **2 个**事件簇（不许合并）", () => {
  const clusters = clusterEvents([
    { writtenAt: "2026-01-01T00:10:28.000Z", sessionPid: 86495 },
    { writtenAt: "2026-01-01T00:36:43.000Z", sessionPid: 46931 },
  ]);
  assert.equal(clusters.length, 2);
});

test("★ 没有会话信息的两条（相隔 30 秒、在窗口内）⇒ 仍是 **2 簇**", () => {
  // ⚠️ 时刻必须落在 `CLUSTER_WINDOW_S` **之内** —— 否则「相隔太远所以分成两簇」
  //   这个结论毫无信息量：真正要钉住的是「**没有会话证据**就不许合并」。
  const clusters = clusterEvents([
    { writtenAt: "2026-01-01T00:10:28.000Z", sessionPid: null },
    { writtenAt: "2026-01-01T00:10:58.000Z", sessionPid: null },
  ]);
  assert.equal(clusters.length, 2, "没有证据表明它们相关 ⇒ 不许合并");
  assert.equal(CLUSTER_WINDOW_S, ALIGN_WINDOW_S);
});

test("★★★ 走 `judgeObservation` 的聚类：同会话 27 秒 3 条 ⇒ 被动事件簇只有 1 个", () => {
  // ⚠️ 上一条测的是 `clusterEvents` 纯函数 —— 但**接线**（judgeObservation 有没有用它）
  //   是另一回事。变异锚就是在这里抓到「纯函数测试挡不住」的。
  const events = [
    { at: "2026-01-01T00:00:00.000Z", pid: 46931, event: "acquire", purpose: "l2-platform-auto" },
    { at: "2026-01-01T00:05:00.000Z", pid: 46931, event: "release", purpose: "l2-platform-auto" },
  ];
  // ⚠️ 必须走 `correlateWithEvents` 而不是手搓 `correlated` ——
  //   手搓的话没有 `coverage` 字段，判定器根本认不出「写入在会话内」。
  const correlated = correlateWithEvents(
    [
      { kind: "rewritten", host: "h", name: "n1", to: "2026-01-01T00:03:12.000Z" },
      { kind: "rewritten", host: "h", name: "n2", to: "2026-01-01T00:03:38.000Z" },
      { kind: "rewritten", host: "h", name: "n3", to: "2026-01-01T00:03:39.000Z" },
    ],
    events,
  );
  assert.equal(correlated.length, 3);
  assert.ok(correlated.every((c) => c.coverage && c.coverage.pid === 46931), "三条都要被会话覆盖到");
  const rounds = [
    round("2026-01-01T00:00:00.000Z", [ITEM]),
    round("2026-01-01T03:00:00.000Z", [ITEM]), // 阴性对照
    { ...round("2026-01-01T04:00:00.000Z", [ITEM]), correlated },
  ];
  const j = judgeObservation(rounds);
  assert.equal(j.passive.length, 3, "3 条变化");
  assert.equal(j.passiveEvents.length, 1, "但同属一个会话、27 秒内 ⇒ 只算 1 个事件簇");
  assert.equal(j.verdict, "DIRECTIONAL_EVIDENCE", j.headline);
});

test("★★ `reissued` **不参与对齐**（它的 `to` 是有效期，不是写入时刻）", () => {
  // ⚠️ 之前 CLI 打「reissued 0/8 对齐（人主动登录造成）」——这句解释是**错的**：
  //   不是「人登录所以对不上」，而是**这个字段根本不该被对齐**。
  const rounds = [
    round("2026-01-01T00:00:00.000Z", [ITEM]),
    round("2026-01-01T03:00:00.000Z", [ITEM]),
    round(
      "2026-01-01T04:00:00.000Z",
      [ITEM],
      [],
      [ch("reissued", "chatglm.cn", "chatglm_token", "2027-01-01T00:00:00.000Z",
          [{ at: "2026-01-01T03:59:58.000Z", purpose: "human-login" }])],
    ),
  ];
  const j = judgeObservation(rounds);
  assert.equal(j.reissued.total, 1);
  assert.equal(j.reissued.aligned, 0);
  assert.equal(j.reissued.unaligned.length, 0, "不许把它塞进「未对齐」——那是不同的意思");
  assert.equal((j.reissued.notApplicable || []).length, 1, "要标成「不适用」");
});

// ─────────────────────────────────────────────────────────────
// ★★★ 换票「锚点」：锚在会话**开头**还是**结尾**（2026-11-21）
//
// 两种解释的动作含义**相反**：
// - 锚在开头（打开页面 N 分钟后定时刷新）⇒ 该改采样/会话时长
// - 锚在结尾（关闭前收尾触发）        ⇒ 该查关闭流程（flush / unload 钩子）
// ─────────────────────────────────────────────────────────────

test("★ `coverage.toEndS` = 写入点距会话结束还有几秒", () => {
  const events = [
    { at: "2026-01-01T00:00:00.000Z", pid: 1, event: "acquire", purpose: "p" },
    { at: "2026-01-01T00:05:00.000Z", pid: 1, event: "release", purpose: "p" },
  ];
  const [c] = correlateWithEvents(
    [{ kind: "rewritten", host: "h", name: "n", to: "2026-01-01T00:04:54.000Z" }],
    events,
  );
  assert.equal(c.coverage.phaseS, 294);
  assert.equal(c.coverage.toEndS, 6, "距会话结束 6 秒");
});

test("★★★ `toEnd` 紧（极差 ≤10s）⇒ 判「锚在会话结尾」", () => {
  // ⚠️ 数据必须**只能靠「极差 ≤10」这条规则**判出来：
  //   phase 极差 12s、toEnd 极差 9s ⇒「差 2 倍」那条规则不够（9*2=18 > 12）
  //   ⇒ 只有规则 1 能给出 session-tail。
  //   （用 192/245/247 那组测不出东西：它的 toEnd 极差也是 3s，
  //     砍掉规则 1 仍会被「差 2 倍」救回来 —— 变异检查实测发现的。）
  const r = anchoringOf([
    { phaseS: 190, toEndS: 6 },
    { phaseS: 202, toEndS: 15 },
  ]);
  assert.equal(r.phaseSpread, 12);
  assert.equal(r.toEndSpread, 9);
  assert.equal(r.anchor, "session-tail", JSON.stringify(r));
  assert.equal(r.within10s, 1);
});

test("★★ `phase` 紧（极差 ≤10s）⇒ 判「锚在会话开头」", () => {
  const r = anchoringOf([
    { phaseS: 180, toEndS: 6 },
    { phaseS: 185, toEndS: 45 },
    { phaseS: 183, toEndS: 100 },
  ]);
  assert.equal(r.anchor, "open-time", JSON.stringify(r));
});

test("★★★ 一头有**离群值** ⇒ 宁可说「分不清」，也不要把离群点当模式", () => {
  // 实测就是这个形状：5 条里 4 条 toEnd 在 5–9s，第 5 条 35s
  const r = anchoringOf([
    { phaseS: 192, toEndS: 5 },
    { phaseS: 192, toEndS: 5 },
    { phaseS: 245, toEndS: 9 },
    { phaseS: 247, toEndS: 7 },
    { phaseS: 219, toEndS: 35 },
  ]);
  assert.equal(r.anchor, "inconclusive", JSON.stringify(r));
  assert.equal(r.within10s, 4, "但形状要如实报出来：4/5 在 10 秒内");
  assert.equal(r.toEndMedian, 7);
});

test("★ 会话**开头**的写入不参与锚点分析（否则 toEnd 恒≈会话长度）", () => {
  const r = anchoringOf([
    { phaseS: 1, toEndS: 60 },
    { phaseS: 2, toEndS: 1 },
    { phaseS: 190, toEndS: 6 },
    { phaseS: 246, toEndS: 9 },
  ]);
  assert.equal(r.n, 2, "只算深入会话的两条");
  assert.equal(r.anchor, "session-tail");
});

test("★ 深入会话的样本 <2 ⇒ `inconclusive`（不硬凑）", () => {
  assert.equal(anchoringOf([{ phaseS: 200, toEndS: 6 }]).anchor, "inconclusive");
  assert.equal(anchoringOf([]).anchor, "inconclusive");
});
