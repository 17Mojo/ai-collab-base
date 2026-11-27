/**
 * page-nav.js 的行为测试（P0-2 / P0-3）
 *
 * ## 为什么这几条必须存在
 *
 * `page-nav.js` 的失败模式全是**静默的**：按钮点了没反应、tab 越点越多，
 * 页面上不报错、控制台只留一行日志、别的测试也不红。两条都是真机上踩出来的：
 *
 * 1. `openOrFocus` 收到的是相对路径（`pack-editor.html?from=popup`），
 *    而 `new URL(相对路径)` 不带 base 会直接抛 `TypeError`。
 *    第一版就是这样：真机点「管理 Pack」什么都不发生，
 *    单测里只表现为 `opened.length === 0`。
 * 2. 用 `chrome.tabs.query({})` 反查 URL 判同 —— **没有 `tabs` 权限时
 *    `tab.url` 恒为 null**（真机实测 `{id, url:null, pendingUrl:null, title:null}`），
 *    于是任何反查都匹配不上，每次点击都新建 tab（NAV-03 就是这么红的：
 *    连点两次，编辑器 tab 数 = 2）。
 *
 * ## 桩为什么照着「没有 tabs 权限」来搭
 *
 * 下面 `chrome.tabs.query` 返回的 tab **故意不带 url**。带上就会比真机宽松，
 * 正好放过第 2 类 bug —— 那种测试平时全绿、上机才发现功能没生效。
 *
 * @file
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(join(resolve(HERE, ".."), "public", "page-nav.js"), "utf-8");

/**
 * 造一个装了 page-nav.js 的窗口。
 *
 * @param {object} options
 * @param {string} [options.search] 当前页的查询串（含 `?`）
 * @param {object|null} [options.current] `chrome.tabs.getCurrent` 的返回
 * @param {Record<string, number>} [options.registry] session 里已有的登记表
 * @param {Record<string, object>} [options.liveTabs] `tabs.get` 能查到的 tab：id → tab
 * @returns {{window: Window, calls: object, session: object}}
 */
function makeWindow({ search = "", current = null, registry = {}, liveTabs = {} } = {}) {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: `chrome-extension://abcid/pack-editor.html${search}`,
    runScripts: "outside-only",
  });
  const calls = { update: [], create: [], remove: [], windowUpdate: [], get: [] };
  const session = { ...registry };

  dom.window.chrome = {
    runtime: { getURL: (p) => `chrome-extension://abcid/${p}` },
    storage: {
      session: {
        get: async (key) => ({ [key]: { ...session } }),
        set: async (obj) => {
          Object.assign(session, obj["pp.openPages"] || {});
        },
      },
    },
    tabs: {
      // 没有 tabs 权限：url 一律不可见，与真机一致
      query: async () => Object.keys(session).map((_, i) => ({ id: 100 + i })),
      getCurrent: async () => current,
      get: async (id) => {
        calls.get.push(id);
        const hit = liveTabs[id];
        if (hit === undefined) throw new Error(`No tab with id: ${id}.`);
        return hit;
      },
      update: async (id, props) => {
        calls.update.push({ id, props });
        return { id };
      },
      create: async (opts) => {
        calls.create.push(opts);
        return { id: 99 };
      },
      remove: async (id) => {
        calls.remove.push(id);
      },
    },
    windows: {
      update: async (id, props) => {
        calls.windowUpdate.push({ id, props });
      },
    },
  };

  dom.window.eval(SRC);
  return { window: dom.window, calls, session };
}

/**
 * 把 jsdom realm 里的对象拷回 Node realm。
 *
 * `assert.deepEqual` 会连原型一起比：页面脚本里创建的 `{id, props}` 属于
 * jsdom 那个 realm 的 Object.prototype，和本文件字面量的不是同一个，
 * 于是「看起来一模一样」却报 not equal（2026-11-27 实测 3 条）。
 * 跨 realm 断言一律先过一遍这一步，免得为了「相等」去放宽成 assert.ok。
 *
 * @param {unknown} value
 * @returns {unknown}
 */
function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

// ─────────────────────────────────────────────────────────────────────
// getFrom：来源判定
// ─────────────────────────────────────────────────────────────────────

test("getFrom：没有 from 参数时按 settings 处理（旧链接行为不变）", () => {
  const { window } = makeWindow({ search: "" });
  assert.equal(window.PageNav.getFrom(), "settings");
});

test("getFrom：读得出 from=popup", () => {
  const { window } = makeWindow({ search: "?from=popup" });
  assert.equal(window.PageNav.getFrom(), "popup");
});

test("getFrom：非法值不做猜测，回落到 settings", () => {
  const { window } = makeWindow({ search: "?from=unknown-page" });
  assert.equal(window.PageNav.getFrom(), "settings");
});

