/**
 * **生产发送路径**的守护（N65，2026-11-19）。
 *
 * ## 为什么这个文件比 deepseek-clicksend.test.mjs 更要紧
 *
 * `deepseek-clicksend.test.mjs` 守的是 `DeepSeekAdapter.clickSend()`。
 * 那个方法在 `src/` 里**没有任何生产调用点**（`grep -rn "\.clickSend(" src/` 为 0），
 * 真正跑在浏览器里的是 `content-script.js` 的 `handleClickSend()` →
 * `pack-executor` 的 `SEND_TO_AI` → `handleSendToAI()`。
 *
 * 也就是说：改动前「守卫最密的函数不在调用链上，在调用链上的那个函数一行测试都没有」。
 * 本文件把后者抽成 `src/content/send-control.js` 之后才测得到。
 *
 * ## DOM 从哪来（不许手搓）
 *
 * 三条用例的形状全部取自**真机工件**，不是照选择器写的：
 *   - `evidence/sendbtn-live-2026-11-19.deepseek.json`
 *       `empty.sendInner.outerHTML` —— 空输入时的发送控件（带 `ds-button--disabled`）
 *       `typed.sendInner.outerHTML` —— 注入草稿后的同一个控件（`--disabled` 消失）
 *       `typed.variantCounts.only_ds_button.firstCls` —— 放宽选择器后第一个命中的
 *         **诱饵**（左侧胶囊控件）的类名
 *   - `evidence/deepseek-composer-2026-11-19.json` —— 输入区行结构
 *
 * 手搓 DOM 再用它验自己写的选择器，就是 N59 那个自证循环。这里刻意避开。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { JSDOM } from "jsdom";

import { installGlobals } from "./adapter-matrix/adapter-test-utils.js";
import { evidencePath } from "./helpers/evidence-path.mjs";
import { findElement, isDisabled } from "../src/platforms/adapter-utils.js";
import {
  clickSendCore,
  getLastSend,
  getSendTally,
  resetLastSend,
} from "../src/content/send-control.js";
import { SELECTORS } from "../src/platforms/deepseek-adapter.js";

const readJson = (name) => JSON.parse(readFileSync(evidencePath(name), "utf8"));

const LIVE = readJson("sendbtn-live-2026-11-19.deepseek.json");

/** 真机空态：发送控件带 `ds-button--disabled` */
const SEND_HTML_DISABLED = LIVE.empty.sendInner.outerHTML;
/** 真机有字态：同一个控件，`--disabled` 消失 */
const SEND_HTML_ENABLED = LIVE.typed.sendInner.outerHTML;
/** 放宽到只认 `ds-button` 时第一个命中的诱饵（左侧胶囊控件）的类名 */
const DECOY_CLASS = LIVE.typed.variantCounts.only_ds_button.firstCls;

/**
 * 输入框形状。**默认是空的** —— 这一点在 2026-11-20 之前是隐形的：
 * 生产路径 `handleInjectText()` 先注入、`handleClickSend()` 再点，
 * 所以真实运行时输入框里有字；但这些 fixture 从来没写过字，
 * 于是它们实际测的是「空输入也去点按钮」这个**生产中不存在的前提**。
 *
 * 现在 `send-control.js` 加了「空输入不点按钮」的守卫（`reason:"composer-empty"`），
 * 这些测试必须显式声明自己有字，否则测的是错的场景。
 */
const COMPOSER_HTML = '<textarea placeholder="给 DeepSeek 发送消息" rows="2"></textarea>';
const COMPOSER_HTML_FILLED =
  '<textarea placeholder="给 DeepSeek 发送消息" rows="2">AI 智能体（Agent）到底是什么</textarea>';

/**
 * 装一份真机形状的页面。
 *
 * 输入框在前、发送控件在后 —— 顺序按真机 DOM 来（`findElement` 取首个命中，
 * 顺序错了会掩盖「选择器同时命中两个」这类问题）。
 *
 * @param {string} sendHtml
 * @param {{filled?: boolean}} [opts] `filled:true` 表示输入框里有字（生产的真实前提）
 */
function mount(sendHtml, { filled = true } = {}) {
  const dom = new JSDOM(
    `<!doctype html><html><body><div class="_020ab5b">${filled ? COMPOSER_HTML_FILLED : COMPOSER_HTML}${sendHtml}</div></body></html>`,
    { url: "https://chat.deepseek.com/", pretendToBeVisual: true },
  );
  installGlobals(dom.window);
  return dom;
}

