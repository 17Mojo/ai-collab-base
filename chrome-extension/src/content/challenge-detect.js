/**
 * 人机验证 / 登录墙检测（2026-12-18 能力边界实测阻塞缺陷）
 *
 * ## 缺陷现场
 *
 * 2026-12-18 匿名 Duck.ai 走查时页面弹出人机验证：
 *   - 扩展没有任何检测，等待循环照旧每 500ms 轮询；
 *   - popup 停在「执行中…」直到默认 180 秒超时（还会续等）；
 *   - 回执只说「Response timeout」，看不出是验证码还是登录墙；
 *   - 界面没有取消入口。
 *
 * ## 本模块只回答两个问题
 *
 * 1. 页面上是不是出现了**人机验证 / 验证码挑战**？
 * 2. 页面上是不是**要求登录**（登录墙 / 登录页 / 登录弹窗）？
 *
 * 命中就返回一个带 `kind` / `code` / `message` / `evidence` 的结果：
 *   - `kind: "challenge"` → 验证码 / 人机验证；
 *   - `kind: "login"` → 需要登录。
 *
 * ## 绝不误伤「正常 AI 回复里提到这些词」
 *
 * AI 回复里完全可能出现「请先登录」「验证码」「人机验证」这些字。
 * 所以**所有文案判据都要求命中元素不在对话/回复容器里**：
 *   - 通用容器：`[data-testid*="message"]`、`[class*="markdown"]`、
 *     `[class*="prose"]`、`[role="log"]`、`article` 等；
 *   - 平台专属容器：调用方从 `adapter.SELECTORS` 传入
 *     （`messageList` / `messageContent` / `userMessageList`）。
 *
 * 另外，文案判据只在**挑战/登录界面**（对话框、表单、浮层、登录容器）里
 * 检查，不会扫全页正文乱猜——避免把页脚或营销文案里的「登录」当登录墙。
 *
 * 本模块**只读**：不点按钮、不填输入框、不绕过验证、不读任何凭据。
 */

import { AUTH_PATH, LOGIN_CONTAINER, isVisible } from "./login-probe.js";
import {
  CHALLENGE_REQUIRED_CODE,
  LOGIN_REQUIRED_CODE,
} from "../utils/retry-policy.js";

export { CHALLENGE_REQUIRED_CODE, LOGIN_REQUIRED_CODE };

/**
 * 对话/回复容器的通用特征（命中即视为「这是 AI/用户的对话内容」）。
 *
 * ⚠️ 不要放宽成 `[class*="message"]`：那会把挑战弹窗里的
 *    `challenge-message` 也排除掉，导致漏检。
 */
const CONVERSATION_SELECTORS = [
  "[data-testid*='message']",
  "[data-message-author-role]",
  "[data-testid*='conversation']",
  "[class*='message-list']",
  "[class*='chat-message']",
  "[class*='assistant-message']",
  "[class*='user-message']",
  "[class*='markdown']",
  "[class*='prose']",
  "[role='log']",
  "article",
];

/**
 * 已知验证码/人机验证组件的 DOM 特征（强信号：命中且可见即判挑战）。
 *
 * 用属性选择器直接找，避免遍历全页再逐个正则匹配。
 */
const CHALLENGE_WIDGET_SELECTOR = [
  "iframe[src*='recaptcha' i]",
  "iframe[src*='hcaptcha' i]",
  "iframe[src*='turnstile' i]",
  "iframe[src*='challenges.cloudflare.com' i]",
  "iframe[src*='arkoselabs' i]",
  "iframe[src*='funcaptcha' i]",
  "iframe[src*='geetest' i]",
  "iframe[title*='captcha' i]",
  "iframe[title*='challenge' i]",
  "[class*='recaptcha' i]",
  "[id*='recaptcha' i]",
  "[class*='hcaptcha' i]",
  "[id*='hcaptcha' i]",
  "[class*='turnstile' i]",
  "[id*='turnstile' i]",
  "[class*='geetest' i]",
  "[id*='geetest' i]",
  "[class*='captcha' i]",
  "[id*='captcha' i]",
  "[class*='cf-challenge' i]",
  "[id*='cf-challenge' i]",
  "[class*='slider-verify' i]",
  "[class*='verify-slider' i]",
  "[class*='human-verification' i]",
  "[class*='challenge-container' i]",
  "[class*='challenge-form' i]",
  "form[action*='challenge' i]",
  "input[name*='captcha' i]",
  "input[id*='captcha' i]",
  "input[placeholder*='验证码']",
  "input[placeholder*='captcha' i]",
].join(",");

