/**
 * 走查的「出网闸」清单：真机走查时被拦下的外部站点。
 *
 * ## 为什么这张表要单独成文件
 *
 * 原来它硬编码在 `walkthrough-interaction-full.mjs` 里，而那个脚本一 import 就会
 * 真启动浏览器跑 16 分钟 —— 没有任何测试能读它。于是它只能靠人记着改：
 *
 *   - 加一个多平台目标（生产侧 `MULTI_PLATFORM_TARGETS`）
 *   - 加一个登录辅助站（生产侧 `LOGIN_ASSIST_TARGETS`）
 *   ⇒ 两条路都不会提醒你「走查的拦网也该加一行」。
 *
 * 2026-11-30 实际踩到：登录辅助面板加了 duck.ai，而这张表里没有 duck.ai。
 * 后果要分两层说，别把没复现的那层写成事实：
 *
 *   - **确凿**：这张表是清单本身，漏一行等于那站的请求不进 `outboundAttempts`，
 *     证据里就少一条「这个按钮确实会跳外站」的记录；
 *   - **历史上会发生、但本机没复现**：没拦住的站，它那个新标签页打出的
 *     `net::ERR_*` 不满足 `isBlockedUrl()` ⇒ 全部落进 `consoleErrors` ⇒
 *     变成「popup 有 N 条页面 JS 报错」。2026-11-25 在有真实网络时就是这个现场
 *     （101 条），而 2026-11-30 本机跑两轮 `consoleErrors` 都是 0 ——
 *     因为 DNS 闸先让导航失败，Chrome 的错误页没有产出 `console` 级消息。
 *
 * 也就是说：这条漏洞今天的实际代价是「证据不全」，不是「报告被污染」；
 * 但在有真实网络的机器上仍会重新制造那个现场。抽出来钉住是为了两种情况都不发生。
 * 详见台账 N261（其中记录了这次归因更正）。
 *
 * ## 为什么这张表不能自动生成
 *
 * 因为两边**语义不同**，不能互相推导：
 *   - `MULTI_PLATFORM_TARGETS` 是「当前活跃、会真打开」的四站；
 *   - 这张表是「走查时**所有**可能被打开的站」，还要包含已冻结但代码里仍留入口的
 *     （claude / chatgpt / kimi / qianwen / longcat），以及只做登录用的 duck.ai。
 * 自动生成会在解冻/冻结时悄悄改变拦网边界；显式声明 + 覆盖性测试才是两头都守得住的写法
 * （与 `multi-platform-targets.js` 镜像 `ACTIVE_PLATFORM_IDS` 同一个理由）。
 */

/** 走查期间一律拦下、只记录不出网的主机名。 */
export const BLOCKED_HOSTS = Object.freeze([
  // 已冻结但代码里仍有入口的老站（解冻前也得拦着）
  "claude.ai",
  "chatgpt.com",
  "chat.openai.com",
  "kimi.moonshot.cn",
  "qianwen.com",
  "tongyi.aliyun.com",
  "longcat.chat",
  // 当前活跃的四站（镜像 MULTI_PLATFORM_TARGETS）
  "chatglm.cn",
  "yuanbao.tencent.com",
  "yiyan.baidu.com",
  "wenxin.baidu.com",
  // ★ 2026-12-28（N282）：文心一言已迁到 chat.baidu.com ⇒ 走查里它就是会被真打开的站
  "chat.baidu.com",
  "chat.deepseek.com",
  "deepseek.com",
  // 登录辅助两站（镜像 LOGIN_ASSIST_TARGETS）：只登录、不共创，但一样不许真连
  "duck.ai",
  "gemini.google.com",
]);

/**
 * 编译成「只匹配目标站点」的正则。
 *
 * 只拦目标站点、不用 `**\/*`，是因为后者会让扩展页的**每个资源**都过一次 JS 拦截，
 * 实测把单元素耗时从 ~1s 拖到 ~30s（2026-11-25）。
 *
 * 表达式允许一个子域前缀（`([^\/]*\.)?`），这样 `chat.deepseek.com` 这类
 * 写成裸域名也能盖住 `www.` / `chat.` 等变体。
 *
 * @param {readonly string[]} [hosts]
 * @returns {RegExp}
 */
export function buildBlockedRe(hosts = BLOCKED_HOSTS) {
  const alts = hosts.map((h) => h.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return new RegExp(`^https?://([^/]*\\.)?(${alts})/`);
}

/**
 * 这个 URL 是不是「我们自己拦下的外部站点」。
 *
 * 为什么要判：点「打开」会真的 `chrome.tabs.create` 出外站页面，然后被 abort
 * ⇒ 那个页面必然打出一串 `Failed to load resource: net::ERR_FAILED`。
 * 那是**测试边界生效的证明**，不是被测页面的缺陷。
 *
 * @param {string} u
 * @param {RegExp} [re]
 */
/**
 * 列出没被拦网覆盖的 host。
 *
 * 给走查启动时自检用：服务源注册表里的源（包括已删除档案）一旦没进这张清单，
 * 那个源被新增/恢复后就能在走查里真出网，而证据里不会留下 outboundAttempts。
 * 显式清单仍然只此一份；这里只做覆盖检查，不自动生成。
 *
 * @param {readonly string[]} hosts
 * @returns {string[]}
 */
export function unblockedHosts(hosts) {
  return [...new Set(hosts)].filter((h) => !BLOCKED_HOSTS.includes(String(h).toLowerCase()));
}

export function matchBlocked(u, re = buildBlockedRe()) {
  try {
    return re.test(String(u || ""));
  } catch {
    return false;
  }
}
