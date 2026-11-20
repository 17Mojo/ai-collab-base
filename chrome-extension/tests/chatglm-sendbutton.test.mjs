/**
 * chatglm 的发送控件：绕过 WAF 后按真机工件接通（N68 第四站）
 *
 * ## 怎么绕过 WAF 的（这条本身值得记住）
 *
 * chatglm 的滑块风控**只拦一个路径**：
 *
 *   https://chatglm.cn/main/alltoolsdetail  → 「滑动验证页面」，composer=0
 *   https://chatglm.cn/main                 → 正常，composer=1
 *   https://chatglm.cn/                      → 正常，composer=1
 *
 * 而 adapter 里的平台 URL 恰好是 `alltoolsdetail` ⇒ 只要它被 WAF 拦，
 * 整条链路就是死的（连只读探针都采不到）。
 *
 * ⇒ **绕法不是"破解滑块"，而是换路径**。已改 `tests/platforms.mjs` 里
 * chatglm 的 url 为 `/main`。
 *
 * ## 真机答案（artifact: evidence/sendbtn-discover-2026-11-20.chatglm.json）
 *
 *   <button type="button" class="send-button send-button--disabled …"
 *           aria-label="发送">
 *     <svg class="send-button__icon">…</svg>
 *   </button>
 *
 *   48×32，在 `div.chat-sender > div.input-box-wrapper > div.input-area` 右侧的
 *   `div.send-action` 里（与「深度」模式切换按钮并排）。
 *
 *   空态  class="send-button send-button--disabled …"  cursor:not-allowed  opacity:0.3
 *   有字态 class="send-button …"                       cursor:pointer      opacity:1
 *
 * ## 本文件重点守的一件事
 *
 * **选择器的顺序**：`button[class*="send"]` 真机命中 **33 个**
 * （`send-button` 之外还有一堆同前缀类名），而 `button[aria-label*="发送"]`
 * **恰好 1 个**。唯一命中的那条**必须排在前面** —— 否则 `findElement` 取
 * 首个命中，会点到别的东西，而且**看起来完全正常**（点了个元素，没报错）。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { JSDOM } from "jsdom";

import { installGlobals } from "./adapter-matrix/adapter-test-utils.js";
import { evidencePath } from "./helpers/evidence-path.mjs";
import { findElement, isDisabled } from "../src/platforms/adapter-utils.js";
import { clickSendCore } from "../src/content/send-control.js";
import { SELECTORS } from "../src/platforms/chatglm-adapter.js";

const ARTIFACT = JSON.parse(
  readFileSync(evidencePath("sendbtn-discover-2026-11-20.chatglm.json"), "utf8"),
);

function artifactHtml(side) {
  const t = ARTIFACT.transitions.find((x) => x.key.startsWith("button.send-button"));
  assert.ok(t, "工件里必须有 button.send-button 的状态跃迁记录");
  return t.detail[side].outerHTML;
}

const SEND_HTML_DISABLED = artifactHtml("before"); // 空态
const SEND_HTML_ENABLED = artifactHtml("after"); // 有字态

const COMPOSER_HTML = '<textarea class="el-textarea__inner" rows="2" placeholder="处理复杂工作"></textarea>';
const COMPOSER_HTML_FILLED =
  '<textarea class="el-textarea__inner" rows="2" placeholder="处理复杂工作">AI 智能体（Agent）到底是什么</textarea>';

function mount(sendHtml, { filled = true } = {}) {
  const dom = new JSDOM(
    `<!doctype html><html><body>
       <div class="chat-sender"><div class="input-box-wrapper"><div class="input-area">
         <div class="el-textarea chat-textarea">${filled ? COMPOSER_HTML_FILLED : COMPOSER_HTML}</div>
         <div class="action-bar"><div class="send-action">${sendHtml}</div></div>
       </div></div></div>
     </body></html>`,
    { url: "https://chatglm.cn/main", pretendToBeVisual: true },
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

test("第一条选择器命中工件里的发送控件，且**只命中一个**", () => {
  for (const [name, html] of [
    ["空态", SEND_HTML_DISABLED],
    ["有字态", SEND_HTML_ENABLED],
  ]) {
    const dom = mount(html);
    const hits = dom.window.document.querySelectorAll(SELECTORS.sendButton[0]);
    assert.equal(hits.length, 1, `${name}：第一条选择器必须命中恰好 1 个`);
  }
});

test("命中的是 button.send-button[aria-label=发送]", () => {
  const dom = mount(SEND_HTML_ENABLED);
  const el = dom.window.document.querySelector(SELECTORS.sendButton[0]);
  assert.equal(el.tagName.toLowerCase(), "button");
  assert.equal(el.getAttribute("aria-label"), "发送");
  assert.match(el.className, /\bsend-button\b/);
  assert.ok(el.querySelector("svg.send-button__icon"), "内部应是 send-button__icon 的 svg");
});

// ─────────────────────────────────────────────────────────────────────
// 2 · 选择器顺序（这条最容易在将来被改坏）
// ─────────────────────────────────────────────────────────────────────

test("唯一命中的那条必须排在最前（class*=send 真机命中 33 个）", () => {
  const dom = mount(SEND_HTML_ENABLED);
  // 模拟真机：再塞几个同前缀的干扰元素
  const decoys = dom.window.document.createElement("div");
  decoys.innerHTML =
    '<button class="send-button-list">x</button>' +
    '<button class="send-button__icon-button">y</button>' +
    '<button class="send-button-panel">z</button>';
  dom.window.document.querySelector(".send-action").prepend(decoys);

  const el = dom.window.document.querySelector(SELECTORS.sendButton[0]);
  assert.ok(el, "第一条必须还能命中");
  assert.equal(
    el.getAttribute("aria-label"),
    "发送",
    "第一条必须命中真正的发送键，而不是那些同前缀的干扰元素",
  );
  assert.ok(
    dom.window.document.querySelectorAll('button[class*="send"]').length > 1,
    "前置条件：真机上确实有多个 class 含 send 的按钮",
  );
});

test("工件记录的选择器计数与当前判断一致", () => {
  // ⚠️ 工件有两种来源（2026-11-20 实测）：
  //   ① 手写的精简版（`selectorCounts` 在顶层）；
  //   ② `sendbtn-discover` 探针生成的完整版（`selectorCounts` 在 `counts` 里）。
  // ⇒ 两种都要读得到。
  // ⚠️ 工件有两种来源（2026-11-20 实测）：
  //   ① 手写的精简版：`selectorCounts` 在**顶层**；
  //   ② `sendbtn-discover` 探针生成的完整版：在 `empty.selectorCounts`。
  // ⇒ 两种都要读得到。
  const c =
    ARTIFACT.selectorCounts ||
    ARTIFACT.counts ||
    ARTIFACT.empty?.selectorCounts ||
    ARTIFACT.typed?.selectorCounts ||
    {};
  assert.ok(Object.keys(c).length > 0, "工件里应当有选择器计数");
  assert.equal(c['button[type="submit"]'], 0, "真机没有 submit 按钮");
  assert.equal(c['button[aria-label*="发送"]'], 1, "aria-label 唯一");
  assert.ok(c['button[class*="send"]'] > 1, "class*=send 会误命中多个 —— 顺序必须讲究");
});

// ─────────────────────────────────────────────────────────────────────
// 3 · 禁用判据：BEM 后缀形态
// ─────────────────────────────────────────────────────────────────────

test("空态：isDisabled() 为 true —— 禁用是 BEM 后缀 `send-button--disabled`", () => {
  const dom = mount(SEND_HTML_DISABLED);
  const el = dom.window.document.querySelector(SELECTORS.sendButton[0]);

  assert.equal(el.disabled, false, "真机不写原生 disabled（它写的是 false）");
  assert.equal(el.getAttribute("aria-disabled"), null, "真机不写 aria-disabled");
  assert.match(el.className, /send-button--disabled/, "禁用只写在类名里");

  assert.equal(isDisabled(el), true);
});

test("有字态：isDisabled() 为 false", () => {
  const dom = mount(SEND_HTML_ENABLED);
  const el = dom.window.document.querySelector(SELECTORS.sendButton[0]);
  assert.equal(isDisabled(el), false);
});

// ─────────────────────────────────────────────────────────────────────
// 4 · 生产路径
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
  assert.equal(clicks, 1);
  assert.equal(enters.length, 0);
});

test("生产路径：空态（控件禁用）回落 Enter，reason 是 button-disabled", async () => {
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
// 5 · 防回退
// ─────────────────────────────────────────────────────────────────────

test("adapter 的 sendButton 不再包含 button[type=submit]（真机 0 命中）", () => {
  const sels = SELECTORS.sendButton.join("\n");
  assert.ok(!sels.includes('button[type="submit"]'), "真机 0 命中，不许再回来");
});

// ─────────────────────────────────────────────────────────────────────
// 6 · 消息选择器（改版后）
// ─────────────────────────────────────────────────────────────────────

test("messageList 用精确类名，不用 [class*=message]（真机命中 27 个，多为侧栏历史）", () => {
  const sel = SELECTORS.messageList;
  assert.ok(
    sel.includes("div.assistant-message-item"),
    "第一条必须是 AI 消息容器的精确类名（真机实测结构）",
  );
  assert.ok(
    !sel.includes('[class*="message"]'),
    "`[class*=message]` 真机命中 27 个（侧栏历史）⇒ countGrew 恒 false ⇒ 每次 Response timeout",
  );
});

test("旧的 .answer-content-wrap 保留但排在后面（站点改版后它恒 0 命中，但保留无害）", () => {
  const sel = SELECTORS.messageList;
  const iNew = sel.indexOf("div.assistant-message-item");
  const iOld = sel.indexOf(".answer-content-wrap");
  assert.ok(iOld >= 0, "旧选择器保留（万一站点回滚）");
  assert.ok(iNew < iOld, "新的必须排在前面");
});

test("messageContent 认 assistant-message-item__content-box", () => {
  assert.ok(
    SELECTORS.messageContent.includes(".assistant-message-item__content-box"),
    "正文容器必须能被认出来（extractMessageContent 的「先看自身」规则）",
  );
});

// ─────────────────────────────────────────────────────────────────────
// 7 · 生成态：按钮变「停止生成」，typing 判据必须认它
// ─────────────────────────────────────────────────────────────────────

test("生成中发送键变「停止生成」⇒ 选择器必须排除它（否则会点成停止回答）", () => {
  const dom = mount(SEND_HTML_ENABLED);
  const doc = dom.window.document;
  // 造出生成态：同一个按钮加 --stop 类、aria-label 改成「停止生成」
  const btn = doc.querySelector(SELECTORS.sendButton[0]);
  btn.className = "send-button send-button--stop el-tooltip__trigger";
  btn.setAttribute("aria-label", "停止生成");

  assert.equal(
    doc.querySelectorAll(SELECTORS.sendButton.join(",")).length,
    0,
    "生成态的「停止生成」按钮不能被 sendButton 命中 —— 否则会点成停止回答",
  );
});

test("typingIndicator 必须认改版后的三个生成态信号（旧的四条已失效）", () => {
  const t = SELECTORS.typingIndicator;
  for (const sel of [
    "button.send-button--stop",
    ".assistant-message-item__thinking-text",
    "p.loading",
  ]) {
    assert.ok(t.includes(sel), `typingIndicator 必须包含 ${sel}（2026-11-20 真机实测）`);
  }
  // 新的必须排在旧的前面（旧的恒 0 命中）
  assert.ok(
    t.indexOf("button.send-button--stop") < t.indexOf('button[ga-data="stop"]'),
    "新的判据必须排在旧判据前面 —— 旧的恒 0 命中",
  );
});

test("chatglm 的平台 URL 不能是被 WAF 拦的路径（2026-11-20 实测）", async () => {
  const { PLATFORMS } = await import("./platforms.mjs");
  const glm = PLATFORMS.find((p) => p.id === "chatglm");
  assert.ok(glm);
  // `/main/alltoolsdetail` 会被 WAF 滑块拦（标题变「滑动验证页面」、composer=0）。
  // `/` 与 `/main` 都正常 —— 实测两者都有发送键与输入框。
  assert.ok(
    !glm.url.includes("alltoolsdetail"),
    `chatglm 的 URL 不能是 alltoolsdetail —— 那个路径会被 WAF 滑块拦（2026-11-20 实测）：${glm.url}`,
  );
});
