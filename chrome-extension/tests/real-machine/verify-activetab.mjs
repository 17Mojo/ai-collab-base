/**
 * 读「activeTab 授权后能不能拿到 url」—— 真机、真授权、结构化证据。
 *
 * ## 为什么不是之前的 probe-activetab.mjs
 *
 * 那个探针从 **service worker 里**调 `chrome.action.openPopup()`，试图用程序
 * 模拟「用户点图标」。它失败了（不抛错也不弹出），但它失败的其实只是
 * 「程序化点图标」这一件事，**不等于 activeTab 不工作**。
 *
 * 这两件事可以解耦：activeTab 的授权只需要一次**真实用户手势**，而手势由人给；
 * 我负责的是「授权之后 url 到底读不读得到」。人可以点，我不能点 —— 那就分工。
 *
 * ## 判据为什么是 url 字符串而不是截图
 *
 * 截图只能证明「界面上显示了某句话」，而我们要回答的是
 * 「`chrome.tabs.query` 返回的 `url` 是 null 还是真地址」。
 * 前者要人去读图，后者是一行可比对的数据，还能直接喂给 `parseNotebookUrl`。
 *
 * ## 关键前提：读的时候 popup 必须还开着
 *
 * activeTab 授权持续到**该标签页导航或关闭**，与 popup 开关无关；但 popup 一旦关掉，
 * service worker 可能被回收，就没法 evaluate 了。所以脚本要求「点完不要关」。
 *
 * 用法：
 *   node tests/real-machine/verify-activetab.mjs --label=before        # 点图标之前
 *   （此时请人在浏览器里点一下扩展图标，popup 别关）
 *   node tests/real-machine/verify-activetab.mjs --label=after-gesture # 点完之后
 *
 * ## 为什么它「只连不导航」，却还是要在这里写明
 *
 * 本仓的 `frozen-platform-guard.test.mjs` 把 `connectOverCDP` 当成「会打开站点页面」的特征，
 * 于是这个脚本会被要求接冻结闸门。可它**从不导航**：只读已开浏览器的 tab 列表。
 * 给它塞一个空 `guardPlatforms({})` 能让静态检查变绿 —— 但那是一枚假闸门，
 * 正是这道守卫本身要防的东西。所以改成显式登记为 `READ_ONLY_ATTACH`，
 * 并用「不许出现 `.goto(` 与站点 URL」这条兜底断言证明它确实够不到站点。
 */

import { chromium } from "playwright";
import { writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { HOST_URL, probeHost } from "./browser-host.mjs";

// 证据落 `.runtime/`（gitignored）：它是机器本地的运行产物，不是源码
const OUT_DIR = resolve(import.meta.dirname, "../../.runtime/activetab-evidence");
const label = (process.argv.find((a) => a.startsWith("--label=")) || "--label=run").split("=")[1];

const host = await probeHost();
if (!host) {
  console.error("✗ 常驻实例不在。先 `node tests/real-machine/browser-host.mjs serve`（后台）。");
  process.exit(2);
}
console.log(`[host] ${host.browser} @ ${HOST_URL}`);

const browser = await chromium.connectOverCDP(HOST_URL);
const context = browser.contexts()[0];

/**
 * 找到扩展的 service worker。
 *
 * 三种情况：已经醒着（用户刚点过图标 ⇒ 大概率是这种）、睡着、Playwright 看不到。
 * 睡着时**不去打开扩展页面来唤醒** —— 那会把活动标签页换成扩展页，
 * 反而破坏「正在测的那个 tab 是不是 active」的前提。宁可报「醒不来」。
 */
async function findSw(timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const sws = context.serviceWorkers();
    if (sws.length) return { sw: sws[0], how: "serviceWorkers()" };
    await new Promise((r) => setTimeout(r, 400));
  }
  return { sw: null, how: "none" };
}

const { sw, how } = await findSw();

// 即使 SW 找不到，也要把「标签页那条数据」拿到 —— 它是主判据
const tabs = context.pages().map((p) => ({ url: p.url() }));

let probe = null;
if (sw) {
  try {
    probe = await sw.evaluate(async () => {
      const active = await chrome.tabs.query({ active: true, currentWindow: true });
      const all = await chrome.tabs.query({});
      const manifest = chrome.runtime.getManifest();
      return {
        activeTab: active[0]
          ? {
              id: active[0].id,
              url: active[0].url ?? null,
              title: active[0].title ?? null,
              windowId: active[0].windowId,
            }
          : null,
        allTabs: all.map((t) => ({ id: t.id, url: t.url ?? null, active: t.active })),
        permissions: manifest.permissions || [],
        hostPermissions: manifest.host_permissions || [],
        hasTabsPermission: (manifest.permissions || []).includes("tabs"),
      };
    });
  } catch (e) {
    probe = { error: String(e?.message || e) };
  }
}

const payload = {
  at: new Date().toISOString(),
  label,
  host: { browser: host.browser, url: HOST_URL },
  swFound: Boolean(sw),
  swHow: how,
  playwrightPages: tabs,
  probe,
};

mkdirSync(OUT_DIR, { recursive: true });
const out = resolve(OUT_DIR, `activetab-${label}.json`);
writeFileSync(out, JSON.stringify(payload, null, 1));

console.log(`\n[label] ${label}`);
console.log(`[sw] ${sw ? "找到" : "未找到"}（${how}）`);
if (probe?.error) console.log(`[probe] 报错：${probe.error}`);
if (probe?.activeTab) {
  const u = probe.activeTab.url;
  console.log(`[activeTab] id=${probe.activeTab.id}  url=${u === null ? "null（读不到）" : u}`);
  console.log(`[activeTab] title=${probe.activeTab.title === null ? "null" : probe.activeTab.title}`);
  console.log(`[permissions] ${JSON.stringify(probe.permissions)}`);
  console.log(`[hasTabs] ${probe.hasTabsPermission}（false 才说明「只靠 activeTab」这个前提成立）`);
} else if (!probe) {
  console.log("[activeTab] 读不到 —— service worker 未找到，无法 evaluate");
}
console.log(`\n[out] ${out}`);

await browser.close().catch(() => {});
