/**
 * 服务源事件层测试（2026-12-01）：守「每个按钮一个显式事件」与动态注入边界。
 *
 * 这里用可注入的 fake chrome API —— 不启浏览器，专测事件语义：
 *  1. 每个按钮对应哪条消息；
 *  2. TEST 只采证据、不保存；
 *  3. 任意 URL 没有 content script 时走动态注入；
 *  4. 测试判据由真机事件交互实测固化：站点判据 / DOM 提示 / 只开得了标签页。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  collectPageSignals,
  findTabsForHost,
  handleSourceEvent,
  signalToCache,
  describeTestResult,
} from "../src/background/source-manager.js";
import { REGISTRY_KEY, createRegistry, CACHE_STATE } from "../src/background/source-registry.js";
import { loadPopup } from "./helpers/popup-harness.mjs";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");

/** 最小 chrome API 桩：storage 内存、tabs 可控、scripting 记录注入。 */
function fakeApi({ tabs = [], injected = null, registry = createRegistry(), settings = null } = {}) {
  const store = { [REGISTRY_KEY]: registry };
  const syncStore = settings ? { promptPackSettings: settings } : {};
  const calls = { create: [], remove: [], injected: [], updated: [] };
  return {
    calls,
    storage: {
      local: {
        get: async (key) => (key ? { [key]: store[key] } : { ...store }),
        set: async (obj) => Object.assign(store, obj),
      },
      sync: {
        get: async (key) => (key ? { [key]: syncStore[key] } : { ...syncStore }),
        set: async (obj) => Object.assign(syncStore, obj),
      },
    },
    tabs: {
      query: async () => tabs,
      get: async (id) => tabs.find((t) => t.id === id) || null,
      create: async ({ url }) => { calls.create.push(url); const t = { id: 900 + calls.create.length, url }; tabs.push(t); return t; },
      remove: async (id) => { calls.remove.push(id); },
      update: async (id, opts) => { calls.updated.push({ id, opts }); },
      sendMessage: async () => { throw new Error("no receiving end"); },
    },
    scripting: {
      executeScript: async ({ target, func }) => {
        calls.injected.push({ target, func });
        return [{ result: injected }];
      },
    },
  };
}

// ── 显式事件 ────────────────────────────────────────────────────────

test("★ 五个动作各自触发独立事件，UI 不从状态猜意图", () => {
  const sw = read("../src/background/service-worker.js");
  for (const type of [
    "SOURCE_LIST", "SOURCE_MARK_LOGIN_DONE", "SOURCE_DELETE",
    "SOURCE_RELOGIN", "SOURCE_TEST", "SOURCE_SAVE", "SOURCE_STATE",
  ]) {
    assert.match(sw, new RegExp(`case "${type}"`), `service-worker 缺 ${type}`);
  }
  const popup = read("../public/popup.js");
  for (const type of [
    "SOURCE_MARK_LOGIN_DONE", "SOURCE_DELETE", "SOURCE_RELOGIN",
    "SOURCE_TEST", "SOURCE_SAVE",
  ]) {
    assert.ok(popup.includes(`type: '${type}'`), `popup 没有发出 ${type}`);
  }
});

test("★ 设置页按 SOURCE_LIST.views.settings 隐藏已删除源", () => {
  const settings = read("../public/settings.js");
  assert.match(settings, /type: 'SOURCE_LIST'/, "设置页没有问后台要统一清单");
  assert.match(settings, /views\?\.settings/, "设置页没有消费 settings 视图");
  assert.match(settings, /row\.hidden = !visible\.has\(id\)/, "没有按可见源隐藏开关行");
  const html = read("../public/settings.html");
  assert.match(html, /\.setting-item\[hidden\]/, "display:flex 会盖掉 UA 的 hidden 规则");
});

