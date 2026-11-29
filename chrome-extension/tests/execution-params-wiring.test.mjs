/**
 * 重试与超时参数真的进了执行路径（台账 N254 / N255）
 *
 * ## 两条缺陷
 *
 * **N254 —— 设置页的「执行超时」是个死控件。**
 *   `applyExecutionSettings()` 把值写进 `packExecutor.options.timeout`，
 *   然后**没有任何人读它**（全仓 grep 只有那一处赋值）。于是设置页调大调小
 *   都不影响行为，而用户会据此以为「我已经把超时调长了」。
 *   这和 H-01 / N92 是同一个病：设置存下来了，没有消费方。
 *
 * **N255 —— 重试循环的两处判据。**
 *   ① `step.retries || this.options.maxRetries`：`retries: 0`（作者显式说
 *      「别重试」）是 falsy ⇒ 被替换成全局默认 3 次 ⇒ **3 条重复提问**。
 *   ② 循环内只在**进入前**分流一次：重试途中失败的语义可能变坏
 *      （第 1 次「输入框找不到」可重发，第 2 次「页面明确拒答」重发无效），
 *      不重新分流就会继续把同一句提示词再发一遍。
 *
 * ## 为什么超时规则单独成一个纯函数
 *
 * 三个来源（步骤级 / 设置页 / 站点底线）分量不同，混在 case 分支里既测不了
 * 也没人说得清优先级。抽进 `utils/response-budget.js` 之后，规则本身有了
 * 单测（本文件前半段），content-script 只负责把「本站底线」喂进去。
 *
 * @file
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_RESPONSE_TIMEOUT_MS,
  resolveResponseBudget,
} from "../src/utils/response-budget.js";
import PackExecutor from "../src/background/pack-executor.js";

const SRC = fileURLToPath(new URL("../src/content/content-script.js", import.meta.url));

// ── N254：超时解析规则 ──────────────────────────────────────────────

test("步骤级显式超时直接采用，不被站点底线抬高", () => {
  const got = resolveResponseBudget({ perStep: 20000, settings: 60000, siteFloor: 180000 });
  assert.equal(got.ms, 20000, "作者显式写的 20s 不该被 180s 底线覆盖");
  assert.equal(got.source, "step");
  assert.equal(got.clampedFrom, null);
});

test("步骤级显式超时也不被站点底线压低", () => {
  const got = resolveResponseBudget({ perStep: 600000, siteFloor: 180000 });
  assert.equal(got.ms, 600000, "显式调大必须生效");
});

test("设置页调大 ⇒ 立刻生效", () => {
  const got = resolveResponseBudget({ settings: 300000, siteFloor: 180000 });
  assert.equal(got.ms, 300000);
  assert.equal(got.source, "settings");
});

test("★ 设置页调小 ⇒ 被站点底线挡住，但**如实回报**被挡了多少", () => {
  const got = resolveResponseBudget({ settings: 10000, siteFloor: 180000 });
  assert.equal(got.ms, 180000, "底线不能被调小（那是真机证据换来的）");
  assert.equal(
    got.clampedFrom,
    10000,
    "必须回报被挡的值 —— 静默夹值会让「我明明调小了」变成一个无法验证的疑问",
  );
});

test("什么都没给 ⇒ 站点底线；连底线都没有 ⇒ 60s 兜底", () => {
  assert.equal(resolveResponseBudget({ siteFloor: 180000 }).ms, 180000);
  const bare = resolveResponseBudget({});
  assert.equal(bare.ms, DEFAULT_RESPONSE_TIMEOUT_MS);
  assert.equal(bare.source, "platform");
});

test("非法值（0 / 负数 / NaN / 字符串）一律当没给", () => {
  for (const bad of [0, -1, NaN, Infinity, "60000", null, undefined]) {
    const got = resolveResponseBudget({ perStep: bad, settings: bad, siteFloor: 180000 });
    assert.equal(got.ms, 180000, `${JSON.stringify(bad)} 不该被当成有效超时`);
  }
});

test("接线：三处入口共用同一个解析器，且设置值真的传下去了", () => {
  const src = readFileSync(SRC, "utf8");

  assert.match(
    src,
    /function resolveResponseTimeout\(message\)[\s\S]{0,400}resolveResponseBudget\(/,
    "content-script 必须通过纯函数解析，不能各自 ?? 一遍",
  );

  // SEND_TO_AI 与 WAIT_FOR_RESPONSE 都必须走它
  assert.equal(
    (src.match(/=\s*resolveResponseTimeout\(message\)/g) || []).length,
    2,
    "SEND_TO_AI 与 WAIT_FOR_RESPONSE 两处都要走统一解析（少一处就会出现首次 180s、续等 60s）",
  );

  // 回执要能把「这次实际用的上限」带回去，否则「设置生效了吗」无从验证
  assert.match(src, /timeoutMs: budget\.ms/, "SEND 回执要带实际上限");
  assert.match(src, /timeoutClampedFrom/, "被底线挡住时要能看见");

  // pack-executor 必须把 options.timeout 放进消息体（否则它就是死的）
  const exec = readFileSync(
    new URL("../src/background/pack-executor.js", import.meta.url),
    "utf8",
  );
  assert.equal(
    (exec.match(/settingsTimeout: this\.options\.timeout/g) || []).length,
    3,
    "SEND_TO_AI（精确 / 广播）与 WAIT_FOR_RESPONSE 三处都要带 settingsTimeout",
  );
});

// ── N255：重试循环 ─────────────────────────────────────────────────

/**
 * 造一个执行器：把「真执行」换成注入的失败序列。
 *
 * ⚠️ 首轮走 `_executeAIStep`，重试走 `_executeStepByType` —— 两个都要替换。
 * 只替换后者会让「首轮根本没执行」看起来像「0 次尝试」（第一版就这么错的）。
 */
