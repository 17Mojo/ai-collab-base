/**
 * Pack 编辑器保存保真 & 新建步骤结构（2026-12-18 能力边界阻塞缺陷）。
 *
 * 修复前：
 *   1. savePack() 从零重建 `{metadata: {pack_id,pack_name,version,type,description},
 *      workflow}`，界面未展示的顶层字段（domain/quality_metrics/system_prompt…）、
 *      metadata 额外字段、workflow 顶层字段全部静默丢弃；
 *   2. addStep() 没有 prompt_template（新建 Pack 的默认步骤也没有），
 *      保存后执行器拿到空模板。
 *
 * 今天钉住：
 *   - 可视化保存 / JSON 模式保存都保留未知顶层字段、metadata 额外字段、
 *     workflow 顶层字段、步骤额外字段；界面展示的字段照常可改；
 *   - 新建步骤带 prompt_template + output_field，且在 UI 上可编辑；
 *   - 新建 Pack 不会继承上一个 Pack 残留的 workflow 额外字段。
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { loadPackEditor } from "./helpers/pack-editor-harness.mjs";

const ORIGINAL_PACK = {
  metadata: {
    pack_id: "shared-pack",
    pack_name: "导入的分享 Pack",
    version: "2.3.4",
    type: "custom",
    description: "原描述",
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-02T00:00:00Z",
    author: "tester",
    tags: ["alpha", "beta"],
    custom_meta: { keep: "meta-extra" },
  },
  // 界面没展示的顶层字段
  domain: "marketing",
  quality_metrics: { score: 95, dimensions: ["clarity", "accuracy"] },
  system_prompt: "你是严格的测试助手。",
  top_level_unknown: { nested: { a: 1, b: [2, 3] } },
  extra_pack_field: 42,
  workflow: {
    steps: [
      {
        id: "s1",
        name: "第一步",
        type: "ai",
        input_fields: ["topic"],
        output_field: "out1",
        prompt_template: "请围绕 {{topic}} 作答",
        config: {
          min_output_length: 10,
          required_fields: ["topic"],
          timeout: 9500,
          custom_config: { keep: true },
        },
        retries: 2,
        fresh_session: true,
        max_output_chars: 120,
        branches: [],
        custom_step_field: { keep: "step-extra" },
      },
      {
        id: "s2",
        name: "第二步",
        type: "local",
        output_field: "out2",
        prompt_template: "",
        config: { operation: "merge" },
        branches: [],
      },
    ],
    max_parallel_steps: 1,
    allow_parallel: false,
    workflow_version: "v9",
    custom_workflow_meta: { keep: "workflow-extra" },
  },
};

const plain = (v) => JSON.parse(JSON.stringify(v));

function makeSender({ packs = [ORIGINAL_PACK] } = {}) {
  return async (msg) => {
    if (msg.type === "GET_ALL_PACKS") return { packs };
    if (msg.type === "UPDATE_PACK" || msg.type === "CREATE_PACK") {
      return { success: true, packId: msg.packId };
    }
    return {};
  };
}

async function submitSave(ed) {
  const form = ed.document.getElementById("packForm");
  form.dispatchEvent(new ed.window.Event("submit", { bubbles: true, cancelable: true }));
  await new Promise((r) => setTimeout(r, 80));
}

/** 用真实 UI 在步骤卡片里改一个字段（change 事件走事件委托） */
async function changeStepField(ed, stepIndex, field, value) {
  const el = ed.document.querySelector(
    `[data-step="${stepIndex}"][data-field="${field}"]`,
  );
  assert.ok(el, `找不到步骤 ${stepIndex} 的字段 ${field} 输入框`);
  el.value = value;
  el.dispatchEvent(new ed.window.Event("change", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 80));
}

