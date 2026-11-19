/**
 * deepseek 的发送链路：**按钮 + Enter 双路径，两段都有守护**（N54 → N60 → N64）。
 *
 * ## 演进（三段，别读混）
 *
 * 1. **N54（2026-11-19 A3）**：四条 `button[...]` 选择器在真机上一命中都没有，
 *    于是清空成 `[]`，只剩 Enter 兜底；当时那条兜底**一行测试都没有**——
 *    "一直能用"是运气，不是验证。这一步补上了 7 条守护。
 * 2. **N60（2026-11-19 18:56）**：补采到发送区工件，发现
 *    ① 真机确实 0 个 `<button>`（原结论对）；② 但发送控件是 `div[role="button"]`，
 *    N54 里"没有 role"那半句是错的（当时看的是箭头本身 `div.ds-icon`）。
 * 3. **N64（2026-11-19 19:0x，本文件同步）**：按工件把选择器填回去，
 *    Enter 兜底**保留**。
 *
 * ## 现在守什么
 *
 *   1. 选择器形状**必须与工件对得上**：用工件里记录的 class 串构造元素反验选择器，
 *      并确认它**不**命中左侧胶囊控件（那是放宽选择器最容易撞上的诱饵）；
 *   2. `getSendButton()` 在按工件重建的 fixture 上命中**且只命中**标注的那一个；
 *   3. `clickSend()` 真的把 Enter keydown 派发到**输入框**，事件形状正确
 *      （type / key / code / bubbles 一个都不能少）；
 *   4. 事件会**冒泡到 document**（真机把监听挂在祖先上，不冒泡就收不到）；
 *   5. 没输入框时不抛错也不乱发键；
 *   6. 按钮分支：可点则点、不敲 Enter（两条一起发 = 重复发送）；
 *   7. 按钮**禁用**时回落 Enter —— 注意真机的发送控件是 `div`，
 *      **没有 `.disabled` 属性**，所以禁用态要靠 `ds-button--disabled` / `aria-disabled` 判。
 *
 * ⚠️ 别把「矩阵绿」读成「发送区已按真机还原」：矩阵只证明 fixture 与选择器自洽。
 * 真正独立的见证是第 1 条（工件反验）与真机 L2 一轮。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { JSDOM } from "jsdom";

import { loadFixture } from "./adapter-matrix/adapter-test-utils.js";
import { evidencePath } from "./helpers/evidence-path.mjs";
import { SELECTORS, default as DeepSeekAdapter } from "../src/platforms/deepseek-adapter.js";

/** 装一份 deepseek 的手写 fixture，返回 {window, doc, adapter}。 */
function setup() {
  const dom = loadFixture("deepseek", "chat.deepseek.com");
  return { window: dom.window, doc: dom.window.document, adapter: new DeepSeekAdapter() };
}

/**
 * 在 document 上收集冒泡上来的 keydown。
 *
 * **必须是冒泡阶段（第三个参数 false/省略）**：写成 `true` 是捕获阶段，
 * 捕获会在事件下行时无条件调用，`bubbles:false` 也照样触发——
 * 那样测的就不是「冒泡」，而是「有祖先监听」。2026-11-19 踩过一次：
 * 变异锚「Enter 不再冒泡」在这条用例下**存活**，才发现用例写反了。
 */
function spyKeydown(doc) {
  const seen = [];
  doc.addEventListener("keydown", (e) => seen.push(e));
  return seen;
}

// ─────────────────────────────────────────────────────────────────────
// 1 · 选择器：按 N60 工件写，并用工件反验（这是独立见证，不是自证循环）
// ─────────────────────────────────────────────────────────────────────

// 工件路径走 evidencePath()，不写死 `../../`：变异器把 tests/ 复制到
// `.mutation-tmp/` 下再跑，写死的相对路径在那里会指向不存在的目录，
// 于是这条用例因 ENOENT 变红 ⇒ 变异被**假杀**（详见 tests/helpers/evidence-path.mjs）。
const ARTIFACT = evidencePath("deepseek-composer-2026-11-19.json");

