/**
 * 2026-12-21 体验修复第一批（对应 REPORT §4.2 #2/#3/#4/#5 + Duck 来源角标）。
 *
 * 这一批的共同点：只改扩展自身可观测行为，不登录、不改既有口径：
 *   - Duck.ai 来源角标（weather.com.cn2 / qq.com1）不再混进产出正文；
 *   - 失败回执区分「续等」与「重发」，弹窗把 `Step s1 failed:` 换成人话；
 *   - 弹窗重新打开时从 runHistory 恢复最近一次结果，并说明历史上限/截断；
 *   - Pack 列表可搜索；步骤可声明 `output_label` 作为产出显示名；
 *   - 运行中状态显示已耗时（取消按钮已有）。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { JSDOM } from "jsdom";

import { extractMessageContent } from "../src/platforms/adapter-utils.js";
import { SELECTORS as DUCK_SELECTORS } from "../src/platforms/duck-adapter.js";
import { failureNotes } from "../src/utils/failure-notes.js";
import { loadServiceWorker } from "./helpers/service-worker-harness.mjs";
import { loadPopup, loadPopupScripts, EXT_ROOT } from "./helpers/popup-harness.mjs";
import { loadPackEditor } from "./helpers/pack-editor-harness.mjs";

const POPUP_HTML = readFileSync(join(EXT_ROOT, "public", "popup.html"), "utf-8");

async function settle(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) await new Promise((r) => setTimeout(r, 0));
}

// ── 1. Duck 引用角标不混进正文 ─────────────────────────────────────────

test("Duck 行内引用按钮（域名+序号）不进入正文，普通 Markdown 链接保留", () => {
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <div data-testid="user-message"><p>q</p></div>
      <div class="reply-card">
        <div class="space-y-4 whitespace-normal">
          <p>今天上海多云。<span class="cite-wrap"><button type="button" aria-label="显示引用"><span data-citation-lead="5">weather.com.cn</span><span class="num">2</span></button></span>来源网站给出具体预报。</p>
          <p>另见<a href="https://example.com/doc">普通链接</a>。</p>
        </div>
      </div>
    </body></html>`,
    { url: "https://duck.ai/" },
  );
  global.window = dom.window;
  global.document = dom.window.document;
  const reply = dom.window.document.querySelector('[data-testid="user-message"] + div');
  const content = extractMessageContent(reply, DUCK_SELECTORS.messageContent);

  assert.equal(
    content,
    "今天上海多云。来源网站给出具体预报。\n\n另见普通链接。",
    `来源角标不该拼进正文：${JSON.stringify(content)}`,
  );
  assert.ok(!content.includes("weather.com.cn2"), "不得残留 weather.com.cn2");
});

test("Duck 早期行内链接式引用（data-citation-lead 在 <a> 内）同样剔除", () => {
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <div data-testid="user-message"><p>q</p></div>
      <div class="reply-card">
        <div class="space-y-4 whitespace-normal">
          <p>正文结论。<a class="cite" href="https://www.nobelprize.org/x"><img src="x.ico"><span data-citation-lead="1">Nobel Prize</span></a></p>
        </div>
      </div>
    </body></html>`,
    { url: "https://duck.ai/" },
  );
  global.window = dom.window;
  global.document = dom.window.document;
  const reply = dom.window.document.querySelector('[data-testid="user-message"] + div');
  const content = extractMessageContent(reply, DUCK_SELECTORS.messageContent);
  assert.equal(content, "正文结论。");
});

// ── 2. 续等与重试分开计数 + 弹窗失败文案人话化 ─────────────────────────

test("failureNotes：续等只写「已续等 N 次（未重发提示词）」，不写「共尝试 N 次」", () => {
  const resumeNote = failureNotes({}, { resumeAttempts: 2 });
  assert.match(resumeNote, /已续等 2 次/);
  assert.match(resumeNote, /未重发/);
  assert.ok(!/共尝试/.test(resumeNote), "续等不是重发，不能叫共尝试");

  assert.match(failureNotes({}, { retryAttempts: 2 }), /共尝试 2 次/);
});

test("真链路：短回复续等失败后的错误明确是「已续等」（仍只发送 1 次）", async () => {
  const pack = {
    metadata: { pack_id: "resume-note", pack_name: "续等附注" },
    workflow: { steps: [{ id: "step_ai", type: "ai", prompt_template: "你好" }] },
  };
  const { send, tabMessages } = await loadServiceWorker([pack], {
    tabsSendMessageResponse: (_tabId, msg) => {
      if (msg.type === "SEND_TO_AI" || msg.type === "WAIT_FOR_RESPONSE") {
        return { success: true, result: { content: "OK", baselineCount: 0 } };
      }
      return { success: true, result: {} };
    },
  });
  const response = await send({
    type: "EXECUTE_PACK",
    packId: "resume-note",
    input: {},
    tabId: 42,
  });
  assert.equal(response.success, false);
  assert.match(response.error, /已续等 1 次/);
  assert.ok(!/共尝试/.test(response.error), `续等不能写成共尝试：${response.error}`);
  const sends = tabMessages.filter((m) => m.msg?.type === "SEND_TO_AI").length;
  assert.equal(sends, 1, "只许发送 1 次");
});

test("弹窗失败文案：Step <id> failed 换成「步骤 <id> 失败：」，不丢正文原因", async () => {
  const pack = {
    metadata: { pack_id: "fail-copy", pack_name: "失败文案" },
    workflow: {
      steps: [{ id: "step_1", type: "local", input_fields: ["topic"], config: { required_fields: ["topic"] } }],
    },
  };
  let release;
  const gate = new Promise((r) => { release = r; });
  const dom = await loadPopup([pack], async (msg) => {
    if (msg?.type === "GET_ALL_PACKS") return { packs: [pack] };
    if (msg?.type === "EXECUTE_PACK") {
      await gate;
      return { success: false, error: "Step s_editor_echo failed: 标签页 1 没发出去" };
    }
    return { success: true };
  });
  const { window } = dom;
  const doc = window.document;
  doc.querySelector(".pack-radio").checked = true;
  doc.querySelector(".pack-radio").dispatchEvent(new window.Event("change", { bubbles: true }));
  await settle();
  doc.querySelector('#pack-input-fields [data-field="topic"]').value = "测试";
  doc.getElementById("run-pack-btn").click();
  await settle();

  // 运行中：状态栏显示已耗时
  assert.match(doc.getElementById("status").textContent, /已耗时 \d+ 秒/);

  release();
  await settle();
  const status = doc.getElementById("status").textContent;
  assert.match(status, /步骤 s_editor_echo 失败：/);
  assert.ok(!status.includes("Step s_editor_echo failed:"), `不应再裸露 Step 前缀：${status}`);
  assert.match(status, /没发出去/, "原因必须完整保留");
});

// ── 3. 弹窗恢复最近一次结果（#4） ────────────────────────────────────

function makeRestoreDom({ record }) {
  const pack = {
    metadata: { pack_id: "restore-pack", pack_name: "恢复测试" },
    workflow: {
      steps: [
        {
          id: "s1",
          type: "analysis",
          output_field: "my_custom",
          output_label: "自定义结果",
        },
      ],
    },
  };
  const dom = new JSDOM(POPUP_HTML, { url: "https://localhost/", runScripts: "outside-only" });
  const { window } = dom;
  window.chrome = {
    storage: {
      local: {
        get: async (key) => {
          if (key === "runHistory") return { runHistory: record ? [record] : [] };
          if (key === "packs") return { packs: [pack] };
          return { packs: [pack], runHistory: record ? [record] : [] };
        },
      },
    },
    runtime: {
      sendMessage: async () => ({ success: true }),
      getURL: (p) => `chrome-extension://fake-id/${p}`,
    },
    tabs: { query: async () => [{ id: 7 }], sendMessage: async () => ({ success: true }) },
  };
  loadPopupScripts(window);
  return dom;
}

test("popup 打开时恢复最近一次执行结果，并说明历史上限与设置页入口", async () => {
  const record = {
    run_id: "run-1",
    pack_id: "restore-pack",
    pack_name: "恢复测试",
    status: "success",
    started_at: "2026-12-20T10:00:00.000Z",
    finished_at: "2026-12-20T10:00:05.000Z",
    step_count: 1,
    steps_planned: 1,
    error: "",
    outputs: { my_custom: "恢复出来的正文" },
    outputs_truncated: false,
    outputs_bytes: 0,
  };
  const dom = makeRestoreDom({ record });
  await settle(12);
  const doc = dom.window.document;
  const panel = doc.getElementById("pack-output-panel");
  assert.equal(panel.hidden, false, "有历史产出时产出面板应恢复显示");
  const note = doc.getElementById("output-restore-note");
  assert.equal(note.hidden, false);
  assert.match(note.textContent, /已恢复上次执行结果/);
  assert.match(note.textContent, /恢复测试/);
  assert.match(note.textContent, /最多保留 20 条/);
  assert.match(note.textContent, /设置 → 执行历史/);

  const item = doc.querySelector('#pack-output-fields [data-field="my_custom"]');
  assert.ok(item, "恢复的字段必须渲染");
  assert.match(item.querySelector("summary").textContent, /自定义结果/, "output_label 应作为显示名");
  assert.ok(!item.querySelector("summary").textContent.includes("未登记字段"));
  assert.equal(item.querySelector('[data-testid="output-text"]').textContent, "恢复出来的正文");
});

test("上次产出超过单条上限：明确说未保存正文，不显示空的导出按钮", async () => {
  const record = {
    run_id: "run-2",
    pack_id: "restore-pack",
    pack_name: "恢复测试",
    status: "success",
    started_at: "2026-12-20T10:00:00.000Z",
    finished_at: "2026-12-20T10:00:05.000Z",
    outputs: null,
    outputs_truncated: true,
    outputs_bytes: 300000,
    error: "",
  };
  const dom = makeRestoreDom({ record });
  await settle(12);
  const doc = dom.window.document;
  assert.equal(doc.getElementById("pack-output-panel").hidden, false);
  const note = doc.getElementById("output-restore-note").textContent;
  assert.match(note, /超过单条上限/);
  assert.match(note, /300000 字节/);
  assert.equal(doc.getElementById("export-output-btn").hidden, true, "没有正文时导出按钮不应可点");
});

// ── 4. Pack 搜索 + 产出显示名（#3） ──────────────────────────────────

test("Pack 搜索按名称/描述过滤列表，空结果有提示，清空恢复全部", async () => {
  const packs = [
    { metadata: { pack_id: "alpha-pack", pack_name: "甲方案", description: "讲 Python" }, workflow: { steps: [] } },
    { metadata: { pack_id: "beta-pack", pack_name: "乙方案", description: "讲写作" }, workflow: { steps: [] } },
  ];
  const dom = await loadPopup(packs, async () => ({ success: true }));
  await settle();
  const doc = dom.window.document;
  const search = doc.getElementById("packSearch");
  const empty = doc.getElementById("packSearchEmpty");
  assert.ok(search, "popup 必须有 Pack 搜索框");

  const item = (id) => doc.querySelector(`#packList .pack-item[data-id="${id}"]`);

  search.value = "写作";
  search.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  assert.equal(item("alpha-pack").hidden, true);
  assert.equal(item("beta-pack").hidden, false);
  assert.equal(empty.hidden, true);

  search.value = "不存在的东西";
  search.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  assert.equal(item("alpha-pack").hidden, true);
  assert.equal(item("beta-pack").hidden, true);
  assert.equal(empty.hidden, false, "无匹配时要有明确提示");

  search.value = "";
  search.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  assert.equal(item("alpha-pack").hidden, false);
  assert.equal(item("beta-pack").hidden, false);
  assert.equal(empty.hidden, true);
});

test("Pack 编辑器暴露产出显示名 output_label，保存时写入步骤并保留其他字段", async () => {
  const pack = {
    metadata: { pack_id: "label-pack", pack_name: "显示名测试" },
    workflow: {
      steps: [
        {
          id: "s1",
          name: "一步",
          type: "ai",
          output_field: "custom_out",
          prompt_template: "你好",
          config: { min_output_length: 10 },
          branches: [],
          extra_step_field: { keep: true },
        },
      ],
    },
  };
  const ed = await loadPackEditor({
    sendMessage: async (msg) => {
      if (msg.type === "GET_ALL_PACKS") return { packs: [pack] };
      if (msg.type === "UPDATE_PACK") return { success: true, packId: msg.packId };
      return {};
    },
  });
  await ed.clickSel(".pack-card .edit-btn");
  const input = ed.document.querySelector('[data-step="0"][data-field="output_label"]');
  assert.ok(input, "步骤卡片必须有 output_label 输入框");
  input.value = "我的结果";
  input.dispatchEvent(new ed.window.Event("change", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 60));

  const form = ed.document.getElementById("packForm");
  form.dispatchEvent(new ed.window.Event("submit", { bubbles: true, cancelable: true }));
  await new Promise((r) => setTimeout(r, 100));

  const update = ed.sent.find((m) => m && m.type === "UPDATE_PACK");
  assert.ok(update, "应发 UPDATE_PACK");
  const step = update.packData.workflow.steps[0];
  assert.equal(step.output_label, "我的结果");
  assert.equal(step.output_field, "custom_out");
  assert.deepEqual(JSON.parse(JSON.stringify(step.config)), { min_output_length: 10 });
  assert.deepEqual(JSON.parse(JSON.stringify(step.extra_step_field)), { keep: true });
});
