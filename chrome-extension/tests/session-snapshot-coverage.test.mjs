/**
 * 会话页快照的覆盖（N53）
 *
 * ## 它守什么
 *
 * 落地页是「新对话」，**一条消息都没有** ⇒ `messageList` 必然 0 命中 ⇒
 * 真实快照对 `messageList` / `messageContent` 的覆盖是 **0**。
 * 历史上两轮 L2 定位失败栽在这：快照说「选择器 0 命中」，
 * 实际是「采在了一页本来就没有消息的地方」。
 *
 * 而 `message-model.mjs` 的不变量 1（命中的元素必须全空）**只在落地页成立** ——
 * 会话页上「messageList 命中 3 个有内容的元素」恰恰是**正确**的，
 * 此前会被判成硬伤（本轮实采 deepseek 会话页就撞上了：
 * 3 个 `.ds-assistant-message-main-content` 被判「计数被界面外壳撑起来」，
 * 采集器退出码 1 ⇒ **真机证据被自己的检查拒掉了**）。
 *
 * 本文件守三件事：
 *   1. 页种判定：URL 特征 + 消息证据，双证据；
 *   2. 不变量按页种切换（落地页「必须全空」/ 会话页「应当非空」）；
 *   3. **真实快照里确实有会话页那份** —— 且它对 messageList 的覆盖 > 0
 *      （否则 N53 又白做了）。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

import { assessPageKind, pageKindInvariants } from "./real-machine/page-kind.mjs";
import { assessMessageCountModel } from "./real-machine/message-model.mjs";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const SESSION_FIXTURE = join(ROOT, "real-machine", "fixtures", "real", "deepseek.session.json");

// ─────────────────────────────────────────────────────────────────────
// 1 · 页种判定
// ─────────────────────────────────────────────────────────────────────

test("有内容的消息元素 ⇒ 会话页（哪怕 URL 还没变）", () => {
  const r = assessPageKind({ url: "https://x.example/", nonEmptyMessages: 3 });
  assert.equal(r.kind, "session");
  assert.match(r.reasons.join("; "), /有内容的消息元素/);
});

test("URL 有会话特征 ⇒ 会话页（即使消息还没生成）", () => {
  for (const [url, id] of [
    ["https://chat.deepseek.com/a/chat/s/b91c2d44-da98-4eed-b6a4-3b58d46d3201", "deepseek"],
    ["https://www.kimi.com/chat/1a1c7589-5aa2-8dd8-8000-09074d08590c", "kimi"],
    ["https://chatglm.cn/chat/general/6b0017faa4fa0b8afc49b6e6", "chatglm"],
    ["https://yuanbao.tencent.com/chat/na", "yuanbao"],
  ]) {
    const r = assessPageKind({ url, nonEmptyMessages: 0, platformId: id });
    assert.equal(r.kind, "session", `${url} 应判成会话页`);
    assert.ok(r.urlEvidence.length > 0);
  }
});

test("两个证据都没有 ⇒ unknown（不许猜成落地页）", () => {
  const r = assessPageKind({ url: "https://www.kimi.com/", nonEmptyMessages: 0, totalMessages: 0 });
  assert.equal(r.kind, "unknown");
  assert.match(r.reasons.join("; "), /无法判定/);
});

test("落地页：命中空容器 ⇒ landing", () => {
  const r = assessPageKind({ url: "https://www.kimi.com/", nonEmptyMessages: 0, totalMessages: 5 });
  assert.equal(r.kind, "landing");
});

// ─────────────────────────────────────────────────────────────────────
// 2 · 不变量按页种切换
// ─────────────────────────────────────────────────────────────────────

test("落地页的不变量：命中的元素必须全空", () => {
  const inv = pageKindInvariants("landing");
  assert.equal(inv.checkNonEmpty, true);
  assert.equal(inv.expectNonEmpty, false);
});

test("会话页的不变量：命中的元素应当非空（那是真消息气泡）", () => {
  const inv = pageKindInvariants("session");
  assert.equal(inv.checkNonEmpty, false);
  assert.equal(inv.expectNonEmpty, true);
});

test("页种未知 ⇒ 两个方向都不施加（不猜）", () => {
  const inv = pageKindInvariants("unknown");
  assert.equal(inv.checkNonEmpty, false);
  assert.equal(inv.expectNonEmpty, false);
});

test("★ 会话页上「messageList 命中有内容的元素」不再被判成硬伤", () => {
  // 这正是 N53 原文描述的失败：实采 deepseek 会话页时
  // 3 个 `.ds-assistant-message-main-content` 被判「计数被界面外壳撑起来」，
  // 采集器退出码 1 ⇒ 真机证据被自己的检查拒掉了。
  const dom = {
    messageListSelectors: [
      {
        selector: ".ds-assistant-message-main-content",
        matched: true,
        count: 3,
        samples: [
          { tag: "div", className: "ds-markdown", textLength: 234, childCount: 2 },
          { tag: "div", className: "ds-markdown", textLength: 180, childCount: 2 },
          { tag: "div", className: "ds-markdown", textLength: 372, childCount: 3 },
        ],
      },
    ],
    messageList: { count: 3 },
    isTyping: false,
    typingIndicatorSelectors: [],
  };

  const asSession = assessMessageCountModel(dom, { pageKind: "session" });
  assert.equal(asSession.ok, true, "会话页上这不该是硬伤");
  assert.ok(
    asSession.notes.some((n) => /这正是真消息气泡/.test(n)),
    "应当明确记下「这是真消息气泡」",
  );

  // 同一份 DOM，在落地页语境下**仍然**是硬伤 —— 不变量本身没被削弱
  const asLanding = assessMessageCountModel(dom, { pageKind: "landing" });
  assert.equal(asLanding.ok, false, "落地页语境下仍要判成硬伤（不变量没被削弱）");
});

test("同一份 DOM 在 unknown 语境下不施加任一方向的不变量", () => {
  const dom = {
    messageListSelectors: [
      { selector: ".x", matched: true, count: 3, samples: [{ tag: "div", className: "y", textLength: 10 }] },
    ],
    messageList: { count: 3 },
    isTyping: false,
    typingIndicatorSelectors: [],
  };
  const r = assessMessageCountModel(dom, { pageKind: "unknown" });
  assert.equal(r.ok, true, "不知道就不下判断");
});

// ─────────────────────────────────────────────────────────────────────
// 3 · 真实快照里必须有会话页那份
// ─────────────────────────────────────────────────────────────────────

test("真实快照里必须有会话页的那一份，且 pageKind=session", () => {
  assert.ok(
    existsSync(SESSION_FIXTURE),
    `缺会话页快照 ${SESSION_FIXTURE} —— 没有它，真实快照对 messageList 的覆盖仍是 0（N53 白做）`,
  );
  const d = JSON.parse(readFileSync(SESSION_FIXTURE, "utf8"));
  assert.equal(d.pageKind, "session");
  assert.ok(d.pageKindEvidence?.length, "必须记下页种判定依据");
});

test("★ 会话页快照对 messageList 的覆盖 > 0（这是 N53 的全部意义）", () => {
  const d = JSON.parse(readFileSync(SESSION_FIXTURE, "utf8"));
  const matched = (d.messageListSelectors || []).filter((s) => s.matched && s.count > 0);
  assert.ok(matched.length > 0, "会话页快照里 messageList 必须有命中");
  assert.ok(d.messageCount > 0, "会话页快照必须有消息");

  // 而且必须是**有内容**的（空容器不算覆盖）
  const withText = matched.flatMap((s) => s.samples || []).filter((x) => (x.textLength ?? 0) > 0);
  assert.ok(withText.length > 0, "命中的消息元素必须有文字 —— 空容器不算覆盖");
});

test("★ 会话页快照对 messageContent 的覆盖 > 0", () => {
  const d = JSON.parse(readFileSync(SESSION_FIXTURE, "utf8"));
  const matched = (d.messageContentSelectors || []).filter((s) => s.matched && s.count > 0);
  assert.ok(matched.length > 0, "会话页快照里 messageContent 必须有命中");
});

test("★ 采集器必须显式传 pageKind（默认值是 landing，漏传会把会话页误判成落地页）", () => {
  const src = readFileSync(join(ROOT, "real-machine", "snapshot-capture.mjs"), "utf8");
  assert.ok(
    /assessMessageCountModel\(dom,\s*\{\s*pageKind/.test(src),
    "snapshot-capture 必须显式传 pageKind —— 不传会落到默认的 landing，" +
      "会话页上的真消息会被判成「界面外壳」硬伤",
  );
});

test("采集器必须把 pageKind 落进 sidecar（否则证据里看不出这一页是什么页）", () => {
  const src = readFileSync(join(ROOT, "real-machine", "snapshot-capture.mjs"), "utf8");
  assert.ok(/pageKind:\s*pageKindInfo\.kind/.test(src), "sidecar 必须含 pageKind");
  assert.ok(/pageKindEvidence/.test(src), "sidecar 必须含判定依据（pageKindEvidence）");
});

test("采集器支持 --url（会话 URL 只能从侧栏历史取，platform.url 表达不了）", () => {
  const src = readFileSync(join(ROOT, "real-machine", "snapshot-capture.mjs"), "utf8");
  assert.ok(/--url=/.test(src), "必须有 --url 参数");
  assert.ok(/args\.url\s*\|\|\s*platform\.url/.test(src), "--url 必须能覆盖平台默认 URL");
});

test("会话页快照的消息计数模型必须成立（不然采集器退出码 1，证据被自己的检查拒掉）", () => {
  const d = JSON.parse(readFileSync(SESSION_FIXTURE, "utf8"));
  assert.equal(d.messageCountModel?.ok, true, `模型不成立：${d.messageCountModel?.reason}`);
});
