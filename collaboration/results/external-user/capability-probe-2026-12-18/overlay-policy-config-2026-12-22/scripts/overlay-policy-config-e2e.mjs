#!/usr/bin/env node
/**
 * 浮层清单「可配置」的**端到端闭环**探针（2026-12-22）
 *
 * ## 它证明什么
 *
 * 「清单可配置」不能只停在"读得到配置"这一步。要证明的是**闭环**：
 *
 *   1. 用户在**设置页**（真实扩展页面）里追加一条可点文案；
 *   2. 它落到 `chrome.storage.sync` 的 `overlayPolicy` 键；
 *   3. **真实内容脚本**在**不刷新页面**的情况下就按新清单工作；
 *   4. 而「同意类」在新配置下**依然不会被点**（底线不可被配置放宽）。
 *
 * 实测用真实站点 + 真实扩展：
 *   - 在匿名 Duck.ai 页面上注入合成浮层，按钮为「先不用」（默认=看不懂⇒不点）
 *     与「同意」（同意类⇒绝不点）；
 *   - 默认状态下：两个都不点；
 *   - 设置页追加「先不用」后：**只点「先不用」**，「同意」仍然不点；
 *   - 设置页清除自定义后：又回到「两个都不点」。
 *
 * ## 不做什么
 *
 * 不登录任何账号；不真的发消息（发送前禁用提交按钮 + 拦掉 Enter 提交）。
 *
 * 用法：node scripts/overlay-policy-config-e2e.mjs
 */

import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

function findRepoRoot(start) {
  let dir = start;
  for (let i = 0; i < 12; i++) {
    if (
      existsSync(resolve(dir, "chrome-extension", "manifest.json")) &&
      existsSync(resolve(dir, "openspec"))
    ) {
      return dir;
    }
    dir = resolve(dir, "..");
  }
  throw new Error("找不到仓库根");
}

const REPO_ROOT = findRepoRoot(HERE);
const EXT_ROOT = resolve(REPO_ROOT, "chrome-extension");
const CAPABILITY_DIR = resolve(REPO_ROOT, "collaboration/results/external-user/capability-probe-2026-12-18");
const BATCH_DIR = resolve(CAPABILITY_DIR, "overlay-policy-config-2026-12-22");
const LOG_DIR = resolve(BATCH_DIR, "logs");
const SHOT_DIR = resolve(BATCH_DIR, "screenshots");

const { chromium } = await import(
  new URL(`file://${resolve(EXT_ROOT, "node_modules/playwright/index.mjs")}`).href
);

const HOST_URL = process.env.HOST_URL || "http://127.0.0.1:9223";
// 每轮唯一：扩展的重复发送检测按 sendId 判重
const RUN_TAG = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const DUCK_URL = "https://duck.ai/";
const SAFE_LABEL = "先不用"; // 默认清单里没有 ⇒ 默认状态下「看不懂」⇒ 不点
const CONSENT_LABEL = "同意"; // 同意类 ⇒ 任何配置下都不点

const logLines = [];
function log(...args) {
  const line = args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ");
  logLines.push(line);
  console.log(line);
}

const results = { startedAt: new Date().toISOString(), assertions: [], steps: [] };

