/**
 * 页种判定：这一页是「落地页」还是「会话页」（N53）
 *
 * ## 为什么需要它
 *
 * 落地页是「新对话」，一条消息都没有 ⇒ `messageList` 必然 0 命中 ⇒
 * 真实快照里**永远标不出任何消息元素** ⇒ 真实快照对账段对
 * `messageList` / `messageContent` 的覆盖是 **0**。
 *
 * 历史上有两轮 L2 定位失败栽在这：快照说「选择器 0 命中」，
 * 实际是「采在了一页本来就没有消息的地方」。
 *
 * 而 `message-model.mjs` 的不变量 1（命中的元素必须全空）
 * **只在落地页成立** —— 会话页上「messageList 命中 3 个有内容的元素」
 * 恰恰是**正确**的，现在会被判成硬伤
 * （本轮实采 deepseek 会话页就撞上了：3 个 `.ds-assistant-message-main-content`
 * 被判「计数被界面外壳撑起来」，采集器退出码 1）。
 *
 * ## 判定要「双证据」，不能只看一个
 *
 * 只看 URL 路径会漏：有些站的落地页 URL 也带会话前缀（前端路由）。
 * 只看消息非空会漏：新会话页 URL 已经变了，但消息还没生成（空会话）。
 *
 * ⇒ **两个证据取或**，但都要**如实报告**，不许把「不知道」写成「落地页」。
 *
 * ## 为什么不用人指定 `--page-kind=session`
 *
 * 因为**人会标错**，而标错的后果是静默的：把落地页标成 session ⇒
 * 不变量 1 被关掉 ⇒ 空容器被当成消息 ⇒ 覆盖检查变成摆设。
 *
 * ⇒ 页种由**页面自身的事实**决定，人只能**补充**（`--url` 指定采哪一页），
 * 不能**声明**它是哪一页。
 */

/**
 * 页种判定结果。
 *
 * @typedef {object} PageKind
 * @property {"landing"|"session"|"unknown"} kind
 * @property {string[]} urlEvidence   - URL 路径上的会话特征
 * @property {number} nonEmptyMessages - 有内容的消息元素数
 * @property {string[]} reasons       - 判定依据（写进工件，便于事后核对）
 */

/** 各站会话 URL 的路径特征。 */
const SESSION_URL_PATTERNS = [
  // deepseek：/a/chat/s/<uuid>
  { id: "deepseek", re: /^\/a\/chat\/s\/[0-9a-f-]{16,}/i },
  // kimi：/chat/<uuid>
  { id: "kimi", re: /^\/chat\/[0-9a-f-]{16,}/i },
  // chatglm：/chat/general/<uuid>
  { id: "chatglm", re: /^\/chat\/general\/[0-9a-f-]{16,}/i },
  // yuanbao：/chat/na（本地会话）
  { id: "yuanbao", re: /^\/chat\/na/i },
  // 通用：任何 /chat/<id>、/s/<id>、/conversation/<id>
  { id: "generic", re: /^\/(chat|conversation|session|c)\/[A-Za-z0-9_-]{8,}/i },
];

/**
 * 判定页种。
 *
 * @param {object} args
 * @param {string} args.url            - 页面 URL
 * @param {number} args.nonEmptyMessages - 有内容的消息元素数
 * @param {string} [args.platformId]   - 平台 id（用于选更精确的规则）
 * @param {number} [args.totalMessages] - 消息元素总数（命中但可能是空的）
 * @returns {PageKind}
 */
export function assessPageKind({ url, nonEmptyMessages = 0, platformId = null, totalMessages = 0 }) {
  const reasons = [];
  const urlEvidence = [];

  let path = "";
  try {
    path = new URL(url).pathname;
  } catch {
    reasons.push("URL 解析失败");
  }

  // ① URL 证据
  if (path) {
    // 先用平台专属规则（更精确），再用通用规则
    for (const p of SESSION_URL_PATTERNS) {
      if (platformId && p.id !== platformId && p.id !== "generic") continue;
      if (p.re.test(path)) {
        urlEvidence.push(p.id);
      }
    }
  }
  if (urlEvidence.length) {
    reasons.push(`URL 路径 ${path} 命中会话特征（${urlEvidence.join(",")}）`);
  }

  // ② 消息证据
  if (nonEmptyMessages > 0) {
    reasons.push(`页面上有 ${nonEmptyMessages} 个有内容的消息元素`);
  }

  // —— 判定 ——
  if (nonEmptyMessages > 0) {
    // 有消息 ⇒ 一定是会话页（哪怕 URL 还没变）
    return { kind: "session", urlEvidence, nonEmptyMessages, reasons };
  }
  if (urlEvidence.length) {
    // URL 像会话页但没有消息 ⇒ **会话页，但消息还没生成**（新会话）
    // 这仍按 session 处理：会话页上「messageList 命中但全空」是正常的
    // （比如消息容器已渲染、正文还在流式注入的最初几毫秒）。
    reasons.push("URL 像会话页但暂无消息 ⇒ 按会话页处理（消息可能刚创建）");
    return { kind: "session", urlEvidence, nonEmptyMessages, reasons };
  }
  if (totalMessages > 0) {
    // 命中了消息元素但全空 —— 在落地页上是正常的（空容器）
    reasons.push(`落地页上命中 ${totalMessages} 个空容器`);
    return { kind: "landing", urlEvidence, nonEmptyMessages, reasons };
  }

  // 两个证据都没有 ⇒ **不知道**，不许猜
  reasons.push("URL 与消息数都没有会话特征 ⇒ 无法判定");
  return { kind: "unknown", urlEvidence, nonEmptyMessages, reasons };
}

/**
 * 页种对不变量的影响（N53 的核心）。
 *
 * `assessMessageCountModel` 的不变量 1（「命中的元素必须全空」）
 * **只在落地页成立**。会话页上「messageList 命中 N 个有内容的元素」
 * 恰恰是**正确**的 —— 那是真消息气泡。
 *
 * @param {"landing"|"session"|"unknown"} pageKind
 * @returns {{checkNonEmpty: boolean, expectNonEmpty: boolean, note: string}}
 */
export function pageKindInvariants(pageKind) {
  if (pageKind === "landing") {
    return {
      checkNonEmpty: true,
      expectNonEmpty: false,
      note: "落地页：命中的元素必须全空（否则说明选择器命中了界面外壳）",
    };
  }
  if (pageKind === "session") {
    return {
      checkNonEmpty: false,
      expectNonEmpty: true,
      note: "会话页：命中的元素应当有内容（那才是真消息气泡）；全空反而可疑",
    };
  }
  return {
    checkNonEmpty: false,
    expectNonEmpty: false,
    note: "页种未知：不施加任一方向的不变量（不猜）",
  };
}
