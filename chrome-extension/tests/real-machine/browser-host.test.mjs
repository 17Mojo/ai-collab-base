/**
 * 常驻浏览器管理器的契约测试。
 * 不启浏览器：只测「不通时不抛」「没 pid 时不炸」「端口不踩 9222」这些能静态定的约定。
 * 真跑一遍接上/断开见 `HOST_LIVE=1 node --test`。
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  HOST_PORT,
  HOST_URL,
  hostStatus,
  probeHost,
  stopHost,
} from "./browser-host.mjs";

test("调试端口不能是 9222 —— 那是本机真实 Chrome 在用", () => {
  assert.notEqual(HOST_PORT, 9222);
  assert.equal(HOST_URL, `http://127.0.0.1:${HOST_PORT}`);
});

test("常驻实例不在时 probeHost 返回 null 而不是抛", async () => {
  const r = await probeHost(300);
  assert.ok(r === null || typeof r === "object");
  if (r) assert.ok(typeof r.browser === "string", "活着时必须给内核标识");
});

test("没有 pid 时 stopHost 是幂等的", async () => {
  const r = await stopHost({ timeoutMs: 200 });
  assert.equal(typeof r.stopped, "boolean");
  if (!r.stopped) assert.ok(typeof r.reason === "string");
});

test("hostStatus 必带 pidFile 与 logFile 两个绝对路径", () => {
  const s = hostStatus();
  assert.ok(s.pidFile.startsWith("/"));
  assert.ok(s.logFile.startsWith("/"));
  assert.equal(typeof s.pidAlive, "boolean");
});