/**
 * 挑战/登录界面可能出现的容器（对话框、浮层、表单、验证容器）。
 *
 * 文案判据只在这些容器里跑；对话容器一律排除。
 */
const INTERACTION_SURFACE_SELECTOR = [
  "[role='dialog']",
  "[aria-modal='true']",
  "dialog[open]",
  "form",
  "[class*='modal']",
  "[class*='dialog']",
  "[class*='overlay']",
  "[class*='challenge']",
  "[class*='captcha']",
  "[class*='verify' i]",
  "[class*='verification' i]",
  "[id*='challenge']",
  "[id*='captcha']",
  "[class*='login']",
  "[id*='login']",
  "[class*='signin' i]",
  "[class*='sign-in' i]",
  "[class*='passport']",
  "[class*='auth' i]",
].join(",");

const CHALLENGE_TEXT_RES = [
  /(请|需要|须|先).{0,6}(完成|通过|进行).{0,8}(人机验证|安全验证|身份验证|验证码|滑块验证|行为验证|图形验证)/,
  /(请完成|请先完成).{0,4}(安全|人机)?验证/,
  /(人机验证|滑块验证|行为验证|图形验证|验证码挑战|安全验证挑战)/,
  /(拖动|滑动|点击).{0,8}(滑块|拼图|完成验证|进行验证)/,
  /按住滑块/,
  /访问验证/,
  /verify\s+(that\s+)?you\s+are\s+(a\s+)?human/i,
  /are\s+you\s+(a\s+)?robot|i'?m\s+not\s+a\s+robot|not\s+a\s+robot/i,
  /complete\s+(the\s+)?(captcha|security\s+check|verification)/i,
  /solve\s+(the\s+)?captcha/i,
  /human\s+verification|security\s+check/i,
  /checking\s+(if\s+the\s+site\s+connection\s+is\s+secure|your\s+browser)/i,
  /just\s+a\s+moment\.\.\./i,
];

const LOGIN_PROMPT_RES = [
  /请先登录|请登录后|登录后继续|登录后即可|登录后使用|登录后查看|需要登录|请重新登录|登录已过期|登录失效|登录以继续|登录后可/,
  /扫码登录|微信扫码登录|手机号登录|邮箱登录/,
  /sign\s+in\s+to\s+continue|log\s+in\s+to\s+continue|please\s+(sign|log)\s+in/i,
  /session\s+(has\s+)?expired|登录状态已失效|会话已失效/i,
];

/** 拿 location（jsdom / 内容脚本都可能拿不到 defaultView） */
function resolveLocation(doc, loc) {
  if (loc && typeof loc === "object") return loc;
  try {
    if (doc?.defaultView?.location) return doc.defaultView.location;
  } catch {
    /* 跨源访问等拿不到就算了 */
  }
  return typeof location !== "undefined" ? location : null;
}

/**
 * 元素是否在对话/回复内容里。
 *
 * @param {Element} el
 * @param {string[]} extraSelectors - 平台专属的消息/回复选择器
 * @returns {boolean}
 */
function isInsideConversation(el, extraSelectors = []) {
  for (const sel of [...CONVERSATION_SELECTORS, ...extraSelectors]) {
    if (!sel || typeof sel !== "string") continue;
    try {
      if (el.closest(sel)) return true;
    } catch {
      // 个别复杂选择器（含 `+`/`>`）在旧环境可能不支持 closest，跳过即可
    }
  }
  return false;
}

