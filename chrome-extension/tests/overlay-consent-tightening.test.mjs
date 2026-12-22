/**
 * 浮层「同意类按钮」收紧的守护（2026-12-21，批次 3）
 *
 * ## 这次改了什么
 *
 * 原实现把「同意 / 接受 / 知道了 / OK / Continue / Accept」也算成
 * 「可以自动点的肯定动作」。于是遇到
 *   - Cookie 同意横幅 ⇒ 可能替用户点「接受全部」；
 *   - 条款 / 隐私政策更新弹窗 ⇒ 替用户点「同意」；
 *   - 年龄确认 ⇒ 替用户声明已满 18 岁。
 *
 * ⇒ 现在只有**明确无害**的关闭 / 推迟 / 拒绝偏好类才自动点；
 *   同意类与看不懂的一律不点，停下来回报「需要人工处理」。
 *
 * ## 为什么用「贴近真实的 DOM 片段」
 *
 * 判据是**文案语义**，不是类名 ⇒ 片段里的类名故意用真实站点那种
 * 哈希样式（`ot-sdk-container`、`onetrust-consent-sdk`…），
 * 用来证明**不依赖构建哈希类名**。
 *
 * ## 与定位卡片的关系（不许被这次收紧误伤）
 *
 * Duck.ai 的定位同意卡片走的是**另一条**通道
 * （`src/content/consent-card.js`，只点「请勿使用」），
 * 不经过 `overlay-watch.js` ⇒ 这次收紧**不能**影响它。
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { JSDOM } from "jsdom";

import { installGlobals } from "./adapter-matrix/adapter-test-utils.js";
import { dismissKnownOverlay } from "../src/content/overlay-watch.js";
import { declineLocationConsentCard } from "../src/content/consent-card.js";

/** 装一个「输入框 + 遮挡浮层」的页面（jsdom 不实现布局 ⇒ 显式给尺寸） */
function mount(overlayHtml) {
  const dom = new JSDOM(
    `<!doctype html><html><body>
       <textarea id="composer"></textarea>
       ${overlayHtml}
     </body></html>`,
    { url: "https://duck.ai/", pretendToBeVisual: true },
  );
  installGlobals(dom.window);
  const doc = dom.window.document;
  const el = doc.querySelector(".overlay");
  if (el) {
    Object.defineProperty(el, "offsetWidth", { value: 1000, configurable: true });
    Object.defineProperty(el, "offsetHeight", { value: 700, configurable: true });
  }
  // jsdom 没有 elementFromPoint ⇒ 装一个「浮层盖住输入框」的桩
  if (!dom.window.elementFromPoint) {
    dom.window.elementFromPoint = (x, y) => {
      const composer = doc.querySelector("#composer");
      const overlay = doc.querySelector(".overlay");
      const rect = composer?.getBoundingClientRect?.() || { left: 0, top: 0, right: 100, bottom: 20 };
      const inside = x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
      if (overlay && inside) return overlay;
      if (composer && inside) return composer;
      return null;
    };
  }
  return dom;
}

/** 跑一次 dismissKnownOverlay，同时记录点了哪个按钮 */
function dismiss(overlayHtml) {
  const dom = mount(overlayHtml);
  const doc = dom.window.document;
  const composer = doc.querySelector("#composer");
  const clicks = [];
  doc.addEventListener("click", (ev) => {
    const btn = ev.target?.closest?.("button, [role='button']");
    clicks.push((btn?.textContent || btn?.getAttribute?.("aria-label") || "").replace(/\s+/g, " ").trim());
  });
  const res = dismissKnownOverlay(composer, doc);
  return { res, clicks, doc };
}

// ─────────────────────────────────────────────────────────────────────
// 真实形态片段（类名用真实站点的哈希样式，**不依赖**它们）
// ─────────────────────────────────────────────────────────────────────

/** OneTrust 形态的 Cookie 横幅：接受全部 / 拒绝全部 / × */
const COOKIE_BANNER_ZH = `
  <div class="overlay ot-sdk-container" style="position:fixed; inset:auto 0 0 0; z-index:2147483647; height:320px;">
    <div class="ot-sdk-row">
      <div class="ot-sdk-text">我们使用 Cookie 来改善您的体验</div>
      <div class="ot-sdk-btn-group">
        <button type="button" class="ot-pc-refuse">拒绝全部</button>
        <button type="button" class="ot-pc-accept">接受全部</button>
        <button type="button" class="ot-close-icon" aria-label="×">×</button>
      </div>
    </div>
  </div>`;

/** Cookiebot 形态的横幅（英文）：Accept all / Reject all / 关闭图标 */
const COOKIE_BANNER_EN = `
  <div class="overlay CybotCookiebotDialog" style="position:fixed; inset:auto 0 0 0; z-index:999999; height:280px;">
    <div class="CybotCookiebotDialogBody">
      <button type="button" id="CybotCookiebotDialogBodyLevelButtonLevelOptinAllowall">Accept all</button>
      <button type="button" id="CybotCookiebotDialogBodyLevelButtonLevelOptinRejectAll">Reject all</button>
      <button type="button" class="CybotCookiebotDialogCloseButton" aria-label="Close">×</button>
    </div>
  </div>`;

