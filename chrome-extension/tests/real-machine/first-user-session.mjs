/**
 * 第一个扩展使用者：真人操作会话
 *
 * ## 它和既有真机脚本的区别
 *
 * 既有脚本走的是「脚本直接调 message」或「querySelector 之后 el.click()」——
 * 这证明了**代码路径**通，但证明不了**人走这条路会不会卡住**。本脚本刻意用
 * 人的动作序列：
 *
 *   - 鼠标：`mouse.move` 到元素中心（带中间点）再 down/up，不调 el.click()
 *   - 键盘：`keyboard.type` 逐字输入（带每字间隔），不直接设 value
 *   - 顺序：按新人真实的顺序走 —— 先看见什么、先点哪个、留空会怎样
 *
 * ## 两个模式，以及为什么必须有两个
 *
 * `MODE=no-tab`（默认）：什么都不先开，直接按新人第一反应操作。
 *   这条路径会失败 —— 而**失败本身就是要记录的现象**。
 *
 * `MODE=with-tab`：先开一个真实 AI 站点（默认元宝），再操作。
 *   这是 Pack 能跑通的前提条件，但**界面上没有任何地方说过这件事**。
 *
 * ## 一处刻意的失真（必须写在回执里）
 *
 * 真实弹窗不是标签页：用户点扩展图标时，活动标签页是他身后的 AI 站点页面。
 * 而我们只能用 `page.goto(popup.html)` 把它当标签页打开 —— 此时它自己就是
 * 「当前窗口的活动标签页」，`chrome.tabs.query({active:true,currentWindow:true})`
 * 会返回 popup 自己。
 *
 * 为了不让这个观测方式反过来污染被测对象，`MODE=with-tab` 会在 popup 页里
 * 把 `chrome.tabs.query` 的返回值改指真实 AI 标签页（仅此一处，事后还原）。
 * 除此之外鼠标、键盘、消息、service worker、内容脚本、AI 站点全是真的。
 *
 * ## 不属于它的事
 *
 * 不判 UI 是否符合规范（那是 ui-geometry / ax-tree / axe 的事），
 * 不碰多平台共创（那会真注入外部站点，是另一条链），不写回执。
 */

import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { guardPlatforms } from "./freeze-guard.mjs";
import { PLATFORMS } from "../platforms.mjs";

const MODE = process.env.MODE || "no-tab";
const PLATFORM = process.env.PLATFORM || "yuanbao";
const HOST = process.env.HOST_URL || "http://127.0.0.1:9223";
const TOPIC = process.env.FIRST_USER_TOPIC || "开源项目REA 是什么？代码分析并评估上下限";
const WAIT_SEC = Number(process.env.WAIT_SEC || 120);
const OUT = process.env.FIRST_USER_OUT || `.runtime/evidence/first-user-2026-11-25/run-${MODE}`;
mkdirSync(OUT, { recursive: true });

// 开站点之前必须过闸（红线：冻结站连浏览器都不启动）
if (MODE === "with-tab") {
  const guard = guardPlatforms({ platform: PLATFORM });
  console.log(`平台闸门: ${JSON.stringify(guard ?? { platform: PLATFORM, policy: "allowed" })}`);
}
const SITE_URL = PLATFORMS.find((p) => p.id === PLATFORM)?.url;

const steps = [];
function rec(step, data) {
  steps.push({ t: new Date().toISOString(), step, ...data });
  console.log(`\n### ${step}`);
  console.log(JSON.stringify(data, null, 2));
}

/** 鼠标移到元素中心再按下抬起（带中间点，模拟人的移动轨迹） */
async function humanClick(page, locator, label) {
  const box = await locator.boundingBox();
  if (!box) throw new Error(`「${label}」没有可见区域，点不到`);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x - 9, y - 7);
  await page.mouse.move(x, y, { steps: 6 });
  await page.mouse.down();
  await page.mouse.up();
  return { x: Math.round(x), y: Math.round(y), box: { w: Math.round(box.width), h: Math.round(box.height) } };
}

const STATUS_JS = `(document.getElementById('status')?.textContent || '').replace(/\\s+/g,' ').trim()`;

const browser = await chromium.connectOverCDP(HOST);
const ctx = browser.contexts()[0];

