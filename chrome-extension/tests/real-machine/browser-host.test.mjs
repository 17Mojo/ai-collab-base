/**
 * 常驻浏览器管理器的契约测试。
 * 不启浏览器：只测「不通时不抛」「没 pid 时不炸」「端口不踩 9222」这些能静态定的约定。
 * 真跑一遍接上/断开见 `HOST_LIVE=1 node --test`。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
  // ★ 必须注入临时 pidFile：默认参数读的是 .runtime/browser-host.pid，
  //   真人正在登录的常驻实例就在那儿。第一版这条测试无条件调用 stopHost()，
  //   于是「跑 npm test」= 给登录窗口发 SIGTERM（2026-12-02 实测被杀了两次）。
  const pidFile = join(mkdtempSync(join(tmpdir(), "host-stop-")), "browser-host.pid");

  // 分支一：pid 文件根本不存在
  const missing = await stopHost({ timeoutMs: 200, pidFile });
  assert.equal(missing.stopped, false);
  assert.match(missing.reason, /没有活着的 pid/);

  // 分支二：文件在，但 pid 已死 —— 应清掉文件并幂等返回
  writeFileSync(pidFile, "999999");
  const dead = await stopHost({ timeoutMs: 200, pidFile });
  assert.equal(dead.stopped, false);
  assert.equal(existsSync(pidFile), false, "死 pid 的残留文件应被清掉");
});

test("★ 契约测试不得以默认参数调用 stopHost（那会杀掉真人正在登录的窗口）", () => {
  const src = readFileSync(new URL("./browser-host.test.mjs", import.meta.url), "utf8");
  const calls = [...src.matchAll(/stopHost\(\{([^}]*)\}\)/g)];
  assert.ok(calls.length > 0, "本文件的契约测试至少要真调一次 stopHost，否则等于没测");
  for (const [, opts] of calls) {
    assert.match(
      opts,
      /pidFile/,
      "stopHost 必须显式传 pidFile —— 用默认参数会在有常驻实例时给它发 SIGTERM，登录态是金档（N71）",
    );
  }
});

// 在任何测试跑之前记下常驻实例是否活着 —— 否则「被别的用例杀掉」这件事
// 会让断言里的 before 也变成 false，于是永远绿。
const HOST_ALIVE_AT_LOAD = hostStatus().pidAlive;

test("★ 常驻实例不得注入 --enable-automation（Google 登录会直接拒绝）", () => {
  const src = readFileSync(new URL("./browser-host.mjs", import.meta.url), "utf8");
  assert.match(
    src,
    /ignoreDefaultArgs:\s*\[[^\]]*--disable-extensions[^\]]*--enable-automation[^\]]*\]/,
    "必须同时去掉 --disable-extensions 与 --enable-automation；后者会让 navigator.webdriver=true ⇒ Google 登录页 v3/signin/rejected",
  );
});

test("跑完契约测试后，加载时活着的常驻实例必须还活着", () => {
  if (!HOST_ALIVE_AT_LOAD) return; // 本来没开就不必谈「有没有被误杀」
  assert.equal(
    hostStatus().pidAlive,
    true,
    "契约测试把常驻实例弄没了 —— 有测试在越界操作真实 pid 文件（登录态是金档，N71）",
  );
});

test("hostStatus 必带 pidFile 与 logFile 两个绝对路径", () => {
  const s = hostStatus();
  assert.ok(s.pidFile.startsWith("/"));
  assert.ok(s.logFile.startsWith("/"));
  assert.equal(typeof s.pidAlive, "boolean");
});

test("★ 常驻实例启动时必须刷新扩展 SW，避免 N265 旧代码冒充新代码", () => {
  const src = readFileSync(new URL("./browser-host.mjs", import.meta.url), "utf8");
  assert.match(src, /async function refreshExtensionFromDisk\(/);
  assert.ok(src.includes("chrome.runtime.reload()"), "必须用原地 reload，不能删 profile 缓存");
  // 版本探针必须是新事件层独有的 stage 字段；没有它就等于没验证
  assert.match(src, /v\?\.stage === "parse-url"/);
  // 必须真的在 serveHost 里调用，不能只定义不用
  assert.match(src, /if \(id\) await refreshExtensionFromDisk\(context, id\)/);
});
