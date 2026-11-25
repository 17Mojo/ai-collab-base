/**
 * 产出面板的**可读性契约**（N174）
 *
 * ## 为什么要单独一个文件
 *
 * 这条守的不是「有没有渲染」（那早有测试），而是**渲染成什么顺序、叫什么名字、
 * 打开时是不是空的**。2026-11-25 真机走查（400×600）拍到的成功画面是：
 *
 *     topic_info (39 字)      ← 用户自己刚敲的那句话
 *     hook_statement (42 字)
 *     ...
 *     final_content (892 字)  ← 真正的成品，第八个，还折着
 *
 * 八个英文 key、全部折叠。用户在「最想要东西」的那一刻，看到的是 schema 目录。
 *
 * 三条一起才成立：成品排第一 / 默认展开 / 中间产物不占主列表。
 * 任何一条单独做，另外两条仍然会让人多点几次。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const EXT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HTML = readFileSync(join(EXT_ROOT, "public", "popup.html"), "utf-8");
const POPUP_JS = readFileSync(join(EXT_ROOT, "public", "popup.js"), "utf-8");
const LABELS_JS = readFileSync(join(EXT_ROOT, "public", "pack-field-labels.js"), "utf-8");

/** 与 xiaohongshu-knowledge-creator 同形：local 打头、fusion 收尾 */
const PACK = {
  metadata: { pack_id: "out-order", pack_name: "产出排序自检" },
  workflow: {
    steps: [
      {
        id: "s1",
        type: "local",
        input_fields: ["topic"],
        config: { required_fields: ["topic"] },
        output_field: "topic_info",
      },
      { id: "s2", type: "analysis", input_fields: ["topic_info"], output_field: "hook_statement" },
      { id: "s3", type: "fusion", input_fields: ["topic_info", "hook_statement"], output_field: "final_content" },
    ],
  },
};

/** 后端回执里字段的顺序 = Pack 的执行顺序（topic_info 在最前） */
const OUTPUTS = {
  topic_info: { topic: "开源项目REA 是什么？" },
  hook_statement: "它不是一个读代码的人。",
  final_content: "它不是一个「读代码的人」，而是……（正文）",
  weird_field: "没登记的字段",
};

/**
 * 跑一次完整执行，把产出面板渲染出来。
 * @returns {Promise<{doc: any, items: any[]}>}
 */
async function render() {
  const dom = new JSDOM(HTML, { url: "https://localhost/", runScripts: "outside-only" });
  const { window } = dom;
  window.chrome = {
    storage: { local: { get: async () => ({ packs: [PACK] }) } },
    runtime: {
      lastError: null,
      sendMessage: async (msg) => {
        if (msg?.type === "GET_ALL_PACKS") return { packs: [PACK] };
        if (msg?.type === "EXECUTE_PACK") return { success: true, result: { output: OUTPUTS, steps: [] } };
        return { success: true };
      },
      getURL: (p) => `chrome-extension://fake-id/${p}`,
    },
    tabs: { query: async () => [{ id: 7 }], sendMessage: async () => ({ success: true }) },
  };

  // 与 popup.html 的 <script> 顺序一致：标签表在前
  window.eval(LABELS_JS);
  window.eval(POPUP_JS);
  const settle = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
  };
  await settle();

  const doc = window.document;
  const radio = doc.querySelector(".pack-radio");
  radio.checked = true;
  radio.dispatchEvent(new window.Event("change", { bubbles: true }));
  await settle();

  doc.querySelector('#pack-input-fields input[data-field="topic"]').value = "开源项目REA 是什么？";
  doc.getElementById("run-pack-btn").click();
  await settle();

  // 只取**主列表**的直属块（中间产物块内部还有自己的 item，别混进来）
  const items = [...doc.querySelectorAll("#pack-output-fields > details.output-item")];
  return { doc, items };
}

test("N174：成品必须排第一（此前 final_content 在第 8 位）", async () => {
  const { items } = await render();
  assert.ok(items.length >= 3, `至少要渲染出 3 个块，实际 ${items.length}`);
  assert.equal(
    items[0].dataset.field,
    "final_content",
    `第一个块必须是成品，实际是「${items[0].dataset.field}」\n` +
      "      排序依据：Pack workflow 最后一个 output_field。",
  );
});

test("N174：成品块必须默认展开（打开面板就能读到正文）", async () => {
  const { items } = await render();
  assert.equal(items[0].open, true, "成品块必须 open=true，否则用户还要多点一次才看得见正文");
  for (const it of items.slice(1)) {
    assert.equal(it.open, false, `非成品块应当收起（${it.dataset.field}），免得一屏铺满`);
  }
});

test("N174：summary 显示中文名，不裸露英文 key（data-field 仍然是 key）", async () => {
  const { items } = await render();
  const first = items[0];
  const text = (first.querySelector("summary")?.textContent || "").trim();
  assert.match(text, /成品正文/, `成品块标题要是中文，实际「${text}」`);
  assert.ok(
    !text.includes("final_content"),
    `summary 里不该再出现英文 key，实际「${text}」—— 输入侧早就是「主题」了，产出侧不能还是 schema`,
  );
  assert.equal(
    first.dataset.field,
    "final_content",
    "data-field 必须保留原 key：导出 JSON 与「复制这个字段」都靠它",
  );
  assert.equal(
    first.querySelector(".btn-copy")?.dataset.copyField,
    "final_content",
    "复制按钮也要按原 key 取字段",
  );
});

test("N174：中间产物（local 步骤的产出）不占主列表，收进默认收起的块", async () => {
  const { doc, items } = await render();
  const fields = items.map((it) => it.dataset.field);
  assert.ok(
    !fields.includes("topic_info"),
    `topic_info 是 local 步骤的输入回显，不该占主列表。主列表：${fields.join(", ")}`,
  );

  const mid = doc.querySelector('[data-testid="output-intermediate"]');
  assert.ok(mid, "主列表之外必须有一块收着中间产物");
  assert.equal(mid.open, false, "中间产物块默认收起");
  assert.match(mid.querySelector("summary")?.textContent || "", /中间产物（1 项/, "标题要报出条数");
  assert.ok(
    mid.querySelector('[data-field="topic_info"]'),
    "topic_info 要能在中间产物块里找到（收起 ≠ 丢掉）",
  );
});

test("N174：没登记的产出字段照旧显示原 key，并标注未登记", async () => {
  const { items } = await render();
  const weird = items.find((it) => it.dataset.field === "weird_field");
  assert.ok(weird, "未登记字段也要渲染，不能静默吞掉");
  const text = (weird.querySelector("summary")?.textContent || "").trim();
  assert.match(text, /weird_field/, "未登记时显示原 key");
  assert.match(text, /未登记/, "要标出来，Pack 作者才知道该补哪条");
});
