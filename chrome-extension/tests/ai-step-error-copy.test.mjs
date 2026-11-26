/**
 * AI 步骤失败文案的**分层**（N168）。
 *
 * ## 缺陷长什么样
 *
 * 投递失败时抛给用户的是一整串技术信息：
 *
 * ```
 * 无法把提示词发到标签页 1785715469：Could not establish connection.
 * Receiving end does not exist.请确认该页面是受支持的 AI 站点（…），
 * 并在扩展装好之后刷新一次页面。
 * ```
 *
 * 一个用户从没见过的数字（标签页 id）+ 一句 Chrome 内部错误 —— 这两样对他
 * 没有任何用处，对开发者才有。而真正有用的那句动作（「刷新一次」）被夹在中间。
 * 真机回执里这句话原样出现在状态栏（`RESULT-FIRST-USER-SESSION-2026-11-25.md`
 * 第 74 行）。
 *
 * ## 修法：**同一件事写两遍，给两拨人看**
 *
 * - 用户看到的（`error.message` ⇒ 状态栏）只说该做什么；
 * - 排查需要的（tabId + 原始 message）走 `error.diag` ⇒ `stepResult.diag`，
 *   跟着执行回执一起留档。
 *
 * 为什么不是 `console.warn` 了事：Service Worker 一睡 console 就没了，而
 * 「为什么没连上」恰恰是那之后才需要看的现场。回执会落盘，console 不会。
 *
 * ## 判据是什么、不是什么
 *
 * 判的是**信息在哪一层**，不是「文案好不好」：
 *   1. 用户层：不许出现 tabId 数字、不许出现 Chrome 原文；
 *   2. 诊断层：tabId 与原文必须都还在（否则是「为了好看把信息删了」）；
 *   3. 用户层必须留一个可执行动作（「刷新」）—— 否则下一版很容易退化成
 *      一句中性的「发送失败」，看着干净，用户仍然不知道该干什么。
 *
 * 为什么要单钉第 3 条：把技术串删掉是最容易的一步，删完之后「提示变短了」
 * 会让所有人以为修好了，而用户手里还是没有任何动作。文案的可测试部分
 * 只有「有没有动作」，所以只能钉这个。
 *
 * 用法：node --test tests/ai-step-error-copy.test.mjs
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { loadServiceWorker } from "./helpers/service-worker-harness.mjs";

/** 真机里出现过的那个 id（`RESULT-FIRST-USER-SESSION-2026-11-25.md`） */
const TAB_ID = 1785715469;

/** Chrome 在「标签页里没有接收端」时给的原文 */
const RAW = "Could not establish connection. Receiving end does not exist.";

const AI_PACK = {
  metadata: { pack_id: "error-copy", pack_name: "错误文案分层" },
  workflow: {
    steps: [
      {
        id: "step_ai",
        type: "ai",
        prompt_template: "你好",
        // 这条错误没有 code ⇒ failureStrategy 判 RETRY。关掉重试
        // （`retry: false`）是为了让「一次失败」就是最终结论，
        // 不用等 3 个 retryDelay —— 本文件验的是文案，不是重试次数。
        retry: false,
      },
    ],
  },
};

/**
 * 让 `chrome.tabs.sendMessage` 抛错，跑完整条 Pack。
 *
 * 抛错（而不是回 `{success:false}`）是**关键**：这条路径模拟的正是
 * 「内容脚本根本没注入」——`sendMessage` 的 promise 直接被 reject。
 * 回 `{success:false}` 走的是另一条路（消息送到了、页面说自己没干成活），
 * 那条的文案在 `assertAIStepSucceeded` 里，不归本文件管。
 */
async function runWithSendThrow() {
  const { send, tabMessages } = await loadServiceWorker([AI_PACK], {
    tabsSendMessageResponse: () => {
      throw new Error(RAW);
    },
  });
  const response = await send({
    type: "EXECUTE_PACK",
    packId: "error-copy",
    input: {},
    tabId: TAB_ID,
  });
  return { response, tabMessages };
}

/** 状态栏最终会显示的那句话 */
function userFacingText(response) {
  const message = response?.result?.errors?.[0]?.message || response?.error || "";
  return String(message);
}

test("前提：投递确实失败了，而且走的是「抛错」这条分支", async () => {
  const { response, tabMessages } = await runWithSendThrow();

  assert.equal(response?.success, false, "前置条件：这次执行必须是失败的");
  assert.equal(
    tabMessages.filter((m) => m.msg.type === "SEND_TO_AI").length,
    1,
    "前置条件：提示词应该尝试投递过一次（否则测的是「压根没发」，不是「发不到」）",
  );
});

