/**
 * **「站点生成卡住」检测器**
 *
 * ## 它解决什么
 *
 * ⚠️ 2026-11-21 实测（stepfun）：消息**确实发出去了**（输入框已清空、
 *   `StartStudioWorkspaceRun` 返回 200、SSE 连上了），
 *   但站点页面显示 **「正在准备资源」**（`div.studio-paper.absolute.inset-0` 遮罩），
 *   而且**这个状态 32 秒不变、180 秒也不变** ⇒ **站点服务端挂住了**。
 *
 * ⇒ 而我们超时后的错误消息写的是
 *   「消息数停在 0 且输入框里仍留着原文 —— 没有发出去」
 *   ⇒ **完全不准确** ⇒ 会让人以为链路坏了 ⇒ **去查错方向**。
 *
 * ⇒ 而且这类失败**不该重发**（重发仍是同样的挂住，还烧额度、留重复提问）。
 *
 * ## 它与 `page-reject-detector.js` 的分工
 *
 * | | page-reject | **本模块** |
 * |---|---|---|
 * | 认的是 | **服务端拒答**（"服务出错啦"、"优先队列"） | **生成卡住**（"正在准备资源"、"运行中…"） |
 * | 后果 | 别重试、别重登 | 别重试、等站点恢复 |
 *
 * ## 判据
 *
 * **文本特征**（页面上的可见文案）+ **可选的容器类名特征**，两者都命中才算。
 *
 * ⚠️ 只用**文本**会很脆（AI 正文里完全可能出现"正在准备"这种词）⇒
 *   所以必须**限定在「不是回复正文」的元素里**（与 page-reject 同一套思路：
 *   排除回复容器）。
 *
 * ## 保守原则
 *
 * 「不知道」就返回 `null`（= 没检测到）⇒ **绝不**据此下「站点挂了」的结论，
 * 只用它把「超时」这条消息**改写得更准确**。
 */

/**
 * 站点「还在准备/生成中」的文案特征。
 *
 * ⚠️ 选取原则：**必须**是「站点对用户说的状态播报」，不是普通词汇。
 * - 「正在准备资源」—— stepfun 真机实证（2026-11-21）
 * - 「运行中…」—— stepfun 真机实证（同一轮）
 * - 「生成中」/「思考中」/「正在生成」—— 常见 AI 站点状态条
 * - 「正在思考」/「正在思考…」—— 同上
 *
 * ⚠️ **不含**「处理中」「加载中」这类太泛的词（页面任何角落都可能出现）。
 */
export const GENERATION_STUCK_TEXTS = [
  "正在准备资源",
  "运行中…",
  "运行中...",
  "生成中",
  "正在生成",
  "思考中",
  "正在思考",
];

/**
 * 「站点正在准备」的容器类名特征（可选的加强证据）。
 *
 * ⚠️ stepfun 真机实证：`div.studio-paper.absolute.inset-0`（一个全屏遮罩）
 * ⚠️ 这些类名**可能**是站点私有的 ⇒ 只作**加强**用，不作**唯一**判据。
 */
export const GENERATION_STUCK_CONTAINER_CLASSES = [
  "studio-paper",
];

/**
 * 是否这个元素在**回复正文容器**里。
 *
 * ⚠️ 同 `page-reject-detector.js` 的思路：AI 自己写的正文里完全可能出现
 * 「正在生成」这种词 ⇒ 必须在「回复容器」外才认。
 *
 * @param {Element} el
 * @param {Document} doc
 * @returns {boolean}
 */
function isInsideReplyArea(el, doc) {
  if (!el) return false;
  const REPLY_AREA = [
    "[class*='answer']",
    "[class*='markdown']",
    "[class*='message-content']",
    ".hyc-content-md-done",
    ".answer-content-wrap",
    ".conversation-item",
    ".chat-message",
  ];
  for (const sel of REPLY_AREA) {
    let hit = null;
    try {
      hit = el.closest?.(sel);
    } catch {
      hit = null;
    }
    if (hit) return true;
  }
  return false;
}

/**
 * 检测页面上有没有「站点还在准备/生成中」的信号。
 *
 * @param {Document} [doc]
 * @returns {{text: string, containerClass: string|null}|null}
 *   `null` = 没检测到（**不是**「站点正常」——只是「没证据」）
 */
export function findGenerationStuckSignal(doc = typeof document !== "undefined" ? document : null) {
  if (!doc) return null;

  // ── ① 文本特征 ────────────────────────────────────────────────
  const walker = doc.createTreeWalker?.(doc.body ?? doc, 4 /* NodeFilter.SHOW_TEXT */);
  let node = null;
  let scanned = 0;
  while ((node = walker?.nextNode()) && scanned < 40000) {
    scanned += 1;
    const raw = (node.nodeValue || "").trim();
    if (!raw || raw.length > 40) continue;
    for (const t of GENERATION_STUCK_TEXTS) {
      if (!raw.includes(t)) continue;
      const parent = node.parentElement;
      if (!parent) continue;
      // ★ 必须在「回复正文容器」**外**
      if (isInsideReplyArea(parent, doc)) continue;
      // ★ 必须是**可见**的
      //
      // ⚠️ jsdom **不算样式表**（`display:none` 的 class 不生效）⇒ 判据不能只靠
      //   `getComputedStyle` ⇒ 必须**也看 inline style**（`style="display:none"`）。
      //   （真机上两者都生效；jsdom 只有 inline 生效。）
      const cs = doc.defaultView?.getComputedStyle?.(parent);
      if (cs && (cs.display === "none" || cs.visibility === "hidden")) continue;
      if (cs && cs.opacity !== "" && cs.opacity !== undefined && Number(cs.opacity) === 0) continue;
      // ⚠️ inline style 可能挂在**祖先**上（文本节点的父元素常常是 `<span>`，没有 style）
      // ⇒ 往上查几层
      let hidden = false;
      let hp = parent;
      for (let i = 0; i < 5 && hp && !hidden; i += 1, hp = hp.parentElement) {
        const inline = hp.getAttribute?.("style") || "";
        if (/display\s*:\s*none/i.test(inline)) hidden = true;
        else if (/visibility\s*:\s*hidden/i.test(inline)) hidden = true;
        else if (/opacity\s*:\s*0(?:\D|$)/i.test(inline)) hidden = true;
      }
      if (hidden) continue;
      // 找带特征的容器（往上找几层）
      let containerClass = null;
      let p = parent;
      for (let i = 0; i < 6 && p; i += 1, p = p.parentElement) {
        const cls = typeof p.className === "string" ? p.className : "";
        if (GENERATION_STUCK_CONTAINER_CLASSES.some((c) => cls.includes(c))) {
          containerClass = cls.slice(0, 120);
          break;
        }
      }
      return { text: raw.slice(0, 60), containerClass };
    }
  }

  // ── ② 容器类名特征（加强证据，无文本时也能认）────────────────────
  for (const c of GENERATION_STUCK_CONTAINER_CLASSES) {
    const els = doc.querySelectorAll?.(`.${c}`) ?? [];
    for (const el of els) {
      const cs = doc.defaultView?.getComputedStyle?.(el);
      if (cs && (cs.display === "none" || cs.visibility === "hidden")) continue;
      const text = (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 60);
      if (text) return { text, containerClass: String(el.className).slice(0, 120) };
    }
  }

  return null;
}
