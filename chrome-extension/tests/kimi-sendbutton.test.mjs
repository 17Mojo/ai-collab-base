/**
 * kimi 的发送控件：从「模板选择器 0 命中」到「按真机工件接通」（N68 第二站）
 *
 * ## 缺陷形状
 *
 * 与 yuanbao 同源：adapter 里的 `sendButton` 是当初铺 11 站时抄下来的模板
 *
 *   button[type="submit"] / button[aria-label*="发送"] / button[class*="send"]
 *
 * 真机上一条都不命中 —— 本站发送键根本不是 `<button>`。
 *
 * ## 真机答案（artifact: evidence/sendbtn-discover-2026-11-20.kimi.json）
 *
 *   div.send-button-container，36×36，输入框容器右下角
 *   内部是 <svg class="iconify send-icon" name="Send">
 *   空态类名：`send-button-container disabled` → 有字态：`send-button-container`
 *
 * 两处与 yuanbao 不同，值得单独钉住：
 *
 *   ① 禁用只写**独立 token** `disabled`（不是 CSS Modules 的 `_disabled__<hash>`）
 *      —— 恰好是 `isDisabled()` 令牌判据覆盖的第二种形态；
 *   ② 生成中**同一个元素**加 `stop` 类（isGenerating），不是换 aria-label。
 *      所以第一条选择器必须 `:not(.stop)`，否则生成中会点成「停止回答」。
 *
 * ## 本文件守什么
 *
 *   1. 工件反验：选择器命中工件里的控件，且**唯一**；
 *   2. 禁用判据：空态 `isDisabled()===true`，有字态 `false`；
 *   3. 生产路径：有字态 ⇒ `path:"button"`；空态 ⇒ 回落 Enter 且 `reason:"button-disabled"`；
 *   4. 生成态保护：`.stop` 元素不被第一条选择器命中；
 *   5. 防回退：adapter 源码里不许再出现那三条模板选择器。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { JSDOM } from "jsdom";

import { installGlobals } from "./adapter-matrix/adapter-test-utils.js";
import { evidencePath } from "./helpers/evidence-path.mjs";
import { findElement, isDisabled } from "../src/platforms/adapter-utils.js";
import { clickSendCore } from "../src/content/send-control.js";
import { SELECTORS } from "../src/platforms/kimi-adapter.js";

const ARTIFACT = JSON.parse(
  readFileSync(evidencePath("sendbtn-discover-2026-11-20.kimi.json"), "utf8"),
);

/** 从工件里取跃迁目标某一侧的 outerHTML（不自己手写 DOM） */
function artifactHtml(side) {
  const t = ARTIFACT.transitions.find((x) => x.key.startsWith("div.send-button-container"));
  assert.ok(t, "工件里必须有 div.send-button-container 的状态跃迁记录");
  return t.detail[side].outerHTML;
}

const SEND_HTML_DISABLED = artifactHtml("before"); // 空态
const SEND_HTML_ENABLED = artifactHtml("after"); // 有字态

// 输入框形状：空态（控件禁用）与有字态（控件可点）**输入框内容不同**。
// 生产路径是先注入再点，所以「有字态」才有字；「空态」对应「还没注入」。
const COMPOSER_HTML = '<div class="chat-input-editor" contenteditable="true" role="textbox"></div>';
const COMPOSER_HTML_FILLED = '<div class="chat-input-editor" contenteditable="true" role="textbox">AI 智能体（Agent）到底是什么</div>';

function mount(sendHtml, { filled = true } = {}) {
  const dom = new JSDOM(
    `<!doctype html><html><body>
       <div class="chat-editor-wrap">${filled ? COMPOSER_HTML_FILLED : COMPOSER_HTML}${sendHtml}</div>
     </body></html>`,
    { url: "https://www.kimi.com/", pretendToBeVisual: true },
  );
  installGlobals(dom.window);
  return dom;
}

const run = (config) =>
  clickSendCore({
    document: globalThis.document,
    config,
    findElement,
    isDisabled,
    delay: async () => {},
  });

// ─────────────────────────────────────────────────────────────────────
// 1 · 工件反验
// ─────────────────────────────────────────────────────────────────────

test("选择器命中工件里的发送控件，且**只命中一个**（空态与有字态都验）", () => {
  for (const [name, html] of [
    ["空态", SEND_HTML_DISABLED],
    ["有字态", SEND_HTML_ENABLED],
  ]) {
    const dom = mount(html);
    const hits = dom.window.document.querySelectorAll(SELECTORS.sendButton[0]);
    assert.equal(hits.length, 1, `${name}：第一条选择器必须命中恰好 1 个`);

    const all = dom.window.document.querySelectorAll(SELECTORS.sendButton.join(","));
    assert.equal(all.length, 1, `${name}：全部选择器合起来也只能命中 1 个`);
  }
});

