/**
 * 「回复太短」这条失败**不许重发** —— 2026-11-24 元宝真机实测的红线
 *
 * ## 现场
 *
 * 冒烟包（`packs/examples/external-user-smoke.json`）只有一步：让 AI
 * 「只回复这一句话：你好，Prompt Pack 冒烟自检通过。」
 *
 * 真机（元宝）结果：
 *   - AI 答得**完全正确**：`你好，Prompt Pack 冒烟自检通过。`（22 字）
 *   - 阈值 `MIN_AI_CONTENT_LENGTH_DEFAULT = 50` ⇒ 判成「流式开头碎片」⇒ 失败
 *   - 断言抛的是**裸 Error**（没有 code）⇒ `failureStrategy()` 落到兜底 RETRY
 *   - RETRY × 3 ⇒ **同一句话发了 4 遍**
 *
 * 三条独立证据：
 *   1. 回执 `tally.button = 4`（一次运行里点发送按钮 4 次）
 *   2. 回执耗时 42.7s ≈ 4 次「发送 + 等正文稳定」
 *   3. 只读探针打开那条会话数气泡：`totalHits = 8`（**4 问 4 答，全部一字不差**）
 *
 * ## 为什么这条要单独成文件
 *
 * 它不是「阈值调大一点」的问题，是**语义错**：
 * 「取到的正文太短」意味着**消息已经发出去了**（页面刷出了新正文），
 * 与 `Response timeout` 同一个前提 ⇒ 该做的是「续等」，不是「重发」。
 * 重发的代价是用户的会话里多出重复提问、额度被烧：
 * 这类错**在单测里看不出**（每条断言都可以是对的），只在真机会话里看得见。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

import { loadServiceWorker } from "./helpers/service-worker-harness.mjs";
import {
  AI_CONTENT_TOO_SHORT_CODE,
  MIN_AI_CONTENT_LENGTH_DEFAULT,
  isUsableAIContent,
} from "../src/utils/wait-policy.js";
import { FAILURE_STRATEGY, failureStrategy } from "../src/utils/retry-policy.js";

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * 从本文件所在目录往上找交付的 Pack。
 *
 * **不能写死 `../../packs`**：变异检查会把整个 `tests/` 复制到
 * `<扩展根>/.mutation-tmp/tests/`，深度多一层 ⇒ `../../packs` 落到
 * `<扩展根>/packs`（不存在）⇒ 这条测试在副本里恒红（ENOENT）⇒
 * 针对它的变异永远「杀死」，守护关系其实从没被真正验证过。
 *
 * @param {string} rel
 * @returns {string}
 */
