/**
 * 登录辅助链路的真机探针（2026-11-30，第九轮的补证）
 *
 * ## 为什么需要它
 *
 * `popup/登录辅助展开` 那一态证明了「面板能展开、两个『打开』可点、点了会发
 * `OPEN_LOGIN_TAB`」—— 但它**证明不了链条的后半段**：
 *
 *   1. 后台到底有没有真的建出标签页？走查那条记录的 `actual` 只有
 *      `发消息 2→3（OPEN_LOGIN_TAB）`，没有「新开 1 个标签页」；而同一轮里
 *      多平台的四条「打开」都带着「新开 1 个标签页」。
 *   2. 点完之后界面变成什么样？徽标从「未打开」走到哪一态、按钮文案变成什么、
 *      `#login-assist-status` 里写的是成功还是失败 —— 走查只采样了 DOM 计数，
 *      **一个字都没读**。
 *   3. 「已打开未登录 / 已登录」这两态在真机上**从未出现过**（本机没有这两个站的标签页）。
 *
 * 另外还验一件事：`window.__ppLoginState` 是 `defineProperty` 上去的**函数**，
 * 而走查第一版把它当快照对象用（`window.__ppLoginState || null`）⇒ 每次都拿到
 * 同一个函数、两次快照永远相同 ⇒ 那个字段零信息量。本探针直接断言
 * 「它是函数，且调用后的返回值会随点击变化」，把这个坑钉死。
 *
 * ## 边界（不做什么）
 *
 * - **不登录**：没有真实账号，也不该由脚本去登。
 * - **不出网**：`--host-resolver-rules=MAP * ~NOTFOUND` + `context.route` 双杀。
 *   所以 `PROBE_LOGIN` 拿不到结果，duck 的登录态必然停在「状态未知」
 *   —— 那不是缺陷，是「探测不了 ≠ 未登录」这条判据在工作（见 N260）。
 * - **不并入 `test:all`**：它要起真 Chrome，属于取证而不是门禁。
 *
 * 用法：`node build.js && node tests/real-machine/login-assist-probe.mjs`
 * 退出码：0 = 全通过；1 = 有断言失败；2 = 跑不起来（dist 缺失等）。
 */