/** 从工件里取出输入行内所有 `role=button` 祖先的 class 串。 */
function artifactButtonClasses() {
  const raw = readFileSync(ARTIFACT, "utf-8");
  const data = JSON.parse(raw);
  const items = data?.inputRow?.items || [];
  return items
    .map((it) => it?.parent)
    .filter((p) => p && p.role === "button" && typeof p.cls === "string")
    .map((p) => p.cls);
}

test("选择器必须是「role=button + primary + circle」三段，少一段都不唯一", () => {
  assert.equal(SELECTORS.sendButton.length, 1, "只留一条，且必须来自工件");
  const sel = SELECTORS.sendButton[0];
  for (const part of ['[role="button"]', "ds-button--primary", "ds-button--circle"]) {
    assert.ok(sel.includes(part), `选择器缺少 ${part} —— 缺了它就不再唯一（见 N60 工件）`);
  }
});

test("工件反验：选择器命中工件记录的发送控件，且不命中左侧胶囊", () => {
  const classes = artifactButtonClasses();
  assert.ok(classes.length >= 2, `工件里应有至少 2 个 role=button（发送 + 左侧胶囊），实际 ${classes.length}`);

  const sel = SELECTORS.sendButton[0];
  const hits = classes.filter((cls) => {
    const dom = new JSDOM(`<div role="button" class="${cls}"></div>`);
    return dom.window.document.querySelector("div").matches(sel);
  });

  assert.equal(
    hits.length,
    1,
    `选择器在工件记录的 ${classes.length} 个 role=button 里应恰好命中 1 个（发送按钮），` +
      `实际命中 ${hits.length} 个。命中 2 个 = 选择器太宽（撞上左侧胶囊）；` +
      `命中 0 个 = 与工件脱节（工件可能过期，或选择器写错）。`,
  );
  assert.match(hits[0], /ds-button--circle/, "命中的应当是圆形主按钮（发送）");
});

test("getSendButton() 命中且只命中 fixture 标注的那一个", () => {
  const { doc, adapter } = setup();
  const annotated = doc.querySelectorAll('[data-role="send-button"]');
  assert.equal(annotated.length, 1, "fixture 应标注恰好 1 个发送控件");

  const el = adapter.getSendButton();
  assert.ok(el, "按工件重建 fixture 后，选择器必须能命中");
  assert.equal(el, annotated[0], "命中的必须是标注的那一个，不是同行的其他 ds-button");
  assert.equal(el.tagName.toLowerCase(), "div", "真机上它不是 <button>，fixture 也不许写成 button");
  assert.equal(el.getAttribute("role"), "button", "可点击语义靠 role=button 承载");
});

// ─────────────────────────────────────────────────────────────────────
// 2 · Enter 兜底：这是唯一的活路径，必须钉死
// ─────────────────────────────────────────────────────────────────────

test("clickSend() 把 Enter keydown 派发到输入框（形状：type/key/code/bubbles 一个都不能少）", async () => {
  const { doc, adapter } = setup();
  const input = adapter.getChatInput();
  assert.ok(input, "fixture 里必须有输入框，否则这条测不到东西");

  const got = [];
  input.addEventListener("keydown", (e) => got.push(e));

  await adapter.clickSend();

  assert.equal(got.length, 1, "应当恰好派发一次 keydown");
  const e = got[0];
  assert.equal(e.type, "keydown");
  assert.equal(e.key, "Enter", "只给 code 不给 key 时，部分实现读 event.key 会拿到空串");
  assert.equal(e.code, "Enter");
  assert.equal(e.bubbles, true, "真机把监听挂在祖先上，不冒泡就收不到");
});

