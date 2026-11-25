/**
 * 第二轮真人探索：只走**第一轮没走的路**
 *
 * 第一轮（first-user-session.mjs）覆盖的是主线：
 *   选 Pack → 填输入 → 运行 → 看产出 → 复制。
 *
 * 但一个新人不会只走主线。他会好奇地点开「多平台共创」「Studio」，
 * 会按 Tab 找焦点，会想知道「刷新」是干什么的，会在长 prompt 里按回车换行。
 * 这些路径**一次都没走过**，也就从没被检查过是否人性化。
 *
 * ## 本轮探的 6 条路
 *
 *   E1 展开「多平台共创」：展开后要塞进 600px，按钮还看得见吗？
 *   E2 展开「Studio」：同上。
 *   E3 多平台空态：不勾任何平台时按钮 disabled，**界面有没有解释为什么点不动**？
 *   E4 Studio 空态：同上。
 *   E5 「↻ 刷新」：已经填好的内容会不会一声不响地消失？
 *   E6 键盘 Tab：焦点顺序是否合理、会不会落在看不见的东西上？
 *   E7 长 prompt 换行：Shift+Enter 能不能换行（这决定用户敢不敢写长 prompt）。
 *
 * ## 只记录，不判断
 *
 * 本脚本不做断言、不改任何东西 —— 它只把「人看到什么」拍下来，
 * 判定在回执里做。所有截图都是**非 fullPage** 的「人眼那一屏」。
 *
 * 不开任何 AI 站点：本轮全部是界面自身的行为，碰站点既无必要也有红线风险。
 */

import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { guardPlatforms } from "./freeze-guard.mjs";
import { ACTIVE_PLATFORM_IDS, isPlatformActive } from "./platform-freeze.mjs";
import { PLATFORMS } from "../platforms.mjs";

const HOST = process.env.HOST_URL || "http://127.0.0.1:9223";
const OUT = process.env.EXPLORE_OUT || ".runtime/evidence/second-pass-2026-11-25";
const [VW, VH] = (process.env.VIEW || "400x600").split("x").map(Number);
const PLATFORM = process.env.PLATFORM || "yuanbao";
mkdirSync(OUT, { recursive: true });

// 冻结闸门（用户 2026-11-11 红线）。
//
// ⚠️ 本脚本**不打开任何站点页面** —— 它全程只 `goto(chrome-extension://.../popup.html)`。
// 但 `frozen-platform-guard.test.mjs` 的静态判据是「含 connectOverCDP / goto ⇒ 必须过闸」，
// 那条判据是对的（它宁可多拦），所以这里真过闸，而不是去给判据开例外。
//
// 闸门在这里还有一个**真实用途**：多平台面板会列出 4 个目标站点，那是界面侧的
// 第二份白名单。下面 E1 会把它与 `ACTIVE_PLATFORM_IDS` 对账 —— 界面若列出了冻结站，
// 就是红线问题，不必等真去点它才发现。
const guard = guardPlatforms({ platform: PLATFORM });
console.log(`平台闸门: ${JSON.stringify(guard)}（本脚本不开站点，闸门另作 E1 对账基线）`);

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
  return { x: Math.round(x), y: Math.round(y) };
}

/** 一屏体检：文档多高、关键块在哪、是否在视野内 */
const LAYOUT_JS = `(() => {
  const box = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return {
      top: Math.round(b.top), h: Math.round(b.height),
      bottom: Math.round(b.bottom),
      inView: b.top < window.innerHeight && b.bottom > 0,
      fullyInView: b.top >= 0 && b.bottom <= window.innerHeight,
    };
  };
  return {
    viewport: window.innerWidth + "x" + window.innerHeight,
    docH: document.documentElement.scrollHeight,
    scrollY: Math.round(window.scrollY),
    packList: box("#packList"),
    multi: box("#multi-platform-panel"),
    studio: box("#studio-panel"),
    status: box("#status"),
  };
})()`;

/**
 * 「界面有没有说清前置条件」——读**那句说明自己的文本**，不要拿正则去扫整块 innerText。
 *
 * 本脚本前两版都栽在这里：`/先打开|需要打开/` 扫整块，而实际文案是
 * 「请先在那个页面上打开」「需要各自开着页面并已登录」⇒ 明明写了，判成「没说」。
 * 判据越宽泛，越容易把「措辞和我想的不一样」误报成「产品没做」。
 */
