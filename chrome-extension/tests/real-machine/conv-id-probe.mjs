/**
 * 只读探针：点「新对话」**前后**，服务端会话 ID 是否变了（N56 第二层）
 *
 * ## 它要验什么
 *
 * N56 的第二层归因留下两种可能：
 *
 * - **A**：站点点按钮后**自己换了会话 ID** ⇒ 「重置成功」是真的，
 *   失败另有原因；
 * - **B**：站点只**清空了 DOM**（URL 不变、服务端上下文还在）
 *   ⇒ 「重置成功」是**假阳性**。
 *
 * 证据来自 `evidence/L2-longcat-selector-count-2026-11-11.json`：
 * longcat 的 URL 是 `https://longcat.chat/c/<uuid>` ⇒ **会话 ID 在 URL 里**；
 * 而 `new-session-control.js` 的重置**只是 `.click()`，不导航**。
 *
 * ## 为什么这个探针是**只读**的
 *
 * 它**只点「新对话」这个 UI 控件**：
 * - ❌ 不输入任何文字
 * - ❌ 不发送任何消息
 * - ❌ 不点任何业务按钮
 *
 * ⇒ 它**改变站点状态**（新建一个空会话），但**不消耗额度、不产生对话内容**。
 *
 * ⚠️ 与 `token-watch-offline` 的「零干扰」不同：那个连浏览器都不开，
 *    这个必须开页面才能读到 URL。⇒ 它**不是**零干扰的，
 *    所以**不能**与 token 观测混用（会污染那一轮的观测）。
 *
 * ## 诚实口径
 *
 * **未登录 / 页面上没有会话 ⇒ 本探针给不出结论**，必须如实说「无结论」，
 * 而不是把「没变」当成「证实假设 B」。
 *
 * @example
 * node tests/real-machine/conv-id-probe.mjs --platform=longcat
 */

import { chromium } from "playwright";
import { launchGuardedContext } from "./profile-lock.mjs";
import { guardPlatforms } from "./freeze-guard.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const EVIDENCE_DIR = `${REPO_ROOT}collaboration/results/real-machine-runs/evidence`;
const PROFILE =
  process.env.PROFILE || `${process.env.HOME}/Library/Application Support/rm-qianwen-l2-profile`;

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const argv = process.argv.slice(2);
const argOf = (name, dflt) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.split("=")[1];
  const i = argv.indexOf(`--${name}`);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--")) return argv[i + 1];
  return dflt;
};

const PLATFORM = argOf("platform", "longcat");
// ⚠️ 别叫 `URL` —— 会遮蔽全局 `URL` 构造函数（顶层 `new URL(...)` 会炸）
const TARGET_URL = argOf("url", PLATFORM === "longcat" ? "https://longcat.chat/" : "");
const OUT = argOf(
  "out",
  `${EVIDENCE_DIR}/conv-id-probe-${new Date().toISOString().slice(0, 10)}.${PLATFORM}.json`,
);

/** 各站的「新对话」控件选择器（与 adapter 的 newChat 声明一致）。 */
const NEW_CHAT_SELECTORS = {
  longcat: [".v-slider-header .new-content", ".slider-header .new-content", "div.new-content span"],
};

/**
 * 从 URL 里抽会话 ID。
 *
 * @param {string} url
 * @returns {string|null}
 */
export function extractConvId(url) {
  const m = String(url || "").match(/\/c\/([0-9a-f-]{20,})/i);
  return m ? m[1] : null;
}

/**
 * 判断这次探针**有没有结论**。
 *
 * @param {object} before
 * @param {object} after
 * @returns {{hasConclusion: boolean, verdict: string, why: string}}
 */
export function judgeConvIdProbe(before, after) {
  const noSession = before?.convId === null && after?.convId === null;
  if (noSession) {
    return {
      hasConclusion: false,
      verdict: "no-conversation",
      why:
        "页面上**没有会话**（URL 里没有会话 ID，且消息数为 0）" +
        "⇒ 多半是**未登录**或**还没开始任何对话**" +
        "⇒ 本探针**给不出结论**（不能把「没变」当成「证实只是清 DOM」）",
    };
  }
  // ── 「点之后没有会话 ID」也是一种**结论**（2026-11-21 实测）──
  //
  // 实测：点之前 URL = `/c/6947800b-...`（有 ID、12 条消息）
  //      点之后 URL = `/`（**根路径**、无 ID、0 条消息）
  //
  // ⇒ 站点**离开了原会话**、换到了一个**全新的空会话**
  //   （新会话还没开始对话 ⇒ 还没有 ID）。
  //
  // ⚠️ 这**不是**「只清了 DOM」：
  //   「只清 DOM」应该是 **URL 不变**（还在 `/c/<uuid>`）只是消息清零。
  //   ⇒ URL 从 `/c/<uuid>` 变成 `/` ⇒ **URL 变了** ⇒ 站点确实换了上下文。
  if (before?.convId && !after?.convId) {
    const urlChanged =
      before?.url && after?.url && before.url !== after.url;
    if (urlChanged) {
      return {
        hasConclusion: true,
        verdict: "session-changed",
        why:
          `URL 从 ${before.url} 变成 ${after.url} ⇒ 站点**离开了原会话**，` +
          `换到了一个**全新的空会话**（新会话还没开始对话 ⇒ 还没有会话 ID）` +
          `⇒ 「重置成功」是**真的**（服务端上下文确实换了）`,
      };
    }
    return {
      hasConclusion: false,
      verdict: "partial",
      why:
        "点之后没有会话 ID，但 **URL 没变** ⇒ 可能是「只清了 DOM」" +
        "⇒ 无法判断是「站点换了会话」还是「只是清空 DOM」",
    };
  }

  if (before?.convId === null || after?.convId === null) {
    return {
      hasConclusion: false,
      verdict: "partial",
      why:
        "只有一侧有会话 ID（点之前无 / 点之后无）" +
        "⇒ 无法判断是「站点换了会话」还是「只是清空 DOM」",
    };
  }
  const changed = before.convId !== after.convId;
  return {
    hasConclusion: true,
    verdict: changed ? "session-changed" : "dom-only",
    why: changed
      ? `会话 ID 从 ${before.convId} 变成 ${after.convId} ⇒ 站点**换了服务端会话**` +
        `⇒ 「重置成功」是真的，失败另有原因`
      : `会话 ID **没变**（仍是 ${before.convId}）⇒ 点「新对话」只清了 DOM，` +
        `服务端上下文还在 ⇒ 「重置成功」是**假阳性**`,
  };
}