/** 年龄确认门 */
const AGE_GATE = `
  <div class="overlay age-gate" style="position:fixed; inset:0; z-index:9999; height:600px;">
    <div class="age-gate__body">
      <p>您必须年满 18 岁才能使用本服务</p>
      <button type="button" class="age-gate__confirm">我已满 18 岁</button>
      <button type="button" class="age-gate__enter">继续</button>
    </div>
  </div>`;

/** 条款 / 隐私政策更新弹窗 */
const TERMS_DIALOG = `
  <div class="overlay el-overlay app-dialog-overlay" style="position:fixed; inset:0; z-index:2053; height:600px;">
    <div class="privacy-update">
      <div class="privacy-update__text">我们更新了《隐私政策》</div>
      <div class="privacy-update__actions">
        <button type="button" class="privacy-update__button privacy-update__button--plain">不同意</button>
        <button type="button" class="privacy-update__button privacy-update__button--solid">同意</button>
      </div>
    </div>
  </div>`;

/** 订阅推广弹窗（付费类） */
const UPSELL_DIALOG = `
  <div class="overlay upsell" style="position:fixed; inset:0; z-index:3000; height:600px;">
    <button type="button" class="upsell__buy">升级到 Pro</button>
    <button type="button" class="upsell__close" aria-label="Close">×</button>
  </div>`;

// ─────────────────────────────────────────────────────────────────────
// 1 · 同意类一律不点
// ─────────────────────────────────────────────────────────────────────

test("★ Cookie 横幅里有「接受全部」时，绝不点它（只点拒绝类）", () => {
  const { res, clicks } = dismiss(COOKIE_BANNER_ZH);
  assert.equal(
    clicks.includes("接受全部"),
    false,
    "「接受全部」是替用户同意隐私条款，绝不能自动点",
  );
  assert.ok(!clicks.includes("×"), "「×」与「拒绝全部」并存时不该猜（分不清 ⇒ 不点）");
  assert.equal(res.dismissed, false);
});

test("★ 只有 Cookie 横幅里的「同意 / 接受」时，一个都不点并回报需要人工处理", () => {
  const { res, clicks } = dismiss(
    COOKIE_BANNER_ZH
      .replace(">拒绝全部<", ">隐私政策详情<")
      .replace(">接受全部<", ">同意<")
      // 把 × 也去掉 ⇒ 浮层里**只剩**同意类按钮
      .replace(/<button[^>]*aria-label="×"[^>]*>×<\/button>/, ""),
  );
  assert.deepEqual(clicks, [], "一个都不能点");
  assert.equal(res.dismissed, false);
  assert.match(res.reason, /需要人工处理/);
});

test("★ 年龄确认门：一个都不点（不能替用户声明已满 18 岁）", () => {
  const { res, clicks } = dismiss(AGE_GATE);
  assert.deepEqual(clicks, []);
  assert.equal(res.dismissed, false);
  assert.match(res.reason, /需要人工处理/);
  assert.match(res.reason, /我已满 18 岁/);
});

test("★ 条款更新弹窗：同意与不同意都不点（不确定 ⇒ 不点）", () => {
  const { res, clicks } = dismiss(TERMS_DIALOG);
  assert.deepEqual(clicks, []);
  assert.equal(res.dismissed, false);
  assert.match(res.reason, /需要人工处理/);
});

test("★ 订阅推广弹窗：绝不点「升级到 Pro」（只关掉 ×）", () => {
  const { res, clicks } = dismiss(UPSELL_DIALOG);
  assert.equal(clicks.includes("升级到 Pro"), false, "付费/订阅类绝不能自动点");
  assert.deepEqual(clicks, ["×"], "只点关闭，不点升级");
  assert.equal(res.dismissed, true);
});

// ─────────────────────────────────────────────────────────────────────
// 2 · 关闭 / 拒绝类仍可点
// ─────────────────────────────────────────────────────────────────────

test("★ 只有「拒绝全部 + 接受全部」时，点「拒绝全部」（不点同意的那个）", () => {
  const { res, clicks } = dismiss(
    COOKIE_BANNER_ZH.replace(/<button[^>]*aria-label="×"[^>]*>×<\/button>/, ""),
  );
  assert.equal(res.dismissed, true);
  assert.deepEqual(clicks, ["拒绝全部"], "只点拒绝，不点同意");
  assert.equal(res.button, "拒绝全部");
});

test("★ 英文 Cookie 横幅：点「Reject all」，不点「Accept all」", () => {
  const { res, clicks } = dismiss(
    COOKIE_BANNER_EN.replace(/<button[^>]*aria-label="Close"[^>]*>×<\/button>/, ""),
  );
  assert.equal(res.dismissed, true);
  assert.deepEqual(clicks, ["Reject all"]);
});

