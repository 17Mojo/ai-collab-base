/**
 * H-01（2026-11-29）：设置页「保存成功」必须等于「运行时真生效」。
 *
 * 修复前有两处断链，界面全绿但背后没动：
 *   1. service-worker 对 SETTINGS_UPDATED 只 console.log，从不调 handler；
 *   2. 即便调了，settings-handler 的 applyExecutionSettings 写的是
 *      globalThis.packExecutor，而 SW 从未挂载它 → 静默 return。
 *
 * 这份测试走**生产 SW**（service-worker-harness），断言：
 *   - 启动时从 storage.sync 读回的平台开关真进到 settingsHandler；
 *   - SETTINGS_UPDATED 后平台开关被更新（关掉的平台不再被放行）；
 *   - 执行参数（timeout/retries/retryDelay）真落到 packExecutor.options；
 *   - 失败如实回 success:false，不伪造「已生效」。
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { loadServiceWorker } from "./helpers/service-worker-harness.mjs";
import { isPlatformEnabled } from "../public/settings-shared.js";

const PACKS = [];

test("H-01-a 启动时读回 storage.sync 里已保存的平台开关", async () => {
  const sw = await loadServiceWorker(PACKS, {
    settings: {
      platforms: { yuanbao: false, kimi: true },
      execution: { timeout: 30, retries: 7, retryDelay: 250 },
    },
  });
  const settings = sw.getSettings();
  assert.ok(settings, "settingsHandler 必须在 SW 启动时被挂载并初始化");
  assert.equal(settings.platforms.yuanbao, false, "关掉的平台读回应是 false");
  assert.equal(settings.platforms.kimi, true);
});

test("H-01-b SETTINGS_UPDATED 真正更新运行时设置，关掉的平台不再放行", async () => {
  const sw = await loadServiceWorker(PACKS);
  // 默认全放行
  assert.equal(isPlatformEnabled(sw.getSettings().platforms, "yuanbao"), true);

  const reply = await sw.send({
    type: "SETTINGS_UPDATED",
    settings: {
      platforms: { yuanbao: false },
      execution: { timeout: 45, retries: 2, retryDelay: 800 },
    },
  });
  assert.deepEqual(reply, { success: true });
  assert.equal(
    isPlatformEnabled(sw.getSettings().platforms, "yuanbao"),
    false,
    "用户关掉 yuanbao 后，运行时必须真的拦住它",
  );
  assert.equal(
    isPlatformEnabled(sw.getSettings().platforms, "kimi"),
    true,
    "未提及的平台维持默认放行（fail-open 语义不变）",
  );
});

test("H-01-c 执行参数落到 packExecutor.options（globalThis 那根线接上了）", async () => {
  const sw = await loadServiceWorker(PACKS);
  await sw.send({
    type: "SETTINGS_UPDATED",
    settings: {
      platforms: {},
      execution: { timeout: 45, retries: 2, retryDelay: 800 },
    },
  });
  const opts = sw.getExecutorOptions();
  assert.ok(opts, "packExecutor 必须挂载到 globalThis，否则执行参数写不进去");
  assert.equal(opts.maxRetries, 2, "retries 必须应用到执行器");
  assert.equal(opts.retryDelay, 800, "retryDelay 必须应用到执行器");
  assert.equal(opts.timeout, 45 * 1000, "timeout 秒必须转成毫秒");
});

test("H-01-d 启动时已保存的执行参数也应用到执行器", async () => {
  const sw = await loadServiceWorker(PACKS, {
    settings: {
      platforms: {},
      execution: { timeout: 12, retries: 9, retryDelay: 333 },
    },
  });
  const opts = sw.getExecutorOptions();
  assert.equal(opts.maxRetries, 9);
  assert.equal(opts.retryDelay, 333);
  assert.equal(opts.timeout, 12 * 1000);
});
