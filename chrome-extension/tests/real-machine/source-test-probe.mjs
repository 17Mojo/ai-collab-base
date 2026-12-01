/**
 * SOURCE_TEST 事件交互探针（2026-12-01，用户裁定 5）
 *
 * 用户明确要求：「测试」的判据和测试方向**从事件交互测试中找出来，不要先猜**。
 * 所以这个探针不预设结论 —— 它对几个真实 URL 真发 `SOURCE_TEST` 消息，
 * 把后台返回的**原始信号**落盘，供下一轮据此定判据。
 *
 * 边界：
 *  - 不登录、不保存、不点任何站内按钮；
 *  - 目标站用 `SOURCE_TEST` 自己的逻辑打开/关闭标签页；
 *  - 允许真实网络（否则测不到登录墙），但被拦的站也会如实记录。
 *
 * 用法：`node build.js && node tests/real-machine/source-test-probe.mjs`
 */

import { mkdirSync, existsSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

import { launchGuardedContext } from "./profile-lock.mjs";
import { assertCandidatesAllowed } from "./platform-freeze.mjs";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const EXT_DIR = resolve(REPO_ROOT, "chrome-extension/dist");
const OUT = resolve(
  REPO_ROOT,
  "collaboration/results/real-machine-runs/evidence/SOURCE-TEST-CALIBRATION.json",
);
/*
 * ★ N265（2026-12-01）：持久化 profile 会缓存**旧版 unpacked 扩展**。
 * 现象：dist/service-worker.js 已经有 tab-level 降级，真机却仍返回旧版错误，
 * 且新加的 stage 字段根本没出现 —— 说明跑的是缓存里的旧 SW，不是磁盘上的产物。
 * 换一个全新 profile 后同一份 dist 立即通过。
 * ⇒ profile 路径必须跟构建产物绑定：每次 build 换 profile，避免拿旧证据判新代码。
 */
const BUILD_STAMP = existsSync(resolve(EXT_DIR, "service-worker.js"))
  ? Math.floor(statSync(resolve(EXT_DIR, "service-worker.js")).mtimeMs)
  : 0;
const PROFILE =
  process.env.SOURCE_TEST_PROFILE || `/tmp/ai-collab-source-test-${BUILD_STAMP}`;

/** 有意挑形态不同的站：老牌登录墙、AI 站、纯静态站。 */
const TARGETS = [
  "https://duck.ai/",
  "https://gemini.google.com/",
  "https://example.com/",
];

async function main() {
  if (!existsSync(EXT_DIR)) {
    console.error(`先跑 node build.js：${EXT_DIR} 不存在`);
    process.exit(2);
  }
  mkdirSync(PROFILE, { recursive: true });
  assertCandidatesAllowed([]);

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
      ],
    },
    { purpose: "source-test-calibration" },
  );

  const results = [];
  try {
    const sw = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
    const extId = new URL(sw.url()).host;
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: "domcontentloaded" });

    for (const url of TARGETS) {
      const at = new Date().toISOString();
      try {
        // 真发事件 —— 与 UI 的「测试」按钮走同一条消息路径，不直接调函数
        const res = await page.evaluate(async (u) => {
          return await chrome.runtime.sendMessage({ type: "SOURCE_TEST", url: u });
        }, url);
        results.push({ url, at, ok: !!res?.success, response: res });
        console.log(
          `${res?.success ? "✅" : "❌"} ${url} — via=${res?.result?.via || "n/a"} ` +
            `loginHits=${JSON.stringify(res?.result?.signals?.loginHits || [])} ` +
            `logoutHits=${JSON.stringify(res?.result?.signals?.logoutHits || [])} ` +
            `composer=${res?.result?.signals?.hasComposer} verdict=${res?.result?.verdict} ` +
            `canJudgeLogin=${res?.result?.canJudgeLogin}`,
        );
      } catch (error) {
        results.push({ url, at, ok: false, error: String(error?.message || error) });
        console.log(`❌ ${url} — 事件异常：${error?.message || error}`);
      }
    }

    // 关键结构断言：测试事件不许顺手保存新源
    const list = await page.evaluate(async () =>
      await chrome.runtime.sendMessage({ type: "SOURCE_LIST" }),
    );
    // 只检查「测试过但原先不在内置清单里的站」有没有被顺手保存。
    // duck/gemini 本来就是内置源，不能算「新增」。
    const builtinHosts = new Set(["duck.ai", "gemini.google.com"]);
    const added = (list?.result?.sources || []).filter((s) =>
      TARGETS.some((u) => new URL(u).hostname === s.host && !builtinHosts.has(s.host)),
    );
    const noAutoSave = added.length === 0;
    console.log(`${noAutoSave ? "✅" : "❌"} SOURCE_TEST 后清单未自动新增源`);
    results.push({ check: "no-auto-save", ok: noAutoSave, at: new Date().toISOString() });

    writeFileSync(
      OUT,
      JSON.stringify({ at: new Date().toISOString(), probe: "source-test-calibration", results }, null, 1),
    );
    console.log(`\n[out] ${OUT}`);
  } finally {
    await context.close();
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().catch((e) => {
    console.error(`[探针故障] ${e?.stack || e}`);
    process.exit(2);
  });
}
