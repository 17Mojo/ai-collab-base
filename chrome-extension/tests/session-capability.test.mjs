/**
 * 第七条阻塞缺陷：会话能力矩阵 + 不支持站点的显式警告 + already-empty 的 verified:false
 *
 * 守护四件事：
 *   1. 能力矩阵是单一事实源，覆盖全部生产适配器；Duck.ai 按现状标「不支持新建会话」；
 *   2. 不支持新建会话的站点声明 fresh_session 时：执行回执与弹窗都给出显式警告
 *      （讲清 strict 非空失败 / prefer 沿用旧会话），但不改变原本的成功/失败结论；
 *   3. 空会话 strict 以 already-empty 推定通过时：回执与界面明确标出
 *      「未验证真实重置（verified:false）」；
 *   4. 内容脚本 NEW_SESSION 在成功与失败两条路径都把平台/能力声明带回后台。
 *
 * 用法：node --test tests/session-capability.test.mjs
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

import {
  SESSION_CAPABILITIES,
  UNKNOWN_SESSION_CAPABILITY,
  getSessionCapability,
  describeFreshSessionLimitation,
} from "../src/platforms/session-capabilities.js";
import GeminiAdapter from "../src/platforms/gemini-adapter.js";
import DuckAdapter from "../src/platforms/duck-adapter.js";
import QianwenAdapter from "../src/platforms/qianwen-adapter.js";
import ChatGLMAdapter from "../src/platforms/chatglm-adapter.js";
import KimiAdapter from "../src/platforms/kimi-adapter.js";
import YiyanAdapter from "../src/platforms/yiyan-adapter.js";
import YuanbaoAdapter from "../src/platforms/yuanbao-adapter.js";
import LongCatAdapter from "../src/platforms/longcat-adapter.js";
import DeepSeekAdapter from "../src/platforms/deepseek-adapter.js";
import StepFunAdapter from "../src/platforms/stepfun-adapter.js";
import { handleNewSession } from "../src/content/new-session-control.js";
import {
  findVisibleElement,
  findElements,
  isElementRendered,
} from "../src/platforms/adapter-utils.js";
import { loadServiceWorker, ECHO_CONTENT } from "./helpers/service-worker-harness.mjs";
import { loadPopupScripts } from "./helpers/popup-harness.mjs";

const ADAPTERS = [
  ["gemini.google.com", GeminiAdapter],
  ["duck.ai", DuckAdapter],
  ["qianwen.com", QianwenAdapter],
  ["chatglm.cn", ChatGLMAdapter],
  ["kimi.com", KimiAdapter],
  ["yiyan.baidu.com", YiyanAdapter],
  ["yuanbao.tencent.com", YuanbaoAdapter],
  ["longcat.chat", LongCatAdapter],
  ["chat.deepseek.com", DeepSeekAdapter],
  ["studio.stepfun.com", StepFunAdapter],
];

// ─────────────────────────────────────────────────────────────────────
// 一、能力矩阵（单一事实源）
// ─────────────────────────────────────────────────────────────────────

test("★ 会话能力矩阵覆盖全部生产适配器，字段齐全；Duck 按现状标不支持新建会话", () => {
  assert.equal(
    Object.keys(SESSION_CAPABILITIES).length,
    ADAPTERS.length,
    "矩阵条目数必须与生产适配器数量一致",
  );

  for (const [id, AdapterCtor] of ADAPTERS) {
    const adapter = new AdapterCtor();
    assert.equal(adapter.platformId, id, `适配器 platformId 应为 ${id}`);

    const capability = SESSION_CAPABILITIES[id];
    assert.ok(capability, `会话能力矩阵缺少平台 ${id}`);
    assert.equal(capability.platformId, id);
    assert.equal(typeof capability.label, "string");
    assert.ok(capability.label.length > 0);
    for (const field of [
      "supportsNewSession",
      "canReadSessionId",
      "canReadSessionUrl",
      "canVerifyReset",
    ]) {
      assert.equal(
        typeof capability[field],
        "boolean",
        `${id}.${field} 必须是布尔（如实声明，不许留空）`,
      );
    }
    assert.ok(
      typeof capability.evidence === "string" && capability.evidence.length > 0,
      `${id} 必须写明依据，方便核对「凭什么这么标」`,
    );
    // 适配器实例直接暴露同一张矩阵里的对象（不是另抄一份）
    assert.equal(adapter.sessionCapability, capability);
    assert.equal(adapter.getSessionCapability(), capability);
  }

  const duck = SESSION_CAPABILITIES["duck.ai"];
  assert.equal(duck.supportsNewSession, false, "Duck 现状无法新建会话，必须如实标 false");
  assert.match(duck.evidence, /新聊天记录|未验证/);
  assert.equal(duck.canReadSessionId, true, "Duck 会话地址带 chatID，可读会话 ID");
  assert.equal(duck.canReadSessionUrl, true);

  assert.equal(
    SESSION_CAPABILITIES["gemini.google.com"].supportsNewSession,
    false,
    "Gemini 未声明任何新会话入口，也必须如实标 false",
  );
  assert.equal(SESSION_CAPABILITIES["chatglm.cn"].supportsNewSession, true);
});

test("能力矩阵可按 hostname 别名 / URL 解析，未知站点保守降级", () => {
  assert.equal(
    getSessionCapability("https://www.kimi.com/chat/abc"),
    SESSION_CAPABILITIES["kimi.com"],
  );
  assert.equal(getSessionCapability("kimi.moonshot.cn"), SESSION_CAPABILITIES["kimi.com"]);
  assert.equal(
    getSessionCapability("https://wenxin.baidu.com/search/1"),
    SESSION_CAPABILITIES["yiyan.baidu.com"],
  );
  assert.equal(getSessionCapability("https://longcat.ai/c/x"), SESSION_CAPABILITIES["longcat.chat"]);
  assert.equal(getSessionCapability("tongyi.aliyun.com"), SESSION_CAPABILITIES["qianwen.com"]);
  assert.equal(getSessionCapability("https://unknown.example/"), UNKNOWN_SESSION_CAPABILITY);
  assert.equal(UNKNOWN_SESSION_CAPABILITY.supportsNewSession, false);
});

test("不支持新建会话的说明同时讲清 strict / prefer 两种后果", () => {
  const text = describeFreshSessionLimitation(SESSION_CAPABILITIES["duck.ai"]);
  assert.match(text, /Duck\.ai/);
  assert.match(text, /无法新建会话/);
  assert.match(text, /strict/);
  assert.match(text, /非空会话/);
  assert.match(text, /prefer/);
  assert.match(text, /旧会话/);
});

// ─────────────────────────────────────────────────────────────────────
// 二、handleNewSession 的 verified 与能力声明
// ─────────────────────────────────────────────────────────────────────

/**
 * @param {object} [opts]
 * @param {number} [opts.messages]
 * @param {boolean} [opts.composer]
 * @param {boolean} [opts.withControl]
 * @param {string|null} [opts.platformId]
 */