function makeExecutor({ maxRetries, retryDelay = 0, failures }) {
  const executor = new PackExecutor();
  executor.options.maxRetries = maxRetries;
  executor.options.retryDelay = retryDelay;
  executor._delay = async () => {};
  let calls = 0;
  executor._attempts = () => calls;
  const boom = async () => {
    const err = failures[Math.min(calls, failures.length - 1)];
    calls += 1;
    throw err;
  };
  executor._executeAIStep = boom;
  executor._executeStepByType = boom;
  return executor;
}

const retryableError = () => {
  const e = new Error("Chat input not found");
  return e;
};

/**
 * 一个**生产里真的会出现**的不可重试失败：重试时输入框里已经没有我们的文字
 * （`sendReceiptError` 产出，码 SEND_NOT_SUBMITTED ⇒ failureStrategy 归 FAIL）。
 *
 * ⚠️ 别用 `PAGE_REJECTED` 做这个夹具：它的「不可重试」不是靠 code 判的，
 * 而是靠 `assertAIStepSucceeded` 依据 serverError 挂上 `notRetryable` —— 单独
 * 构造一个 code 达不到那个效果，测试会以为「代码没生效」。
 */
const fatalError = () => {
  const e = new Error("发送没有任何效果：输入框里没有我们的文字 —— 消息没有发出去。");
  e.code = "SEND_NOT_SUBMITTED";
  return e;
};

const step = (extra = {}) => ({
  id: "s1",
  name: "问一句",
  type: "ai",
  output_field: "out",
  prompt_template: "你好",
  ...extra,
});

test("★ step.retries: 0 必须真的是 0 次重试（不是回落到全局默认）", async () => {
  const executor = makeExecutor({ maxRetries: 3, failures: [retryableError()] });
  const result = await executor._executeStep(step({ retries: 0 }), {
    targetTabId: 1,
    outputs: {},
    context: {},
  });

  assert.equal(result.success, false);
  assert.equal(
    executor._attempts(),
    1,
    `作者写了 retries:0，实际却发了 ${executor._attempts()} 次 —— ` +
      "每多发一次就是在会话里多一条重复提问",
  );
});

test("没写 retries ⇒ 回落到全局 maxRetries（次数 = 1 + maxRetries）", async () => {
  const executor = makeExecutor({ maxRetries: 2, failures: [retryableError()] });
  await executor._executeStep(step(), { targetTabId: 1, outputs: {}, context: {} });
  assert.equal(executor._attempts(), 3, "首次 + 2 次重试");
});

test("step.retry === false ⇒ 一次都不重试", async () => {
  const executor = makeExecutor({ maxRetries: 5, failures: [retryableError()] });
  await executor._executeStep(step({ retry: false }), {
    targetTabId: 1,
    outputs: {},
    context: {},
  });
  assert.equal(executor._attempts(), 1);
});

test("★ 重试途中语义变坏（变成不可重试）⇒ 立刻停，不再重发", async () => {
  // 第一次是可重发型失败（没发出去），第二次是「页面明确拒答」——后者重发无效。
  // 旧代码只在进入循环前分流一次，于是会继续重试到上限。
  const executor = makeExecutor({
    maxRetries: 3,
    failures: [retryableError(), fatalError(), fatalError()],
  });
  const result = await executor._executeStep(step(), {
    targetTabId: 1,
    outputs: {},
    context: {},
  });

  assert.equal(result.success, false);
  assert.equal(
    executor._attempts(),
    2,
    `第 2 次已经变成不可重试，却还在继续发（共 ${executor._attempts()} 次）`,
  );
  assert.match(result.error, /重发无效|停止/, "要说明为什么停下");
  assert.equal(result.retryAttempts, 1, "停在第 1 次重试之后");
});

test("重试成功 ⇒ 记录尝试次数，error 清空", async () => {
  const executor = new PackExecutor();
  executor.options.maxRetries = 3;
  executor.options.retryDelay = 0;
  executor._delay = async () => {};
  let calls = 0;
  const flaky = async () => {
    calls += 1;
    if (calls === 1) throw retryableError();
    return "第二次成功";
  };
  executor._executeAIStep = flaky;
  executor._executeStepByType = flaky;

  const result = await executor._executeStep(step(), {
    targetTabId: 1,
    outputs: {},
    context: {},
  });

  assert.equal(result.success, true);
  assert.equal(result.output, "第二次成功");
  assert.equal(result.error, null);
  assert.equal(result.retryAttempts, 1, "回执里要能看出重试过几次");
});
