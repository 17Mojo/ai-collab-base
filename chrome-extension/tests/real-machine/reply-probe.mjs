/**
 * 回复容器真机探针（按平台参数化）—— N231 / N232 共用（2026-12-02）
 *
 * 前置：真人已在 9223 的受控 Chrome 里登录目标站点，并在 popup 点过「完成」。
 * 本探针**会真发一条消息**（固定无敏感内容的短提示）并消耗一次额度，
 * 因为「回复容器」这件事不发送就永远只能靠猜 —— 这正是 N231 当时的病。
 *
 * 它走生产链路：`chrome.tabs.sendMessage(SEND_TO_AI)` → 内容脚本
 * `handleSendToAI` → 注入 → 点发送 → 等稳定 → 从 messageList 抽正文。
 * 因此取回的 content 就是生产代码实际拿到的东西，不是探针另写的选择器。
 *
 * ## 为什么按平台参数化而不是一站一个脚本
 *
 * N231（duck）收口时这个文件是写死 duck 的：URL 模式、registry id、回执
 * 文件名全是字面量。到 N232（gemini）要验同一件事时，唯一的做法是复制一份
 * 改成 gemini —— 于是「回复容器怎么验」就有了两份会各自漂移的真相，
 * 而漂移的那份通常没人跑，也就没人发现它已经不能跑了。
 *
 * 现在只有一张 TARGETS 表：加一个站点 = 加一行；验的事物只有一个定义。
 *
 * ## 安全闸（顺序不能改）
 *
 *   1. 扩展版本探针（stage=parse-url）—— 否则你验的是旧 SW；
 *   2. registry 必须有 loginCompletedAt —— 没有「完成」回执就拒绝代发；
 *   3. 站点标签页必须存在，且扩展侧没明确判未登录。
 *
 * 任何一闸不过都**不发**，退出码 1，回执不写。所以「未登录也能跑」这件事
 * 是安全的：它只会告诉你卡在哪一闸。
 *
 * ## 为什么「拒绝」要跟「故障」分成两个退出码
 *
 * 第一版把闸门失败直接 throw 出去，于是「gemini 还没登录」被报成
 * `[探针故障] exit=2` —— 与「浏览器起不来」「SW 拿不到」同一个码。
 * 对读日志的人是误导：前者该去登录，后者该去修探针。现在用
 * `ProbeRefused` 把「前置条件不满足」和「探针自身坏了」分开：
 *
 *   1 = 拒绝了（前置没满足，或发了但取回为空/回显）
 *   2 = 探针故障（环境/代码问题）
 *
 * 用法：
 *   node tests/real-machine/reply-probe.mjs                    # 默认 duck
 *   node tests/real-machine/reply-probe.mjs --platform=gemini
 * 退出码：0 = 取回非空且不是回显提问；1 = 拒绝发送/发送失败/超时/取回为空；2 = 探针故障。
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

import { attachOrLaunch } from "./browser-attach.mjs";
import { assertCandidatesAllowed } from "./platform-freeze.mjs";

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const EVIDENCE_DIR = resolve(REPO_ROOT, "collaboration/results/real-machine-runs/evidence");
const PROMPT = "请只回复：测试通过";
const TIMEOUT_MS = 90000;

/**
 * 可探站点表。`sourceId` 必须与 `public/source-catalog.js` 的 id 一致
 * （一致性由 `tests/reply-probe-targets.test.mjs` 守着）。
 */
export const REPLY_TARGETS = Object.freeze({
  duck: Object.freeze({
    sourceId: "duck",
    label: "duck.ai",
    // chrome.tabs.query 的 url 模式，用来找真人已经登录的那个标签页。
    tabUrlPattern: "https://duck.ai/*",
    outFile: "N231-DUCK-REPLY.json",
    gapId: "N231",
  }),
  gemini: Object.freeze({
    sourceId: "gemini",
    label: "gemini",
    tabUrlPattern: "https://gemini.google.com/*",
    outFile: "N232-GEMINI-REPLY.json",
    gapId: "N232",
  }),
});

const DEFAULT_PLATFORM = "duck";

/**
 * 「前置条件没满足」——与「探针坏了」是两件事，退出码必须不同。
 * 凡是闸门判定（版本不对、没完成回执、没标签页、扩展判未登录）都抛它。
 */
export class ProbeRefused extends Error {
  constructor(message) {
    super(message);
    this.name = "ProbeRefused";
  }
}

