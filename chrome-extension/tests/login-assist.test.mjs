/**
 * 登录辅助（2026-11-30）：给 duck.ai / gemini 一个「打开去登录 + 看登录态」的入口。
 *
 * ## 为什么需要它
 *
 * popup 里原有的「打开 / 去登录」走 `OPEN_PLATFORM_TAB` → `openPlatformTab()`，
 * 而那个方法对着 `MULTI_PLATFORM_TARGETS` 写死：
 *
 * ```js
 * const target = MULTI_PLATFORM_TARGETS.find((t) => t.id === platformId);
 * if (!target) throw new Error(`Unknown or frozen platform: ${platformId}`);
 * ```
 *
 * 探测侧同理（`findPlatformTabs()` 只遍历白名单 adapter）。所以 duck.ai /
 * gemini 虽然有 content script 注入、有生产 adapter，**UI 上没有任何入口**
 * —— 用户想登录它们只能自己敲地址栏。而这两个站的登录态正是 N231/N232 的
 * 取证前提。
 *
 * ## 为什么不干脆把它们加进共创白名单
 *
 * `MULTI_PLATFORM_TARGETS` 与真机 `ACTIVE_PLATFORM_IDS` 逐字对账，
 * 且 `multiplatform-unwired.test.mjs` 断言「冻结站不许进来」。
 * 加进去 = 顺手把「一次发 N 家」的语义扩到这两站。用户要的是**登录**。
 *
 * ## 这份测试守什么
 *
 * 1. `pickTab` 的域名边界（子域算、相邻域名不算）—— 判错会把别的站的标签页
 *    当成 duck.ai，登录态直接串站；
 * 2. 两条消息真的接上了（`LOGIN_ASSIST_STATE` / `OPEN_LOGIN_TAB`），
 *    否则 UI 点了没反应，而静态检查看不出来；
 * 3. 前后台两份清单一致（本仓第 N 份拷贝的老毛病）；
 * 4. **登录站不许回流进共创白名单** —— 这是这份文件存在的主要理由。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  LOGIN_ASSIST_TARGETS,
  findLoginTarget,
  hostOf,
  pickTab,
  probeLoginOn,
} from "../src/background/login-assist.js";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");

// ── pickTab 的域名边界 ────────────────────────────────────────────────

test("hostOf：坏 URL / 空值返回空串，不抛", () => {
  assert.equal(hostOf(""), "");
  assert.equal(hostOf(null), "");
  assert.equal(hostOf("not a url"), "");
  assert.equal(hostOf("https://Duck.AI/chat"), "duck.ai", "大小写要归一");
});

test("★ 子域算同一站（gemini 常落在 www. 上）", () => {
  const tabs = [{ id: 7, url: "https://www.gemini.google.com/app" }];
  assert.equal(pickTab(tabs, { host: "gemini.google.com" })?.id, 7);
});

test("★ 相邻域名不许串站（duck.ai.evil.com / notduck.ai 都不算）", () => {
  const tabs = [
    { id: 1, url: "https://duck.ai.evil.com/x" },
    { id: 2, url: "https://notduck.ai/x" },
  ];
  assert.equal(
    pickTab(tabs, { host: "duck.ai" }),
    null,
    "必须以点分隔的域名边界匹配，否则登录态会串到别人的站上",
  );
});

test("多个标签页取第一个；没有就返回 null", () => {
  const tabs = [
    { id: 3, url: "https://gemini.google.com/a" },
    { id: 4, url: "https://gemini.google.com/b" },
  ];
  assert.equal(pickTab(tabs, { host: "gemini.google.com" })?.id, 3);
  assert.equal(pickTab([], { host: "gemini.google.com" }), null);
  assert.equal(pickTab(null, { host: "duck.ai" }), null);
  assert.equal(pickTab(tabs, {}), null, "target 没有 host 时不许命中任何标签页");
});

test("findLoginTarget：白名单之外一律 null（不抛栈给 UI）", () => {
  assert.equal(findLoginTarget("duck")?.name, "Duck.ai");
  assert.equal(findLoginTarget("gemini")?.name, "Gemini");
  assert.equal(findLoginTarget("yuanbao"), null, "共创目标不是登录辅助目标");
  assert.equal(findLoginTarget(undefined), null);
});

test("每个目标都带 id / name / host / url，且 host 在 url 里", () => {
  for (const t of LOGIN_ASSIST_TARGETS) {
    assert.match(t.id, /^[a-z]+$/, `${t.id} 必须是短 id（与 adapter 命名一致）`);
    assert.ok(t.name && t.host && t.url, `${t.id} 缺字段`);
    assert.ok(
      hostOf(t.url).endsWith(t.host),
      `${t.id} 的 url(${t.url}) 与 host(${t.host}) 对不上 —— 打开的不是要登录的那个站`,
    );
  }
});

// ── 登录态探测的三态语义 ─────────────────────────────────────────────

test("★ 探测成功：原样透传 content script 的结论", async () => {
  const sent = [];
  const probe = await probeLoginOn(9, async (id, msg) => {
    sent.push({ id, msg });
    return { success: true, result: { loggedIn: true, signal: "avatar", evidence: "有头像" } };
  });
  assert.deepEqual(sent, [{ id: 9, msg: { type: "PROBE_LOGIN" } }], "消息类型必须与 content script 的分支一致");
  assert.equal(probe.loggedIn, true);
  assert.equal(probe.signal, "avatar");
});

test("★ 探测抛错（脚本还没注入 / 标签页已关）⇒ 未知，不是未登录", async () => {
  const probe = await probeLoginOn(1, async () => {
    throw new Error("Could not establish connection. Receiving end does not exist.");
  });
  assert.equal(probe.loggedIn, null, "把「探测不了」判成 false，会把正在登录的站永久标成需要登录");
  assert.match(probe.evidence, /Receiving end does not exist/);
});

test("探测返回 {success:false,error} ⇒ 未知，并把原因带出来", async () => {
  const probe = await probeLoginOn(1, async () => ({ success: false, error: "No tab with id: 1" }));
  assert.equal(probe.loggedIn, null);
  assert.equal(probe.evidence, "No tab with id: 1");
});

test("探测返回 undefined（端口已关）⇒ 未知，不抛", async () => {
  const probe = await probeLoginOn(1, async () => undefined);
  assert.equal(probe.loggedIn, null);
  assert.equal(probe.signal, "probe-failed");
});

test("★ 两条分支共用同一个探测判据（不许再抄一份）", () => {
  const sw = read("../src/background/service-worker.js");
  const calls = sw.match(/await probeLoginOn\(/g) || [];
  assert.equal(
    calls.length,
    2,
    "PROBE_MULTI_PLATFORM_STATE 与 LOGIN_ASSIST_STATE 都必须走 probeLoginOn —— " +
      `现在有 ${calls.length} 处调用`,
  );
  const inline = sw.match(/sendMessage\([^)]*\{ type: "PROBE_LOGIN" \}/g) || [];
  assert.deepEqual(inline, [], "不许再在 service-worker 里手写 PROBE_LOGIN 的收发");
});

// ── 接线 ─────────────────────────────────────────────────────────────

test("★ 后台两条消息都必须接上（点了没反应是最难查的形态）", () => {
  const sw = read("../src/background/service-worker.js");
  for (const type of ["LOGIN_ASSIST_STATE", "OPEN_LOGIN_TAB"]) {
    assert.ok(sw.includes(`case "${type}"`), `service-worker 缺 ${type} 分支`);
  }
  // 异步分支必须 return true，否则消息端口在 sendResponse 之前就关了
  const block = sw.slice(sw.indexOf('case "LOGIN_ASSIST_STATE"'));
  assert.match(block, /return true;/, "异步分支必须 return true");
});

test("★ 打开动作不许走 openPlatformTab（那条路对着白名单抛错）", () => {
  const sw = read("../src/background/service-worker.js");
  const start = sw.indexOf('case "OPEN_LOGIN_TAB"');
  const end = sw.indexOf('case "', start + 10);
  const block = sw.slice(start, end === -1 ? undefined : end);
  assert.ok(
    !block.includes("openPlatformTab"),
    "登录辅助打开 duck/gemini 必须自己 tabs.create —— openPlatformTab 只认共创白名单",
  );
  assert.ok(block.includes("chrome.tabs.create"), "必须真的建标签页");
});

test("★ 前后台两份目标清单必须一致（同仓第 N 份拷贝的老毛病）", () => {
  const popup = read("../public/popup.js");
  const start = popup.indexOf("const LOGIN_ASSIST_UI_TARGETS = ");
  assert.ok(start > -1, "popup.js 缺 LOGIN_ASSIST_UI_TARGETS");
  const block = popup.slice(popup.indexOf("[", start), popup.indexOf("]", start));
  const uiIds = [...block.matchAll(/id:\s*'([^']+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(
    uiIds,
    LOGIN_ASSIST_TARGETS.map((t) => t.id).sort(),
    "popup 的登录辅助清单与后台不一致 —— 会点开一个、探测另一个",
  );
});

test("★ 登录站不许回流进共创白名单（把登录入口当成共创入口）", () => {
  const popup = read("../public/popup.js");
  const start = popup.indexOf("const MULTI_PLATFORM_UI_TARGETS = ");
  const block = popup.slice(popup.indexOf("[", start), popup.indexOf("]", start));
  const uiIds = [...block.matchAll(/id:\s*'([^']+)'/g)].map((m) => m[1]);
  for (const t of LOGIN_ASSIST_TARGETS) {
    assert.ok(
      !uiIds.includes(t.id),
      `${t.id} 出现在 MULTI_PLATFORM_UI_TARGETS 里 —— 那会把它变成共创目标（一次发 N 家），` +
        `而登录辅助只需要「打开 + 探测」。判据见 multiplatform-unwired.test.mjs。`,
    );
  }
});

test("★ 面板必须有可折叠标题 + 状态出口（否则点了不知道成没成）", () => {
  const html = read("../public/popup.html");
  for (const id of [
    "login-assist-panel",
    "login-assist-toggle",
    "login-assist-body",
    "login-assist-options",
    "login-assist-status",
  ]) {
    assert.ok(html.includes(`data-testid="${id}"`), `popup.html 缺锚点 ${id}`);
  }
  const js = read("../public/popup.js");
  assert.match(
    js,
    /wirePanelToggle\('login-assist-toggle', 'login-assist-body'\)/,
    "折叠按钮必须接线（aria-expanded 与 hidden 同一次写入）",
  );
  assert.match(
    js,
    /defineProperty\(window, '__ppLoginState'/,
    "必须有机器可读的登录态快照 —— 「真人在 UI 里登录」要有可复核的结论",
  );
  /*
   * 但**光有快照不算数**：只写不读就是台账 N258 记过的那种病
   * （把证据搬到下一个内存对象，没人看得见）。
   *
   * 消费方是谁，这一轮改了两次，这里记清楚：
   *   - 第一版想让走查的 `snapshot()` 读它 —— 写成了 `window.__ppLoginState || null`，
   *     拿到的是**函数对象**，序列化后恒为 `undefined`，字段零信息量（N264）；
   *   - 第二版改成调用 —— 字段有内容了，但走查的采样窗口是 150ms、popup 的自动重探
   *     在 2.5s 后，**结构上永远看不到变化**（实测重跑一轮 popup：159 条证据行
   *     一条「登录态」都没有）。留一个恒不变的字段只是噪音，已撤掉；
   *   - 现役消费方是 `login-assist-probe.mjs`：它自己等 2.5s 再读，并用
   *     「快照随点击变化」把「调用 vs 引用」这个坑钉死。
   */
  const probe = read("./real-machine/login-assist-probe.mjs");
  assert.match(
    probe,
    /typeof fn === "function" \? fn\(\) : null/,
    "真机探针必须**调用** __ppLoginState() —— 它是函数，只引用等于没读（N264）",
  );
  assert.match(
    probe,
    /快照内容随点击变化/,
    "探针必须有一条「点击前后快照不同」的断言，否则「调用 vs 引用」改回去也测不出来",
  );
  // 走查侧不许再留这个字段：它恒不变，会让人误以为走查在看登录态
  const walk = read("./real-machine/walkthrough-interaction-full.mjs");
  assert.doesNotMatch(
    walk,
    /loginState: window\.__ppLoginState/,
    "走查快照不许再读 __ppLoginState（150ms 窗口看不到 2.5s 后的重探，只会制造噪音）",
  );
});

test("默认收起：不给主路径添高度（400×600 只有那么多）", () => {
  const html = read("../public/popup.html");
  const start = html.indexOf('id="login-assist-body"');
  assert.ok(start > -1);
  assert.match(
    html.slice(start, start + 80),
    /hidden/,
    "登录辅助面板必须默认收起 —— 主路径是「选 Pack → 输入 → 运行」",
  );
});
