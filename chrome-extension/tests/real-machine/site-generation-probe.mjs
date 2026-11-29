/**
 * 站点生成可用性探针（单站、单条消息、只观测不重试）
 *
 * ## 它回答什么问题
 *
 * 「某个站点是**站点侧挂住**，还是**我们扩展的发送路径**有问题？」
 *
 * N79 记录的就是前者：消息发出去了，页面也出现了用户消息，但 AI 侧永远停在
 * 「运行中…」，32 秒内消息数恒定 —— 扩展侧已修（`generation-stuck-detector.js`
 * 归 `SITE_STUCK` 不重试），剩下只能等站点恢复。等它恢复了没有，需要一个
 * **不依赖扩展**的最小观测。
 *
 * ## 与相邻脚本的分工
 *
 * | 脚本 | 会不会发消息 | 用途 |
 * |---|---|---|
 * | `manual-send-probe.mjs` | **不发**（真人发） | 二分「人工也失败 ⇒ 站点/账号」 |
 * | 本脚本 | **发 1 条** | 站点恢复后能否出字，可重复、可留证 |
 * | `l2-platform-auto.mjs` | 发（整 Pack 全流程） | 能否进真机白名单 |
 *
 * 本脚本刻意**不装扩展**、不导 Pack、不重试、不换模型。装上扩展就分不清
 * 「站点挂了」与「我们的注入把它弄挂了」。
 *
 * ## 只发一条，且只发一次
 *
 * 连续发送会触发风险控制，把「站点挂住」和「被风控」混成一团。所以：
 * `SENDS` 恒为 1，脚本里没有循环发送的路径。
 *
 * ## 冻结站怎么跑
 *
 * 默认过不了闸。加 `ALLOW_FROZEN=1` 且**必须由用户明确授权**，放行时
 * 脚本会把 `unfrozenBy` 写进回执 —— 「谁在什么时候解冻过」要能从磁盘复核。
 *
 * 用法：
 *   ALLOW_FROZEN=1 PLATFORM=stepfun node tests/real-machine/site-generation-probe.mjs
 *
 * 环境变量：
 *   PLATFORM   平台 id（取自 tests/platforms.mjs，默认 stepfun）
 *   PROMPT     发送内容（默认「回答一个字：好」—— 越短越快，减少等待）
 *   TIMEOUT_S  观测秒数（默认 90）
 *   PROFILE    持久 profile（默认与 l2-platform-auto.mjs 一致）
 *   OUT        回执 JSON 路径
 *
 * 退出码：0 = 出字（站点已恢复）；1 = 明确故障；2 = 无法判定（未登录/找不到输入框）
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";

import { getPlatform } from "../platforms.mjs";
import { guardPlatforms } from "./freeze-guard.mjs";
import { evaluatePlatformPolicy } from "./platform-freeze.mjs";
import { launchGuardedContext } from "./profile-lock.mjs";
import { probeLogin, verdictOf } from "./login-verdict.mjs";

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const EVIDENCE_DIR = resolve(REPO_ROOT, "collaboration/results/real-machine-runs/evidence");
const TODAY = new Date().toISOString().slice(0, 10);
const PLATFORM = process.env.PLATFORM || "stepfun";
const PROMPT = process.env.PROMPT || "回答一个字：好";
const TIMEOUT_S = Number(process.env.TIMEOUT_S || 90);
const PROFILE =
  process.env.PROFILE ||
  resolve(homedir(), "Library/Application Support/rm-qianwen-l2-profile");

/**
 * 每个站的三个选择器，**镜像** `src/platforms/<id>-adapter.js` 的 SELECTORS。
 *
 * 为什么要抄一份而不是 import：adapter 依赖 `window` / DOM 工具，
 * 在 node 里 import 会直接炸。抄一份的代价是可能漂移 ⇒ 由
 * `site-generation-probe.test.mjs` 比对 adapter 源码守住（漂移即红）。
 */
export const PROBE_SELECTORS = Object.freeze({
  stepfun: {
    url: "https://studio.stepfun.com/",
    chatInput: ['textarea[data-slot="textarea"]', "textarea", '[role="textbox"]'],
    sendButton: ['button[aria-label="发送"]', 'button[aria-label*="发送"]', 'button[type="submit"]'],
    // N250：与 adapter 同一份口径 —— 用 `[class~=]` 词级匹配，
    // 站点多挂一个类不会让整条选择器 0 命中（否则探针也会跟着误报「站点改版」）。
    messageList: [
      '[data-split-pane="chat"] div[class~="flex-col"][class~="gap-6"] > div',
      '[data-split-pane="chat"] [data-role="message"]',
    ],
  },
});

/**
 * 判定「站点这次到底怎么了」。纯函数，便于单测。
 *
 * @param {object} p
 * @param {boolean} p.loggedIn        打开时是否已登录
 * @param {boolean} p.composerFound   找到输入框
 * @param {boolean} p.submitted       输入框被清空 / 消息数增加（提交生效）
 * @param {number}  p.messagesBefore
 * @param {number}  p.messagesAfter
 * @param {number}  p.maxGrowth       观测期内「最后一条消息」文本长度的最大增量
 * @param {boolean} p.settled         文本长度连续若干次采样不变（已停止增长）
 * @returns {{code: string, ok: boolean, verdict: string, hint: string}}
 */
