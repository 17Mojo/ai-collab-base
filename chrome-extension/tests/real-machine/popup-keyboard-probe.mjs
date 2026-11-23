/**
 * N94 取证补强：**两个** Pack 下的键盘选中态转移（真机点按，临时 profile）
 *
 * ## 为什么需要它
 *
 * N94 修复（`li.tabIndex = 0` + `role="option"` + `aria-selected` + Enter/Space）
 * 当时只有 jsdom 用例，且真实 profile 里**只有一个** Pack ⇒ 「在第二个 Pack 上
 * 按空格，选中态从第一个转移过去」这条**从未在真浏览器里跑过**。
 *
 * jsdom 缺的正是最要紧的一环：**真实 Chrome 里在可聚焦元素上按空格会滚动页面**。
 * `popup.js` 里的 `e.preventDefault()` 因此不是装饰 —— 少了它，键盘用户按空格
 * 会一边选 Pack 一边把面板滚走。jsdom 不实现滚动，这条永远测不出来。
 *
 * ## 为什么用临时 profile
 *
 * 金档（`DEFAULT_PROFILE`）是共享登录态资产，往里 `chrome.storage.local.set`
 * 是在改用户数据。本脚本用仓内临时目录起一个全新 profile，只装 `dist/` 扩展，
 * 跑完即删。
 *
 * ## 阳性对照
 *
 * 「按空格后 scrollY 还是 0」本身可能是假绿（页面根本不可滚动时恒为 0）。
 * 所以先做一次对照：失焦后按空格，**必须**看到 scrollY > 0，否则说明本用例
 * 没有检测能力，直接判失败。
 *
 * 用法：
 *   node build.js && node tests/real-machine/popup-keyboard-probe.mjs
 */

import { mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";

import { launchGuardedContext } from "./profile-lock.mjs";
import { assertCandidatesAllowed } from "./platform-freeze.mjs";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const EXT_DIR = resolve(REPO_ROOT, "chrome-extension/dist");
const PROFILE = resolve(REPO_ROOT, "chrome-extension/.tmp-kb-profile");
const OUT = resolve(
  REPO_ROOT,
  `collaboration/results/real-machine-runs/evidence/POPUP-KEYBOARD-${new Date()
    .toISOString()
    .slice(0, 10)}.json`,
);

const PACKS = [
  {
    metadata: { pack_id: "probe.pack.alpha", pack_name: "探针 Pack 甲", description: "第一个" },
    workflow: { steps: [{ input_fields: ["topic"], config: { required_fields: ["topic"] } }] },
  },
  {
    metadata: { pack_id: "probe.pack.beta", pack_name: "探针 Pack 乙", description: "第二个" },
    workflow: { steps: [{ input_fields: ["topic"], config: { required_fields: ["topic"] } }] },
  },
];

/** 读列表当前的选中态。 */
async function readList(page) {
  return page.evaluate(() => {
    const items = [...document.querySelectorAll(".pack-item")];
    return {
      count: items.length,
      ids: items.map((el) => el.dataset.id || ""),
      selectedId: items.find((el) => el.classList.contains("selected"))?.dataset.id || null,
      aria: items.map((el) => el.getAttribute("aria-selected")),
      tabIndex: items.map((el) => el.tabIndex),
      role: items.map((el) => el.getAttribute("role")),
      markedSelected: items.filter((el) => el.classList.contains("selected")).length,
      scrollY: window.scrollY,
    };
  });
}

/**
 * 装一个「滚动事件计数器」，返回清空并安装后的读取函数。
 *
 * ## 为什么用事件计数，而不用 scrollY 的差值
 *
 * 第一版用 `scrollY` 前后差判「空格有没有滚动」，结果报了一次假红：
 * 步骤②的对照把页面滚到 184px，`scrollTo(0,0)` 之后状态并未完全复位，
 * 步骤③读到 0 → 15.5。单独复跑同一操作时 `scrollY` 恒 0、零 scroll 事件
 * ⇒ **那 15.5px 是前序步骤的残留，不是空格键造成的**。
 *
 * 用「本次按键期间新增了几个 scroll 事件」判定，对照与用例走同一套测量，
 * 且不依赖前一步把页面留在什么位置 —— 这才是「按键有没有滚动页面」的直接证据。
 */
async function armScrollCounter(page) {
  // 先等滚动静止：`scrollTo(0,0)` 之后可能还有残留 scroll 事件在路上，
  // 不等就会把它们算进本次按键，得到「按了空格就滚了」的假红。
  await page.evaluate(
    () =>
      new Promise((done) => {
        let last = Number.NaN;
        let same = 0;
        const tick = () => {
          if (window.scrollY === last) same += 1;
          else {
            same = 0;
            last = window.scrollY;
          }
          if (same >= 4) done();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
  await page.evaluate(() => {
    window.__scrolls = 0;
    if (window.__scrollProbe) return;
    window.__scrollProbe = true;
    window.addEventListener(
      "scroll",
      () => {
        window.__scrolls += 1;
      },
      { passive: true },
    );
  });
}

const readScrolls = (page) => page.evaluate(() => window.__scrolls);

async function main() {
  if (!existsSync(EXT_DIR)) throw new Error(`先跑 node build.js：${EXT_DIR} 不存在`);
  rmSync(PROFILE, { recursive: true, force: true });
  mkdirSync(PROFILE, { recursive: true });

  const steps = [];
  const problems = [];
  const record = (step, ok, detail) => {
    steps.push({ step, ok, detail });
    if (!ok) problems.push(`${step}：${detail}`);
  };

  // 冻结闸门：本脚本**一个站点都不打开**（只 goto 扩展自己的 popup.html），
  // 所以候选集是空集。用 assertCandidatesAllowed([]) 把这句话变成机器可检的声明，
  // 而不是让静态门禁去猜「它会不会开站点」。
  assertCandidatesAllowed([]);

  const context = await launchGuardedContext(
    chromium,
    PROFILE,
    {
      headless: false,
      // 窄视口让页面可滚动 —— 否则「空格不滚动」是恒真的假绿
      viewport: { width: 380, height: 220 },
      ignoreDefaultArgs: ["--disable-extensions"],
      args: [
        "--enable-unsafe-extension-debugging",
        `--disable-extensions-except=${EXT_DIR}`,
        `--load-extension=${EXT_DIR}`,
        "--no-first-run",
        "--no-default-browser-check",
      ],
    },
    { purpose: "popup-keyboard-probe" },
  );

  try {
    const sw = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
    const extId = new URL(sw.url()).host;
    const chromeVersion = context.browser()?.version() ?? "unknown";

    const page = await context.newPage();
    await page.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: "domcontentloaded" });

    // 种两个 Pack（只写这个临时 profile）
    await page.evaluate((packs) => chrome.storage.local.set({ packs }), PACKS);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".pack-item", { timeout: 5000 });

    // ── ① 两个 Pack 都在，且都可聚焦、都带 role ────────────────────
    let st = await readList(page);
    record(
      "① 渲染出 2 个 Pack 且可聚焦",
      st.count === 2 && st.tabIndex.every((t) => t === 0) && st.role.every((r) => r === "option"),
      JSON.stringify({ count: st.count, tabIndex: st.tabIndex, role: st.role }),
    );

    // ── ② 阳性对照：页面确实可滚动（否则③是假绿）────────────────
    await page.evaluate(() => document.activeElement?.blur());
    await armScrollCounter(page);
    await page.keyboard.press("Space");
    await page.waitForTimeout(150);
    const controlScrolls = await readScrolls(page);
    const controlY = (await readList(page)).scrollY;
    record(
      "② 阳性对照：失焦后按空格会滚动",
      controlScrolls > 0 && controlY > 0,
      `scroll 事件 ${controlScrolls} 个，scrollY ${controlY}（若为 0 说明本页不可滚动，③ 无检测能力）`,
    );
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(100);

    // ── ③ 空格选中第一个 Pack，且不因按键滚动 ─────────────────────
    await page.locator(".pack-item").first().focus();
    await armScrollCounter(page);
    await page.keyboard.press("Space");
    await page.waitForTimeout(200);
    const keyScrolls = await readScrolls(page);
    st = await readList(page);
    record(
      "③ 空格选中甲 + preventDefault 生效（按键期间零滚动）",
      st.selectedId === "probe.pack.alpha" && keyScrolls === 0,
      `selected=${st.selectedId} aria=${JSON.stringify(st.aria)} 本次按键新增 scroll ${keyScrolls} 个（对照 ${controlScrolls} 个）`,
    );

    // ── ④ ★ 本节要证的那一条：在**第二个** Pack 上按空格，选中态转移 ──
    await page.locator(".pack-item").nth(1).focus();
    await page.keyboard.press("Space");
    await page.waitForTimeout(150);
    st = await readList(page);
    record(
      "④ 第二个 Pack 上按空格 ⇒ 选中态转移（N94 未覆盖项）",
      st.selectedId === "probe.pack.beta" && st.markedSelected === 1 && st.aria[0] === "false",
      `selected=${st.selectedId} 标记数=${st.markedSelected} aria=${JSON.stringify(st.aria)}`,
    );

    // ── ⑤ Enter 等价 ──────────────────────────────────────────────
    await page.locator(".pack-item").first().focus();
    await page.keyboard.press("Enter");
    await page.waitForTimeout(150);
    st = await readList(page);
    record(
      "⑤ Enter 与空格等价（把选中态换回甲）",
      st.selectedId === "probe.pack.alpha" && st.markedSelected === 1,
      `selected=${st.selectedId} 标记数=${st.markedSelected}`,
    );

    // ── ⑥ Tab 能到达列表项（tabIndex=0 的实际效果）────────────────
    const tabOrder = [];
    await page.locator(".pack-item").first().focus();
    for (let i = 0; i < 2; i += 1) {
      await page.keyboard.press("Tab");
      tabOrder.push(
        await page.evaluate(() => {
          const el = document.activeElement;
          return el?.classList?.contains("pack-item") ? el.dataset.id : `其他(${el?.tagName})`;
        }),
      );
    }
    record(
      "⑥ Tab 在 Pack 之间移动焦点",
      tabOrder.includes("probe.pack.beta"),
      `Tab 落点：${JSON.stringify(tabOrder)}`,
    );

    const result = {
      generated_at: new Date().toISOString(),
      chrome_version: chromeVersion,
      extension_id: extId,
      profile: PROFILE,
      viewport: { width: 380, height: 220 },
      packs_seeded: PACKS.length,
      steps,
      problems,
      verdict: problems.length === 0 ? "PASS" : "FAIL",
    };

    mkdirSync(resolve(OUT, ".."), { recursive: true });
    writeFileSync(OUT, `${JSON.stringify(result, null, 2)}\n`);

    console.log(`Chrome ${chromeVersion} · ext ${extId}`);
    for (const s of steps) console.log(`${s.ok ? "✅" : "❌"} ${s.step}\n     ${s.detail}`);
    console.log(`\n结论：${result.verdict}${problems.length ? `（${problems.length} 项失败）` : ""}`);
    console.log(`证据：${OUT}`);
  } finally {
    // 临时 profile，关掉即删；金档全程未碰
    await context.close().catch(() => {});
    rmSync(PROFILE, { recursive: true, force: true });
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