/** 收集点击与 Enter。**冒泡阶段**监听：捕获阶段测不出 bubbles 是否正确。 */
function spy(doc, button) {
  const hits = { clicks: 0, enters: [] };
  if (button) button.addEventListener("click", () => { hits.clicks += 1; });
  doc.addEventListener("keydown", (e) => { if (e.key === "Enter") hits.enters.push(e); });
  return hits;
}

const run = (config) =>
  clickSendCore({ document: globalThis.document, config, findElement, isDisabled, delay: async () => {} });

// ─────────────────────────────────────────────────────────────────────
// 0 · 空输入守卫（2026-11-20）
//
// yiyan 的发送键 `img#ci-submit-button-ai` 两态签名完全一致（都是 cursor:pointer），
// 没有 disabled 类名、没有 aria-disabled ⇒ `isDisabled()` 对它恒返回 false。
// 没有这道守卫，空输入时就会去点那个点不动的假按钮，而回执还会记成
// `path:"button"` —— 看起来「按钮路径跑通了」，实际什么都没发出去。
// ─────────────────────────────────────────────────────────────────────

test("空输入 + 按钮没写禁用态：不点按钮，reason 是 composer-empty", async () => {
  const dom = mount(SEND_HTML_ENABLED, { filled: false });
  const button = dom.window.document.querySelector(SELECTORS.sendButton[0]);
  assert.ok(button, "工件的按钮必须被命中");
  // 先把前提钉住：这个控件**没有**任何禁用表达
  assert.equal(isDisabled(button), false, "deepseek 控件在有字态是可点的 —— 但输入框是空的");

  const hits = spy(dom.window.document, button);
  const res = await run({ sendButton: SELECTORS.sendButton, chatInput: ["textarea"] });

  assert.equal(res.path, "enter");
  assert.equal(res.reason, "composer-empty");
  assert.equal(res.clicked, false, "输入框没字就不许点发送");
  assert.equal(hits.clicks, 0);
  assert.equal(hits.enters.length, 0, "也没派发 Enter —— 这一步只是「现在不该发」");
});

test("按钮禁用时优先报 button-disabled，而不是 composer-empty", async () => {
  // 两者同时成立（按钮禁用 + 输入框空）时，button-disabled 信息量更大：
  // 前者说明选择器是通的，后者可能只是还没注入文字。
  const dom = mount(SEND_HTML_DISABLED, { filled: false });
  const res = await run({ sendButton: SELECTORS.sendButton, chatInput: ["textarea"] });
  assert.equal(res.reason, "button-disabled");
});

test("contenteditable 型输入框（yuanbao / kimi）也认得有没有字", async () => {
  const dom = new JSDOM(
    `<!doctype html><html><body><div class="wrap">
       <div class="ql-editor" contenteditable="true" role="textbox">   </div>
       <button type="submit">发送</button>
     </div></body></html>`,
    { url: "https://yuanbao.tencent.com/", pretendToBeVisual: true },
  );
  installGlobals(dom.window);
  const emptyRes = await clickSendCore({
    document: dom.window.document,
    config: { sendButton: ['button[type="submit"]'], chatInput: ['div[contenteditable="true"]'] },
    findElement,
    isDisabled,
    delay: async () => {},
  });
  assert.equal(emptyRes.reason, "composer-empty");

  // 填上字之后就该走按钮路径
  dom.window.document.querySelector('div[contenteditable="true"]').textContent = "有字了";
  const filledRes = await clickSendCore({
    document: dom.window.document,
    config: { sendButton: ['button[type="submit"]'], chatInput: ['div[contenteditable="true"]'] },
    findElement,
    isDisabled,
    delay: async () => {},
  });
  assert.equal(filledRes.path, "button");
});

// ─────────────────────────────────────────────────────────────────────
// 1 · 有字态：点按钮，且**不**再敲 Enter
// ─────────────────────────────────────────────────────────────────────

test("生产路径：有字态（工件形状）点发送控件，不敲 Enter", async () => {
  const dom = mount(SEND_HTML_ENABLED);
  const button = dom.window.document.querySelector(SELECTORS.sendButton[0]);
  assert.ok(button, "工件里的有字态控件必须被选择器命中");
  const hits = spy(dom.window.document, button);

  const res = await run({ sendButton: SELECTORS.sendButton, chatInput: ["textarea"] });

  assert.equal(res.path, "button");
  assert.equal(res.reason, "button-clicked");
  assert.equal(hits.clicks, 1, "必须真的点了按钮");
  // 两条路径一起走 = 同一条消息发两次。这条断言就是防那个。
  assert.equal(hits.enters.length, 0, "点了按钮就不该再派发 Enter");
});