test("★ 用户层文案里不许有 tabId —— 那个数字他从未见过，也没有任何动作能对上它", async () => {
  const { response } = await runWithSendThrow();
  const text = userFacingText(response);

  assert.ok(text.length > 0, "失败时必须有一句话，不能是空的");
  assert.ok(
    !text.includes(String(TAB_ID)),
    `状态栏里出现了标签页 id。实际「${text}」\n` +
      "      这个数字对用户没有意义，对开发者才有 —— 它应该去 diag，不该在这里。",
  );
  // 半截也不行：`1785715` 这类截断同样是在泄漏内部标识
  assert.ok(
    !/\b17\d{6,}\b/.test(text),
    `状态栏里有疑似 id 的长数字。实际「${text}」`,
  );
});

test("★ 用户层文案里不许有 Chrome 原文 —— 「Receiving end does not exist」不是给人看的", async () => {
  const { response } = await runWithSendThrow();
  const text = userFacingText(response);

  assert.ok(
    !text.includes("Receiving end does not exist"),
    `状态栏里出现了浏览器内部错误原文。实际「${text}」\n` +
      "      原文的意思是「页面里没有我的接收端」，用户能做的最有效动作只有一个：刷新。",
  );
  assert.ok(
    !/Could not establish connection/i.test(text),
    `状态栏里出现了浏览器内部错误原文。实际「${text}」`,
  );
});

test("★ 用户层必须留一个可执行动作 —— 光把技术串删掉不叫修好", async () => {
  const { response } = await runWithSendThrow();
  const text = userFacingText(response);

  assert.match(
    text,
    /刷新/,
    `文案里没有任何用户能做的动作。实际「${text}」\n` +
      "      删掉技术串之后如果只剩一句「发送失败」，看着干净，用户仍然不知道下一步该干什么。",
  );
  // 顺便钉住「说了往哪刷新」：只说「刷新」而不说刷哪个页面，用户会去刷 popup。
  assert.match(text, /页面/, `要指明刷新的对象是页面。实际「${text}」`);
});

test("★★ 诊断信息必须还在：tabId 与原始 message 都要落进 stepResult.diag", async () => {
  // 这条与前面三条是一对。只有前面三条的话，最省事的「修法」是把技术串
  // 直接删掉 —— 全绿，但「为什么连不上」永远查不出来了。
  const { response } = await runWithSendThrow();

  const step = response?.result?.steps?.find((s) => s.id === "step_ai");
  assert.ok(step, "回执里必须有这一步的记录（否则 diag 无处可放）");
  assert.ok(step.diag, `stepResult.diag 丢了。实际 steps=${JSON.stringify(response?.result?.steps)}`);

  assert.equal(step.diag.tabId, TAB_ID, "diag 里必须记下投给了哪个标签页");
  assert.match(
    String(step.diag.raw || ""),
    /Receiving end does not exist/,
    `diag.raw 必须是浏览器原文（不是翻译过的用户文案）。实际「${step.diag.raw}」`,
  );
  assert.equal(
    step.diag.stage,
    "tabs.sendMessage",
    "diag 要说明失败发生在哪一段 —— 「投递失败」与「页面没干成活」是两个不同的故障",
  );
});

test("★ 没有 diag 的错误不许凭空造一个 —— 空对象比没有更坏", async () => {
  // 反向：换成「内容脚本报告失败」（消息送到了），这条路上没有 diag。
  // 若实现写成 `stepResult.diag = error.diag || {}`，这里就会冒出一个 {}，
  // 于是「有没有诊断信息」这个判断在任何失败上都为真 —— 判据立刻失效。
  const { send } = await loadServiceWorker([AI_PACK], {
    tabsSendMessageResponse: () => ({ success: false, error: "Chat input not found" }),
  });
  const response = await send({
    type: "EXECUTE_PACK",
    packId: "error-copy",
    input: {},
    tabId: TAB_ID,
  });

  const step = response?.result?.steps?.find((s) => s.id === "step_ai");
  assert.ok(step, "回执里必须有这一步的记录");
  assert.equal(
    step.diag,
    undefined,
    `这条路径没有诊断字段就不该有。实际 ${JSON.stringify(step.diag)}`,
  );
});
