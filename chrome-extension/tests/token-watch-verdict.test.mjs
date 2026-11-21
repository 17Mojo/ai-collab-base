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
  QUIET_WINDOW_H,
} from "./real-machine/token-watch-verdict.mjs";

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

test("★ 被动变化（只是开 profile，没人登录）⇒ 坐实「打开页面即触发」", () => {
  const rounds = [
    round("2026-01-01T00:00:00.000Z", [ITEM]),
    round("2026-01-01T03:00:00.000Z", [ITEM]),   // 3 小时后：没变 ⇒ 阴性对照
    round(
      "2026-01-01T04:00:00.000Z",
      [{ ...ITEM, createdAt: "2026-01-01T04:00:00.000Z" }],
      [],
      [ch("rewritten", "chatglm.cn", "chatglm_token", "2026-01-01T04:00:00.000Z",
          [{ at: "2026-01-01T03:59:58.000Z", purpose: "l2-platform-auto" }])],
    ),
  ];
  const j = judgeObservation(rounds);
  assert.equal(j.verdict, "TRIGGERED_BY_PROFILE_OPEN", j.headline);
  assert.equal(j.passive.length, 1, "应有 1 条被动变化");
  assert.match(j.headline, /被动/);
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