// ─────────────────────────────────────────────────────────────────────
// 2 · 空态：回落 Enter —— 旧实现正是在这里失效的
// ─────────────────────────────────────────────────────────────────────

test("生产路径：空态（带 ds-button--disabled）回落 Enter，绝不点禁用控件", async () => {
  const dom = mount(SEND_HTML_DISABLED);
  const button = dom.window.document.querySelector(SELECTORS.sendButton[0]);
  assert.ok(button, "禁用态也要先能命中，否则测的就不是禁用而是「没有按钮」");
  const hits = spy(dom.window.document, button);

  // 根因钉子：div 没有 .disabled，`!button.disabled` 恒为 true。
  // 这条断言一旦变红，说明站点把发送控件改成了真 <button>，注释与判据要一起复核。
  assert.equal(
    button.disabled,
    undefined,
    "div 上取 .disabled 应为 undefined —— 这正是 `!button.disabled` 判据失效的原因",
  );

  const res = await run({ sendButton: SELECTORS.sendButton, chatInput: ["textarea"] });

  assert.equal(res.path, "enter");
  assert.equal(res.reason, "button-disabled");
  assert.equal(hits.clicks, 0, "禁用控件不许点（点了也不会发出去，还会吞掉兜底）");
  assert.equal(hits.enters.length, 1, "必须回落到 Enter");

  const ev = hits.enters[0];
  assert.equal(ev.key, "Enter");
  assert.equal(ev.code, "Enter");
  assert.equal(ev.bubbles, true, "真机把 keydown 挂在祖先上，不冒泡就收不到");
  assert.equal(ev.target.tagName, "TEXTAREA", "Enter 必须派发到输入框");
});

// ─────────────────────────────────────────────────────────────────────
// 3 · 诱饵：左侧胶囊控件不该被当成发送按钮
// ─────────────────────────────────────────────────────────────────────

test("工件反验：左侧胶囊控件（放宽选择器后的首个命中）不被当发送按钮", () => {
  assert.ok(DECOY_CLASS.includes("capsule"), `诱饵类名应含 capsule，实际：${DECOY_CLASS}`);

  const dom = mount(`<div role="button" class="${DECOY_CLASS}" tabindex="0"></div>`);
  const doc = dom.window.document;

  assert.equal(
    doc.querySelector(SELECTORS.sendButton[0]),
    null,
    "发送选择器不许命中胶囊控件 —— 命中它就会去点「附件/更多」而不是发送",
  );
});

// ─────────────────────────────────────────────────────────────────────
// 4 · 三种禁用写法都要认
// ─────────────────────────────────────────────────────────────────────

test("禁用判据：原生 disabled / aria-disabled / ds-button--disabled 三条都认", () => {
  const dom = mount("");
  const doc = dom.window.document;
  const make = (html) => {
    const wrap = doc.createElement("div");
    wrap.innerHTML = html;
    return wrap.firstElementChild;
  };

  assert.equal(isDisabled(make("<button disabled></button>")), true);
  assert.equal(isDisabled(make('<div role="button" aria-disabled="true"></div>')), true);
  assert.equal(isDisabled(make('<div role="button" class="ds-button--disabled"></div>')), true);
  assert.equal(isDisabled(make('<div role="button" class="ds-button--primary"></div>')), false);
  assert.equal(isDisabled(null), true, "null 算不可点，调用方据此回落 Enter");

  // 词边界：将来出现 `--disabled-hover` 之类的变体类名不该被误判
  assert.equal(isDisabled(make('<div role="button" class="ds-button--disabled-hover"></div>')), false);
});

