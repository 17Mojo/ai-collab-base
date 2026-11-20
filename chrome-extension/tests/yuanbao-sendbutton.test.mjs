/**
 * yuanbao 的发送控件：从「模板选择器 0 命中」到「按真机工件接通」（N68）
 *
 * ## 缺陷形状
 *
 * adapter 里的 `sendButton` 是当初一次性铺 11 站时抄下来的四行模板：
 *
 *   button[type="submit"] / button[aria-label*="发送"] / button[class*="send"] / button[data-send]
 *
 * 真机上一条都不命中 —— 2026-11-19 全量回归（HEAD=7c27337）拿到 `reason: "no-button"`，
 * 7/7 次发送全部落在 Enter 兜底上。而同一轮的 `8/8` 全绿把这件事完全盖住了：
 * 「Enter 能发出去」和「点得到按钮」在回执里长得一样（这也是 N67 要修的东西）。
 *
 * ## 真机答案（artifact: evidence/sendbtn-discover-2026-11-19.yuanbao.json）
 *
 *   div#yuanbao-send-btn[aria-label="发送"]，28×28，输入容器（924×97）右下角
 *   空态类名：SendButton_sendButton__g3Lcb SendButton_disabled__v1PnQ SendButton_sendNot__sUMPk
 *   有字态类名：SendButton_sendButton__g3Lcb
 *
 * 两条反直觉的地方，都由本文件钉住：
 *   ① **它是 div 不是 button** —— 所以四条 `button[...]` 必然 0 命中；
 *   ② 禁用**只靠 CSS Modules 类名**，没有 `disabled`、没有 `aria-disabled`
 *      ⇒ `isDisabled()` 必须认得 `_disabled__<hash>`，否则空态也会被判成可点。
 *
 * ## 本文件守什么
 *
 *   1. 工件反验：用工件里的 outerHTML 构造元素，选择器必须命中**且唯一**（自证循环的出口）；
 *   2. 禁用判据：工件空态 `isDisabled()===true`，有字态 `false`；
 *   3. 生产路径：有字态 ⇒ `path:"button"`；空态 ⇒ 回落 Enter 且 `reason:"button-disabled"`
 *      （不是 `no-button` —— 两个原因必须能区分，否则「选择器坏了」与「输入是空的」混成一条）；
 *   4. 生成态保护：同一元素在生成中 aria-label 变成「停止回答」，带标签的第一条选择器
 *      必须 0 命中，避免把「发送」点成「停止生成」；
 *   5. 防回退：adapter 源码里不许再出现那四条模板选择器。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { JSDOM } from "jsdom";

import { installGlobals, loadFixture } from "./adapter-matrix/adapter-test-utils.js";
import { evidencePath } from "./helpers/evidence-path.mjs";
import { findElement, isDisabled } from "../src/platforms/adapter-utils.js";
import { clickSendCore } from "../src/content/send-control.js";
import { SELECTORS, default as YuanbaoAdapter } from "../src/platforms/yuanbao-adapter.js";

const ARTIFACT = JSON.parse(
  readFileSync(evidencePath("sendbtn-discover-2026-11-19.yuanbao.json"), "utf8"),
);

/** 从工件里取某个跃迁目标在某一侧的 outerHTML（不自己手写 DOM） */
function artifactHtml(side) {
  const t = ARTIFACT.transitions.find((x) => x.key.startsWith("div#yuanbao-send-btn"));
  assert.ok(t, "工件里必须有 div#yuanbao-send-btn 的状态跃迁记录");
  return t.detail[side].outerHTML;
}

const SEND_HTML_DISABLED = artifactHtml("before"); // 空态
const SEND_HTML_ENABLED = artifactHtml("after"); // 有字态

// 输入框形状：空态（控件禁用）与有字态（控件可点）**输入框内容不同**。
// 生产路径是先注入再点，所以「有字态」才有字；「空态」对应「还没注入」。
const COMPOSER_HTML = '<div class="ql-editor" contenteditable="true" role="textbox"></div>';
const COMPOSER_HTML_FILLED = '<div class="ql-editor" contenteditable="true" role="textbox">AI 智能体（Agent）到底是什么</div>';

