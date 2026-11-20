/**
 * 服务端错误采集的**接线**守护（N72 ①）
 *
 * ## 它守什么
 *
 * 服务端错误码的采集链有**五个环节**，任何一个断了，整条链就静默失效
 * （而回执会**继续显示旧文案**，看起来一切正常 —— 这正是最坏的情况）。
 *
 *   ① MAIN world 的 content script 必须注册（`world:"MAIN"`）
 *      —— MV3 默认 ISOLATED world，改它的 fetch 对页面**无效**
 *   ② MAIN world 脚本必须被**构建**进 dist
 *   ③ isolated world 的 content-script 必须装上 postMessage 桥
 *   ④ 失败信封必须带 `serverError`（否则后台看不到）
 *   ⑤ 后台必须把 `serverError` 转成提示 + 不重试
 *
 * ## 为什么这些是「静默失效」
 *
 * 2026-11-20 实测：hook 装在 isolated world 时，
 * Playwright 在 MAIN world 里看到 `window.fetch` **完全没被 patch**，
 * 而回执里 `serverError` 是 `null` —— **没有任何报错**。
 * 一条"应该抓到却没抓到"的链路，只会表现为"那个字段一直是 null"。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

// ─────────────────────────────────────────────────────────────────────
// ① MAIN world 的 content script 必须注册
// ─────────────────────────────────────────────────────────────────────

test("manifest 必须注册一个 world=MAIN 的 content script", () => {
  const m = JSON.parse(read("manifest.json"));
  const main = (m.content_scripts || []).find((c) => c.world === "MAIN");
  assert.ok(main, "manifest 里必须有 world:\"MAIN\" 的 content_scripts 条目");

  const mw = JSON.parse(read("package.json"));
  const buildScript = read("build.js");
  const viteConfig = read("vite.config.js");
  assert.ok(
    buildScript.includes('BUILD_TARGET: "main-world"') &&
      viteConfig.includes('"main-world"'),
    "MAIN world 脚本必须有独立的构建目标（vite 不为它打包 ⇒ dist 里没有 ⇒ 浏览器不加载）",
  );
});

test("MAIN world 的 run_at 必须早于 isolated 的（否则站点可能已经发过请求）", () => {
  const m = JSON.parse(read("manifest.json"));
  const main = m.content_scripts.find((c) => c.world === "MAIN");
  const iso = m.content_scripts.find((c) => c.world !== "MAIN");
  assert.ok(main && iso);
  assert.equal(
    main.run_at,
    "document_start",
    "MAIN world 必须 document_start —— document_idle 的话站点可能已经发过请求了",
  );
});

test("MAIN world 的 matches 必须与 isolated 的一致（同一份清单，不许各写一份）", () => {
  const m = JSON.parse(read("manifest.json"));
  const main = m.content_scripts.find((c) => c.world === "MAIN");
  const iso = m.content_scripts.find((c) => c.world !== "MAIN");
  assert.deepEqual(
    [...main.matches].sort(),
    [...iso.matches].sort(),
    "两份清单对不上 ⇒ 有些站有 isolated 没有 main（或反过来）",
  );
});

// ─────────────────────────────────────────────────────────────────────
// ② 构建产物
// ─────────────────────────────────────────────────────────────────────

test("dist 里必须有 main-world-server-error.js（构建产物）", () => {
  const p = join(ROOT, "dist", "main-world-server-error.js");
  // dist 可能还没构建（干净检出）——那种情况跳过而不是误报
  if (!existsSync(join(ROOT, "dist"))) return;
  assert.ok(existsSync(p), "dist/main-world-server-error.js 不存在 ⇒ MAIN world hook 不会跑");
});

// ─────────────────────────────────────────────────────────────────────
// ③ postMessage 桥
// ─────────────────────────────────────────────────────────────────────

test("isolated world 侧必须装上 postMessage 桥", () => {
  const src = read("src/content/server-error-watch.js");
  assert.ok(src.includes("addEventListener(\"message\""), "必须监听 message 事件");
  assert.ok(src.includes("__serverError"), "消息载荷必须带 __serverError 标记");
  assert.ok(
    src.includes("event.source !== window"),
    "必须校验 event.source —— 不校验会收到别的页面/扩展注入的假消息",
  );
});

test("content-script 必须调用 installMainWorldBridge()", () => {
  const src = read("src/content/content-script.js");
  assert.ok(src.includes("installMainWorldBridge()"), "content-script 必须装桥");
});

// ─────────────────────────────────────────────────────────────────────
// ④ 失败信封必须带 serverError
// ─────────────────────────────────────────────────────────────────────

test("失败信封必须带 serverError（否则后台看不到服务端说了什么）", () => {
  const src = read("src/content/content-script.js");
  const env = src.match(/function failureEnvelope\([\s\S]*?\n}/);
  assert.ok(env, "找不到 failureEnvelope");
  assert.ok(
    env[0].includes("serverError"),
    "failureEnvelope 必须带 serverError —— 这是 N72 的核心字段",
  );
});

test("失败信封不能只带 error.message（那会把 code/sendOutcome/serverError 全丢掉）", () => {
  const src = read("src/content/content-script.js");
  const env = src.match(/function failureEnvelope\([\s\S]*?\n}/);
  for (const field of ["code", "sendOutcome", "serverError"]) {
    assert.ok(env[0].includes(field), `failureEnvelope 必须带 ${field}`);
  }
});

// ─────────────────────────────────────────────────────────────────────
// ⑤ 后台分流
// ─────────────────────────────────────────────────────────────────────

test("后台必须按 serverError 分流（提示 + 不重试）", () => {
  const src = read("src/background/pack-executor.js");
  assert.ok(src.includes("serverErrorAdvice"), "必须有按服务端错误码分流的函数");
  assert.ok(
    src.includes("error.serverError"),
    "assertAIStepSucceeded 必须把 serverError 挂到 error 上",
  );
  assert.ok(
    src.includes("notRetryable"),
    "服务端拒答必须能标成不可重试 —— 重发对配额/过载完全无效",
  );
});

test("retry-policy 必须认 notRetryable（否则服务端拒答会被当成可重试）", () => {
  const src = read("src/utils/retry-policy.js");
  assert.ok(src.includes("notRetryable"), "failureStrategy 必须先看 notRetryable");
});
