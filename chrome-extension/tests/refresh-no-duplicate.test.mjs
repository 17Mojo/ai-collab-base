/**
 * 运行中刷新页面不许重复发送（2026-12-18 能力边界实测阻塞缺陷）
 *
 * 缺陷现场（匿名 Duck.ai，capability-probe-2026-12-18/logs/probe-refresh-detail.json）：
 *   1. Pack 执行到等待回复时刷新页面；
 *   2. `chrome.tabs.sendMessage` 以「message channel closed before a response
 *      was received」拒绝；
 *   3. 执行器把它当普通错误走 RETRY ⇒ 在刷新后的页面里把同一句提示词再发一次；
 *   4. 会话里出现 2 条相同提问（第 1 条无回复），弹窗仍显示「执行成功」。
 *
 * 本文件钉三层修法：
 *   - 后台：导航打断错误不可重试（SEND_TO_AI / WAIT_FOR_RESPONSE 两条路径）；
 *   - 内容脚本：按 sendId 写 sessionStorage 发送日志，刷新后同一步拒绝重发；
 *   - 内容脚本：页面里同一提示词出现多余用户消息 ⇒ 判失败，不再报成功。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { loadServiceWorker, ECHO_CONTENT } from "./helpers/service-worker-harness.mjs";
import {
  FAILURE_STRATEGY,
  DUPLICATE_SEND_DETECTED_CODE,
  PAGE_NAVIGATED_DURING_SEND_CODE,
  SEND_ALREADY_ISSUED_CODE,
  failureStrategy,
  isNavigationInterruptedSendError,
} from "../src/utils/retry-policy.js";
import {
  SEND_JOURNAL_KEY,
  SEND_JOURNAL_STATES,
  isSendAlreadyIssued,
  promptFingerprint,
  readSendJournal,
  writeSendJournal,
} from "../src/content/send-journal.js";

/** 真机捕获的 Chrome 原文（2026-12-18 Duck.ai 刷新实测，见 logs/old-refresh.json） */
const NAV_INTERRUPTED_MESSAGE =
  "A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received";

const AI_PACK = {
  metadata: { pack_id: "refresh-no-dup", pack_name: "刷新不重发" },
  workflow: {
    steps: [{ id: "step_ai", type: "ai", prompt_template: "你好", retries: 3 }],
  },
};

const countType = (messages, type) =>
  messages.filter((m) => m.msg?.type === type).length;

// ─────────────────────────────────────────────────────────────────────
// A. 语义分流：导航打断必须不可重试
// ─────────────────────────────────────────────────────────────────────

test("真机原文被识别为「导航打断发送」，Receiving end does not exist 不算", () => {
  assert.equal(isNavigationInterruptedSendError(NAV_INTERRUPTED_MESSAGE), true);
  assert.equal(
    isNavigationInterruptedSendError("The message port closed before a response was received."),
    true,
  );
  assert.equal(
    isNavigationInterruptedSendError(
      "Could not establish connection. Receiving end does not exist.",
    ),
    false,
    "内容脚本没注入仍走原有可重试路径（刷新一次页面再跑）",
  );
});

test("三个新错误码都判 FAIL（不重试 = 不会在会话里留下重复提问）", () => {
  for (const code of [
    PAGE_NAVIGATED_DURING_SEND_CODE,
    SEND_ALREADY_ISSUED_CODE,
    DUPLICATE_SEND_DETECTED_CODE,
  ]) {
    assert.equal(
      failureStrategy({ code }),
      FAILURE_STRATEGY.FAIL,
      `${code} 必须归 FAIL，归 RETRY 就会重发`,
    );
  }
});

// ─────────────────────────────────────────────────────────────────────
// B. 后台行为：刷新打断后 SEND_TO_AI 只出现 1 次且执行失败
// ─────────────────────────────────────────────────────────────────────

test("★ 发送期间页面刷新：SEND_TO_AI 只发 1 次，Pack 判失败而不是成功", async () => {
  const { send, tabMessages } = await loadServiceWorker([AI_PACK], {
    tabsSendMessageResponse: (_tabId, msg) => {
      if (msg.type === "SEND_TO_AI") throw new Error(NAV_INTERRUPTED_MESSAGE);
      return { success: true, result: { content: ECHO_CONTENT } };
    },
  });

  const response = await send({
    type: "EXECUTE_PACK",
    packId: "refresh-no-dup",
    input: {},
    tabId: 42,
  });

  assert.equal(response?.success, false, "刷新打断必须判失败，不能报成功");
  assert.equal(
    countType(tabMessages, "SEND_TO_AI"),
    1,
    `刷新后不许重发，实际 SEND_TO_AI 发了 ${countType(tabMessages, "SEND_TO_AI")} 次`,
  );
  const message = response?.result?.errors?.[0]?.message || response?.error || "";
  assert.match(message, /刷新|跳转/, `失败文案要说清是刷新/跳转：${message}`);
  assert.match(message, /不重试|判为失败/, `要说明为什么停下：${message}`);

  const step = response?.result?.steps?.find((s) => s.id === "step_ai");
  assert.equal(step?.diag?.stage, "tabs.sendMessage");
  assert.equal(step?.diag?.tabId, 42);
  assert.match(String(step?.diag?.raw), /message channel closed/);
});

