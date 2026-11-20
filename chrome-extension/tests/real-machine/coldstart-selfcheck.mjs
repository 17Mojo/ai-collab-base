/**
 * cookie 型站点的**登录后冷启动自检**（N71 ⑤）
 *
 * ## 它要回答什么
 *
 * 台账 N71 ⑤ 原文：
 *
 * > **cookie 型站点加登录后冷启动自检**：登录成功 → 关浏览器 → 重开 → 再判一次。
 * > 撑不过冷启动说明凭据没落盘，而不是让用户白扫一次。
 *
 * 换句话说：**「登录成功」这个结论，只有在**重启浏览器之后**还成立，才算数。**
 *
 * ## 为什么必须真的重启
 *
 * Chromium 把 cookie 缓存在**内存**里，关闭时才写回磁盘。
 * ⇒ 「页面上显示已登录」可能只是**内存里有**，
 *   而磁盘上的 `Default/Cookies` 里**还没有**（或写的是旧的）。
 *
 * ⇒ 只关标签页**不算**冷启动 —— 那只是页面没了，内存还在。
 * ⇒ 必须**整个 context 关掉、重新 launch**（新进程、从磁盘读）。
 *
 * ## 为什么不能接常驻实例
 *
 * 常驻实例**不重启** ⇒ 用它做自检等于**没测**（内存里的凭据还在）。
 *
 * ⇒ 自检**必须自己开一次性实例**：
 *   第一次 launch → 判 → **关掉** → 第二次 launch → 再判 → 对比。
 *
 * ⚠️ 这会取 profile 锁（`launchGuardedContext`）⇒
 *   跑自检时**不能**同时有别的实例在用同一 profile。
 *
 * ## 判据
 *
 * | 冷启动前 | 冷启动后 | 结论 |
 * |---|---|---|
 * | 已登录 + 真凭据 | 已登录 + 真凭据 | ✅ **凭据落盘了**（可放心） |
 * | 已登录 | **未登录** | ❌ **没落盘**（用户白扫了一次） |
 * | 已登录 + 真凭据 | 已登录但 `is_guest:true` | ❌ **落成了游客版**（重新登录也白扫） |
 * | 已登录 | 已登录但凭据不见了 | ❌ **凭据被清掉** |
 */

import { probeLogin, verdictOf } from "./login-verdict.mjs";
import { decodeJwtPayload } from "./credential-fingerprint.mjs";
import { verdictOfCredentialFacts } from "./login-credential-verdict.mjs";
import { guardPlatforms } from "./freeze-guard.mjs";

/**
 * 在一个**活着的页面**上采样「登录态 + 凭据事实」。
 *
 * @param {object} page
 * @param {string} platform
 * @returns {Promise<object>}
 */
