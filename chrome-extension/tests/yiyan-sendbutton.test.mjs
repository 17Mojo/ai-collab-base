/**
 * yiyan 的发送控件：从「模板选择器 0 命中」到「按真机工件接通」（N68 第三站）
 *
 * ## 缺陷形状
 *
 * 与 yuanbao / kimi 同源：adapter 的 `sendButton` 是铺 11 站时抄下来的模板
 *
 *   button[type="submit"] / button[aria-label*="发送"] / button[class*="send"] / button[data-send]
 *
 * 真机上一条都不命中 —— 本站发送键是 `<img>`，既不是 button，也没有 send 类名。
 *
 * ## 真机答案（artifact: evidence/sendbtn-discover-2026-11-20.yiyan.json）
 *
 *   <span class="ci-submit-button">
 *     <img id="ci-submit-button-ai" src=".../send-icon_1750678058000.svg"
 *          alt="" data-focus-input="noAgain" class="ci-submit-button-ai-active">
 *   </span>
 *
 *   36×36，输入容器（818×138）右下角，rightGap=12 / bottomGap=12
 *
 * ## yiyan 与另两站的**关键差异**（本文件重点）
 *
 *   yuanbao：空态类名带 `SendButton_disabled__v1PnQ`（CSS Modules）
 *   kimi  ：空态类名带独立 token `disabled`
 *   yiyan：**两态签名完全一致** —— 都是 `cursor:pointer`，没有 disabled 类名、
 *          没有 aria-disabled、没有 disabled 属性。
 *
 * ⇒ `isDisabled()` 对 yiyan 的发送键**恒返回 false**。
 * ⇒ 所以「空输入时也去点那个发送图标」在 yiyan 上是**真实会发生的**，
 *    而回执还会记成 `path:"button"`，看起来「按钮路径跑通了」。
 *
 * 这条由 `send-control.js` 的 `composer-empty` 守卫兜住（见
 * `tests/send-control.test.mjs` 的「空输入守卫」那三条）。本文件验证
 * **选择器能唯一命中真机工件的那个元素**，以及 **有字态走按钮、空态不走**。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { JSDOM } from "jsdom";

import { installGlobals } from "./adapter-matrix/adapter-test-utils.js";
import { evidencePath } from "./helpers/evidence-path.mjs";
import { findElement, isDisabled } from "../src/platforms/adapter-utils.js";
import { clickSendCore } from "../src/content/send-control.js";
import { SELECTORS } from "../src/platforms/yiyan-adapter.js";

const ARTIFACT = JSON.parse(
  readFileSync(evidencePath("sendbtn-discover-2026-11-20.yiyan.json"), "utf8"),
);

/** 从工件的「容器右下角」通路里取发送键（不自己手写 DOM） */
function artifactHtml() {
  const br = ARTIFACT.bottomRight || [];
  const hit = br.find((b) => /ci-submit-button-ai/.test(b.key) || /ci-submit-button-ai/.test(b.cls || ""));
  assert.ok(hit, "工件的右下角通路里必须有 ci-submit-button-ai");
  return hit.outerHTML;
}

const SEND_HTML = artifactHtml();

const COMPOSER_HTML = '<textarea class="ci-textarea" rows="2"></textarea>';
const COMPOSER_HTML_FILLED =
  '<textarea class="ci-textarea" rows="2">AI 智能体（Agent）到底是什么</textarea>';

