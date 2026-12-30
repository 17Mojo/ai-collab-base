/**
 * 范例二多平台共创真机端到端验证（2026-11-22 接线后）
 *
 * 这是「点按实证」脚本，不进 npm test / CI：它会真实打开活跃站、真实发消息、消耗额度。
 *
 * 它证明的不是「组件在」，而是整条链：
 *   popup 勾选与点击 → service-worker EXECUTE_MULTI_PLATFORM
 *   → 并发 SEND_TO_AI 到 3 个活跃站 → 真实回复进 /api/consensus/generate（mode=real_chrome）
 *   → /api/soul/inject → popup 拿到回执并落盘。
 *
 * 冻结站不碰：入口处过 freeze-guard，attachOrLaunch 也在启动浏览器前再过一次闸。
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { attachOrLaunch } from "./browser-attach.mjs";
import { DEFAULT_PROFILE, probeHost } from "./browser-host.mjs";
import { clearSwCaches } from "./clear-sw-cache.mjs";
import { getPlatform } from "../platforms.mjs";
import { ACTIVE_PLATFORM_IDS, assertCandidatesAllowed } from "./platform-freeze.mjs";
import { probeLogin, verdictOf } from "./login-verdict.mjs";

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const EVIDENCE_DIR = resolve(REPO_ROOT, "collaboration/results/real-machine-runs/evidence");
const TODAY = new Date().toISOString().slice(0, 10);
const STAMP = new Date().toISOString().replace(/[:.]/g, "-");
const OUT = process.env.OUT || resolve(EVIDENCE_DIR, `EXAMPLE2-MULTI-${TODAY}.json`);
const TOPIC =
  process.env.TOPIC ||
  "AI 智能体（Agent）到底是什么？请用一段话给出简洁定义，并说明它和普通聊天机器人的区别。";
const IDS = (process.env.PLATFORM_IDS || "yuanbao,chatglm,yiyan")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const WAIT_MS = Number(process.env.WAIT_MS || 420000);
const BACKEND = process.env.BACKEND_URL || "http://127.0.0.1:18080";

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 运行时探针：确认 SW 的 onMessage 真的有 EXECUTE_MULTI_PLATFORM 分支。
 * 必须从**另一个扩展页面**发消息：SW 自己 sendMessage 不会派发给自己，
 * 那样只会超时，是个假阴性。
 */
async function hasRuntimeBranch(context, extId) {
  const page = await context.newPage();
  try {
    await page.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: "domcontentloaded" });
    return await page.evaluate(
      () =>
        new Promise((resolve) => {
          const timer = setTimeout(() => resolve(false), 3000);
          chrome.runtime.sendMessage(
            { type: "EXECUTE_MULTI_PLATFORM", topic: "__runtime_probe__", platformIds: ["__probe_none__"] },
            (response) => {
              clearTimeout(timer);
              // 新分支会因为没有真实回复而失败，但绝不会回 Unknown message type。
              resolve(response?.error !== "Unknown message type");
            },
          );
        }),
    );
  } catch {
    return false;
  } finally {
    await page.close().catch(() => {});
  }
}

/**
 * 找扩展 service worker，顺带确认加载的是接线后的构建。
 * @param {any} context
 */
