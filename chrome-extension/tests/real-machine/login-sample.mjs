/**
 * 登录态 + 凭据事实的**单次采样**（N71 ③⑤ 共用）
 *
 * ## 为什么抽成独立模块
 *
 * 2026-11-20 实测：
 * - N71⑤ 的冷启动自检需要「采样一次」
 * - N71③ 的轮询历史需要「每 5 秒采样一次」
 *
 * 两边要的是**同一个事实**，所以必须**一处实现** ——
 * 两处各写一份，迟早会漂移（台账里这类病已经犯过好几次）。
 *
 * ## 采样一次能得到什么
 *
 * | 事实 | 来源 | 说明 |
 * |---|---|---|
 * | `loggedIn` | `login-verdict.mjs` 的三层判据 | 与真跑门禁同一把尺子 |
 * | `why` | 同上 | 判据的依据（人话） |
 * | `accountUnverified` | 同上 | `loggedIn=true` 但取不到 userId ⇒ 只能说「有人登录了」 |
 * | `present` | 页面 `document.cookie` | **只记在不在**，不记值 |
 * | `chatglmToken.isGuest` | JWT payload（只解码不验签） | 真凭据 vs 游客版 token |
 * | `credentialDisposition` | `login-credential-verdict.mjs` | 该等人 / 等没用 / 不该喊人 |
 *
 * ⚠️ **只读**：不点、不写、不重签。
 */

import { probeLogin, verdictOf } from "./login-verdict.mjs";
import { verdictOfCredentialFacts } from "./login-credential-verdict.mjs";
// ★ 读凭据的事实**只有一份实现**（N151）：这里原先自己抄了一份 `document.cookie` 读法，
//   于是 N148（localStorage）与 N150（读失败）在采样器里全都不生效 ——
//   采样工件照旧把「看不见」记成「不在」。
import { readLiveCredentialFacts } from "./live-credential-facts.mjs";

/**
 * 采样一次「登录态 + 凭据事实」。
 *
 * @param {object} page - Playwright page
 * @param {string} platform - 平台 id
 * @returns {Promise<object>}
 */
export async function sampleLoginState(page, platform, options = {}) {
  const loginState = await probeLogin(page);
  const loginVerdict = verdictOf(loginState);

  // 凭据事实：**同一个实现**（cookie 键名 + localStorage 键名 + 错误透传）
  const live = await readLiveCredentialFacts(page);

  /**
   * `staticFp` 由调用方决定要不要给：
   * - 轮询场景每 5 秒采一次，反复拷 cookie 库不划算 ⇒ 默认不给；
   * - 但**不给要出声**：`staticError` 写清「本采样器没读库」，
   *   否则判据会把「没读」当成「库里没有」⇒ 又回到 N150 那个错
   *   （把「读不到」当「读到 0」，然后断言「从来没登录过」）。
   * - 一次性采样（冷启动自检 / 单站登录）建议传 `credentialFingerprint()`，
   *   那时两路证据都齐，判据才敢说 ABSENT。
   */
  const staticFp = options.staticFp || null;
  const staticError =
    options.staticError ??
    (staticFp ? null : "本采样器未读 cookie 库（轮询场景避免反复拷库）");

  const credFacts = {
    platform,
    present: live.present || [],
    // ★ localStorage 侧（N148）：deepseek 的凭据压根不在 cookie 里
    storagePresent: live.storagePresent || [],
    chatglmToken: live.chatglmToken || null,
    staticFp,
    // ★ 读失败要带上去（N150）：否则「读不到」会被当成「读到 0」
    liveError: live.error || null,
    staticError,
  };

  return {
    checkedAt: new Date().toISOString(),
    loggedIn: loginVerdict.loggedIn,
    why: loginVerdict.why,
    accountUnverified: loginVerdict.accountUnverified ?? null,
    userId: loginState?.account?.userId || null,
    asideText: loginState?.account?.asideText || "",
    present: credFacts.present,
    // ★ 把 localStorage 侧也带出去，读者才不会把「cookie 里空」当成「没凭据」
    storagePresent: credFacts.storagePresent,
    chatglmToken: credFacts.chatglmToken,
    credentialDisposition: verdictOfCredentialFacts(credFacts).disposition,
  };
}

/**
 * 从**轮询历史**里判断「登录态本来就在」还是「刚登录完」。（N71 ③）
 *
 * ## 为什么需要这个区分
 *
 * 台账 N71 ③ 原文：
 *
 * > **登录助手记轮询历史**：现在只存最终快照，无法区分「本来就在」和
 * > 「刚登录完」，这是 R1 至今无法定案的直接原因。
 *
 * 「R1」就是 2026-11-19 那次「3 轮里 2 轮是误诊」的审计。
 * 之所以误诊，正是因为**只有最终快照** ⇒ 看不出「这个登录态是脚本启动前
 * 就有的，还是这轮等人扫码换来的」。
 *
 * ⇒ 判据基于**历史里的跃迁时刻**：
 *
 * | 情形 | 历史特征 | 结论 |
 * |---|---|---|
 * | 第一轮就登录了 | 第 1 轮 `loggedIn=true` | **本来就在**（脚本没参与登录） |
 * | 中途变登录 | 前面 `false`、某一轮变 `true` | **刚登录完**，且能给出**确切时刻** |
 * | 从头到尾没登录 | 全 `false` | 没登录成功 |
 *
 * ## 为什么「确切时刻」值钱
 *
 * 台账 N71 的第 6 条：「审计里唯一待取证的一环（21:50 前后谁重写了 cookie 库）」。
 * 有了跃迁时刻，就能把它**与 cookie 库的创建时刻对齐** ——
 * 若两者相差很短 ⇒ 就是那次登录顺手写下的，不是别的进程干的。
 *
 * @param {Array<object>} history - 按时间顺序的采样（每项含 `checkedAt`/`loggedIn`）
 * @returns {{
 *   kind: string,
 *   loggedInAt: string|null,
 *   firstCheckedAt: string|null,
 *   rounds: number,
 *   why: string,
 * }}
 */