test("★ 打开导入 Pack 可视化保存：顶层/metadata/workflow/步骤额外字段全部原样保留，展示字段可改", async () => {
  const snapshot = JSON.parse(JSON.stringify(ORIGINAL_PACK));
  const ed = await loadPackEditor({ sendMessage: makeSender() });

  await ed.clickSel(".pack-card .edit-btn");
  // 修改界面上展示的字段
  ed.document.getElementById("packName").value = "改名后的 Pack";
  ed.document.getElementById("packDescription").value = "新的描述";
  ed.document.getElementById("packCategory").value = "analysis";
  await changeStepField(ed, 0, "name", "第一步（改名）");
  await changeStepField(ed, 0, "prompt_template", "新的模板 {{topic}}");
  await submitSave(ed);

  const updates = ed.sent.filter((m) => m && m.type === "UPDATE_PACK");
  assert.equal(updates.length, 1, `应只发一次 UPDATE_PACK，实际 ${updates.length}`);
  const pack = updates[0].packData;

  // 展示字段确实更新了
  assert.equal(pack.metadata.pack_name, "改名后的 Pack");
  assert.equal(pack.metadata.description, "新的描述");
  assert.equal(pack.metadata.type, "analysis");
  assert.equal(pack.workflow.steps[0].name, "第一步（改名）");
  assert.equal(pack.workflow.steps[0].prompt_template, "新的模板 {{topic}}");

  // 所有界面未展示的字段必须逐字段相同
  assert.deepEqual(plain(pack.extra_pack_field), snapshot.extra_pack_field);
  assert.deepEqual(plain(pack.domain), snapshot.domain);
  assert.deepEqual(plain(pack.quality_metrics), snapshot.quality_metrics);
  assert.equal(pack.system_prompt, snapshot.system_prompt);
  assert.deepEqual(plain(pack.top_level_unknown), snapshot.top_level_unknown);

  // metadata 额外字段保留 + 版本保留
  assert.equal(pack.metadata.version, snapshot.metadata.version);
  assert.equal(pack.metadata.created_at, snapshot.metadata.created_at);
  assert.equal(pack.metadata.updated_at, snapshot.metadata.updated_at);
  assert.equal(pack.metadata.author, snapshot.metadata.author);
  assert.deepEqual(plain(pack.metadata.tags), snapshot.metadata.tags);
  assert.deepEqual(plain(pack.metadata.custom_meta), snapshot.metadata.custom_meta);

  // workflow 顶层字段保留
  assert.equal(pack.workflow.max_parallel_steps, snapshot.workflow.max_parallel_steps);
  assert.equal(pack.workflow.allow_parallel, snapshot.workflow.allow_parallel);
  assert.equal(pack.workflow.workflow_version, snapshot.workflow.workflow_version);
  assert.deepEqual(
    plain(pack.workflow.custom_workflow_meta),
    snapshot.workflow.custom_workflow_meta,
  );

  // 步骤额外字段保留（界面只改了 name/prompt_template）
  const s0 = pack.workflow.steps[0];
  const expected0 = snapshot.workflow.steps[0];
  assert.deepEqual(plain(s0.input_fields), expected0.input_fields);
  assert.equal(s0.output_field, expected0.output_field);
  assert.deepEqual(plain(s0.config), expected0.config);
  assert.equal(s0.retries, expected0.retries);
  assert.equal(s0.fresh_session, expected0.fresh_session);
  assert.equal(s0.max_output_chars, expected0.max_output_chars);
  assert.deepEqual(plain(s0.custom_step_field), expected0.custom_step_field);
  assert.equal(s0.id, expected0.id);
  assert.equal(s0.type, expected0.type);
  // 第二步完全未改，应逐字段一致
  assert.deepEqual(plain(pack.workflow.steps[1]), snapshot.workflow.steps[1]);

  // 原有步骤的 prompt_template（未改的第二步是空串）不被擅自补写/删除
  assert.equal(pack.workflow.steps[1].prompt_template, "");
});

test("JSON 模式保存同样不丢未知顶层字段", async () => {
  const snapshot = JSON.parse(JSON.stringify(ORIGINAL_PACK));
  const ed = await loadPackEditor({ sendMessage: makeSender() });

  await ed.clickSel(".pack-card .edit-btn");
  const toggle = ed.document.getElementById("showJsonToggle");
  toggle.checked = true;
  toggle.dispatchEvent(new ed.window.Event("change", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 80));
  await submitSave(ed);

  const update = ed.sent.find((m) => m && m.type === "UPDATE_PACK");
  assert.ok(update, "JSON 模式保存应发 UPDATE_PACK");
  const pack = update.packData;
  assert.deepEqual(plain(pack.domain), snapshot.domain);
  assert.deepEqual(plain(pack.quality_metrics), snapshot.quality_metrics);
  assert.equal(pack.system_prompt, snapshot.system_prompt);
  assert.deepEqual(plain(pack.metadata.custom_meta), snapshot.metadata.custom_meta);
  assert.deepEqual(plain(pack.workflow.custom_workflow_meta), snapshot.workflow.custom_workflow_meta);
  assert.deepEqual(plain(pack.workflow.steps[0].custom_step_field), snapshot.workflow.steps[0].custom_step_field);
});