async function main() {
  const selectors = NEW_CHAT_SELECTORS[PLATFORM] || [];

  // ── 冻结闸门：必须在启动浏览器之前（2026-11-21）────────────────────
  //
  // 本探针会**打开站点页面** ⇒ 必须过冻结闸门。
  // ⚠️ longcat 是**冻结平台** ⇒ 默认会被拦（这是对的）。
  //   要跑它需要 `ALLOW_FROZEN=1`（用户明确授权后才可在命令行加）。
  guardPlatforms({ platform: PLATFORM });

  // ★ 带锁入口（N71①）：共享 profile 必须互斥，
  //   否则两个实例同时开 ⇒ 互相抹 cookie ⇒ 登录态被无声抹掉。
  const context = await launchGuardedContext(
    chromium,
    PROFILE,
    { headless: false, viewport: null },
    { purpose: `conv-id-probe(${PLATFORM})` },
  );
  const page = await context.newPage();

  const read = async () =>
    page.evaluate((sels) => {
      const el = sels.map((s) => document.querySelector(s)).find(Boolean) || null;
      return {
        url: location.href,
        convId: (location.pathname.match(/\/c\/([0-9a-f-]{20,})/i) || [])[1] || null,
        assistantCount: document.querySelectorAll(".assistant-message").length,
        messageCount: document.querySelectorAll(".v-chat-messge-view").length,
        hasNewChatControl: !!el,
      };
    }, selectors);

  await page.goto(TARGET_URL, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(8000);

  let after = null;
  let clicked = false;
  let enteredHistory = false;

  // ── 步骤 0：先进入一个**已有会话**（否则首页是空的，没有会话可比）──
  //
  // ⚠️ 2026-11-21 实测：登录后首页 URL 仍是 `/`、无 `/c/<uuid>`、
  //   消息数 0 ⇒ 「点『开启新对话』前后」**没有可比的对象** ⇒ 探针给不出结论。
  //
  // ⇒ 必须先**点进一个历史会话**（只是切换视图，**不发任何消息**），
  //   拿到带 `/c/<uuid>` 的 URL，才有「会话 ID」可测。
  // ⚠️ `.conv-title` 是 DIV 不是链接 ⇒ 站点自己的行为是「点击切换会话」。
  const entered = await page.evaluate(() => {
    // 跳过「新对话」（那是新建），要一个**真实的历史会话**
    const items = [...document.querySelectorAll(".conv-title")].filter((el) => {
      const t = (el.textContent || "").trim();
      return t && t !== "新对话";
    });
    if (!items.length) return null;
    items[0].click();
    return (items[0].textContent || "").trim().slice(0, 60);
  });
  if (entered) {
    await page.waitForTimeout(5000);
    enteredHistory = true;
    log(`已进入历史会话：「${entered}」`);
  } else {
    log("侧栏里没有历史会话（只有「新对话」）");
  }

  const inSession = await read();
  if (!inSession.convId) {
    // 进不去也没 URL ⇒ 如实给不出结论
    const judged0 = judgeConvIdProbe({ convId: null }, { convId: null });
    const payload0 = {
      generatedAt: new Date().toISOString(),
      mode: "conv-id-probe-readonly",
      platform: PLATFORM,
      url: TARGET_URL,
      profile: PROFILE,
      redlines: { typed: false, sent: false, clickedOnlyNewChatControl: false },
      before: inSession,
      after: inSession,
      enteredHistory,
      ...judged0,
    };
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, JSON.stringify(payload0, null, 2));
    console.log("★ 结论: no-conversation —— 进不去任何会话（URL 里没有会话 ID）⇒ 本探针给不出结论");
    console.log("已写:", OUT);
    await context.close();
    return;
  }

  // ── 步骤 1：点「开启新对话」──
  if (inSession.hasNewChatControl) {
    // ⚠️ 只点「新对话」这个 UI 控件：不输入、不发送
    await page.evaluate((sels) => {
      const el = sels.map((s) => document.querySelector(s)).find(Boolean);
      (el.closest("button, a, [role=button]") || el).click();
    }, selectors);
    await page.waitForTimeout(4000);
    after = await read();
    clicked = true;
  }
  const before = inSession;

  const judged = judgeConvIdProbe(before, after);
  const payload = {
    generatedAt: new Date().toISOString(),
    mode: "conv-id-probe-readonly",
    platform: PLATFORM,
    url: TARGET_URL,
    profile: PROFILE,
    redlines: {
      typed: false,
      sent: false,
      clickedOnlyNewChatControl: clicked,
    },
    enteredHistory,
    before,
    after,
    ...judged,
  };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(payload, null, 2));
  console.log("点之前:", JSON.stringify(before));
  console.log("点之后:", JSON.stringify(after));
  console.log("★ 结论:", judged.verdict, "——", judged.why);
  console.log("已写:", OUT);
  await context.close();
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().catch((e) => {
    console.error("失败:", e.message);
    process.exit(1);
  });
}