/** 可读的元素描述（不含用户数据：只留标签、类名/ID 片段） */
function describeEl(el) {
  const tag = (el?.tagName || "").toLowerCase();
  const id = el?.id ? `#${String(el.id).slice(0, 40)}` : "";
  let cls = "";
  if (typeof el?.className === "string" && el.className.trim()) {
    cls = `.${el.className.trim().split(/\s+/).slice(0, 2).join(".").slice(0, 60)}`;
  }
  const src = el?.getAttribute?.("src");
  const srcHint =
    src && /recaptcha|hcaptcha|turnstile|geetest|challenge|captcha|arkose/i.test(src)
      ? `[src~${src.slice(0, 60)}]`
      : "";
  return `${tag}${id}${cls}${srcHint}`;
}

/**
 * 找可见的验证码/人机验证组件。
 *
 * @param {Document} doc
 * @param {string[]} extraSelectors
 * @returns {{el: Element, evidence: string}|null}
 */
function findChallengeWidget(doc, extraSelectors) {
  let nodes;
  try {
    nodes = doc.querySelectorAll(CHALLENGE_WIDGET_SELECTOR);
  } catch {
    return null;
  }
  for (const el of nodes) {
    if (isInsideConversation(el, extraSelectors)) continue;
    if (!isVisible(el)) continue;
    const classAndId = `${typeof el.className === "string" ? el.className : ""} ${el.id || ""}`;
    // reCAPTCHA v3 的常驻角标不是挑战，正常页面也会挂一个；一律不当挑战。
    // 注意角标里的 iframe 自身 class 可能是空的，要连祖先一起看。
    let badgeAncestor = null;
    try {
      badgeAncestor = el.closest?.(
        ".grecaptcha-badge, [class*='grecaptcha-badge'], [class*='recaptcha-badge'], [class*='captcha-badge']",
      );
    } catch {
      badgeAncestor = null;
    }
    if (/grecaptcha-badge|recaptcha-badge/i.test(classAndId) || badgeAncestor) continue;
    return {
      el,
      evidence: `验证组件 ${describeEl(el)} 可见`,
    };
  }
  return null;
}

/**
 * 在挑战/登录界面容器里按文案判挑战。
 *
 * @param {Document} doc
 * @param {string[]} extraSelectors
 * @returns {{el: Element, evidence: string}|null}
 */
function findChallengeByText(doc, extraSelectors) {
  let surfaces;
  try {
    surfaces = doc.querySelectorAll(INTERACTION_SURFACE_SELECTOR);
  } catch {
    surfaces = [];
  }
  for (const el of surfaces) {
    if (isInsideConversation(el, extraSelectors)) continue;
    if (!isVisible(el)) continue;
    const text = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
    if (!text || text.length > 2000) continue;
    for (const re of CHALLENGE_TEXT_RES) {
      const m = text.match(re);
      if (m) {
        return {
          el,
          evidence: `挑战界面 ${describeEl(el)} 文案含「${m[0].slice(0, 40)}」`,
        };
      }
    }
  }
  return null;
}

/**
 * 元素自身或祖先是否被 CSS 隐藏（不依赖布局，jsdom 也能判）。
 */
function isHiddenByStyle(el) {
  let node = el;
  while (node && node.nodeType === 1) {
    const view = node.ownerDocument?.defaultView;
    const st = view && typeof view.getComputedStyle === "function" ? view.getComputedStyle(node) : null;
    if (st) {
      if (st.display === "none" || st.visibility === "hidden") return true;
      const op = st.opacity === "" || st.opacity == null ? 1 : Number(st.opacity);
      if (op === 0) return true;
    }
    node = node.parentElement;
  }
  return false;
}

/**
 * 取「对话/回复内容之外」且可见的正文（整页挑战 fallback 用）。
 *
 * 正常 AI 回复里可能写着「请完成安全验证」——整页 fallback 若直接读
 * body 全文，就会把回复或隐藏节点当成挑战。这里按文本节点遍历，
 * 跳过消息/回复容器与被 CSS 隐藏的节点（只在没有可见输入框时才会走到）。
 */
