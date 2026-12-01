/**
 * 出网闸清单的覆盖性测试（2026-11-30，登录辅助面板带出的缺口）
 *
 * ## 守的是什么
 *
 * `tests/real-machine/outbound-blocklist.mjs` 是走查唯一一份「拦哪些站」的清单。
 * 它必须**盖住所有会被真打开的站点**：漏一行，那站的请求就不进 `outboundAttempts`，
 * 证据里少一条「这个按钮确实会跳外站」的记录；而在**有真实网络**的机器上还会
 * 走成 2026-11-25 那个现场 —— 没被拦的新标签页把 `net::ERR_*` 打进 `consoleErrors`，
 * 变成「popup 有 N 条页面 JS 报错」（本机因为有 DNS 闸，两轮实测都是 0 条，
 * 见台账 N261 的归因更正）。
 *
 * 2026-11-30 就真的漏了：`LOGIN_ASSIST_TARGETS` 新增 duck.ai，
 * 而走查里那张硬编码表里没有它。这个文件把「生产清单 ↔ 拦网清单」
 * 的两边对齐做成判据，下一站再新增时必须在同一个 commit 里补一行。
 *
 * ## 为什么用「每个 target 的 host 组 URL 去试拦」而不是比对两个数组
 *
 * 拦网的语义是**正则**，不是集合相等：一张表可能用父域盖住子域
 * （`deepseek.com` 盖住 `chat.deepseek.com`）。比集合会把合法的覆盖判成漏，
 * 于是这个测试只会被人关掉 —— 用「构造 URL 走一遍真实判定」才验的是
 * 真机里**同一个函数**。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

import {
  BLOCKED_HOSTS,
  buildBlockedRe,
  matchBlocked,
  unblockedHosts,
} from "./real-machine/outbound-blocklist.mjs";
import { MULTI_PLATFORM_TARGETS } from "../src/background/multi-platform-targets.js";
import { LOGIN_ASSIST_TARGETS } from "../src/background/login-assist.js";
import { addSource, allKnownHosts, createRegistry, deleteSource } from "../src/background/source-registry.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const WALKTHROUGH = resolve(HERE, "real-machine/walkthrough-interaction-full.mjs");
const read = (p) => readFileSync(p, "utf8");

const blocked = (url) => matchBlocked(url, buildBlockedRe());

test("多平台四站的每个 hostname 都被拦下", () => {
  const misses = [];
  for (const target of MULTI_PLATFORM_TARGETS) {
    for (const host of target.hostnames) {
      if (!blocked(`https://${host}/`)) misses.push(`${target.id} → ${host}`);
    }
  }
  assert.deepEqual(misses, [], `这些多平台站点没被拦：${misses.join("、")}`);
});

test("多平台四站会被真打开的那个首页 URL 也被拦下", () => {
  const misses = MULTI_PLATFORM_TARGETS.filter((t) => !blocked(t.url)).map((t) => `${t.id} → ${t.url}`);
  assert.deepEqual(misses, [], `这些首页 URL 没被拦：${misses.join("、")}`);
});

test("登录辅助两站都被拦下（本轮漏的就是这里）", () => {
  const misses = LOGIN_ASSIST_TARGETS.filter((t) => !blocked(t.url) || !blocked(`https://${t.host}/`)).map(
    (t) => `${t.id} → ${t.host}`,
  );
  assert.deepEqual(misses, [], `这些登录辅助站点没被拦：${misses.join("、")}`);
});

test("duck.ai 的回归针：它不在任何生产清单里也必须被拦", () => {
  // 这条与上面两条有重叠，但它不依赖任何生产清单 —— 就算哪天
  // LOGIN_ASSIST_TARGETS 被整块删掉，这条仍然钉着「duck.ai 曾被漏掉」这个事实。
  assert.equal(blocked("https://duck.ai/"), true);
  assert.equal(blocked("https://duck.ai/chat"), true);
});

test("子域算拦下", () => {
  assert.equal(blocked("https://www.duck.ai/"), true);
  assert.equal(blocked("https://a.b.gemini.google.com/"), true);
  assert.equal(blocked("https://chat.deepseek.com/"), true);
});

test("域名边界：相似域名与后缀仿冒不算拦下", () => {
  assert.equal(blocked("https://duck.ai.evil.com/"), false);
  assert.equal(blocked("https://notduck.ai/"), false);
  // 点必须被转义，否则 `chat.deepseek.com` 会顺手盖住 `chatXdeepseekYcom`
  assert.equal(blocked("https://chatXdeepseekYcom.example/"), false);
});

test("非外站不被误拦：扩展页与本地桩", () => {
  assert.equal(blocked("chrome-extension://abcdefghijklmnop/popup.html"), false);
  assert.equal(blocked("http://127.0.0.1:8787/api/styles"), false);
  assert.equal(blocked(""), false);
  assert.equal(blocked(undefined), false);
});

test("走查脚本只剩一份清单：不再本地定义 BLOCKED_HOSTS", () => {
  const src = read(WALKTHROUGH);
  assert.match(src, /import \{[^}]*buildBlockedRe[^}]*\} from "\.\/outbound-blocklist\.mjs"/);
  assert.doesNotMatch(src, /const BLOCKED_HOSTS\s*=/, "清单必须只有 outbound-blocklist.mjs 一份");
  // 判定也要走同一个函数，别在脚本里再抄一遍正则
  assert.match(src, /const isBlockedUrl = \(u\) => matchBlocked\(u, BLOCKED_RE\)/);
});

test("清单里没有重复项", () => {
  assert.equal(new Set(BLOCKED_HOSTS).size, BLOCKED_HOSTS.length);
});

// ── 服务源注册表联动（N265 / 用户裁定 6）─────────────────────────────

test("服务源注册表的内置 host 全被拦网覆盖", () => {
  assert.deepEqual(unblockedHosts(allKnownHosts(createRegistry())), []);
});

test("★ 已删除的源仍在 allKnownHosts 里 —— 删除不能绕过拦网", () => {
  const out = addSource(createRegistry(), "https://new-source.example/");
  const reg = deleteSource(out.registry, out.id);
  assert.ok(allKnownHosts(reg).includes("new-source.example"));
  assert.deepEqual(unblockedHosts(allKnownHosts(reg)), ["new-source.example"]);
});

test("走查启动时自检服务源 host 的拦网覆盖", () => {
  const src = read(WALKTHROUGH);
  assert.match(src, /unblockedHosts\(allKnownHosts\(createRegistry\(\)\)\)/);
  assert.match(src, /throw new Error\(/);
});