import { mkdirSync, existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

import { launchGuardedContext } from "./profile-lock.mjs";
import { assertCandidatesAllowed } from "./platform-freeze.mjs";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const EXT_DIR = resolve(REPO_ROOT, "chrome-extension/dist");
const OUT = resolve(
  REPO_ROOT,
  "collaboration/results/real-machine-runs/evidence/LOGIN-ASSIST-CHAIN.json",
);

// 复用固定 profile 目录：**不删**。删一个 Chrome profile 是几万个文件的递归删除，
// 既踩 safe-delete 配额（N257），也没有必要 —— 本探针不改任何登录态。
const PROFILE = "/tmp/ai-collab-login-assist-profile";

/** 只拦这两个站的请求，不做全局 `**​/*`（那会把每个资源都过一遍 JS，慢 30 倍）。 */
const BLOCKED_RE = /^https?:\/\/([^/]*\.)?(duck\.ai|gemini\.google\.com)\//;

async function main() {
  if (!existsSync(EXT_DIR)) {
    console.error(`先跑 node build.js：${EXT_DIR} 不存在`);
    process.exit(2);
  }
  mkdirSync(PROFILE, { recursive: true });
  // 本探针只打开扩展自己的 popup 与 duck/gemini 首页（被拦），不碰其它站点。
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
      viewport: { width: 460, height: 940 },
      ignoreDefaultArgs: ["--disable-extensions"],
      args: [
        "--enable-unsafe-extension-debugging",
        `--disable-extensions-except=${EXT_DIR}`,
        `--load-extension=${EXT_DIR}`,
        "--no-first-run",
        "--no-default-browser-check",
        // 物理层：所有域名在 DNS 阶段就失败，与 Playwright 是否接管无关
        "--host-resolver-rules=MAP * ~NOTFOUND",
      ],
    },
    { purpose: "login-assist-probe" },
  );

  /** 逻辑层：只记录被拦的外站，不真连。 */
  const outbound = [];
  await context.route(BLOCKED_RE, async (route) => {
    outbound.push(route.request().url().slice(0, 120));
    return route.abort();
  });

  try {
    const sw = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
    const extId = new URL(sw.url()).host;
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#login-assist-options .platform-row", {
      state: "attached",
      timeout: 5000,
    });

    /** 读一次只读快照（真调函数，不读函数本身）+ DOM 投影。 */
    const readState = () =>
      page.evaluate(() => {
        const fn = window.__ppLoginState;
        const snap = typeof fn === "function" ? fn() : null;
        return {
          kind: typeof fn,
          snapshot: snap,
          rows: [...document.querySelectorAll("#login-assist-options .platform-row")].map((row) => ({
            id: row.dataset.loginPlatform,
            badgeState: row.querySelector(".platform-badge")?.dataset.state || null,
            badgeText: row.querySelector(".platform-badge")?.textContent?.trim() || "",
            btnText: row.querySelector(".platform-open")?.textContent?.trim() || "",
            btnHidden: !!row.querySelector(".platform-open")?.hidden,
          })),
          statusText: document.getElementById("login-assist-status")?.textContent?.trim() || "",
          hidden: document.getElementById("login-assist-body")?.hidden ?? null,
        };
      });

    /** popup 上下文里数真实标签页（不是 Playwright 的 pages()，避免采样时间差）。 */
    const listDuckTabs = () =>
      page.evaluate(async () => {
        const tabs = await chrome.tabs.query({});
        return tabs
          .filter((t) => /(^|\.)duck\.ai$/.test((() => {
            try {
              return new URL(t.url || "").hostname;
            } catch {
              return "";
            }
          })()))
          .map((t) => ({ id: t.id, url: (t.url || "").slice(0, 60) }));
      });

    // ① 快照是函数、可调用、初始两站都是「未打开」
    const before = await readState();
    const initialOk =
      before.kind === "function" &&
      Array.isArray(before.snapshot?.platforms) &&
      before.snapshot.platforms.length === 2 &&
      before.snapshot.platforms.every((p) => p.state === "closed");
    record(
      "①",
      "__ppLoginState 是函数，调用后两站均为 closed",
      initialOk,
      `typeof=${before.kind} · states=${(before.snapshot?.platforms || [])
        .map((p) => `${p.platformId}:${p.state}`)
        .join(",")}`,
    );

    // ② 面板默认收起；徽标「未打开」，按钮「打开」
    const collapsedOk =
      before.hidden === true &&
      before.rows.length === 2 &&
      before.rows.every((r) => r.badgeText === "未打开" && r.btnText === "打开" && !r.btnHidden);
    record(
      "②",
      "面板默认收起，两行徽标=未打开、按钮=打开",
      collapsedOk,
      `hidden=${before.hidden} · ${before.rows.map((r) => `${r.id}:${r.badgeText}/${r.btnText}`).join(" ")}`,
    );

    // ③ 展开面板（可见性变化，顺带证明折叠接线在真机成立）
    await page.locator("#login-assist-toggle").click({ timeout: 2500 });
    await page.waitForTimeout(300);
    const expanded = await readState();
    const btnVisible = await page
      .locator('#login-assist-options .platform-row[data-login-platform="duck"] .platform-open')
      .isVisible()
      .catch(() => false);
    record(
      "③",
      "点折叠钮后面板展开、「打开」按钮可见可点",
      expanded.hidden === false && btnVisible,
      `hidden=${expanded.hidden} · duck 按钮可见=${btnVisible}`,
    );

    // ④ 点 duck 的「打开」⇒ 状态文案 + 真实标签页 + 快照/徽标变化
    await page
      .locator('#login-assist-options .platform-row[data-login-platform="duck"] .platform-open')
      .click({ timeout: 2500 });
    await page.waitForTimeout(400);
    const afterFirst = await readState();
    const tabsAfterFirst = await listDuckTabs();
    const openedOk =
      /^已打开/.test(afterFirst.statusText) && tabsAfterFirst.length === 1;
    record(
      "④",
      "点「打开」后状态文案=已打开，且 duck.ai 标签页真实存在",
      openedOk,
      `status=「${afterFirst.statusText}」 · duck 标签页=${JSON.stringify(tabsAfterFirst.map((t) => t.id))}`,
    );

    // ⑤ 2.5s 后 popup 自动重探 ⇒ 徽标必须离开「未打开」
    await page.waitForTimeout(2800);
    const afterProbe = await readState();
    const duckRow = afterProbe.rows.find((r) => r.id === "duck");
    const duckSnap = (afterProbe.snapshot?.platforms || []).find((p) => p.platformId === "duck");
    const probeOk =
      duckRow?.badgeState === "unknown" &&
      duckRow?.badgeText === "状态未知" &&
      duckRow?.btnText === "去登录" &&
      duckSnap?.state === "unknown";
    record(
      "⑤",
      "自动重探后 duck 从「未打开」走到「状态未知」（探测不了≠未登录）",
      probeOk,
      `徽标=${duckRow?.badgeState}/${duckRow?.badgeText} · 按钮=${duckRow?.btnText} · 快照=${duckSnap?.state}`,
    );

    // ⑥ 再点一次 ⇒ 复用已有标签页，不新建
    await page
      .locator('#login-assist-options .platform-row[data-login-platform="duck"] .platform-open')
      .click({ timeout: 2500 });
    await page.waitForTimeout(600);
    const afterSecond = await readState();
    const tabsAfterSecond = await listDuckTabs();
    const reuseOk =
      /^已切到/.test(afterSecond.statusText) && tabsAfterSecond.length === 1;
    record(
      "⑥",
      "再点「去登录」复用同一标签页（不叠开）",
      reuseOk,
      `status=「${afterSecond.statusText}」 · duck 标签页数=${tabsAfterSecond.length}`,
    );

    // ⑦ 快照真的会随状态变化（钉死「函数 vs 对象」那个坑）
    const snapChanged =
      JSON.stringify(before.snapshot) !== JSON.stringify(afterProbe.snapshot);
    record(
      "⑦",
      "快照内容随点击变化（证明读的是调用结果，不是函数本身）",
      snapChanged,
      snapChanged ? "before ≠ after" : "两次快照完全相同 ⇒ 又变成零信息量字段了",
    );

    // 收尾：关掉探针自己开的标签页
    await page.evaluate(async (ids) => {
      for (const id of ids) await chrome.tabs.remove(id).catch(() => {});
    }, tabsAfterSecond.map((t) => t.id));

    const ok = steps.every((s) => s.ok);
    writeFileSync(
      OUT,
      JSON.stringify(
        {
          at: new Date().toISOString(),
          probe: "login-assist-probe",
          extension: extId,
          outboundAttempts: outbound,
          allPassed: ok,
          steps,
        },
        null,
        1,
      ),
    );
    console.log(`\n[out] ${OUT}`);
    console.log(`[result] ${ok ? "PASS" : "FAIL"}（${steps.filter((s) => s.ok).length}/${steps.length}）`);
    if (!ok) process.exitCode = 1;
  } finally {
    await context.close();
  }
}

/*
 * isMain 守卫（N52 ③）：本文件是**可执行脚本**，被 import 时不许起浏览器。
 * 没有它的话，任何 import 都会把 node:test 进程拖死（2026-11-20 token-watch 那次）。
 */
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().catch((e) => {
    console.error(`[探针故障] ${e?.stack || e}`);
    process.exit(2);
  });
}