test("isDisabled()：CSS Modules 的 `_disabled__<hash>` 同样算禁用（yuanbao 实测，N68）", () => {
  const make = (html) => {
    const dom = new JSDOM(`<!doctype html><body>${html}`, { url: "https://yuanbao.tencent.com/" });
    return dom.window.document.body.firstElementChild;
  };

  // 2026-11-19 真机工件：空态带 `SendButton_disabled__v1PnQ`，且**没有** disabled / aria-disabled
  // ⇒ 旧判据（写死 ds-button--disabled）对它恒返回 false，「空输入也认为可点」。
  assert.equal(
    isDisabled(
      make('<div id="yuanbao-send-btn" class="SendButton_sendButton__g3Lcb SendButton_disabled__v1PnQ SendButton_sendNot__sUMPk"></div>'),
    ),
    true,
  );
  // 有字态：同样两个类消失
  assert.equal(
    isDisabled(make('<div id="yuanbao-send-btn" class="SendButton_sendButton__g3Lcb"></div>')),
    false,
  );

  // 反过来必须仍不误判：词首是 disabled（组件名）不算禁用状态
  assert.equal(isDisabled(make('<div class="disabledButton"></div>')), false);
  // 后面还跟着别的词 ⇒ 是另一种状态类，不是「禁用」
  assert.equal(isDisabled(make('<div class="SendButton_disabled-hover__x"></div>')), false);
  // 哈希后缀之外再跟东西 ⇒ 不认（防止把 disabledXxx__hash 这类当禁用）
  assert.equal(isDisabled(make('<div class="SendButton_disabledExtra__x"></div>')), false);
});

// ─────────────────────────────────────────────────────────────────────
// 5 · 没有按钮（deepseek 历史形态）仍走 Enter
// ─────────────────────────────────────────────────────────────────────

test("没有按钮时（选择器空）回落 Enter，且不抛错", async () => {
  const dom = mount("");
  const hits = spy(dom.window.document, null);

  const res = await run({ sendButton: [], chatInput: ["textarea"] });

  assert.equal(res.path, "enter");
  assert.equal(res.reason, "no-button");
  assert.equal(hits.enters.length, 1);
});

// ─────────────────────────────────────────────────────────────────────
// 7 · 最后一次发送要能被外部查到（N67）
// ─────────────────────────────────────────────────────────────────────

test("N67：发完之后 getLastSend() 能说出走的是哪条路，且带时间戳", async () => {
  resetLastSend();
  // 空态：本页还没发过 —— 必须是 null，不是「伪造的默认路径」
  assert.equal(
    getLastSend(),
    null,
    "没发过就是 null。预置成 {path:'enter'} 会把「没采到」伪装成「走了兜底」",
  );

  const dom = mount(SEND_HTML_ENABLED);
  const before = Date.now();
  await run({ sendButton: SELECTORS.sendButton, chatInput: ["textarea"] });
  const rec = getLastSend();

  assert.equal(rec.path, "button");
  assert.equal(rec.reason, "button-clicked");
  assert.equal(rec.clicked, true);
  assert.ok(
    typeof rec.at === "number" && rec.at >= before,
    "必须带 at 时间戳 —— L2 靠它判断「这是本轮的记录」还是上一轮遗留（N67）",
  );
  assert.ok(dom.window.document.querySelector(SELECTORS.sendButton[0]));
});

test("N67：回落 Enter 时记录也如实写 enter，不冒充 button", async () => {
  resetLastSend();
  mount(SEND_HTML_DISABLED);

  await run({ sendButton: SELECTORS.sendButton, chatInput: ["textarea"] });
  const rec = getLastSend();

  assert.equal(rec.path, "enter");
  assert.equal(rec.reason, "button-disabled");
  assert.equal(rec.clicked, false);
  assert.equal(rec.enterDispatched, true);
});

test("N67：sendTally 累计按钮 / 兜底各几次（兜底比例是站点改版的早期信号）", async () => {
  resetLastSend();
  assert.deepEqual(
    { ...getSendTally(), since: null },
    { button: 0, enter: 0, total: 0, since: null },
    "没发过就全是 0，since 为 null",
  );

  mount(SEND_HTML_ENABLED);
  await run({ sendButton: SELECTORS.sendButton, chatInput: ["textarea"] });
  await run({ sendButton: SELECTORS.sendButton, chatInput: ["textarea"] });

  mount(SEND_HTML_DISABLED);
  await run({ sendButton: SELECTORS.sendButton, chatInput: ["textarea"] });

  const tally = getSendTally();
  assert.equal(tally.button, 2);
  assert.equal(tally.enter, 1);
  assert.equal(tally.total, 3);
  assert.ok(typeof tally.since === "number", "since 是第一次发送的时刻，用于判断计数归属哪一轮");
});

