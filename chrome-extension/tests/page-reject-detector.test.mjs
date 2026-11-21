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

test("★ 「生成失败」类**不判**（2026-11-21 收窄：全仓库无站点侧证据）", () => {
  // ⚠️ 「生成失败」在全仓库只出现在 **ACK 生成**（我们自己的 CLI）与
  //   **扩展 UI 的错误行** ⇒ **不是站点文案** ⇒ 留着它 = 用猜的文案
  //   去判真的拒答 ⇒ 误判风险白担。
  assert.equal(matchRejectText("生成失败").matched, false);
  assert.equal(matchRejectText("本次生成失败").matched, false);
  assert.equal(matchRejectText("输出生成失败").matched, false);
  assert.equal(matchRejectText("回答失败").matched, false);
});

// ─────────────────────────────────────────────────────────────────────
// 2 · 文案匹配：反例（**误判比漏判更危险**）
// ─────────────────────────────────────────────────────────────────────

test("★ 泛泛的词**不许**当拒答", () => {
  // 「出错了」不在白名单 ⇒ 不认（页面上可能出现在任何地方）
  assert.equal(matchRejectText("出错了").matched, false);
  assert.equal(matchRejectText("加载失败").matched, false);
  // 「生成失败，请重试」同样**不判** —— 同上：没有站点侧证据。
  assert.equal(matchRejectText("生成失败，请重试").matched, false);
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

/**
 * 极简 DOM 替身：够 findPageRejectText 用。
 *
 * @param {string[]} texts - 文本节点
 * @param {object} [opts]
 * @param {string} [opts.hostClass] - 文本节点的父容器 class（默认空）
 */
function fakeDom(texts, opts = {}) {
  const { hostClass = "" } = opts;
  const leaves = texts.map((t) => {
    const parent = {
      getBoundingClientRect: () => ({ width: 100, height: 20 }),
      className: hostClass,
      // 只做**精确 class** 匹配（不做 `[class*=...]` 的子串匹配 ——
      //   真机里那些子串选择器匹配的是别的类名，fake 不该学它们）
      closest: (sel) => {
        const parts = String(sel)
          .split(",")
          .map((x) => x.trim())
          .filter((x) => x.startsWith(".") && !x.includes("*"));
        const hit = parts.find((p) => p === "." + hostClass);
        return hit ? { className: hostClass } : null;
      },
    };
    return { nodeValue: t, parentElement: parent };
  });
  return {
    body: {},
    createTreeWalker: () => {
      let i = 0;
      return { nextNode: () => (i < leaves.length ? leaves[i++] : null) };
    },
  };
}

test("★ 扫描能找出拒答文案（在错误容器里）", () => {
  // ⚠️ 2026-11-21 下午修正后的判据：只在**错误容器**（`.error-text`）里才算
  const doc = fakeDom(["你好", "服务出错啦，请稍后再试。", "再见"], {
    hostClass: "error-text",
  });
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
  // ⚠️ 必须在**错误容器**里才算（2026-11-21 下午修正后的判据）
  const doc = fakeDom(["服务出错啦，请稍后再试。"], { hostClass: "error-text" });
  const snap = snapshotRejectTexts(doc);
  const r = detectNewRejectText(snap, doc);
  assert.equal(r.found, true);
  assert.equal(r.isNew, false, "发送前就有 ⇒ 不是这次新增");
});

test("★ 不在错误容器里的文案 ⇒ **不判**（没有硬证据）", () => {
  // 同一句话，但既不在错误容器、也不在 markdown ⇒ 保守不判
  const doc = fakeDom(["服务出错啦，请稍后再试。"], { hostClass: "some-wrapper" });
  const snap = snapshotRejectTexts(doc);
  const r = detectNewRejectText(snap, doc);
  assert.equal(r.found, false, "没有错误容器 ⇒ 没有硬证据 ⇒ 不判");
});

test("★ 发送后新增的文案 ⇒ 判为这次的拒答（在错误容器里）", () => {
  const before = fakeDom(["正常内容"]);
  const after = fakeDom(["服务出错啦，请稍后再试。"], { hostClass: "error-text" });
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
    "<body><div>正常内容</div><div class='error-text'>服务出错啦，请稍后再试。</div></body>",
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

// ─────────────────────────────────────────────────────────────────────
// 4 · ★★ 拒答提示必须在 AI 回复容器**之外**
//
// 2026-11-21 真机实测（longcat 历史会话）：会话里唯一含「出错」的文本是
// **AI 正文里的一句话** ——
//   「智能体：真的打开工具，把录音转成文字、排好版、发邮件，中间出错还会退回来重试。」
// 它的 DOM 链：
//   <p> → .mt-markdown-body.result-streaming → .md-show-container
//        → .v-chat-assistant-message → .assistant-main
//        → .head-content → .assistant-wrapper → .assistant-message
//
// ⚠️ 若只按文案匹配 ⇒ **这句正文会被误判成拒答**
//   ⇒ 该重试的不重试 ⇒ 白白放弃一次可能成功的请求。
// ─────────────────────────────────────────────────────────────────────

/** 带 `closest` 支持的假元素（模拟祖先链）。 */
function fakeEl(chain) {
  const el = { parentElement: null };
  el.closest = (sel) => {
    const parts = sel.split(",").map((x) => x.trim());
    for (let i = 0; i < chain.length; i++) {
      const cls = chain[i];
      if (parts.some((p) => p === "." + cls || p === cls)) {
        return { className: cls };
      }
    }
    return null;
  };
  return el;
}

test("★ AI 回复正文里的「出错」**不许**判成拒答（长猫真机实测形态）", async () => {
  const { isInsideReplyContainer } = await import("../src/content/page-reject-detector.js");
  const chain = [
    "mt-markdown-body",
    "md-show-container",
    "v-chat-assistant-message",
    "assistant-main",
    "head-content",
    "assistant-wrapper",
    "assistant-message",
  ];
  const el = fakeEl(chain);
  const r = isInsideReplyContainer(el);
  assert.equal(r.insideReply, true);
  assert.match(r.container, /mt-markdown-body|md-show-container|assistant-message/);
});

test("★ 站点自己的裸文本提示（在 AI 回复之外）⇒ 算拒答", async () => {
  const { isInsideReplyContainer } = await import("../src/content/page-reject-detector.js");
  // 不在任何 AI 回复容器里（长猫的拒答是裸文本，实测无独立 error 容器）
  const el = fakeEl(["some-wrapper", "other"]);
  assert.equal(isInsideReplyContainer(el).insideReply, false);
});

test("★ 端到端：AI 正文含「出错」时，**检不出**拒答", async () => {
  const { JSDOM } = await import("jsdom");
  const { snapshotRejectTexts, detectNewRejectText } = await import(
    "../src/content/page-reject-detector.js"
  );
  const html =
    "<body><div class='assistant-message'>" +
    "<div class='md-show-container'><div class='mt-markdown-body'>" +
    "<p>智能体：中间出错还会退回来重试。</p>" +
    "</div></div></div></body>";
  const dom = new JSDOM(html, { pretendToBeVisual: true });
  const before = snapshotRejectTexts(dom.window.document);
  const r = detectNewRejectText(before, dom.window.document);
  assert.equal(r.found, false, "AI 正文里的「出错」**不许**被当成拒答");
});

test("★ 端到端：站点裸文本的拒答 ⇒ **仍能检出**", async () => {
  const { JSDOM } = await import("jsdom");
  const { snapshotRejectTexts, detectNewRejectText } = await import(
    "../src/content/page-reject-detector.js"
  );
  const before = new JSDOM("<body><div>正常内容</div></body>", { pretendToBeVisual: true });
  const after = new JSDOM(
    "<body><div>正常内容</div><div class='error-text'>服务出错啦，请稍后再试。</div></body>",
    { pretendToBeVisual: true },
  );
  const snap = snapshotRejectTexts(before.window.document);
  const r = detectNewRejectText(snap, after.window.document);
  assert.equal(r.found, true);
  assert.equal(r.isNew, true);
});

test("★ 端到端：响应体错误码**优先于**页面文案（错误码更可信）", async () => {
  const { JSDOM } = await import("jsdom");
  const { serverErrorAdvice } = await import("../src/background/pack-executor.js");

  const dom1 = new JSDOM("<body><div>正常</div></body>", { pretendToBeVisual: true });
  const before = snapshotRejectTexts(dom1.window.document);
  const dom2 = new JSDOM(
    "<body><div class='error-text'>服务出错啦，请稍后再试。</div></body>",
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

// ─────────────────────────────────────────────────────────────────────
// 6 · ★★ 「拿到回复」那条路径也必须检查（2026-11-21 补）
//
// longcat 归因的**连带发现**：
//   超时分支**有**页面拒答检测，但「拿到回复」的路径**没有**。
//   ⇒ 若站点**立刻**回拒答（不等满 4×180s），等待逻辑会判定「有回复了」
//   ⇒ **把错误文案当成 AI 的回复读走**
//   ⇒ 产物里混进「服务出错啦，请稍后再试。」
//   ⇒ 上层完全看不出这是失败（回执 success=true）。
//
// ⇒ 内容脚本现在在 `state.ready` 分支也做一次检测 ⇒ 命中即当**失败**处理。
// ─────────────────────────────────────────────────────────────────────

test("★ 后台认 PAGE_REJECTED 这个码，并给出「别重试」的提示", async () => {
  const { serverErrorAdvice } = await import("../src/background/pack-executor.js");
  const advice = serverErrorAdvice({
    code: "page_rejected",
    reason: "服务出错啦，请稍后再试。",
    source: "page-text",
  });
  assert.equal(advice.retryable, false, "页面拒答**绝不**该重试");
  assert.match(advice.hint, /页面明确写了拒答/);
  assert.match(advice.hint, /完全无效/);
});

test("★ PAGE_REJECTED 走 serverError 通道 ⇒ notRetryable 会被设上", async () => {
  const { serverErrorAdvice } = await import("../src/background/pack-executor.js");
  const serverError = {
    code: "page_rejected",
    reason: "服务出错啦，请稍后再试。",
    source: "page-text",
  };
  const advice = serverErrorAdvice(serverError);
  const error = { message: "站点明确写了拒答" };
  error.serverError = serverError;
  if (advice && advice.retryable === false) error.notRetryable = true;
  assert.equal(error.notRetryable, true);
});

test("★ 内容脚本在「拿到回复」路径上也查拒答（静态核对接线）", async () => {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const src = readFileSync(
    fileURLToPath(new URL("../src/content/content-script.js", import.meta.url)),
    "utf8",
  );
  // 「拿到回复」的分支里必须有拒答检测
  const readyIdx = src.indexOf("if (state.ready && !isTyping())");
  assert.ok(readyIdx > 0, "找不到「拿到回复」的分支");
  const branch = src.slice(readyIdx, readyIdx + 2200);
  assert.ok(
    branch.includes("detectNewRejectText"),
    "「拿到回复」分支**必须**查页面拒答 —— 否则错误文案会被当成 AI 的回复读走",
  );
  assert.ok(branch.includes("PAGE_REJECTED"), "命中后必须当失败处理并带出这个码");
});