function makeSite({ messages = 3, composer = true, withControl = true, platformId = null } = {}) {
  const bodies = Array.from({ length: messages }, (_, i) => `<div class="msg">消息 ${i}</div>`).join("");
  const dom = new JSDOM(
    `<!doctype html><html><body>
      ${withControl ? '<button aria-label="新对话"></button>' : ""}
      ${composer ? '<textarea class="composer"></textarea>' : ""}
      <div id="thread">${bodies}</div>
    </body></html>`,
    { pretendToBeVisual: true },
  );
  global.window = dom.window;
  global.document = dom.window.document;
  const doc = dom.window.document;
  const deps = {
    document: doc,
    config: {
      messageList: [".msg"],
      chatInput: ["textarea.composer"],
      newChat: ['button[aria-label="新对话"]'],
    },
    findVisibleElement,
    isElementRendered,
    findElements,
    resetTimeout: 400,
    ...(platformId ? { platformId } : {}),
  };
  const wireReset = () => {
    doc.querySelector('button[aria-label="新对话"]')?.addEventListener("click", () => {
      doc.querySelectorAll(".msg").forEach((node) => node.remove());
    });
  };
  return { deps, wireReset };
}

test("点击确认重置 ⇒ verified:true，并带回平台能力声明", async () => {
  const { deps, wireReset } = makeSite({ messages: 5, platformId: "chatglm.cn" });
  wireReset();

  const result = await handleNewSession(deps);
  assert.equal(result.available, true);
  assert.equal(result.verified, true, "消息数下降确认了重置，应标 verified:true");
  assert.equal(result.strategy, "adapter-selector");
  assert.equal(result.platformId, "chatglm.cn");
  assert.equal(result.capability.supportsNewSession, true);
});