function textOutsideConversation(doc, extraSelectors = []) {
  const body = doc.body;
  if (!body) return "";
  const ignoredTags = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "OPTION", "TEMPLATE"]);
  const parts = [];
  let walker;
  try {
    walker = doc.createTreeWalker(body, 4); // NodeFilter.SHOW_TEXT = 4
  } catch {
    return "";
  }
  let node;
  while ((node = walker.nextNode())) {
    const parent = node.parentElement;
    if (!parent) continue;
    if (ignoredTags.has(parent.tagName)) continue;
    if (isInsideConversation(parent, extraSelectors)) continue;
    if (isHiddenByStyle(parent)) continue;
    const text = (node.nodeValue || "").replace(/\s+/g, " ").trim();
    if (text) parts.push(text);
  }
  return parts.join(" ").trim();
}

/** 页面上是否还有可见的聊天输入框 */
function hasVisibleComposer(doc, options = {}) {
  const selectors = [
    ...(Array.isArray(options.composerSelectors) ? options.composerSelectors : []),
    "textarea",
    "[contenteditable='true']",
    "[role='textbox']",
    "div.ProseMirror",
  ];
  for (const sel of selectors) {
    if (!sel || typeof sel !== "string") continue;
    let nodes;
    try {
      nodes = doc.querySelectorAll(sel);
    } catch {
      continue;
    }
    for (const el of nodes) {
      if (isInsideConversation(el, options.excludeSelectors || [])) continue;
      if (isVisible(el)) return true;
    }
  }
  return false;
}

/**
 * 找登录要求（登录墙 / 登录页 / 登录弹窗）。
 *
 * 顺序：URL 认证路径 → 可见登录容器 → 登录提示文案 → 无输入框的登录页。
 *
 * @param {Document} doc
 * @param {Location|null} loc
 * @param {string[]} extraSelectors
 * @param {object} options
 * @returns {{kind: string, code: string, message: string, evidence: string}|null}
 */
function findLoginBlocker(doc, loc, extraSelectors, options) {
  const path = `${loc?.pathname || ""}${loc?.search || ""}`;
  if (loc && AUTH_PATH.test(path)) {
    return {
      kind: "login",
      code: LOGIN_REQUIRED_CODE,
      message: "页面要求登录，已停止本次执行",
      evidence: `URL 仍在认证路径：${String(loc.pathname || "").slice(0, 80)}`,
    };
  }

  // 可见的登录容器（尺寸阈值与 login-probe 一致：登录按钮不是登录弹窗）
  let containerNodes = [];
  try {
    containerNodes = doc.querySelectorAll(
      "[class*='login' i],[id*='login' i],[class*='passport' i],[id*='passport' i]," +
        "[class*='signin' i],[id*='signin' i],[class*='sign-in' i],[id*='sign-in' i]," +
        "[class*='qrcode' i],[id*='qrcode' i],[class*='qr-code' i],[id*='qr-code' i]," +
        "[class*='auth' i],[id*='auth' i]",
    );
  } catch {
    containerNodes = [];
  }
  for (const el of containerNodes) {
    const tag = `${typeof el.className === "string" ? el.className : ""} ${el.id || ""}`;
    if (!LOGIN_CONTAINER.test(tag)) continue;
    if (isInsideConversation(el, extraSelectors)) continue;
    if (!isVisible(el)) continue;
    const rect = el.getBoundingClientRect?.() || { width: 0, height: 0 };
    if (rect.width < 200 || rect.height < 150) continue;
    return {
      kind: "login",
      code: LOGIN_REQUIRED_CODE,
      message: "页面要求登录，已停止本次执行",
      evidence: `登录容器 ${describeEl(el)} 可见（${Math.round(rect.width)}×${Math.round(rect.height)}）`,
    };
  }

  // 登录提示文案：只在界面容器里查，且排除对话/回复
  let surfaces = [];
  try {
    surfaces = doc.querySelectorAll(INTERACTION_SURFACE_SELECTOR);
  } catch {
    surfaces = [];
  }
  for (const el of surfaces) {
    if (isInsideConversation(el, extraSelectors)) continue;
    if (!isVisible(el)) continue;
    const text = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
    if (!text || text.length > 2000) continue;
    for (const re of LOGIN_PROMPT_RES) {
      const m = text.match(re);
      if (m) {
        return {
          kind: "login",
          code: LOGIN_REQUIRED_CODE,
          message: "页面要求登录，已停止本次执行",
          evidence: `登录界面 ${describeEl(el)} 文案含「${m[0].slice(0, 40)}」`,
        };
      }
    }
  }

  // 整页变成登录页：没有可见输入框 + 可见密码框/登录容器
  if (!hasVisibleComposer(doc, options)) {
    let passwordInput = null;
    try {
      passwordInput = [...doc.querySelectorAll("input[type='password']")].find((el) => isVisible(el));
    } catch {
      passwordInput = null;
    }
    if (passwordInput) {
      return {
        kind: "login",
        code: LOGIN_REQUIRED_CODE,
        message: "页面要求登录，已停止本次执行",
        evidence: `页面上没有可见输入框，且有登录密码框 ${describeEl(passwordInput)}`,
      };
    }
  }

  return null;
}

