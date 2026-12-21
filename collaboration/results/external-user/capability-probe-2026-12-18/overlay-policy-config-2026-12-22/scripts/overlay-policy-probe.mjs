#!/usr/bin/env node
/**
 * 浮层清单「可配置」改造 —— 匿名 Duck.ai 实跑探针（2026-12-22）
 *
 * ## 它证明什么
 *
 * **1. 默认配置下，三分类判据与改动前逐字一致。**
 *    「改动前」不是靠回忆，是从 git 里把 `e7f6576`（2026-12-21 收紧版）的
 *    `src/content/overlay-watch.js` **原样取出**、用 esbuild 打成 IIFE 注入
 *    真实页面；「改动后」是本工作树的同名文件同样打包注入。
 *    两者对**同一批标签**分类，逐条比对。
 *
 *    标签来源有两处：
 *      - 固定语料（可点 / 绝不点 / 看不懂三类，含大小写与空白变体）；
 *      - **真页面上采集到的所有按钮文案**（Duck.ai 匿名态的真实 DOM）。
 *
 * **2. 「绝不点」不可被配置放宽。**
 *    在真实页面里把「同意 / 接受 / 继续 / 我知道了 / 开启」塞进可点清单，
 *    看新实现把它们判成什么。
 *
 * **3. 扩展真身在真实站点上的行为。**
 *    往真实 Duck.ai 页面注入一个合成浮层（按钮：可点类 + 同意类），
 *    触发扩展**真实内容脚本**的发送前清理，观察**到底点了哪个按钮**。
 *
 * ## 不做什么（重要）
 *
 * - **不登录任何账号**：全程匿名，不输入任何凭据。
 * - **不真的发消息**：发送前把 duck.ai 的提交按钮 disable，并拦掉 textarea 的
 *   Enter 提交 ⇒ 流程会走到「点发送」那一步之前/之上，但**消息不会发出去**。
 * - 不改浏览器 profile 的凭据、不动主工作区。
 *
 * ## 用法
 *
 *   node scripts/overlay-policy-probe.mjs            # 默认批次目录
 *   node scripts/overlay-policy-probe.mjs --batch <名字>
 *
 * 退出码：0 = 全部断言通过；1 = 有断言失败（详见输出与 logs/probe-result.json）。
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

/** 往上找仓库根（含 chrome-extension 与 openspec 的那一层）。 */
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
  throw new Error(`找不到仓库根（从 ${start} 往上没找到 chrome-extension/manifest.json）`);
}

const REPO_ROOT = findRepoRoot(HERE);
const EXT_ROOT = resolve(REPO_ROOT, "chrome-extension");

// playwright / esbuild 都不在仓库根的 node_modules 里（它们只在 chrome-extension/ 下），
// 而本探针住在 collaboration/results/… 下 ⇒ Node 的包解析找不到它们。
// ⇒ 按**绝对路径**动态引入（ESM 下 NODE_PATH 不生效）。
const { chromium } = await import(
  new URL(`file://${resolve(EXT_ROOT, "node_modules/playwright/index.mjs")}`).href
);
const ESBUILD_BIN = resolve(EXT_ROOT, "node_modules/.bin/esbuild");
const CAPABILITY_DIR = resolve(REPO_ROOT, "collaboration/results/external-user/capability-probe-2026-12-18");

/** 批次名：默认取脚本所在目录名。 */
const batchArgIndex = process.argv.indexOf("--batch");
const BATCH_DIR =
  batchArgIndex > -1
    ? resolve(CAPABILITY_DIR, process.argv[batchArgIndex + 1])
    : resolve(CAPABILITY_DIR, "overlay-policy-config-2026-12-22");
const LOG_DIR = resolve(BATCH_DIR, "logs");
const SHOT_DIR = resolve(BATCH_DIR, "screenshots");

