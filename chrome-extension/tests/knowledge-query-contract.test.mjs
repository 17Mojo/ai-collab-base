/**
 * NotebookLM 知识查询：不许用编造的原文冒充知识（台账 N206 第 2 条）
 *
 * ## 这个文件补的是什么
 *
 * N205 修掉的是「Studio 产物假成功」：绿勾 + 零产物。同一类病还有第二个出口，
 * 只是它更隐蔽 —— **知识查询会返回一份写死的文本**：
 *
 * | 层 | 旧行为 |
 * |---|---|
 * | `local-backend/app/api/notebooklm.py::query_notebooklm` | 每一条失败分支都 `return get_mock_knowledge(query)`：一张「小红书创作原则 / 图片格式 / 避坑指南」表，按 topic 关键字匹配，匹配不上就返回「创作原则」 |
 * | `notebooklm-packexecutor-bridge.js::_queryKnowledge` | 走到末尾时 `if (fallbackToMock) return this._getMockKnowledge(...)`，同一份表 |
 * | 同上 `_queryViaBackendAPI` | 返回对象写死 `mode: 'real'`，后端自述 `mode:"mock"` 被洗掉 |
 *
 * 后果不是「没查到」，而是「查到了一段假的」：`_enhancePrompt` 只判
 * `knowledgeContext` 是否非空，非空就拼进 prompt 的「参考知识（必须遵循）」段。
 * 模型于是照着一段与当前笔记本无关的硬编码文本创作，**产出看着有依据**。
 * 这比没有知识更坏：没有知识时 prompt 只是缺一块；有假知识时它会照着写。
 *
 * 所以这里验的是**「拿不到就说拿不到」**，而不是「拿到的东西质量如何」。
 *
 * @file
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  NotebookLMPackExecutorBridge,
} from "../src/background/notebooklm-packexecutor-bridge.js";

/* ─────────────────────────────────────────────────────────────
 * 工具
 * ───────────────────────────────────────────────────────────── */

/**
 * 把 global.fetch 换成可控桩。
 *
 * handler 返回 `Error` 表示网络层抛错；返回对象表示 HTTP 响应，
 * `__status` 指定状态码（默认 200），`body` 是 JSON 体（缺省时用对象本身）。
 *
 * @param {(url: string, init: object) => object|Error} handler
 * @returns {{ calls: string[], restore: () => void }}
 */
