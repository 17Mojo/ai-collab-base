/**
 * N231 收口探针：duck.ai 真人登录后，验证「回复容器」能否正确取回（2026-12-01）
 *
 * 前置：真人已在 9223 的受控 Chrome 里登录 duck.ai，并在 popup 点过「完成」。
 * 本探针**会真发一条消息**（固定无敏感内容的短提示）并消耗一次额度，
 * 因为「回复容器」这件事不发送就永远只能靠猜 —— 这正是 N231 当时的病。
 *
 * 它走生产链路：`chrome.tabs.sendMessage(SEND_TO_AI)` → 内容脚本
 * `handleSendToAI` → 注入 → 点发送 → 等稳定 → 从 messageList 抽正文。
 * 因此取回的 content 就是生产代码实际拿到的东西，不是探针另写的选择器。
 *
 * 用法：`node tests/real-machine/n231-reply-probe.mjs`
 * 退出码：0 = 取回非空且不是回显提问；1 = 发送失败/超时/取回为空；2 = 探针故障。
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

import { attachOrLaunch } from "./browser-attach.mjs";
import { assertCandidatesAllowed } from "./platform-freeze.mjs";

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const OUT = resolve(REPO_ROOT, "collaboration/results/real-machine-runs/evidence/N231-DUCK-REPLY.json");
const PROMPT = "请只回复：测试通过";
const TIMEOUT_MS = 90000;

export async function runN231ReplyProbe() {
  assertCandidatesAllowed([]); // 登录辅助目标，不进共创候选集
  const { context, release, attached } = await attachOrLaunch({ purpose: "n231-duck-reply" });
  try {
    const sw = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker", { timeout: 10000 }));
    if (!sw) throw new Error("拿不到扩展 service worker");
    const extId = new URL(sw.url()).host;
    const extPage = await context.newPage();
    await extPage.goto(`chrome-extension://${extId}/popup.html`, { waitUntil: "domcontentloaded" });

    const version = await extPage.evaluate(
      async () => await chrome.runtime.sendMessage({ type: "SOURCE_TEST", url: "not a url" }),
    );
    if (version?.stage !== "parse-url") throw new Error("扩展不是当前版本（stage 探针没过）");

    const reg = await extPage.evaluate(async () => {
      const r = await chrome.runtime.sendMessage({ type: "SOURCE_LIST" });
      return (r?.result?.sources || []).find((s) => s.id === "duck") || null;
    });
    if (!reg?.loginCompletedAt) throw new Error("duck.ai 没有「完成」回执，拒绝代发");

    const found = await extPage.evaluate(async () => {
      const tabs = await chrome.tabs.query({ url: "https://duck.ai/*" });
      if (!tabs.length) return null;
      const pre = await chrome.tabs.sendMessage(tabs[0].id, { type: "PROBE_LOGIN" }).catch(() => null);
      return { tabId: tabs[0].id, url: tabs[0].url, pre };
    });
    if (!found) throw new Error("没有 duck.ai 标签页，先打开并登录");
    if (found.pre?.success && found.pre.result?.loggedIn === false) {
      throw new Error("扩展侧明确判未登录，拒绝发送");
    }

    console.log(`[send] tabId=${found.tabId} prompt=${PROMPT}`);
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
      probe: "n231-duck-reply",
      prompt: PROMPT,
      tab: found,
      registry: { loginCompletedAt: reg.loginCompletedAt, cacheState: reg.cache?.state },
      response: send,
      replyOk,
      note: "生产 SEND_TO_AI 链路真发一条；content 即生产代码从回复容器抽取的正文",
    };
    mkdirSync(resolve(OUT, ".."), { recursive: true });
    writeFileSync(OUT, JSON.stringify(payload, null, 1));
    console.log(
      `${replyOk ? "✅" : "❌"} duck 回复：${content.slice(0, 120) || "(空)"}` +
        ` · messageCount=${send?.result?.messageCount ?? "?"} · error=${send?.error || "无"}`,
    );
    console.log(`[out] ${OUT}`);
    return payload;
  } finally {
    await release({ keepPages: attached });
  }
}

if (isMain) {
  runN231ReplyProbe()
    .then((p) => process.exit(p.replyOk ? 0 : 1))
    .catch((e) => {
      console.error(`[探针故障] ${e?.stack || e}`);
      process.exit(2);
    });
}
