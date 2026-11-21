/**
 * 「站点生成卡住」的检测与分流
 *
 * ## 它挡的是什么
 *
 * ⚠️ 2026-11-21 实测（stepfun）：消息**确实发出去了**（输入框已清空、
 *   `StartStudioWorkspaceRun` 返回 200、SSE 连上了），
 *   但站点页面显示 **「正在准备资源」**，且 32 秒 / 180 秒都不变。
 *
 * ⇒ 原来的错误消息写「消息数停在 0 且输入框里仍留着原文 —— 没有发出去」
 *   ⇒ **完全不准确** ⇒ 会让人以为链路坏了 ⇒ **去查错方向**。
 * ⇒ 而且这类失败**重发无效**（还是同样的卡住，还烧额度、留重复提问）。
 *
 * ## 三层要求
 *
 * ① **检测**：认得出「正在准备资源」「运行中…」这类状态播报
 *    —— 但**必须排除回复正文容器**（AI 自己写的正文里也可能有这些词）
 * ② **措辞**：不得说「没发出去」（那是错的）
 * ③ **分流**：**不重试**（重发无效）
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import {
  findGenerationStuckSignal,
  GENERATION_STUCK_TEXTS,
} from "../src/content/generation-stuck-detector.js";
import {
  classifySendOutcome,
  SEND_OUTCOME,
  SITE_GENERATION_STUCK_CODE,
} from "../src/utils/retry-policy.js";
import { failureStrategy, FAILURE_STRATEGY } from "../src/utils/retry-policy.js";

// ── ① 检测 ──────────────────────────────────────────────────────

test("★ 认得出「正在准备资源」（stepfun 真机实证的文案）", () => {
  const dom = new JSDOM(`<!doctype html><body>
    <div class="studio-paper absolute inset-0"><p class="text-sm font-medium">正在准备资源</p></div>
  </body>`);
  const sig = findGenerationStuckSignal(dom.window.document);
  assert.ok(sig, "必须检测到「正在准备资源」");
  assert.match(sig.text, /正在准备资源/);
});

test("★ 认得出「运行中…」", () => {
  const dom = new JSDOM(`<!doctype html><body>
    <div class="flex items-center gap-2"><span>运行中…</span></div>
  </body>`);
  const sig = findGenerationStuckSignal(dom.window.document);
  assert.ok(sig, "必须检测到「运行中…」");
});

test("★ ★ 回复正文里的这些词**不算**（AI 正文里完全可能出现）", () => {
  const dom = new JSDOM(`<!doctype html><body>
    <div class="answer-content-wrap"><p>他正在生成一份方案，运行中…</p></div>
  </body>`);
  const sig = findGenerationStuckSignal(dom.window.document);
  assert.equal(sig, null, "回复正文里的「运行中…」不该被当成站点状态");
});

test("★ 正常页面**不误报**", () => {
  const dom = new JSDOM(`<!doctype html><body>
    <textarea>写点什么</textarea>
    <p>这是普通正文</p>
  </body>`);
  assert.equal(findGenerationStuckSignal(dom.window.document), null);
});

test("★ 隐藏的元素**不算**（display:none）", () => {
  const dom = new JSDOM(`<!doctype html><body>
    <div style="display:none"><span>正在准备资源</span></div>
  </body>`);
  assert.equal(findGenerationStuckSignal(dom.window.document), null);
});

test("★ 文案表里不能有太泛的词（页面任何角落都可能出现）", () => {
  for (const bad of ["处理中", "加载中", "连接中", "等待"]) {
    assert.ok(
      !GENERATION_STUCK_TEXTS.includes(bad),
      `「${bad}」太泛 ⇒ 会误报`,
    );
  }
});

// ── ② 措辞 ──────────────────────────────────────────────────────

test("★ 站点卡住 ⇒ 不得说「没发出去」（那是错的）", () => {
  const r = classifySendOutcome({
    initialCount: 0,
    currentCount: 0,
    composerText: "",                       // 输入框已清空 ⇒ 消息发出去了
    generationStuck: { text: "正在准备资源", containerClass: "studio-paper" },
  });
  assert.equal(r.outcome, SEND_OUTCOME.SITE_STUCK);
  assert.equal(r.code, SITE_GENERATION_STUCK_CODE);
  assert.ok(!/没有发出去/.test(r.why), `措辞里不许出现「没有发出去」：${r.why}`);
  assert.ok(/已经发出去了/.test(r.why), "必须说清「消息已经发出去了」");
  assert.ok(/站点/.test(r.why), "必须说清是站点侧的问题");
});

test("★ 没有卡住信号 ⇒ 行为**完全不变**（三档原样）", () => {
  const a = classifySendOutcome({ initialCount: 0, currentCount: 2, composerText: "" });
  assert.equal(a.outcome, SEND_OUTCOME.SUBMITTED);
  const b = classifySendOutcome({ initialCount: 0, currentCount: 0, composerText: "原文还在" });
  assert.equal(b.outcome, SEND_OUTCOME.NOT_SUBMITTED);
  const c = classifySendOutcome({ initialCount: 0, currentCount: 0, composerText: "" });
  assert.equal(c.outcome, SEND_OUTCOME.UNKNOWN);
});

// ── ③ 分流 ──────────────────────────────────────────────────────

test("★ 站点卡住 ⇒ **不重试**（重发无效，还烧额度）", () => {
  const err = new Error("站点生成卡住");
  err.code = SITE_GENERATION_STUCK_CODE;
  assert.equal(
    failureStrategy(err),
    FAILURE_STRATEGY.FAIL,
    "站点卡住必须归 FAIL（不重试）—— 重发仍是同样的卡住",
  );
});

test("★ 「没发出去」仍然不重试（原有行为不变）", () => {
  const err = new Error("消息没发出去");
  err.code = "SEND_NOT_SUBMITTED";
  assert.equal(failureStrategy(err), FAILURE_STRATEGY.FAIL);
});