const browser = await chromium.connectOverCDP(HOST);
const ctx = browser.contexts()[0];

let extId = null;
for (const w of ctx.serviceWorkers()) {
  const m = w.url().match(/^chrome-extension:\/\/([^/]+)\//);
  if (m) extId = m[1];
}
if (!extId) throw new Error("没找到扩展 service worker —— 先确认 host 里扩展已加载");
console.log(`扩展 id: ${extId}   视口: ${VW}x${VH}   产出目录: ${OUT}`);

const page = await ctx.newPage();
await page.setViewportSize({ width: VW, height: VH }).catch(() => {});
await page.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(1200);

const shot = async (name) => {
  const p = `${OUT}/${name}.png`;
  await page.screenshot({ path: p, fullPage: false });
  return p;
};

// ── E0 基线：折叠态下每块占多少 ──
rec("E0 基线（两个次面板默认收起）", await page.evaluate(LAYOUT_JS));
await shot("01-baseline-400x600");

// ── E1 展开「多平台共创」──
await humanClick(page, page.locator("#multi-platform-toggle"), "多平台共创折叠条");
await page.waitForTimeout(400);
const e1 = await page.evaluate((layoutJs) => {
  const ev = (s) => eval(layoutJs);
  const body = document.getElementById("multi-platform-body");
  const btn = document.getElementById("execute-multi-platform-btn");
  const topic = document.getElementById("multi-platform-topic");
  const b = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      top: Math.round(r.top), h: Math.round(r.height),
      inView: r.top < window.innerHeight && r.bottom > 0,
      fullyInView: r.top >= 0 && r.bottom <= window.innerHeight,
    };
  };
  return {
    layout: ev(layoutJs),
    bodyHidden: body?.hidden,
    executeBtn: b(btn),
    executeDisabled: btn?.disabled,
    topicInput: b(topic),
    // 界面侧的「第二份平台白名单」—— 4 个 checkbox 的 id 与默认勾选状态
    uiTargets: [...document.querySelectorAll('#multi-platform-options input[type="checkbox"]')].map(
      (cb) => ({
        id: cb.dataset.platform,
        text: (cb.parentElement?.textContent || "").trim(),
        checked: cb.checked,
      }),
    ),
    // 展开后界面有没有说「这些平台需要你先把它们的页面开着」——
    // 直接读那句说明，不用正则扫整块。
    //
    // 本脚本前两版都栽在这里：`/先打开|需要打开/` 扫整块 innerText，而实际文案是
    // 「请先在那个页面上打开」「需要各自开着页面并已登录」⇒ 明明写了，判成「没说」。
    // 判据越宽泛，越容易把「措辞和我想的不一样」误报成「产品没做」。
    siteHintText: (document.getElementById("multi-platform-site-hint")?.textContent || "")
      .replace(/\s+/g, " ").trim(),
    bodyText: (document.getElementById("multi-platform-panel")?.innerText || "")
      .replace(/\s+/g, " ").trim().slice(0, 400),
    hintText: (document.getElementById("multi-platform-hint")?.textContent || "").trim(),
  };
}, LAYOUT_JS);

// 界面列出的平台 vs 冻结白名单（只读对账，不碰任何站点）
const uiIds = (e1.uiTargets || []).map((t) => t.id);
e1.platformWhitelistCheck = {
  ui: e1.uiTargets,
  activeWhitelist: ACTIVE_PLATFORM_IDS,
  uiNotInWhitelist: uiIds.filter((id) => !isPlatformActive(id)),
  whitelistNotInUi: ACTIVE_PLATFORM_IDS.filter((id) => !uiIds.includes(id)),
  nameMismatch: (e1.uiTargets || [])
    .map((t) => {
      const want = PLATFORMS.find((p) => p.id === t.id)?.name;
      return want && want !== t.text ? { id: t.id, ui: t.text, registry: want } : null;
    })
    .filter(Boolean),
};
rec("E1 展开「多平台共创」", e1);
await shot("02-multiplatform-expanded");