test("空会话 already-empty ⇒ verified:false，并带回 Duck 不支持新建会话的声明", async () => {
  const { deps } = makeSite({ messages: 0, withControl: false, platformId: "duck.ai" });
  const result = await handleNewSession(deps);

  assert.equal(result.available, true);
  assert.equal(result.strategy, "already-empty");
  assert.equal(result.verified, false, "already-empty 是推定，必须 verified:false");
  assert.equal(result.platformId, "duck.ai");
  assert.equal(result.capability.supportsNewSession, false);
});

test("找不到入口 ⇒ prefer 返回 verified:false，strict 抛错也带 verified/capability", async () => {
  const preferSite = makeSite({ messages: 4, withControl: false, platformId: "duck.ai" });
  const preferred = await handleNewSession(preferSite.deps);
  assert.equal(preferred.available, false);
  assert.equal(preferred.verified, false);
  assert.equal(preferred.strategy, "none");
  assert.equal(preferred.capability.supportsNewSession, false);

  const strictSite = makeSite({ messages: 4, withControl: false, platformId: "duck.ai" });
  await assert.rejects(
    () => handleNewSession({ ...strictSite.deps, strict: true }),
    (error) => {
      assert.equal(error.code, "NEW_SESSION_CONTROL_NOT_FOUND");
      assert.equal(error.verified, false);
      assert.equal(error.platformId, "duck.ai");
      assert.equal(error.capability.supportsNewSession, false);
      return true;
    },
  );
});

// ─────────────────────────────────────────────────────────────────────
// 三、内容脚本 NEW_SESSION：成功/失败信封都带回平台与能力
// ─────────────────────────────────────────────────────────────────────

let contentScriptImportCounter = 0;

async function loadDuckContentScript(html) {
  const dom = new JSDOM(html, { url: "https://duck.ai/", pretendToBeVisual: true });
  const listeners = [];
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.location = dom.window.location;
  globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
  globalThis.chrome = {
    runtime: {
      sendMessage: async (msg) =>
        msg?.type === "GET_ADAPTER" ? { adapterId: "duck.ai" } : undefined,
      onMessage: { addListener: (fn) => listeners.push(fn) },
    },
  };
  dom.window.document.execCommand = () => true;
  globalThis.Event = dom.window.Event;
  globalThis.KeyboardEvent = dom.window.KeyboardEvent;
  globalThis.MouseEvent = dom.window.MouseEvent;
  globalThis.InputEvent = dom.window.InputEvent;

  contentScriptImportCounter += 1;
  await import(`../src/content/content-script.js?bust=${contentScriptImportCounter}`);
  await new Promise((resolve) => setTimeout(resolve, 0));
  return listeners;
}

