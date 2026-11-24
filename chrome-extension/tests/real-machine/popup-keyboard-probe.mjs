/**
 * popup 键盘契约 + **选中副作用** 真机门禁
 *
 * ## 它守两件事
 *
 * 1. **键盘契约**（N94 → N111）：Pack 列表是一组原生 radio，一组只占 1 个 Tab 停靠点，
 *    ↑↓ 由浏览器遍历，Space 选中时不滚动页面（`preventDefault` 真的生效）。
 *    jsdom 测不出「按空格会不会滚走面板」—— 它不实现滚动。
 * 2. **选中不得有副作用**（N114，P1）：在列表上按方向键浏览，**一条消息都不许发**。
 *
 * ## 为什么第 2 条必须有真机门禁
 *
 * N114 的成因不是「谁写错了」，而是两处正确改动叠出来的：`selectPack()` 里
 * `if (fields.length === 0) await executePack(...)`（2026-11-03 `8e00270`，本意是
 * 「无输入字段的 Pack 点一下就跑到」）＋ N111 把列表改成 radio（方向键遍历也走
 * `change → selectPack`）。结果「按一次 ↓」＝「往外发一次提示词」。
 *
 * **界面上一片正常**：选中态该动就动，状态栏该变就变，没有报错弹窗。
 * 只有 patch `chrome.runtime.sendMessage` 数消息才看得见 —— 所以纯 DOM 断言
 * 永远抓不到这一类。
 *
 * `extension-wiring.test.mjs` 里已有一条 jsdom 用例守同一件事，但它测的是
 * mock 环境。这里测真 Chrome、真事件、真 `change` 派发链。
 *
 * ## 断言为什么是「零消息」而不是「零 EXECUTE_PACK」
 *
 * 只数 `EXECUTE_PACK` 的话，将来某人把消息改名 / 换成 `EXECUTE_PACK_V2` /
 * 换个通道（`tabs.sendMessage`）就悄悄漏过去了。所以：**浏览期间 sendMessage
 * 增量必须为 0**，不做类型白名单。代价是这条断言更严 —— 但只要有人真的需要
 * 「浏览时也发消息」，那时再显式讨论，不要默认放行。
 *
 * ## 阳性对照（否则⑧是假绿）
 *
 * 「零消息」在侦听器坏掉时同样成立。所以最后必须显式点一次「运行 Pack」，
 * **必须**看到恰好 1 条 `EXECUTE_PACK`。看不到就是探针自己没有检测能力，判失败。
 *
 * ## 为什么用临时 profile
 *
 * 金档（`DEFAULT_PROFILE`）是共享登录态资产，往里 `chrome.storage.local.set`
 * 是在改用户数据。本脚本在 `/tmp` 起全新 profile，只装 `dist/`，跑完即删。
 *
 * ## 为什么 EXECUTE_PACK 被短路
 *
 * 探针要证的是「UI 有没有**试图**外发」，不是「外发成不成功」。真让它发出去，
 * service worker 就会去找站点 —— 本脚本一个站点都不该碰（冻结闸门也是这么声明的）。
 *
 * 用法：
 *   node build.js && node tests/real-machine/popup-keyboard-probe.mjs          # 取证，写 evidence/
 *   node tests/real-machine/popup-keyboard-probe.mjs --gate                   # 门禁，写 .runtime/
 *
 * 退出码：0 = 全通过；1 = 有失败项；2 = 探针本身跑不起来（dist 不存在等）。
 */

import { mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";

import { launchGuardedContext } from "./profile-lock.mjs";
import { assertCandidatesAllowed } from "./platform-freeze.mjs";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const EXT_DIR = resolve(REPO_ROOT, "chrome-extension/dist");
/** `/tmp` 而不是仓内目录：崩在中途不会在仓库里留下半个浏览器 profile。 */
const PROFILE = "/tmp/ai-collab-popup-kb-profile";
const TODAY = new Date().toISOString().slice(0, 10);

/** 门禁模式：证据落 `.runtime/`（gitignored），不弄脏版本库里的取证文件。 */
const GATE_MODE = process.argv.includes("--gate");
const OUT = GATE_MODE
  ? resolve(REPO_ROOT, `chrome-extension/.runtime/popup-keyboard-gate-${TODAY}.json`)
  : resolve(REPO_ROOT, `collaboration/results/real-machine-runs/evidence/POPUP-KEYBOARD-${TODAY}.json`);

/**
 * 夹具：**第三个 Pack 没有 input_fields** —— 这不是凑数。
 *
 * N114 的缺陷路径只在「无输入字段」的 Pack 上触发（`fields.length === 0` 才走
 * 隐式执行）。夹具里没有这种 Pack，这个门禁就测不到它要测的东西。
 * 所以有一条单测专门盯着这里：形状丢了就红。
 */
export const PACKS = [
  {
    metadata: { pack_id: "probe.pack.alpha", pack_name: "探针 Pack 甲", description: "第一个" },
    workflow: { steps: [{ input_fields: ["topic"], config: { required_fields: ["topic"] } }] },
  },
  {
    metadata: { pack_id: "probe.pack.beta", pack_name: "探针 Pack 乙", description: "第二个" },
    workflow: { steps: [{ input_fields: ["topic"], config: { required_fields: ["topic"] } }] },
  },
  {
    // ★ N114 形状：不声明任何 input_fields ⇒ 修复前「选中即执行」
    metadata: { pack_id: "probe.pack.gamma", pack_name: "探针 Pack 丙（无输入字段）", description: "第三个" },
    workflow: { steps: [{ id: "only", type: "analysis", branches: [], config: {} }] },
  },
];

/**
 * 消息增量的纯函数版本（可单测）。
 *
 * 用「快照 → 再快照 → 取差集前缀」而不是「清零再数」：清零会丢掉「清零之后、
 * 按键之前」这段时间里被别的逻辑发出的消息，那正好是我们要抓的东西之一。
 *
 * @param {string[]} before 动作前的消息类型快照
 * @param {string[]} after  动作后的快照
 * @returns {string[]} 新增的消息类型
 */
export function messageDelta(before, after) {
  const b = Array.isArray(before) ? before : [];
  const a = Array.isArray(after) ? after : [];
  // 前缀不一致说明中间被别处清过（例如页面重载），此时无法计算增量 ——
  // 返回整段 after，让调用方按「发生了消息」处理，宁可红也不静默放过。
  for (let i = 0; i < b.length; i += 1) {
    if (a[i] !== b[i]) return a.slice();
  }
  return a.slice(b.length);
}

/** 读列表当前的选中态 / 结构 / 输入面板状态。 */
async function readList(page) {
  return page.evaluate(() => {
    const items = [...document.querySelectorAll(".pack-item")];
    const radios = items.map((el) => el.querySelector("input.pack-radio"));
    const panel = document.getElementById("pack-input-panel");
    const runBtn = document.getElementById("run-pack-btn");
    return {
      count: items.length,
      ids: items.map((el) => el.dataset.id || ""),
      checkedIndex: radios.findIndex((r) => r?.checked),
      checkedIds: items.filter((el, i) => radios[i]?.checked).map((el) => el.dataset.id || ""),
      selectedIds: items.filter((el) => el.classList.contains("selected")).map((el) => el.dataset.id || ""),
      radioCount: radios.filter(Boolean).length,
      radioNames: [...new Set(radios.filter(Boolean).map((r) => r.name))],
      roleOptionCount: items.filter((el) => el.getAttribute("role") === "option").length,
      tabIndexes: items.map((el) => el.tabIndex),
      panelHidden: panel ? panel.hidden : null,
      panelText: panel ? panel.textContent || "" : "",
      runDisabled: runBtn ? runBtn.disabled : null,
      scrollY: window.scrollY,
    };
  });
}

const readSent = (page) => page.evaluate(() => (window.__sent || []).slice());

/**
 * 装一个「滚动事件计数器」。
 *
 * ## 为什么用事件计数，而不用 scrollY 的差值
 *
 * 第一版用 `scrollY` 前后差判「空格有没有滚动」，结果报了一次假红：
 * 对照步骤把页面滚到 184px，`scrollTo(0,0)` 之后状态并未完全复位，
 * 下一步读到 0 → 15.5。单独复跑同一操作时 `scrollY` 恒 0、零 scroll 事件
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
  const record = (id, step, ok, detail) => {
    steps.push({ id, step, ok, detail });
    if (!ok) problems.push(`${id} ${step}：${detail}`);
  };

  // 冻结闸门：本脚本**一个站点都不打开**（只 goto 扩展自己的 popup.html），
  // 候选集是空集。用 assertCandidatesAllowed([]) 把这句话变成机器可检的声明。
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

    // 消息侦听器必须在 popup.js 之前装好（initScript 早于页面脚本执行，
    // 且对 reload 后的新文档同样生效）。
    await page.addInitScript(() => {
      window.__sent = [];
      const orig = chrome.runtime.sendMessage;
      chrome.runtime.sendMessage = function patched(...args) {
        const type = args[0]?.type ?? "?";
        window.__sent.push(type);
        // 只短路执行类消息：本探针要的是「有没有试图外发」，
        // 不该让 service worker 真的去联系任何站点。
        if (type === "EXECUTE_PACK") return Promise.resolve({ success: true, probeStub: true });
        return orig.apply(this, args);
      };
    });

    await page.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: "domcontentloaded" });

    // 种三个 Pack（只写这个临时 profile）
    await page.evaluate((packs) => chrome.storage.local.set({ packs }), PACKS);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".pack-item", { timeout: 5000 });

    // ── ① 结构：三项都是「原生 radio + label 包裹」，不再宣告 option ──
    let st = await readList(page);
    record(
      "①",
      "3 个 Pack 都是原生 radio 结构（无 role=option、无 tabIndex 补丁）",
      st.count === PACKS.length &&
        st.radioCount === PACKS.length &&
        st.roleOptionCount === 0 &&
        st.tabIndexes.every((t) => t === -1) &&
        st.radioNames.length === 1,
      JSON.stringify({
        count: st.count,
        radioCount: st.radioCount,
        roleOption: st.roleOptionCount,
        tabIndex: st.tabIndexes,
        names: st.radioNames,
      }),
    );

    // ── ② radio 组只占 1 个 Tab 停靠点（N111 的核心契约）────────────
    await page.locator(".pack-radio").first().focus();
    await page.keyboard.press("Tab");
    const tabLanding = await page.evaluate(() => {
      const el = document.activeElement;
      return {
        isPackRadio: Boolean(el?.classList?.contains("pack-radio")),
        tag: el?.tagName || null,
        id: el?.id || null,
      };
    });
    record(
      "②",
      "Tab 离开列表后不再落在 Pack 上（一组只有一个停靠点）",
      !tabLanding.isPackRadio,
      JSON.stringify(tabLanding),
    );

    // ── ③ 阳性对照：页面确实可滚动（否则④是假绿）────────────────
    await page.evaluate(() => document.activeElement?.blur());
    await armScrollCounter(page);
    await page.keyboard.press("Space");
    await page.waitForTimeout(150);
    const controlScrolls = await readScrolls(page);
    const controlY = (await readList(page)).scrollY;
    record(
      "③",
      "阳性对照：失焦后按空格会滚动",
      controlScrolls > 0 && controlY > 0,
      `scroll 事件 ${controlScrolls} 个，scrollY ${controlY}（若为 0 说明本页不可滚动，④ 无检测能力）`,
    );
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(120);

    // ── ④ Space 选中甲，且不因按键滚动 ─────────────────────────────
    await page.locator(".pack-radio").first().focus();
    await armScrollCounter(page);
    await page.keyboard.press("Space");
    await page.waitForTimeout(250);
    const keyScrolls = await readScrolls(page);
    st = await readList(page);
    record(
      "④",
      "空格选中甲 + preventDefault 生效（按键期间零滚动）",
      st.checkedIds.join() === "probe.pack.alpha" && keyScrolls === 0,
      `checked=${JSON.stringify(st.checkedIds)} selected=${JSON.stringify(st.selectedIds)} 本次按键新增 scroll ${keyScrolls} 个（对照 ${controlScrolls} 个）`,
    );

    // ── ★ 从这里开始是 N114 的地盘：整个遍历期间一条消息都不许发 ──
    const sentBefore = await readSent(page);

    // ── ⑤ ↓ 换到乙（N111 键盘契约：焦点与 checked 一起走）──────────
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(250);
    st = await readList(page);
    record(
      "⑤",
      "方向键 ↓ 换项：checked 移到乙，且 .selected 与 checked 一致",
      st.checkedIds.join() === "probe.pack.beta" &&
        st.selectedIds.join() === "probe.pack.beta" &&
        st.selectedIds.length === 1,
      `checked=${JSON.stringify(st.checkedIds)} selected=${JSON.stringify(st.selectedIds)}`,
    );

    // ── ⑥ ↓ 到「无输入字段」的丙：修复前这里会隐式执行 ─────────────
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(300);
    st = await readList(page);
    record(
      "⑥",
      "选中无字段 Pack：面板出现、说明「无需输入」、运行按钮可点",
      st.checkedIds.join() === "probe.pack.gamma" &&
        st.panelHidden === false &&
        /无需输入/.test(st.panelText) &&
        st.runDisabled === false,
      `checked=${JSON.stringify(st.checkedIds)} 面板可见=${st.panelHidden === false} 运行按钮禁用=${st.runDisabled} 文案=${JSON.stringify(
        st.panelText.trim().slice(0, 40),
      )}`,
    );

    // ── ⑦ ↑ 再 ↓ 各来一次，把「反复浏览」也盖住 ──────────────────
    await page.keyboard.press("ArrowUp");
    await page.waitForTimeout(200);
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(250);

    const sentAfterTraversal = await readSent(page);
    const traversalDelta = messageDelta(sentBefore, sentAfterTraversal);
    record(
      "⑦",
      "★ 方向键遍历全程 sendMessage 增量为 0（N114：浏览不该有副作用）",
      traversalDelta.length === 0,
      `新增消息 ${traversalDelta.length} 条：${JSON.stringify(traversalDelta)}（全程快照 ${JSON.stringify(sentAfterTraversal)}）`,
    );

    // ── ⑧ 阳性对照：显式点「运行 Pack」必须发，且只发一条 ──────────
    await page.locator("#run-pack-btn").click();
    await page.waitForTimeout(300);
    const sentAfterRun = await readSent(page);
    const runDelta = messageDelta(sentAfterTraversal, sentAfterRun);
    record(
      "⑧",
      "阳性对照：显式点运行 ⇒ 恰好 1 条 EXECUTE_PACK（证明⑦的侦听器活着）",
      runDelta.length === 1 && runDelta[0] === "EXECUTE_PACK",
      `新增消息：${JSON.stringify(runDelta)}。若为 0 说明探针没有检测能力，⑦ 的「零消息」是假绿`,
    );

    const result = {
      generated_at: new Date().toISOString(),
      mode: GATE_MODE ? "popup-keyboard-gate" : "popup-keyboard-probe",
      gate: GATE_MODE,
      chrome_version: chromeVersion,
      extension_id: extId,
      profile: PROFILE,
      viewport: { width: 380, height: 220 },
      packs_seeded: PACKS.map((p) => ({
        id: p.metadata.pack_id,
        declares_input_fields: Boolean(
          p.workflow.steps.some((s) => Array.isArray(s.input_fields) && s.input_fields.length),
        ),
      })),
      messages_observed: sentAfterRun,
      steps,
      problems,
      verdict: problems.length === 0 ? "PASS" : "FAIL",
    };

    mkdirSync(resolve(OUT, ".."), { recursive: true });
    writeFileSync(OUT, `${JSON.stringify(result, null, 2)}\n`);

    console.log(`Chrome ${chromeVersion} · ext ${extId} · ${GATE_MODE ? "门禁" : "取证"}模式`);
    for (const s of steps) console.log(`${s.ok ? "✅" : "❌"} ${s.id} ${s.step}\n     ${s.detail}`);
    console.log(`\n结论：${result.verdict}${problems.length ? `（${problems.length} 项失败）` : ""}`);
    console.log(`证据：${OUT}`);

    if (problems.length > 0) process.exitCode = 1;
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
    process.exit(2);
  });
}