// 滚到底看「并发注入并共创」到底长什么样
await page.evaluate(() =>
  document.getElementById("execute-multi-platform-btn")?.scrollIntoView({ block: "end", behavior: "auto" }),
);
await page.waitForTimeout(250);
rec(
  "E1b 滚到多平台按钮处",
  await page.evaluate((layoutJs) => {
    const btn = document.getElementById("execute-multi-platform-btn");
    const r = btn.getBoundingClientRect();
    return {
      scrollY: Math.round(window.scrollY),
      btnTop: Math.round(r.top),
      btnBottom: Math.round(r.bottom),
      viewportH: window.innerHeight,
      inView: r.top >= 0 && r.bottom <= window.innerHeight,
      // 按钮上下的文字：用户此刻能读到的解释
      aroundText: (document.getElementById("multi-platform-panel")?.innerText || "")
        .replace(/\s+/g, " ").trim(),
    };
  }, LAYOUT_JS),
);
await shot("03-multiplatform-button-in-view");

// ── E3 多平台空态：一个平台都不勾，按钮点不动，界面说没说原因 ──
const e3 = await page.evaluate(() => {
  const btn = document.getElementById("execute-multi-platform-btn");
  const hint = document.getElementById("multi-platform-hint");
  const boxes = [...document.querySelectorAll('#multi-platform-options input[type="checkbox"]')];
  return {
    checkboxCount: boxes.length,
    checkedCount: boxes.filter((b) => b.checked).length,
    btnDisabled: btn?.disabled,
    btnAriaDisabled: btn?.getAttribute("aria-disabled"),
    btnTitle: btn?.title || "",
    hintText: (hint?.textContent || "").trim(),
    hintVisible: hint ? hint.getBoundingClientRect().height > 0 : false,
    // 整个面板里有没有「勾选平台」这句话
    explainsWhy: /勾选|选择至少|请选择|至少一个/.test(
      document.getElementById("multi-platform-panel")?.innerText || "",
    ),
  };
});
rec("E3 多平台空态：按钮禁用但没有解释？", e3);

// 真人真的会去点那个灰按钮 —— 点完有什么反应？
await humanClick(page, page.locator("#execute-multi-platform-btn"), "并发注入并共创（禁用）").catch(
  (e) => rec("E3b 点禁用按钮", { error: String(e).slice(0, 120) }),
);
await page.waitForTimeout(500);
rec("E3b 点了禁用按钮之后", {
  status: await page.evaluate(() =>
    (document.getElementById("status")?.textContent || "").replace(/\s+/g, " ").trim(),
  ),
  multiStatus: await page.evaluate(() =>
    (document.getElementById("multi-platform-status")?.textContent || "").replace(/\s+/g, " ").trim(),
  ),
});
await shot("04-multiplatform-empty-clicked");

// ── E1c 收起多平台，再展开 Studio ──
await humanClick(page, page.locator("#multi-platform-toggle"), "多平台共创折叠条");
await page.waitForTimeout(300);
await humanClick(page, page.locator("#studio-toggle"), "Studio 折叠条");
await page.waitForTimeout(400);
const e2 = await page.evaluate((layoutJs) => {
  const ev = (s) => eval(layoutJs);
  const b = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      top: Math.round(r.top), h: Math.round(r.height),
      inView: r.top < window.innerHeight && r.bottom > 0,
    };
  };
  return {
    layout: ev(layoutJs),
    bodyHidden: document.getElementById("studio-body")?.hidden,
    generateBtn: b(document.getElementById("generate-studio-btn")),
    generateDisabled: document.getElementById("generate-studio-btn")?.disabled,
    checkboxCount: document.querySelectorAll('#studio-body input[type="checkbox"]').length,
    checkedCount: [...document.querySelectorAll('#studio-body input[type="checkbox"]')].filter((b) => b.checked).length,
    siteHintText: (document.getElementById("studio-site-hint")?.textContent || "")
      .replace(/\s+/g, " ").trim(),
    hintText: (document.getElementById("studio-hint")?.textContent || "").trim(),
    panelText: (document.getElementById("studio-panel")?.innerText || "").replace(/\s+/g, " ").trim(),
  };
}, LAYOUT_JS);
rec("E2 展开「Studio」", e2);
await shot("05-studio-expanded");