export function classify({
  loggedIn,
  composerFound,
  submitted,
  messagesBefore,
  messagesAfter,
  maxGrowth,
  settled,
}) {
  if (!loggedIn) {
    return {
      code: "logged_out",
      ok: false,
      exit: 2,
      verdict: "未登录，无法判定站点生成能力",
      hint: "本站需要真人重新登录；探针不碰登录态，也不该由探针去登。",
    };
  }
  if (!composerFound) {
    return {
      code: "no_composer",
      ok: false,
      exit: 2,
      verdict: "找不到输入框，无法判定",
      hint: "可能是站点改版或页面未渲染完；先跑 dom-shape-probe 看结构，别急着改 adapter。",
    };
  }
  if (messagesAfter <= messagesBefore) {
    return {
      code: "not_submitted",
      ok: false,
      exit: 1,
      verdict: "消息没有被提交（消息数未增加）",
      hint: submitted
        ? "输入框被清空但消息区没多一条，检查消息列表选择器是否失效。"
        : "发送动作没生效：可能按钮禁用、或被站点拦下。看截图。",
    };
  }
  if (maxGrowth <= 0) {
    return {
      code: "stuck_no_text",
      ok: false,
      exit: 1,
      verdict: "用户消息已出现，但 AI 侧零出字 —— 站点侧挂住复现",
      hint: "与 N79 同型。扩展侧归 SITE_STUCK 不重试是对的，继续等站点。",
    };
  }
  if (!settled) {
    return {
      code: "still_streaming",
      ok: true,
      exit: 0,
      verdict: "观测期内一直在出字，未等到收敛（生成能力正常）",
      hint: "出字本身就是站点可用的证据；没收敛只是观测窗口太短，不是故障。",
    };
  }
  return {
    code: "generation_ok",
    ok: true,
    exit: 0,
    verdict: "新消息出现、文本增长后收敛 —— 站点生成能力已恢复",
    hint: "可以按站点自身条件重新裁定是否解冻进真机白名单（需用户逐站授权）。",
  };
}

/** 在页面里数消息条数并量「最后一条」的文本长度。 */
async function readMessages(page, sel) {
  return page
    .evaluate((selectors) => {
      const list = selectors
        .map((s) => document.querySelectorAll(s))
        .find((n) => n && n.length > 0);
      if (!list) return { count: 0, lastLen: 0, lastTail: "" };
      const nodes = Array.from(list);
      const last = nodes[nodes.length - 1];
      const text = (last?.innerText || "").replace(/\s+/g, " ").trim();
      return { count: nodes.length, lastLen: text.length, lastTail: text.slice(-160) };
    }, sel.messageList)
    .catch((e) => ({ count: -1, lastLen: -1, lastTail: `ERR ${String(e.message).slice(0, 80)}` }));
}

async function findFirst(page, selectors) {
  for (const s of selectors) {
    const el = await page.$(s).catch(() => null);
    if (el && (await el.isVisible().catch(() => false))) return el;
  }
  return null;
}

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

