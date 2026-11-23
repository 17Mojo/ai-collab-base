/**
 * Pack 输入字段的显示名（台账 N96）
 *
 * 修复前 popup 把字段 key 同时当 label 与 placeholder：
 *
 *     topic *
 *     [ topic ]
 *     target_audience_level
 *     [ target_audience_level ]
 *
 * 这条链有两个失分点，测试要分别钉住：
 *   1. **覆盖**：仓里每个 Pack 首个输入步骤的字段都得有中文显示名。表一旦漂移，
 *      用户在 popup 里就会撞见新的英文 key —— 所以这条是门禁，不是提醒。
 *   2. **降级**：用户自己导入的 Pack 一定会有表里没有的字段。这时不猜中文，
 *      显示原 key 并标注「未登记字段」，让作者一眼看出该补哪一条。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import vm from "node:vm";

import { loadPopup, EXT_ROOT } from "./helpers/popup-harness.mjs";

const REPO_ROOT = resolve(EXT_ROOT, "..");
const LABELS_FILE = join(EXT_ROOT, "public", "pack-field-labels.js");

/** 在独立 realm 里跑经典脚本，取它挂到 globalThis 上的表。 */
function loadLabels() {
  const context = { globalThis: {} };
  vm.runInNewContext(readFileSync(LABELS_FILE, "utf-8"), context, { filename: "pack-field-labels.js" });
  const labels = context.globalThis.PACK_FIELD_LABELS;
  assert.ok(labels && typeof labels === "object", "pack-field-labels.js 必须暴露 globalThis.PACK_FIELD_LABELS");
  return labels;
}

/** 递归收集 packs/ 下所有 Pack 首个输入步骤的字段名。 */
function collectFirstStepFields(dir, out = new Set()) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      collectFirstStepFields(full, out);
      continue;
    }
    if (!entry.endsWith(".json")) continue;
    let pack;
    try {
      pack = JSON.parse(readFileSync(full, "utf-8"));
    } catch {
      continue; // 索引文件之类不是 Pack
    }
    for (const step of pack?.workflow?.steps || []) {
      if (Array.isArray(step.input_fields) && step.input_fields.length) {
        for (const field of step.input_fields) out.add(field);
        break; // popup 只渲染第一个有输入字段的步骤
      }
    }
  }
  return out;
}

test("仓里每个 Pack 的首个输入字段都有中文显示名", () => {
  const labels = loadLabels();
  const needed = collectFirstStepFields(join(REPO_ROOT, "packs"));
  assert.ok(needed.size > 0, "packs/ 下应当能扫到带 input_fields 的 Pack");

  const missing = [...needed].filter((key) => !labels[key]?.label);
  assert.deepEqual(
    missing,
    [],
    `这些字段还没有显示名，用户会在 popup 里看到英文 key：${missing.join("、")}（补到 public/pack-field-labels.js）`,
  );
});

test("显示名表里没有已不存在的死条目", () => {
  const labels = loadLabels();
  const needed = collectFirstStepFields(join(REPO_ROOT, "packs"));
  const dead = Object.keys(labels).filter((key) => !needed.has(key));
  assert.deepEqual(
    dead,
    [],
    `这些条目对应的字段已经不出现在任何 Pack 的首个输入步骤里：${dead.join("、")}（删掉或说明为什么留）`,
  );
});

test("hint 是示例值，不许再写一遍字段名或显示名", () => {
  const labels = loadLabels();
  for (const [key, entry] of Object.entries(labels)) {
    assert.ok(entry.label && entry.label.trim(), `${key} 的 label 不能为空`);
    assert.notEqual(entry.label, key, `${key} 的 label 就是 key 本身，等于没翻译`);
    if (entry.hint) {
      assert.notEqual(entry.hint, key, `${key} 的 hint 又写了一遍字段名`);
      assert.notEqual(entry.hint, entry.label, `${key} 的 hint 与 label 相同 —— 这正是 N96 的原始故障形态`);
    }
  }
});

test("popup 用中文显示名渲染，placeholder 不放字段名", async () => {
  const pack = {
    metadata: { pack_id: "labels-cn", pack_name: "显示名测试", description: "x" },
    workflow: {
      steps: [
        {
          input_fields: ["topic", "target_audience_level"],
          config: { required_fields: ["topic"] },
        },
      ],
    },
  };
  const dom = await loadPopup([pack]);
  const doc = dom.window.document;
  doc.querySelector(".pack-item").click();
  await new Promise((r) => setTimeout(r, 10));

  const topicInput = doc.querySelector('#pack-input-fields input[data-field="topic"]');
  assert.ok(topicInput, "topic 输入框必须渲染出来");
  const label = topicInput.closest("label");
  assert.match(label.textContent, /主题/, "label 应当是中文显示名");
  assert.ok(!label.textContent.includes("topic"), "label 不该再出现原始 key");
  assert.notEqual(topicInput.placeholder, "topic", "placeholder 不许再是字段名");
  assert.match(topicInput.placeholder, /例如|粘|一行|示例/, "placeholder 应当是填写提示");

  const levelInput = doc.querySelector('#pack-input-fields input[data-field="target_audience_level"]');
  assert.match(levelInput.closest("label").textContent, /读者层次/);
});

test("未登记的字段降级为原 key + 「未登记字段」标注，不猜中文", async () => {
  const pack = {
    metadata: { pack_id: "labels-unknown", pack_name: "未登记测试", description: "x" },
    workflow: { steps: [{ input_fields: ["brand_new_field"] }] },
  };
  const dom = await loadPopup([pack]);
  const doc = dom.window.document;
  doc.querySelector(".pack-item").click();
  await new Promise((r) => setTimeout(r, 10));

  const input = doc.querySelector('#pack-input-fields input[data-field="brand_new_field"]');
  const label = input.closest("label");
  assert.match(label.textContent, /brand_new_field/, "未登记字段必须显示原 key，让作者知道该补哪一条");
  assert.match(label.textContent, /未登记/, "必须标注未登记，而不是假装认识它");
});

test("label 与 input 用 for/id 关联（点文字能聚焦、读屏能念出字段名）", async () => {
  const pack = {
    metadata: { pack_id: "labels-a11y", pack_name: "关联测试", description: "x" },
    workflow: { steps: [{ input_fields: ["topic", "style"] }] },
  };
  const dom = await loadPopup([pack]);
  const doc = dom.window.document;
  doc.querySelector(".pack-item").click();
  await new Promise((r) => setTimeout(r, 10));

  const inputs = [...doc.querySelectorAll("#pack-input-fields input[data-field]")];
  assert.equal(inputs.length, 2);
  const ids = new Set();
  for (const input of inputs) {
    assert.ok(input.id, `${input.dataset.field} 必须有 id`);
    ids.add(input.id);
    const label = input.closest("label");
    assert.equal(label.getAttribute("for"), input.id, "label 的 for 必须指向自己的 input");
  }
  assert.equal(ids.size, inputs.length, "同一面板内的 id 不能重复");
});