test("命中的是 div.send-button-container，不是某个 <button>", () => {
  const dom = mount(SEND_HTML_ENABLED);
  const el = dom.window.document.querySelector(SELECTORS.sendButton[0]);
  assert.equal(el.tagName.toLowerCase(), "div");
  assert.match(el.className, /send-button-container/);
  assert.ok(el.querySelector("svg.send-icon"), "内部应是 send-icon 的 svg");
});

// ─────────────────────────────────────────────────────────────────────
// 2 · 禁用判据
// ─────────────────────────────────────────────────────────────────────

test("空态：isDisabled() 为 true —— 禁用只写在类名里（独立 token `disabled`）", () => {
  const dom = mount(SEND_HTML_DISABLED);
  const el = dom.window.document.querySelector(SELECTORS.sendButton[0]);

  assert.equal(el.disabled, undefined, "div 没有 .disabled");
  assert.equal(el.getAttribute("aria-disabled"), null, "真机不写 aria-disabled");
  assert.match(el.className, /\bdisabled\b/, "所以只能靠类名");

  assert.equal(isDisabled(el), true);
});

test("有字态：isDisabled() 为 false", () => {
  const dom = mount(SEND_HTML_ENABLED);
  const el = dom.window.document.querySelector(SELECTORS.sendButton[0]);
  assert.equal(isDisabled(el), false);
});

// ─────────────────────────────────────────────────────────────────────
// 3 · 生产路径
// ─────────────────────────────────────────────────────────────────────

test("生产路径：有字态点发送控件，不敲 Enter", async () => {
  const dom = mount(SEND_HTML_ENABLED);
  const button = dom.window.document.querySelector(SELECTORS.sendButton[0]);

  let clicks = 0;
  const enters = [];
  button.addEventListener("click", () => { clicks += 1; });
  dom.window.document.addEventListener("keydown", (e) => {
    if (e.key === "Enter") enters.push(e);
  });

  const res = await run({ sendButton: SELECTORS.sendButton, chatInput: SELECTORS.chatInput });

  assert.equal(res.path, "button");
  assert.equal(res.reason, "button-clicked");
  assert.equal(res.clicked, true);
  assert.equal(res.enterDispatched, false);
  assert.equal(clicks, 1);
  assert.equal(enters.length, 0, "点了按钮就不许再敲 Enter");
});

test("生产路径：空态（控件禁用）回落 Enter，reason 是 button-disabled 而不是 no-button", async () => {
  // 空输入：对应「还没注入文字」的时段，此时控件带 disabled 类名
  const dom = mount(SEND_HTML_DISABLED, { filled: false });
  const enters = [];
  dom.window.document.addEventListener("keydown", (e) => {
    if (e.key === "Enter") enters.push(e);
  });

  const res = await run({ sendButton: SELECTORS.sendButton, chatInput: SELECTORS.chatInput });

  assert.equal(res.path, "enter");
  assert.equal(res.reason, "button-disabled");
  assert.equal(enters.length, 1);
});

// ─────────────────────────────────────────────────────────────────────
// 4 · 生成态保护：同一个元素加 stop 类
// ─────────────────────────────────────────────────────────────────────

test("生成中：加了 stop 类的元素不被第一条选择器命中", () => {
  const stopHtml = SEND_HTML_ENABLED.replace(
    'class="send-button-container"',
    'class="send-button-container stop"',
  );
  const dom = mount(stopHtml);
  const doc = dom.window.document;

  assert.equal(
    doc.querySelectorAll(SELECTORS.sendButton[0]).length,
    0,
    "生成中的元素带 stop 类，第一条必须 0 命中 —— 免得点成「停止回答」",
  );
  assert.equal(
    doc.querySelectorAll(SELECTORS.sendButton[1]).length,
    1,
    "兜底那条仍能命中（但生产路径会先看 isDisabled）",
  );
});

// ─────────────────────────────────────────────────────────────────────
// 5 · 防回退
// ─────────────────────────────────────────────────────────────────────

test("adapter 的 sendButton 不再包含那三条模板选择器", () => {
  const sels = SELECTORS.sendButton.join("\n");
  for (const dead of [
    'button[type="submit"]',
    'button[aria-label*="发送"]',
    'button[class*="send"]',
  ]) {
    assert.ok(!sels.includes(dead), `模板选择器 ${dead} 真机 0 命中，不许再回来（N68）`);
  }
});