export async function sampleLoginState(page, platform) {
  const loginState = await probeLogin(page);
  const loginVerdict = verdictOf(loginState);

  // 凭据：页面上能读到的（只读名字，不读值出去）
  const live = await page.evaluate(() => {
    const jar = {};
    for (const part of document.cookie.split(";")) {
      const eq = part.indexOf("=");
      if (eq < 0) continue;
      jar[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
    }
    return { hasChatglmToken: !!jar["chatglm_token"], _t: jar["chatglm_token"] || null };
  });

  const payload = live._t ? decodeJwtPayload(live._t) : null;
  const credFacts = {
    platform,
    present: [],
    chatglmToken: {
      present: live.hasChatglmToken,
      isGuest: payload?.is_guest ?? null,
      hasGuestField: payload
        ? Object.prototype.hasOwnProperty.call(payload, "is_guest")
        : false,
    },
    staticFp: null,
  };

  return {
    checkedAt: new Date().toISOString(),
    loggedIn: loginVerdict.loggedIn,
    why: loginVerdict.why,
    accountUnverified: loginVerdict.accountUnverified ?? null,
    userId: loginState?.account?.userId || null,
    chatglmToken: credFacts.chatglmToken,
    credentialDisposition: verdictOfCredentialFacts(credFacts).disposition,
  };
}

/**
 * 判定「冷启动前后」的差异。
 *
 * ⚠️ **纯函数**（不碰浏览器）⇒ 可在 jsdom / 无浏览器环境里直接测。
 *
 * @param {object} before - 冷启动前的采样
 * @param {object} after - 冷启动后的采样
 * @returns {{
 *   survived: boolean,
 *   verdict: string,
 *   why: string,
 *   nextActions: string[],
 * }}
 */
export function judgeColdStart(before, after) {
  const beforeOk = before?.loggedIn === true;
  const afterOk = after?.loggedIn === true;

  // ① 冷启动前就没登录
  //
  // ⚠️ **不能简单说「不适用」**（2026-11-20 实测踩到）：
  //   今天 chatglm 的状态**就是冷启动前就没登录** —— 如果这时自检说
  //   「不适用」，那**最有价值的一次自检恰好什么都不说**。
  //
  // ⇒ 改成：**先说清「不是冷启动失败」**，但**仍然报出凭据判据**
  //   （`guest-covered` / `present` / `absent`）——
  //   因为「凭据是游客版」这个事实**独立于登录态**，它才是真线索。
  if (!beforeOk) {
    const disp = before?.credentialDisposition;
    const credNote =
      disp === "guest-covered"
        ? "；且冷启动前**凭据已是游客版**（is_guest=true）⇒ 重新登录前应先清该站 cookie，" +
          "否则重登也会落成游客版"
        : disp === "present"
          ? "；且冷启动前**凭据在**（不是游客版）⇒ 服务端不认它，" +
            "该查会话失效而不是重扫"
          : disp === "absent"
            ? "；且冷启动前**没有凭据** ⇒ 从来没登录过"
            : "";
    return {
      survived: false,
      verdict: "not-applicable",
      why:
        `冷启动前就没登录（${before?.why || "未知"}）⇒ **不构成冷启动失败**` +
        `（本次自检无法判定「凭据有没有落盘」——那需要先登录成功）${credNote}`,
      nextActions:
        disp === "guest-covered"
          ? [
              "清掉**该站** cookie 后重新登录（让站点重新签发真凭据）",
              "⚠️ 清 cookie 前先确认这份 profile 里**没有别的站点的登录态**要一起丢",
            ]
          : [],
      credentialDisposition: disp || null,
    };
  }

  // ② 冷启动后掉登录 ⇒ **凭据没落盘**
  if (!afterOk) {
    return {
      survived: false,
      verdict: "not-persisted",
      why:
        `冷启动前已登录（${before.why}），冷启动后**未登录**（${after.why}）` +
        `⇒ **凭据没有落盘**（或落的是无效值）` +
        `⇒ 用户刚才那次扫码**白扫了**`,
      nextActions: [
        "别让用户再扫一次 —— 先查清**为什么没落盘**",
        "常见原因：① cookie 是会话型（没写 persistent）而浏览器被强杀" +
        "（没走正常关闭流程 ⇒ 没 flush）；② 站点把凭据放在 localStorage 而 profile 被清了",
        "自检必须**正常关闭** context（不是 kill）—— 本模块用的就是 close()",
      ],
    };
  }

  // ③ 冷启动后仍是游客版 token ⇒ 落成了游客版
  if (after.chatglmToken?.isGuest === true) {
    return {
      survived: false,
      verdict: "guest-covered",
      why:
        `冷启动前已登录，冷启动后**也是**游客版 token（is_guest=true）` +
        `⇒ 落盘的是**游客凭据**，不是真凭据` +
        `⇒ **重新登录也没有用**（除非清掉站点 cookie 让站点重签）`,
      nextActions: [
        "清掉**该站**的 cookie 后重新登录（让站点重新签发真凭据）",
        "⚠️ 清 cookie 前先确认这份 profile 里**没有别的站点的登录态**要一起丢",
      ],
    };
  }

  // ④ 冷启动前是真凭据、冷启动后凭据不见了
  if (before.chatglmToken?.present && !after.chatglmToken?.present) {
    return {
      survived: false,
      verdict: "credential-vanished",
      why:
        `冷启动前有 ${"chatglm_token"}，冷启动后**不见了**` +
        `⇒ 凭据被清掉了（不是没落盘，是落盘后又被清）`,
      nextActions: ["查是谁清的（台账 N71 第 6 条：cookie 库被重写的那一环）"],
    };
  }

  // ⑤ 都登录了 ⇒ 通过
  return {
    survived: true,
    verdict: "persisted",
    why:
      `冷启动前后**都登录**（冷启动后：${after.why}）` +
      `⇒ **凭据落盘了**，这次登录算数`,
    nextActions: [],
  };
}

/**
 * 跑一次完整的冷启动自检。
 *
 * ## 流程
 *
 * 1. `launchOnce()` —— 开一个一次性实例，采样；
 * 2. **正常关闭**（`context.close()` ⇒ Chromium 把 cookie flush 到磁盘）；
 * 3. `launchOnce()` —— **再开一个新进程**（从磁盘读），再采样；
 * 4. `judgeColdStart()` —— 对比。
 *
 * ⚠️ 第 2 步**必须走 `close()`**：kill 掉进程不会 flush ⇒
 *   「凭据没落盘」会被误判成站点的问题。
 *
 * @param {object} opts
 * @param {Function} opts.chromium - playwright 的 chromium
 * @param {string} opts.profile - profile 目录
 * @param {string} opts.platform - 平台 id
 * @param {string} opts.url - 站点首页
 * @param {Function} [opts.launchOnce] - 打开一次实例的函数（便于测试注入）
 * @param {number} [opts.settleMs=1500] - 关闭后等磁盘 flush 的时间
 * @returns {Promise<object>}
 */
export async function runColdStartSelfCheck({
  chromium,
  profile,
  platform,
  url,
  launchOnce,
  settleMs = 1500,
} = {}) {
  // ── 冻结闸门：必须在启动浏览器之前（2026-11-20）────────────────────
  //
  // 本模块会**打开站点页面**（两次 launch 都要 goto）⇒ 必须过冻结闸门。
  // ⚠️ 闸门要在**任何 launch 之前** ⇒ 放在最前面，不是放在 launcher 里。
  guardPlatforms({ platform });

  const launcher =
    launchOnce ||
    (async () => {
      const { launchGuardedContext } = await import("./profile-lock.mjs");
      return launchGuardedContext(
        chromium,
        profile,
        { headless: false, viewport: null },
        { purpose: `coldstart-selfcheck(${platform})` },
      );
    });

  // ⚠️ `launchGuardedContext` 返回 **context 本身**（与 launchPersistentContext 同形），
  //   不是 `{ context, release }` ⇒ 这里按 context 用。
  //   （2026-11-20 实测踩到：`first.context.newPage()` ⇒ undefined）
  const first = await launcher();
  let before;
  try {
    const page = await first.newPage();
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
    before = await sampleLoginState(page, platform);
  } finally {
    // ⚠️ 必须**正常关闭**（flush 磁盘），不能 kill
    //   —— kill 掉不会 flush ⇒「凭据没落盘」会被误判成站点的问题。
    await first.close?.().catch?.(() => {});
  }

  // 等磁盘 flush
  await new Promise((r) => setTimeout(r, settleMs));

  const second = await launcher();
  let after;
  try {
    const page = await second.newPage();
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
    after = await sampleLoginState(page, platform);
  } finally {
    await second.close?.().catch?.(() => {});
  }

  const judged = judgeColdStart(before, after);
  return {
    generatedAt: new Date().toISOString(),
    mode: "coldstart-selfcheck",
    platform,
    profile,
    url,
    before,
    after,
    ...judged,
  };
}
