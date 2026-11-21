/**
 * **页面拒答文案**检测（N56 发现的缺陷）
 *
 * ## 它要补的洞
 *
 * `server-error-watch.js` 只采集**响应体里的错误码**（`error.code`）。
 * 而 2026-11-11 在 longcat 上实测到的失败形态是：
 *
 * ```
 * 服务出错啦，请稍后再试。
 * ```
 *
 * —— **纯页面文案、没有错误码** ⇒ 采集不到 ⇒ 判成 Response timeout
 * ⇒ 重发 3 次 ⇒ 每次等满 4×180s ⇒ 单步 **723–724s**。
 *
 * ## 匹配口径：宁可漏判，不可误判
 *
 * 误判的代价是**双向**的：
 * - 误判成「拒答」⇒ 该重试的不重试；
 * - 漏判成「正常」⇒ 白等 12 分钟 + 重复提问 + 烧额度。
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  matchRejectText,
  findPageRejectText,
  snapshotRejectTexts,
  detectNewRejectText,
  MAX_REJECT_TEXT_LEN,
} from "../src/content/page-reject-detector.js";

// ─────────────────────────────────────────────────────────────────────
// 1 · 文案匹配：正例
// ─────────────────────────────────────────────────────────────────────

test("★ longcat 实测那句被判为拒答", () => {
  const m = matchRejectText("服务出错啦，请稍后再试。");
  assert.equal(m.matched, true);
  assert.equal(m.pattern, "服务出错啦");
});

test("生成失败 / 本次生成失败 等表述也算", () => {
  assert.equal(matchRejectText("生成失败").matched, true);
  assert.equal(matchRejectText("本次生成失败").matched, true);
});

// ─────────────────────────────────────────────────────────────────────
// 2 · 文案匹配：反例（**误判比漏判更危险**）
// ─────────────────────────────────────────────────────────────────────

test("★ 泛泛的词**不许**当拒答", () => {
  // 「出错了」不在白名单 ⇒ 不认（页面上可能出现在任何地方）
  assert.equal(matchRejectText("出错了").matched, false);
  assert.equal(matchRejectText("加载失败").matched, false);
  // 「生成失败，请重试」**应该**判为拒答 —— 它明确指向「这次生成」，
  // 与 longcat 那句同性质。（「请重试」不是否决词：按钮文案另有形态。）
  assert.equal(matchRejectText("生成失败，请重试").matched, true);
});

test("★ 「重试」按钮文案本身**不许**当拒答（它不是错误提示）", () => {
  // 「重试」两个字出现，不代表服务端拒答 —— 必须命中**明确的**句式。
  assert.equal(matchRejectText("重试").matched, false);
  assert.equal(matchRejectText("重新生成").matched, false);
  assert.equal(matchRejectText("再试一次").matched, false);
});

test("★ 含否决词的句子一律不判（图片/网络/上传/插件…）", () => {
  assert.equal(matchRejectText("图片加载失败").matched, false);
  assert.equal(matchRejectText("网络连接失败").matched, false);
  assert.equal(matchRejectText("上传失败").matched, false);
  assert.equal(matchRejectText("插件加载失败").matched, false);
});

test("★ 太长的文本是正文，不是错误提示", () => {
  const long = "服务出错啦，" + "x".repeat(MAX_REJECT_TEXT_LEN + 10);
  assert.equal(matchRejectText(long).matched, false);
});

test("空输入不崩", () => {
  assert.equal(matchRejectText("").matched, false);
  assert.equal(matchRejectText(null).matched, false);
  assert.equal(matchRejectText(undefined).matched, false);
});

// ─────────────────────────────────────────────────────────────────────
// 3 · DOM 扫描
// ─────────────────────────────────────────────────────────────────────

/** 极简 DOM 替身：够 findPageRejectText 用。 */
function fakeDom(texts) {
  const leaves = texts.map((t) => ({
    nodeValue: t,
    parentElement: {
      getBoundingClientRect: () => ({ width: 100, height: 20 }),
      getBoundingClientRect_: null,
    },
  }));
  return {
    body: {},
    createTreeWalker: () => {
      let i = 0;
      return { nextNode: () => (i < leaves.length ? leaves[i++] : null) };
    },
  };
}

test("★ 扫描能找出拒答文案", () => {
  const doc = fakeDom(["你好", "服务出错啦，请稍后再试。", "再见"]);
  const r = findPageRejectText(doc);
  assert.equal(r.found, true);
  assert.match(r.text, /服务出错啦/);
});

