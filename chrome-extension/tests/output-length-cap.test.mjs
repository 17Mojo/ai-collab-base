/**
 * 输出长度上限：**按声明硬截断，不失败**（N169；2026-12-18 起口径改为真截断）。
 *
 * ## 缺陷长什么样
 *
 * `xiaohongshu-knowledge-creator` 的 `step_2_hook` 提示词结尾原话是
 * 「**只输出这一句开头。**」—— 约束写得很干净。模型仍然追加了 30 字：
 *
 * > 要不要我接着按小红书知识图文的「正文 / 场景 / 边界 / 可带走内容 / 图片文案」继续拆 REA？
 *
 * 90 字里 30 字是对话尾巴，而它被原样收进 `hook_statement`。下游 `final_content`
 * 里这句话又消失了（fusion 重写时没带），于是 8 个产出字段之间不自洽：
 * 复制 `hook_statement` 得到一句提问，复制 `final_content` 却没有这句话。
 *
 * 所以这不是「提示词写得糙」，是**提示词挡不住这件事**。往提示词里再加形容词是
 * 无效方向 —— 已经试过了。
 *
 * ## 为什么选「可观测阀门」而不是另外两条路
 *
 * | 做法 | 为什么不 |
 * |---|---|
 * | 产出后处理剥离对话尾巴 | 「哪句是尾巴」只能靠启发式。有些产出**本身就是一句提问**（`boundary_notes` 里写「要不要避免 X？」很正常），规则一定会误杀 |
 * | 超长即失败 | 让一段本可用的 90 字整体作废 —— 这是「不报错的失败」的另一个版本 |
 * | **声明上限 + 硬截断 + 回执标记**（本条当前口径） | 不猜语义、不毁产出、不失败，但把上限变成真约束，并在回执留下截断证据 |
 *
 * 2026-12-18 起按用户裁定从「只观察」升级为按声明截断（schema 声明与执行器一致）：
 * 仍然不失败，也不靠启发式猜「哪句是尾巴」。
 *
 * ## 本条钉什么
 *
 * 1. 声明了 `max_output_chars` ⇒ 提示词里必须带上**具体数字**（形容词不管用，
 *    数字才管用）；
 * 2. 超了 ⇒ 产出按声明截断到上限，同时回执保留
 *    `output_oversize: { declared, actual }`（actual 是截断前长度）；
 * 3. 没超 / 没声明 ⇒ 不许有这条（空标记会让判据失效）；
 * 4. 非法值（`0` / 负数 / 小数 / 非数字）一律当**没声明** —— 被读错的阈值比
 *    没有阈值更坏：`0` 会让每一步都报超长，`NaN` 比较恒为 false 则永远不报。
 *
 * 用法：node --test tests/output-length-cap.test.mjs
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { ECHO_CONTENT, loadServiceWorker } from "./helpers/service-worker-harness.mjs";

const TAB_ID = 42;

/**
 * 造一个只跑一步 AI 的 Pack。
 * @param {object|null} extra 往步骤上附加的字段（`max_output_chars` 等）
 */
function packWith(extra = {}) {
  return {
    metadata: { pack_id: "len-cap", pack_name: "长度阀门" },
    workflow: {
      steps: [{ id: "step_hook", type: "ai", prompt_template: "写一句开头", ...extra }],
    },
  };
}

/**
 * 跑一次，返回 { response, step, sentPrompt }。
 * `content` 可指定回执正文（默认用 harness 的长回声）。
 */
async function run(extra, { content } = {}) {
  const pack = packWith(extra);
  const { send, tabMessages } = await loadServiceWorker([pack], {
    tabsSendMessageResponse: () => ({
      success: true,
      result: { content: content ?? ECHO_CONTENT },
    }),
  });
  const response = await send({
    type: "EXECUTE_PACK",
    packId: "len-cap",
    input: {},
    tabId: TAB_ID,
  });
  const sent = tabMessages.find((m) => m.msg.type === "SEND_TO_AI");
  return {
    response,
    step: response?.result?.steps?.find((s) => s.id === "step_hook"),
    sentPrompt: sent?.msg?.prompt || "",
  };
}