async function main() {
  // 冻结闸门 —— 必须在启动浏览器**之前**（否则页面已经打开了，闸门再拦也晚了）
  const { policy: gatePolicy } = guardPlatforms({ platform: PLATFORM });
  const policy = gatePolicy || evaluatePlatformPolicy(PLATFORM, {
    allowFrozen: process.env.ALLOW_FROZEN === "1",
  });
  if (policy.unfrozenBy) {
    log(`⚠️ 冻结平台已放行: ${PLATFORM}（unfrozenBy=${policy.unfrozenBy}）—— 将写入回执`);
  }

  const spec = getPlatform(PLATFORM);
  const sel = PROBE_SELECTORS[PLATFORM];
  if (!spec) throw new Error(`平台未登记: ${PLATFORM}`);
  if (!sel) {
    throw new Error(
      `没有 ${PLATFORM} 的探针选择器。要探这个站，先在 PROBE_SELECTORS 里补一条，` +
        `并让 drift 测试比对过 adapter 源码。`,
    );
  }

  mkdirSync(EVIDENCE_DIR, { recursive: true });
  const shots = [];

  const context = await launchGuardedContext(chromium, PROFILE, {
    headless: false,
    viewport: null,
    args: ["--no-first-run", "--no-default-browser-check"],
  });

  let page;
  const receipt = {
    generatedAt: new Date().toISOString(),
    mode: "site-generation-probe",
    platform: PLATFORM,
    url: sel.url,
    prompt: PROMPT,
    timeoutSeconds: TIMEOUT_S,
    profile: PROFILE,
    extensionLoaded: false,
    sends: 1,
    unfrozenBy: policy.unfrozenBy || null,
    timeline: [],
  };

  try {
    page = await context.newPage();
    await page.goto(sel.url, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page
      .waitForSelector('textarea, div[contenteditable="true"], [role="textbox"]', {
        timeout: 20_000,
      })
      .catch(() => log("20 秒内未见输入框，仍继续（判据会如实记录）"));

    const loginState = await probeLogin(page);
    const login = verdictOf(loginState);
    receipt.login = { ...login };
    log(`登录判据: loggedIn=${login.loggedIn} — ${login.why}`);

    const shotStart = resolve(EVIDENCE_DIR, `site-gen-${TODAY}.${PLATFORM}.start.png`);
    await page.screenshot({ path: shotStart }).catch(() => {});
    shots.push(shotStart);

    const composer = await findFirst(page, sel.chatInput);
    if (!login.loggedIn || !composer) {
      receipt.result = classify({
        loggedIn: login.loggedIn,
        composerFound: Boolean(composer),
        submitted: false,
        messagesBefore: 0,
        messagesAfter: 0,
        maxGrowth: 0,
        settled: true,
      });
      log(`结论: ${receipt.result.verdict}`);
      return receipt;
    }

    const before = await readMessages(page, sel);
    receipt.messagesBefore = before.count;

    // 输入 + 提交。用 keyboard.insertText 而不是 fill：富文本框不认 fill。
    await composer.click();
    await page.keyboard.insertText(PROMPT);
    await new Promise((r) => setTimeout(r, 400));

    const sendBtn = await findFirst(page, sel.sendButton);
    if (sendBtn) {
      await sendBtn.click();
    } else {
      // 无按钮（或被禁用）时退回回车 —— 这是真人的第二路径，不是绕过。
      await page.keyboard.press("Enter");
    }
    const sentAt = Date.now();
    log(`已发送（方式: ${sendBtn ? "按钮" : "回车"}）`);

    await new Promise((r) => setTimeout(r, 1000));
    const shotSent = resolve(EVIDENCE_DIR, `site-gen-${TODAY}.${PLATFORM}.sent.png`);
    await page.screenshot({ path: shotSent }).catch(() => {});
    shots.push(shotSent);

    const composerCleared = await composer
      .evaluate((el) => (el.value ?? el.innerText ?? "").trim().length === 0)
      .catch(() => false);

    // 观测：每 2 秒量一次，直到超时或「连续 5 次不变」。
    let maxGrowth = 0;
    let stable = 0;
    let prevLen = before.lastLen;
    let settled = false;
    while (Date.now() - sentAt < TIMEOUT_S * 1000) {
      await new Promise((r) => setTimeout(r, 2000));
      const now = await readMessages(page, sel);
      const growth = now.lastLen - before.lastLen > 0 ? now.lastLen - before.lastLen : 0;
      if (growth > maxGrowth) maxGrowth = growth;
      receipt.timeline.push({
        at: Math.round((Date.now() - sentAt) / 1000),
        count: now.count,
        lastLen: now.lastLen,
        tail: now.lastTail,
      });
      if (now.lastLen === prevLen) {
        stable += 1;
      } else {
        stable = 0;
        prevLen = now.lastLen;
      }
      if (maxGrowth > 0 && stable >= 5) {
        settled = true;
        break;
      }
    }

    const after = await readMessages(page, sel);
    const shotEnd = resolve(EVIDENCE_DIR, `site-gen-${TODAY}.${PLATFORM}.end.png`);
    await page.screenshot({ path: shotEnd }).catch(() => {});
    shots.push(shotEnd);

    receipt.messagesAfter = after.count;
    receipt.composerCleared = composerCleared;
    receipt.maxGrowth = maxGrowth;
    receipt.settled = settled;
    receipt.shots = shots;
    receipt.result = classify({
      loggedIn: login.loggedIn,
      composerFound: true,
      submitted: composerCleared,
      messagesBefore: before.count,
      messagesAfter: after.count,
      maxGrowth,
      settled,
    });
    log(`消息数 ${before.count} → ${after.count}，最大增量 ${maxGrowth}，收敛=${settled}`);
    log(`结论: ${receipt.result.verdict}`);
    log(`提示: ${receipt.result.hint}`);
    return receipt;
  } finally {
    const outPath =
      process.env.OUT ||
      resolve(EVIDENCE_DIR, `SITE-GEN-PROBE-${TODAY}.${PLATFORM}.json`);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(receipt, null, 2));
    log("回执已写:", outPath);
    await context.close().catch(() => {});
    // 单站探针结束即回到冷冻状态：不留任何「已解冻」的持久痕迹，
    // 唯一痕迹就是回执里的 unfrozenBy。
  }
}

if (isMain) {
  main()
    .then((receipt) => {
      process.exitCode = receipt?.result?.exit ?? 2;
      if (receipt?.unfrozenBy) {
        console.log(
          `\n本次运行使用了 ALLOW_FROZEN=1 放行 ${receipt.platform}（unfrozenBy=${receipt.unfrozenBy}）。` +
            `\n解冻只对本次运行有效，白名单常量未改。`,
        );
      }
    })
    .catch((e) => {
      console.error("探针失败:", e);
      process.exitCode = 2;
    });
}