/** 从 argv 里取 `--platform=x`，缺省 duck；不认识的值直接抛，别静默回落。 */
export function parsePlatformArg(argv = process.argv.slice(2)) {
  const hit = argv.find((a) => a.startsWith("--platform="));
  if (!hit) return DEFAULT_PLATFORM;
  const id = hit.slice("--platform=".length).trim();
  if (!Object.hasOwn(REPLY_TARGETS, id)) {
    throw new ProbeRefused(`未知平台 ${id || "(空)"}；可选：${Object.keys(REPLY_TARGETS).join(" / ")}`);
  }
  return id;
}

export async function runReplyProbe(platformId = DEFAULT_PLATFORM) {
  const target = REPLY_TARGETS[platformId];
  if (!target) throw new Error(`未知平台 ${platformId}`);
  const outPath = resolve(EVIDENCE_DIR, target.outFile);

  assertCandidatesAllowed([]); // 登录辅助目标，不进共创候选集
  const { context, release, attached } = await attachOrLaunch({ purpose: `reply-probe-${platformId}` });
  try {
    const sw = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker", { timeout: 10000 }));
    if (!sw) throw new Error("拿不到扩展 service worker");
    const extId = new URL(sw.url()).host;
    const extPage = await context.newPage();
    await extPage.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: "domcontentloaded" });

    const version = await extPage.evaluate(
      async () => await chrome.runtime.sendMessage({ type: "SOURCE_TEST", url: "not a url" }),
    );
    if (version?.stage !== "parse-url") {
      throw new ProbeRefused("扩展不是当前版本（stage 探针没过）—— 先在 9223 上重载扩展");
    }

    const reg = await extPage.evaluate(async (id) => {
      const r = await chrome.runtime.sendMessage({ type: "SOURCE_LIST" });
      return (r?.result?.sources || []).find((s) => s.id === id) || null;
    }, target.sourceId);
    if (!reg?.loginCompletedAt) {
      throw new ProbeRefused(`${target.label} 没有「完成」回执，拒绝代发（先在 popup 登录辅助里点「完成」）`);
    }

    const found = await extPage.evaluate(async (pattern) => {
      const tabs = await chrome.tabs.query({ url: pattern });
      if (!tabs.length) return null;
      const pre = await chrome.tabs.sendMessage(tabs[0].id, { type: "PROBE_LOGIN" }).catch(() => null);
      return { tabId: tabs[0].id, url: tabs[0].url, pre };
    }, target.tabUrlPattern);
    if (!found) throw new ProbeRefused(`没有 ${target.label} 标签页，先打开并登录`);
    if (found.pre?.success && found.pre.result?.loggedIn === false) {
      throw new ProbeRefused("扩展侧明确判未登录，拒绝发送");
    }

    console.log(`[send] platform=${platformId} tabId=${found.tabId} prompt=${PROMPT}`);
    const send = await extPage.evaluate(
      async ({ tabId, prompt, timeout }) => {
        const res = await chrome.tabs.sendMessage(tabId, {
          type: "SEND_TO_AI",
          prompt,
          timeout,
        }).catch((e) => ({ success: false, error: e?.message || String(e) }));
        return res;
      },
      { tabId: found.tabId, prompt: PROMPT, timeout: TIMEOUT_MS },
    );

    const content = String(send?.result?.content || "").trim();
    const replyOk = send?.success === true && content.length > 0 && content !== PROMPT;
    const payload = {
      at: new Date().toISOString(),
      probe: `reply-probe-${platformId}`,
      gap: target.gapId,
      platform: platformId,
      prompt: PROMPT,
      tab: found,
      registry: { loginCompletedAt: reg.loginCompletedAt, cacheState: reg.cache?.state },
      response: send,
      replyOk,
      note: "生产 SEND_TO_AI 链路真发一条；content 即生产代码从回复容器抽取的正文",
    };
    mkdirSync(EVIDENCE_DIR, { recursive: true });
    writeFileSync(outPath, JSON.stringify(payload, null, 1));
    console.log(
      `${replyOk ? "✅" : "❌"} ${target.label} 回复：${content.slice(0, 120) || "(空)"}` +
        ` · messageCount=${send?.result?.messageCount ?? "?"} · error=${send?.error || "无"}`,
    );
    console.log(`[out] ${outPath}`);
    return payload;
  } finally {
    await release({ keepPages: attached });
  }
}

if (isMain) {
  (async () => {
    const platformId = parsePlatformArg();
    const payload = await runReplyProbe(platformId);
    process.exit(payload.replyOk ? 0 : 1);
  })().catch((e) => {
    if (e instanceof ProbeRefused) {
      console.error(`[拒绝发送] ${e.message}`);
      process.exit(1);
      return;
    }
    console.error(`[探针故障] ${e?.stack || e}`);
    process.exit(2);
  });
}
