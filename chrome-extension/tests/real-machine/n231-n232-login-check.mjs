/**
 * N231 / N232 的「真人登录态」取证探针（2026-12-01）
 *
 * 用户裁定：登录由真人完成，脚本不登录、不猜、不发送。
 * 本探针只回答一个问题：**登录之后，两个站点的会话是不是真的可用了？**
 *
 * 它做三件事：
 *   1. 接上 9223 常驻实例，用 `stage=parse-url` 确认扩展 SW 是新版（N265）；
 *   2. 在 duck.ai / gemini.google.com 上跑生产同一份登录判据 `probeLogin/verdictOf`；
 *   3. 从扩展页向同一标签页发 `PROBE_LOGIN`，记录扩展自己看到的结论。
 *
 * 明确不做：不点登录、不注入文字、不点发送、不等回复、不关真人开的标签页。
 * 所以它不能单独关闭 N231/N232 —— 它只把「人已经登录」变成可复核的磁盘证据。
 * 发送/回复闭环仍需真人在 UI 上跑一次 Pack，另取证据。
 *
 * 用法：`node tests/real-machine/n231-n232-login-check.mjs`
 * 退出码：0 = 两站均判已登录；1 = 至少一站未登录；2 = 探针自身故障。
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

import { attachOrLaunch } from "./browser-attach.mjs";
import { probeLogin, verdictOf } from "./login-verdict.mjs";
import { assertCandidatesAllowed } from "./platform-freeze.mjs";

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const OUT = resolve(
  REPO_ROOT,
  "collaboration/results/real-machine-runs/evidence/N231-N232-LOGIN-CHECK.json",
);
const TARGETS = [
  { id: "duck", url: "https://duck.ai/", pattern: "https://duck.ai/*" },
  { id: "gemini", url: "https://gemini.google.com/", pattern: "https://gemini.google.com/*" },
];
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

export async function checkLoginOn(target, context, extPage) {
  const existing = context.pages().find((p) => {
    try {
      return new URL(p.url()).hostname === new URL(target.url).hostname;
    } catch {
      return false;
    }
  });
  const page = existing || (await context.newPage());
  if (!existing) {
    await page.goto(target.url, { waitUntil: "domcontentloaded", timeout: 30000 });
  }
  await delay(2500); // 登录弹窗/账号区是异步插入的，单次立即采样会误判（N63）

  const raw = await probeLogin(page);
  const verdict = verdictOf(raw);
  // accountUnverified=true 时，把「为什么没取到账号信号」变成可查的 DOM 证据，
  // 而不是下一次又靠猜。只读，不点、不改。
  const accountCandidates = await page.evaluate(() => {
    const re = /avatar|user-?info|userinfo|profile|account|user-?name|nickname/i;
    const out = [];
    for (const el of document.querySelectorAll("*")) {
      const cls = typeof el.className === "string" ? el.className : "";
      if (!re.test(cls) && !re.test(el.id || "")) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      out.push({
        tag: el.tagName,
        cls: cls.slice(0, 80),
        id: String(el.id || "").slice(0, 60),
        text: (el.innerText || "").slice(0, 60),
      });
      if (out.length >= 12) break;
    }
    return out;
  });
  const extVerdict = await extPage.evaluate(
    async (pattern) => {
      const tabs = await chrome.tabs.query({ url: pattern });
      if (!tabs.length) return { probed: false, why: "扩展侧看不到这个标签页" };
      const res = await chrome.tabs.sendMessage(tabs[0].id, { type: "PROBE_LOGIN" }).catch((e) => ({
        success: false,
        error: e?.message || String(e),
      }));
      return { probed: true, tabId: tabs[0].id, response: res };
    },
    target.pattern,
  );
  return {
    id: target.id,
    url: page.url(),
    reusedTab: !!existing,
    at: new Date().toISOString(),
    prodVerdict: verdict,
    raw: {
      url: raw.url,
      title: raw.title,
      composerVisible: raw.composerVisible,
      hints: raw.hints,
      loginModal: raw.loginModal,
      pageCta: raw.pageCta?.slice?.(0, 3),
      accountUnverified: raw.accountUnverified,
      error: raw.error,
    },
    extensionVerdict: extVerdict,
    accountCandidates,
  };
}

export async function runLoginCheck() {
  // 登录取证只碰 duck / gemini 这两个**登录辅助目标**，不进共创候选集；
  // 空集过闸 = 不把任何冻结的共创站放进候选（与 source-test-probe 同一口径）。
  assertCandidatesAllowed([]);
  const { context, release, attached } = await attachOrLaunch({ purpose: "n231-n232-login-check" });
  try {
    let sw = context.serviceWorkers()[0];
    if (!sw) sw = await context.waitForEvent("serviceworker", { timeout: 10000 }).catch(() => null);
    if (!sw) throw new Error("拿不到扩展 service worker");
    const extId = new URL(sw.url()).host;
    const extPage = await context.newPage();
    await extPage.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: "domcontentloaded" });
    const versionProbe = await extPage.evaluate(
      async () => await chrome.runtime.sendMessage({ type: "SOURCE_TEST", url: "not a url" }),
    );
    const registry = await extPage.evaluate(async () => {
      const res = await chrome.runtime.sendMessage({ type: "SOURCE_LIST" });
      return (res?.result?.sources || []).map((s) => ({
        id: s.id,
        loginCompletedAt: s.loginCompletedAt,
        cacheState: s.cache?.state,
      }));
    });
    if (versionProbe?.stage !== "parse-url") {
      throw new Error("扩展 SW 不是当前版本（stage=parse-url 探针没过）；先在 9223 上重载扩展");
    }

    const results = [];
    for (const t of TARGETS) {
      try {
        results.push(await checkLoginOn(t, context, extPage));
      } catch (error) {
        results.push({ id: t.id, url: t.url, at: new Date().toISOString(), error: error?.message || String(error) });
      }
    }
    await extPage.close().catch(() => {});
    const allLoggedIn = results.length === TARGETS.length &&
      results.every((r) => r.prodVerdict?.loggedIn === true && r.prodVerdict?.accountUnverified !== true);
    const payload = {
      at: new Date().toISOString(),
      probe: "n231-n232-login-check",
      note: "真人登录态取证；不发送、不关闭真人标签页。发送/回复闭环仍需另取证据。",
      registry,
      allLoggedIn,
      results,
    };
    mkdirSync(resolve(OUT, ".."), { recursive: true });
    writeFileSync(OUT, JSON.stringify(payload, null, 1));
    for (const r of results) {
      // 三态输出：不能把「看起来有人登录了」打印成 ✅ 已登录 —— 那正是 N34 的病。
      const mark = !r.prodVerdict?.loggedIn
        ? "❌"
        : r.prodVerdict?.accountUnverified
          ? "⚠️"
          : "✅";
      console.log(`${mark} ${r.id} — ${r.prodVerdict?.why || r.error || "无结论"}`);
    }
    if (!allLoggedIn) {
      console.log("[结论] 未拿到账号信号，不登记为「真人已登录」；N231/N232 保持 open。");
    }
    console.log(`[out] ${OUT}`);
    return payload;
  } finally {
    // 接上常驻实例时，真人开的标签页不能替他关；
    // 自己起的实例则必须正常关闭，别把浏览器进程漏在后台。
    await release({ keepPages: attached });
  }
}

if (isMain) {
  runLoginCheck()
    .then((p) => process.exit(p.allLoggedIn ? 0 : 1))
    .catch((e) => {
      console.error(`[探针故障] ${e?.stack || e}`);
      process.exit(2);
    });
}
