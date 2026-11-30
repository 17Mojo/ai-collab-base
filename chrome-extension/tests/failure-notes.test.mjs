/**
 * 诊断证据必须到达人眼（台账 N258）。
 *
 * ## 这条缺陷的形状
 *
 * 仓库里有一整排「只写不读」的诊断字段：`inputCleared`（N244 搬进回执）、
 * `overlayGuardErrors`（N249 搬进回执）、`diag` / `serverError` / `overlay` /
 * `output_oversize` / `retryAttempts`（执行器写）。它们全都停在内存对象上，
 * 而**唯一**会到达人的通道只有一条：
 *
 *   `stepResult.error` → `execution.errors[0].message` → `recordRun()`
 *   → `chrome.storage.local["runHistory"]` → 设置页「执行历史」
 *
 * ⇒ 所以「把证据搬到下一个对象」不等于「让人看得见」。N244 当年搬到 `error`
 *   上就结案了，而那个 error 在 catch 结束后就被丢掉。
 *
 * ## 为什么后半段要驱动 `execute()` 而不是只测 `_executeStep`
 *
 * `_executeStep` 返回的 `stepResult` **本身也没有消费者**（`execution.steps`
 * 只进 `executionHistory`，而那个数组零消费方）。真正到人的是 `execute()`
 * 组装的 `errors[0].message`。只断言 stepResult 就等于又验了「搬到下一层」。
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { failureNotes, withFailureNotes } from "../src/utils/failure-notes.js";
import PackExecutor from "../src/background/pack-executor.js";

// ── failureNotes 本身 ────────────────────────────────────────────────

test("没有任何证据时返回空串 —— 不许无中生有地加括号", () => {
  assert.equal(failureNotes(null), "");
  assert.equal(failureNotes({}), "");
  assert.equal(failureNotes(new Error("plain")), "");
  assert.equal(failureNotes({ inputCleared: false, overlayGuardErrors: 0 }), "");
});

test("inputCleared ⇒ 明说「很可能已经发出去了」，别让人误判成没发", () => {
  const note = failureNotes({ inputCleared: true });
  assert.match(note, /^（.*）$/, "必须是括号包住的附注，不能顶掉原句");
  assert.match(note, /已经发出/, "要给出方向性结论，不能只复述字段名");
  assert.match(note, /没等到回复/);
});

test("overlayGuardErrors>0 ⇒ 「结论不可信」，0 次不提", () => {
  assert.match(failureNotes({ overlayGuardErrors: 3 }), /报错 3 次/);
  assert.match(failureNotes({ overlayGuardErrors: 3 }), /不可信/);
  assert.equal(failureNotes({ overlayGuardErrors: 0 }), "");
});

test("retryAttempts：1 次不提（那就等于没重试），>1 才提", () => {
  assert.equal(failureNotes({}, { retryAttempts: 1 }), "");
  assert.equal(failureNotes({}, { retryAttempts: undefined }), "");
  assert.match(failureNotes({}, { retryAttempts: 2 }), /共尝试 2 次/);
});

test("多条证据并列时用「；」分隔，顺序稳定", () => {
  const note = failureNotes({ inputCleared: true, overlayGuardErrors: 2 }, { retryAttempts: 3 });
  assert.match(note, /已经发出[^；]*；[^；]*报错 2 次[^；]*；共尝试 3 次/);
});

test("withFailureNotes 幂等：同一句附注不会叠两遍", () => {
  const notes = failureNotes({ inputCleared: true });
  const once = withFailureNotes("超时了", notes);
  assert.equal(withFailureNotes(once, notes), once, "重复调用必须原样返回");
  assert.equal(withFailureNotes("超时了", ""), "超时了", "没有附注就一个字都不加");
});

// ── 端到端：真的到得了 errors[0].message ──────────────────────────────

/**
 * 造一个「只有一步 AI」的最小 Pack，并把那一步替换成必抛的桩。
 * @param {object} thrown 桩抛出的错误
 * @param {{maxRetries?: number}} [opts]
 */
function makeExecutor(thrown, { maxRetries = 0 } = {}) {
  const pack = {
    id: "notes-pack",
    workflow: { steps: [{ id: "s1", type: "ai", name: "会失败的一步", config: {} }] },
  };
  const executor = new PackExecutor();
  executor.packs.set(pack.id, pack);
  executor.options.maxRetries = maxRetries;
  executor.options.retryDelay = 0;
  executor._delay = async () => {};
  executor._executeAIStep = async () => {
    throw thrown;
  };
  executor._executeStepByType = async () => {
    throw thrown;
  };
  return executor;
}

test("★ 端到端：inputCleared 的证据必须出现在 errors[0].message（设置页显示的就是它）", async () => {
  const err = new Error("Response timeout");
  err.code = "RESPONSE_TIMEOUT";
  err.inputCleared = true;
  err.overlayGuardErrors = 4;

  const result = await makeExecutor(err).execute("notes-pack", {}, { tabId: 1 });

  assert.equal(result.status, "failed");
  const msg = result.errors[0].message;
  assert.match(msg, /Step s1 failed/, "原句必须保留，附注只追加");
  assert.match(msg, /已经发出/, "★ 这条不到这里，就等于 N249/N244 白修了");
  assert.match(msg, /报错 4 次/);
});

test("端到端：重试过就写清次数（回答「为什么会话里多了一条提问」）", async () => {
  const err = new Error("Chat input not found"); // 可重试
  const result = await makeExecutor(err, { maxRetries: 2 }).execute("notes-pack", {}, { tabId: 1 });

  assert.equal(result.status, "failed");
  assert.match(result.errors[0].message, /共尝试 2 次/);
});

test("端到端：没有证据时不污染文案（附注是加餐，不是必填）", async () => {
  const result = await makeExecutor(new Error("Chat input not found")).execute(
    "notes-pack",
    {},
    { tabId: 1 },
  );
  assert.equal(result.errors[0].message, "Step s1 failed: Chat input not found");
});

test("★ 结构断言：不许再加没人读的字段 —— 附注必须仍走 error 字符串", async () => {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const src = readFileSync(
    fileURLToPath(new URL("../src/background/pack-executor.js", import.meta.url)),
    "utf8",
  );
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.ok(
    /withFailureNotes\(\s*stepResult\.error/.test(code),
    "失败出口必须把附注拼进 stepResult.error（那是通往 runHistory 的唯一路径）",
  );
});