test("声明了上限 ⇒ 提示词里必须出现**这个数字**，且明确禁止追问", async () => {
  // 为什么要钉「数字」和「不要追问」两样：
  // 数字是模型唯一会照做的形式（形容词它已经无视过一次）；「不要追问」正面
  // 命名了那条已知的失败形态 —— 只写「最多 40 字」，模型完全可以只输出
  // 40 字的反问，字数是合规的，问题一点没解决。
  const { sentPrompt } = await run({ max_output_chars: 40 });

  assert.match(sentPrompt, /40/, `提示词里没出现声明的上限。实际提示词：${sentPrompt}`);
  assert.match(
    sentPrompt,
    /不要追问|不要反问/,
    `只给数字不够 —— 模型可以合规地输出 40 字反问。实际提示词：${sentPrompt}`,
  );
  assert.match(
    sentPrompt,
    /写一句开头/,
    "原提示词必须完整保留，长度约束是**追加**，不是替换",
  );
});

test("★★ 超长 ⇒ 按声明截断产出，并在回执记录 output_oversize", async () => {
  const long = "啊".repeat(120);
  const { step, response } = await run({ max_output_chars: 40 }, { content: long });

  assert.ok(step, "回执里必须有这一步");
  assert.deepEqual(
    step.output_oversize,
    { declared: 40, actual: 120 },
    `超长没被记下来。实际 step=${JSON.stringify(step)}`,
  );
  assert.equal(
    step.output,
    long.slice(0, 40),
    "产出必须按声明的 max_output_chars 截断到上限",
  );
  assert.equal(
    response?.result?.output?.step_hook,
    long.slice(0, 40),
    "execution.output 里的最终产出也必须截断（与 step.output 同一结果）",
  );
  assert.equal(step.success, true, "超长不是失败：按声明截断而不是整段作废");
});

test("★ 没超 / 没声明 ⇒ 不许有 output_oversize", async () => {
  const short = "短";
  const okCase = await run({ max_output_chars: 40 }, { content: short });
  assert.equal(
    okCase.step.output_oversize,
    undefined,
    `没超就不该有标记。实际 ${JSON.stringify(okCase.step.output_oversize)}`,
  );

  const noDecl = await run({}, { content: "啊".repeat(500) });
  assert.equal(
    noDecl.step.output_oversize,
    undefined,
    "没声明上限就没有判据 —— 不许拿某个默认值去量所有步骤",
  );
  assert.doesNotMatch(
    noDecl.sentPrompt,
    /长度硬约束/,
    "没声明时提示词里也不许出现长度约束（会污染所有现有 Pack 的行为）",
  );
});

test("★ 非法上限一律当没声明 —— 被读错的阈值比没有阈值更坏", async () => {
  // `0`：`len > 0` 恒真 ⇒ 每一步都报超长；
  // `-5`：静默生效，没人知道为什么永不报；
  // `"abc"`：`Number()` 得 NaN，`length > NaN` 恒 false ⇒ 永远不报。
  // 三种都必须是「像没写过一样」，而不是「以一种奇怪的方式生效」。
  for (const bad of [0, -5, 2.5, "abc", null, ""]) {
    const { step, sentPrompt } = await run(
      { max_output_chars: bad },
      { content: "啊".repeat(500) },
    );
    assert.equal(
      step.output_oversize,
      undefined,
      `max_output_chars=${JSON.stringify(bad)} 不该产生判据`,
    );
    assert.doesNotMatch(
      sentPrompt,
      /长度硬约束/,
      `max_output_chars=${JSON.stringify(bad)} 不该写进提示词`,
    );
  }
});

test("字符串形式的合法上限要认 —— Pack 是手写 JSON，作者不一定写数字", async () => {
  const long = "啊".repeat(120);
  const { step } = await run({ max_output_chars: "40" }, { content: long });
  assert.deepEqual(step.output_oversize, { declared: 40, actual: 120 });
  assert.equal(step.output, long.slice(0, 40), "字符串上限同样要真截断");
});