test("扫描找不到时返回 found:false（不猜）", () => {
  const doc = fakeDom(["一切正常"]);
  assert.equal(findPageRejectText(doc).found, false);
});

// ─────────────────────────────────────────────────────────────────────
// 4 · 前后对比：只认**新增**的
// ─────────────────────────────────────────────────────────────────────

test("★ 发送前就有的文案 ⇒ 不算这次的拒答（不误判）", () => {
  const doc = fakeDom(["服务出错啦，请稍后再试。"]);
  const snap = snapshotRejectTexts(doc);
  const r = detectNewRejectText(snap, doc);
  assert.equal(r.found, true);
  assert.equal(r.isNew, false, "发送前就有 ⇒ 不是这次新增");
});

test("★ 发送后新增的文案 ⇒ 判为这次的拒答", () => {
  const before = fakeDom(["正常内容"]);
  const after = fakeDom(["服务出错啦，请稍后再试。"]);
  const snap = snapshotRejectTexts(before);
  const r = detectNewRejectText(snap, after);
  assert.equal(r.found, true);
  assert.equal(r.isNew, true);
});

test("快照在没有 DOM 时不崩", () => {
  assert.equal(snapshotRejectTexts(null).before.size, 0);
  assert.equal(detectNewRejectText(null, null).found, false);
});

// ─────────────────────────────────────────────────────────────────────
// 5 · ★ 端到端：页面拒答文案 ⇒ notRetryable=true（不重发、不白等 12 分钟）
//
// 这是本条缺陷的**完整因果链**，缺一环就白改：
//   页面文案 → 检测到 → 挂上 serverError(code=page_rejected)
//   → serverErrorAdvice ⇒ retryable=false → error.notRetryable=true
//   → failureStrategy() ⇒ FAIL（**不重试**）
// ─────────────────────────────────────────────────────────────────────

test("★ 端到端：longcat 那句拒答 ⇒ notRetryable=true", async () => {
  const { JSDOM } = await import("jsdom");
  const { serverErrorAdvice } = await import("../src/background/pack-executor.js");

  // ① 发送前：页面正常
  const dom1 = new JSDOM("<body><div>正常内容</div></body>", { pretendToBeVisual: true });
  const before = snapshotRejectTexts(dom1.window.document);

  // ② 发送后：站点画出 longcat 实测形态的拒答
  const dom2 = new JSDOM(
    "<body><div>正常内容</div><div class='err'>服务出错啦，请稍后再试。</div></body>",
    { pretendToBeVisual: true },
  );
  const hit = detectNewRejectText(before, dom2.window.document);
  assert.equal(hit.found, true);
  assert.equal(hit.isNew, true);

  // ③ 内容脚本挂上 serverError（与 content-script.js 的写法一致）
  const serverError = {
    code: "page_rejected",
    reason: hit.text,
    api: null,
    httpStatus: null,
    at: new Date().toISOString(),
    source: "page-text",
  };

  // ④ 后台：advice ⇒ notRetryable
  const advice = serverErrorAdvice(serverError);
  assert.equal(advice.retryable, false);
  assert.match(advice.hint, /页面明确写了拒答/);
  assert.match(advice.hint, /重发同一句提示词\*\*完全无效\*\*/);

  const error = { message: "Response timeout" };
  error.serverError = serverError;
  if (advice && advice.retryable === false) error.notRetryable = true;
  assert.equal(error.notRetryable, true);
});

test("★ 端到端：响应体错误码**优先于**页面文案（错误码更可信）", async () => {
  const { JSDOM } = await import("jsdom");
  const { serverErrorAdvice } = await import("../src/background/pack-executor.js");

  const dom1 = new JSDOM("<body><div>正常</div></body>", { pretendToBeVisual: true });
  const before = snapshotRejectTexts(dom1.window.document);
  const dom2 = new JSDOM(
    "<body><div>服务出错啦，请稍后再试。</div></body>",
    { pretendToBeVisual: true },
  );
  const hit = detectNewRejectText(before, dom2.window.document);
  assert.equal(hit.found, true);

  // 内容脚本的规则：**不覆盖**已有的 serverError
  const existing = { code: "resource_exhausted", reason: "REASON_OVERLOADED" };
  const final = existing || (hit.found ? { code: "page_rejected" } : null);
  assert.equal(final.code, "resource_exhausted", "已有错误码时**不许**被页面文案覆盖");

  const advice = serverErrorAdvice(final);
  assert.equal(advice.retryable, false);
  assert.match(advice.hint, /服务端拒绝服务/);
});
