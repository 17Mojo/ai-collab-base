/**
 * H-03（2026-11-29）：JSON 编辑器回写不许抹掉 workflow 的顶层扩展字段。
 *
 * 修复前 syncStepsToJson() 无条件写 `{steps}`：用户在 textarea 里写的
 * version/meta 等字段，一经「展开 JSON → 编辑 steps → 回写」环就被静默擦掉，
 * 界面没有任何提示，保存下去也没了。
 *
 * 这份测试走**生产 pack-editor.js**（pack-editor-harness）的真实 DOM 事件：
 * 手写带顶层字段的 JSON → 触发 change（parseStepsFromJson→renderSteps→
 * syncStepsToJson 回写环）→ 断言顶层字段还在、steps 也正确更新。
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { loadPackEditor } from "./helpers/pack-editor-harness.mjs";

const PACKS = {
  packs: [
    {
      metadata: { pack_id: "p1", pack_name: "示例 Pack", description: "用于测试" },
      workflow: {
        steps: [{ id: "s1", name: "步骤一", type: "local", config: {} }],
      },
    },
  ],
};

function parsed(doc) {
  return JSON.parse(doc.getElementById("workflowJson").value);
}

/** 勾选「显示原始 JSON」让 textarea 可见并可编辑 */
async function showJson(h) {
  const toggle = h.document.getElementById("showJsonToggle");
  toggle.checked = true;
  toggle.dispatchEvent(new h.window.Event("change", { bubbles: true }));
}

/** 在 textarea 写入 JSON 并触发 change（模拟用户手工编辑） */
function setJson(h, obj) {
  const ta = h.document.getElementById("workflowJson");
  ta.value = JSON.stringify(obj, null, 2);
  ta.dispatchEvent(new h.window.Event("change", { bubbles: true }));
}

test("H-03-a 手写顶层字段经回写环后仍保留", async () => {
  const h = await loadPackEditor({ sendMessage: async () => PACKS });
  await showJson(h);

  setJson(h, {
    version: "2.1.0",
    meta: { author: "tester", note: "自定义字段" },
    steps: [{ id: "s1", name: "步骤一", type: "local", config: {} }],
  });

  const wf = parsed(h.document);
  assert.equal(wf.version, "2.1.0", "version 顶层字段必须保留");
  assert.deepEqual(wf.meta, { author: "tester", note: "自定义字段" }, "meta 顶层字段必须保留");
  assert.equal(wf.steps.length, 1);
});

test("H-03-b 卡片编辑触发的回写也保留顶层字段", async () => {
  const h = await loadPackEditor({ sendMessage: async () => PACKS });
  await showJson(h);
  setJson(h, {
    version: "3.0",
    extra: { flag: true },
    steps: [{ id: "s1", name: "步骤一", type: "local", config: {} }],
  });

  // 通过真实 UI 点「+ 添加步骤」⇒ updateStepField 系列会调 syncStepsToJson 回写
  await h.click("addStepBtn");

  const wf = parsed(h.document);
  assert.equal(wf.version, "3.0", "改卡片后回写不能丢 version");
  assert.deepEqual(wf.extra, { flag: true }, "改卡片后回写不能丢自定义顶层字段");
  assert.equal(wf.steps.length, 2, "步骤确实新增了");
});

test("H-03-c 空 textarea 首次展开仍正常生成 {steps}（边界不崩）", async () => {
  const h = await loadPackEditor({ sendMessage: async () => PACKS });
  // 先进入某个 Pack 的编辑态，把 currentSteps 填进去（否则它本来就是空的）
  await h.clickSel(".edit-btn");
  // 不手写任何 JSON，直接展开：此时 textarea 为空，syncStepsToJson 应回退最小结构
  await showJson(h);
  const wf = parsed(h.document);
  assert.ok(Array.isArray(wf.steps), "steps 必须是数组");
  assert.equal(wf.steps.length, 1);
});
