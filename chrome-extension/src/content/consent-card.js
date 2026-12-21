/**
 * 会话内「同意卡片」处理（2026-12-21，Duck.ai 定位卡片实测）。
 *
 * ## 为什么需要它
 *
 * Duck.ai 在匿名会话里问本地问题时，会在**会话流中间**插一张卡片：
 *
 *   使用大致位置以获取更精准的搜索结果？
 *   [使用定位] [请勿使用]
 *
 * 实测（`ux-batch2-2026-12-21/logs/card-unanswered.json`）：没有人点它时，
 * 回复 45 秒以上仍停在「Duck.ai 说在继续之前......」，不会继续生成。
 * 这不是遮挡浮层（不盖住输入框、没有 fixed/z-index），`overlay-watch.js`
 * 的 `findBlockingOverlay` 认不出它，所以等待循环只能等到超时。
 *
 * ## 边界（重要）
 *
 * 扩展**只允许点「拒绝」类按钮**（「请勿使用」/「Don't Use」）：
 *   - 绝不点「使用定位」这类授权按钮（那等于替用户同意共享位置）；
 *   - 绝不点登录 / 注册 / 授权 / 付费 / 订阅类按钮；
 *   - 标题或按钮文案对不上、缺少拒绝按钮、按钮被禁用 ⇒ **不点**，只回报状态；
 *   - 「看起来像位置提示但不完全匹配」的卡片 ⇒ 标记 uncertain，不点。
 *
 * ## 为什么按文案匹配而不是按类名/结构
 *
 * 实测卡片类名都是构建哈希（`qr7Zqcu8guPsmoMr8ekY`、`PIl_2qwRFht0bXLALf7s`），
 * 下次构建就会变；标题与按钮文案是站点 locale 里的稳定字符串。
 */

/** 卡片标题（中文 / 英文 locale，实测值）。 */
export const LOCATION_CONSENT_TITLES = [
  "使用大致位置以获取更精准的搜索结果？",
  "Use your approximate location for more accurate results?",
];

/** 只允许点击的拒绝按钮文案（精确匹配，忽略大小写与空白）。 */
export const DECLINE_BUTTON_LABELS = [
  "请勿使用",
  "Don't Use",
  "Don’t Use",
  "Do not use",
];

/** 仅用于识别「卡片上有授权按钮」，**绝不点击**。 */
export const APPROVE_BUTTON_LABELS = ["使用定位", "Use Location"];

/** 模块级去重：同一个按钮元素只点一次（等待循环每 500ms 调一次）。 */
const clickedButtons = new WeakSet();

function normalize(value) {
  return String(value ?? "")
    .replace(/[\u00a0\s]+/g, " ")
    .trim()
    .replace(/[’‘]/g, "'");
}

function labelKey(value) {
  return normalize(value).toLowerCase();
}

function matchesTitle(text) {
  const key = labelKey(text);
  return LOCATION_CONSENT_TITLES.some((title) => labelKey(title) === key);
}

function buttonLabel(btn) {
  const aria = btn.getAttribute?.("aria-label");
  if (aria && normalize(aria)) return normalize(aria);
  return normalize(btn.textContent);
}

function isDeclineButton(btn) {
  const key = labelKey(buttonLabel(btn));
  return DECLINE_BUTTON_LABELS.some((label) => labelKey(label) === key);
}

function isApproveButton(btn) {
  const key = labelKey(buttonLabel(btn));
  return APPROVE_BUTTON_LABELS.some((label) => labelKey(label) === key);
}

function buttonsIn(container) {
  return [...(container?.querySelectorAll?.("button, [role='button']") || [])];
}

/**
 * 找一个「标题元素」——文本完全等于已知标题的最内层元素。
 *
 * @param {Document} doc
 * @returns {Element|null}
 */
function findTitleElement(doc) {
  if (!doc?.querySelectorAll) return null;
  const candidates = doc.querySelectorAll(
    "p, h1, h2, h3, h4, h5, h6, span, div, label, strong",
  );
  let best = null;
  for (const el of candidates) {
    const text = normalize(el.textContent);
    if (!matchesTitle(text)) continue;
    // 选最深的（子元素也匹配时不要选外层容器）
    if (!best || best.contains(el)) best = el;
  }
  return best;
}

/**
 * 在标题附近找卡片容器（含至少一个已知授权/拒绝按钮）。
 *
 * @param {Element} titleEl
 * @returns {Element|null}
 */