/**
 * 检测当前页面是否被人机验证 / 登录要求挡住。
 *
 * @param {Document} [doc]
 * @param {Location|null} [loc]
 * @param {object} [options]
 * @param {string[]} [options.excludeSelectors] - 平台的消息/回复选择器（避免把 AI 回复当提示）
 * @param {string[]} [options.composerSelectors] - 平台的输入框选择器
 * @returns {{kind: "challenge"|"login", code: string, message: string, evidence: string}|null}
 */
export function detectInteractionBlocker(doc, loc, options = {}) {
  const d = doc || (typeof document !== "undefined" ? document : null);
  if (!d) return null;
  const l = resolveLocation(d, loc);
  const excludeSelectors = Array.isArray(options.excludeSelectors)
    ? options.excludeSelectors.filter((s) => typeof s === "string" && s.trim())
    : [];
  const resolvedOptions = { ...options, excludeSelectors };

  // 1 · 登录要求优先：登录表单里也常出现「验证码」字样，先判登录才不混淆
  const login = findLoginBlocker(d, l, excludeSelectors, resolvedOptions);
  if (login) return login;

  // 2 · 人机验证 / 验证码挑战组件（强信号）
  const widget = findChallengeWidget(d, excludeSelectors);
  if (widget) {
    return {
      kind: "challenge",
      code: CHALLENGE_REQUIRED_CODE,
      message: "页面出现人机验证/验证码挑战，已停止本次执行",
      evidence: widget.evidence,
    };
  }

  // 3 · 挑战界面文案（对话框/浮层/表单里）
  const byText = findChallengeByText(d, excludeSelectors);
  if (byText) {
    return {
      kind: "challenge",
      code: CHALLENGE_REQUIRED_CODE,
      message: "页面出现人机验证/验证码挑战，已停止本次执行",
      evidence: byText.evidence,
    };
  }

  // 4 · 整页挑战（例如 Cloudflare 验证页）：没有输入框 + 正文是挑战文案
  if (!hasVisibleComposer(d, resolvedOptions)) {
    const bodyText = textOutsideConversation(d, excludeSelectors);
    if (bodyText && bodyText.length <= 4000) {
      for (const re of CHALLENGE_TEXT_RES) {
        const m = bodyText.match(re);
        if (m) {
          return {
            kind: "challenge",
            code: CHALLENGE_REQUIRED_CODE,
            message: "页面出现人机验证/验证码挑战，已停止本次执行",
            evidence: `整页挑战文案含「${m[0].slice(0, 40)}」`,
          };
        }
      }
    }
  }

  return null;
}