// ─────────────────────────────────────────────────────────────────────
// openOrFocus：复用 / 新建
// ─────────────────────────────────────────────────────────────────────

test("openOrFocus：相对路径不得抛错（第一版就死在这里）", async () => {
  const { window } = makeWindow();
  await assert.doesNotReject(
    () => window.PageNav.openOrFocus("pack-editor.html?from=popup"),
    "相对路径必须先补 base 再解析，否则 new URL 直接 TypeError",
  );
});

test("openOrFocus：登记表里的 tab 还活着 ⇒ 聚焦并返回 reused，不新建", async () => {
  const { window, calls } = makeWindow({
    registry: { "pack-editor.html": 5 },
    liveTabs: { 5: { id: 5, windowId: 1 } },
  });
  const result = await window.PageNav.openOrFocus("pack-editor.html?from=popup");

  assert.deepEqual(plain(result), { reused: true, navigated: false, tabId: 5 });
  assert.equal(calls.create.length, 0, "已有编辑器时必须复用，不许再开一个");
  assert.deepEqual(plain(calls.update), [{ id: 5, props: { active: true } }]);
  assert.deepEqual(plain(calls.windowUpdate), [{ id: 1, props: { focused: true } }]);
});

test("openOrFocus：复用时不带 url —— 换 URL 会重载页面、丢掉未保存的表单", async () => {
  const { window, calls } = makeWindow({
    registry: { "pack-editor.html": 5 },
    liveTabs: { 5: { id: 5 } },
  });
  await window.PageNav.openOrFocus("pack-editor.html?from=settings");

  assert.equal(
    Object.hasOwn(plain(calls.update)[0].props, "url"),
    false,
    "只有 from 参数时不许导航，否则复用 = 变相刷新 = 丢表单",
  );
});

test("openOrFocus：不凭 tabs.query 的 url 判同（没有 tabs 权限时 url 恒为 null）", async () => {
  // 这条钉的是真机踩到的坑。桩的 query 返回「看起来有 tab」但不带 url；
  // 登记表为空 ⇒ 必须走 create，不许凭空认领一个 tab。
  const { window, calls } = makeWindow({ registry: {}, liveTabs: {} });
  const result = await window.PageNav.openOrFocus("pack-editor.html?from=popup");

  assert.equal(result.reused, false);
  assert.equal(calls.create.length, 1);
});

test("openOrFocus：没有匹配 ⇒ 新建一次，且查询串没被吞掉", async () => {
  const { window, calls } = makeWindow({ registry: {}, liveTabs: {} });
  const result = await window.PageNav.openOrFocus("pack-editor.html?from=popup");

  assert.equal(result.reused, false);
  assert.equal(calls.create.length, 1);
  assert.equal(
    calls.create[0].url,
    "chrome-extension://abcid/pack-editor.html?from=popup",
    "getURL 之后再接查询串，否则 ? 可能被当成路径字符编码",
  );
});

test("openOrFocus：登记里的 tab 已经关了 ⇒ 清掉登记并新建", async () => {
  const { window, calls, session } = makeWindow({
    registry: { "pack-editor.html": 5 },
    liveTabs: {}, // 5 不在了 ⇒ tabs.get 抛错
  });
  const result = await window.PageNav.openOrFocus("pack-editor.html?from=popup");

  assert.equal(result.reused, false);
  assert.equal(calls.create.length, 1);
  assert.equal(session["pack-editor.html"], 99, "新 tab 必须登记进去，否则下次又开一个");
});

// ─────────────────────────────────────────────────────────────────────
// hasIntent：意图参数 vs 纯导航
// ─────────────────────────────────────────────────────────────────────

test("hasIntent：只有 from ⇒ 不是意图，复用时不导航", () => {
  const { window } = makeWindow();
  assert.equal(window.PageNav.hasIntent("pack-editor.html?from=settings"), false);
});

test("hasIntent：带 action ⇒ 是意图", () => {
  const { window } = makeWindow();
  assert.equal(window.PageNav.hasIntent("pack-editor.html?action=import&from=settings"), true);
});

test("hasIntent：没有查询串 ⇒ 不是意图", () => {
  const { window } = makeWindow();
  assert.equal(window.PageNav.hasIntent("pack-editor.html"), false);
});