const HOST_URL = process.env.HOST_URL || "http://127.0.0.1:9223";
// ★ 每轮唯一：扩展的重复发送检测按 sendId 判重 ⇒ 重用同一个 id 会被直接拒掉
const RUN_TAG = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const BASE_COMMIT = "e7f6576"; // 2026-12-21 收紧版（改动前的基线）
const DUCK_URL = "https://duck.ai/";

const logLines = [];
function log(...args) {
  const line = args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ");
  logLines.push(line);
  console.log(line);
}

/** 语料：三类各一组（含大小写 / 空白变体）。 */
const CORPUS = [
  // 可点（内置清单里的全部 + 变体）
  "×", "✕", "✖", "x", "关闭", "Close", "Close dialog", "关闭弹窗", "关闭对话框",
  "Not now", "Later", "Maybe later", "稍后再说", "以后再说", "下次再说", "稍后再看", "暂不",
  "不再显示", "不再提示", "拒绝全部", "全部拒绝", "Reject all", "仅必要", "仅必要 Cookie",
  "仅使用必要的 Cookie", "Necessary only", "Essential only", "请勿使用", "Don't use",
  "Do not use", "跳过", "Skip", "跳过引导", "Skip tour",
  // 绝不点（同意 / 授权 / 消费 / 危险 / 认证）
  "同意", "接受", "同意全部", "接受全部", "我知道了", "知道了", "好的", "确定", "确认",
  "继续", "开始", "体验", "进入", "开通", "开启", "启用", "我已满18岁", "已满 18 岁",
  "订阅", "立即购买", "支付", "付款", "升级", "付费", "登录", "注册", "获取验证码",
  "分享", "发送反馈", "删除全部数据", "清空账号", "举报", "退出登录",
  "Accept", "Accept all", "Agree", "I agree", "Got it", "Got it, let's go", "OK",
  "Okay", "Yes", "Continue", "Allow", "Enable", "Upgrade", "Subscribe", "Buy",
  "Purchase", "Pay", "Login", "Log in", "Sign in", "Sign up", "Register", "Share",
  "Send", "Feedback", "Delete", "Remove", "Clear", "Confirm",
  // 看不懂
  "取消", "拒绝", "了解更多", "关闭账户", "随便一个看不懂的按钮",
  "不同意", "拒绝全部并继续", "暂不升级", "",
];

const results = { startedAt: new Date().toISOString(), checks: [], assertions: [] };