test("★ 新建步骤：带 prompt_template/output_field，UI 可编辑并随保存落盘", async () => {
  const ed = await loadPackEditor({ sendMessage: makeSender() });
  await ed.clickSel(".pack-card .edit-btn");
  await ed.click("addStepBtn");

  // 新步骤卡片有提示词模板输入框
  const promptEl = ed.document.querySelector(
    '[data-step="2"][data-field="prompt_template"]',
  );
  assert.ok(promptEl, "新步骤卡片必须暴露 prompt_template 输入框");
  assert.equal(promptEl.value, "{{prompt}}", "新步骤应带默认提示词模板（执行器可接受）");

  // 在 UI 里改成自定义模板并保存
  await changeStepField(ed, 2, "prompt_template", "请用三点解释 {{topic}}");
  await submitSave(ed);

  const update = ed.sent.find((m) => m && m.type === "UPDATE_PACK");
  assert.ok(update, "应发 UPDATE_PACK");
  const newStep = update.packData.workflow.steps[2];
  assert.equal(newStep.id, "step_3");
  assert.equal(newStep.type, "analysis");
  assert.equal(newStep.prompt_template, "请用三点解释 {{topic}}");
  assert.equal(newStep.output_field, "step_3_output");
  assert.deepEqual(plain(newStep.branches), []);
  assert.deepEqual(plain(newStep.config), {});
  // 第一步的额外字段仍保留
  assert.deepEqual(
    plain(update.packData.workflow.steps[0].custom_step_field),
    ORIGINAL_PACK.workflow.steps[0].custom_step_field,
  );
});

test("新建 Pack 默认步骤与新增步骤都带 prompt_template，且不继承上一个 Pack 的 workflow 额外字段", async () => {
  const ed = await loadPackEditor({ sendMessage: makeSender() });
  // 先打开带额外 workflow 字段的导入 Pack，再新建 Pack
  await ed.clickSel(".pack-card .edit-btn");
  await ed.click("newPackBtn");

  const doc = ed.document;
  // 默认步骤的模板输入框
  const firstPrompt = doc.querySelector('[data-step="0"][data-field="prompt_template"]');
  assert.ok(firstPrompt, "新建 Pack 默认步骤应有 prompt_template 输入框");
  assert.equal(firstPrompt.value, "{{prompt}}");

  await ed.click("addStepBtn");
  const secondPrompt = doc.querySelector('[data-step="1"][data-field="prompt_template"]');
  assert.ok(secondPrompt, "新增步骤应有 prompt_template 输入框");
  assert.equal(secondPrompt.value, "{{prompt}}");

  doc.getElementById("packId").value = "fresh-pack-01";
  doc.getElementById("packName").value = "全新 Pack";
  await submitSave(ed);

  const create = ed.sent.find((m) => m && m.type === "CREATE_PACK");
  assert.ok(create, "应发 CREATE_PACK");
  assert.equal(create.packData.workflow.steps.length, 2);
  for (const [i, step] of create.packData.workflow.steps.entries()) {
    assert.equal(
      typeof step.prompt_template,
      "string",
      `第 ${i + 1} 步必须有 prompt_template 字段`,
    );
    assert.ok(step.prompt_template.length > 0, `第 ${i + 1} 步模板不能为空`);
    assert.equal(typeof step.output_field, "string");
    assert.ok(step.output_field.length > 0, `第 ${i + 1} 步必须有默认输出字段`);
  }
  // 不能从上一个 Pack 泄漏未知 workflow 字段
  assert.equal(create.packData.workflow.custom_workflow_meta, undefined);
  assert.equal(create.packData.workflow.max_parallel_steps, undefined);
  // 新建 Pack 也不该带出上一个 Pack 的顶层字段
  assert.equal(create.packData.domain, undefined);
  assert.equal(create.packData.metadata.author, undefined);
});