/** 装一份真机形状的页面；顺序按真机来（输入框在前、控件在后） */
function mount(sendHtml, { ariaLabel, filled = true } = {}) {
  const html = ariaLabel
    ? sendHtml.replace('aria-label="发送"', `aria-label="${ariaLabel}"`)
    : sendHtml;
  const dom = new JSDOM(
    `<!doctype html><html><body>
       <div class="new-framework-input_searchContent__YopMv">${filled ? COMPOSER_HTML_FILLED : COMPOSER_HTML}${html}</div>
     </body></html>`,
    { url: "https://yuanbao.tencent.com/", pretendToBeVisual: true },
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
// 1 · 工件反验：选择器认不认得真机拍下来的那个元素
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

test("命中的是 div#yuanbao-send-btn，不是某个 <button>", () => {
  const dom = mount(SEND_HTML_ENABLED);
  const el = dom.window.document.querySelector(SELECTORS.sendButton[0]);
  assert.equal(el.tagName.toLowerCase(), "div");
  assert.equal(el.id, "yuanbao-send-btn");
  assert.equal(el.getAttribute("aria-label"), "发送");
});

// ─────────────────────────────────────────────────────────────────────
// 2 · 禁用判据：真机的禁用只写在类名里
// ─────────────────────────────────────────────────────────────────────

test("空态：isDisabled() 为 true —— 尽管它没有 disabled 属性、也没有 aria-disabled", () => {
  const dom = mount(SEND_HTML_DISABLED);
  const el = dom.window.document.querySelector(SELECTORS.sendButton[0]);

  // 先把「为什么必须靠类名」这件事本身钉住：前两条判据在真机上都是空的
  assert.equal(el.disabled, undefined, "div 没有 .disabled");
  assert.equal(el.getAttribute("aria-disabled"), null, "真机不写 aria-disabled");
  assert.match(el.className, /disabled/, "所以只能靠类名");

  assert.equal(isDisabled(el), true);
});

test("有字态：isDisabled() 为 false", () => {
  const dom = mount(SEND_HTML_ENABLED);
  const el = dom.window.document.querySelector(SELECTORS.sendButton[0]);
  assert.equal(isDisabled(el), false);
});

// ─────────────────────────────────────────────────────────────────────
// 3 · 生产路径：有字态点按钮，空态回落 Enter 且原因可区分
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
  assert.equal(clicks, 1, "必须只点一次");
  assert.equal(enters.length, 0, "点了按钮就不许再敲 Enter（会重复发送）");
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
  assert.equal(
    res.reason,
    "button-disabled",
    "「按钮找到了但禁用」与「按钮根本没找到」必须能区分开",
  );
  assert.equal(enters.length, 1, "回落必须真的派发 Enter");
});

// ─────────────────────────────────────────────────────────────────────
// 4 · 生成态：同一个元素此时叫「停止回答」，不许被当成发送键
// ─────────────────────────────────────────────────────────────────────

test("生成中：带标签的第一条选择器 0 命中，不带标签的兜底才命中", () => {
  const dom = mount(SEND_HTML_ENABLED, { ariaLabel: "停止回答" });
  const doc = dom.window.document;

  assert.equal(
    doc.querySelectorAll(SELECTORS.sendButton[0]).length,
    0,
    "生成中的 aria-label 不是「发送」，第一条就不该命中 —— 免得把发送点成停止",
  );
  assert.equal(
    doc.querySelectorAll(SELECTORS.sendButton[1]).length,
    1,
    "第二条是不带标签的兜底，仍能命中",
  );
});

// ─────────────────────────────────────────────────────────────────────
// 5 · 防回退：模板选择器不许再回来
// ─────────────────────────────────────────────────────────────────────

test("adapter 的 sendButton 不再包含那四条模板选择器", () => {
  const sels = SELECTORS.sendButton.join("\n");
  for (const dead of [
    'button[type="submit"]',
    'button[aria-label*="发送"]',
    'button[class*="send"]',
    "button[data-send]",
  ]) {
    assert.ok(
      !sels.includes(dead),
      `模板选择器 ${dead} 在真机上 0 命中，不许再回来当兜底（N68）`,
    );
  }
});

test("矩阵 fixture 标注的 send-button 必须被命中且唯一", () => {
  const dom = loadFixture("yuanbao", "yuanbao.tencent.com");
  const doc = dom.window.document;
  const marked = doc.querySelectorAll('[data-role="send-button"]');
  assert.equal(marked.length, 1, "fixture 必须标注恰好 1 个发送控件");

  const adapter = new YuanbaoAdapter();
  installGlobals(dom.window);
  const found = adapter.getSendButton();
  assert.ok(found, "adapter 必须能在 fixture 上找到发送控件");
  assert.equal(found, marked[0], "找到的必须是 fixture 标注的那一个");
});