export function classifyLoginTimeline(history = []) {
  const hist = Array.isArray(history) ? history : [];
  const rounds = hist.length;
  if (rounds === 0) {
    return {
      kind: "no-samples",
      loggedInAt: null,
      firstCheckedAt: null,
      rounds: 0,
      why: "没有采样记录",
    };
  }

  const firstLoggedIn = hist.find((h) => h?.loggedIn === true);
  const firstCheckedAt = hist[0]?.checkedAt || null;

  if (!firstLoggedIn) {
    return {
      kind: "never-logged-in",
      loggedInAt: null,
      firstCheckedAt,
      rounds,
      why: `${rounds} 轮采样**全程未登录**`,
    };
  }

  // 第一轮就登录了 ⇒ 脚本启动前就在
  if (firstLoggedIn === hist[0]) {
    return {
      kind: "already-logged-in",
      loggedInAt: firstCheckedAt,
      firstCheckedAt,
      rounds,
      why:
        `**第 1 轮采样就已登录**（${firstCheckedAt}）` +
        `⇒ 登录态**本来就在**（脚本没参与这次登录）` +
        `⇒ ⚠️ 不能拿它当「本轮登录成功」的证据`,
    };
  }

  // 中途变登录 ⇒ 刚登录完，且有确切时刻
  const idx = hist.indexOf(firstLoggedIn);
  const prev = hist[idx - 1];
  return {
    kind: "just-logged-in",
    loggedInAt: firstLoggedIn.checkedAt || null,
    firstCheckedAt,
    rounds,
    why:
      `第 ${idx + 1} 轮采样变为已登录（${firstLoggedIn.checkedAt}）` +
      `（上一轮 ${prev?.checkedAt || "?"} 仍未登录）` +
      `⇒ **刚登录完**`,
  };
}

/**
 * 从轮询历史里找出「凭据事实的变化点」。
 *
 * ⚠️ 这是 N71 ③ 与 N71 ②⑤ 的**交叉点**：
 *   「刚登录完」的时刻（页面判据）vs 「凭据变成真凭据」的时刻（凭据判据）
 *   —— **两者应该几乎同时**。若差很多 ⇒ 有别的东西在动凭据
 *   （那正是 N71 第 6 条要找的「谁重写了 cookie 库」）。
 *
 * @param {Array<object>} history
 * @returns {{
 *   transitions: Array<object>,
 *   gapMs: number|null,
 *   note: string,
 * }}
 */
export function credentialTimeline(history = []) {
  const hist = Array.isArray(history) ? history : [];
  const transitions = [];
  for (let i = 0; i < hist.length; i++) {
    const h = hist[i];
    const prev = hist[i - 1];
    const cur = h?.credentialDisposition || null;
    if (!cur) continue;
    if (!prev || prev.credentialDisposition !== cur) {
      transitions.push({
        at: h.checkedAt || null,
        from: prev?.credentialDisposition ?? null,
        to: cur,
        loggedIn: h.loggedIn === true,
      });
    }
  }

  // 「页面变成已登录」与「凭据变成 present（真凭据）」的时刻差
  //
  // 「页面变成已登录」与「凭据变成 present（真凭据）」的时刻差。
  //
  // ⚠️ 2026-11-20 实测踩到两次：
  //   ① **只有一个时刻**时，两者会取到**同一条记录** ⇒ gap=0 ⇒
  //      被误判成「相差很小 ⇒ 同一次登录顺手写下的」——而真实情况是
  //      **根本没有两个时刻可比**。
  //   ② 但也不能简单地要求「两个时刻不同」—— 正常情形恰恰是
  //      **同一轮里同时发生**（页面变登录 + 凭据变真凭据）。
  //
  // ⇒ 正确的判据：两个时刻**来源不同**（一个是「首次 loggedIn 的轮」，
  //   一个是「凭据首次变成 present 的轮」），
  //   **允许它们是同一轮**（那就 gap=0，即"同时发生"）。
  const firstLoggedInIdx = hist.findIndex((h) => h?.loggedIn === true);
  const loginAt = firstLoggedInIdx >= 0 ? hist[firstLoggedInIdx]?.checkedAt || null : null;
  const firstPresentIdx = hist.findIndex((h) => h?.credentialDisposition === "present");
  const credAt = firstPresentIdx >= 0 ? hist[firstPresentIdx]?.checkedAt || null : null;
  // ⚠️ **至少要两轮**才能谈「两个时刻的差」：
  //   只有一轮时，「首次 loggedIn」与「首次 present」**必然是同一轮**
  //   ⇒ gap 恒为 0 ⇒ 那不是「同时发生」的证据，而是**根本没有两个时刻可比**。
  let gapMs = null;
  if (loginAt && credAt && hist.length >= 2) {
    gapMs = Math.abs(new Date(credAt) - new Date(loginAt));
  }

  return {
    transitions,
    gapMs,
    note:
      gapMs === null
        ? "没有可比对的两个时刻（页面变登录 / 凭据变真凭据）"
        : `页面变已登录与凭据变真凭据相隔 ${gapMs}ms` +
          (gapMs > 60_000
            ? " ⇒ **相差过大**：期间有别的东西在动凭据（查 N71 第 6 条）"
            : " ⇒ 相差很小 ⇒ 是同一次登录顺手写下的"),
  };
}