async function findWiredServiceWorker(context) {
  for (let i = 0; i < 40; i++) {
    for (const worker of context.serviceWorkers()) {
      const m = worker.url().match(/^chrome-extension:\/\/([^/]+)\//);
      if (!m) continue;
      const source = await worker
        .evaluate(async () => (await fetch("/service-worker.js")).text())
        .catch(() => "");
      const sourceOk =
        source.includes("EXECUTE_MULTI_PLATFORM") &&
        source.includes("executeFullWorkflow");
      const runtimeOk = sourceOk && (await hasRuntimeBranch(context, m[1]));
      log(`SW 候选 ${m[1]}：源码=${sourceOk} 运行时=${runtimeOk} 长度=${source.length}`);
      if (runtimeOk) {
        return { extId: m[1], worker, sourceLength: source.length };
      }
    }
    await delay(500);
  }
  throw new Error("没找到加载了多平台接线的 service worker；先 npm run build 并重载扩展");
}

/** 等某个标签页的内容脚本回答 GET_PAGE_STATE。 */
async function waitContentScript(worker, tabId) {
  for (let i = 0; i < 30; i++) {
    const state = await worker
      .evaluate(async (id) => {
        try {
          return await chrome.tabs.sendMessage(id, { type: "GET_PAGE_STATE" });
        } catch {
          return null;
        }
      }, tabId)
      .catch(() => null);
    if (state && state.platformId) return state;
    await delay(500);
  }
  throw new Error(`标签页 ${tabId} 的内容脚本没有响应 GET_PAGE_STATE`);
}

/** 从 popup 读回执 JSON。 */
async function readResult(popup) {
  const raw = await popup.locator('[data-testid="multi-platform-result"]').textContent();
  if (!raw || !raw.trim()) throw new Error("popup 结果区为空");
  return JSON.parse(raw);
}

/** 校验回执；返回问题列表，空数组 = 通过。 */
function verdictOfResponse(response, ids) {
  const problems = [];
  if (!response || typeof response !== "object") return ["回执不是对象"];
  if (response.success !== true) problems.push(`success=${response.success} error=${response.error || ""}`);
  const r = response.result || {};
  if (r.workflow !== "complete") problems.push(`workflow=${r.workflow}`);
  if (r.consensus?.mode !== "real_chrome") {
    problems.push(`consensus.mode=${r.consensus?.mode}（不是 real_chrome）`);
  }
  const responses = Array.isArray(r.platformExecution?.aiResponses)
    ? r.platformExecution.aiResponses
    : [];
  if (responses.length !== ids.length) {
    problems.push(`真实回复 ${responses.length} 条，期望 ${ids.length} 条`);
  }
  const got = new Set(responses.map((x) => x.platform));
  for (const id of ids) {
    if (!got.has(id)) problems.push(`缺少 ${id} 的真实回复`);
  }
  if (!String(r.soulInjection?.personalized_content || "").trim()) {
    problems.push("风格注入产物为空");
  }
  if (r.failedPlatformCount !== 0) {
    problems.push(`失败站数 ${r.failedPlatformCount}`);
  }
  for (const frozen of ["stepfun", "kimi", "longcat", "qianwen"]) {
    if (got.has(frozen)) problems.push(`冻结站 ${frozen} 出现在回执中`);
  }
  return problems;
}

async function main() {
  mkdirSync(dirname(OUT), { recursive: true });

  // 冻结闸门要在启动浏览器之前；attachOrLaunch 内部还会再过一次。
  // 不用环境变量放行——「授权接范例二」不等于授权碰冻结站。
  assertCandidatesAllowed(IDS, { allowFrozen: false });
  for (const id of IDS) {
    if (!ACTIVE_PLATFORM_IDS.includes(id)) {
      throw new Error(`平台 ${id} 不在活跃白名单，拒绝真机动作`);
    }
  }

  const health = await fetch(`${BACKEND}/health`)
    .then((r) => r.json())
    .catch((e) => {
      throw new Error(`本地后端不可用 ${BACKEND}: ${e.message}`);
    });

  let session;
  const receipt = {
    example: "范例二：多平台 AI 共创 + 共识提取 + 风格注入",
    started_at: new Date().toISOString(),
    git_head: execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" }).trim(),
    platforms: IDS,
    topic: TOPIC,
    backend: { url: BACKEND, health: { status: health.status, mode: health.integrations?.consensus_engine?.mode } },
    ui_click: false,
    pages: [],
    popup_status: null,
    response: null,
    problems: [],
    verdict: "FAIL",
  };

  try {
    const host = await probeHost();
    if (host) {
      log(`接上常驻实例（${host.browser}），不清 SW 缓存`);
    } else {
      const cleared = clearSwCaches(DEFAULT_PROFILE);
      if (!cleared.ok) throw new Error(`清 SW 缓存被拒: ${cleared.reason}`);
      log("已清 SW 缓存:", cleared.removed.map((r) => r.path.split("/").slice(-2).join("/")).join(", ") || "无缓存目录");
    }

    session = await attachOrLaunch({
      sites: IDS,
      purpose: "multi-platform-e2e",
      log,
    });
    const { context } = session;

    // 持久 profile 的 ScriptCache 会让 SW 继续跑旧代码（N15）：磁盘 dist 新 ≠ 运行时新。
    // 只在自己起浏览器时清缓存；接常驻实例时不动别人的 profile。
    // 运行时探针再确认一次，不能只看 fetch('/service-worker.js') 的源码。
    const { extId, worker, sourceLength } = await findWiredServiceWorker(context);
    receipt.extension_id = extId;
    receipt.service_worker_source_length = sourceLength;
    log("接线后的 service worker:", extId, sourceLength);

    for (const id of IDS) {
      const spec = getPlatform(id);
      if (!spec) throw new Error(`平台 ${id} 未在 platforms.mjs 登记`);
      const page = await context.newPage();
      await page.goto(spec.url, { waitUntil: "domcontentloaded", timeout: 45000 });
      await page.waitForTimeout(4500);
      const loginRaw = await probeLogin(page);
      const login = verdictOf(loginRaw);
      if (!login.loggedIn) {
        throw new Error(`${id} 未登录：${login.why}；不做多平台共创，避免产生假失败证据`);
      }
      // tabId 由 worker 的 chrome.tabs.query 按 URL 反查，见下方 tabStates。
      receipt.pages.push({ platform: id, url: spec.url, finalUrl: page.url(), login: login.why, page });
    }

    // 用 SW 的 chrome.tabs.query 按 URL 反查 tabId，并确认内容脚本活着。
    const tabStates = await worker.evaluate(async (ids) => {
      const tabs = await chrome.tabs.query({});
      const out = [];
      for (const id of ids) {
        const spec = {
          yuanbao: ["yuanbao.tencent.com"],
          chatglm: ["chatglm.cn"],
          yiyan: ["yiyan.baidu.com", "wenxin.baidu.com", "chat.baidu.com"],
          deepseek: ["chat.deepseek.com"],
        };
        const hosts = spec[id] || [];
        const tab = tabs.find((t) =>
          hosts.some((h) => {
            try {
              return new URL(t.url || "").hostname.includes(h);
            } catch {
              return false;
            }
          }),
        );
        out.push({ platform: id, tabId: tab?.id ?? null, url: tab?.url ?? null });
      }
      return out;
    }, IDS);

    for (const item of tabStates) {
      if (!item.tabId) throw new Error(`${item.platform} 找不到对应标签页`);
      item.contentScript = await waitContentScript(worker, item.tabId);
      const row = receipt.pages.find((p) => p.platform === item.platform);
      if (row) {
        row.tabId = item.tabId;
        row.contentScriptPlatformId = item.contentScript.platformId;
      }
    }
    receipt.tab_states = tabStates.map(({ contentScript, ...rest }) => ({
      ...rest,
      contentScriptPlatformId: contentScript?.platformId,
    }));

    // 真·用户路径：打开 popup，勾选 3 站，填 prompt，点按钮。
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: "domcontentloaded" });
    await popup.locator('[data-testid="multi-platform-topic"]').fill(TOPIC);
    const boxes = popup.locator("#multi-platform-options input[data-platform]");
    const boxCount = await boxes.count();
    if (boxCount < IDS.length) throw new Error(`popup 只有 ${boxCount} 个平台勾选框`);
    for (let i = 0; i < boxCount; i++) {
      const box = boxes.nth(i);
      const id = await box.getAttribute("data-platform");
      if (IDS.includes(id)) await box.check();
      else await box.uncheck();
    }
    await popup.screenshot({
      path: resolve(EVIDENCE_DIR, `EXAMPLE2-popup-before-${STAMP}.png`),
    });
    await popup.locator('[data-testid="execute-multi-platform-btn"]').click();
    receipt.ui_click = true;
    log("已在 popup 点击「并发注入并共创」，等待回执...");

    await popup.locator('[data-testid="multi-platform-result"]').waitFor({
      state: "visible",
      timeout: WAIT_MS,
    });
    receipt.response = await readResult(popup);
    receipt.popup_status = await popup
      .locator('[data-testid="multi-platform-status"]')
      .textContent();
    await popup.screenshot({
      path: resolve(EVIDENCE_DIR, `EXAMPLE2-popup-after-${STAMP}.png`),
    });
    for (const row of receipt.pages) {
      await row.page
        .screenshot({ path: resolve(EVIDENCE_DIR, `EXAMPLE2-${row.platform}-after-${STAMP}.png`) })
        .catch((e) => log("截图失败", row.platform, e.message));
    }

    receipt.problems = verdictOfResponse(receipt.response, IDS);
    receipt.verdict = receipt.problems.length === 0 ? "PASS" : "FAIL";
  } catch (error) {
    receipt.problems.push(error.message);
    receipt.verdict = "FAIL";
  } finally {
    receipt.finished_at = new Date().toISOString();
    // 页面对象不可 JSON 序列化，落盘前删掉。
    for (const row of receipt.pages) delete row.page;
    writeFileSync(OUT, JSON.stringify(receipt, null, 2));
    log("回执:", OUT, receipt.verdict);
    if (session) await session.release();
  }

  if (!isMain) return receipt;
  if (receipt.verdict !== "PASS") {
    console.error("失败原因:", receipt.problems.join("；"));
    process.exit(1);
  }
  console.log(
    `PASS：${receipt.response.result.realResponseCount} 站真实回复，consensus.mode=${receipt.response.result.consensus.mode}`,
  );
}

if (isMain) main().catch((error) => {
  console.error(error);
  process.exit(1);
});

export { main, verdictOfResponse };