test("Enter 事件会冒泡到 document（不是只落在输入框自己身上）", async () => {
  const { doc, adapter } = setup();
  const seen = spyKeydown(doc);

  await adapter.clickSend();

  assert.equal(seen.length, 1, "document 上应当收到冒泡上来的 keydown");
  assert.equal(seen[0].key, "Enter");
  assert.equal(
    seen[0].target,
    adapter.getChatInput(),
    "事件源必须是输入框，不能是 body 或别处",
  );
});

test("没有输入框时：不抛错、也不往别处乱发 Enter（上层会以「等回复超时」暴露）", async () => {
  const { doc, adapter } = setup();
  // 把输入框摘掉，模拟「选择器漂移 / 页面还没渲染好」
  for (const el of doc.querySelectorAll("textarea, [contenteditable='true']")) el.remove();
  assert.equal(adapter.getChatInput(), null, "前提：输入框确实没了");

  const seen = spyKeydown(doc);
  await adapter.clickSend(); // 不该抛

  assert.equal(seen.length, 0, "没有输入框就不该发键——发到 body 上是另一种静默错");
});

// ─────────────────────────────────────────────────────────────────────
// 3 · 按钮分支：现在是死分支，但不许被当死代码删掉
// ─────────────────────────────────────────────────────────────────────

test("若 getSendButton() 能返回按钮，clickSend() 优先点它而不是敲 Enter", async () => {
  const { doc, adapter } = setup();
  const seen = spyKeydown(doc);

  let clicked = 0;
  const fakeButton = { disabled: false, click: () => clicked++ };
  // 只替这一个方法：模拟「N60 补采到工件、选择器被填回去」之后的将来
  adapter.getSendButton = () => fakeButton;

  await adapter.clickSend();

  assert.equal(clicked, 1, "有按钮就该点按钮");
  assert.equal(seen.length, 0, "点了按钮就不该再敲 Enter（两条一起发 = 重复发送）");
});

test("按钮 disabled 时不点，回落到 Enter", async () => {
  const { doc, adapter } = setup();
  const seen = spyKeydown(doc);

  let clicked = 0;
  adapter.getSendButton = () => ({ disabled: true, click: () => clicked++ });

  await adapter.clickSend();

  assert.equal(clicked, 0, "disabled 的按钮点了也没用，不该点");
  assert.equal(seen.length, 1, "应当回落到 Enter");
  assert.equal(seen[0].key, "Enter");
});

test("真机的 div 按钮没有 .disabled 属性，禁用态必须靠 ds-button--disabled 判出来", async () => {
  // 这条是 N64 的关键回归钉子：把 `isDisabled` 退回只读 el.disabled，
  // 真机上那个 div 的 disabled 恒 undefined ⇒ 会去点一个禁用按钮，
  // 什么也不发生，然后一路等到 Response timeout。
  const { doc, adapter } = setup();
  const btn = adapter.getSendButton();
  assert.ok(btn, "fixture 里应当能取到发送控件");
  assert.equal(btn.disabled, undefined, "前提：div 上没有原生 disabled 属性（这正是坑）");
  assert.ok(btn.classList.contains("ds-button--disabled"), "前提：fixture 是空输入态 ⇒ 带禁用类");

  const seen = spyKeydown(doc);
  let clicked = 0;
  btn.addEventListener("click", () => clicked++);

  await adapter.clickSend();

  assert.equal(clicked, 0, "带 ds-button--disabled 的按钮不该被点");
  assert.equal(seen.length, 1, "必须回落到 Enter");
});

test("发送控件可用时：点它，且不额外敲 Enter", async () => {
  const { doc, adapter } = setup();
  const btn = adapter.getSendButton();
  btn.classList.remove("ds-button--disabled"); // 模拟「输入框已有文字」的真机状态

  const seen = spyKeydown(doc);
  let clicked = 0;
  btn.addEventListener("click", () => clicked++);

  await adapter.clickSend();

  assert.equal(clicked, 1, "可用的发送按钮应当被点一次");
  assert.equal(seen.length, 0, "点了按钮就不该再敲 Enter（重复发送）");
});
