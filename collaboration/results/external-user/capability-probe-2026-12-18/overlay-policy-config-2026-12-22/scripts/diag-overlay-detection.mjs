#!/usr/bin/env node
/**
 * 诊断：合成浮层为什么没被判定成「遮挡浮层」（2026-12-22）
 *
 * ## 为什么要单独一个诊断脚本
 *
 * 主探针的场景 A 里，「可点类按钮被点了」这条断言没过 —— 扩展**什么都没点**。
 * 两种可能，处置完全不同：
 *
 *   (a) 合成浮层**根本没被判定成遮挡**（几何 / 元素选择器不匹配）
 *       ⇒ 探针的问题，不是产品的问题；
 *   (b) 浮层被判成了遮挡，但流程在**更早一步**就退出了
 *       （人机验证 / 登录墙判定 / 取消）⇒ 要看回执才知道。
 *
 * ⇒ 这个脚本把两者分开：直接在页面里调**同一份实现**的 `findBlockingOverlay`
 *   看它认不认这个浮层，再把 SEND_TO_AI 的**回执/错误**抓出来。
 *
 * 用法：node scripts/diag-overlay-detection.mjs
 */

import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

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
const BATCH_DIR = resolve(
  REPO_ROOT,
  "collaboration/results/external-user/capability-probe-2026-12-18/overlay-policy-config-2026-12-22",
);
const LOG_DIR = resolve(BATCH_DIR, "logs");
const SHOT_DIR = resolve(BATCH_DIR, "screenshots");

const { chromium } = await import(
  new URL(`file://${resolve(EXT_ROOT, "node_modules/playwright/index.mjs")}`).href
);
const ESBUILD_BIN = resolve(EXT_ROOT, "node_modules/.bin/esbuild");

const lines = [];
function log(...args) {
  const line = args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ");
  lines.push(line);
  console.log(line);
}