function askListener(listener, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${message.type} 没有响应`)), 4000);
    listener(message, {}, (reply) => {
      clearTimeout(timer);
      resolve(reply);
    });
  });
}

test("内容脚本 NEW_SESSION：Duck 空会话成功回执带 verified:false 与能力声明", async () => {
  const listeners = await loadDuckContentScript(
    '<!doctype html><html><body><textarea name="user-prompt"></textarea></body></html>',
  );
  assert.ok(listeners.length > 0, "内容脚本应注册 onMessage 监听器");

  const response = await askListener(listeners[0], { type: "NEW_SESSION", strict: false });
  assert.equal(response.success, true);
  assert.equal(response.result.available, true);
  assert.equal(response.result.strategy, "already-empty");
  assert.equal(response.result.verified, false);
  assert.equal(response.result.platformId, "duck.ai");
  assert.equal(response.result.capability.supportsNewSession, false);
});

test("内容脚本 NEW_SESSION：Duck 非空会话 strict 失败信封带平台与会话能力", async () => {
  const listeners = await loadDuckContentScript(
    `<!doctype html><html><body>
      <textarea name="user-prompt"></textarea>
      <div data-testid="user-message">hello</div><div>answer</div>
    </body></html>`,
  );

  const response = await askListener(listeners[0], { type: "NEW_SESSION", strict: true });
  assert.equal(response.success, false);
  assert.equal(response.code, "NEW_SESSION_CONTROL_NOT_FOUND");
  assert.equal(response.platformId, "duck.ai");
  assert.equal(response.sessionCapability.supportsNewSession, false);
});

// ─────────────────────────────────────────────────────────────────────
// 四、执行器回执：不支持站点警告与 already-empty verified:false
// ─────────────────────────────────────────────────────────────────────

function freshPack(packId, fresh) {
  return {
    metadata: { pack_id: packId, pack_name: "会话能力自检" },
    workflow: {
      steps: [
        {
          id: "step_ai",
          type: "ai",
          prompt_template: "你好",
          retries: 0,
          retry: false,
          ...(fresh ? { fresh_session: fresh } : {}),
        },
      ],
    },
  };
}

test("★★ 不支持新建会话的站点 prefer：仍成功发送（结论不变），回执带显式警告", async () => {
  const { send, tabMessages } = await loadServiceWorker(
    [freshPack("fresh-duck-prefer", "prefer")],
    {
      tabsSendMessageResponse: (_tabId, msg) => {
        if (msg.type === "NEW_SESSION") {
          return {
            success: true,
            result: {
              available: false,
              verified: false,
              strategy: "none",
              reason: "找不到「新对话」入口",
              messageCountBefore: 3,
              messageCountAfter: 3,
              durationMs: 4,
              // 只回 platformId，能力由执行器从单一矩阵补取
              platformId: "duck.ai",
            },
          };
        }
        return { success: true, result: { content: ECHO_CONTENT } };
      },
    },
  );

  const response = await send({
    type: "EXECUTE_PACK",
    packId: "fresh-duck-prefer",
    input: {},
    tabId: 42,
    runId: "run_duck_prefer",
  });

  assert.equal(response.success, true, `prefer 的结论不能变：${response.error}`);
  assert.deepEqual(
    tabMessages.map((item) => item.msg.type),
    ["NEW_SESSION", "SEND_TO_AI"],
  );

  const [reset] = response.result.sessionResets;
  assert.equal(reset.available, false);
  assert.equal(reset.verified, false);
  assert.equal(reset.capability.supportsNewSession, false, "能力声明要从矩阵补进回执");

  const warning = response.result.sessionWarnings.find(
    (item) => item.code === "FRESH_SESSION_SITE_UNSUPPORTED",
  );
  assert.ok(
    warning,
    `必须生成站点不支持警告，实际：${JSON.stringify(response.result.sessionWarnings)}`,
  );
  assert.match(warning.message, /Duck\.ai/);
  assert.match(warning.message, /无法新建会话/);
  assert.match(warning.message, /strict/);
  assert.match(warning.message, /非空会话/);
  assert.match(warning.message, /prefer/);
  assert.match(warning.message, /旧会话/);
});

test("★★ 不支持新建会话的站点 strict：仍按 strict 失败且不发提示词，失败回执带警告", async () => {
  const { send, tabMessages } = await loadServiceWorker(
    [freshPack("fresh-duck-strict", true)],
    {
      tabsSendMessageResponse: (_tabId, msg) => {
        if (msg.type === "NEW_SESSION") {
          return {
            success: false,
            error: "找不到「新对话」入口",
            code: "NEW_SESSION_CONTROL_NOT_FOUND",
            platformId: "duck.ai",
          };
        }
        return { success: true, result: { content: ECHO_CONTENT } };
      },
    },
  );

  const response = await send({
    type: "EXECUTE_PACK",
    packId: "fresh-duck-strict",
    input: {},
    tabId: 42,
    runId: "run_duck_strict",
  });

  assert.equal(response.success, false, "strict 仍必须失败，不能因为加了警告就放行");
  assert.equal(
    tabMessages.some((item) => item.msg.type === "SEND_TO_AI"),
    false,
    "strict 失败后一条提示词都不许发",
  );

  const [reset] = response.result.sessionResets;
  assert.ok(reset, "失败回执也要保留会话边界记录");
  assert.equal(reset.available, false);
  assert.equal(reset.verified, false);
  assert.equal(reset.capability.supportsNewSession, false);

  const warning = response.result.sessionWarnings.find(
    (item) => item.code === "FRESH_SESSION_SITE_UNSUPPORTED",
  );
  assert.ok(warning, `失败回执也必须带站点不支持警告：${JSON.stringify(response.result)}`);
  assert.match(warning.message, /无法新建会话/);
  assert.match(warning.message, /strict/);
  assert.match(warning.message, /prefer/);
  assert.match(warning.message, /旧会话/);
});

test("★★ already-empty strict 推定通过：结论不变，但回执标明未验证真实重置（verified:false）", async () => {
  const { send, tabMessages } = await loadServiceWorker(
    [freshPack("fresh-empty-strict", true)],
    {
      tabsSendMessageResponse: (_tabId, msg) => {
        if (msg.type === "NEW_SESSION") {
          return {
            success: true,
            result: {
              available: true,
              verified: false,
              strategy: "already-empty",
              messageCountBefore: 0,
              messageCountAfter: 0,
              durationMs: 2,
              platformId: "chatglm.cn",
            },
          };
        }
        return { success: true, result: { content: ECHO_CONTENT } };
      },
    },
  );

  const response = await send({
    type: "EXECUTE_PACK",
    packId: "fresh-empty-strict",
    input: {},
    tabId: 42,
    runId: "run_empty_strict",
  });

  assert.equal(response.success, true, `already-empty 的 strict 结论不能被改变：${response.error}`);
  assert.deepEqual(
    tabMessages.map((item) => item.msg.type),
    ["NEW_SESSION", "SEND_TO_AI"],
  );

  const [reset] = response.result.sessionResets;
  assert.equal(reset.available, true);
  assert.equal(reset.strategy, "already-empty");
  assert.equal(reset.verified, false, "回执必须显式标 verified:false");

  const warning = response.result.sessionWarnings.find(
    (item) => item.code === "FRESH_SESSION_UNVERIFIED",
  );
  assert.ok(
    warning,
    `必须生成未验证重置警告，实际：${JSON.stringify(response.result.sessionWarnings)}`,
  );
  assert.match(warning.message, /未验证真实重置/);
  assert.match(warning.message, /verified:false/);
  assert.match(warning.message, /already-empty/);
});

// ─────────────────────────────────────────────────────────────────────
// 五、弹窗界面：警告与 verified:false 必须可见
// ─────────────────────────────────────────────────────────────────────

/** 一个「必填 topic」的最小 Pack，够点出运行 */
const POPUP_PACK = {
  metadata: { pack_id: "session-warning-ui", pack_name: "会话警告界面自检" },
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

async function runPopupWith(execReply) {
  const dom = new JSDOM(
    readFileSync(new URL("../public/popup.html", import.meta.url), "utf-8"),
    { url: "https://localhost/", runScripts: "outside-only" },
  );
  const { window } = dom;
  window.Element.prototype.scrollIntoView = function scrollIntoView() {};

  window.chrome = {
    storage: { local: { get: async () => ({ packs: [POPUP_PACK] }) } },
    runtime: {
      lastError: null,
      sendMessage: async (msg) => {
        if (msg?.type === "GET_ALL_PACKS") return { packs: [POPUP_PACK] };
        if (msg?.type === "EXECUTE_PACK") return execReply;
        return { success: true };
      },
      getURL: (p) => `chrome-extension://fake-id/${p}`,
    },
    tabs: {
      query: async () => [{ id: 7 }],
      create: async () => ({ id: 8 }),
      sendMessage: async () => ({ success: true }),
    },
  };

  loadPopupScripts(window);
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));

  const doc = window.document;
  const radio = doc.querySelector(".pack-radio");
  assert.ok(radio, "前置条件：Pack 列表要渲染出来");
  radio.checked = true;
  radio.dispatchEvent(new window.Event("change", { bubbles: true }));
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));

  const topic = doc.querySelector('#pack-input-fields [data-field="topic"]');
  assert.ok(topic, "前置条件：选中 Pack 后要渲染出 topic 输入框");
  topic.value = "会话警告自检";

  doc.getElementById("run-pack-btn").click();
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));

  return { statusEl: doc.getElementById("status") };
}

