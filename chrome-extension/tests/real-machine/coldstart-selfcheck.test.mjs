/**
 * 登录后冷启动自检（N71 ⑤）
 *
 * ## 它守什么
 *
 * 台账 N71 ⑤ 原文：
 *
 * > **cookie 型站点加登录后冷启动自检**：登录成功 → 关浏览器 → 重开 → 再判一次。
 * > 撑不过冷启动说明凭据没落盘，而不是让用户白扫一次。
 *
 * 「登录成功」这个结论，只有在**重启浏览器之后**还成立，才算数 ——
 * Chromium 把 cookie 缓存在**内存**里，关闭时才写回磁盘。
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { judgeColdStart } from "./coldstart-selfcheck.mjs";

const ok = (over = {}) => ({
  loggedIn: true,
  why: "账号区有昵称",
  chatglmToken: { present: true, isGuest: false, hasGuestField: false },
  ...over,
});

// ─────────────────────────────────────────────────────────────────────
// 1 · 通过：冷启动前后都登录
// ─────────────────────────────────────────────────────────────────────

test("★ 冷启动前后都登录 ⇒ 凭据落盘了（这次登录算数）", () => {
  const r = judgeColdStart(ok(), ok({ why: "账号区有昵称（重启后）" }));
  assert.equal(r.survived, true);
  assert.equal(r.verdict, "persisted");
  assert.match(r.why, /落盘/);
  assert.deepEqual(r.nextActions, []);
});

// ─────────────────────────────────────────────────────────────────────
// 2 · 失败：冷启动后掉登录 ⇒ 用户白扫了
// ─────────────────────────────────────────────────────────────────────

test("★ 冷启动后**未登录** ⇒ 凭据没落盘 ⇒ 用户白扫了", () => {
  const r = judgeColdStart(ok(), {
    loggedIn: false,
    why: "页面上仍有登录入口「登录」",
    chatglmToken: { present: false, isGuest: null, hasGuestField: false },
  });
  assert.equal(r.survived, false);
  assert.equal(r.verdict, "not-persisted");
  assert.match(r.why, /白扫/);
  assert.ok(r.nextActions.length >= 2, "必须给出下一步（别再让用户扫一次）");
  assert.ok(
    r.nextActions.some((a) => /别让用户再扫一次/.test(a)),
    "第一条必须是「别再让用户扫一次」",
  );
});

// ─────────────────────────────────────────────────────────────────────
// 3 · 失败：落成游客版
// ─────────────────────────────────────────────────────────────────────

test("★ 冷启动后仍是**游客版 token** ⇒ 重新登录也没用", () => {
  const r = judgeColdStart(
    ok(),
    ok({ chatglmToken: { present: true, isGuest: true, hasGuestField: true } }),
  );
  assert.equal(r.survived, false);
  assert.equal(r.verdict, "guest-covered");
  assert.match(r.why, /游客凭据/);
  assert.ok(
    r.nextActions.some((a) => /清掉/.test(a)),
    "必须说清「清 cookie 让站点重签」",
  );
});

// ─────────────────────────────────────────────────────────────────────
// 4 · 失败：凭据消失
// ─────────────────────────────────────────────────────────────────────

test("★ 冷启动后凭据**不见了** ⇒ 是被清掉的（不是没落盘）", () => {
  const r = judgeColdStart(
    ok(),
    ok({ chatglmToken: { present: false, isGuest: null, hasGuestField: false } }),
  );
  assert.equal(r.survived, false);
  assert.equal(r.verdict, "credential-vanished");
  assert.match(r.why, /不见了/);
});

// ─────────────────────────────────────────────────────────────────────
// 5 · 不适用：冷启动前就没登录
// ─────────────────────────────────────────────────────────────────────

test("冷启动前就没登录 ⇒ not-applicable（不是自检失败）", () => {
  const r = judgeColdStart(
    { loggedIn: false, why: "游客态", chatglmToken: null },
    ok(),
  );
  assert.equal(r.verdict, "not-applicable");
  assert.equal(r.survived, false, "不是「撑过去了」，也不是「撑不过」");
  assert.match(r.why, /不构成冷启动失败/);
});

// ─────────────────────────────────────────────────────────────────────
// 6 · 边界
// ─────────────────────────────────────────────────────────────────────

test("is_guest=null（拿不到）⇒ 不当游客版，按「都登录」处理", () => {
  const r = judgeColdStart(
    ok(),
    ok({ chatglmToken: { present: true, isGuest: null, hasGuestField: false } }),
  );
  assert.equal(r.verdict, "persisted");
});

test("输入缺字段不崩", () => {
  assert.equal(judgeColdStart(null, null).verdict, "not-applicable");
  assert.equal(judgeColdStart({}, {}).verdict, "not-applicable");
});

// ─────────────────────────────────────────────────────────────────────
// 7 · 冷启动前就没登录时，仍要报出凭据线索（2026-11-20 实测踩到）
//
// 今天 chatglm 的状态**就是冷启动前就没登录** ——
// 如果这时自检只说「不适用」，那**最有价值的一次自检恰好什么都不说**。
// ⇒ 「凭据是游客版」这个事实**独立于登录态**，它才是真线索。
// ─────────────────────────────────────────────────────────────────────

test("★ 冷启动前没登录，但仍要报出凭据是游客版（不说什么都没有）", () => {
  const r = judgeColdStart(
    {
      loggedIn: false,
      why: "游客态",
      chatglmToken: { present: true, isGuest: true, hasGuestField: true },
      credentialDisposition: "guest-covered",
    },
    { loggedIn: false, why: "游客态" },
  );
  assert.equal(r.verdict, "not-applicable");
  assert.match(r.why, /游客版/, "必须报出凭据是游客版");
  assert.ok(r.nextActions.length >= 1, "必须给出下一步");
  assert.equal(r.credentialDisposition, "guest-covered");
});

test("冷启动前没登录 + 凭据在（非游客）⇒ 也要说「该查会话失效」", () => {
  const r = judgeColdStart(
    {
      loggedIn: false,
      why: "游客态",
      chatglmToken: { present: true, isGuest: false },
      credentialDisposition: "present",
    },
    { loggedIn: false, why: "游客态" },
  );
  assert.match(r.why, /会话失效/);
});

test("冷启动前没登录 + 没凭据 ⇒ 说「从来没登录过」", () => {
  const r = judgeColdStart(
    { loggedIn: false, why: "游客态", credentialDisposition: "absent" },
    { loggedIn: false, why: "游客态" },
  );
  assert.match(r.why, /从来没登录过/);
});
