/**
 * 只读探针：点「新对话」前后，服务端会话 ID 是否变了（N56 第二层）
 *
 * ## 它守什么
 *
 * 证据 `evidence/L2-longcat-selector-count-2026-11-11.json`：
 * longcat 的 URL 是 `https://longcat.chat/c/<uuid>` ⇒ **会话 ID 在 URL 里**；
 * 而 `new-session-control.js` 的重置**只是 `.click()`，不导航**。
 *
 * ⇒ 两种可能：
 * - **A** 站点换了会话 ID ⇒ 「重置成功」是真的，失败另有原因；
 * - **B** 只清了 DOM ⇒ 「重置成功」是**假阳性**。
 *
 * ⚠️ **诚实口径**：未登录 / 没有会话时**必须说「无结论」**，
 * 不能把「没变」当成「证实假设 B」。
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { extractConvId, judgeConvIdProbe } from "./conv-id-probe.mjs";

// ─────────────────────────────────────────────────────────────────────
// 1 · 会话 ID 抽取
// ─────────────────────────────────────────────────────────────────────

test("★ 从 URL 抽出 longcat 的会话 ID", () => {
  assert.equal(
    extractConvId("https://longcat.chat/c/bbb29159-64fd-4fc7-8539-dc92d497011c"),
    "bbb29159-64fd-4fc7-8539-dc92d497011c",
  );
});

test("没有会话 ID ⇒ null（不猜）", () => {
  assert.equal(extractConvId("https://longcat.chat/"), null);
  assert.equal(extractConvId(""), null);
  assert.equal(extractConvId(null), null);
});

// ─────────────────────────────────────────────────────────────────────
// 2 · 结论判定
// ─────────────────────────────────────────────────────────────────────

test("★ 会话 ID 变了 ⇒ 站点换了服务端会话（重置是真的）", () => {
  const j = judgeConvIdProbe(
    { convId: "aaa", assistantCount: 7 },
    { convId: "bbb", assistantCount: 0 },
  );
  assert.equal(j.hasConclusion, true);
  assert.equal(j.verdict, "session-changed");
  assert.match(j.why, /换了服务端会话/);
});

test("★ 会话 ID 没变 ⇒ 只清了 DOM（「重置成功」是假阳性）", () => {
  const j = judgeConvIdProbe(
    { convId: "aaa", assistantCount: 7 },
    { convId: "aaa", assistantCount: 0 },
  );
  assert.equal(j.hasConclusion, true);
  assert.equal(j.verdict, "dom-only");
  assert.match(j.why, /只清了 DOM/);
  assert.match(j.why, /假阳性/);
});

test("★ 没有会话 ⇒ **无结论**（不能把「没变」当成证实）", () => {
  const j = judgeConvIdProbe({ convId: null, assistantCount: 0 }, { convId: null, assistantCount: 0 });
  assert.equal(j.hasConclusion, false);
  assert.equal(j.verdict, "no-conversation");
  assert.match(j.why, /给不出结论/);
  assert.match(j.why, /未登录/);
});

test("只有一侧有会话 ID ⇒ 无结论（partial）", () => {
  const j = judgeConvIdProbe({ convId: null }, { convId: "bbb" });
  assert.equal(j.hasConclusion, false);
  assert.equal(j.verdict, "partial");
});

// ─────────────────────────────────────────────────────────────────────
// 2 · ★ 「点之后没有会话 ID」也是一种结论（2026-11-21 实测）
//
// 实测：点之前 URL = `/c/6947800b-...`（12 条消息）
//      点之后 URL = `/`（**根路径**、0 条消息）
//
// ⇒ 站点**离开了原会话**、换到了一个**全新的空会话**
//   （新会话还没开始对话 ⇒ 还没有 ID）。
//
// ⚠️ 这**不是**「只清了 DOM」：「只清 DOM」应该是 **URL 不变**
//   （还在 `/c/<uuid>`）只是消息清零。
// ─────────────────────────────────────────────────────────────────────

test("★ 点之后 URL 从 /c/<uuid> 变成 / ⇒ **换了会话**（重置是真的）", () => {
  const j = judgeConvIdProbe(
    {
      convId: "6947800b-6429-4dec-960c-8135f456b4ce",
      url: "https://longcat.chat/c/6947800b-6429-4dec-960c-8135f456b4ce",
      messageCount: 12,
    },
    { convId: null, url: "https://longcat.chat/", messageCount: 0 },
  );
  assert.equal(j.hasConclusion, true);
  assert.equal(j.verdict, "session-changed");
  assert.match(j.why, /离开了原会话/);
  assert.match(j.why, /全新的空会话/);
});

test("★ 点之后没 ID 但 **URL 没变** ⇒ 仍是无结论（只清 DOM 的可能）", () => {
  const j = judgeConvIdProbe(
    {
      convId: "6947800b-6429-4dec-960c-8135f456b4ce",
      url: "https://longcat.chat/c/6947800b-6429-4dec-960c-8135f456b4ce",
    },
    { convId: null, url: "https://longcat.chat/c/6947800b-6429-4dec-960c-8135f456b4ce" },
  );
  assert.equal(j.hasConclusion, false);
  assert.equal(j.verdict, "partial");
  assert.match(j.why, /URL 没变/);
});

// ─────────────────────────────────────────────────────────────────────
// 3 · 守护：这个探针不许发消息
// ─────────────────────────────────────────────────────────────────────

test("★ 探针**不许**发送消息或输入文字", async () => {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const src = readFileSync(
    fileURLToPath(new URL("./conv-id-probe.mjs", import.meta.url)),
    "utf8",
  );
  const code = src
    .split("\n")
    .filter((ln) => !/^\s*(\/\/|\*|\/\*)/.test(ln))
    .join("\n");
  // 只允许点「新对话」控件；不许调发送、不许输入
  assert.ok(!/SEND_TO_AI|sendButton|sendMessage/.test(code), "不许发消息");
  assert.ok(!/injectText|fill\(|type\(/.test(code), "不许输入文字");
  // 声明的红线要与代码一致
  assert.ok(/typed:\s*false/.test(src) && /sent:\s*false/.test(src), "红线要如实声明");
});
