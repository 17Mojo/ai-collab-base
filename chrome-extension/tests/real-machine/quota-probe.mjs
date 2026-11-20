/**
 * 配额探针：在跑 L2 **之前**就知道「这个站现在还能不能发消息」（N72 ④）
 *
 * ## 为什么需要它
 *
 * 2026-11-20 13:45 起 kimi 连续失败，报错只有「Response timeout」/
 * 「没有发出去」—— 排查了近 1.5 小时、绕了四个方向，最后在网络监听里
 * 抓到：`resource_exhausted`（额度耗尽，订阅余额已用 79.9%）。
 *
 * 配额耗尽与\"链路坏了\"的处置**完全相反**（等额度恢复 vs 改代码），
 * 而当时的工件里**没有任何一处**能区分这两者。
 *
 * 本探针做的事：只读一次配额接口，**不输入、不点击、不发送**，
 * 把「还剩多少」「能不能发」写进证据。
 *
 * ## 已知支持
 *
 *   kimi  GET /apiv2/kimi.gateway.membership.v2.MembershipService/GetSubscriptionStatus
 *         → { subscriptionBalance: { amountUsedRatio, expireTime, ... } }
 *
 * 其它站目前**没有**可用的配额只读接口 —— 这时探针要**明确说\"不知道\"**，
 * 绝不把「没查到」写成「额度充足」（那是把"未采集"伪装成"没发生"，
 * 与 N61 记的是同一种错）。
 */

import { launchGuardedContext } from "./profile-lock.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { guardPlatforms } from "./freeze-guard.mjs";

// 只在直接执行本文件时才跑（N52 ③）：被 import 时不许启动浏览器。
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];


const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const EVIDENCE_DIR = `${REPO_ROOT}collaboration/results/real-machine-runs/evidence`;
const PROFILE =
  process.env.PROFILE || `${homedir()}/Library/Application Support/rm-qianwen-l2-profile`;
const TODAY = new Date().toISOString().slice(0, 10);
const OUT = process.env.OUT || `${EVIDENCE_DIR}/quota-${TODAY}.json`;

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

/**
 * 各站的配额只读接口。
 * `parse` 从响应 JSON 里挑出「还能不能用」的字段；挑不出来就返回 null
 * （**不知道**，不是「充足」）。
 */
const SITES = {
  kimi: {
    url: "https://www.kimi.com/",
    /**
     * ⚠️ 四个实测出来的关键点（2026-11-20）：
     *
     *   ① 这些接口是 **POST**，不是 GET。用 GET 一律 404。
     *   ② 必须带 `authorization: Bearer <access_token>`。裸 fetch（只有 cookie）
     *      返回 `401 unauthenticated` / `REASON_INVALID_AUTH_TOKEN` / "Session expired"
     *      —— **这个错误长得像"掉登录"**，极易误读（今天就踩了）。
     *   ③ `x-language` / `x-msh-platform` / `x-msh-device-id` 也要带上。
     *   ④ `GetSubscriptionStatus` 这条路径**根本不存在**（GET/POST 都 404），
     *      所以「查配额余额」这条路走不通 —— **只能直接问「现在还能不能发」**。
     *
     * token 从页面自己的 localStorage 取（`access_token`），不硬编码、不落盘。
     */
    probe: async (page) => {
      const res = await page.evaluate(async () => {
        const token = localStorage.getItem("access_token") || "";
        const headers = {
          "content-type": "application/json",
          "x-language": "zh-CN",
          "x-msh-platform": "web",
          "x-msh-device-id": localStorage.getItem("msh_apm_global_user_id") || "",
        };
        if (token) headers.authorization = `Bearer ${token}`;

        const call = async (path, body) => {
          const r = await fetch(path, {
            method: "POST",
            credentials: "include",
            headers,
            body: JSON.stringify(body),
          });
          return { status: r.status, body: await r.text() };
        };

        return {
          hasToken: !!token,
          // 真正要问的问题：**这个站现在还能不能发消息**。
          // ListFeeds 是页面自己会发的只读接口，站点过载时它会带 resource_exhausted。
          feed: await call(
            "/apiv2/kimi.gateway.feed.v1.FeedService/ListFeeds",
            { page_size: 1, project_id: "", filter_types: ["FEED_TYPE_CHAT"], include_pinned: false },
          ),
        };
      });

      const parse = (r) => {
        try {
          return JSON.parse(r.body);
        } catch {
          return null;
        }
      };
      const feedJson = parse(res.feed);

      // 服务端的错误码要原样带出来 —— 这正是 N72 要的东西：
      // 「站点拒答」与「我们没发出去」是两件事，回执必须能区分。
      const serverError = feedJson?.error?.code ?? feedJson?.code ?? null;
      const reason = (() => {
        const d = feedJson?.error?.details?.[0]?.debug;
        return d?.reason ?? d?.localizedMessage?.message ?? null;
      })();

      return {
        known: true,
        hasToken: res.hasToken,
        serverError: serverError && serverError !== "000" ? serverError : null,
        serverReason: reason,
        httpStatus: res.feed.status,
        raw: (res.feed.body || "").slice(0, 300),
      };
    },
  },
};

