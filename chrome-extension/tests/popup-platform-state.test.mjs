/**
 * 多平台面板的「谁能用」状态（N180）
 *
 * ## 用户原话与对应的改造
 *
 * 2026-11-25 用户提了三点，本质是同一件事 —— 面板此前**不知道任何状态**：
 *
 * | 用户说的 | 改前 | 改后 |
 * |---|---|---|
 * | 「默认全勾要改」 | 4 个平台一律 `checked = true` | 只勾**已登录**的；探测回来前一个都不勾 |
 * | 「补备注活跃状态」 | 只有平台名 | 每行带「已登录 / 未登录 / 未打开 / 状态未知」 |
 * | 「平台的增删都无法操作」 | 只能勾选，没有任何出口 | 未登录/未打开的行带「去登录 / 打开」按钮 |
 * | 「首次用户登录没考虑」 | 一句静态文案 | 按状态给三句引导，一个都没开时是首次使用引导 |
 *
 * ## 一条容易被做错的规则
 *
 * 「已登录」不等于「可以点」。`loggedIn === null`（探测失败 / 页面没加载完）
 * **不能**当成已登录 —— 那样又会退回「勾了却发不出去」。也不能当成未登录 ——
 * 会误伤。所以它单独一档：不勾、显示「状态未知」，让用户自己决定。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const EXT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HTML = readFileSync(join(EXT_ROOT, "public", "popup.html"), "utf-8");
const POPUP_JS = readFileSync(join(EXT_ROOT, "public", "popup.js"), "utf-8");
const LABELS_JS = readFileSync(join(EXT_ROOT, "public", "pack-field-labels.js"), "utf-8");

const IDS = ["yuanbao", "chatglm", "yiyan", "deepseek"];

/**
 * 加载 popup，并让「探测平台状态」返回指定结果。
 * @param {Array<{platformId: string, opened: boolean, loggedIn: boolean|null}>} states
 */
async function load(states) {
  const dom = new JSDOM(HTML, { url: "https://localhost/", runScripts: "outside-only" });
  const { window } = dom;
  const sent = [];
  window.chrome = {
    storage: { local: { get: async () => ({ packs: [] }) } },
    runtime: {
      lastError: null,
      getURL: (p) => `chrome-extension://fake/${p}`,
      sendMessage: async (msg) => {
        sent.push(msg);
        if (msg?.type === "PROBE_MULTI_PLATFORM_STATE") {
          return { success: true, result: { states: states.map((s) => ({ ...s })) } };
        }
        if (msg?.type === "OPEN_PLATFORM_TAB") {
          return { success: true, tabId: 42, reused: false };
        }
        return { success: true };
      },
    },
    tabs: { query: async () => [], sendMessage: async () => ({}) },
  };

  window.eval(LABELS_JS);
  window.eval(POPUP_JS);
  // probeMultiPlatformStates 是异步的：多轮微任务让它跑完
  for (let i = 0; i < 12; i += 1) await new Promise((r) => setTimeout(r, 0));

  const doc = window.document;
  const rowOf = (id) => doc.querySelector(`.platform-row[data-platform="${id}"]`);
  return {
    dom,
    window,
    doc,
    sent,
    rowOf,
    stateOf(id) {
      const row = rowOf(id);
      return {
        checked: row.querySelector("input[data-platform]").checked,
        badge: row.querySelector(".platform-badge").textContent.trim(),
        badgeState: row.querySelector(".platform-badge").dataset.state,
        btnHidden: row.querySelector(".platform-open").hidden,
        btnText: row.querySelector(".platform-open").textContent.trim(),
      };
    },
    hint: () => (doc.getElementById("multi-platform-site-hint")?.textContent || "").trim(),
  };
}

test("N180：已登录的平台才默认勾选（不再一律全勾）", async () => {
  const p = await load([
    { platformId: "yuanbao", opened: true, loggedIn: true },
    { platformId: "chatglm", opened: true, loggedIn: false },
    { platformId: "yiyan", opened: false, loggedIn: null },
    { platformId: "deepseek", opened: true, loggedIn: true },
  ]);

  assert.equal(p.stateOf("yuanbao").checked, true, "已登录的应当勾上");
  assert.equal(p.stateOf("deepseek").checked, true, "已登录的应当勾上");
  assert.equal(p.stateOf("chatglm").checked, false, "未登录的不该默认参与发送");
  assert.equal(p.stateOf("yiyan").checked, false, "没打开的更不该");
});