// ── E4 Studio 勾选一项后：按钮是否启用、界面是否提示需要目标站点 ──
const audioBox = page.locator("#studio-audio");
await humanClick(page, audioBox, "Audio 播客");
await page.waitForTimeout(400);
rec(
  "E4 勾选 Audio 之后",
  await page.evaluate(() => {
    const btn = document.getElementById("generate-studio-btn");
    const panel = document.getElementById("studio-panel");
    return {
      audioChecked: document.getElementById("studio-audio")?.checked,
      btnDisabled: btn?.disabled,
      btnTitle: btn?.title || "",
      hintText: (document.getElementById("studio-hint")?.textContent || "").trim(),
      panelText: (panel?.innerText || "").replace(/\s+/g, " ").trim(),
      siteHintText: (document.getElementById("studio-site-hint")?.textContent || "")
        .replace(/\s+/g, " ").trim(),
    };
  }),
);
await shot("06-studio-audio-checked");

// ── E5 「↻ 刷新」会不会把已填内容一声不响地抹掉 ──
// 先把 Studio 收起，回到主线，选一个 Pack、填输入。
await humanClick(page, page.locator("#studio-toggle"), "Studio 折叠条");
await page.waitForTimeout(300);
await page.evaluate(() => window.scrollTo(0, 0));
await page.waitForTimeout(200);

const firstPack = page.locator('#packList input[type="radio"]').first();
await humanClick(page, firstPack, "第一个 Pack");
await page.waitForTimeout(600);
const inputSel = '#pack-input-fields textarea, #pack-input-fields input[type="text"]';
await humanClick(page, page.locator(inputSel).first(), "第一个输入框");
await page.keyboard.type("这是一段我不要丢失的内容 second-pass", { delay: 25 });
await page.waitForTimeout(300);

const beforeRefresh = await page.evaluate((sel) => {
  const el = document.querySelector(sel);
  const checked = document.querySelector('#packList input[type="radio"]:checked');
  return {
    typed: el?.value || "",
    packChecked: checked?.value ?? null,
    inputPanelHidden: document.getElementById("pack-input-panel")?.hidden,
    status: (document.getElementById("status")?.textContent || "").replace(/\s+/g, " ").trim(),
  };
}, inputSel);
rec("E5a 刷新前：已选 Pack + 已填内容", beforeRefresh);

await humanClick(page, page.locator("#refreshBtn"), "↻ 刷新");
await page.waitForTimeout(2000);
const afterRefresh = await page.evaluate((sel) => {
  const el = document.querySelector(sel);
  const checked = document.querySelector('#packList input[type="radio"]:checked');
  return {
    typed: el?.value ?? "（输入框已不存在）",
    inputExists: !!el,
    packChecked: checked?.value ?? null,
    inputPanelHidden: document.getElementById("pack-input-panel")?.hidden,
    status: (document.getElementById("status")?.textContent || "").replace(/\s+/g, " ").trim(),
    packCount: document.querySelectorAll("#packList .pack-item").length,
  };
}, inputSel);
rec("E5b 刷新后：内容还在吗", afterRefresh);
await shot("07-after-refresh");

// ── E5c 刷新后，屏幕上还开着「Pack 输入」面板、字还在，但没有任何 Pack 被选中。
//         这时候用户会做什么？最自然的是**直接点「运行 Pack」**。──
const runBtnVisible = await page.evaluate(() => {
  const b = document.getElementById("run-pack-btn");
  if (!b) return null;
  const r = b.getBoundingClientRect();
  return { exists: true, disabled: b.disabled, top: Math.round(r.top), h: Math.round(r.height) };
});
if (runBtnVisible?.exists) {
  await page.evaluate(() =>
    document.getElementById("run-pack-btn")?.scrollIntoView({ block: "center", behavior: "auto" }),
  );
  await page.waitForTimeout(200);
  await humanClick(page, page.locator("#run-pack-btn"), "运行 Pack（选中已被刷新清掉）");
  for (let i = 0; i < 12; i += 1) {
    await page.waitForTimeout(250);
    const s = await page.evaluate(() =>
      (document.getElementById("status")?.textContent || "").replace(/\s+/g, " ").trim(),
    );
    if (s && !/就绪|加载中|执行中/.test(s)) break;
  }
  rec("E5c 刷新后直接点「运行 Pack」", {
    runBtn: runBtnVisible,
    status: await page.evaluate(() =>
      (document.getElementById("status")?.textContent || "").replace(/\s+/g, " ").trim(),
    ),
    statusClass: await page.evaluate(() => document.getElementById("status")?.className || ""),
    packChecked: await page.evaluate(
      () => document.querySelector('#packList input[type="radio"]:checked')?.value ?? null,
    ),
    inputPanelHidden: await page.evaluate(
      () => document.getElementById("pack-input-panel")?.hidden ?? null,
    ),
  });
  await shot("08-refresh-then-run");
} else {
  rec("E5c 刷新后直接点「运行 Pack」", { runBtnVisible, note: "运行按钮不存在，无法点" });
}