let extId = null;
for (const w of ctx.serviceWorkers()) {
  const m = w.url().match(/^chrome-extension:\/\/([^/]+)\//);
  if (m) extId = m[1];
}
if (!extId) throw new Error("没找到扩展 service worker —— 先确认 host 里扩展已加载");
console.log(`扩展 id: ${extId}   模式: ${MODE}   产出目录: ${OUT}`);

const page = await ctx.newPage();
// 真实 Chrome 弹窗是 400×600 上限；VIEW=400x600 才是「人真正看到的画幅」。
const [VW, VH] = (process.env.VIEW || "420x900").split("x").map(Number);
await page.setViewportSize({ width: VW, height: VH }).catch(() => {});
await page.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(1000);

// ── 可选：先开 AI 站点，再把目标标签页接上 ──
let tabWiring = null;
if (MODE === "with-tab") {
  const site = await ctx.newPage();
  await site.goto(SITE_URL, { waitUntil: "domcontentloaded" });
  await site.waitForTimeout(4000);
  const siteInfo = { url: site.url(), title: await site.title() };
  // popup 里的 tabs.query 此刻返回的就是刚打开的这个页面（它是活动标签页）
  const activeId = await page.evaluate(async () => {
    const t = await chrome.tabs.query({ active: true, currentWindow: true });
    return t?.[0]?.id ?? null;
  });
  // 一处失真：让 popup 以为活动标签页仍是那个 AI 站点页面（真实弹窗本来如此）
  await page.evaluate(async (id) => {
    const orig = chrome.tabs.query.bind(chrome.tabs);
    window.__restoreTabsQuery = () => { chrome.tabs.query = orig; };
    chrome.tabs.query = async (q) => {
      const all = await orig(q ?? {});
      if (q && q.active && q.currentWindow) return [{ ...(all[0] || {}), id }];
      return all;
    };
  }, activeId);
  await page.bringToFront();
  tabWiring = { ...siteInfo, aiTabId: activeId, patched: true };
  rec("S0 接线：打开 AI 站点并指向它", tabWiring);
}

// ── S1 初次打开：一个新人第一眼看到什么 ──
const firstSight = await page.evaluate(() => {
  const txt = (el) => (el?.textContent || "").replace(/\s+/g, " ").trim();
  return {
    heading: txt(document.querySelector("h1")),
    packCount: document.querySelectorAll("#packList .pack-item").length,
    packNames: [...document.querySelectorAll("#packList .pack-name")].map(
      (el) => el.childNodes[0]?.textContent?.trim() || txt(el),
    ),
    anyChecked: [...document.querySelectorAll('#packList input[type="radio"]')].some((r) => r.checked),
    inputPanelHidden: document.getElementById("pack-input-panel")?.hidden,
    status: txt(document.getElementById("status")),
    // 新人上来能不能看出「这东西还需要一个 AI 站点页面」？
    mentionsAiSite: /AI 站点|先打开|元宝|千问|标签页/.test(document.body.innerText),
    // 首屏实测（N175）：文档多高、各块占多少、哪些在视野外
    layout: (() => {
      const box = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return { top: Math.round(b.top), h: Math.round(b.height), inView: b.top < window.innerHeight && b.bottom > 0 };
      };
      return {
        viewport: `${window.innerWidth}x${window.innerHeight}`,
        docH: document.documentElement.scrollHeight,
        packList: box("#packList"),
        multi: box("#multi-platform-panel"),
        studio: box("#studio-panel"),
        status: box("#status"),
      };
    })(),
  };
});
rec("S1 初次打开", firstSight);
await page.screenshot({ path: `${OUT}/01-initial.png`, fullPage: true });

// ── S2 点第一张 Pack 卡（新人的默认动作：点最上面那个） ──
const clickInfo = await humanClick(page, page.locator("#packList .pack-item").first(), "第一张 Pack 卡");
await page.waitForTimeout(700);
const afterSelect = await page.evaluate(() => {
  const txt = (el) => (el?.textContent || "").replace(/\s+/g, " ").trim();
  const vis = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && !el.hidden;
  };
  return {
    cards: [...document.querySelectorAll("#packList .pack-item")].map((li) => ({
      name: txt(li.querySelector(".pack-name")?.childNodes[0] || li),
      radioChecked: li.querySelector('input[type="radio"]')?.checked,
      hasSelectedClass: li.classList.contains("selected"),
      badgeDisplay: (() => {
        const b = li.querySelector(".pack-badge");
        return b ? getComputedStyle(b).display : null;
      })(),
    })),
    inputPanelVisible: vis(document.getElementById("pack-input-panel")),
    fields: [...document.querySelectorAll("#pack-input-fields input[data-field]")].map((el) => ({
      key: el.dataset.field,
      label: txt(el.closest("label")),
      placeholder: el.getAttribute("placeholder") || "",
    })),
    runBtn: { text: txt(document.getElementById("run-pack-btn")), disabled: document.getElementById("run-pack-btn")?.disabled },
    status: txt(document.getElementById("status")),
  };
});
rec("S2 点第一张 Pack 卡", { clickInfo, ...afterSelect });
await page.screenshot({ path: `${OUT}/02-pack-selected.png`, fullPage: true });

