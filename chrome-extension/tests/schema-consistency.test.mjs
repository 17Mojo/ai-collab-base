/**
 * Schema 声明与执行器能力一致性（2026-12-18 第五条阻塞缺陷）。
 *
 * 修复前：
 * - `max_output_chars` 只把数字拼进提示词、回执标 `output_oversize`，**不截断产出**；
 * - `parallel` 完全没有读取，静默忽略；
 * - `ai_models` 只在回执 `unimplemented` 里留了一句，popup 状态栏不显示，用户看不到。
 *
 * 修复后（本轮最小口径）：
 * 1. `max_output_chars` 超长时按声明硬截断（step.output 与 execution.output 同步），
 *    仍不失败，回执保留 `output_oversize: { declared, actual }`；
 * 2. `ai_models`、`parallel: true` 在回执的 `step.unimplemented` 明确说明
 *    「当前不支持、该字段未生效」，同时步骤照样成功（不阻断既有 Pack）；
 * 3. popup 状态栏把 `unimplemented` 转成用户可见提示，成功/失败结论不变。
 *
 * 用法：node --test tests/schema-consistency.test.mjs
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { ECHO_CONTENT, loadServiceWorker } from "./helpers/service-worker-harness.mjs";
import { loadPopup } from "./helpers/popup-harness.mjs";

const TAB_ID = 42;
const PACK_ID = "schema-consistency";

function packWithStep(extra = {}) {
  return {
    metadata: { pack_id: PACK_ID, pack_name: "schema 一致性" },
    workflow: {
      steps: [
        {
          id: "s1",
          name: "步骤 1",
          type: "ai",
          output_field: "s1",
          prompt_template: "写一段文字",
          ...extra,
        },
      ],
    },
  };
}

async function runStep(extra = {}, { content } = {}) {
  const pack = packWithStep(extra);
  const { send, tabMessages } = await loadServiceWorker([pack], {
    tabsSendMessageResponse: () => ({
      success: true,
      result: { content: content ?? ECHO_CONTENT },
    }),
  });
  const response = await send({
    type: "EXECUTE_PACK",
    packId: PACK_ID,
    input: {},
    tabId: TAB_ID,
  });
  const sent = tabMessages.find((m) => m.msg.type === "SEND_TO_AI");
  return {
    response,
    step: response?.result?.steps?.find((s) => s.id === "s1"),
    sentPrompt: sent?.msg?.prompt || "",
  };
}

// ── max_output_chars：真截断 ─────────────────────────────────────────

test("★★ max_output_chars 超长 ⇒ 按声明截断 step.output 与 execution.output", async () => {
  const long = "啊".repeat(120);
  const { response, step, sentPrompt } = await runStep(
    { max_output_chars: 40 },
    { content: long },
  );

  assert.ok(step, "回执里必须有这一步");
  assert.equal(step.success, true, "截断不是失败：步骤仍成功");
  assert.equal(
    step.output,
    long.slice(0, 40),
    `step.output 必须截断到声明的 40 个字符。实际长度=${String(step.output).length}`,
  );
  assert.equal(
    response?.result?.output?.s1,
    long.slice(0, 40),
    "execution.output 里的产出也必须截断，下游步骤/弹窗/导出拿到同一结果",
  );
  assert.deepEqual(
    step.output_oversize,
    { declared: 40, actual: 120 },
    "回执要保留截断前长度，便于核对声明与实际",
  );
  assert.match(sentPrompt, /40/, "提示词里仍应带具体上限数字");
});

test("★ max_output_chars 未超长 / 未声明 ⇒ 产出原样保留，不出现截断标记", async () => {
  // ECHO_CONTENT 本身满足最短正文阈值，用它保证步骤成功；上限设得比它大
  const under = await runStep({ max_output_chars: 500 }, { content: ECHO_CONTENT });
  assert.equal(under.step.output, ECHO_CONTENT, "没超上限就不该改产出");
  assert.equal(under.step.output_oversize, undefined, "没超就不该有 output_oversize");
  assert.equal(under.step.success, true);

  const long = "啊".repeat(120);
  const noDecl = await runStep({}, { content: long });
  assert.equal(noDecl.step.output, long, "没声明上限时保持原行为：不截断");
  assert.equal(noDecl.step.output_oversize, undefined);
  assert.equal(noDecl.step.success, true);
});

test("★ 字符串形式的合法 max_output_chars 同样截断", async () => {
  const long = "啊".repeat(120);
  const { step } = await runStep({ max_output_chars: "40" }, { content: long });
  assert.equal(step.output, long.slice(0, 40));
  assert.deepEqual(step.output_oversize, { declared: 40, actual: 120 });
});

// ── ai_models / parallel：明确提示、不阻断成功路径 ───────────────────

test("★★ ai_models 与 parallel:true ⇒ 照样成功，unimplemented 明确说明不支持且未生效", async () => {
  const { response, step } = await runStep({
    ai_models: ["qianwen"],
    parallel: true,
  });

  assert.equal(
    response?.success,
    true,
    `声明未实现字段不能把既有 Pack 判失败。实际：${JSON.stringify(response?.error)}`,
  );
  assert.equal(step.success, true);
  assert.equal(step.output, ECHO_CONTENT, "产出与原成功路径一致");

  const ignored = step.unimplemented;
  assert.ok(Array.isArray(ignored), "必须留下 unimplemented 回执");
  const aiEntry = ignored.find((x) => x.field === "ai_models");
  const parallelEntry = ignored.find((x) => x.field === "parallel");
  assert.ok(aiEntry, `unimplemented 必须点名 ai_models。实际 ${JSON.stringify(ignored)}`);
  assert.ok(parallelEntry, `unimplemented 必须点名 parallel。实际 ${JSON.stringify(ignored)}`);
  assert.deepEqual(aiEntry.declared, ["qianwen"]);
  assert.equal(parallelEntry.declared, true);
  assert.match(String(aiEntry.reason || ""), /不支持|未生效/, "ai_models 提示要说清不支持/未生效");
  assert.match(String(aiEntry.reason || ""), /标签页|provider/, "ai_models 提示要说明原因");
  assert.match(
    String(parallelEntry.reason || ""),
    /不支持|未生效/,
    "parallel 提示要说清不支持/未生效",
  );
  assert.match(String(parallelEntry.reason || ""), /顺序/, "parallel 提示要说明实际仍按顺序执行");
});

test("★ parallel:false / 空 ai_models / 未声明 ⇒ 不产生 unimplemented（默认值不误报）", async () => {
  for (const extra of [{ parallel: false }, { ai_models: [] }, { ai_models: null }, {}]) {
    const { response, step } = await runStep(extra);
    assert.equal(response?.success, true);
    assert.equal(
      step.unimplemented,
      undefined,
      `${JSON.stringify(extra)} 不该冒 unimplemented，实际 ${JSON.stringify(step.unimplemented)}`,
    );
  }
});

// ── popup 状态栏：把回执里的 unimplemented 变成用户可见提示 ──────────

const POPUP_PACK = {
  metadata: { pack_id: "schema-consistency-popup", pack_name: "提示展示" },
  workflow: {
    steps: [
      {
        id: "s1",
        type: "local",
        input_fields: ["topic"],
        config: { required_fields: ["topic"] },
      },
    ],
  },
};

async function runPopup(execReply) {
  const dom = await loadPopup([POPUP_PACK], async (msg) => {
    if (msg?.type === "GET_ALL_PACKS") return { packs: [POPUP_PACK] };
    if (msg?.type === "EXECUTE_PACK") return execReply;
    return { success: true };
  });
  const { window } = dom;
  const doc = window.document;
  await new Promise((r) => setTimeout(r, 0));
  const radio = doc.querySelector(".pack-radio");
  assert.ok(radio, "前置条件：Pack 列表要渲染出来");
  radio.checked = true;
  radio.dispatchEvent(new window.Event("change", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 0));
  const topic = doc.querySelector('#pack-input-fields [data-field="topic"]');
  assert.ok(topic, "前置条件：选中 Pack 后要渲染出 topic 输入框");
  topic.value = "测试";
  doc.getElementById("run-pack-btn").click();
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
  return doc.getElementById("status");
}

test("★★ popup 成功状态栏要提示 ai_models / parallel 当前不支持、未生效", async () => {
  const status = await runPopup({
    success: true,
    result: {
      status: "completed",
      output: { s1: "一" },
      steps: [
        {
          id: "s1",
          success: true,
          delivery: "precise",
          unimplemented: [
            { field: "ai_models", declared: ["qianwen"], reason: "不支持 ai_models；该字段未生效" },
            { field: "parallel", declared: true, reason: "不支持 parallel；该字段未生效" },
          ],
        },
      ],
    },
  });

  assert.ok(status.classList.contains("success"), "有未实现声明仍是一次成功执行");
  assert.ok(!status.classList.contains("error"), "不得把成功路径染成 error");
  const text = status.textContent || "";
  assert.match(text, /执行成功，1 个产出见下/, "原有成功文案保持不变");
  assert.match(text, /提示/, "必须给用户可见提示");
  assert.match(text, /ai_models/, "提示要点名 ai_models");
  assert.match(text, /parallel/, "提示要点名 parallel");
  assert.match(text, /不支持|未生效/, "提示要说清当前不支持/该字段未生效");
});

test("★ popup 普通成功（无 unimplemented）不追加提示 —— 既有成功路径不变", async () => {
  const status = await runPopup({
    success: true,
    result: {
      status: "completed",
      output: { s1: "一" },
      steps: [{ id: "s1", success: true, delivery: "precise" }],
    },
  });
  const text = status.textContent || "";
  assert.match(text, /执行成功，1 个产出见下/);
  assert.doesNotMatch(text, /提示/, "没有未实现声明时不许凭空多加提示");
});
