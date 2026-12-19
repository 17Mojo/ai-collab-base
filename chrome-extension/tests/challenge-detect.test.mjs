/**
 * 人机验证 / 登录墙检测契约（2026-12-18 能力边界阻塞缺陷）
 *
 * 缺陷：2026-12-18 匿名 Duck.ai 走查时页面弹出人机验证，扩展没有检测，
 * popup 停在「执行中…」直到 180 秒超时，且没有取消入口。
 *
 * 本文件守住：
 *   1. 可见的验证码/人机验证组件与挑战文案能被识别为 challenge；
 *   2. 可见的登录容器 / 登录提示 / 认证路径能被识别为 login；
 *   3. 两者必须**区分**（错误码与文案不同）；
 *   4. 正常 AI 回复里出现「请先登录」「验证码」等字样**不能误判**；
 *   5. 检测只读，绝不点击页面按钮。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

import {
  detectInteractionBlocker,
  CHALLENGE_REQUIRED_CODE,
  LOGIN_REQUIRED_CODE,
} from "../src/content/challenge-detect.js";

function mount(bodyHtml, url = "https://chat.example.com/") {
  const dom = new JSDOM(`<!doctype html><html><body>${bodyHtml}</body></html>`, {
    url,
    pretendToBeVisual: true,
  });
  return dom.window.document;
}

/** jsdom 不实现布局：显式给元素一个可见尺寸（模拟真机上的可见元素） */
function makeVisible(el, width = 420, height = 320) {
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

function collectClicks(doc) {
  let clicks = 0;
  for (const el of doc.querySelectorAll("button, a, [role='button']")) {
    el.addEventListener("click", () => {
      clicks += 1;
    });
  }
  return () => clicks;
}

test("可见的验证码组件（iframe/class）判为 challenge，给专属错误码与文案", () => {
  const doc = mount(`
    <textarea id="composer"></textarea>
    <div class="g-recaptcha captcha-box">
      <iframe src="https://www.google.com/recaptcha/api2/anchor"></iframe>
      <button type="button">我不是机器人</button>
    </div>
  `);
  makeVisible(doc.querySelector(".captcha-box"), 320, 80);
  makeVisible(doc.querySelector("iframe"), 300, 78);
  const clicks = collectClicks(doc);

  const hit = detectInteractionBlocker(doc, doc.defaultView.location);
  assert.ok(hit, "可见验证码组件必须被检测到");
  assert.equal(hit.kind, "challenge");
  assert.equal(hit.code, CHALLENGE_REQUIRED_CODE);
  assert.match(hit.message, /人机验证|验证码/, `文案要说清是验证码/人机验证：${hit.message}`);
  assert.match(hit.evidence, /验证组件|captcha|recaptcha/);
  assert.equal(clicks(), 0, "检测必须只读，绝不能点击页面按钮");
});

test("挑战文案（对话框/浮层）判为 challenge", () => {
  const doc = mount(`
    <textarea id="composer"></textarea>
    <div role="dialog" aria-modal="true" class="verify-modal">
      <p>请完成安全验证</p>
      <p>拖动滑块完成拼图</p>
      <button type="button">继续</button>
    </div>
  `);
  makeVisible(doc.querySelector('[role="dialog"]'), 360, 240);

  const hit = detectInteractionBlocker(doc, doc.defaultView.location);
  assert.ok(hit, "对话框里的挑战文案必须命中");
  assert.equal(hit.kind, "challenge");
  assert.equal(hit.code, CHALLENGE_REQUIRED_CODE);
  assert.match(hit.evidence, /挑战界面|安全验证|滑块/);
});

test("挑战页（无输入框 + 整页挑战文案）也能识别", () => {
  const doc = mount(`
    <main>
      <h1>Just a moment...</h1>
      <p>Please complete the security check to continue.</p>
    </main>
  `);
  const hit = detectInteractionBlocker(doc, doc.defaultView.location);
  assert.ok(hit, "整页挑战必须命中");
  assert.equal(hit.kind, "challenge");
  assert.equal(hit.code, CHALLENGE_REQUIRED_CODE);
});

test("隐藏的验证码组件不算（display:none / 尺寸 0）", () => {
  const hiddenByCss = mount(`<div class="captcha-box" style="display:none">请完成安全验证</div>`);
  makeVisible(hiddenByCss.querySelector(".captcha-box"));
  assert.equal(
    detectInteractionBlocker(hiddenByCss, hiddenByCss.defaultView.location),
    null,
    "display:none 的挑战容器不能误判",
  );

  const zeroSize = mount(`<div class="captcha-box"><iframe src="https://www.google.com/recaptcha/api2/anchor"></iframe></div>`);
  // 没有给尺寸：jsdom 矩形恒 0 ⇒ 不可见
  assert.equal(
    detectInteractionBlocker(zeroSize, zeroSize.defaultView.location),
    null,
    "尺寸为 0 的组件不能误判成可见挑战",
  );
});

test("reCAPTCHA v3 常驻角标（grecaptcha-badge）不算挑战", () => {
  const doc = mount(`
    <textarea id="composer"></textarea>
    <div class="grecaptcha-badge">
      <iframe src="https://www.google.com/recaptcha/api2/anchor"></iframe>
    </div>
  `);
  makeVisible(doc.querySelector(".grecaptcha-badge"), 256, 60);
  makeVisible(doc.querySelector("iframe"), 256, 60);
  assert.equal(
    detectInteractionBlocker(doc, doc.defaultView.location),
    null,
    "v3 角标不是挑战，正常页面也会挂",
  );
});

test("可见登录容器 / 认证路径 / 登录提示分别判为 login（与 challenge 区分）", () => {
  const containerDoc = mount(`
    <textarea id="composer"></textarea>
    <div class="login-container">
      <button type="button">获取验证码</button>
      <button type="button">登录→</button>
      <span>微信扫码登录 手机号登录</span>
    </div>
  `);
  makeVisible(containerDoc.querySelector(".login-container"), 360, 320);
  const byContainer = detectInteractionBlocker(containerDoc, containerDoc.defaultView.location);
  assert.ok(byContainer, "可见登录容器必须命中");
  assert.equal(byContainer.kind, "login");
  assert.equal(byContainer.code, LOGIN_REQUIRED_CODE);
  assert.match(byContainer.message, /登录/);
  assert.doesNotMatch(byContainer.message, /验证码/);

  const pathDoc = mount(`<textarea id="composer"></textarea>`);
  const byPath = detectInteractionBlocker(pathDoc, {
    pathname: "/sign-in",
    search: "?next=%2F",
  });
  assert.ok(byPath, "认证路径必须命中");
  assert.equal(byPath.kind, "login");
  assert.equal(byPath.code, LOGIN_REQUIRED_CODE);

  const modalDoc = mount(`
    <textarea id="composer"></textarea>
    <div role="dialog" aria-modal="true" class="login-modal">
      <p>请先登录后再继续使用</p>
      <button type="button">立即登录</button>
    </div>
  `);
  makeVisible(modalDoc.querySelector(".login-modal"), 320, 220);
  const byPrompt = detectInteractionBlocker(modalDoc, modalDoc.defaultView.location);
  assert.ok(byPrompt, "登录提示弹窗必须命中");
  assert.equal(byPrompt.kind, "login");
  assert.equal(byPrompt.code, LOGIN_REQUIRED_CODE);
});

test("整页登录页（无输入框 + 可见密码框）判为 login", () => {
  const doc = mount(`
    <form class="passport-form">
      <input type="text" name="account" />
      <input type="password" name="password" />
      <button type="submit">登录</button>
    </form>
  `);
  makeVisible(doc.querySelector("input[type='password']"), 240, 32);
  makeVisible(doc.querySelector("form"), 320, 260);
  const hit = detectInteractionBlocker(doc, doc.defaultView.location);
  assert.ok(hit, "整页登录表单必须命中");
  assert.equal(hit.kind, "login");
  assert.equal(hit.code, LOGIN_REQUIRED_CODE);
});

test("★ 正常 AI 回复里的「请先登录」「验证码」「人机验证」不能误判", () => {
  const doc = mount(`
    <textarea id="composer"></textarea>
    <div data-testid="assistant-message">
      <div class="markdown">
        <p>如果你遇到「请先登录」提示，或者页面要求输入验证码 / 完成人机验证，</p>
        <p>那属于站点的风控或登录要求。下面是示例代码：</p>
        <pre><code>&lt;div class="captcha"&gt;请完成安全验证&lt;/div&gt;</code></pre>
      </div>
    </div>
    <div data-testid="user-message">
      <p>我的问题是：请完成安全验证 验证码 登录 怎么写测试？</p>
    </div>
  `);
  const hit = detectInteractionBlocker(doc, doc.defaultView.location);
  assert.equal(hit, null, `正常对话内容不能被当成挑战/登录墙，实际：${JSON.stringify(hit)}`);
});

test("平台专属消息容器（excludeSelectors）里的文本同样不误判", () => {
  const doc = mount(`
    <textarea id="composer"></textarea>
    <div class="custom-reply-card">
      <p>请先登录 后即可查看完整内容，验证码 请完成人机验证</p>
      <div role="dialog" class="dialog-like">请完成安全验证</div>
    </div>
  `);
  makeVisible(doc.querySelector(".custom-reply-card"), 500, 300);
  makeVisible(doc.querySelector(".dialog-like"), 300, 200);
  const hit = detectInteractionBlocker(doc, doc.defaultView.location, {
    excludeSelectors: [".custom-reply-card"],
  });
  assert.equal(hit, null, "平台消息容器里的内容必须被排除");
});

test("正常页面顶部的「Sign in」按钮 + 可见输入框不算登录墙（不误伤匿名站点）", () => {
  const doc = mount(`
    <header><button type="button">Sign in</button><button type="button">Log in</button></header>
    <textarea name="user-prompt" aria-label="Ask anything privately"></textarea>
  `);
  makeVisible(doc.querySelector("textarea"), 600, 60);
  const hit = detectInteractionBlocker(doc, doc.defaultView.location);
  assert.equal(hit, null, "只有登录入口按钮不能判成登录墙（匿名可用站点会全挂）");
});