// ── S3 留空直接点「运行 Pack」——新人最常见的误操作 ──
const runBtn = page.locator("#run-pack-btn");
rec("S3 留空直接运行", {
  runClick: await humanClick(page, runBtn, "运行 Pack（空着点）"),
  ...(await page.waitForTimeout(900).then(() =>
    page.evaluate(
      (js) => ({ status: eval(js), outputPanelHidden: document.getElementById("pack-output-panel")?.hidden }),
      STATUS_JS,
    ),
  )),
});
await page.screenshot({ path: `${OUT}/03-empty-run.png`, fullPage: true });

// ── S4 逐字输入主题 ──
const firstField = page.locator("#pack-input-fields input[data-field]").first();
await humanClick(page, firstField, "第一个输入框");
await page.waitForTimeout(200);
await page.keyboard.type(TOPIC, { delay: 45 });
await page.waitForTimeout(300);
rec("S4 输入主题", {
  field: await firstField.getAttribute("data-field"),
  typed: TOPIC,
  valueInDom: await firstField.inputValue(),
  runBtnDisabled: await runBtn.isDisabled(),
});
await page.screenshot({ path: `${OUT}/04-typed.png`, fullPage: true });

// ── S5 点运行，逐秒记状态，直到产出出现 / 明确失败 / 超时 ──
const runClick2 = await humanClick(page, runBtn, "运行 Pack");
await page.waitForTimeout(400);
// N173：点完立刻看按钮是不是变成了不可点（人只有在这里才会知道「它在跑」）
const runningState = await page.evaluate(() => {
  const b = document.getElementById("run-pack-btn");
  return { disabled: b?.disabled, label: (b?.textContent || "").trim() };
});
const timeline = [];
const t0 = Date.now();
let outcome = "timeout";
let shotRunning = false;
while (Date.now() - t0 < WAIT_SEC * 1000) {
  const s = await page.evaluate(
    (js) => {
      const el = document.getElementById("status");
      return {
        status: eval(js),
        statusClass: el?.className,
        statusColor: el ? getComputedStyle(el).color : null,
        outHidden: document.getElementById("pack-output-panel")?.hidden,
        outItems: document.querySelectorAll("#pack-output-fields > details").length,
      };
    },
    STATUS_JS,
  );
  timeline.push({ s: Math.round((Date.now() - t0) / 1000), ...s });
  if (!shotRunning && /执行中|等待|已发送|第/.test(s.status)) {
    await page.screenshot({ path: `${OUT}/05-running.png`, fullPage: true });
    shotRunning = true;
  }
  if (s.outItems > 0) { outcome = "output"; break; }
  if (/执行失败|失败:/.test(s.status)) { outcome = "failed"; break; }
  await page.waitForTimeout(1000);
}
if (outcome === "failed") await page.screenshot({ path: `${OUT}/05-failed.png`, fullPage: true });
// N172：结束后「人到底看不看得见结果」——滚没滚、在不在视野内
const afterRunView = await page.evaluate(() => {
  const inView = (el) => {
    if (!el || el.hidden) return null;
    const r = el.getBoundingClientRect();
    return r.top < window.innerHeight && r.bottom > 0;
  };
  const r = (el) => {
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { top: Math.round(b.top), bottom: Math.round(b.bottom) };
  };
  return {
    viewport: `${window.innerWidth}x${window.innerHeight}`,
    scrollY: Math.round(window.scrollY),
    statusRect: r(document.getElementById("status")),
    statusInView: inView(document.getElementById("status")),
    outputRect: r(document.getElementById("pack-output-panel")),
    outputInView: inView(document.getElementById("pack-output-panel")),
    btnLabel: (document.getElementById("run-pack-btn")?.textContent || "").trim(),
    btnDisabled: document.getElementById("run-pack-btn")?.disabled,
  };
});
await page.screenshot({ path: `${OUT}/05b-after-run-viewport.png` }); // 非 fullPage：人眼看到的那一屏
rec("S5 运行 Pack", {
  runClick: runClick2,
  runningState,
  outcome,
  waitedSec: Math.round((Date.now() - t0) / 1000),
  statusTrail: timeline
    .filter((x, i) => i === 0 || x.status !== timeline[i - 1].status)
    .map((x) => `[${x.s}s] ${x.status}`),
  finalStatusClass: timeline.at(-1)?.statusClass,
  finalStatusColor: timeline.at(-1)?.statusColor,
  afterRunView,
});