function stubFetch(handler) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push(String(url));
    const out = handler(String(url), init);
    if (out instanceof Error) throw out;
    const status = out.__status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => out.body ?? out,
    };
  };
  return {
    calls,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

/** 吞掉这几条路径有意打的 warn/error，别糊满测试输出。 */
function muteLogger() {
  const { warn, error, log } = console;
  console.warn = () => {};
  console.error = () => {};
  console.log = () => {};
  return () => {
    console.warn = warn;
    console.error = error;
    console.log = log;
  };
}

/** 造一个只提供 `_queryKnowledge` 所需配置的桥接实例。 */
function makeBridge(overrides = {}) {
  const bridge = new NotebookLMPackExecutorBridge({
    notebooklmConfig: {
      notebookId: "d2b04caa-257a-4aad-82b0-f58c28e0dad5",
      backendUrl: "http://127.0.0.1:18080",
      fallbackToMock: true,
      ...overrides,
    },
  });
  bridge._logger = { log() {}, warn() {}, error() {} };
  return bridge;
}

/* ─────────────────────────────────────────────────────────────
 * Q. 失败必须说「没查到」，不许编
 * ───────────────────────────────────────────────────────────── */

test("N206-Q1：后端说查不到 ⇒ 原样上递，不回落写死的知识", async () => {
  const muted = muteLogger();
  const f = stubFetch(() => ({
    success: false,
    response: "",
    sources: [],
    mode: "unavailable",
    reason: "not-authenticated",
    error: "NotebookLM 登录态无效",
  }));
  try {
    const r = await makeBridge()._queryKnowledge({ topic: "植物图鉴" });

    assert.equal(r.success, false);
    assert.equal(r.reason, "not-authenticated", `实际 ${r.reason}`);
    assert.equal(r.response, "", "没有答案就该是空的");
    assert.equal(r.mode, "unavailable");
    // 关键：不许出现任何「内容」。旧实现这里会返回一段「小红书创作原则」。
    assert.ok(
      !/小红书|创作原则|避坑指南/.test(r.response),
      `不许返回写死的知识，实际「${r.response.slice(0, 40)}」`,
    );
  } finally {
    f.restore();
    muted();
  }
});

test("N206-Q2：后端 200 但 response 为空 ⇒ 仍不许编一段补上", async () => {
  const muted = muteLogger();
  // 旧实现的判据是 `if (result && result.response) return result`，空串会往下走，
  // 一路走到 `_getMockKnowledge` 拿到假知识。这条钉的就是那个洞。
  const f = stubFetch(() => ({ success: true, response: "", sources: [], mode: "real" }));
  try {
    const r = await makeBridge()._queryKnowledge({ topic: "任意主题" });

    assert.equal(r.success, false, "空答案不是成功");
    assert.equal(r.response, "", "更不许填一段进去");
    assert.ok(r.reason, "要给出原因");
    assert.ok(!/小红书|创作原则/.test(JSON.stringify(r)), "原因里也不许夹带假知识的痕迹");
  } finally {
    f.restore();
    muted();
  }
});

test("N206-Q3：后端自述 mode:\"mock\" 时不得被洗成 real", async () => {
  const muted = muteLogger();
  // 这是本轮改之前的真实现形态：`_queryViaBackendAPI` 返回对象写死 `mode:'real'`。
  const f = stubFetch(() => ({
    success: true,
    response: "一份看似有依据的文本",
    sources: ["s1"],
    mode: "mock",
  }));
  try {
    const r = await makeBridge()._queryKnowledge({ topic: "x" });
    assert.notEqual(r.mode, "real", "后端说了 mock，桥接层不许改口");
    assert.equal(r.mode, "mock");
  } finally {
    f.restore();
    muted();
  }
});

test("N206-Q4：真答案要原样带出（response / sources / conversation_id）", async () => {
  const muted = muteLogger();
  const f = stubFetch(() => ({
    success: true,
    response: "三大组件是 Chrome Extension、Local Backend、NotebookLM [1]。",
    sources: ["7768d66f-c678-4e32-8d17-5d9e1f2e8510"],
    mode: "real",
    conversation_id: "24ef0dbf-03b8-4db9-a830-9509baf3afd9",
  }));
  try {
    const r = await makeBridge()._queryKnowledge({ topic: "架构" });
    assert.equal(r.success, true);
    assert.equal(r.mode, "real");
    assert.ok(r.response.includes("Chrome Extension"));
    assert.deepEqual([...r.sources], ["7768d66f-c678-4e32-8d17-5d9e1f2e8510"]);
  } finally {
    f.restore();
    muted();
  }
});

test("N206-Q5：网络层抛错（后端没起）⇒ 不许拿假知识顶上", async () => {
  const muted = muteLogger();
  const f = stubFetch(() => new Error("Failed to fetch"));
  try {
    const r = await makeBridge()._queryKnowledge({ topic: "x" });
    assert.equal(r.success, false);
    assert.equal(r.response, "");
    assert.ok(r.reason, "要给出原因");
    assert.equal(r.mode, "unavailable");
  } finally {
    f.restore();
    muted();
  }
});

test("N206-Q6：fallbackToMock 这个开关不再意味着「编一段给你」", async () => {
  const muted = muteLogger();
  const f = stubFetch(() => ({ success: false, response: "", mode: "unavailable", reason: "cli-failed" }));
  try {
    for (const flag of [true, false]) {
      const r = await makeBridge({ fallbackToMock: flag })._queryKnowledge({ topic: "x" });
      assert.equal(r.response, "", `fallbackToMock=${flag} 时也不许编`);
      assert.equal(r.success, false);
      assert.ok(r.reason, `fallbackToMock=${flag} 时要给出原因`);
    }
  } finally {
    f.restore();
    muted();
  }
});

/* ─────────────────────────────────────────────────────────────
 * R. 装配线：拿不到知识时，prompt 里不该出现「参考知识」
 * ───────────────────────────────────────────────────────────── */

test("N206-R1：拿不到知识 ⇒ 注入 prompt 的 systemPrompt 不含「参考知识（必须遵循）」", async () => {
  /*
   * 这是「假知识」真正造成伤害的地方：`_enhancePrompt` 只判 knowledgeContext
   * 是否非空，非空就把这段拼进「参考知识（必须遵循）」。所以判据必须落在
   * **最终交给模型的 prompt** 上，而不是「返回值是不是空」。
   */
  const muted = muteLogger();
  const f = stubFetch(() => ({ success: false, response: "", mode: "unavailable", reason: "cli-failed" }));

  const seen = {};
  const fakeExecutor = {
    getPack: () => ({ system_prompt: "原始系统提示词" }),
    execute: async (_packId, input) => {
      seen.knowledgeContext = input.knowledge_context;
      return { output: {} };
    },
  };

  try {
    const bridge = makeBridge();
    bridge.setPackExecutor(fakeExecutor);
    const ctx = await bridge.executeWithKnowledge("pack-1", { topic: "植物图鉴" });

    assert.equal(ctx.status, "completed", "没有知识不该让整条执行失败");

    const prompt = ctx.enhancedPrompt;
    assert.equal(prompt, "原始系统提示词", `拿不到知识时应原样返回系统提示词，实际「${prompt.slice(0, 60)}」`);
    assert.ok(!prompt.includes("参考知识"), "不许出现「参考知识（必须遵循）」这一段");
    assert.equal(seen.knowledgeContext, "", "注入执行上下文的 knowledge_context 必须是空串");
    assert.deepEqual([...ctx.sources], [], "没有知识就没有来源");
  } finally {
    f.restore();
    muted();
  }
});

test("N206-R2：拿到真答案 ⇒ 才会出现「参考知识」段，且内容来自答案", async () => {
  const muted = muteLogger();
  const f = stubFetch(() => ({
    success: true,
    response: "真答案：三大组件是 Chrome Extension、Local Backend、NotebookLM。",
    sources: ["s1"],
    mode: "real",
  }));

  const fakeExecutor = {
    getPack: () => ({ system_prompt: "原始系统提示词" }),
    execute: async () => ({ output: {} }),
  };

  try {
    const bridge = makeBridge();
    bridge.setPackExecutor(fakeExecutor);
    const ctx = await bridge.executeWithKnowledge("pack-1", { topic: "架构" });

    assert.ok(ctx.enhancedPrompt.includes("参考知识"), "有真知识才该出现这一段");
    assert.ok(ctx.enhancedPrompt.includes("Chrome Extension"), "内容必须来自答案");
    assert.deepEqual([...ctx.sources], ["s1"]);
  } finally {
    f.restore();
    muted();
  }
});