test("★ 续等期间页面刷新：SEND_TO_AI 仍只 1 次，续等失败不回到重发", async () => {
  const { send, tabMessages } = await loadServiceWorker([AI_PACK], {
    tabsSendMessageResponse: (_tabId, msg) => {
      if (msg.type === "SEND_TO_AI") {
        return {
          success: false,
          error: "Response timeout",
          code: "RESPONSE_TIMEOUT",
          baselineCount: 4,
        };
      }
      if (msg.type === "WAIT_FOR_RESPONSE") throw new Error(NAV_INTERRUPTED_MESSAGE);
      return { success: true, result: { content: ECHO_CONTENT } };
    },
  });

  const response = await send({
    type: "EXECUTE_PACK",
    packId: "refresh-no-dup",
    input: {},
    tabId: 42,
  });

  assert.equal(response?.success, false, "刷新打断续等必须判失败");
  assert.equal(countType(tabMessages, "SEND_TO_AI"), 1, "续等被打断后绝不能重发提示词");
  assert.equal(countType(tabMessages, "WAIT_FOR_RESPONSE"), 1);
  const message = response?.result?.errors?.[0]?.message || response?.error || "";
  assert.match(message, /刷新|跳转/);
});

test("Receiving end does not exist 仍然可重试（不误伤原路径）", async () => {
  let attempts = 0;
  const { send, tabMessages } = await loadServiceWorker([AI_PACK], {
    tabsSendMessageResponse: (_tabId, msg) => {
      if (msg.type === "SEND_TO_AI") {
        attempts += 1;
        if (attempts === 1) {
          throw new Error("Could not establish connection. Receiving end does not exist.");
        }
        return { success: true, result: { content: ECHO_CONTENT, baselineCount: 1 } };
      }
      return { success: true, result: { content: ECHO_CONTENT } };
    },
  });

  const response = await send({
    type: "EXECUTE_PACK",
    packId: "refresh-no-dup",
    input: {},
    tabId: 42,
  });

  assert.equal(response?.success, true, "没注入的场景重试成功，不应被本次修法误杀");
  assert.equal(countType(tabMessages, "SEND_TO_AI"), 2);
});

test("内容脚本回 SEND_ALREADY_ISSUED / DUPLICATE 信封 ⇒ 不再重试且 Pack 失败", async () => {
  for (const code of [SEND_ALREADY_ISSUED_CODE, DUPLICATE_SEND_DETECTED_CODE]) {
    const { send, tabMessages } = await loadServiceWorker([AI_PACK], {
      tabsSendMessageResponse: (_tabId, msg) => {
        if (msg.type === "SEND_TO_AI") {
          return { success: false, error: "拒绝重发/重复发送", code };
        }
        return { success: true, result: { content: ECHO_CONTENT } };
      },
    });
    const response = await send({
      type: "EXECUTE_PACK",
      packId: "refresh-no-dup",
      input: {},
      tabId: 42,
    });
    assert.equal(response?.success, false, `${code} 必须让 Pack 失败`);
    assert.equal(
      countType(tabMessages, "SEND_TO_AI"),
      1,
      `${code} 不可重试，实际 SEND_TO_AI ${countType(tabMessages, "SEND_TO_AI")} 次`,
    );
  }
});

// ─────────────────────────────────────────────────────────────────────
// C. 发送日志纯函数
// ─────────────────────────────────────────────────────────────────────

test("发送日志：同 sendId 的 issued/done 才拒绝重发，preparing 允许", () => {
  assert.equal(isSendAlreadyIssued({ sendId: "a", state: "issued" }, "a"), true);
  assert.equal(isSendAlreadyIssued({ sendId: "a", state: "done" }, "a"), true);
  assert.equal(isSendAlreadyIssued({ sendId: "a", state: "preparing" }, "a"), false);
  assert.equal(isSendAlreadyIssued({ sendId: "b", state: "issued" }, "a"), false);
  assert.equal(isSendAlreadyIssued(null, "a"), false);
});

test("发送日志：sessionStorage 读写往返；提示词指纹忽略空白差异", () => {
  const dom = new JSDOM("<!doctype html><body></body>", { url: "https://duck.ai/" });
  const storage = dom.window.sessionStorage;
  writeSendJournal(storage, { sendId: "exec1:step1", state: SEND_JOURNAL_STATES.ISSUED });
  assert.equal(readSendJournal(storage).sendId, "exec1:step1");
  assert.equal(promptFingerprint("你好  世界"), promptFingerprint("你好\n世界"));
  assert.notEqual(promptFingerprint("你好"), promptFingerprint("你好啊"));
});

// ─────────────────────────────────────────────────────────────────────
// D. 内容脚本（真生产模块跑 jsdom）
// ─────────────────────────────────────────────────────────────────────

let importCounter = 0;

