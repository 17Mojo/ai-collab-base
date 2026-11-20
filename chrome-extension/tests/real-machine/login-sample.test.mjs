/**
 * 登录轮询历史的时间线判据（N71 ③）
 *
 * ## 它守什么
 *
 * 台账 N71 ③ 原文：
 *
 * > **登录助手记轮询历史**：现在只存最终快照，无法区分「本来就在」和
 * > 「刚登录完」，这是 R1 至今无法定案的直接原因。
 *
 * R1 = 2026-11-19 那次「3 轮里 2 轮是误诊」的审计。
 * 误诊的根源就是**只有最终快照** ⇒ 看不出「这个登录态是脚本启动前
 * 就有的，还是这轮等人扫码换来的」。
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  classifyLoginTimeline,
  credentialTimeline,
} from "./login-sample.mjs";

const s = (loggedIn, disposition, at) => ({
  checkedAt: at,
  loggedIn,
  why: loggedIn ? "账号区有昵称" : "游客态",
  credentialDisposition: disposition,
  chatglmToken: { present: true, isGuest: disposition === "guest-covered" },
});

// ─────────────────────────────────────────────────────────────────────
// 1 · 三种情形
// ─────────────────────────────────────────────────────────────────────

test("★ 第一轮就登录 ⇒ **本来就在**（脚本没参与这次登录）", () => {
  const t = classifyLoginTimeline([
    s(true, "present", "2026-11-20T10:00:00.000Z"),
    s(true, "present", "2026-11-20T10:00:05.000Z"),
  ]);
  assert.equal(t.kind, "already-logged-in");
  assert.match(t.why, /本来就在/);
  assert.match(t.why, /不能拿它当「本轮登录成功」的证据/);
});

test("★ 中途变登录 ⇒ **刚登录完**，且给出确切时刻", () => {
  const t = classifyLoginTimeline([
    s(false, "absent", "2026-11-20T10:00:00.000Z"),
    s(false, "absent", "2026-11-20T10:00:05.000Z"),
    s(true, "present", "2026-11-20T10:00:10.000Z"),
  ]);
  assert.equal(t.kind, "just-logged-in");
  assert.equal(t.loggedInAt, "2026-11-20T10:00:10.000Z");
  assert.match(t.why, /刚登录完/);
});

test("全程未登录 ⇒ never-logged-in", () => {
  const t = classifyLoginTimeline([
    s(false, "absent", "2026-11-20T10:00:00.000Z"),
    s(false, "absent", "2026-11-20T10:00:05.000Z"),
  ]);
  assert.equal(t.kind, "never-logged-in");
  assert.equal(t.loggedInAt, null);
});

test("没有采样 ⇒ no-samples（不崩）", () => {
  const t = classifyLoginTimeline([]);
  assert.equal(t.kind, "no-samples");
  assert.equal(t.rounds, 0);
});

// ─────────────────────────────────────────────────────────────────────
// 2 · 凭据时间线：与页面判据的交叉点
// ─────────────────────────────────────────────────────────────────────

test("★ 凭据变化点被记下来（absent → present）", () => {
  const c = credentialTimeline([
    s(false, "absent", "2026-11-20T10:00:00.000Z"),
    s(false, "absent", "2026-11-20T10:00:05.000Z"),
    s(true, "present", "2026-11-20T10:00:10.000Z"),
  ]);
  assert.equal(c.transitions.length, 2, "两次变化：null→absent、absent→present");
  assert.equal(c.transitions[1].to, "present");
  assert.equal(c.transitions[1].loggedIn, true);
});

test("★ 页面变登录与凭据变真凭据**相差很大** ⇒ 有别的东西在动凭据", () => {
  const c = credentialTimeline([
    // 页面早就登录了，但凭据是游客版……
    s(true, "guest-covered", "2026-11-20T10:00:00.000Z"),
    s(true, "guest-covered", "2026-11-20T10:00:05.000Z"),
    // ……十分钟后才变成真凭据
    s(true, "present", "2026-11-20T10:10:00.000Z"),
  ]);
  assert.ok(c.gapMs !== null);
  assert.ok(c.gapMs > 60_000, `应当超过 60s（实际 ${c.gapMs}ms）`);
  assert.match(c.note, /相差过大/);
  assert.match(c.note, /N71 第 6 条/);
});

test("页面变登录与凭据变真凭据相差很小 ⇒ 是同一次登录顺手写下的", () => {
  const c = credentialTimeline([
    s(false, "absent", "2026-11-20T10:00:00.000Z"),
    s(true, "present", "2026-11-20T10:00:05.000Z"),
  ]);
  assert.ok(c.gapMs < 60_000);
  assert.match(c.note, /相差很小/);
});

test("只有一个时刻 ⇒ 说「没有可比对的两个时刻」（不猜）", () => {
  const c = credentialTimeline([s(true, "present", "2026-11-20T10:00:00.000Z")]);
  assert.equal(c.gapMs, null);
  assert.match(c.note, /没有可比对的两个时刻/);
});

// ─────────────────────────────────────────────────────────────────────
// 3 · 边界
// ─────────────────────────────────────────────────────────────────────

test("历史里缺 checkedAt 不崩", () => {
  const t = classifyLoginTimeline([{ loggedIn: true }]);
  assert.equal(t.kind, "already-logged-in");
  assert.equal(t.loggedInAt, null);
});

test("null / undefined 历史不崩", () => {
  assert.equal(classifyLoginTimeline(null).kind, "no-samples");
  assert.equal(classifyLoginTimeline(undefined).kind, "no-samples");
  assert.equal(credentialTimeline(null).transitions.length, 0);
});
