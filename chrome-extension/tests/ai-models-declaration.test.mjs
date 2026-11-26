/**
 * `ai_models` 在 Chrome 执行器里的真实语义（N171）。
 *
 * ## 先纠正台账里写错的那半句
 *
 * N171 原本记的是「`ai_models` 是死字段，没有任何代码读它」。**这是错的**：
 * `ai_collab/pack/pack_executor_mvp.py:167` 读它，并且读得很重 ——
 * 有 `ai_models` 就关掉其余 provider、改走 `ConsensusEngine`。
 *
 * 真正的问题因此换了形状：**同一个字段，两个执行器语义不同**。
 *
 * | 执行器 | 读 `ai_models` 吗 | 实际投递到哪 |
 * |---|---|---|
 * | Python MVP（`pack_executor_mvp.py`） | 读，用来选 provider | 被选中的那几个 provider |
 * | Chrome 扩展（本仓 `src/background/`） | **不读** | 用户当前活动标签页 |
 *
 * 而 Chrome 侧的不读是**静默**的：Pack 声明 `ai_models: ["qianwen"]`、实际跑在
 * 元宝上，8 步全成功，回执里一个字都没有。
 *
 * ## 本条钉什么
 *
 * 1. 声明了 `ai_models` 的步骤**照样能成功**（不把建议变成硬约束 ——
 *    强行按字段选站会直接拒绝用户手上现有的 Pack）；
 * 2. 但回执里必须出现 `stepResult.unimplemented`，写清哪个字段没被实现、
 *    声明的值是什么、为什么；
 * 3. 没声明就不许有这条 —— 否则「有没有未实现声明」这个判断永远为真。
 *
 * 判据落在**回执**上，不落在文案上：这是给读回执 / 做验收的人看的，
 * 不是给用户看的弹窗。用户不需要知道执行器之间怎么分工。
 *
 * 用法：node --test tests/ai-models-declaration.test.mjs
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { ECHO_CONTENT, loadServiceWorker } from "./helpers/service-worker-harness.mjs";

const TAB_ID = 42;

/**
 * 形状照抄真机 Pack `xiaohongshu_knowledge_creator` 的 step_2_hook：
 * 每个 AI 步骤都写了 `"ai_models": ["qianwen"]`。
 */
const PACK_WITH_AI_MODELS = {
  metadata: { pack_id: "ai-models-declared", pack_name: "声明了 ai_models" },
  workflow: {
    steps: [
      {
        id: "step_1_hook",
        type: "ai",
        prompt_template: "写一句钩子",
        ai_models: ["qianwen"],
      },
    ],
  },
};

/** 同样的步骤，只是没写 `ai_models` —— 对照组 */
const PACK_WITHOUT_AI_MODELS = {
  metadata: { pack_id: "ai-models-absent", pack_name: "没声明 ai_models" },
  workflow: {
    steps: [
      {
        id: "step_1_hook",
        type: "ai",
        prompt_template: "写一句钩子",
      },
    ],
  },
};

async function runPack(pack, packId) {
  const { send } = await loadServiceWorker([pack], {
    tabsSendMessageResponse: () => ({ success: true, result: { content: ECHO_CONTENT } }),
  });
  const response = await send({
    type: "EXECUTE_PACK",
    packId,
    input: {},
    tabId: TAB_ID,
  });
  return response;
}

test("★ 声明了 ai_models 的步骤照样能成功 —— 不建议变成硬约束", async () => {
  const response = await runPack(PACK_WITH_AI_MODELS, "ai-models-declared");

  assert.equal(
    response?.success,
    true,
    `Chrome 执行器本来就忽略 ai_models，不该因为它失败。实际：${JSON.stringify(
      response?.result?.errors || response?.error,
    )}`,
  );
});

test("★★ 但回执里必须写清「这个字段本执行器没实现」", async () => {
  const response = await runPack(PACK_WITH_AI_MODELS, "ai-models-declared");

  const step = response?.result?.steps?.find((s) => s.id === "step_1_hook");
  assert.ok(step, "回执里必须有这一步");

  const ignored = step.unimplemented;
  assert.ok(
    Array.isArray(ignored) && ignored.length > 0,
    `声明了 ai_models 却什么都没说 —— 这就是静默不一致。实际 step=${JSON.stringify(step)}`,
  );

  const entry = ignored.find((x) => x.field === "ai_models");
  assert.ok(entry, `unimplemented 里必须点名是 ai_models。实际 ${JSON.stringify(ignored)}`);
  assert.deepEqual(
    entry.declared,
    ["qianwen"],
    "要记下 Pack 到底声明了什么 —— 只说「忽略了」不写忽略了什么，回执就没法对账",
  );
  assert.match(
    String(entry.reason || ""),
    /标签页|provider/,
    `要说明原因，否则读回执的人只会以为这是 bug。实际「${entry.reason}」`,
  );
});

test("★ 没声明 ai_models 时不许冒出 unimplemented —— 空数组比没有更坏", async () => {
  // 若实现写成「无条件建一个空数组」，那么「有没有未实现声明」这个判断
  // 在任何 Pack 上都为真 ⇒ 判据失效，也没人再看这个字段。
  const response = await runPack(PACK_WITHOUT_AI_MODELS, "ai-models-absent");

  const step = response?.result?.steps?.find((s) => s.id === "step_1_hook");
  assert.ok(step, "回执里必须有这一步");
  assert.equal(
    step.unimplemented,
    undefined,
    `没声明就不该有这个字段。实际 ${JSON.stringify(step.unimplemented)}`,
  );
  assert.equal(response?.success, true, "对照组也必须成功");
});
