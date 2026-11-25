/**
 * 平台上「用户是否已登录」的**页面级**判据（N180）
 *
 * ## 为什么在 content script 里做
 *
 * 用户 2026-11-25 的反馈：扩展「无法独立实现人交互」，因为首次使用时最挡路的
 * 就是登录 —— 而扩展此前**完全不知道**用户登没登录。实测代价很具体：
 *
 *   | 情形 | 表现 |
 *   |---|---|
 *   | 整页是登录页，没有输入框 | 立刻报 `Chat input not found` + 一句通用「如要求先登录请先登录」|
 *   | 登录弹窗盖住输入框（最常见）| **注入成功、点击无效，等满 180 秒** 才报 `SEND_NOT_SUBMITTED` |
 *
 * 第二种就是 chatglm / yuanbao 的真实形态：**页面先把输入框和侧栏骨架渲染出来，
 * 再把登录弹窗盖在上面**。所以「输入框可见」根本不能证明已登录。
 *
 * 不加 `cookies` 权限、不读任何凭据 —— 全部是页面上肉眼可见的东西。
 * 判据移植自 `tests/real-machine/login-verdict.mjs`（那份是 N68/N71/N148 三轮
 * 真机误判踩出来的），这里保留它的核心结论，并按「单次采样」的约束做了收敛。
 *
 * ## 三条判据的优先级（顺序不能换）
 *
 * 1. **URL 还在认证页** —— 最硬，直接判未登录。
 * 2. **可见的登录弹窗容器** —— 比文案稳，因为不依赖措辞，也不怕文案异步插入。
 * 3. **正向信号**（退出登录 / 账号区昵称）—— 用来把「看起来像登录其实不确定」的页面定下来。
 *
 * 最后才看输入框，且只作为**弱正向**：它只能证明「页面渲染到了聊天界面」，
 * 证明不了「这个会话已登录」。
 */

/** 页面正文出现即判「未登录」的提示语。 */
export const LOGIN_HINTS = [
  "请先登录",
  "登录后",
  "扫码登录",
  "微信扫码登录",
  "微信登录",
  "请使用微信扫描",
  "立即登录",
  "登录 / 注册",
  "手机号登录",
  "邮箱登录",
  "未登录",
  "Sign in",
  "Log in",
];

/** 还在认证页的路径特征。各站分隔符不一（sign_in / sign-in / signin / log_in）。 */
export const AUTH_PATH = /sign[_-]?in|log[_-]?in|passport|\/auth|oauth/i;

/** 登录弹窗容器的 class/id 特征。 */
export const LOGIN_CONTAINER = /login|passport|sign[_-]?in|auth|qrcode|qr-code/i;

/** 只有已登录会话才出现的操作。 */
export const LOGOUT_HINTS = ["退出登录", "退出账号", "切换账号", "注销登录"];

/**
 * **页面级**登录入口：整段文本恰好是登录/注册入口，一字不多。
 *
 * 必须整段锚定。放宽成「包含『登录』就算」会把营销 banner
 * （「登录送 100 积分」）误判成未登录 —— 这是 N68 的原现场。
 */
export const LOGIN_CTA_EXACT =
  /^\s*(立即|去|请)?(微信|手机号|邮箱|账号)?(扫码)?登录\s*$|^\s*登录\s*\/\s*注册\s*$/;

/** 弹窗量级的最小尺寸。用来把「登录按钮」和「登录弹窗」分开。 */
const POPUP_MIN_W = 200;
const POPUP_MIN_H = 150;

/**
 * 元素是否真的被人看得见。
 *
 * 不用 `offsetParent`：`position: fixed` 的元素 offsetParent 为 null，
 * 而登录弹窗恰好常是 fixed。
 */
export function isVisible(el) {
  if (!el || typeof el.getBoundingClientRect !== "function") return false;
  const rect = el.getBoundingClientRect();
  if (rect.width < 4 || rect.height < 4) return false;
  // 从**元素自己的文档**取 getComputedStyle，而不是用全局那个。
  // 原因：本模块也会在 jsdom（测试）里跑，那里没有全局 `getComputedStyle`；
  // 用 `typeof getComputedStyle === "function"` 做特性检测会让整段样式检查
  // 被静默跳过 —— 测试会全绿地证明「隐藏的登录弹窗也算登录墙」这个错误结论。
  // 这是本轮实测踩到的（`display:none` 的弹窗仍被判成登录墙）。
  const view = el.ownerDocument && el.ownerDocument.defaultView;
  const style = view && typeof view.getComputedStyle === "function" ? view.getComputedStyle(el) : null;
  if (style) {
    if (style.display === "none" || style.visibility === "hidden") return false;
    // ⚠️ 不能写 `Number(style.opacity) === 0`：空字符串会被转成 0，
    // 于是「没设 opacity」的元素被判成全透明。jsdom 就是返回空串，
    // 本轮实测因此把「有输入框的已登录页」判成了不可见。
    const opacity = style.opacity === "" || style.opacity == null ? 1 : Number(style.opacity);
    if (opacity === 0) return false;
  }
  return true;
}