function findCardContainer(titleEl) {
  let node = titleEl;
  for (let depth = 0; depth < 8 && node; depth += 1) {
    const btns = buttonsIn(node);
    if (btns.some((b) => isDeclineButton(b) || isApproveButton(b))) return node;
    node = node.parentElement;
  }
  return null;
}

/**
 * 找「像位置提示但标题不完全匹配」的卡片（只记录、不点击）。
 *
 * @param {Document} doc
 * @returns {{title: string, buttons: string[]}|null}
 */
function findUncertainPrompt(doc) {
  if (!doc?.querySelectorAll) return null;
  // 既认明确的位置措辞，也认「允许/使用/共享 + 位置」的询问式卡片；
  // 命中只记录、不点击（避免把设置页里普通的 Location 标签也当卡片点掉）。
  const pattern =
    /(大致位置|精确位置|位置信息|approximate location|accurate location|precise location|(允许|访问|使用|共享).{0,8}位置|位置.{0,8}(允许|访问|使用|共享)|(allow|access|use|share).{0,16}location|location.{0,16}(allow|access|use|share))/i;
  const candidates = doc.querySelectorAll("div, section, p, dialog, form");
  let best = null;
  for (const el of candidates) {
    const text = normalize(el.textContent);
    if (!text || text.length > 200 || !pattern.test(text)) continue;
    if (matchesTitle(text)) continue;
    const btns = buttonsIn(el);
    if (!btns.length) continue;
    // 选包含按钮的最小容器
    if (!best || normalize(el.textContent).length < normalize(best.textContent).length) {
      best = el;
    }
  }
  if (!best) return null;
  return {
    title: normalize(best.textContent).slice(0, 120),
    buttons: buttonsIn(best)
      .map((b) => buttonLabel(b))
      .filter(Boolean)
      .slice(0, 4),
  };
}

/**
 * 定位并（在安全前提下）点击 Duck.ai 的位置同意卡片里的拒绝按钮。
 *
 * @param {Document} [doc]
 * @returns {{
 *   status: "declined"|"already_clicked"|"no_decline_button"|"decline_disabled"|"click_failed"|"uncertain"|"none",
 *   title?: string,
 *   button?: string,
 *   approvePresent?: boolean,
 *   buttons?: string[],
 *   reason?: string,
 * }}
 */
export function declineLocationConsentCard(doc = typeof document !== "undefined" ? document : null) {
  if (!doc) return { status: "none" };

  const titleEl = findTitleElement(doc);
  if (!titleEl) {
    const uncertain = findUncertainPrompt(doc);
    if (uncertain) {
      return {
        status: "uncertain",
        title: uncertain.title,
        buttons: uncertain.buttons,
        reason: "疑似位置提示卡片，但标题与已知同意卡片不匹配 —— 不自动点击",
      };
    }
    return { status: "none" };
  }

  const title = normalize(titleEl.textContent);
  const card = findCardContainer(titleEl);
  if (!card) {
    return {
      status: "no_decline_button",
      title,
      approvePresent: false,
      buttons: [],
      reason: "找到同意卡片标题，但附近没有已知按钮 —— 不自动点击",
    };
  }

  const btns = buttonsIn(card);
  const declineBtn = btns.find((b) => isDeclineButton(b)) || null;
  const approvePresent = btns.some((b) => isApproveButton(b));
  const buttons = btns.map((b) => buttonLabel(b)).filter(Boolean).slice(0, 6);

  if (!declineBtn) {
    return {
      status: "no_decline_button",
      title,
      approvePresent,
      buttons,
      reason: "同意卡片缺少「拒绝」按钮 —— 不自动点击",
    };
  }

  const buttonText = buttonLabel(declineBtn);
  if (declineBtn.disabled === true || declineBtn.getAttribute?.("aria-disabled") === "true") {
    return {
      status: "decline_disabled",
      title,
      button: buttonText,
      approvePresent,
      buttons,
      reason: "拒绝按钮处于禁用状态 —— 不自动点击",
    };
  }

  if (clickedButtons.has(declineBtn)) {
    return { status: "already_clicked", title, button: buttonText, approvePresent, buttons };
  }

  try {
    clickedButtons.add(declineBtn);
    declineBtn.click();
    return { status: "declined", title, button: buttonText, approvePresent, buttons };
  } catch (error) {
    return {
      status: "click_failed",
      title,
      button: buttonText,
      approvePresent,
      buttons,
      reason: String(error?.message || error),
    };
  }
}
