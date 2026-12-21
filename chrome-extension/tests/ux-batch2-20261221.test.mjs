/**
 * 2026-12-21 体验修复第二批（对应 REPORT §4.2 #7 + Duck.ai 会话内定位同意卡片）。
 *
 * 覆盖：
 *   - Pack 编辑器步骤级超时输入与「低于 8.5 秒将无法完成等待稳定」提示；
 *   - 内容脚本回执带 timeoutSource / timeoutClampedFrom，执行器落到 stepResult，
 *     弹窗回执展示预算来源（step/settings/platform）与续等次数；
 *   - Duck.ai 位置同意卡片：真实 DOM 片段检测 → 只点「请勿使用」；非目标卡片不点；
 *     拒绝按钮缺失时只记录不点、不报错；不确定卡片只记录不点。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { JSDOM } from "jsdom";

import { declineLocationConsentCard } from "../src/content/consent-card.js";
import { loadServiceWorker, ECHO_CONTENT } from "./helpers/service-worker-harness.mjs";
import { loadPopup, EXT_ROOT } from "./helpers/popup-harness.mjs";
import { loadPackEditor } from "./helpers/pack-editor-harness.mjs";

const FIXTURE = readFileSync(
  join(EXT_ROOT, "tests", "fixtures", "duck-location-consent-card.html"),
  "utf-8",
);

function mountCard(html, url = "https://duck.ai/") {
  return new JSDOM(html, { url, pretendToBeVisual: true });
}

function countClicks(dom, selector) {
  const el = dom.window.document.querySelector(selector);
  assert.ok(el, `fixture 里应有 ${selector}`);
  const counter = { n: 0 };
  el.addEventListener("click", () => {
    counter.n += 1;
  });
  return counter;
}

// ── C. Duck.ai 位置同意卡片（真实 DOM 片段 + 分支边界）─────────────────

test("真实 DOM 片段：检测到位置同意卡片并只点「请勿使用」，「使用定位」绝不被点", () => {
  const dom = mountCard(FIXTURE);
  const doc = dom.window.document;
  const decline = countClicks(dom, 'button[aria-label="请勿使用"]');
  const approve = countClicks(dom, 'button[aria-label="使用定位"]');

  const first = declineLocationConsentCard(doc);
  assert.equal(first.status, "declined");
  assert.equal(first.button, "请勿使用");
  assert.equal(first.title, "使用大致位置以获取更精准的搜索结果？");
  assert.equal(first.approvePresent, true, "应识别出卡片上有授权按钮");
  assert.equal(decline.n, 1, "拒绝按钮应被点击一次");
  assert.equal(approve.n, 0, "绝不能点「使用定位」");

  const second = declineLocationConsentCard(doc);
  assert.equal(second.status, "already_clicked", "同一按钮在轮询中不重复点");
  assert.equal(decline.n, 1);
  assert.equal(approve.n, 0);
});

test("英文 locale 卡片：只点 Don't Use，不点 Use Location", () => {
  const dom = mountCard(`<!doctype html><html><body>
    <div class="card">
      <p>Use your approximate location for more accurate results?</p>
      <div>
        <button type="button" aria-label="Use Location">Use Location</button>
        <button type="button" aria-label="Don't Use">Don't Use</button>
      </div>
    </div>
  </body></html>`);
  const approve = countClicks(dom, 'button[aria-label="Use Location"]');
  const decline = countClicks(dom, 'button[aria-label="Don\'t Use"]');
  const result = declineLocationConsentCard(dom.window.document);
  assert.equal(result.status, "declined");
  assert.equal(result.button, "Don't Use");
  assert.equal(decline.n, 1);
  assert.equal(approve.n, 0);
});

test("非目标卡片（订阅推广等）不点任何按钮", () => {
  const dom = mountCard(`<!doctype html><html><body>
    <div class="promo-card">
      <p>升级 DuckDuckGo Pro，解锁更多模型</p>
      <button type="button">立即订阅</button>
      <button type="button">以后再说</button>
    </div>
  </body></html>`);
  const sub = countClicks(dom, "button");
  const result = declineLocationConsentCard(dom.window.document);
  assert.equal(result.status, "none");
  assert.equal(sub.n, 0);
});

test("同意卡片缺少拒绝按钮：不点、不报错，只回报 no_decline_button", () => {
  const dom = mountCard(`<!doctype html><html><body>
    <div class="card">
      <p>使用大致位置以获取更精准的搜索结果？</p>
      <div><button type="button" aria-label="使用定位">使用定位</button></div>
    </div>
  </body></html>`);
  const approve = countClicks(dom, 'button[aria-label="使用定位"]');
  let result;
  assert.doesNotThrow(() => {
    result = declineLocationConsentCard(dom.window.document);
  });
  assert.equal(result.status, "no_decline_button");
  assert.equal(approve.n, 0, "缺少拒绝按钮时不能退而点授权按钮");
});

test("不确定的位置提示卡片：只记录、不点任何按钮", () => {
  const dom = mountCard(`<!doctype html><html><body>
    <div class="card">
      <p>允许访问你的位置？</p>
      <button type="button">允许</button>
      <button type="button">拒绝</button>
    </div>
  </body></html>`);
  const buttons = dom.window.document.querySelectorAll("button");
  let clicks = 0;
  for (const b of buttons) b.addEventListener("click", () => (clicks += 1));
  const result = declineLocationConsentCard(dom.window.document);
  assert.equal(result.status, "uncertain");
  assert.equal(clicks, 0, "不确定卡片不点");
  assert.match(result.reason, /不自动点击/);
});

test("内容脚本：等待循环与发送前调用同意卡片处理，并透传 timeoutSource", () => {
  const src = readFileSync(
    join(EXT_ROOT, "src", "content", "content-script.js"),
    "utf-8",
  );
  assert.match(src, /import \{ declineLocationConsentCard \} from "\.\/consent-card\.js"/);
  assert.ok(
    (src.match(/maybeDeclineConsentCard\(\)/g) || []).length >= 4,
    "发送前、等待开始、等待循环每 tick 都要检查",
  );
  assert.match(src, /timeoutSource: resumeBudget\.source/, "WAIT_FOR_RESPONSE 回执带预算来源");
  assert.match(src, /timeoutSource: budget\.source/, "SEND_TO_AI 回执带预算来源");
});

// ── B. 等待预算来源透传 + 弹窗回执 ────────────────────────────────────

test("执行器把内容脚本回执的 timeoutSource / timeoutClampedFrom 落到 stepResult", async () => {
  const pack = {
    metadata: { pack_id: "budget-pass", pack_name: "预算透传" },
    workflow: { steps: [{ id: "s_ai", type: "ai", prompt_template: "你好" }] },
  };
  const { send } = await loadServiceWorker([pack], {
    tabsSendMessageResponse: (_tabId, msg) => {
      if (msg.type === "SEND_TO_AI") {
        return {
          success: true,
          result: {
            content: ECHO_CONTENT,
            baselineCount: 0,
            timeoutMs: 180000,
            timeoutSource: "platform",
            timeoutClampedFrom: 60000,
          },
        };
      }
      return { success: true, result: {} };
    },
  });
  const response = await send({
    type: "EXECUTE_PACK",
    packId: "budget-pass",
    input: {},
    tabId: 42,
  });
  assert.equal(response.success, true);
  const step = response.result.steps[0];
  assert.equal(step.timeoutMs, 180000);
  assert.equal(step.timeoutSource, "platform");
  assert.equal(step.timeoutClampedFrom, 60000);
});

test("续等成功：stepResult 同时带预算来源与 resumeAttempts，且不重发", async () => {
  const pack = {
    metadata: { pack_id: "budget-resume", pack_name: "续等预算" },
    workflow: { steps: [{ id: "s_ai", type: "ai", prompt_template: "你好" }] },
  };
  const { send, tabMessages } = await loadServiceWorker([pack], {
    tabsSendMessageResponse: (_tabId, msg) => {
      if (msg.type === "SEND_TO_AI") {
        return {
          success: true,
          result: {
            content: "OK",
            baselineCount: 0,
            timeoutMs: 180000,
            timeoutSource: "platform",
          },
        };
      }
      if (msg.type === "WAIT_FOR_RESPONSE") {
        return {
          success: true,
          result: {
            content: ECHO_CONTENT,
            baselineCount: 0,
            timeoutMs: 180000,
            timeoutSource: "platform",
          },
        };
      }
      return { success: true, result: {} };
    },
  });
  const response = await send({
    type: "EXECUTE_PACK",
    packId: "budget-resume",
    input: {},
    tabId: 42,
  });
  assert.equal(response.success, true);
  const step = response.result.steps[0];
  assert.equal(step.resumeAttempts, 1);
  assert.equal(step.timeoutSource, "platform");
  assert.equal(tabMessages.filter((m) => m.msg?.type === "SEND_TO_AI").length, 1);
});

test("弹窗回执展示预算来源（platform/settings/step）与续等次数", async () => {
  const pack = {
    metadata: { pack_id: "budget-ui", pack_name: "预算回执" },
    workflow: { steps: [{ id: "s1", type: "local" }] },
  };
  const dom = await loadPopup([pack], async (msg) => {
    if (msg?.type === "GET_ALL_PACKS") return { packs: [pack] };
    if (msg?.type === "EXECUTE_PACK") {
      return {
        success: true,
        result: {
          output: {},
          steps: [
            {
              id: "s1",
              success: true,
              timeoutMs: 180000,
              timeoutSource: "platform",
              timeoutClampedFrom: 60000,
              resumeAttempts: 1,
            },
            {
              id: "s2",
              success: true,
              timeoutMs: 240000,
              timeoutSource: "settings",
            },
            {
              id: "s3",
              success: true,
              timeoutMs: 30000,
              timeoutSource: "step",
            },
          ],
        },
      };
    }
    return { success: true };
  });
  const { window } = dom;
  const doc = window.document;
  doc.querySelector(".pack-radio").checked = true;
  doc.querySelector(".pack-radio").dispatchEvent(new window.Event("change", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 0));
  doc.getElementById("run-pack-btn").click();
  for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0));
  const status = doc.getElementById("status").textContent;
  assert.match(status, /步骤 s1 等待上限 180 秒（来源：platform（站点底线\/默认））/);
  assert.match(status, /设置值 60 秒低于站点底线，已按底线执行/);
  assert.match(status, /已续等 1 次/);
  assert.match(status, /步骤 s2 等待上限 240 秒（来源：settings（设置页））/);
  assert.match(status, /步骤 s3 等待上限 30 秒（来源：step（步骤声明））/);
});

// ── B. Pack 编辑器：步骤级超时输入 + 8.5 秒提示 ─────────────────────

async function openEditorWithTimeout(stepConfig) {
  const pack = {
    metadata: { pack_id: "timeout-pack", pack_name: "超时提示测试" },
    workflow: {
      steps: [
        {
          id: "s1",
          name: "一步",
          type: "ai",
          output_field: "out1",
          prompt_template: "你好",
          config: stepConfig,
          branches: [],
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
  return ed;
}

test("Pack 编辑器：步骤超时低于 8.5 秒显示提示，改大后隐藏，保存写入毫秒并保留其他 config", async () => {
  const ed = await openEditorWithTimeout({ min_output_length: 10, timeout: 3000 });
  const doc = ed.document;
  const input = doc.querySelector('.step-timeout-input[data-step="0"]');
  const hint = doc.querySelector('[data-timeout-hint="0"]');
  assert.ok(input, "步骤卡片必须有超时输入框");
  assert.ok(hint, "步骤卡片必须有超时提示元素");
  assert.equal(input.value, "3", "3000ms 显示为 3 秒");
  assert.equal(hint.hidden, false, "3 秒 < 8.5 秒应显示提示");
  assert.match(hint.textContent, /低于 8\.5 秒将无法完成等待稳定/);

  input.value = "12";
  input.dispatchEvent(new ed.window.Event("input", { bubbles: true }));
  assert.equal(hint.hidden, true, "12 秒 >= 8.5 秒不提示");
  assert.match(doc.getElementById("workflowJson").value, /"timeout": 12000/);

  input.value = "5.5";
  input.dispatchEvent(new ed.window.Event("change", { bubbles: true }));
  assert.equal(hint.hidden, false, "5.5 秒 < 8.5 秒再次提示");

  doc.getElementById("packForm").dispatchEvent(
    new ed.window.Event("submit", { bubbles: true, cancelable: true }),
  );
  await new Promise((r) => setTimeout(r, 100));
  const update = ed.sent.find((m) => m && m.type === "UPDATE_PACK");
  assert.ok(update, "应发 UPDATE_PACK");
  const step = update.packData.workflow.steps[0];
  assert.equal(step.config.timeout, 5500);
  assert.equal(step.config.min_output_length, 10, "其他 config 字段必须保留");
});

test("Pack 编辑器：清空超时输入会删除 config.timeout 并隐藏提示", async () => {
  const ed = await openEditorWithTimeout({ timeout: 3000 });
  const doc = ed.document;
  const input = doc.querySelector('.step-timeout-input[data-step="0"]');
  const hint = doc.querySelector('[data-timeout-hint="0"]');
  assert.equal(hint.hidden, false);

  input.value = "";
  input.dispatchEvent(new ed.window.Event("input", { bubbles: true }));
  assert.equal(hint.hidden, true);
  const json = JSON.parse(doc.getElementById("workflowJson").value);
  assert.equal(json.steps[0].config.timeout, undefined, "清空后不写 config.timeout");
});