test("结构性断言（N67）：getPageState 必须转出 lastSend，L2 回执必须采它", () => {
  const cs = readFileSync(new URL("../src/content/content-script.js", import.meta.url), "utf8");
  const l2 = readFileSync(
    new URL("./real-machine/l2-platform-auto.mjs", import.meta.url),
    "utf8",
  );

  // content-script：取用 + 两处 return 都带上（有 config / 无 config 两条分支）
  assert.match(cs, /import\s*\{[^}]*getLastSend[^}]*\}\s*from\s*"\.\/send-control\.js"/);
  const lastSendMentions = cs.match(/lastSend,/g) || [];
  assert.ok(
    lastSendMentions.length >= 2,
    `getPageState 的两条 return 都要带 lastSend，实际出现 ${lastSendMentions.length} 次`,
  );
  const tallyMentions = cs.match(/sendTally,/g) || [];
  assert.ok(
    tallyMentions.length >= 2,
    `同样，sendTally 也要两条 return 都有，实际出现 ${tallyMentions.length} 次`,
  );

  // L2：真的发过 GET_PAGE_STATE，并把结果写进回执
  assert.match(l2, /type:\s*"GET_PAGE_STATE"/, "L2 必须去问一次页面状态");
  assert.match(l2, /sendPath,/, "L2 回执必须带上 sendPath 字段");
  assert.match(l2, /pageState\?\.sendTally/, "L2 要读页面侧的累计计数");
  // 用「字段: 取值」而不是整段字面量：排版一改（换行、缩进）字面量就失效，
  // 那种红是假的，会逼人放宽断言。
  assert.match(l2, /button: tally\.button/, "L2 要把累计计数落进回执");
  assert.match(l2, /enter: tally\.enter/, "兜底次数也要落进回执");

  // 缺失时不许省略字段：显式 unknown 才能区分「问了没问到」与「这版没有这项」
  assert.match(l2, /status:\s*"unknown"/, "取不到时要显式写 unknown，不许省略字段");
});

// ─────────────────────────────────────────────────────────────────────
// 6' · 结构性：生产路径必须真的用这个模块（编号沿用 N65 那轮，N67 一节插在前）
// ─────────────────────────────────────────────────────────────────────

test("结构性断言：content-script 的 handleClickSend 必须委托 send-control，且不得复活 !button.disabled", () => {
  const src = readFileSync(new URL("../src/content/content-script.js", import.meta.url), "utf8");

  // 只对**代码**断言：注释里可以（也应该）继续提起旧写法，好让下一个人知道
  // 为什么不能改回去。第一版没剥注释，于是这条断言被自己的说明文字绊红了 ——
  // 那种红很吵，还容易被当成「测试写错了」而顺手放宽。
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

  // 允许同一条 import 里还有别的名字（N67 就加了 getLastSend）。
  // 断言的是「必须从 send-control 取 clickSendCore」，不是「只能取这一个」。
  assert.match(
    src,
    /import\s*\{[^}]*\bclickSendCore\b[^}]*\}\s*from\s*"\.\/send-control\.js"/,
  );
  assert.match(
    code,
    /clickSendCore\(\{/,
    "handleClickSend 必须调用 clickSendCore —— 谁改回内联实现，这条就红",
  );

  // 旧实现的那一行。它在本文件里复活一次，就等于 N65 复发。
  assert.doesNotMatch(
    code,
    /!\s*button\.disabled/,
    "`!button.disabled` 对 div[role=button] 恒真，禁用判定会失效（N65）",
  );

  // 抽出来的模块必须被真正使用，而不是只 import 不用
  assert.doesNotMatch(
    code,
    /findElement\(currentConfig\.sendButton\)/,
    "不许在 content-script 里另写一份「找发送按钮」",
  );
});

test("结构性断言：adapter 侧 clickSend 与生产路径共用同一个禁用判据", () => {
  const adapter = readFileSync(new URL("../src/platforms/deepseek-adapter.js", import.meta.url), "utf8");

  assert.match(
    adapter,
    /import\s*\{[^}]*isDisabled[^}]*\}\s*from\s*"\.\/adapter-utils\.js"/,
    "isDisabled 必须从 adapter-utils 导入（唯一实现），不许在 adapter 里再写一份",
  );
  assert.doesNotMatch(
    adapter,
    /function isDisabled\(/,
    "本地副本会让两处判据各自漂移 —— 这正是 N65 的成因",
  );
});
