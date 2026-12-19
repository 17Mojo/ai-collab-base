/**
 * 内容脚本行为：等待期间遇到验证码/登录墙立即失败，以及用户取消能中止等待
 * （2026-12-18 能力边界阻塞缺陷）
 *
 * 跑的是生产 `src/content/content-script.js` 本体（不是复刻逻辑），
 * 用 qianwen 对话夹具 + jsdom 模拟页面在等待期间弹出人机验证/登录墙。
 * 说明：这是**模拟验证**（真机无法主动触发验证码，且不允许自动绕过）。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { installSlateSiteIfNeeded } from "./helpers/slate-site.mjs";
import {
  CHALLENGE_REQUIRED_CODE,
  LOGIN_REQUIRED_CODE,
  EXECUTION_CANCELLED_CODE,
} from "../src/utils/retry-policy.js";

const HERE = fileURLToPath(new URL(".", import.meta.url));
let importCounter = 0;

async function loadContentScript() {
  const html = readFileSync(
    `${HERE}real-machine/fixtures/qianwen-conversation.html`,
    "utf-8",
  );
  const dom = new JSDOM(html, {
    url: "https://www.qianwen.com/",
    pretendToBeVisual: true,
  });
  const listeners = [];
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.location = dom.window.location;
  globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
  globalThis.chrome = {
    runtime: {
      sendMessage: async (msg) => (msg?.type === "GET_ADAPTER" ? { adapterId: "qianwen.com" } : undefined),
      onMessage: { addListener: (fn) => listeners.push(fn) },
    },
  };
  dom.window.document.execCommand = () => true;
  globalThis.Event = dom.window.Event;
  globalThis.KeyboardEvent = dom.window.KeyboardEvent;
  globalThis.MouseEvent = dom.window.MouseEvent;
  globalThis.InputEvent = dom.window.InputEvent;

  const input = dom.window.document.querySelector("[data-probe-role='chat-input']");
  if (input) {
    Object.defineProperty(input, "isContentEditable", { value: true, configurable: true });
    installSlateSiteIfNeeded(dom.window, input, {
      sendButton: dom.window.document.querySelector("[data-probe-role='send-button']"),
    });
  }

  importCounter += 1;
  await import(`../src/content/content-script.js?bust=challenge-cancel-${importCounter}`);
  await new Promise((r) => setTimeout(r, 0));
  return { dom, listener: listeners[0] };
}

function makeVisible(dom, el, width = 420, height = 320) {
  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      width,
      height,
      left: 0,
      top: 0,
      right: width,
      bottom: height,
      x: 0,
      y: 0,
      toJSON() {},
    }),
  });
  return el;
}

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function sendToAI(listener, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("SEND_TO_AI 没有在预期时间内响应")),
      8000,
    );
    const keepAlive = listener(message, {}, (r) => {
      clearTimeout(timer);
      resolve(r);
    });
    assert.equal(keepAlive, true, "SEND_TO_AI 必须保持消息通道开放");
  });
}

test("等待回复期间弹出人机验证 ⇒ 立即判 CHALLENGE_REQUIRED，不自动点按钮", async () => {
  const { dom, listener } = await loadContentScript();
  const doc = dom.window.document;
  const startedAt = Date.now();

  const pending = sendToAI(listener, {
    type: "SEND_TO_AI",
    prompt: "请回复一句测试内容",
    config: { timeout: 6000 },
    sendId: "run_challenge_content_1:step_1",
    runId: "run_challenge_content_1",
  });

  await delay(350);
  let overlayClicks = 0;
  const overlay = makeVisible(
    dom,
    doc.createElement("div"),
    420,
    320,
  );
  overlay.className = "captcha-modal verify-modal";
  overlay.setAttribute("role", "dialog");
  overlay.innerHTML = `
    <p>请完成安全验证</p>
    <button type="button" class="btn-continue">继续</button>
  `;
  overlay.querySelector("button").addEventListener("click", () => {
    overlayClicks += 1;
  });
  doc.body.appendChild(overlay);

  const response = await pending;
  assert.equal(response?.success, false, "遇到人机验证必须判失败");
  assert.equal(response?.code, CHALLENGE_REQUIRED_CODE);
  assert.match(response?.error || "", /人机验证|验证码/);
  assert.equal(response?.blocker?.kind, "challenge");
  assert.equal(overlayClicks, 0, "绝不能自动点击验证码浮层里的按钮");
  assert.ok(
    Date.now() - startedAt < 2500,
    "应在检测到挑战后立刻失败，而不是等满 6 秒超时",
  );
});

test("等待回复期间弹出登录墙 ⇒ 立即判 LOGIN_REQUIRED，与验证码挑战区分", async () => {
  const { dom, listener } = await loadContentScript();
  const doc = dom.window.document;

  const pending = sendToAI(listener, {
    type: "SEND_TO_AI",
    prompt: "请回复一句测试内容",
    config: { timeout: 6000 },
    sendId: "run_login_content_1:step_1",
    runId: "run_login_content_1",
  });

  await delay(350);
  const wall = makeVisible(dom, doc.createElement("div"), 320, 300);
  wall.className = "login-container";
  wall.innerHTML = `
    <button type="button">获取验证码</button>
    <button type="button">登录→</button>
    <span>微信扫码登录 手机号登录</span>
  `;
  doc.body.appendChild(wall);

  const response = await pending;
  assert.equal(response?.success, false);
  assert.equal(response?.code, LOGIN_REQUIRED_CODE);
  assert.match(response?.error || "", /登录/);
  assert.doesNotMatch(response?.error || "", /人机验证\/验证码挑战/);
  assert.equal(response?.blocker?.kind, "login");
});

test("用户取消 ⇒ 等待立刻以 EXECUTION_CANCELLED 结束，不再发送", async () => {
  const { dom, listener } = await loadContentScript();
  const doc = dom.window.document;
  const sendButton = doc.querySelector("[data-probe-role='send-button']");
  let sendClicks = 0;
  sendButton.addEventListener("click", () => {
    sendClicks += 1;
  });

  const startedAt = Date.now();
  const pending = sendToAI(listener, {
    type: "SEND_TO_AI",
    prompt: "等待期间取消的测试",
    config: { timeout: 6000 },
    sendId: "run_cancel_content_1:step_1",
    runId: "run_cancel_content_1",
  });

  await delay(350);
  let cancelReply = null;
  listener(
    { type: "CANCEL_ACTIVE_WAIT", runId: "run_cancel_content_1" },
    {},
    (r) => {
      cancelReply = r;
    },
  );

  const response = await pending;
  assert.equal(cancelReply?.success, true, "取消消息要有回执");
  assert.ok(cancelReply?.cancelledWaits >= 1, "应通知到正在等待的控制器");
  assert.equal(response?.success, false);
  assert.equal(response?.code, EXECUTION_CANCELLED_CODE);
  assert.match(response?.error || "", /取消/);
  assert.ok(Date.now() - startedAt < 2000, "取消应立刻生效，不应等到超时");
  assert.equal(sendClicks, 1, "取消不重发，只应有最初那一次点击发送");
});

test("取消请求先到 ⇒ 随后的 SEND_TO_AI 直接判取消，不注入不发送", async () => {
  const { dom, listener } = await loadContentScript();
  const doc = dom.window.document;
  const sendButton = doc.querySelector("[data-probe-role='send-button']");
  let sendClicks = 0;
  sendButton.addEventListener("click", () => {
    sendClicks += 1;
  });

  listener(
    { type: "CANCEL_ACTIVE_WAIT", runId: "run_cancel_before_send_1" },
    {},
    () => {},
  );

  const response = await sendToAI(listener, {
    type: "SEND_TO_AI",
    prompt: "取消先到的测试",
    config: { timeout: 3000 },
    sendId: "run_cancel_before_send_1:step_1",
    runId: "run_cancel_before_send_1",
  });

  assert.equal(response?.success, false);
  assert.equal(response?.code, EXECUTION_CANCELLED_CODE);
  assert.equal(sendClicks, 0, "取消后不得再点发送按钮");
});
