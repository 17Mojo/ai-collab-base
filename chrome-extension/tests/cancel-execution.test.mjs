/**
 * 取消执行与人机验证/登录墙失败分流（2026-12-18）
 *
 * 覆盖：
 *   - 新错误码一律判 FAIL（不重试/不重发）；
 *   - 验证码浮层里的按钮绝不被遮挡守卫自动点击；
 *   - popup 的「取消执行」按钮：发出 CANCEL_PACK、展示失败原因、恢复按钮；
 *   - service-worker 的 CANCEL_PACK：通知内容脚本中止等待并按失败收口；
 *   - pack-executor 取消后不再继续后续步骤。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

import PackExecutor from "../src/background/pack-executor.js";
import {
  FAILURE_STRATEGY,
  CHALLENGE_REQUIRED_CODE,
  LOGIN_REQUIRED_CODE,
  EXECUTION_CANCELLED_CODE,
  failureStrategy,
} from "../src/utils/retry-policy.js";
import { dismissKnownOverlay } from "../src/content/overlay-watch.js";
import { installGlobals } from "./adapter-matrix/adapter-test-utils.js";
import { loadServiceWorker, ECHO_CONTENT } from "./helpers/service-worker-harness.mjs";
import { loadPopupScripts } from "./helpers/popup-harness.mjs";

const EXT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const POPUP_HTML = readFileSync(join(EXT_ROOT, "public", "popup.html"), "utf-8");

const settle = async () => {
  for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0));
};

test("人机验证 / 登录墙 / 取消三个错误码都判 FAIL（绝不自动重试）", () => {
  for (const code of [CHALLENGE_REQUIRED_CODE, LOGIN_REQUIRED_CODE, EXECUTION_CANCELLED_CODE]) {
    assert.equal(failureStrategy({ code }), FAILURE_STRATEGY.FAIL, `${code} 必须不重试`);
  }
});

test("验证码浮层可被识别为遮挡，但遮挡守卫绝不自动点击里面的按钮", () => {
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <textarea id="composer"></textarea>
      <div class="overlay captcha-modal" style="position:fixed; inset:0; z-index:1500;">
        <p>请完成安全验证</p>
        <button type="button">继续</button>
      </div>
    </body></html>`,
    { url: "https://chat.example.com/", pretendToBeVisual: true },
  );
  installGlobals(dom.window);
  const doc = dom.window.document;
  const overlay = doc.querySelector(".overlay");
  Object.defineProperty(overlay, "offsetWidth", { value: 1000, configurable: true });
  Object.defineProperty(overlay, "offsetHeight", { value: 700, configurable: true });
  Object.defineProperty(overlay, "getBoundingClientRect", {
    configurable: true,
    value: () => ({ width: 1000, height: 700, left: 0, top: 0, right: 1000, bottom: 700, x: 0, y: 0, toJSON() {} }),
  });

  let clicks = 0;
  overlay.querySelector("button").addEventListener("click", () => {
    clicks += 1;
  });
  // jsdom 不实现 elementFromPoint：告诉它浮层确实在目标前面
  dom.window.elementFromPoint = () => overlay;

  const res = dismissKnownOverlay(doc.querySelector("#composer"), doc);
  assert.equal(res.dismissed, false);
  assert.equal(res.button, null);
  assert.match(res.reason, /人机验证|验证码/);
  assert.equal(clicks, 0, "验证码浮层的按钮绝不能被自动点击");
});

test("★ service-worker：CANCEL_PACK 通知内容脚本中止等待，执行判失败且不重发", async () => {
  const AI_PACK = {
    metadata: { pack_id: "cancel-sw", pack_name: "取消执行" },
    workflow: {
      steps: [{ id: "step_ai", type: "ai", prompt_template: "你好", retries: 3 }],
    },
  };
  let releaseSend = null;
  let sendStartedResolve = null;
  const sendStarted = new Promise((resolve) => {
    sendStartedResolve = resolve;
  });

  const { send, tabMessages } = await loadServiceWorker([AI_PACK], {
    tabsSendMessageResponse: (_tabId, msg) => {
      if (msg.type === "SEND_TO_AI") {
        sendStartedResolve?.(msg);
        return new Promise((resolve) => {
          releaseSend = resolve;
        });
      }
      if (msg.type === "CANCEL_ACTIVE_WAIT") {
        // 模拟内容脚本收到取消后立刻中止等待
        releaseSend?.({
          success: false,
          code: EXECUTION_CANCELLED_CODE,
          error: "已取消执行（用户取消）——等待已中止，本次执行判为失败",
        });
        return { success: true, cancelledWaits: 1 };
      }
      return { success: true, result: { content: ECHO_CONTENT } };
    },
  });

  const runId = "run_cancel_sw_1";
  const execPromise = send({
    type: "EXECUTE_PACK",
    packId: "cancel-sw",
    input: {},
    tabId: 42,
    runId,
  });
  const sendMessage = await sendStarted;
  assert.equal(sendMessage.runId, runId, "SEND_TO_AI 应带上 runId 供取消对应");
  assert.equal(sendMessage.executionId, runId);

  const cancelResp = await send({ type: "CANCEL_PACK", runId });
  assert.equal(cancelResp?.success, true, `取消失败：${JSON.stringify(cancelResp)}`);
  assert.equal(cancelResp?.cancelled, true);
  assert.ok(cancelResp?.notified >= 1, "应通知到目标标签页");

  const response = await execPromise;
  assert.equal(response?.success, false, "取消后 Pack 必须判失败");
  const message = response?.result?.errors?.[0]?.message || response?.error || "";
  assert.match(message, /取消/, `失败原因要说清是取消：${message}`);
  const step = response?.result?.steps?.find((s) => s.id === "step_ai");
  assert.equal(step?.success, false);
  assert.equal(step?.code, EXECUTION_CANCELLED_CODE);

  assert.equal(
    tabMessages.filter((m) => m.msg?.type === "SEND_TO_AI").length,
    1,
    "取消后不得重试/重发",
  );
  const cancelMsg = tabMessages.find((m) => m.msg?.type === "CANCEL_ACTIVE_WAIT");
  assert.ok(cancelMsg, "必须向内容脚本发送 CANCEL_ACTIVE_WAIT");
  assert.equal(cancelMsg.msg.runId, runId);
  assert.equal(cancelMsg.tabId, 42);
});

test("service-worker：runId 不匹配的取消请求被拒绝，不影响正在跑的执行", async () => {
  const AI_PACK = {
    metadata: { pack_id: "cancel-mismatch", pack_name: "取消不匹配" },
    workflow: { steps: [{ id: "step_ai", type: "ai", prompt_template: "你好", retries: 1 }] },
  };
  let releaseSend = null;
  let startedResolve = null;
  const started = new Promise((r) => {
    startedResolve = r;
  });
  const { send } = await loadServiceWorker([AI_PACK], {
    tabsSendMessageResponse: (_tabId, msg) => {
      if (msg.type === "SEND_TO_AI") {
        startedResolve();
        return new Promise((resolve) => {
          releaseSend = resolve;
        });
      }
      return { success: true, result: { content: ECHO_CONTENT } };
    },
  });

  const execPromise = send({
    type: "EXECUTE_PACK",
    packId: "cancel-mismatch",
    input: {},
    tabId: 7,
    runId: "run_mismatch_A",
  });
  await started;
  const wrong = await send({ type: "CANCEL_PACK", runId: "run_mismatch_B" });
  assert.equal(wrong?.success, false);
  assert.match(wrong?.error || "", /不匹配/);

  releaseSend({ success: true, result: { content: ECHO_CONTENT } });
  const response = await execPromise;
  assert.equal(response?.success, true, "不匹配的取消不能影响当前执行");
});

test("pack-executor：取消后不再执行后续步骤", async () => {
  const pack = {
    metadata: { pack_id: "cancel-steps", pack_name: "取消后续步骤" },
    workflow: {
      steps: [
        { id: "s1", type: "local", output_field: "a" },
        { id: "s2", type: "local", output_field: "b" },
      ],
    },
  };
  const executor = new PackExecutor({ maxRetries: 0 });
  executor.packs.set(pack.metadata.pack_id, pack);
  let localCalls = 0;
  const original = executor._executeLocalStep.bind(executor);
  executor._executeLocalStep = async (step, execution) => {
    localCalls += 1;
    if (step.id === "s1") executor.cancel(execution.id);
    return original(step, execution);
  };

  const result = await executor.execute(pack.metadata.pack_id, {}, { runId: "run_exec_cancel_1" });
  assert.equal(result.status, "failed");
  assert.equal(localCalls, 1, "取消后不应再执行第二步");
  assert.equal(result.steps.length, 1);
  const message = result.errors?.[0]?.message || "";
  assert.match(message, /取消/, `失败原因要说明取消：${message}`);
});

test("★ popup：运行中出现「取消执行」，点击后发 CANCEL_PACK 并展示失败原因", async () => {
  const PACK = {
    metadata: { pack_id: "popup-cancel", pack_name: "弹窗取消自检" },
    workflow: {
      steps: [
        {
          id: "step_1",
          type: "local",
          input_fields: ["topic"],
          config: { required_fields: ["topic"] },
        },
      ],
    },
  };
  const dom = new JSDOM(POPUP_HTML, { url: "https://localhost/", runScripts: "outside-only" });
  const { window } = dom;
  const sent = [];
  let releaseExec = null;

  window.chrome = {
    storage: { local: { get: async () => ({ packs: [PACK] }) } },
    runtime: {
      lastError: null,
      sendMessage: async (msg) => {
        sent.push(msg);
        if (msg?.type === "GET_ALL_PACKS") return { packs: [PACK] };
        if (msg?.type === "EXECUTE_PACK") {
          return new Promise((resolve) => {
            releaseExec = resolve;
          });
        }
        if (msg?.type === "CANCEL_PACK") {
          releaseExec?.({
            success: false,
            error: "Step step_1 failed: 已取消执行（用户取消）——后续步骤没有继续",
          });
          return { success: true, cancelled: true };
        }
        return { success: true };
      },
      getURL: (p) => `chrome-extension://fake-id/${p}`,
    },
    tabs: { query: async () => [{ id: 7 }], sendMessage: async () => ({ success: true }) },
  };

  loadPopupScripts(window);
  await settle();
  const doc = window.document;
  const radio = doc.querySelector(".pack-radio");
  assert.ok(radio, "前置条件：Pack 列表已渲染");
  radio.checked = true;
  radio.dispatchEvent(new window.Event("change", { bubbles: true }));
  await settle();
  const topic = doc.querySelector('#pack-input-fields [data-field="topic"]');
  assert.ok(topic);
  topic.value = "取消测试";

  const runBtn = doc.getElementById("run-pack-btn");
  const cancelBtn = doc.getElementById("cancel-pack-btn");
  assert.ok(cancelBtn, "popup 必须提供取消按钮");
  assert.equal(cancelBtn.hidden, true, "未执行时取消按钮应隐藏");

  runBtn.click();
  await settle();
  assert.equal(cancelBtn.hidden, false, "执行期间必须显示取消按钮");
  assert.equal(cancelBtn.disabled, false);
  const execMsg = sent.find((m) => m?.type === "EXECUTE_PACK");
  assert.ok(execMsg?.runId, "EXECUTE_PACK 必须带 runId");

  cancelBtn.click();
  await settle();
  const cancelMsg = sent.find((m) => m?.type === "CANCEL_PACK");
  assert.ok(cancelMsg, "点击取消必须发 CANCEL_PACK");
  assert.equal(cancelMsg.runId, execMsg.runId, "取消消息必须对应同一次执行");

  const status = doc.getElementById("status");
  assert.match(status.textContent || "", /执行失败/, "取消后状态栏必须显示失败");
  assert.match(status.textContent || "", /取消/, "失败原因要说清是取消");
  assert.ok(status.classList.contains("error"));
  assert.equal(runBtn.disabled, false, "结束后运行按钮恢复可点");
  assert.equal(cancelBtn.hidden, true, "结束后取消按钮收起");
});