// ── E5d 刷新后再点回同一个 Pack：之前填的字还在吗 ──
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForTimeout(1200);
await humanClick(page, page.locator('#packList input[type="radio"]').first(), "第一个 Pack");
await page.waitForTimeout(600);
await humanClick(page, page.locator(inputSel).first(), "第一个输入框");
await page.keyboard.type("刷新测试内容 A", { delay: 20 });
await page.waitForTimeout(200);
const typedA = await page.evaluate((sel) => document.querySelector(sel)?.value || "", inputSel);
await humanClick(page, page.locator("#refreshBtn"), "↻ 刷新");
await page.waitForTimeout(1500);
const afterRefreshAgain = await page.evaluate((sel) => {
  const el = document.querySelector(sel);
  return {
    inputExists: !!el,
    typed: el?.value ?? "（输入框已不存在）",
    packChecked: document.querySelector('#packList input[type="radio"]:checked')?.value ?? null,
    inputPanelHidden: document.getElementById("pack-input-panel")?.hidden ?? null,
  };
}, inputSel);
// 再点回同一个 Pack
await humanClick(page, page.locator('#packList input[type="radio"]').first(), "刷新后重新点第一个 Pack");
await page.waitForTimeout(600);
const afterReselect = await page.evaluate((sel) => {
  const el = document.querySelector(sel);
  return {
    inputExists: !!el,
    typed: el?.value ?? "（输入框已不存在）",
    packChecked: document.querySelector('#packList input[type="radio"]:checked')?.value ?? null,
    inputPanelHidden: document.getElementById("pack-input-panel")?.hidden ?? null,
  };
}, inputSel);
rec("E5d 刷新 → 再点回同一个 Pack：内容保住了吗", {
  typedBeforeRefresh: typedA,
  afterRefresh: afterRefreshAgain,
  afterReselect,
  lostOnReselect: afterRefreshAgain.typed !== afterReselect.typed,
});
await shot("09-refresh-reselect");

// ── E7 键盘 Tab：焦点顺序是否合理、会不会落在看不见的东西上 ──
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForTimeout(1200);
await page.evaluate(() => window.scrollTo(0, 0));
const tabTrail = [];
for (let i = 0; i < 14; i += 1) {
  await page.keyboard.press("Tab");
  await page.waitForTimeout(120);
  const info = await page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return { tag: "BODY", id: null, text: "(无焦点)" };
    const r = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    // ⚠️ 第一版判据是 `r.width > 0 && r.height > 0` —— 1×1 的视觉隐藏 radio
    // 会被判成「可见」。那正是 N111 用来承载焦点的元素：它自己不可见，
    // 焦点环画在祖先 `.pack-item` 上（`:has(.pack-radio:focus-visible)`）。
    // ⇒ 判「人能不能看见焦点」，必须找**真正画了 outline 的那个盒子**。
    const selfVisible = r.width >= 4 && r.height >= 4 && style.visibility !== "hidden";
    let ringEl = selfVisible ? el : null;
    let ringOutline = selfVisible ? parseFloat(style.outlineWidth) || 0 : 0;
    if (!selfVisible) {
      // 沿祖先找：谁画了可见的 outline，谁就是「人能看见的焦点」
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const ps = getComputedStyle(p);
        const w = parseFloat(ps.outlineWidth) || 0;
        if (w > 0 && ps.outlineStyle !== "none") {
          ringEl = p;
          ringOutline = w;
          break;
        }
      }
    }
    const rb = ringEl ? ringEl.getBoundingClientRect() : null;
    return {
      tag: el.tagName,
      id: el.id || null,
      testid: el.getAttribute?.("data-testid") || null,
      text: (el.textContent || el.value || el.getAttribute?.("aria-label") || "")
        .replace(/\s+/g, " ").trim().slice(0, 40),
      w: Math.round(r.width),
      h: Math.round(r.height),
      selfVisible,
      // 焦点在人眼里到底落在哪、有多大、画没画环
      ringOn: ringEl ? ringEl.className || ringEl.tagName : null,
      ringOutline,
      ringBox: rb
        ? { w: Math.round(rb.width), h: Math.round(rb.height), top: Math.round(rb.top) }
        : null,
      // 「有没有可能人根本不知道焦点在哪」= 自己不可见 且 祖先也没画环
      focusLost: !selfVisible && ringOutline === 0,
      inView: rb ? rb.top >= 0 && rb.bottom <= window.innerHeight : false,
      top: Math.round(r.top),
    };
  });
  tabTrail.push(info);
  // 焦点落在视野外是真人会卡住的地方 —— 记录页面有没有自动滚过去
  if (i > 0 && !info.inView && info.tag !== "BODY") {
    info.scrollY = await page.evaluate(() => Math.round(window.scrollY));
  }
}
rec("E7 连按 14 次 Tab 的焦点轨迹", { trail: tabTrail });
await shot("08-tab-focus-end");