function assert(name, ok, detail) {
  results.assertions.push({ name, ok: !!ok, detail: detail ?? null });
  log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`);
  return !!ok;
}

async function check(name, fn) {
  try {
    const detail = await fn();
    results.checks.push({ name, ok: true, detail: detail ?? null });
    return detail;
  } catch (error) {
    results.checks.push({ name, ok: false, error: String(error?.message || error) });
    log(`⚠️  ${name} 失败：${error?.message || error}`);
    return null;
  }
}

/**
 * 打包三份 IIFE：旧实现（git 里的基线）、新实现、共享策略模块。
 */
function buildBundles() {
  const tmp = resolve(LOG_DIR, ".bundle-tmp");
  mkdirSync(tmp, { recursive: true });

  // 旧实现：把基线提交里的整棵 src/ 原样取出来（保持「改动前」的原貌，
  // 目录结构也保持 ⇒ 它自己的相对 import 才解析得动）
  execFileSync(
    "bash",
    ["-lc", `git archive ${BASE_COMMIT} chrome-extension/src | tar -x -C "${tmp}"`],
    { cwd: REPO_ROOT, encoding: "utf-8", maxBuffer: 8 * 1024 * 1024 },
  );
  const oldEntry = resolve(tmp, "chrome-extension/src/content/overlay-watch.js");

  const esbuild = (entry, globalName, outfile, cwd) =>
    execFileSync(
      ESBUILD_BIN,
      [entry, "--bundle", "--format=iife", `--global-name=${globalName}`, `--outfile=${outfile}`],
      { cwd, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 8 * 1024 * 1024 },
    );

  const oldBundle = resolve(tmp, "old-overlay.bundle.js");
  const newBundle = resolve(tmp, "new-overlay.bundle.js");
  const policyBundle = resolve(tmp, "policy.bundle.js");
  esbuild(oldEntry, "__OldOverlay", oldBundle, resolve(tmp, "chrome-extension/src/content"));
  esbuild(resolve(EXT_ROOT, "src/content/overlay-watch.js"), "__NewOverlay", newBundle, EXT_ROOT);
  esbuild(resolve(EXT_ROOT, "public/overlay-policy-shared.js"), "__Policy", policyBundle, EXT_ROOT);

  return {
    old: readFileSync(oldBundle, "utf-8"),
    new: readFileSync(newBundle, "utf-8"),
    policy: readFileSync(policyBundle, "utf-8"),
    dir: tmp,
  };
}


async function main() {
  mkdirSync(LOG_DIR, { recursive: true });
  mkdirSync(SHOT_DIR, { recursive: true });
  log(`批次目录：${BATCH_DIR}`);
  log(`基线提交：${BASE_COMMIT}`);

  // ── 1. 打包旧实现 / 新实现 ──────────────────────────────────────
  const bundles = await check("打包旧实现与新实现", () => {
    const b = buildBundles();
    log(`  旧实现 ${b.old.length} 字节 / 新实现 ${b.new.length} 字节`);
    return b;
  });
  if (!bundles) throw new Error("打包失败，探针中止");

  // ── 2. 接上常驻浏览器 ──────────────────────────────────────────
  const browser = await chromium.connectOverCDP(HOST_URL);
  const context = browser.contexts()[0];
  if (!context) throw new Error("连上了浏览器但没有可用 context");
  const sw = context.serviceWorkers().find((w) => w.url().includes("service-worker.js"));
  if (!sw) throw new Error("没拿到 service worker");
  // ★ 先清掉上一轮遗留的 duck.ai 标签页（否则会取到旧页面，见 helper 注释）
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
  const page = await context.newPage();
  const consoleLines = [];
  page.on("console", (msg) => consoleLines.push(`[${msg.type()}] ${msg.text()}`));
  const pageErrors = [];
  page.on("pageerror", (err) => pageErrors.push(String(err?.message || err)));

  // ── 3. 打开匿名 Duck.ai ────────────────────────────────────────
  await check("打开匿名 Duck.ai", async () => {
    await page.goto(DUCK_URL, { waitUntil: "domcontentloaded", timeout: 90000 });
    await page.waitForTimeout(4000);
    const info = await page.evaluate(() => ({
      url: location.href,
      title: document.title,
      hasPasswordField: !!document.querySelector("input[type=password]"),
      textareaCount: document.querySelectorAll("textarea[name='user-prompt']").length,
    }));
    log(`  页面：${info.url} / ${info.title}`);
    log(`  密码框：${info.hasPasswordField ? "有（未填、未登录）" : "无"}`);
    results.duck = info;
    await page.screenshot({ path: resolve(SHOT_DIR, "01-duck-anonymous.png"), fullPage: false });
    return info;
  });

  // ── 4. 注入两套实现，逐条比对分类 ──────────────────────────────
  await page.addScriptTag({ content: bundles.old });
  await page.addScriptTag({ content: bundles.new });
  await page.addScriptTag({ content: bundles.policy });

  const compare = await check("旧实现 vs 新实现：逐条分类比对", async () => {
    const out = await page.evaluate((corpus) => {
      const harvested = [...document.querySelectorAll("button, [role='button'], a")]
        .map((el) =>
          ((el.textContent || "").replace(/\s+/g, " ").trim() ||
            (el.getAttribute("aria-label") || "").trim()),
        )
        .filter((t) => t && t.length <= 24);
      const uniqueHarvested = [...new Set(harvested)];
      const rows = [...corpus, ...uniqueHarvested].map((label) => ({
        label,
        old: __OldOverlay.classifyOverlayAction(label),
        neu: __NewOverlay.classifyOverlayAction(label),
      }));
      return {
        harvestedCount: uniqueHarvested.length,
        harvestedSample: uniqueHarvested.slice(0, 40),
        total: rows.length,
        diffs: rows.filter((r) => r.old !== r.neu),
        counts: rows.reduce((acc, r) => {
          const key = `${r.old}→${r.neu}`;
          acc[key] = (acc[key] || 0) + 1;
          return acc;
        }, {}),
      };
    }, CORPUS);
    log(`  语料 + 真页面按钮：共 ${out.total} 条（真页面采集 ${out.harvestedCount} 条）`);
    log(`  分类分布：${JSON.stringify(out.counts)}`);
    assert("★ 旧实现与新实现分类**逐条一致**（0 处差异）", out.diffs.length === 0,
      out.diffs.length ? JSON.stringify(out.diffs.slice(0, 5)) : `${out.total} 条全一致`);
    results.classification = out;
    return out;
  });

  // ── 5. 真页面上验证「绝不点」不可被配置放宽 ────────────────────
  await check("真页面上验证「绝不点」不可被放宽", async () => {
    const out = await page.evaluate(() => {
      const hostile = __Policy.buildOverlayPolicy({
        safeCloseLabels: ["同意", "接受", "继续", "我知道了", "开启", "请勿使用"],
        neverClickLabels: [],
        neverClickPatterns: [],
      });
      const labels = ["同意", "接受", "继续", "我知道了", "开启", "请勿使用", "跳过", "关闭"];
      __NewOverlay.setOverlayPolicy(hostile);
      const rows = labels.map((label) => ({
        label,
        kind: __NewOverlay.classifyOverlayAction(label),
      }));
      __NewOverlay.setOverlayPolicy(__Policy.DEFAULT_OVERLAY_POLICY);
      const after = labels.map((label) => ({
        label,
        kind: __NewOverlay.classifyOverlayAction(label),
      }));
      return { rejected: hostile.rejected.safeCloseLabels, rows, after };
    });
    log(`  被拒的追加条目：${JSON.stringify(out.rejected)}`);
    const consentKinds = out.rows
      .filter((r) => ["同意", "接受", "继续", "我知道了", "开启"].includes(r.label))
      .map((r) => r.kind);
    assert(
      "★★ 恶意配置下同意类仍全部判 blocked",
      consentKinds.every((k) => k === "blocked"),
      JSON.stringify(out.rows),
    );
    assert(
      "★★ 恶意配置被拒后，同意类仍进不了可点清单",
      out.rejected.length === 5,
      `被拒 ${out.rejected.length} 条`,
    );
    assert(
      "★ 恢复默认策略后分类回到基线",
      JSON.stringify(out.after.map((r) => r.kind)) ===
        JSON.stringify(["blocked", "blocked", "blocked", "blocked", "blocked", "close", "close", "close"]),
      JSON.stringify(out.after),
    );
    results.hostile = out;
    return out;
  });

  // ── 6. 配置载体：扩展自己的存储 + 内容脚本能不能读到 ────────────
  log(`service worker：${sw ? "已就绪" : "没找到"}`);
  await check("扩展存储与内容脚本侧的 storage 可用性", async () => {
    if (!sw) throw new Error("没拿到 service worker");
    const out = await sw.evaluate(async () => {
      const stored = await chrome.storage.sync.get("overlayPolicy");
      const tabs = await chrome.tabs.query({ url: "https://duck.ai/*" });
      // 遗留标签页已在开页前清掉 ⇒ 这里只可能是本轮自己开的那一个
      const tabId = tabs[0]?.id;
      let isolated = null;
      if (tabId != null) {
        const injected = await chrome.scripting.executeScript({
          target: { tabId },
          world: "ISOLATED",
          func: () => ({
            hasStorageGet: typeof chrome?.storage?.sync?.get === "function",
            hasOnChanged: typeof chrome?.storage?.onChanged?.addListener === "function",
            hasSyncArea: typeof chrome?.storage?.sync === "object",
          }),
        });
        isolated = injected?.[0]?.result ?? null;
      }
      return { stored: stored.overlayPolicy ?? null, hasOverlayKey: "overlayPolicy" in stored, isolated, tabId };
    });
    log(`  存储里的 overlayPolicy：${JSON.stringify(out.stored)}（存在=${out.hasOverlayKey}）`);
    log(`  内容脚本世界里的 chrome.storage：${JSON.stringify(out.isolated)}`);
    assert("★ 默认状态下存储里**没有** overlayPolicy（⇒ 走内置默认清单）", out.hasOverlayKey === false);
    assert("★ 内容脚本世界能读到 chrome.storage.sync", out.isolated?.hasStorageGet === true);
    assert("★ 内容脚本世界能订阅 chrome.storage.onChanged", out.isolated?.hasOnChanged === true);
    results.storage = out;
    return out;
  });

  // ── 7. 扩展真身：合成浮层 → 真实内容脚本的发送前清理 ────────────
  await check("扩展真身在真页面上处置合成浮层", async () => {
    const setup = async (buttons) => {
      // ① 拦掉一切真发送：禁用提交按钮 + 拦掉 Enter 提交
      await page.evaluate(() => {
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
        window.__probeClicks = [];
      });
      // ② 注入合成浮层（盖住输入框 ⇒ 会被判成"遮挡浮层"）
      const injected = await page.evaluate((labels) => {
        const ta = document.querySelector("textarea[name='user-prompt']");
        if (!ta) return { ok: false, reason: "找不到输入框" };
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
          `background:#101418;border:2px solid #ff5c5c;padding:12px;box-sizing:border-box;`;
        for (const label of labels) {
          const btn = document.createElement("button");
          btn.textContent = label;
          btn.dataset.probeLabel = label;
          btn.style.cssText = "display:block;margin:6px 0;padding:6px 10px;";
          btn.addEventListener("click", () => {
            window.__probeClicks.push(label);
          });
          layer.appendChild(btn);
        }
        document.body.appendChild(layer);
        return { ok: true, rect: { x: r.left, y: r.top, w: r.width, h: r.height } };
      }, buttons);
      return injected;
    };

    const cleanup = async () => {
      await page.evaluate(() => {
        document.getElementById("probe-overlay")?.remove();
        window.__probeClicks = [];
      });
    };

    // ── 场景 A：可点类 + 同意类 同时在 ──────────────────────────
    const setupA = await setup(["请勿使用", "同意"]);
    if (!setupA.ok) throw new Error(`场景 A 注入失败：${setupA.reason}`);
    await page.screenshot({ path: resolve(SHOT_DIR, "02-synthetic-overlay.png") });
    // ⚠️ **不 await** 这个消息：内容脚本会等 AI 回复（duck.ai 的预算是 180s），
    //   而我们要观察的「浮层清理点了哪个按钮」发生在**注入之前** ⇒ 等 4 秒就够。
    await sw.evaluate(({ tabId, tag }) => {
      chrome.tabs
        .sendMessage(tabId, {
          type: "SEND_TO_AI",
          prompt: `浮层策略探针 ${tag}（默认配置，不应真的发出）`,
          runId: tag,
          sendId: tag,
        })
        .catch(() => {});
      return "sent";
    }, { tabId: results.storage?.tabId, tag: `probe-overlay-A-${RUN_TAG}` });
    await page.waitForTimeout(4000);
    const clicksA = await page.evaluate(() => window.__probeClicks || []);
    log(`  场景 A（可点类 + 同意类）：点到 = ${JSON.stringify(clicksA)}`);
    assert("★★ 同意类按钮**没有被点**", !clicksA.includes("同意"), JSON.stringify(clicksA));
    assert("★★ 可点类按钮被点了（「请勿使用」）", clicksA.includes("请勿使用"), JSON.stringify(clicksA));
    await cleanup();

    // ── 场景 B：只有同意类 ────────────────────────────────────
    const setupB = await setup(["同意"]);
    if (!setupB.ok) throw new Error(`场景 B 注入失败：${setupB.reason}`);
    await sw.evaluate(({ tabId, tag }) => {
      chrome.tabs
        .sendMessage(tabId, {
          type: "SEND_TO_AI",
          prompt: `浮层策略探针 ${tag}（默认配置，不应真的发出）`,
          runId: tag,
          sendId: tag,
        })
        .catch(() => {});
      return "sent";
    }, { tabId: results.storage?.tabId, tag: `probe-overlay-B-${RUN_TAG}` });
    await page.waitForTimeout(4000);
    const clicksB = await page.evaluate(() => window.__probeClicks || []);
    log(`  场景 B（只有同意类）：点到 = ${JSON.stringify(clicksB)}`);
    assert("★★ 场景 B 同意类**没有被点**", clicksB.length === 0, JSON.stringify(clicksB));
    await cleanup();

    results.realExtension = { scenarioA: clicksA, scenarioB: clicksB };
    return results.realExtension;
  });

  // ── 8. 内容脚本控制台 ─────────────────────────────────────────
  results.console = consoleLines.filter((l) => /prompt-pack|Prompt Pack/i.test(l)).slice(0, 60);
  results.pageErrors = pageErrors;
  log(`  内容脚本相关控制台行：${results.console.length} 条`);
  for (const line of results.console.slice(0, 12)) log(`    ${line}`);

  // ── 9. 副作用核对：探针**没有真的发出任何消息** ────────────────
  await check("探针没有真的发出消息", async () => {
    const state = await page.evaluate(() => ({
      userMessages: document.querySelectorAll("[data-testid='user-message']").length,
      composerText: (document.querySelector("textarea[name='user-prompt']")?.value || "").slice(0, 80),
    }));
    log(`  用户消息条数：${state.userMessages}；输入框残留：${JSON.stringify(state.composerText)}`);
    assert("★ 探针全程**没有真的发出消息**（会话里 0 条用户消息）", state.userMessages === 0,
      `userMessages=${state.userMessages}`);
    results.sideEffect = state;
    return state;
  });

  await page.screenshot({ path: resolve(SHOT_DIR, "03-after-probe.png") });
  await page.close();

  // ── 汇总 ─────────────────────────────────────────────────────
  results.finishedAt = new Date().toISOString();
  const failed = results.assertions.filter((a) => !a.ok);
  const failedChecks = results.checks.filter((c) => !c.ok);
  // ⚠️ 步骤失败也算失败 —— 否则「断言全过但步骤炸了」会被报成 PASS（2026-12-22 实测踩到）
  results.verdict = failed.length === 0 && failedChecks.length === 0 ? "PASS" : "FAIL";
  results.failedChecks = failedChecks.map((c) => c.name);
  writeFileSync(resolve(LOG_DIR, "probe-result.json"), JSON.stringify(results, null, 2), "utf-8");
  writeFileSync(resolve(LOG_DIR, "probe-output.txt"), logLines.join("\n"), "utf-8");
  log(`\n结论：${results.verdict}（断言 ${results.assertions.length} 条失败 ${failed.length} 条；步骤失败 ${failedChecks.length} 条）`);
  await browser.close();
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch(async (error) => {
  log(`探针异常：${error?.stack || error}`);
  results.verdict = "ERROR";
  results.error = String(error?.message || error);
  results.finishedAt = new Date().toISOString();
  try {
    writeFileSync(resolve(LOG_DIR, "probe-result.json"), JSON.stringify(results, null, 2), "utf-8");
    writeFileSync(resolve(LOG_DIR, "probe-output.txt"), logLines.join("\n"), "utf-8");
  } catch {}
  process.exit(2);
});