// ── S6 展开每个产出块，量长度 ──
//
// N174 之后产出面板里多了一层「中间产物」details（它自己没 data-field，
// 里面还嵌着子项）⇒ `locator('summary')` 会同时命中父块与子块，strict mode 直接抛。
// 改成「在页面里一次读结构」，再用坐标点它的直属 summary。
const shape = await page.evaluate(() => {
  const boxes = [...document.querySelectorAll("#pack-output-fields > details")];
  return boxes.map((d, i) => {
    const sum = d.querySelector(":scope > summary");
    const body = d.querySelector(":scope > [data-testid='output-text']");
    return {
      index: i,
      field: d.dataset.field || null,
      group: d.classList.contains("output-intermediate"),
      summary: (sum?.textContent || "").trim(),
      open: d.open,
      chars: (body?.textContent || "").length,
      head: (body?.textContent || "").replace(/\s+/g, " ").slice(0, 200),
      summaryBox: sum ? { x: sum.getBoundingClientRect().x, y: sum.getBoundingClientRect().y,
                          w: sum.getBoundingClientRect().width, h: sum.getBoundingClientRect().height } : null,
    };
  });
});
const outputs = [];
for (const b of shape) {
  if (!b.group && b.summaryBox) {
    // 用真实坐标点一下 summary（人的动作），再把展开后的状态读回来
    const { x, y, w, h } = b.summaryBox;
    await page.mouse.move(x + w / 2 - 8, y + h / 2 - 5);
    await page.mouse.move(x + w / 2, y + h / 2, { steps: 4 });
    await page.mouse.down();
    await page.mouse.up();
    await page.waitForTimeout(120);
  }
  outputs.push({
    field: b.field,
    label: b.summary,
    group: b.group,
    openBefore: b.open,
    openAfter: await page.evaluate((i) => document.querySelectorAll("#pack-output-fields > details")[i].open, b.index),
    chars: b.chars,
    head: b.head,
  });
}
const n = shape.filter((b) => !b.group).length;
if (n) await page.screenshot({ path: `${OUT}/06-output-expanded.png`, fullPage: true });
rec("S6 读产出", { blockCount: n, groupCount: shape.filter((b) => b.group).length, outputs });

// ── S7 复制按钮（新人拿到产出后第一件事） ──
//
// ⚠️ 必须先把块展开再点复制：折叠状态下 `.btn-copy` 不可见，按坐标点会**落到
// 别的东西上**。第一版就这么翻过车——S6 把成品块点折叠之后，这一下点中了
// 「导出 JSON」，状态显示「已导出 JSON」，而剪贴板里还是上一轮的旧内容。
let copyResult = null;
const openFirst = await page.evaluate(() => {
  const first = document.querySelector("#pack-output-fields > details:not(.output-intermediate)");
  if (!first) return null;
  if (!first.open) first.querySelector(":scope > summary")?.click();
  const btn = first.querySelector(":scope > .btn-copy");
  if (!btn) return null;
  const r = btn.getBoundingClientRect();
  return { field: first.dataset.field, box: { x: r.x, y: r.y, w: r.width, h: r.height } };
});
if (openFirst) {
  try {
    await page.waitForTimeout(120);
    const { x, y, w, h } = openFirst.box;
    await page.mouse.move(x + w / 2 - 6, y + h / 2 - 4);
    await page.mouse.move(x + w / 2, y + h / 2, { steps: 4 });
    await page.mouse.down();
    await page.mouse.up();
    await page.waitForTimeout(400);
    const statusAfter = await page.evaluate((js) => eval(js), STATUS_JS);
    copyResult = {
      field: openFirst.field,
      statusAfter,
      // 点对没点对，用状态条自证：点中复制应当是「已复制 <字段>」
      hitCopy: /已复制/.test(statusAfter),
      clipboardLen: await page.evaluate(() =>
        navigator.clipboard.readText().then((t) => t.length).catch((e) => `unreadable: ${e.message}`),
      ),
    };
  } catch (e) {
    copyResult = { error: e.message };
  }
}
rec("S7 复制产出", copyResult || { skipped: "没有复制按钮" });

// ── S8 收尾：把查询还原（不把补丁留给下一个脚本） ──
const restored = await page.evaluate(async () => {
  if (!window.__restoreTabsQuery) return { patched: false };
  window.__restoreTabsQuery();
  const t = await chrome.tabs.query({ active: true, currentWindow: true });
  return { patched: true, activeAfterRestore: t?.[0]?.id ?? null };
});
rec("S8 还原接线", restored);

writeFileSync(
  `${OUT}/session.json`,
  JSON.stringify({ mode: MODE, platform: MODE === "with-tab" ? PLATFORM : null, topic: TOPIC, extId, tabWiring, steps }, null, 2),
);
console.log(`\n会话记录: ${OUT}/session.json`);
await page.close();
await browser.close();