test("N180：四种状态各有自己的徽标（不是只有「开/关」）", async () => {
  const p = await load([
    { platformId: "yuanbao", opened: true, loggedIn: true },
    { platformId: "chatglm", opened: true, loggedIn: false },
    { platformId: "yiyan", opened: false, loggedIn: null },
    { platformId: "deepseek", opened: true, loggedIn: null },
  ]);

  assert.equal(p.stateOf("yuanbao").badge, "已登录");
  assert.equal(p.stateOf("chatglm").badge, "未登录");
  assert.equal(p.stateOf("yiyan").badge, "未打开");
  assert.equal(
    p.stateOf("deepseek").badge,
    "状态未知",
    "探测失败必须是单独一档 —— 猜成已登录会白发，猜成未登录会误伤",
  );
});

test("N180：只有可用状态才藏掉按钮；未登录/未打开必须给出出口", async () => {
  const p = await load([
    { platformId: "yuanbao", opened: true, loggedIn: true },
    { platformId: "chatglm", opened: true, loggedIn: false },
    { platformId: "yiyan", opened: false, loggedIn: null },
    { platformId: "deepseek", opened: true, loggedIn: null },
  ]);

  assert.equal(p.stateOf("yuanbao").btnHidden, true, "已登录就没有事情要做了");
  // ⚠️ 只有 btnText 不够：`hidden` 的元素照样读得到 textContent。
  // 变异「所有状态都不给动作按钮」第一轮就是这么存活的 ——
  // 文案全对，但按钮全被藏起来。必须同时断言可见性。
  assert.equal(p.stateOf("chatglm").btnHidden, false, "未登录必须有一个**看得见**的出口");
  assert.equal(p.stateOf("chatglm").btnText, "去登录");
  assert.equal(p.stateOf("yiyan").btnHidden, false, "未打开必须有一个**看得见**的出口");
  assert.equal(p.stateOf("yiyan").btnText, "打开");
  assert.equal(p.stateOf("deepseek").btnHidden, false, "状态未知也该给个看得见的出口");
  assert.equal(p.stateOf("deepseek").btnText, "去登录", "状态未知也该给个去看一眼的出口");
});

test("N180：点「打开」会真的去请求后台开页面（接上此前零调用的 openPlatformTab）", async () => {
  const p = await load(IDS.map((id) => ({ platformId: id, opened: false, loggedIn: null })));
  const btn = p.rowOf("yuanbao").querySelector(".platform-open");
  btn.click();
  await new Promise((r) => setTimeout(r, 0));

  const asked = p.sent.filter((m) => m.type === "OPEN_PLATFORM_TAB");
  assert.equal(asked.length, 1, `应当只发一次 OPEN_PLATFORM_TAB，实际 ${asked.length}`);
  assert.equal(asked[0].platformId, "yuanbao");
});

test("N180：一个都没打开时给「第一次用」的引导（跑起来+登录+回来）", async () => {
  const p = await load(IDS.map((id) => ({ platformId: id, opened: false, loggedIn: null })));
  const hint = p.hint();
  assert.match(hint, /第一次用/, `首次使用要有引导，实际「${hint}」`);
  assert.match(hint, /打开/, "要告诉用户点哪个");
  assert.match(hint, /登录/, "要告诉用户接下来做什么");
});

test("N180：开了但都没登录时，引导改成「去登录」而不是「去打开」", async () => {
  const p = await load(
    IDS.map((id) => ({ platformId: id, opened: true, loggedIn: false })),
  );
  const hint = p.hint();
  assert.match(hint, /去登录/, `此时缺的是登录不是打开，实际「${hint}」`);
  assert.doesNotMatch(hint, /第一次用/, "已经打开过平台了，不该再说第一次用");
});

test("N180：有已登录平台时，引导变成一句确认（不再教学）", async () => {
  const p = await load([
    { platformId: "yuanbao", opened: true, loggedIn: true },
    { platformId: "chatglm", opened: false, loggedIn: null },
    { platformId: "yiyan", opened: false, loggedIn: null },
    { platformId: "deepseek", opened: false, loggedIn: null },
  ]);
  const hint = p.hint();
  assert.match(hint, /已勾选已登录的平台/, `实际「${hint}」`);
  // 只排除「教学口吻」。不能顺手把「去登录」也排掉 ——
  // 那句文案里它是**按钮名**（「没勾的可以点『打开 / 去登录』补上」），
  // 排掉它等于要求文案不能提到按钮，纯属过严。
  assert.doesNotMatch(hint, /第一次用/, "已经有能用的平台了，不用再教学");
});

test("N180：探测结果为空/失败时不许崩，也不许悄悄勾上任何平台", async () => {
  const p = await load([]);
  // states 为空 ⇒ 每个平台都没有状态记录 ⇒ 一律按「未打开」
  for (const id of IDS) {
    assert.equal(p.stateOf(id).checked, false, `${id} 在没有任何状态时不该被勾上`);
    assert.equal(p.stateOf(id).badge, "未打开");
  }
  assert.ok(p.hint().length > 0, "没有状态时仍然要有一句话");
});