function findUpwards(rel) {
  let dir = HERE;
  for (let i = 0; i < 6; i += 1) {
    const candidate = resolve(dir, rel);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(`找不到 ${rel}：从 ${HERE} 往上找了 6 层都没有`);
}

const SMOKE_PACK_PATH = () => findUpwards("packs/examples/external-user-smoke.json");

/** 元宝真机实际回来的那句（22 字，一字不差，抄自会话探针证据）。 */
const REAL_SHORT_REPLY = "你好，Prompt Pack 冒烟自检通过。";

/** 只跑一步 AI 的 Pack（形状与 external-user-path.test.mjs 里那份一致）。 */
const AI_PACK = {
  metadata: { pack_id: "short-reply-ai", pack_name: "短回复不重发" },
  workflow: {
    steps: [{ id: "step_ai", type: "ai", prompt_template: "你好" }],
  },
};

const countType = (messages, type) => messages.filter((m) => m.msg?.type === type).length;
// ⚠️ 广播消息（`chrome.runtime.sendMessage`）在测试台里是**裸消息**，
//    标签页消息才是 `{tabId, msg}` —— 两者形状不同，别用同一个取值器。
const countRuntime = (messages, type) => messages.filter((m) => m?.type === type).length;

// ─────────────────────────────────────────────────────────────────────
// A. 语义分流：这个错误码必须归「续等」，不许归「重发」
// ─────────────────────────────────────────────────────────────────────

test("★ 「正文太短」归 RESUME_WAIT（续等），不是 RETRY（重发）", () => {
  const strategy = failureStrategy({ code: AI_CONTENT_TOO_SHORT_CODE });
  assert.equal(
    strategy,
    FAILURE_STRATEGY.RESUME_WAIT,
    "取到的正文太短 ⇒ 消息已经发出去了 ⇒ 必须续等；归 RETRY 就会把同一句话再发一遍",
  );
});

test("错误码字面量两处一致（wait-policy 与 retry-policy 各写一份，防漂移）", () => {
  // retry-policy 为了让「语义优先」那一段读起来是连续的，用的是字面量。
  // 两处一旦不一致，映射会**静默失效**：它不会报错，只会退回 RETRY 重发。
  assert.equal(AI_CONTENT_TOO_SHORT_CODE, "AI_CONTENT_TOO_SHORT");
  const viaRetryPolicy = failureStrategy({ code: "AI_CONTENT_TOO_SHORT" });
  assert.equal(viaRetryPolicy, FAILURE_STRATEGY.RESUME_WAIT);
});

test("没有错误码的裸 Error 仍按老规矩走 RETRY（别把兜底逻辑一起改掉）", () => {
  assert.equal(failureStrategy(new Error("随便一个失败")), FAILURE_STRATEGY.RETRY);
});

// ─────────────────────────────────────────────────────────────────────
// B. 真链路：短回复失败之后，SEND_TO_AI 只许出现 1 次
// ─────────────────────────────────────────────────────────────────────

test("★★ 真 EXECUTE_PACK：短回复失败后不许重发（SEND_TO_AI 恰好 1 次）", async () => {
  let reply = { success: true, result: { content: REAL_SHORT_REPLY, baselineCount: 2 } };
  const { send, tabMessages } = await loadServiceWorker([AI_PACK], {
    tabsSendMessageResponse: (_tabId, msg) => {
      if (msg.type === "SEND_TO_AI") return reply;
      // 续等回同一句短回复 ⇒ 仍然「太短」⇒ 这一次如实失败（上限就是 1 次续等）
      if (msg.type === "WAIT_FOR_RESPONSE") return reply;
      return { success: true, result: {} };
    },
  });

  const response = await send({
    type: "EXECUTE_PACK",
    packId: "short-reply-ai",
    input: {},
    tabId: 42,
  });

  assert.equal(response?.success, false, "22 字 < 50 字默认阈值 ⇒ 这一步必须失败");

  const sends = countType(tabMessages, "SEND_TO_AI");
  assert.equal(
    sends,
    1,
    `短回复失败**绝不允许重发**，实际 SEND_TO_AI 发了 ${sends} 次` +
      "（2026-11-24 元宝真机就是这么把同一句话发了 4 遍，会话里留下 4 条重复提问）",
  );

  // 续等：上限 1 次。多了就是白等，少了就等于没救「真碎片」那种情况。
  assert.equal(
    countType(tabMessages, "WAIT_FOR_RESPONSE"),
    1,
    "应当续等恰好 1 次（够分辨「是碎片」还是「站点就这么短」）",
  );
});

test("续等真的把「发送前」的条数带回去了（不带就等于白等满一个窗口）", async () => {
  const { send, tabMessages } = await loadServiceWorker([AI_PACK], {
    tabsSendMessageResponse: (_tabId, msg) => {
      if (msg.type === "SEND_TO_AI") {
        return { success: true, result: { content: REAL_SHORT_REPLY, baselineCount: 7 } };
      }
      return { success: true, result: { content: REAL_SHORT_REPLY, baselineCount: 7 } };
    },
  });

  await send({ type: "EXECUTE_PACK", packId: "short-reply-ai", input: {}, tabId: 42 });

  const resume = tabMessages.find((m) => m.msg?.type === "WAIT_FOR_RESPONSE");
  assert.ok(resume, "必须发生一次续等");
  assert.equal(
    resume.msg.baselineCount,
    7,
    "续等必须沿用**发送前**的基准条数（就地快照会把刚落地的回复算进基准 ⇒ countGrew 恒 false）",
  );
});

test("广播投递（没有基准条数）时也不许退化成重发", async () => {
  // 广播：没有 targetTabId ⇒ 无法续等。正确行为是**如实失败**，
  // 而不是「反正等不了，那就再发一次吧」。
  const { send, tabMessages, runtimeMessages } = await loadServiceWorker([AI_PACK], {
    runtimeSendMessageResponse: { success: true, result: { content: REAL_SHORT_REPLY } },
    tabsSendMessageResponse: { success: true, result: { content: REAL_SHORT_REPLY } },
  });

  const response = await send({ type: "EXECUTE_PACK", packId: "short-reply-ai", input: {} });

  assert.equal(response?.success, false, "短回复在广播路径上同样必须失败");
  assert.equal(
    countRuntime(runtimeMessages, "SEND_TO_AI"),
    1,
    "广播路径同样不许重发",
  );
  assert.equal(countType(tabMessages, "SEND_TO_AI"), 0, "广播路径不该走 tabs.sendMessage 发送");
  assert.match(
    String(response?.error || ""),
    /不重发/,
    "广播投递时失败原因要说清「不重发」以及为什么（拿不到基准条数就没法续等）",
  );
});

// ─────────────────────────────────────────────────────────────────────
// D. 成功信封必须把「发送前基准」交出去（续等靠它，本地测试台造不出来）
// ─────────────────────────────────────────────────────────────────────

test("★ 内容脚本的成功信封必须带回 baselineCount（续等着它，缺了就白等）", () => {
  // 为什么是**静态**断言：这条链路要真内容脚本 + 真站点 DOM 才能跑，
  // 而下面所有用例的 tabs 回话都是测试台伪造的 —— 伪造的回话里当然会有
  // baselineCount，于是「生产代码有没有往外递」这件事**永远测不到**。
  //
  // 真机上的后果是具体的：内容脚本不递 ⇒ `error.baselineCount` 缺失 ⇒
  // `_resumeWaitForResponse` 直接抛 RESUME_WAIT_NO_BASELINE ⇒
  // 「太短」这种可救的失败变成不可救，还得靠人重跑。
  const src = readFileSync(resolve(HERE, "../src/content/content-script.js"), "utf8");
  const at = src.indexOf("resolve({\n          messageCount: currentCount,");
  assert.notEqual(at, -1, "找不到等待成功的那处 resolve —— 本断言与代码脱节了，要更新锚点");
  const block = src.slice(at, at + 700);
  assert.match(
    block,
    /baselineCount: initialCount/,
    "成功信封里必须带 baselineCount：它是「续等用发送前那个数」的唯一来源",
  );
  assert.match(block, /baselineContent: initialContent/, "内容基准同理（虚拟列表站点续等要靠它）");
});

// ─────────────────────────────────────────────────────────────────────
// C. 冒烟包：产品自带的第一次自检路径必须能通过
// ─────────────────────────────────────────────────────────────────────

test("★ 冒烟包必须声明 min_output_length —— 否则它永远不可能通过", () => {
  const pack = JSON.parse(readFileSync(SMOKE_PACK_PATH(), "utf8"));
  const step = pack.workflow.steps[0];
  const declared = step?.config?.min_output_length;

  assert.equal(
    typeof declared,
    "number",
    "冒烟包让 AI「只回复一句话」，预期回复 22 字，而默认阈值是 50" +
      " ⇒ 不声明 min_output_length 的话，这条**产品自带的第一次自检**永远红。",
  );
  assert.ok(
    isUsableAIContent(REAL_SHORT_REPLY, declared),
    `声明了 min_output_length=${declared}，真机回来的 22 字回复就必须能通过`,
  );
});

test("反证：同一句回复在默认阈值下**确实**会被判失败（所以那个字段是承重的）", () => {
  // 这条不是重复上一条：它证明「加了字段」不是装饰。
  // 若哪天默认阈值降下来了，这条会红 ⇒ 提醒把这个字段的必要性重新评估，
  // 而不是把一个已经无用的配置留在包里。
  assert.equal(MIN_AI_CONTENT_LENGTH_DEFAULT, 50);
  assert.equal(isUsableAIContent(REAL_SHORT_REPLY, MIN_AI_CONTENT_LENGTH_DEFAULT), false);
  assert.equal(REAL_SHORT_REPLY.length, 22, "证据里那句回复就是 22 字");
});