test("★ 只有 × / Close 的浮层：可以点掉（纯关闭，无副作用）", () => {
  const { res, clicks } = dismiss(UPSELL_DIALOG);
  assert.equal(res.dismissed, true);
  assert.deepEqual(clicks, ["×"], "aria-label 兜底让纯图标关闭按钮可点");
  assert.equal(res.button, "×");
});

test("★ 唯一可安全点击的「Not now」可以点", () => {
  const { res, clicks } = dismiss(
    `<div class="overlay banner" style="position:fixed; inset:0; z-index:1200; height:600px;">
      <div class="banner__body">新功能上线</div>
      <button type="button" class="banner__later">Not now</button>
    </div>`,
  );
  assert.equal(res.dismissed, true);
  assert.deepEqual(clicks, ["Not now"]);
});

// ─────────────────────────────────────────────────────────────────────
// 3 · 不确定 ⇒ 不点、不抛错
// ─────────────────────────────────────────────────────────────────────

test("★ 看不懂的按钮：不点、不抛错、回报需要人工处理", () => {
  const { res, clicks } = dismiss(
    `<div class="overlay mystery" style="position:fixed; inset:0; z-index:1200; height:600px;">
      <button type="button">点我试试</button>
    </div>`,
  );
  assert.deepEqual(clicks, []);
  assert.equal(res.dismissed, false);
  assert.match(res.reason, /没有可安全点击的按钮/);
});

// 2026-12-22（F-1 修复）：上面那条用例的**标题**早就写着「回报需要人工处理」，
// 但断言只查了「没有可安全点击的按钮」⇒ 文案带没带「需要人工处理」没人守。
//
// 批次一实跑（场景 C：浮层里只有「随便看看」这类看不懂的按钮）发现：
// unknown 分支的 reason **不带**「需要人工处理」，而同意类分支带
// ⇒ 与 overlay-watch.js 的三分类文档口径（unknown ⇒ 回报「需要人工处理」）不一致。
//
// ⇒ 本条把文案钉死：看不懂类也要回报「需要人工处理」，且**一个都不能点**。
test("★ 看不懂的按钮：回报里必须带「需要人工处理」（2026-12-22 文案对齐）", () => {
  const { res, clicks } = dismiss(
    `<div class="overlay mystery2" style="position:fixed; inset:0; z-index:1200; height:600px;">
      <button type="button">随便看看</button>
    </div>`,
  );
  assert.deepEqual(clicks, [], "看不懂的按钮一个都不能点");
  assert.equal(res.dismissed, false, "不点 ⇒ 不能算已关掉浮层");
  assert.match(res.reason, /需要人工处理/, "看不懂类也要回报「需要人工处理」");
  assert.match(res.reason, /没有可安全点击的按钮/, "原有文案保留（只补齐后半句）");
});

test("★ 多个可安全点击的按钮：分不清 ⇒ 一个都不点", () => {
  const { res, clicks } = dismiss(
    `<div class="overlay two" style="position:fixed; inset:0; z-index:1200; height:600px;">
      <button type="button">关闭</button>
      <button type="button">稍后再说</button>
    </div>`,
  );
  assert.deepEqual(clicks, []);
  assert.equal(res.dismissed, false);
  assert.match(res.reason, /分不清/);
});

// ─────────────────────────────────────────────────────────────────────
// 4 · 不许误伤：定位卡片仍自动点「请勿使用」
// ─────────────────────────────────────────────────────────────────────

test("★ 收紧**不影响**定位同意卡片（另一条通道：consent-card.js）", async () => {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const { join } = await import("node:path");
  const ROOT = fileURLToPath(new URL("..", import.meta.url));
  const fixture = readFileSync(
    join(ROOT, "tests", "fixtures", "duck-location-consent-card.html"),
    "utf8",
  );

  const dom = new JSDOM(fixture, { url: "https://duck.ai/" });
  const doc = dom.window.document;

  let approveClicks = 0;
  let declineClicks = 0;
  for (const b of doc.querySelectorAll("button")) {
    b.addEventListener("click", () => {
      const label = (b.getAttribute("aria-label") || "").trim();
      if (label === "使用定位") approveClicks += 1;
      if (label === "请勿使用") declineClicks += 1;
    });
  }

  const res = declineLocationConsentCard(doc);
  assert.equal(res.status, "declined");
  assert.equal(declineClicks, 1, "「请勿使用」仍要被点");
  assert.equal(approveClicks, 0, "「使用定位」永远不点");
});

test("★ 定位卡片里的「使用定位」按钮在 overlay-watch 口径下也是 blocked", async () => {
  const { isSafeDismissAction, isBlockedAction } = await import("../src/content/overlay-watch.js");
  assert.equal(isSafeDismissAction("使用定位"), false);
  assert.equal(isSafeDismissAction("请勿使用"), true);
  assert.equal(isBlockedAction("使用定位"), false, "「使用定位」是未知类 ⇒ 不点即可");
});