function duckDom(session = null) {
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <textarea name="user-prompt"></textarea>
      <button type="submit" aria-label="发送"></button>
      <main id="chat"></main>
    </body></html>`,
    { url: "https://duck.ai/", pretendToBeVisual: true },
  );
  if (session) {
    for (const [k, v] of session) dom.window.sessionStorage.setItem(k, v);
  }
  return dom;
}

async function loadDuckContentScript(dom) {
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

  importCounter += 1;
  await import(`../src/content/content-script.js?bust=${importCounter}`);
  await new Promise((r) => setTimeout(r, 0));
  return listeners;
}

function sendToAI(listener, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("SEND_TO_AI 没有响应")), 8000);
    listener(message, {}, (r) => {
      clearTimeout(timer);
      resolve(r);
    });
  });
}

test("★ 内容脚本：刷新后（sessionStorage 仍在）同一 sendId 再次到达 ⇒ 拒绝重发", async () => {
  const PROMPT = "请写一段介绍苏州园林的短文。";
  const dom1 = duckDom();
  const listeners1 = await loadDuckContentScript(dom1);
  const button1 = dom1.window.document.querySelector("button[type='submit']");
  let clicks1 = 0;
  button1.addEventListener("click", () => {
    clicks1 += 1;
  });

  const first = await sendToAI(listeners1[0], {
    type: "SEND_TO_AI",
    prompt: PROMPT,
    config: { timeout: 200 },
    sendId: "exec_refresh:s_refresh",
  });
  assert.equal(first?.success, false, "首次等不到回复会失败，但发送动作已经发生");
  assert.equal(clicks1, 1, "首次必须真的点了发送");

  const journalRaw = dom1.window.sessionStorage.getItem(SEND_JOURNAL_KEY);
  assert.ok(journalRaw, "发送后必须有跨刷新日志");
  const journal = JSON.parse(journalRaw);
  assert.equal(journal.state, SEND_JOURNAL_STATES.ISSUED);
  assert.equal(journal.sendId, "exec_refresh:s_refresh");

  // 模拟刷新：新文档 + 同一标签页的 sessionStorage 内容
  const dom2 = duckDom([[SEND_JOURNAL_KEY, journalRaw]]);
  const listeners2 = await loadDuckContentScript(dom2);
  const button2 = dom2.window.document.querySelector("button[type='submit']");
  let clicks2 = 0;
  button2.addEventListener("click", () => {
    clicks2 += 1;
  });

  const second = await sendToAI(listeners2[0], {
    type: "SEND_TO_AI",
    prompt: PROMPT,
    config: { timeout: 5000 },
    sendId: "exec_refresh:s_refresh",
  });

  assert.equal(second?.success, false, "刷新后同一 sendId 不许再发，必须失败");
  assert.equal(second?.code, SEND_ALREADY_ISSUED_CODE);
  assert.equal(clicks2, 0, "第二次绝不能点发送（否则会话里就是 2 条重复提问）");
  assert.equal(
    dom2.window.document.querySelector("textarea[name='user-prompt']").value,
    "",
    "连提示词都不应再注入",
  );
});

test("★ 内容脚本：页面里出现 2 条同提示词用户消息 ⇒ 判 DUPLICATE_SEND_DETECTED 失败", async () => {
  const PROMPT = "请只回复：REFRESH-DUP-TEST-1";
  const dom = duckDom();
  const listeners = await loadDuckContentScript(dom);
  const doc = dom.window.document;
  const chat = doc.getElementById("chat");
  const button = doc.querySelector("button[type='submit']");

  button.addEventListener("click", () => {
    setTimeout(() => {
      chat.insertAdjacentHTML(
        "beforeend",
        `<div data-testid="user-message">你说\n\n${PROMPT}</div>` +
          `<div data-testid="user-message">你说\n\n${PROMPT}</div>` +
          `<div class="whitespace-normal">重复发送测试回复正文</div>`,
      );
    }, 50);
  });

  const response = await sendToAI(listeners[0], {
    type: "SEND_TO_AI",
    prompt: PROMPT,
    config: { timeout: 5000 },
    sendId: "exec_dup:s1",
  });

  assert.equal(response?.success, false, "重复发送必须判失败而不是成功");
  assert.equal(response?.code, DUPLICATE_SEND_DETECTED_CODE);
  assert.match(response?.error || "", /重复发送/);
});

test("守卫：内容脚本仍需保留 sendId 透传与跨刷新日志接线", () => {
  const src = readFileSync(
    fileURLToPath(new URL("../src/content/content-script.js", import.meta.url)),
    "utf-8",
  );
  assert.match(src, /\{ sendId: message\.sendId \}/, "SEND_TO_AI 必须把 sendId 透传给内容脚本");
  assert.match(src, /isSendAlreadyIssued\(prior, sendId\)/, "发送前必须先查发送日志");
  assert.match(src, /SEND_JOURNAL_STATES\.ISSUED/, "点击前必须把日志写成 issued");
  assert.match(src, /countPromptEchoes\(duplicateGuard\.prompt\)/, "等待期要检测重复用户消息");
});
