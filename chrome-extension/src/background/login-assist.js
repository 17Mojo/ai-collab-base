/**
 * 登录辅助：给「不在多平台共创白名单里」的站点一个登录入口。
 *
 * ## 为什么要单独一条通道（不能复用多平台那套）
 *
 * popup 里原有的「打开 / 去登录」按钮走的是 `OPEN_PLATFORM_TAB` →
 * `MultiPlatformExecutor.openPlatformTab()`，而那个方法：
 *
 * ```js
 * const target = MULTI_PLATFORM_TARGETS.find((t) => t.id === platformId);
 * if (!target) throw new Error(`Unknown or frozen platform: ${platformId}`);
 * ```
 *
 * `MULTI_PLATFORM_TARGETS` 是**共创生产白名单**，被
 * `tests/real-machine/platform-freeze.mjs` 的 `ACTIVE_PLATFORM_IDS` 钉住，
 * `tests/multiplatform-unwired.test.mjs` 还会断言「冻结站不许进来」。
 * 探测侧同理：`findPlatformTabs()` 只遍历 `this.adapters`（同样来自那张白名单）。
 *
 * ⇒ 想让用户登录 duck.ai / gemini，**不能**把它们塞进共创白名单 ——
 *   那等于顺手扩大了「一次发 N 家」的语义，而用户要的只是登录。
 *   （平台开关里有这两个站，但开关管的是「参不参与共创」，不是「能不能打开」。）
 *
 * ⇒ 所以这里是一条**独立、只做登录**的通道：打开首页 + 只读探测登录态。
 *   不发送、不选平台、不碰白名单。
 *
 * ## 为什么挑标签页要放进纯函数
 *
 * 「这个站是不是已经开着」是**判定**，不是 IO。放成纯函数才测得出
 * 「子域算不算」（gemini.google.com 与 www.gemini.google.com）、
 * 「相邻域名不算」（duck.ai 不该被 duck.ai.evil.com 命中）。
 *
 * @module login-assist
 */

/**
 * 登录辅助的目标站。
 *
 * 只列「有生产 adapter、有 content script 注入、但不在共创白名单」的站。
 * 加一个之前先确认三件事：manifest 的 `content_scripts.matches` 覆盖它、
 * 有 adapter 能判登录、它确实**不该**参与共创。
 */
export const LOGIN_ASSIST_TARGETS = Object.freeze([
  Object.freeze({
    id: "duck",
    name: "Duck.ai",
    host: "duck.ai",
    url: "https://duck.ai/",
  }),
  Object.freeze({
    id: "gemini",
    name: "Gemini",
    host: "gemini.google.com",
    url: "https://gemini.google.com/",
  }),
]);

/**
 * 从 URL 取主机名（小写）。取不到返回空串。
 * @param {string} url
 * @returns {string}
 */
export function hostOf(url) {
  try {
    return new URL(String(url)).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/**
 * 在已打开的标签页里找出属于某目标站的第一个。
 *
 * 匹配规则：`host === target.host` 或 `host.endsWith("." + target.host)`。
 * 反例必须挡住：`duck.ai.evil.com` 的 host 以 `.evil.com` 结尾，
 * 不会命中 `duck.ai` —— 但 `notduck.ai` 也不会命中，因为要求的是**点分隔**的边界。
 *
 * @param {Array<{id?: number, url?: string}>} tabs `chrome.tabs.query({})` 的结果
 * @param {{host: string}} target
 * @returns {object|null}
 */
export function pickTab(tabs, target) {
  const want = String(target?.host || "").toLowerCase();
  if (!want) return null;
  for (const tab of Array.isArray(tabs) ? tabs : []) {
    const host = hostOf(tab?.url || "");
    if (!host) continue;
    if (host === want || host.endsWith(`.${want}`)) return tab;
  }
  return null;
}

/**
 * 由目标 id 找目标；找不到返回 null（不抛 —— 消息来自 UI，抛错只会变成
 * 一句用户读不懂的栈）。
 * @param {string} platformId
 * @returns {object|null}
 */
export function findLoginTarget(platformId) {
  return LOGIN_ASSIST_TARGETS.find((t) => t.id === platformId) || null;
}

/**
 * 「探测不了」的统一形态：`loggedIn: null`（三态里的**未知**），不是 `false`。
 *
 * 这是整条链上最容易写错的一处：把「页面刚打开、content script 还没注入」
 * 判成「未登录」，UI 就会把一个正在登录的站永久标成「需要登录」，
 * 用户点「去登录」→ 还是那句「要登录」→ 以为按钮坏了。
 */
export const PROBE_UNKNOWN = Object.freeze({
  loggedIn: null,
  signal: "probe-failed",
  evidence: "探测没有响应",
});

/**
 * 对某个标签页做只读登录探测（`PROBE_LOGIN`，只读 DOM、不碰 cookie）。
 *
 * ## 为什么单独抽成函数、还要能注入 `send`
 *
 * 这段判定原来在 `service-worker.js` 里**抄了两份**（`PROBE_MULTI_PLATFORM_STATE`
 * 与 `LOGIN_ASSIST_STATE`），而两份都有同一个易错点（见 `PROBE_UNKNOWN`）。
 * 抄两份的下一步就是两份慢慢不一样 —— 那时「四个共创平台」和「两个登录站」
 * 会对同一个页面给出不同结论，而这种不一致在真机上极难看出来。
 *
 * 抽出后 `send` 可注入 ⇒ 单测能直接验「探测失败必须留 null」，
 * 不必起浏览器。默认实现仍是生产路径的 `chrome.tabs.sendMessage`。
 *
 * @param {number} tabId
 * @param {(tabId: number, msg: object) => Promise<any>} [send]
 * @returns {Promise<{loggedIn: boolean|null, signal?: string, evidence?: string}>}
 */
export async function probeLoginOn(tabId, send) {
  const sender = send || ((id, msg) => chrome.tabs.sendMessage(id, msg));
  try {
    const res = await sender(tabId, { type: "PROBE_LOGIN" });
    // content script 正常返回：`{success:true, result:{loggedIn, signal, evidence}}`
    if (res && res.success && res.result) return res.result;
    // 明确报错：把原因带出来，但结论仍是未知
    if (res && res.error) return { ...PROBE_UNKNOWN, evidence: res.error };
    return { ...PROBE_UNKNOWN };
  } catch (error) {
    // 标签页刚打开 / content script 还没注入 / 标签页已关闭都会到这里
    return { ...PROBE_UNKNOWN, evidence: error?.message || String(error) };
  }
}
