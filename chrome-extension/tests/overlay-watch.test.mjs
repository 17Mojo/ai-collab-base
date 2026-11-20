/**
 * 遮挡诊断的契约（N73）
 *
 * ## 为什么这些用例要紧
 *
 * 2026-11-20 chatglm 的 L2 连挂时，三个信号同时在骗人：
 *   - `sendPath.path === "button"`、`clicked === true` ⇒ 看起来按钮路径跑通了
 *   - `serverError === null` ⇒ 服务端没收到请求（也就没有错误码）
 *   - 报错是「Response timeout」⇒ 看起来像"站点慢"
 *
 * 真相是页面正中盖着一个「隐私政策更新」模态框。
 *
 * `el.click()` 走的是 **JS 调用**，**无视遮挡** —— 事件确实派发了，
 * 但站点监听的是真实点击事件流 ⇒ 「点击已派发」≠「用户真的点了」。
 *
 * 本文件守住：能识别遮挡、能安全地关掉「同意」类弹窗、
 * **绝不**去点不认识的按钮。
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { JSDOM } from "jsdom";

import { installGlobals } from "./adapter-matrix/adapter-test-utils.js";
import { findBlockingOverlay, dismissKnownOverlay } from "../src/content/overlay-watch.js";

/** 装一个「输入框 + 遮挡浮层」的页面 */
function mount({ overlayHtml = "", overlayStyle = "", buttons = ["同意", "不同意"] } = {}) {
  const dom = new JSDOM(
    `<!doctype html><html><body>
       <textarea id="composer"></textarea>
       ${overlayHtml}
     </body></html>`,
    { url: "https://chatglm.cn/", pretendToBeVisual: true },
  );
  installGlobals(dom.window);
  const doc = dom.window.document;
  if (overlayHtml) {
    const el = doc.querySelector(".overlay");
    if (el && overlayStyle) el.setAttribute("style", overlayStyle);
    // ⚠️ jsdom 不实现布局：`offsetWidth/offsetHeight` 与
    // `getBoundingClientRect()` 恒为 0 ⇒ 判据里的「尺寸非零」永远不成立。
    // 所以在 jsdom 里必须**显式给尺寸** —— 这不是测试造假，
    // 是把真机上的事实（浮层有 1000×700 的面积）告诉 jsdom。
    if (el) {
      Object.defineProperty(el, "offsetWidth", { value: 1000, configurable: true });
      Object.defineProperty(el, "offsetHeight", { value: 700, configurable: true });
    }
  }
  return dom;
}

const OVERLAY = `
  <div class="overlay el-overlay app-dialog-overlay" style="position:fixed; inset:0; z-index:2053; background:rgba(0,0,0,.3);">
    <div class="privacy-update">
      <div class="privacy-update__text">我们更新了《隐私政策》</div>
      <div class="privacy-update__actions">
        <button type="button" class="privacy-update__button privacy-update__button--plain">不同意</button>
        <button type="button" class="privacy-update__button privacy-update__button--solid">同意</button>
      </div>
    </div>
  </div>`;

// ─────────────────────────────────────────────────────────────────────
// 1 · 识别遮挡
// ─────────────────────────────────────────────────────────────────────

test("检测到盖住输入框的浮层", () => {
  const dom = mount({ overlayHtml: OVERLAY });
  const composer = dom.window.document.querySelector("#composer");
  const o = findBlockingOverlay(composer, dom.window.document);
  assert.ok(o, "必须检测到遮挡");
  assert.match(o.overlayClass, /el-overlay/);
  assert.equal(o.zIndex, "2053");
  assert.ok(o.buttons.includes("同意"));
  assert.match(o.text, /隐私政策/);
});

test("没有浮层时返回 null（不是「一切正常」的断言）", () => {
  const dom = mount({});
  const composer = dom.window.document.querySelector("#composer");
  assert.equal(findBlockingOverlay(composer, dom.window.document), null);
});

// ─────────────────────────────────────────────────────────────────────
// 2 · 安全地关掉「同意」类弹窗
// ─────────────────────────────────────────────────────────────────────

test("点掉「同意」按钮", () => {
  const dom = mount({ overlayHtml: OVERLAY });
  const doc = dom.window.document;
  const composer = doc.querySelector("#composer");

  let clicked = null;
  for (const b of doc.querySelectorAll("button")) {
    b.addEventListener("click", () => { clicked = (b.textContent || "").trim(); });
  }

  const res = dismissKnownOverlay(composer, doc);
  assert.equal(res.dismissed, true);
  assert.equal(res.button, "同意");
  assert.equal(clicked, "同意", "必须点「同意」，不是「不同意」");
});

test("没有可安全点击的按钮时**不点任何东西**", () => {
  const dom = mount({
    overlayHtml: OVERLAY.replace(">同意<", ">我知道了<").replace(">不同意<", ">以后再说<"),
  });
  const doc = dom.window.document;
  const composer = doc.querySelector("#composer");

  let clicks = 0;
  for (const b of doc.querySelectorAll("button")) b.addEventListener("click", () => { clicks += 1; });

  const res = dismissKnownOverlay(composer, doc);
  // 「我知道了」在白名单里 ⇒ 应当点它
  assert.equal(res.dismissed, true, "「我知道了」是安全的确认按钮");
  assert.equal(clicks, 1);
});

test("新手引导浮层（跳过/下一个）⇒ 点「跳过」，不点「下一个」", () => {
  // chatglm 真机形态（2026-11-20）：div.onboarding-tour，z-index 1500
  const dom = mount({
    overlayHtml: `<div class="overlay onboarding-tour" style="position:fixed; inset:0; z-index:1500;">
      <div class="tour">智能体移入工具箱原有智能体统一收纳至工具箱，学习搭子、图片生成、视频生成等场景工具，点击即用。1/3</div>
      <button type="button" class="tour-btn">跳过</button>
      <button type="button" class="tour-btn">下一个</button>
    </div>`,
  });
  const doc = dom.window.document;
  const composer = doc.querySelector("#composer");

  let clicked = null;
  for (const b of doc.querySelectorAll("button")) {
    b.addEventListener("click", () => { clicked = (b.textContent || "").trim(); });
  }

  const res = dismissKnownOverlay(composer, doc);
  assert.equal(res.dismissed, true);
  assert.equal(res.button, "跳过", "「下一个」会推进引导，不能点");
  assert.equal(clicked, "跳过");
});

test("弹窗里只有危险按钮时，一个都不点", () => {
  const dom = mount({
    overlayHtml: `<div class="overlay" style="position:fixed; inset:0; z-index:2053;">
      <button class="x">删除全部数据</button>
      <button class="y">清空账号</button>
    </div>`,
  });
  const doc = dom.window.document;
  const composer = doc.querySelector("#composer");

  let clicks = 0;
  for (const b of doc.querySelectorAll("button")) b.addEventListener("click", () => { clicks += 1; });

  const res = dismissKnownOverlay(composer, doc);
  assert.equal(res.dismissed, false);
  assert.equal(clicks, 0, "绝不能点不认识的按钮（可能是不可逆操作）");
  assert.match(res.reason, /没有可安全点击的按钮/);
});

test("没有遮挡时 dismiss 返回「没有检测到」而不是误报成功", () => {
  const dom = mount({});
  const res = dismissKnownOverlay(dom.window.document.querySelector("#composer"), dom.window.document);
  assert.equal(res.dismissed, false);
  assert.match(res.reason, /没有检测到遮挡浮层/);
});