const tabProblems = tabTrail.filter(
  (t) => t.tag !== "BODY" && (t.focusLost || !t.inView),
);
rec("E7b 焦点异常项（人看不见 / 在视野外）", {
  count: tabProblems.length,
  // 只看「自己不可见且祖先没画环」这类真正让人丢失焦点的
  lostFocus: tabTrail.filter((t) => t.focusLost).length,
  outOfView: tabTrail.filter((t) => t.tag !== "BODY" && !t.inView).length,
  items: tabProblems,
});

// ── E7c 长 prompt 换行：Shift+Enter 能不能换行 ──
await page.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(1200);
await humanClick(page, page.locator('#packList input[type="radio"]').first(), "第一个 Pack");
await page.waitForTimeout(600);

// E8 字段普查：这个 Pack 到底让人填什么、每个字段给的是单行还是多行
const fieldCensus = await page.evaluate(() => {
  const labelOf = (inp) => {
    const lab = inp.closest("label");
    return (lab?.querySelector("span")?.textContent || "").trim();
  };
  const list = [...document.querySelectorAll("#pack-input-fields input, #pack-input-fields textarea")];
  return {
    count: list.length,
    anyMultiline: list.some((el) => el.tagName === "TEXTAREA"),
    fields: list.map((el) => ({
      field: el.getAttribute("data-field"),
      label: labelOf(el),
      tag: el.tagName,
      type: el.getAttribute("type") || el.tagName,
      required: el.getAttribute("data-required") === "1",
      placeholder: el.getAttribute("placeholder") || "",
      // 单行输入框装长文时，人能看到的宽度是多少
      boxW: Math.round(el.getBoundingClientRect().width),
      maxLength: el.getAttribute("maxlength"),
    })),
  };
});
rec("E8 输入字段普查：有没有多行框", fieldCensus);

const firstInput = page.locator(inputSel).first();
const newNode = await page.evaluate((sel) => {
  const el = document.querySelector(sel);
  return el ? { tag: el.tagName, multiline: el.tagName === "TEXTAREA", rows: el.rows ?? null } : null;
}, inputSel);
await humanClick(page, firstInput, "第一个输入框");
await page.keyboard.type("第一行", { delay: 25 });
await page.keyboard.down("Shift");
await page.keyboard.press("Enter");
await page.keyboard.up("Shift");
await page.keyboard.type("第二行", { delay: 25 });
await page.waitForTimeout(300);
const newlineTest = await page.evaluate((sel) => {
  const el = document.querySelector(sel);
  const r = el.getBoundingClientRect();
  return {
    value: el?.value,
    hasNewline: /\n/.test(el?.value || ""),
    lineBreaks: (el?.value || "").split("\n").length,
    heightNow: Math.round(r.height),
    // 多行之后输入框长高了吗（还是会内部滚动、把内容藏起来）
    scrollH: el?.scrollHeight,
    clientH: el?.clientHeight,
  };
}, inputSel);
rec("E7c 长 prompt 换行", { element: newNode, ...newlineTest });
await shot("09-multiline-input");

// ── 落盘 ──
writeFileSync(`${OUT}/session.json`, JSON.stringify({ viewport: `${VW}x${VH}`, steps }, null, 2));
console.log(`\n证据已写入 ${OUT}/session.json`);

await page.close();
await browser.close().catch(() => {});