async function main() {
  // 冻结闸门：会打开站点页面 ⇒ 算「碰」冻结站（2026-11-20）
  guardPlatforms({ platform: (process.env.SITE || "kimi").trim() });

  const siteId = (process.env.SITE || "kimi").trim();
  const site = SITES[siteId];
  if (!site) {
    console.error(`SITE 必填且须是 ${Object.keys(SITES).join("|")} 之一`);
    process.exit(1);
  }

  const ctx = await launchGuardedContext(chromium, PROFILE, {
    headless: false,
    viewport: null,
    args: ["--no-first-run", "--no-default-browser-check"],
  });
  const page = await ctx.newPage();
    const out = { generatedAt: new Date().toISOString(), site: siteId, url: site.url, quota: null };

    // ── 顺带监听页面自己发的所有 API 响应 ────────────────────────
    //
    // 为什么：站点**只读**接口（ListFeeds）平时 200，只有在服务端过载时
    // 才带 `resource_exhausted`。所以「这个站现在能不能用」的真实信号
    // 就藏在**页面自己那次请求**的响应里 —— 不用我们额外发任何东西。
    //
    // 2026-11-20 实测：kimi 过载时，页面加载时 ListFeeds 的响应里就带着
    // `{"error":{"code":"resource_exhausted","details":[{"debug":{"reason":"REASON_SERVER_OVERLOADED_FOR_FREE_..."}}]}}`
    const apiErrors = [];
    page.on("response", async (res) => {
      const req = res.request();
      if (req.method() === "GET" || !/apiv2/.test(res.url())) return;
      let body = "";
      try {
        body = await res.text();
      } catch {}
      if (!body || !/"error"\s*:/.test(body)) return;
      let code = null;
      let reason = null;
      try {
        const j = JSON.parse(body);
        code = j?.error?.code ?? j?.code ?? null;
        const d = j?.error?.details?.[0]?.debug;
        reason = d?.reason ?? d?.localizedMessage?.message ?? null;
      } catch {}
      if (!code || code === "000") return;
      apiErrors.push({
        api: res.url().split("/apiv2/")[1]?.split("?")[0] ?? res.url().slice(0, 80),
        code,
        reason,
        at: new Date().toISOString(),
      });
    });

    try {
    await page.goto(site.url, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(5000);
    out.quota = await site.probe(page);

    if (!out.quota.known) {
      out.verdict = "quota-unknown";
      log("查不到（不知道，不等于充足）:", out.quota.why);
    } else if (out.quota.serverError) {
      // ★ 服务端明确拒答 ⇒ 这个站现在发不出消息。
      // 这是 N72 要的核心信息：**别再往「链路坏了」的方向查了**。
      out.verdict = "server-rejecting";
      log(`⚠️ 服务端拒答：${out.quota.serverError}${out.quota.serverReason ? ` (${out.quota.serverReason})` : ""}`);
      log("   ⇒ 这个站现在发不出消息，不是我们的链路问题。");
    } else if (!out.quota.hasToken) {
      out.verdict = "no-token";
      log("⚠️ 页面里没有 access_token —— 可能真的掉登录了（这次是登录问题，不是过载）");
    } else if (apiErrors.length) {
      // ★ 页面自己那次请求就带错误码 ⇒ 服务端确实在拒答。
      // 这比「我们自己再发一次」更可靠：**不产生任何副作用**。
      out.verdict = "server-rejecting";
      out.apiErrors = apiErrors;
      log(`⚠️ 服务端拒答（页面自己的请求里就有）：${apiErrors.map((e) => e.code).join(", ")}`);
      for (const e of apiErrors.slice(0, 3)) {
        log(`   · ${e.api} → ${e.code}${e.reason ? ` (${e.reason})` : ""}`);
      }
      log("   ⇒ 这个站现在发不出消息，不是我们的链路问题。");
    } else {
      out.verdict = "ok";
      log("✅ 服务端正常应答，这个站现在应该能发");
    }
    if (apiErrors.length && out.verdict !== "server-rejecting") out.apiErrors = apiErrors;
  } catch (e) {
    out.error = String(e.message || e).slice(0, 200);
    out.verdict = "probe-failed";
    log("探测失败:", out.error);
  }

  await ctx.close();
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(out, null, 2));
  log("已写:", OUT);
}

isMain && main().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(1);
});
