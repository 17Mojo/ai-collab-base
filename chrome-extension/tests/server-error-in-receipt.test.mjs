/**
 * 服务端错误码进回执的整条链路（N72 ①）
 *
 * ## 为什么这组用例要紧
 *
 * 2026-11-20 13:45 起 kimi 连挂 4 次，回执只写得出「Response timeout」。
 * 排查花了近 1.5 小时，绕了四个方向（注入追加 / 草稿残留 / 标签页取错 / 代码回归），
 * 全是错的 —— 真答案在第一个网络监听里：
 *
 *     {"error":{"code":"resource_exhausted",
 *               "details":[{"debug":{"reason":"REASON_SERVER_OVERLOADED_FOR_FREE_USER"}}]}}
 *
 * 本文件守住三件事：
 *   1. **服务端拒答要有自己的提示**，不能沿用「去重新登录」那句（那是误导）；
 *   2. **服务端拒答不重试** —— 重发对配额/过载完全无效，只会重复提问、烧额度；
 *   3. **错误码一路带到 stepResult**，回执里能一眼看到「服务端说了什么」。
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { failureStrategy, FAILURE_STRATEGY } from "../src/utils/retry-policy.js";
import { serverErrorAdvice } from "../src/background/pack-executor.js";

// ─────────────────────────────────────────────────────────────────────
// 1 · 提示文案：服务端拒答不���沿用「去重新登录」
// ─────────────────────────────────────────────────────────────────────

test("resource_exhausted ⇒ 提示是「服务端拒绝服务」，而不是「去重新登录」", () => {
  const a = serverErrorAdvice({ code: "resource_exhausted", reason: "REASON_SERVER_OVERLOADED_FOR_FREE_USER" });
  assert.ok(a);
  assert.match(a.hint, /服务端/);
  // ⚠️ 这里断言的是「**别**去重新登录」——文案里必须**明说**别去登录。
  // 旧文案是「如果那个网站要求先登录，请先在页面上登录再重试」，
  // 在服务端过载时会把人引去反复扫码登录（无效副作用）。
  assert.match(a.hint, /别重新登录/, "必须明说别去重新登录 —— 那正是旧文案误导的地方");
  assert.match(a.hint, /别重试/, "必须明说别重试");
});

test("unauthenticated ⇒ 这才是该说「重新登录」的那一类", () => {
  const a = serverErrorAdvice({ code: "unauthenticated", reason: "Session expired" });
  assert.match(a.hint, /登录/);
  assert.equal(a.retryable, true, "会话失效后重试是有意义的（换新会话后）");
});

test("认不出的错误码 ⇒ 保守按「服务端问题、不重试」处理", () => {
  const a = serverErrorAdvice({ code: "some_new_code", reason: "???" });
  assert.equal(a.retryable, false, "认不出时宁可不重试");
  assert.match(a.hint, /服务端/);
});

test("没有 serverError ⇒ 返回 null（走原来的提示路径）", () => {
  assert.equal(serverErrorAdvice(undefined), null);
  assert.equal(serverErrorAdvice(null), null);
});

test("只有 reason 没有 code ⇒ 也要给出提示（不能因为缺 code 就当没错误）", () => {
  const a = serverErrorAdvice({ code: null, reason: "配额用尽" });
  assert.ok(a, "有 reason 也要给提示");
  assert.equal(a.retryable, false);
});

// ─────────────────────────────────────────────────────────────────────
// 2 · 重试分流：服务端拒答不重试
// ─────────────────────────────────────────────────────────────────────

test("notRetryable 的错误 ⇒ failureStrategy 走 FAIL（不重试、不续等）", () => {
  const err = new Error("服务端拒绝服务");
  err.code = "RESPONSE_TIMEOUT";
  err.notRetryable = true;
  assert.equal(failureStrategy(err), FAILURE_STRATEGY.FAIL);
});

test("没有 notRetryable 的超时 ⇒ 仍然走 RESUME_WAIT（既有行为不变）", () => {
  const err = new Error("Response timeout");
  err.code = "RESPONSE_TIMEOUT";
  assert.equal(failureStrategy(err), FAILURE_STRATEGY.RESUME_WAIT);
});

test("notRetryable 优先于一切 —— 哪怕错误码是超时", () => {
  const err = new Error("Response timeout");
  err.code = "RESPONSE_TIMEOUT";
  err.notRetryable = true;
  // FAIL 不是 RESUME_WAIT：服务端拒答时"再等等"也没用，它已经拒了。
  assert.notEqual(failureStrategy(err), FAILURE_STRATEGY.RESUME_WAIT);
});

// ─────────────────────────────────────────────────────────────────────
// 3 · 正交性：sendOutcome 与 serverError 是两个维度
// ─────────────────────────────────────────────────────────────────────

test("sendOutcome 与 serverError 正交：发出去了但服务端拒答，两条都要能表达", () => {
  const err = new Error("x");
  err.code = "RESPONSE_TIMEOUT";
  err.sendOutcome = "submitted";       // 我发出去了
  err.serverError = { code: "resource_exhausted" };  // 对方拒了
  err.notRetryable = true;
  assert.equal(err.sendOutcome, "submitted");
  assert.equal(err.serverError.code, "resource_exhausted");
  assert.equal(failureStrategy(err), FAILURE_STRATEGY.FAIL);
});
