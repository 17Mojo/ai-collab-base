/**
 * MultiPlatformExecutor 接线后的行为测试
 *
 * 静态绊线只证明「入口在」，这份测试证明「入口调得动」：
 *   - 冻结站标签页即使开着，也不进多平台目标；
 *   - 并发走生产 SEND_TO_AI，不是已证伪的 INJECT_TEXT + GET_LATEST_RESPONSE；
 *   - 真实回复原样进 real_responses；
 *   - 零真实回复时拒绝回落 mock 共识。
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import MultiPlatformExecutor from "../src/background/multi-platform-executor.js";
import { MULTI_PLATFORM_TARGETS } from "../src/background/multi-platform-targets.js";

const CONTENT = "这是一个足够长的真实回复，用来通过最小长度门槛并验证并发收集路径。";

/**
 * 装一份最小 chrome mock；返回卸载函数，避免污染别的测试文件。
 * @param {Array<object>} tabs
 * @param {Array<object>} sent
 */
function installChrome(tabs, sent) {
  const prev = Object.prototype.hasOwnProperty.call(globalThis, "chrome")
    ? globalThis.chrome
    : undefined;
  const had = Object.prototype.hasOwnProperty.call(globalThis, "chrome");
  globalThis.chrome = {
    tabs: {
      async query() {
        return tabs;
      },
      async sendMessage(tabId, message) {
        sent.push({ tabId, message });
        if (message.type !== "SEND_TO_AI") {
          throw new Error(`意外的消息类型: ${message.type}`);
        }
        return {
          success: true,
          result: {
            content: `${CONTENT}（tab ${tabId}）`,
            messageCount: 2,
            duration: 1234,
          },
        };
      },
    },
  };
  return () => {
    if (had) globalThis.chrome = prev;
    else delete globalThis.chrome;
  };
}

/** 造 resolved adapters（与 service-worker 的 resolvePlatformAdapters 同形状）。 */
function resolvedAdapters() {
  const out = {};
  for (const target of MULTI_PLATFORM_TARGETS.slice(0, 3)) {
    out[target.id] = {
      adapter: { platformId: target.id },
      hostnames: [...target.hostnames],
      name: target.name,
      url: target.url,
    };
  }
  return out;
}

function backendRecorder({ failNoResponse = false } = {}) {
  const calls = { consensus: [], soul: [] };
  return {
    calls,
    client: {
      async generateConsensus(topic, options) {
        calls.consensus.push({ topic, options });
        return {
          consensus: "这是后端基于真实回复提取的共识文本，长度足够用于下一步风格注入。",
          mode: "real_chrome",
        };
      },
      async injectSoul(consensus, profile) {
        calls.soul.push({ consensus, profile });
        if (failNoResponse) throw new Error("不该走到这里");
        return { personalized_content: "风格化后的最终文章正文。" };
      },
    },
  };
}

test("只对活跃标签页并发 SEND_TO_AI，并把真实回复送进共识与风格注入", async () => {
  const tabs = [
    { id: 11, url: "https://yuanbao.tencent.com/chat/" },
    { id: 22, url: "https://chatglm.cn/" },
    { id: 33, url: "https://yiyan.baidu.com/" },
    { id: 99, url: "https://studio.stepfun.com/" },
    { id: 88, url: "https://chat.deepseek.com/" },
  ];
  const sent = [];
  const restore = installChrome(tabs, sent);
  const { calls, client } = backendRecorder();

  try {
    const executor = new MultiPlatformExecutor(resolvedAdapters(), client);
    const result = await executor.executeFullWorkflow("AI 智能体到底是什么", {
      soulProfile: "dongyuhui",
    });

    assert.equal(result.workflow, "complete");
    assert.equal(result.realResponseCount, 3);
    assert.equal(result.failedPlatformCount, 0);
    assert.deepEqual(
      result.platformExecution.aiResponses.map((r) => r.platform).sort(),
      ["chatglm", "yiyan", "yuanbao"],
    );
    assert.ok(
      result.platformExecution.aiResponses.every((r) => r.content.includes(CONTENT)),
      "内容必须来自 SEND_TO_AI 的真实回执",
    );

    assert.equal(sent.length, 3, "冻结站和未勾选的活跃站都不该收到消息");
    assert.ok(sent.every((s) => s.message.type === "SEND_TO_AI"));
    assert.equal(calls.consensus.length, 1);
    assert.equal(calls.consensus[0].options.real_responses.length, 3);
    assert.equal(calls.soul[0].profile, "dongyuhui");
    assert.equal(result.finalOutput, "风格化后的最终文章正文。");
  } finally {
    restore();
  }
});

test("零真实回复时直接失败，禁止回落到 mock 共识", async () => {
  const tabs = [{ id: 11, url: "https://yuanbao.tencent.com/chat/" }];
  const sent = [];
  const restore = installChrome(tabs, sent);
  const { calls, client } = backendRecorder({ failNoResponse: true });
  // 让 SEND_TO_AI 返回空回复，执行器必须拦住，不许拿空内容去合成共识。
  globalThis.chrome.tabs.sendMessage = async () => ({ success: true, result: { content: "" } });

  try {
    const executor = new MultiPlatformExecutor(resolvedAdapters(), client);
    await assert.rejects(
      executor.executeFullWorkflow("任何主题"),
      /拒绝回落到 mock 共识/,
    );
    assert.equal(calls.consensus.length, 0);
    assert.equal(calls.soul.length, 0);
  } finally {
    restore();
  }
});