const DUCK_WARNING = {
  code: "FRESH_SESSION_SITE_UNSUPPORTED",
  message:
    '步骤 step_ai：站点 Duck.ai 无法新建会话：fresh_session="strict" 会在非空会话失败，' +
    'fresh_session="prefer" 会沿用旧会话上下文（本次 fresh_session="prefer"）。',
};

test("★ 弹窗界面：不支持新建会话时状态栏显示显式警告（成功结论不变）", async () => {
  const { statusEl } = await runPopupWith({
    success: true,
    result: { output: {}, steps: [], sessionWarnings: [DUCK_WARNING] },
  });

  assert.ok(statusEl.classList.contains("success"), "警告不能把成功结论改成失败");
  assert.match(statusEl.textContent, /执行成功/);
  assert.match(statusEl.textContent, /Duck\.ai/);
  assert.match(statusEl.textContent, /无法新建会话/);
  assert.match(statusEl.textContent, /strict/);
  assert.match(statusEl.textContent, /prefer/);
  assert.match(statusEl.textContent, /旧会话/);
});

test("★ 弹窗界面：strict 失败时状态栏在失败文案后同时显示会话警告", async () => {
  const { statusEl } = await runPopupWith({
    success: false,
    error: "Step step_ai failed: 开新会话失败",
    result: { steps: [], sessionWarnings: [DUCK_WARNING] },
  });

  assert.ok(statusEl.classList.contains("error"));
  assert.match(statusEl.textContent, /执行失败/);
  assert.match(statusEl.textContent, /无法新建会话/);
  assert.match(statusEl.textContent, /strict/);
  assert.match(statusEl.textContent, /prefer/);
});

test("★ 弹窗界面：already-empty 推定通过时必须显示「未验证真实重置（verified:false）」", async () => {
  const { statusEl } = await runPopupWith({
    success: true,
    result: {
      output: {},
      steps: [],
      sessionWarnings: [
        {
          code: "FRESH_SESSION_UNVERIFIED",
          message:
            '步骤 step_ai 以「already-empty」推定通过，但未验证真实重置（verified:false）——' +
            "这是推定，不是已确认的全新会话。",
        },
      ],
    },
  });

  assert.ok(statusEl.classList.contains("success"));
  assert.match(statusEl.textContent, /未验证真实重置/);
  assert.match(statusEl.textContent, /verified:false/);
  assert.match(statusEl.textContent, /already-empty/);
});