function mount(sendHtml, { filled = true } = {}) {
  const dom = new JSDOM(
    `<!doctype html><html><body>
       <div class="ci-container">${filled ? COMPOSER_HTML_FILLED : COMPOSER_HTML}
         <span class="ci-submit-button">${sendHtml}</span>
       </div>
     </body></html>`,
    { url: "https://yiyan.baidu.com/", pretendToBeVisual: true },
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

test("选择器命中工件里的发送控件，且**只命中一个**", () => {
  const dom = mount(SEND_HTML);
  const hits = dom.window.document.querySelectorAll(SELECTORS.sendButton[0]);
  assert.equal(hits.length, 1, "第一条选择器必须命中恰好 1 个");

  const all = dom.window.document.querySelectorAll(SELECTORS.sendButton.join(","));
  assert.equal(all.length, 1, "全部选择器合起来也只能命中 1 个");
});

test("命中的是 img#ci-submit-button-ai", () => {
  const dom = mount(SEND_HTML);
  const el = dom.window.document.querySelector(SELECTORS.sendButton[0]);
  assert.equal(el.tagName.toLowerCase(), "img");
  assert.equal(el.id, "ci-submit-button-ai");
  assert.match(el.className, /ci-submit-button-ai-active/);
  assert.match(el.getAttribute("src"), /send-icon/, "图标本身就该叫 send-icon");
});

// ─────────────────────────────────────────────────────────────────────
// 2 · yiyan 的特有事实：两态无差别 ⇒ isDisabled 恒 false
// ─────────────────────────────────────────────────────────────────────

test("yiyan 的发送键没有任何禁用表达 —— isDisabled() 恒为 false（这就是需要空输入守卫的原因）", () => {
  const dom = mount(SEND_HTML);
  const el = dom.window.document.querySelector(SELECTORS.sendButton[0]);

  assert.equal(el.disabled, undefined, "img 没有 .disabled");
  assert.equal(el.getAttribute("aria-disabled"), null, "真机不写 aria-disabled");
  assert.doesNotMatch(el.className, /disabled/, "真机类名里也没有 disabled");

  assert.equal(isDisabled(el), false, "所以只能靠「输入框有没有字」来判该不该发");
});

// ─────────────────────────────────────────────────────────────────────
// 3 · 生产路径
// ─────────────────────────────────────────────────────────────────────

test("生产路径：有字态点发送控件，不敲 Enter", async () => {
  const dom = mount(SEND_HTML);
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
  assert.equal(clicks, 1);
  assert.equal(enters.length, 0);
});

test("生产路径：空输入不点按钮，reason 是 composer-empty（yiyan 专属的坑）", async () => {
  const dom = mount(SEND_HTML, { filled: false });
  const button = dom.window.document.querySelector(SELECTORS.sendButton[0]);

  let clicks = 0;
  button.addEventListener("click", () => { clicks += 1; });

  const res = await run({ sendButton: SELECTORS.sendButton, chatInput: SELECTORS.chatInput });

  assert.equal(res.reason, "composer-empty");
  assert.equal(res.clicked, false);
  assert.equal(clicks, 0, "输入框没字就不许点那个发送图标");
});

// ─────────────────────────────────────────────────────────────────────
// 4 · 防回退
// ─────────────────────────────────────────────────────────────────────

test("adapter 的 sendButton 不再包含那四条模板选择器", () => {
  const sels = SELECTORS.sendButton.join("\n");
  for (const dead of [
    'button[type="submit"]',
    'button[aria-label*="发送"]',
    'button[class*="send"]',
    "button[data-send]",
  ]) {
    assert.ok(!sels.includes(dead), `模板选择器 ${dead} 真机 0 命中，不许再回来（N68）`);
  }
});

test("探针的「右下角」通路能唯一指出 yiyan 的发送键（防止探针以后退化成只看跃迁）", () => {
  const br = ARTIFACT.bottomRight || [];
  assert.ok(br.length >= 1, "工件必须记下容器右下角的控件");
  const hits = br.filter((b) => /ci-submit-button-ai/.test(b.key) || /ci-submit-button-ai/.test(b.cls || ""));
  assert.equal(hits.length, 1, "右下角只能有一个发送键候选");
  assert.ok(
    hits[0].rightGap <= 60 && hits[0].bottomGap <= 60,
    "发送键必须在容器右下角（判据本身）",
  );
});