test("openOrFocus：带意图参数复用已有 tab ⇒ 必须真的导航过去，否则查询串被静默吞掉", async () => {
  // 2026-11-27 实测：点设置页「导入」，编辑器 tab 已存在 ⇒ 只聚焦不换 URL，
  // 用户看到的是上次的列表页，导入区没展开、也没有任何报错。
  const { window, calls } = makeWindow({
    registry: { "pack-editor.html": 5 },
    liveTabs: { 5: { id: 5 } },
  });
  const result = await window.PageNav.openOrFocus("pack-editor.html?action=import&from=settings");

  assert.equal(result.reused, true);
  assert.equal(result.navigated, true);
  assert.deepEqual(plain(calls.update), [
    {
      id: 5,
      props: { url: "chrome-extension://abcid/pack-editor.html?action=import&from=settings", active: true },
    },
  ]);
  assert.equal(calls.create.length, 0, "仍然只保留 1 个 tab");
});

// ─────────────────────────────────────────────────────────────────────
// registerSelf：让「设置页在哪」有答案
// ─────────────────────────────────────────────────────────────────────

test("registerSelf：把自己的 tabId 写进登记表（设置页只能靠自报）", async () => {
  const { window, session } = makeWindow({ current: { id: 77 } });
  const id = await window.PageNav.registerSelf();

  assert.equal(id, 77);
  assert.equal(session["pack-editor.html"], 77);
});

test("registerSelf：拿不到当前 tab 时返回 null，不写脏登记", async () => {
  const { window, session } = makeWindow({ current: null });
  const id = await window.PageNav.registerSelf();

  assert.equal(id, null);
  assert.deepEqual(session, {});
});

// ─────────────────────────────────────────────────────────────────────
// leaveEditor：两种来源两种落法
// ─────────────────────────────────────────────────────────────────────

test("leaveEditor('popup')：关掉当前 tab，不去设置页", async () => {
  const { window, calls } = makeWindow({
    current: { id: 42 },
    registry: { "pack-editor.html": 42 },
    liveTabs: { 42: { id: 42 } },
  });
  const action = await window.PageNav.leaveEditor("popup");

  assert.equal(action, "closed");
  assert.deepEqual(plain(calls.remove), [42]);
  assert.equal(calls.update.length, 0, "弹窗来源没有来源页，不许把用户送去设置页");
});

test("leaveEditor('settings')：已有设置页 ⇒ 聚焦它并关掉编辑器，不留重复 tab", async () => {
  const { window, calls } = makeWindow({
    current: { id: 42 },
    registry: { "settings.html": 43, "pack-editor.html": 42 },
    liveTabs: { 42: { id: 42 }, 43: { id: 43, windowId: 1 } },
  });
  const action = await window.PageNav.leaveEditor("settings");

  assert.equal(action, "settings-focused");
  assert.deepEqual(plain(calls.update), [{ id: 43, props: { active: true } }]);
  assert.deepEqual(plain(calls.remove), [42], "编辑器 tab 必须关掉，否则越点越多");
});

test("★ leaveEditor('settings')：登记表里的设置页已经关掉 ⇒ 原地导航，不许把自己关掉", async () => {
  // 真机走查 E4b / Y9 抓到的就是这个（2026-11-27）：
  // 用户在设置页点「打开编辑器」→ 编辑器在新标签打开 → 关掉设置页 →
  // 回编辑器点「← 返回设置」。按钮写着「返回设置」，实际把自己关掉了，
  // 屏幕上什么都没留下。根因：登记表里的 tab id 已经死了，`tabs.get` 抛错，
  // 而这个 await 和外层 try 在同一个块里 ⇒ 直接跳 catch ⇒ `window.close()`，
  // 把下面「原地导航」的兜底整个跳过（那句注释写着「tab 已关会抛错 → 走下面」，
  // 但代码根本走不到下面）。
  const { window, calls } = makeWindow({
    current: { id: 42 },
    registry: { "settings.html": 43, "pack-editor.html": 42 }, // 43 已经关了
    liveTabs: { 42: { id: 42 } }, // 只剩编辑器自己
  });
  const action = await window.PageNav.leaveEditor("settings");

  assert.equal(action, "settings-inplace", "来源页已死时必须原地导航，不能落到 window.close()");
  assert.deepEqual(
    plain(calls.update),
    [{ id: 42, props: { url: "chrome-extension://abcid/settings.html" } }],
    "应把当前 tab 导航到设置页",
  );
  assert.equal(calls.remove.length, 0, "点「返回设置」却把页面关掉 = 用户什么都没得到");
});

test("leaveEditor('settings')：没有设置页 ⇒ 当前 tab 原地导航过去", async () => {
  const { window, calls } = makeWindow({
    current: { id: 42 },
    registry: {},
    liveTabs: {},
  });
  const action = await window.PageNav.leaveEditor("settings");

  assert.equal(action, "settings-inplace");
  assert.deepEqual(plain(calls.update), [
    { id: 42, props: { url: "chrome-extension://abcid/settings.html" } },
  ]);
  assert.equal(calls.remove.length, 0, "窗口里只有这一个 tab 时不许把它关掉");
});