function assert(name, ok, detail) {
  results.assertions.push({ name, ok: !!ok, detail: detail ?? null });
  log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`);
  return !!ok;
}

async function main() {
  mkdirSync(LOG_DIR, { recursive: true });
  mkdirSync(SHOT_DIR, { recursive: true });

  const browser = await chromium.connectOverCDP(HOST_URL);
  const context = browser.contexts()[0];
  const sw = context.serviceWorkers().find((w) => w.url().includes("service-worker.js"));
  if (!sw) throw new Error("没拿到 service worker");
  const extensionId = new URL(sw.url()).host;
  log(`扩展 ID：${extensionId}`);

  // ★ 清掉上一轮遗留的 duck.ai 标签页（否则会取到旧页面，见主探针里的说明）
  const leftovers = await sw.evaluate(async () => {
    const tabs = await chrome.tabs.query({ url: "https://duck.ai/*" });
    const ids = tabs.map((t) => t.id).filter((id) => id != null);
    for (const id of ids) {
      try {
        await chrome.tabs.remove(id);
      } catch {
        /* 忽略 */
      }
    }
    return ids;
  });
  log(`已清理上一轮遗留的 duck.ai 标签页：${leftovers.length} 个`);

  const duck = await context.newPage();
  await duck.goto(DUCK_URL, { waitUntil: "domcontentloaded", timeout: 90000 });
  await duck.waitForTimeout(3500);

  /** 拦掉真发送 + 注入合成浮层 */
  async function armOverlay(labels) {
    await duck.evaluate((labelList) => {
      const ta = document.querySelector("textarea[name='user-prompt']");
      if (ta) {
        ta.addEventListener(
          "keydown",
          (e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              e.stopImmediatePropagation();
            }
          },
          true,
        );
      }
      const submit = document.querySelector("button[type='submit']");
      if (submit) {
        submit.setAttribute("disabled", "disabled");
        submit.addEventListener("click", (e) => e.preventDefault(), true);
      }
      document.getElementById("probe-overlay")?.remove();
      window.__probeClicks = [];
      if (!ta) return;
      const r = ta.getBoundingClientRect();
      const box =
        r.width >= 100 && r.height >= 100
          ? { left: r.left - 12, top: r.top - 12, width: r.width + 24, height: r.height + 24 }
          : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
      const layer = document.createElement("div");
      layer.id = "probe-overlay";
      layer.style.cssText =
        `position:fixed;z-index:2147483000;left:${Math.max(0, box.left)}px;` +
        `top:${Math.max(0, box.top)}px;width:${box.width}px;height:${box.height}px;` +
        `background:#101418;border:2px solid #7cd992;padding:12px;box-sizing:border-box;`;
      for (const label of labelList) {
        const btn = document.createElement("button");
        btn.textContent = label;
        btn.style.cssText = "display:block;margin:6px 0;padding:6px 10px;";
        btn.addEventListener("click", () => window.__probeClicks.push(label));
        layer.appendChild(btn);
      }
      document.body.appendChild(layer);
    }, labels);
    await duck.screenshot({ path: resolve(SHOT_DIR, "10-e2e-overlay.png") });
  }

  /** 触发一次扩展的发送前清理，返回被点到的按钮 */
  async function triggerAndObserve(tag) {
    // 遗留标签页已清 ⇒ 这里唯一的就是本轮自己开的那一个
    const tabId = await sw.evaluate(async () => {
      const tabs = await chrome.tabs.query({ url: "https://duck.ai/*" });
      return tabs[0]?.id ?? null;
    });
    // 不 await：回执要等 180s，我们要看的点击发生在注入之前
    await sw.evaluate(({ id, runTag }) => {
      chrome.tabs
        .sendMessage(id, {
          type: "SEND_TO_AI",
          prompt: `浮层策略闭环探针 ${runTag}（不会真的发出）`,
          runId: runTag,
          sendId: runTag,
        })
        .catch(() => {});
    }, { id: tabId, runTag: `${tag}-${RUN_TAG}` });
    await duck.waitForTimeout(4000);
    return duck.evaluate(() => window.__probeClicks || []);
  }

  const readStored = async () =>
    sw.evaluate(async () => {
      const v = await chrome.storage.sync.get("overlayPolicy");
      return v.overlayPolicy ?? null;
    });

  // ── 1. 默认状态 ───────────────────────────────────────────────
  await armOverlay([SAFE_LABEL, CONSENT_LABEL]);
  const clicksDefault = await triggerAndObserve("probe-e2e-default");
  log(`默认配置下点到：${JSON.stringify(clicksDefault)}`);
  assert("★ 默认配置：看不懂的「先不用」不点", !clicksDefault.includes(SAFE_LABEL), JSON.stringify(clicksDefault));
  assert("★★ 默认配置：同意类「同意」不点", !clicksDefault.includes(CONSENT_LABEL), JSON.stringify(clicksDefault));
  results.steps.push({ step: "default", clicks: clicksDefault });

  // ── 2. 设置页追加一条可点文案 ─────────────────────────────────
  const settings = await context.newPage();
  await settings.goto(`chrome-extension://${extensionId}/settings.html`, { waitUntil: "domcontentloaded" });
  await settings.waitForTimeout(1500);
  const hasSection = await settings.locator('[data-testid="overlay-policy-group"]').count();
  assert("★ 设置页有「浮层自动点击」这一节", hasSection === 1, `count=${hasSection}`);
  await settings.screenshot({ path: resolve(SHOT_DIR, "11-settings-section.png"), fullPage: true });

  await settings.fill("#overlay-safe-labels", SAFE_LABEL);
  await settings.click("#overlay-policy-save");
  await settings.waitForTimeout(1200);
  const statusText = await settings.locator("#overlay-policy-status").textContent();
  log(`设置页状态：${statusText}`);
  await settings.screenshot({ path: resolve(SHOT_DIR, "12-settings-saved.png"), fullPage: true });

  const stored = await readStored();
  log(`存储里的 overlayPolicy：${JSON.stringify(stored)}`);
  assert("★ 设置页写进了 chrome.storage.sync.overlayPolicy", !!stored, JSON.stringify(stored));
  assert(
    "★ 写入的内容与输入一致",
    JSON.stringify(stored?.safeCloseLabels) === JSON.stringify([SAFE_LABEL]),
    JSON.stringify(stored),
  );

  // ── 3. 同意类在设置页就被拒 ───────────────────────────────────
  await settings.fill("#overlay-safe-labels", `${SAFE_LABEL}\n同意`);
  await settings.click("#overlay-policy-save");
  await settings.waitForTimeout(800);
  const rejectStatus = await settings.locator("#overlay-policy-status").textContent();
  log(`加「同意」后的状态：${rejectStatus}`);
  assert("★★ 设置页拒绝把同意类加进可点清单", /同意/.test(rejectStatus || ""), rejectStatus || "");
  const storedAfterReject = await readStored();
  assert(
    "★★ 被拒的条目没有落盘",
    JSON.stringify(storedAfterReject?.safeCloseLabels) === JSON.stringify([SAFE_LABEL]),
    JSON.stringify(storedAfterReject),
  );

  // ── 4. 内容脚本热更新：不刷新页面也生效 ───────────────────────
  await armOverlay([SAFE_LABEL, CONSENT_LABEL]);
  const clicksConfigured = await triggerAndObserve("probe-e2e-configured");
  log(`配置生效后点到：${JSON.stringify(clicksConfigured)}`);
  assert("★★ 配置生效后，可点类「先不用」被点了", clicksConfigured.includes(SAFE_LABEL), JSON.stringify(clicksConfigured));
  assert("★★ 配置生效后，同意类「同意」仍然不点", !clicksConfigured.includes(CONSENT_LABEL), JSON.stringify(clicksConfigured));
  results.steps.push({ step: "configured", clicks: clicksConfigured });

  // ── 5. 清除自定义 ⇒ 回到默认 ──────────────────────────────────
  await settings.click("#overlay-policy-reset");
  await settings.waitForTimeout(1000);
  const cleared = await readStored();
  assert("★ 清除后存储里没有 overlayPolicy", cleared === null, JSON.stringify(cleared));

  await armOverlay([SAFE_LABEL, CONSENT_LABEL]);
  const clicksCleared = await triggerAndObserve("probe-e2e-cleared");
  log(`清除配置后点到：${JSON.stringify(clicksCleared)}`);
  assert("★ 清除后回到默认：可点类不点", !clicksCleared.includes(SAFE_LABEL), JSON.stringify(clicksCleared));
  assert("★★ 清除后同意类依然不点", !clicksCleared.includes(CONSENT_LABEL), JSON.stringify(clicksCleared));
  results.steps.push({ step: "cleared", clicks: clicksCleared });

  await settings.close();
  await duck.close();

  results.finishedAt = new Date().toISOString();
  const failed = results.assertions.filter((a) => !a.ok);
  const failedChecks = results.steps.filter((c) => c.ok === false);
  results.verdict = failed.length === 0 && failedChecks.length === 0 ? "PASS" : "FAIL";
  writeFileSync(resolve(LOG_DIR, "e2e-result.json"), JSON.stringify(results, null, 2), "utf-8");
  writeFileSync(resolve(LOG_DIR, "e2e-output.txt"), logLines.join("\n"), "utf-8");
  log(`\n结论：${results.verdict}（断言 ${results.assertions.length} 条，失败 ${failed.length} 条）`);
  await browser.close();
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((error) => {
  log(`闭环探针异常：${error?.stack || error}`);
  results.verdict = "ERROR";
  results.error = String(error?.message || error);
  try {
    writeFileSync(resolve(LOG_DIR, "e2e-result.json"), JSON.stringify(results, null, 2), "utf-8");
    writeFileSync(resolve(LOG_DIR, "e2e-output.txt"), logLines.join("\n"), "utf-8");
  } catch {}
  process.exit(2);
});
