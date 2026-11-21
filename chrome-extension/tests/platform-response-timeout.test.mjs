/**
 * `PLATFORM_RESPONSE_TIMEOUT` 必须**覆盖每一个活跃站**
 *
 * ## 它挡的是什么
 *
 * ⚠️ 2026-11-21 实测（stepfun）：`step_2` 恒在 `dur ≈ 60369ms` 挂掉
 * ⇒ 恰好是 **60 秒**那一档。
 *
 * ## 机制（为什么它能藏这么久）
 *
 * ```js
 * handleSendToAI(prompt, timeout = 60000)   // ← 默认参数只在 undefined 时生效
 * ```
 * ```js
 * message.config?.timeout ?? PLATFORM_RESPONSE_TIMEOUT[currentPlatformId]
 * ```
 * ⇒ **表里没有这个站** ⇒ `??` 给出 `undefined` ⇒ **正好落进默认参数** ⇒
 * ⇒ **静默变成 60 秒**，**不报错、不告警**。
 *
 * ⇒ 而 stepfun 的 AI 生成要 20+ 秒/步 ⇒ 60 秒不够 ⇒ 每步都超时。
 *
 * ## 判据
 *
 * 每一个**活跃站**（`ACTIVE_PLATFORM_IDS`）都必须在表里有条目。
 * ⚠️ 表的 key 是**域名**，平台 id 是 `stepfun` ⇒ 映射要看 `PLATFORMS`。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PLATFORMS } from "./platforms.mjs";

const SRC = fileURLToPath(new URL("../src/content/content-script.js", import.meta.url));

/** 从源码里抠出那张表（不 import 内容脚本 —— 它是浏览器环境代码）。 */
function parseTimeouts() {
  const src = readFileSync(SRC, "utf-8");
  const i = src.indexOf("const PLATFORM_RESPONSE_TIMEOUT = {");
  assert.ok(i > 0, "找不到 PLATFORM_RESPONSE_TIMEOUT");
  const body = src.slice(i, src.indexOf("\n};", i));
  const out = {};
  for (const m of body.matchAll(/"([^"]+)":\s*(\d+)/g)) out[m[1]] = Number(m[2]);
  return out;
}

test("★ 每一个活跃站的**域名**都必须有 timeout 条目", () => {
  const t = parseTimeouts();
  const missing = [];
  for (const p of PLATFORMS) {
    // 平台的 hostnames 里，任一域名在表里就算覆盖
    const covered = (p.hostnames || []).some((h) => t[h] !== undefined);
    if (!covered) missing.push(`${p.id}（${(p.hostnames || []).join(",")}）`);
  }
  assert.deepEqual(
    missing,
    [],
    `这些站没有 timeout 条目 ⇒ **静默落进 60 秒默认**（不报错、不告警）\n` +
      `⇒ 而它们的 AI 生成要 20+ 秒/步 ⇒ 每步都超时\n` +
      `⇒ 修法：在 content-script.js 的 PLATFORM_RESPONSE_TIMEOUT 里加一行`,
  );
});

test("★ 每个 timeout 都不低于 120 秒（60 秒对慢站不够）", () => {
  const t = parseTimeouts();
  const tooShort = Object.entries(t)
    .filter(([, v]) => v < 120000)
    .map(([k, v]) => `${k}=${v}`);
  assert.deepEqual(tooShort, [], "慢站的等待上限不能低于 120 秒");
});

test("★ 表里不能有**空条目**（`??` 会落进默认参数 ⇒ 静默变 60 秒）", () => {
  const src = readFileSync(SRC, "utf-8");
  const i = src.indexOf("const PLATFORM_RESPONSE_TIMEOUT = {");
  const body = src.slice(i, src.indexOf("\n};", i));
  assert.ok(
    !/"[^"]+":\s*(undefined|null)/.test(body),
    "表里不许出现 undefined/null ⇒ `??` 会给出 undefined ⇒ 落进 60 秒默认",
  );
});