test("★ 旧 SW 回 Unknown message type 时给出重新加载提示（N265 用户可见症状）", async () => {
  const dom = await loadPopup([], async (msg) => {
    if (msg?.type === "SOURCE_STATE") return { success: false, error: "Unknown message type" };
    if (msg?.type === "SOURCE_LIST") {
      return { success: true, result: { sources: [], views: { coCreate: [] } } };
    }
    if (msg?.type === "PROBE_MULTI_PLATFORM_STATE") return { success: true, result: { states: [] } };
    return { success: true };
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const status = dom.window.document.getElementById("login-assist-status")?.textContent || "";
  assert.match(status, /chrome:\/\/extensions/, `提示里没有给出入口：${status}`);
  assert.match(status, /重新加载/, `提示里没有告诉人怎么修：${status}`);
  assert.doesNotMatch(status, /^探测失败：Unknown message type$/, "不要把旧 SW 症状伪装成普通探测失败");
});

test("★ 新按钮必须有暗色背景，不能是白底白字（真机截图抓到）", () => {
  const css = read("../public/theme.css");
  for (const selector of [".source-add", ".source-complete", ".source-edit", ".source-edit-body button", ".source-form-actions button"]) {
    assert.ok(css.includes(selector), `theme.css 缺 ${selector}`);
  }
  const block = css.slice(css.indexOf(".source-add,\n.source-complete"), css.indexOf(".source-add { margin"));
  assert.match(block, /background: var\(--pp-surface-2\)/);
  assert.match(block, /color: var\(--pp-text\)/);
  assert.match(block, /min-height: 28px/);
});

test("★ popup 有「新增 / 测试 / 保存 / 编辑 / 删除 / 重新登录 / 完成」七个按钮", () => {
  const html = read("../public/popup.html");
  const js = read("../public/popup.js");
  for (const id of ["source-add-btn", "source-form", "source-url", "source-test-btn", "source-save-btn", "source-test-result"]) {
    assert.ok(html.includes(`id="${id}"`), `popup.html 缺 ${id}`);
  }
  for (const label of ["编辑", "删除", "重新登录", "完成"]) {
    assert.ok(js.includes(`textContent = '${label}'`) || js.includes(`textContent = '${label}'`), `popup.js 缺按钮 ${label}`);
  }
});

// ── 列举 / 完成 / 删除 ──────────────────────────────────────────────

test("SOURCE_LIST 返回两状态字段（缺一不可）", async () => {
  const api = fakeApi();
  const res = await handleSourceEvent({ type: "SOURCE_LIST" }, api);
  assert.equal(res.success, true);
  assert.equal(res.result.sources.length, 9);
  for (const s of res.result.sources) {
    assert.ok("loginCompletedAt" in s && "cache" in s);
    for (const key of ["role", "enabled", "active", "canLogin", "canCoCreate"]) {
      assert.ok(key in s, `统一视图缺字段 ${key}`);
    }
  }
});

test("★ SOURCE_LIST 三视图共用一份清单，enabled 来自设置而非注册表", async () => {
  const api = fakeApi({ settings: { platforms: { yuanbao: false } } });
  const res = await handleSourceEvent({ type: "SOURCE_LIST" }, api);
  const { sources, views, activeIds } = res.result;

  assert.equal(views.settings.length, 9);
  assert.equal(views.login.length, 9);
  assert.equal(sources.length, views.settings.length, "设置视图与源管理器必须是同一份清单");
  assert.deepEqual(
    views.coCreate.map((s) => s.id).sort(),
    ["chatglm", "deepseek", "yiyan"],
    "yuanbao 被设置停用，不该出现在共创视图",
  );
  assert.ok(activeIds.includes("yuanbao"), "治理白名单仍由生产白名单决定，不受 UI 开关改写");
});

test("★ SOURCE_DELETE 只移清单，档案保留（可再次新增承接）", async () => {
  const api = fakeApi();
  const del = await handleSourceEvent({ type: "SOURCE_DELETE", id: "duck" }, api);
  assert.equal(del.success, true);
  assert.equal(del.result.archived, true);
  const list = await handleSourceEvent({ type: "SOURCE_LIST" }, api);
  assert.ok(!list.result.sources.some((s) => s.id === "duck"));
  assert.ok(!list.result.views.settings.some((s) => s.id === "duck"), "删除必须同时退出设置页视图");
  const saved = await api.storage.local.get(null);
  assert.ok(saved[REGISTRY_KEY].entries.duck, "档案被删掉了 —— 缓存承接会失效");
});

test("SOURCE_MARK_LOGIN_DONE 写时间戳，不改缓存", async () => {
  const api = fakeApi();
  const res = await handleSourceEvent({ type: "SOURCE_MARK_LOGIN_DONE", id: "gemini" }, api);
  assert.equal(res.success, true);
  assert.ok(res.result.loginCompletedAt);
});

// ── TEST 只采证据 ───────────────────────────────────────────────────

test("★ SOURCE_TEST 返回原始信号与实测判据，不保存新源", async () => {
  const api = fakeApi({
    injected: { url: "https://example.com/", title: "Example", bodyLen: 120, loginHits: ["请先登录"], logoutHits: [], hasComposer: false, loginWallNodes: [] },
  });
  const res = await handleSourceEvent({ type: "SOURCE_TEST", url: "https://example.com/" }, api);
  assert.equal(res.success, true);
  assert.equal(res.result.verdict, "dom-signals", "动态注入 ⇒ 只能给保守 DOM 提示");
  assert.equal(res.result.canJudgeLogin, true, "有登录提示时才能判为未登录");
  assert.equal(res.result.signals.loginHits[0], "请先登录");
  assert.equal(res.result.via, "injected", "任意 URL 没 content script ⇒ 必须动态注入");
  assert.ok(api.calls.create.length > 0, "测试要开标签页采样");
  assert.ok(api.calls.remove.length > 0, "测试开的标签页要关掉");

  const list = await handleSourceEvent({ type: "SOURCE_LIST" }, api);
  assert.ok(!list.result.sources.some((s) => s.host === "example.com"), "测试绝不能顺手保存");
});

test("SOURCE_TEST 拒绝 IP / 非 http URL", async () => {
  const api = fakeApi();
  for (const url of ["https://127.0.0.1/", "chrome://extensions", "not a url"]) {
    const res = await handleSourceEvent({ type: "SOURCE_TEST", url }, api);
    assert.equal(res.success, false, `${url} 不该通过`);
  }
});

test("★ 已有标签页时 TEST 复用，不关别人的页面", async () => {
  const api = fakeApi({ tabs: [{ id: 42, url: "https://example.com/" }], injected: { url: "https://example.com/", loginHits: [], logoutHits: [], hasComposer: true } });
  const res = await handleSourceEvent({ type: "SOURCE_TEST", url: "https://example.com/" }, api);
  assert.equal(res.success, true);
  assert.equal(api.calls.create.length, 0);
  assert.equal(api.calls.remove.length, 0, "不能关掉用户原有的标签页");
});

// ── 动态注入的判据 ──────────────────────────────────────────────────

test("signalToCache：有登录提示 ⇒ invalid（带原因）", () => {
  const c = signalToCache({ loginHits: ["请先登录"], logoutHits: [], hasComposer: true });
  assert.equal(c.state, CACHE_STATE.INVALID);
  assert.match(c.evidence, /请先登录/);
});

test("signalToCache：只有退出入口 / 输入框 ⇒ valid；啥都没有 ⇒ unknown", () => {
  assert.equal(signalToCache({ loginHits: [], logoutHits: ["退出登录"], hasComposer: false }).state, CACHE_STATE.VALID);
  assert.equal(signalToCache({ loginHits: [], logoutHits: [], hasComposer: true }).state, CACHE_STATE.VALID);
  const unknown = signalToCache({ loginHits: [], logoutHits: [], hasComposer: false });
  assert.equal(unknown.state, CACHE_STATE.UNKNOWN);
  assert.match(unknown.evidence, /判不了/);
});

test("signalToCache：content script 的 loggedIn:false 不被误判为 unknown", () => {
  const c = signalToCache({ loggedIn: false, signal: "auth-path", evidence: "URL 仍在认证路径" });
  assert.equal(c.state, CACHE_STATE.INVALID);
  assert.equal(c.signal, "auth-path");
});

// ── 域名边界 ────────────────────────────────────────────────────────

test("findTabsForHost：子域算，相邻域名不算", async () => {
  const tabs = [
    { id: 1, url: "https://www.duck.ai/chat" },
    { id: 2, url: "https://duck.ai.evil.com/" },
    { id: 3, url: "https://notduck.ai/" },
  ];
  const found = await findTabsForHost("duck.ai", { query: async () => tabs });
  assert.deepEqual(found.map((t) => t.id), [1]);
});

test("collectPageSignals 是纯 DOM 读取函数（注入体里不许有 chrome API）", () => {
  const src = collectPageSignals.toString();
  assert.ok(!/chrome\./.test(src), "注入到页面的函数不能碰 chrome API");
  assert.ok(src.includes("loginHits") && src.includes("hasComposer"));
});

test("★ 无 host 权限时降级到 tab-level，绝不猜登录态（实测 N265）", async () => {
  const api = fakeApi({
    tabs: [{ id: 33, url: "https://example.com/", title: "Example Domain", status: "complete" }],
    injected: null,
  });
  // 让 scripting 抛「权限不足」的错
  api.scripting.executeScript = async () => {
    throw new Error("Cannot access contents of the page. Extension manifest must request permission to access the respective host.");
  };
  const res = await handleSourceEvent({ type: "SOURCE_TEST", url: "https://example.com/" }, api);
  assert.equal(res.success, true, "降级后测试仍要成功，报告通路信息");
  assert.equal(res.result.via, "tab-level");
  assert.equal(res.result.signals.domProbeBlocked, true);
  assert.match(res.result.signals.blockReason, /permission/);
  const cache = signalToCache(res.result.signals);
  assert.equal(cache.state, CACHE_STATE.UNKNOWN, "判不了就是 unknown，不许写成未登录");
  assert.match(cache.evidence, /example\.com/);
  assert.equal(res.result.verdict, "opened-only");
  assert.equal(res.result.canJudgeLogin, false, "只开得了标签页 ⇒ 必须让人点「完成」确认");
  assert.match(res.result.note, /人工确认/);
});

// ── 实测判据（N265 之后固化）────────────────────────────────────────

test("describeTestResult：三种路径的能力不同，不许混为一谈", () => {
  assert.deepEqual(
    {
      verdict: describeTestResult({ via: "tab-level", result: { domProbeBlocked: true } }).verdict,
      can: describeTestResult({ via: "tab-level", result: { domProbeBlocked: true } }).canJudgeLogin,
    },
    { verdict: "opened-only", can: false },
  );
  const site = describeTestResult({ via: "content-script", result: { loggedIn: false } });
  assert.equal(site.verdict, "site-verdict");
  assert.equal(site.canJudgeLogin, true);
  assert.equal(site.cacheHint, CACHE_STATE.INVALID);
  const inconclusive = describeTestResult({
    via: "injected",
    result: { loginHits: [], logoutHits: [], hasComposer: false },
  });
  assert.equal(inconclusive.verdict, "dom-signals");
  assert.equal(inconclusive.canJudgeLogin, false);
  assert.equal(inconclusive.cacheHint, CACHE_STATE.UNKNOWN);
});

test("★ 事件失败带 stage，避免「降级写了却跑旧代码」时只能猜", async () => {
  const src = read("../src/background/source-manager.js");
  assert.ok(src.includes('stage: "open-tab"'));
  assert.ok(src.includes('stage: "probe-tab"'));
  const api = fakeApi();
  api.tabs.create = async () => { throw new Error("boom"); };
  const res = await handleSourceEvent({ type: "SOURCE_TEST", url: "https://example.com/" }, api);
  assert.equal(res.success, false);
  assert.equal(res.stage, "open-tab");
  assert.equal(res.error, "boom");
});

test("★ 走查必须覆盖默认隐藏的编辑区与新增表单（N262 同类盲区）", () => {
  const walk = read("./real-machine/walkthrough-interaction-full.mjs");
  assert.ok(walk.includes('name: "popup/服务源编辑展开"'));
  assert.ok(walk.includes('expect: \'[data-testid^="source-edit-"] button\''));
  assert.ok(walk.includes("name: \"popup/新增源表单\""));
  assert.ok(walk.includes('expect: "#source-form #source-url"'));
  // 不能因为「展开表单」就真点测试/保存：那会开标签页或写注册表
  const formState = walk.slice(walk.indexOf("popup/新增源表单"), walk.indexOf("popup/新增源表单") + 500);
  assert.ok(!formState.includes("source-test-btn\").click"), "走查不许在 reach 里点「测试」");
  assert.ok(!formState.includes("source-save-btn\").click"), "走查不许在 reach 里点「保存」");
  // type=url 以前不在 fill 白名单里 ⇒ 只 click，必然 blind（填了却读不到变化）
  assert.ok(walk.includes('el.type === "url"'), "URL 输入框必须走 fill 通道");
  assert.ok(!walk.includes('"/tmp/ai-collab-interaction-profile"'), "走查不许复用会缓存旧 SW 的 profile");
  assert.ok(walk.includes("ai-collab-interaction-${process.pid}"), "走查每轮必须全新 profile");
});

test("★ 真机探针的 profile 跟构建产物绑定，防止旧扩展缓存冒充新代码", () => {
  const probe = read("./real-machine/source-test-probe.mjs");
  assert.ok(probe.includes("BUILD_STAMP"), "探针必须按 build 时间戳换 profile");
  assert.ok(probe.includes("mtimeMs"), "BUILD_STAMP 必须来自 dist/service-worker.js 的 mtime");
  assert.ok(!probe.includes('"/tmp/ai-collab-source-test-profile"'), "不许再用固定 profile");
});
