/**
 * AX 快照真机探针：`window.__ppState()` 在真 Chrome 里到底能不能读。
 *
 * ## 为什么要单独跑这一条
 *
 * 状态契约层（`ui-state.js`）的核心交付物是给智能体一个**只读结构化快照**。
 * 但它目前只在两个地方被验证过：
 *   ① `tests/ui-state.test.mjs` 的纯函数与源码护栏；
 *   ② `tests/popup-platform-state.test.mjs` 的 JSDOM 装载。
 * 两者都是 `window.eval` 出来的环境，**没有任何一处真的打开过 Chrome 去调用
 * `window.__ppState()`**。这正是本项目反复吃过的亏（N222/N223/N227/N230）：
 * 「测试说通过，但测的不是真页面」。
 *
 * 本探针只做一件事：装扩展 → 开 popup → 真调一次快照 → 断言四个属性。
 * 它不并入 `test:all`（不改任何现有门禁的判据），单独取证。
 *
 * ## 断言什么
 *
 * ① 函数存在且可调用（classic script 的全局暴露在真浏览器里成立）。
 * ② 字段结构稳定：`platformId/state/reason/signal/selected` 五字段齐全。
 * ③ 与 DOM 一致：快照的 `state` 必须等于徽标 `dataset.state`，
 *    `selected` 必须等于复选框的 `checked` —— 证明 DOM 真是投影，不是另一套真相源。
 * ④ 只读：没有 setter，赋值不会改变真相源。
 *
 * ## 阳性对照（否则 ① 恒绿）
 *
 * 如果注入的探测回执根本没被页面消费，快照会全是 `detecting`，③ 仍可能与
 * 同样停在初始态的 DOM「一致」而假绿。所以最后断言**至少有一个平台不是
 * detecting** —— 证明注入回执真的走到了页面里。
 *
 * 用法：node build.js && node tests/real-machine/ui-state-snapshot-probe.mjs
 * 退出码：0 = 全通过；1 = 有断言失败；2 = 探针跑不起来（dist 不存在等）。
 */

import { mkdirSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

import { launchGuardedContext } from "./profile-lock.mjs";
import { assertCandidatesAllowed } from "./platform-freeze.mjs";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const EXT_DIR = resolve(REPO_ROOT, "chrome-extension/dist");

/**
 * 门禁模式（`--gate`）把证据落 `.runtime/`（gitignored），不弄脏版本库里的取证文件；
 * 取证模式才写 `evidence/`。与 popup-keyboard-probe.mjs / ax-tree-audit.mjs 同构。
 */
const GATE_MODE = process.argv.includes("--gate");
const TODAY = new Date().toISOString().slice(0, 10);
const PROFILE = "/tmp/ai-collab-uistate-snapshot-profile";
const OUT = GATE_MODE
  ? resolve(REPO_ROOT, `chrome-extension/.runtime/ui-state-snapshot-gate-${TODAY}.json`)
  : resolve(
      REPO_ROOT,
      "collaboration/results/real-machine-runs/evidence/UI-STATE-SNAPSHOT.json",
    );

/** 四个平台各有不同状态，才能一次覆盖多种投影。 */
const PROBE_STATES = [
  { platformId: "yuanbao", opened: true, loggedIn: true, signal: "dom-match" },
  { platformId: "chatglm", opened: true, loggedIn: false, signal: "dom-match" },
  { platformId: "yiyan", opened: false, loggedIn: null, signal: "no-tab" },
  { platformId: "deepseek", opened: true, loggedIn: null, signal: "probe-failed" },
];

async function main() {
  if (!existsSync(EXT_DIR)) {
    console.error(`先跑 node build.js：${EXT_DIR} 不存在`);
    process.exit(2);
  }
  rmSync(PROFILE, { recursive: true, force: true });
  mkdirSync(PROFILE, { recursive: true });

  // 本探针只打开扩展自己的 popup.html，不碰任何站点。
  assertCandidatesAllowed([]);

  const steps = [];
  const record = (id, step, ok, detail) => {
    steps.push({ id, step, ok, detail });
    console.log(`${ok ? "✅" : "❌"} ${id} ${step}${detail ? ` — ${detail}` : ""}`);
  };

  const context = await launchGuardedContext(
    chromium,
    PROFILE,
    {
      headless: false,
      viewport: { width: 420, height: 800 },
      ignoreDefaultArgs: ["--disable-extensions"],
      args: [
        "--enable-unsafe-extension-debugging",
        `--disable-extensions-except=${EXT_DIR}`,
        `--load-extension=${EXT_DIR}`,
        "--no-first-run",
        "--no-default-browser-check",
      ],
    },
    { purpose: "ui-state-snapshot-probe" },
  );

  try {
    const sw = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
    const extId = new URL(sw.url()).host;
    const page = await context.newPage();

    // 必须在页面脚本之前装桩：popup.js 一加载就发 PROBE_MULTI_PLATFORM_STATE。
    await page.addInitScript((states) => {
      const orig = chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage = (msg, ...rest) => {
        if (msg?.type === "PROBE_MULTI_PLATFORM_STATE") {
          return Promise.resolve({ success: true, result: { states } });
        }
        return orig(msg, ...rest);
      };
    }, PROBE_STATES);

    await page.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: "domcontentloaded" });
    // 多平台面板默认是折叠的：行在 DOM 里但不 visible。这里读的是 DOM 属性，
    // 不是可见性，所以必须等 attached 而不是默认的 visible（否则恒超时）。
    await page.waitForSelector(".platform-row", { state: "attached", timeout: 5000 });
    await page.waitForFunction(
      () => {
        const b = document.querySelector('.platform-row[data-platform="yuanbao"] .platform-badge');
        return b && b.dataset.state !== "detecting";
      },
      { timeout: 5000 },
    );

    const snap = await page.evaluate(() => {
      const fn = window.__ppState;
      if (typeof fn !== "function") return { callable: false };
      const value = fn();
      const dom = [...document.querySelectorAll(".platform-row")].map((row) => ({
        platformId: row.dataset.platform,
        state: row.querySelector(".platform-badge")?.dataset.state,
        badgeText: row.querySelector(".platform-badge")?.textContent?.trim(),
        selected: row.querySelector("input[data-platform]")?.checked,
      }));
      const descriptor = Object.getOwnPropertyDescriptor(window, "__ppState");
      // 试着覆盖入口：真只读应该拒绝赋值（严格模式抛错）或静默失败，
      // 总之之后再读必须还是原来的 4 条平台，而不是假函数的空数组。
      const before = fn().platforms.length;
      let overwriteFailed = false;
      try {
        window.__ppState = () => ({ platforms: [] });
        overwriteFailed = window.__ppState().platforms.length === before && before > 0;
      } catch {
        overwriteFailed = true; // 严格模式直接抛 TypeError，也是拒绝覆盖
      }
      return {
        callable: true,
        value,
        dom,
        hasSetter: Boolean(descriptor?.set),
        overwriteFailed,
      };
    });

    record(
      "①",
      "__ppState 是真 Chrome 里可调用的函数",
      snap.callable === true,
      snap.callable ? "typeof window.__ppState === function" : "未定义或不是函数",
    );

    const fields = ["platformId", "state", "reason", "signal", "selected"];
    const platforms = snap.value?.platforms || [];
    const shapeOk =
      platforms.length === 4 && platforms.every((p) => fields.every((f) => f in p));
    record(
      "②",
      "快照字段稳定（五字段齐全）",
      shapeOk,
      `平台数 ${platforms.length}，字段 ${JSON.stringify(fields)}`,
    );

    const mismatches = platforms.filter((p) => {
      const row = snap.dom.find((d) => d.platformId === p.platformId);
      return !row || row.state !== p.state || row.selected !== p.selected;
    });
    record(
      "③",
      "快照与 DOM 逐平台一致（DOM 是投影，不是另一套真相源）",
      mismatches.length === 0,
      mismatches.length
        ? JSON.stringify(mismatches)
        : platforms
            .map((p) => `${p.platformId}:${p.state}/${p.selected}`)
            .join(" "),
    );

    const distinct = new Set(platforms.map((p) => p.state));
    record(
      "★",
      "阳性对照：注入的四种回执真的走到了页面（不是全停在 detecting）",
      distinct.size >= 3 && !distinct.has("detecting"),
      `实际状态集合 ${JSON.stringify([...distinct])}`,
    );

    record(
      "④",
      "只读：无 setter，覆盖不会改坏快照",
      snap.hasSetter === false && snap.overwriteFailed === true,
      `hasSetter=${snap.hasSetter} overwriteFailed=${snap.overwriteFailed}`,
    );

    const ok = steps.every((s) => s.ok);
    mkdirSync(resolve(OUT, ".."), { recursive: true });
    writeFileSync(
      OUT,
      `${JSON.stringify(
        {
          at: new Date().toISOString(),
          head: "see git rev-parse HEAD",
          probeStates: PROBE_STATES,
          steps,
          ok,
        },
        null,
        2,
      )}\n`,
      "utf-8",
    );
    console.log(`\n[结果] ${ok ? "PASS" : "FAIL"} · ${steps.filter((s) => s.ok).length}/${steps.length}`);
    console.log(`[证据] ${OUT}`);
    process.exitCode = ok ? 0 : 1;
  } finally {
    await context.close();
    rmSync(PROFILE, { recursive: true, force: true });
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().catch((e) => {
    console.error(`[探针故障] ${e?.stack || e}`);
    process.exit(2);
  });
}