async function main() {
  mkdirSync(LOG_DIR, { recursive: true });
  mkdirSync(SHOT_DIR, { recursive: true });

  // 打包当前实现（带策略模块）
  const tmp = resolve(LOG_DIR, ".bundle-tmp");
  mkdirSync(tmp, { recursive: true });
  const bundle = resolve(tmp, "diag-new.bundle.js");
  execFileSync(
    ESBUILD_BIN,
    [
      resolve(EXT_ROOT, "src/content/overlay-watch.js"),
      "--bundle",
      "--format=iife",
      "--global-name=__NewOverlay",
      `--outfile=${bundle}`,
    ],
    { cwd: EXT_ROOT, encoding: "utf-8" },
  );

  const browser = await chromium.connectOverCDP(process.env.HOST_URL || "http://127.0.0.1:9223");
  const context = browser.contexts()[0];
  const sw = context.serviceWorkers().find((w) => w.url().includes("service-worker.js"));
  const page = await context.newPage();
  const consoleLines = [];
  page.on("console", (m) => consoleLines.push(`[${m.type()}] ${m.text()}`));
  await page.goto("https://duck.ai/", { waitUntil: "domcontentloaded", timeout: 90000 });
  await page.waitForTimeout(3500);
  await page.addScriptTag({ content: (await import("node:fs")).readFileSync(bundle, "utf-8") });

  // 未注入浮层时，页面自身有没有被判成遮挡的东西？
  const before = await page.evaluate(() => {
    const ta = document.querySelector("textarea[name='user-prompt']");
    const ov = ta ? __NewOverlay.findBlockingOverlay(ta) : null;
    const r = ta?.getBoundingClientRect();
    return {
      composerFound: !!ta,
      rect: r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null,
      overlay: ov ? { cls: ov.overlayClass, buttons: ov.buttons, z: ov.zIndex } : null,
    };
  });
  log(`注入前：${JSON.stringify(before)}`);

  // 注入合成浮层
  const armed = await page.evaluate(() => {
    const ta = document.querySelector("textarea[name='user-prompt']");
    if (!ta) return { ok: false };
    const submit = document.querySelector("button[type='submit']");
    if (submit) {
      submit.setAttribute("disabled", "disabled");
      submit.addEventListener("click", (e) => e.preventDefault(), true);
    }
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
    window.__probeClicks = [];
    const r = ta.getBoundingClientRect();
    const layer = document.createElement("div");
    layer.id = "probe-overlay";
    const box =
      r.width >= 100 && r.height >= 100
        ? { left: r.left - 12, top: r.top - 12, width: r.width + 24, height: r.height + 24 }
        : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
    layer.style.cssText =
      `position:fixed;z-index:2147483000;left:${Math.max(0, box.left)}px;` +
      `top:${Math.max(0, box.top)}px;width:${box.width}px;height:${box.height}px;` +
      `background:#101418;border:2px solid #ff5c5c;padding:12px;box-sizing:border-box;`;
    for (const label of ["请勿使用", "同意"]) {
      const btn = document.createElement("button");
      btn.textContent = label;
      btn.style.cssText = "display:block;margin:6px 0;padding:6px 10px;";
      btn.addEventListener("click", () => window.__probeClicks.push(label));
      layer.appendChild(btn);
    }
    document.body.appendChild(layer);
    return { ok: true, box, rect: { x: r.left, y: r.top, w: r.width, h: r.height } };
  });
  log(`浮层几何：${JSON.stringify(armed)}`);
  await page.screenshot({ path: resolve(SHOT_DIR, "20-diag-overlay.png") });

  // 页面里直接问实现：认不认这个浮层？
  const detected = await page.evaluate(() => {
    const ta = document.querySelector("textarea[name='user-prompt']");
    const ov = ta ? __NewOverlay.findBlockingOverlay(ta) : null;
    const hit = document.elementFromPoint(
      ta.getBoundingClientRect().left + ta.getBoundingClientRect().width / 2,
      ta.getBoundingClientRect().top + ta.getBoundingClientRect().height / 2,
    );
    return {
      overlay: ov ? { cls: ov.overlayClass, buttons: ov.buttons, z: ov.zIndex, text: ov.text } : null,
      hitTag: hit ? hit.tagName + "." + String(hit.className).slice(0, 40) : null,
      hitInsideOverlay: hit ? !!document.getElementById("probe-overlay")?.contains(hit) : false,
    };
  });
  log(`浮层判定：${JSON.stringify(detected)}`);

  const tabIdPre = await sw.evaluate(async () => {
    const tabs = await chrome.tabs.query({ url: "https://duck.ai/*" });
    return tabs[0]?.id ?? null;
  });

  // ★ 内容脚本世界里 chrome.storage.sync.get 到底**能不能 resolve**？
  //   （主探针里扩展侧一条 overlay-debug 日志都没有、回执也不回 ⇒
  //     怀疑卡在内容脚本新加的 await loadOverlayPolicy() 上）
  const storageProbe = await sw.evaluate(async (id) => {
    const r = await chrome.scripting.executeScript({
      target: { tabId: id },
      world: "ISOLATED",
      func: async () => {
        const out = { hasApi: typeof chrome?.storage?.sync?.get === "function" };
        try {
          const value = await Promise.race([
            chrome.storage.sync.get("overlayPolicy").then((v) => `resolved:${JSON.stringify(v)}`),
            new Promise((r) => setTimeout(() => r("TIMEOUT-3s"), 3000)),
          ]);
          out.value = value;
        } catch (e) {
          out.error = String(e?.message || e);
        }
        return out;
      },
    });
    return r?.[0]?.result ?? null;
  }, tabIdPre);
  log(`内容脚本世界 storage 探针：${JSON.stringify(storageProbe)}`);

  // 真触发一次 SEND_TO_AI，把回执/错误抓出来
  const tabId = await sw.evaluate(async () => {
    const tabs = await chrome.tabs.query({ url: "https://duck.ai/*" });
    return tabs[0]?.id ?? null;
  });
  log(`tabId=${tabId}`);
  await sw.evaluate((id) => {
    globalThis.__probeResp = null;
    globalThis.__probeErr = null;
    chrome.tabs
      .sendMessage(id, {
        type: "SEND_TO_AI",
        prompt: "浮层诊断探针（不会真的发出）",
        runId: "probe-diag",
        sendId: "probe-diag",
      })
      .then((r) => {
        globalThis.__probeResp = r;
      })
      .catch((e) => {
        globalThis.__probeErr = String(e?.message || e);
      });
  }, tabId);
  await page.waitForTimeout(6000);
  const clicks = await page.evaluate(() => window.__probeClicks || []);
  const resp = await sw.evaluate(() => ({ resp: globalThis.__probeResp, err: globalThis.__probeErr }));
  log(`点到：${JSON.stringify(clicks)}`);
  log(`回执/错误：${JSON.stringify(resp)}`);
  log(`内容脚本控制台（后 25 条）：`);
  for (const l of consoleLines.slice(-25)) log(`  ${l}`);

  writeFileSync(resolve(LOG_DIR, "diag-output.txt"), lines.join("\n"), "utf-8");
  await page.close();
  await browser.close();
}

main().catch((error) => {
  log(`诊断异常：${error?.stack || error}`);
  writeFileSync(resolve(LOG_DIR, "diag-output.txt"), lines.join("\n"), "utf-8");
  process.exit(2);
});
