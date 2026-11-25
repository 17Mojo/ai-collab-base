/**
 * 登录态探测的判据（N180）
 *
 * ## 这个文件要守什么
 *
 * 用户 2026-11-25 的原话是「首次用户登录这些都没有考虑」，而这个扩展此前
 * 确实**完全不知道**用户登没登录。代价很具体：
 *
 *   | 情形 | 修复前的表现 |
 *   |---|---|
 *   | 整页是登录页 | 立刻报 `Chat input not found`（但归因含糊）|
 *   | 登录弹窗盖住输入框 | **注入成功、点击无效，等满 180 秒** 才报 `SEND_NOT_SUBMITTED` |
 *
 * 第二种是 chatglm / yuanbao 的真实形态：页面先把输入框和侧栏渲染出来，
 * 再把登录弹窗盖上去。所以**「能看到输入框」根本不能证明已登录** ——
 * 这条测试第一个要钉死的就是它。
 *
 * ## 一个必须说清的测试手法
 *
 * jsdom 里 `getBoundingClientRect()` 恒返回全 0，而真实判据必须靠尺寸区分
 * 「登录弹窗」和「登录按钮」。所以下面用 `rect()` 给元素打桩 ——
 * **桩的是浏览器的布局引擎，不是被测逻辑**。如果不打桩，所有元素都「不可见」，
 * 测试会全绿地证明一个错误结论。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { probeLoginState, LOGIN_CTA_EXACT } from "../src/content/login-probe.js";

/** 给元素打一个「可见」的尺寸桩（jsdom 没有布局）。 */
function rect(el, width = 300, height = 200) {
  el.getBoundingClientRect = () => ({
    width,
    height,
    top: 100,
    left: 100,
    right: 100 + width,
    bottom: 100 + height,
    x: 100,
    y: 100,
  });
  return el;
}

function makeDom(html) {
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, {
    url: "https://example.com/chat",
  });
  return dom.window;
}

const CHAT_URL = { pathname: "/chat", search: "" };

test("N180：URL 还在认证页 ⇒ 未登录（最硬的判据，不看页面长什么样）", () => {
  const win = makeDom(`<div><textarea></textarea></div>`);
  rect(win.document.querySelector("textarea"));
  const st = probeLoginState(win.document, { pathname: "/login", search: "?from=chat" });
  assert.equal(st.loggedIn, false);
  assert.equal(st.signal, "auth-path");
});

test("N180：★ 输入框可见但登录弹窗盖在上面 ⇒ 必须判未登录（这是 180 秒超时的根因）", () => {
  const win = makeDom(`
    <textarea></textarea>
    <div class="login-container">微信扫码登录</div>
  `);
  rect(win.document.querySelector("textarea"));
  rect(win.document.querySelector(".login-container"), 360, 480);

  const st = probeLoginState(win.document, CHAT_URL);
  assert.equal(
    st.loggedIn,
    false,
    "输入框在 DOM 里、还看得见，但它被登录弹窗盖着 —— 判成已登录就会白等 180 秒",
  );
  assert.equal(st.signal, "login-wall");
});

test("N180：小尺寸的「登录按钮」不算登录墙（否则已登录页面会被误判）", () => {
  const win = makeDom(`
    <textarea></textarea>
    <button class="login-btn">登录</button>
  `);
  rect(win.document.querySelector("textarea"));
  // 按钮是 60×28 量级，不是弹窗
  rect(win.document.querySelector(".login-btn"), 60, 28);

  const st = probeLoginState(win.document, CHAT_URL);
  assert.notEqual(
    st.signal,
    "login-wall",
    "把 60×28 的登录按钮当弹窗，会让已登录用户在侧栏有「登录」入口时被判未登录",
  );
});

test("N180：隐藏的登录弹窗不算（display:none 的模板到处都是）", () => {
  const win = makeDom(`
    <textarea></textarea>
    <div class="login-modal" style="display:none">扫码登录</div>
  `);
  rect(win.document.querySelector("textarea"));
  rect(win.document.querySelector(".login-modal"), 400, 500);

  const st = probeLoginState(win.document, CHAT_URL);
  assert.notEqual(st.signal, "login-wall", "隐藏的登录容器不该被判成登录墙");
});

test("N180：有「退出登录」⇒ 已登录（正向信号优先于弱负向）", () => {
  const win = makeDom(`
    <textarea></textarea>
    <div class="user-menu">退出登录</div>
  `);
  rect(win.document.querySelector("textarea"));
  const st = probeLoginState(win.document, CHAT_URL);
  assert.equal(st.loggedIn, true);
  assert.equal(st.signal, "logout-affordance");
});

test("N180：页面上没有登录墙、只有输入框 ⇒ 已登录（弱正向，但前面负向都没命中）", () => {
  const win = makeDom(`<textarea placeholder="发消息"></textarea>`);
  rect(win.document.querySelector("textarea"));
  const st = probeLoginState(win.document, CHAT_URL);
  assert.equal(st.loggedIn, true);
  assert.equal(st.signal, "composer");
});

test("N180：什么都认不出来 ⇒ null（「判断不了」不能猜成任何一边）", () => {
  const win = makeDom(`<div>页面还在加载</div>`);
  const st = probeLoginState(win.document, CHAT_URL);
  assert.equal(
    st.loggedIn,
    null,
    "判断不了就说判断不了 —— 猜「未登录」会误伤，猜「已登录」会白等 180 秒",
  );
  assert.equal(st.signal, "unknown");
});

test("N180：营销文案「登录送 100 积分」不能被当成未登录（LOGIN_CTA_EXACT 必须整段锚定）", () => {
  // 这条是 N68 的原现场：页面级扫描如果只要「包含『登录』」就算，
  // 一个「登录送积分」的 banner 就能把已登录判成未登录。
  const win = makeDom(`
    <textarea></textarea>
    <div class="banner">登录送 100 积分，快来体验新功能</div>
  `);
  rect(win.document.querySelector("textarea"));
  const st = probeLoginState(win.document, CHAT_URL);
  assert.notEqual(st.signal, "login-cta", "整段锚定失效了");
  assert.notEqual(st.loggedIn, false, "营销 banner 不该被判成未登录");
});

test("N180：正文出现「请先登录」⇒ 未登录（文案级证据）", () => {
  const win = makeDom(`<div>请先登录后使用</div>`);
  const st = probeLoginState(win.document, CHAT_URL);
  assert.equal(st.loggedIn, false);
  assert.equal(st.signal, "login-hint");
});

test("尺子自检：LOGIN_CTA_EXACT 对「整段是登录」和「登录送积分」必须给出相反结论", () => {
  assert.equal(LOGIN_CTA_EXACT.test("登录"), true);
  assert.equal(LOGIN_CTA_EXACT.test("登录 / 注册"), true);
  assert.equal(
    LOGIN_CTA_EXACT.test("登录送 100 积分"),
    false,
    "如果这条为 true，说明锚定退化成「包含」，营销 banner 会误判",
  );
});