function flatText(el) {
  if (!el) return "";
  return (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
}

/**
 * 找「可见的登录弹窗」。判定只用容器特征 + 尺寸，不看文案。
 *
 * 尺寸阈值是有意的：登录**按钮**的 class 里也常带 `login`，
 * 但它是 60×28 量级，不是 200×150 的弹窗。
 *
 * @returns {{el: Element, evidence: string}|null}
 */
function findLoginWall(doc) {
  const nodes = doc.querySelectorAll("[class],[id]");
  for (const el of nodes) {
    const tag = `${el.className || ""} ${el.id || ""}`;
    if (!LOGIN_CONTAINER.test(tag)) continue;
    if (!isVisible(el)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < POPUP_MIN_W || rect.height < POPUP_MIN_H) continue;
    return { el, evidence: `容器 ${tag.trim().slice(0, 60)} 可见（${Math.round(rect.width)}×${Math.round(rect.height)}）` };
  }
  return null;
}

/** 找可见的聊天输入框（弱正向信号，只说明页面渲染到了聊天界面）。 */
function findComposer(doc) {
  const candidates = doc.querySelectorAll(
    "textarea, [contenteditable='true'], [role='textbox'], div.ProseMirror",
  );
  for (const el of candidates) {
    if (el.closest("[aria-hidden='true']")) continue;
    if (isVisible(el)) return el;
  }
  return null;
}

/**
 * 采一次登录状态。只读：不点、不改、不发任何请求。
 *
 * @param {Document} [doc]
 * @param {Location} [loc]
 * @returns {{loggedIn: boolean|null, signal: string, evidence: string}}
 *   `loggedIn: null` 表示「判断不了」（页面没加载完 / 不是聊天页），
 *   调用方应当显示「状态未知」而不是猜一个。
 */
export function probeLoginState(doc, loc) {
  const d = doc || (typeof document !== "undefined" ? document : null);
  const l = loc || (typeof location !== "undefined" ? location : null);
  if (!d) return { loggedIn: null, signal: "no-document", evidence: "拿不到 document" };

  // 1 · URL 还在认证页 —— 最硬
  if (l && AUTH_PATH.test(`${l.pathname || ""}${l.search || ""}`)) {
    return { loggedIn: false, signal: "auth-path", evidence: `URL 仍在认证路径：${l.pathname}` };
  }

  // 2 · 可见的登录弹窗 —— 比文案稳（文案常是异步插入的，单次采样采不到）
  const wall = findLoginWall(d);
  if (wall) return { loggedIn: false, signal: "login-wall", evidence: wall.evidence };

  const bodyText = flatText(d.body || d.documentElement).slice(0, 20000);

  // 3a · 正向：有「退出登录」这类只可能出现在已登录会话里的操作
  for (const hint of LOGOUT_HINTS) {
    if (bodyText.includes(hint)) {
      return { loggedIn: true, signal: "logout-affordance", evidence: `页面有「${hint}」` };
    }
  }

  // 3b · 负向：正文出现登录提示语
  for (const hint of LOGIN_HINTS) {
    if (bodyText.includes(hint)) {
      return { loggedIn: false, signal: "login-hint", evidence: `页面出现「${hint}」` };
    }
  }

  // 3c · 负向：某段文字**整段**就是登录入口（防止营销 banner 误判，见 LOGIN_CTA_EXACT）
  if (LOGIN_CTA_EXACT.test(bodyText)) {
    return { loggedIn: false, signal: "login-cta", evidence: "页面正文整段是登录入口" };
  }

  // 4 · 弱正向：能看到聊天输入框。
  //     ⚠️ 这一条**单独不足以**判已登录（登录弹窗盖住时输入框照样在），
  //     但走到这里说明前面所有负向判据都没命中，可以认为会话可用。
  const composer = findComposer(d);
  if (composer) {
    return { loggedIn: true, signal: "composer", evidence: "输入框可见且无登录墙" };
  }

  return { loggedIn: null, signal: "unknown", evidence: "既没找到登录墙，也没找到输入框" };
}
