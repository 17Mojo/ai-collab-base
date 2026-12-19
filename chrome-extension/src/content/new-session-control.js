/**
 * 「新对话」入口的定位 / 点击 / 会话重置判定。
 *
 * ## 为什么单独成模块
 *
 * 这段逻辑原先内联在 content-script.js 里：它是 ES module、直接摸全局
 * `document`，没法在 node:test 里跑，于是**只能靠真机**判断它对不对——
 * 而真机每站要 4–7 分钟，且站点改一次 DOM 就要重跑一遍。
 * 抽出来之后把 `document` / `findVisibleElement` / `isElementRendered` /
 * `findElements` 作为依赖注入，jsdom 里就能把 5 个活跃站的真实结构
 * 各自摆一遍，变异锚也终于能咬到**行为**而不是源码长相。
 *
 * 本模块是纯 DOM 逻辑：不发送任何消息、不点发送按钮、不碰验证码。
 * 由 content-script.js 的 `NEW_SESSION` 分支调用。
 */

import { getSessionCapability } from "../platforms/session-capabilities.js";

/** 「新对话」入口的文案候选。站点改文案就失效，所以另有选择器与语义属性两层兜底。 */
export const NEW_SESSION_TEXTS = [
  "新对话",
  "新建对话",
  "新的对话",
  "开始新对话",
  "新建聊天",
  "新建会话", // Kimi 的 `a.logo[aria-label="新建会话"]`，2026-11-11 只读探测实证
  "新会话",
  "New chat",
  "New Chat",
  // 2026-11-11 / 11-12 两份只读探针（deepseek-ab-diagnostic / longcat）都实证：
  // 两站真入口用的是「开启新对话」。只加**文案**，不碰下面的标签选择器表——
  // 两站真入口都是裸 span，一旦把 span / div 放宽进公共兜底，longcat 历史会话
  // 列表里的 div.conv-title「新对话」就会被当成入口误点（静默切回旧会话）。
  "开启新对话",
];

/**
 * 找「新对话」控件时要看的标签。
 * 不止 `button`：chatglm 是 `div.new-session`、文心是
 * `div.new-dialog-container-plain`，按标签找在两站上恒 0 命中。
 */
export const NEW_SESSION_CONTROL_SELECTOR = [
  "button",
  '[role="button"]',
  "a",
  '[class*="new-session"]',
  '[class*="new-chat"]',
  '[class*="newChat"]',
  '[class*="new-dialog"]',
].join(", ");

/** 落在输入/发送区里的同名元素一律不认（chatglm 输入框旁有个诱饵）。 */
export const COMPOSER_ZONE_SELECTOR = [
  "form",
  '[class*="input"]',
  '[class*="editor"]',
  '[class*="send"]',
  '[class*="composer"]',
].join(", ");

/**
 * 「隐藏但语义明确」的入口，只在可见匹配全部失败后作为最后一层兜底。
 *
 * 千问（2026-11-11 只读探测实证）：
 *   div[data-session-switch-target="new-chat"] 的文本是「新对话」，但它整条
 *   祖先链挂在 `pointer-events-none opacity-0` 的 hover-reveal 面板里
 *   （`div.newChatReveal-*`），`isElementRendered` 会正确地判为不可见。
 *   ⇒ 前两层永远找不到它，千问因此一直 `available:false`。
 *
 * 为什么敢点一个「不可见」的元素：程序化 `el.click()` 派发的是可冒泡的
 * click 事件，不受 `pointer-events:none` 影响，页面的 click 处理器照常触发；
 * 而**点完到底有没有重置，仍由 `waitForSessionReset` 的消息数下降来判定**——
 * 判不出来就如实失败。安全边界是行为判据，不是可见性。
 *
 * 这里只放「属性值直接声明了 new-chat 语义」的窄选择器，不放通配符：
 * 宁可在新站点上降级，也不要在 DOM 里乱点看不见的东西。
 */
export const HIDDEN_SEMANTIC_SELECTORS = [
  '[data-session-switch-target="new-chat"]',
  '[data-testid="sidebar-new-chat"]',
];

/**
 * 语义属性入口的判定：文案全等 / aria-label 全等 / 带 new_chat 的锚点。
 * 可见语义层和隐藏兜底层共用同一判据，避免两层对「什么算入口」理解不一致。
 */
function semanticControlMatches(el, wanted) {
  if (el.closest(COMPOSER_ZONE_SELECTOR)) return false;
  const text = (el.textContent || "").trim();
  if (text && wanted.has(text)) return true;
  const label = (el.getAttribute("aria-label") || "").trim();
  if ((label && wanted.has(label)) || el.matches('a[href*="new_chat"]')) {
    return true;
  }
  return false;
}

/**
 * 找「新对话」控件。四层兜底，逐层放宽，命中即停。
 *
 * @param {object} deps
 * @param {Document} deps.document
 * @param {object} deps.config 当前平台 adapter 的 SELECTORS
 * @param {(selectors: string[]) => Element|null} deps.findVisibleElement
 * @param {(el: Element) => boolean} deps.isElementRendered
 * @returns {{el: Element, how: "adapter-selector"|"adapter-text-match"|"semantic"|"text-match"|"hidden-semantic"}|null}
 */
export function findNewSessionControl({
  document,
  config,
  findVisibleElement,
  isElementRendered,
}) {
  // 1) adapter 声明的选择器（精度最高）
  if (config?.newChat) {
    const el = findVisibleElement(config.newChat);
    if (el) return { el, how: "adapter-selector" };
  }

  // 1.5) adapter 声明的「按精确文案找」逃生口（只对声明方生效）
  //
  // ## 为什么需要，以及为什么必须限定在 adapter 上
  //
  // deepseek 的真入口（evidence/new-session-probe-2026-11-11.deepseek-ab-diagnostic.json）
  // 是 `<span>开启新对话</span>`：**没有 class / id / aria / title / role / testid**，
  // `clickableAncestor` 为 null，六层祖先全是构建期哈希类名
  // （_5a8ac7a / dc1f7bee _4bcc731 / _7b40dad / …）。没有任何可写进 CSS 的
  // 稳定钩子，所以 `newChat` 选择器组写不出来——硬写哈希类名等于下一次发版就失效。
  //
  // 但绝不能为它把 `span` / `div` 放宽进下面的公共标签兜底：longcat 的历史会话
  // 列表里有 `div.conv-title`「新对话」，那是个诱饵，点它只会切回旧会话（已有守护）。
  // ⇒ 改成**只有显式声明了 `newChatText` 的 adapter 才启用**的一层，且：
  //   - 只在声明的窄选择器内扫描（deepseek 是 `span`）；
  //   - 文案必须 `trim()` 后**全等**，不是 `includes`，不许拿「开启新对话（Pro）」充数；
  //   - 仍过 `isElementRendered` 与 `COMPOSER_ZONE_SELECTOR` 两道闸。
  // 未声明的 5 个活跃站这一层整体跳过，行为一个字节都不变。
  //
  // @type {{selector: string, texts: string[]}|undefined} config.newChatText
  const textRule = config?.newChatText;
  if (textRule?.selector && Array.isArray(textRule.texts) && textRule.texts.length) {
    const wanted = new Set(textRule.texts);
    for (const el of document.querySelectorAll(textRule.selector)) {
      if (!isElementRendered(el)) continue;
      if (el.closest(COMPOSER_ZONE_SELECTOR)) continue;
      const text = (el.textContent || "").trim();
      if (wanted.has(text)) return { el, how: "adapter-text-match" };
    }
  }

  const wanted = new Set(NEW_SESSION_TEXTS);

  // 2) 可见的语义属性入口（窄，先于宽泛文案层）
  //
  // 2026-11-18 N29：千问把 hover-reveal 面板从 opacity-0/pointer-events-none
  // 改成了默认可见。于是 div.newChatReveal-* 这个**外层容器**自身也通过了
  // isElementRendered，而它的 textContent 恰好是「新对话」，且类名命中
  // [class*="newChat"] ⇒ 下面的文案层会先点这个没有 click handler 的容器，
  // 真入口 div[data-session-switch-target="new-chat"] 永远轮不到，
  // 回执就变成 click-no-effect 6→6。
  // 窄语义属性层放在文案层之前，只认「属性直接声明了 new-chat」的元素，
  // 且必须真的可见；隐藏兜底层仍留在最后，不改原先的安全边界。
  for (const sel of HIDDEN_SEMANTIC_SELECTORS) {
    for (const el of document.querySelectorAll(sel)) {
      if (!isElementRendered(el)) continue;
      if (semanticControlMatches(el, wanted)) return { el, how: "semantic" };
    }
  }

  // 3) 可见控件 + 文案/aria/title 精确匹配（跨站覆盖）
  for (const el of document.querySelectorAll(NEW_SESSION_CONTROL_SELECTOR)) {
    if (!isElementRendered(el)) continue;
    if (el.closest(COMPOSER_ZONE_SELECTOR)) continue; // 发送区旁边的同名元素不认
    const candidates = [
      (el.textContent || "").trim(),
      (el.getAttribute("aria-label") || "").trim(),
      (el.getAttribute("title") || "").trim(),
    ];
    if (candidates.some((t) => t && wanted.has(t))) {
      return { el, how: "text-match" };
    }
  }

  // 4) 隐藏但语义明确的入口（千问的 hover-reveal 层）
  for (const sel of HIDDEN_SEMANTIC_SELECTORS) {
    for (const el of document.querySelectorAll(sel)) {
      if (semanticControlMatches(el, wanted)) return { el, how: "hidden-semantic" };
    }
  }
  return null;
}

/**
 * 点「新对话」控件。
 *
 * Kimi 的入口是 `<a href="/?chat_enter_method=new_chat">`。直接 `.click()`
 * 可能触发**整页导航**：内容脚本会随文档一起销毁，`NEW_SESSION` 的
 * `sendResponse` 永远发不出去，后台只会看到一次莫名的「开新会话失败」。
 *
 * 所以在点击期间挂一个捕获阶段的 `preventDefault`：拦掉浏览器默认跳转，
 * 但**不拦页面自己的 click 处理器**（SPA 路由照常生效）。如果站点真的
 * 只能靠整页跳转开新会话，这次拦截会让它失效——`waitForSessionReset`
 * 会如实判失败，不会假装成功。
 *
 * @param {Document} document
 * @param {Element} el
 */
export function clickNewSessionControl(document, el) {
  const isAnchor = !!el.closest("a[href]");
  const blockNavigation = (event) => event.preventDefault();
  if (isAnchor) document.addEventListener("click", blockNavigation, true);
  try {
    el.click();
  } finally {
    // click() 同步派发，默认动作在同一次事件里就已决定，同步移除即可。
    if (isAnchor) document.removeEventListener("click", blockNavigation, true);
  }
}

/**
 * 等会话真的被清空。
 *
 * **点到了 ≠ 重置了**：按钮可能禁用、可能被遮挡、可能只滚回顶部。
 *
 * 判据有两条通道（2026-11-29 起）：
 *   ① **条数下降**——新会话要么 0 条，要么只剩欢迎语，都严格小于「重置前」。
 *   ② **内容变了**——见下方 H-25 的说明。
 *
 * @param {object} deps
 * @param {Document} deps.document
 * @param {(selectors: string[]) => Element[]} deps.findElements
 * @param {string[]} deps.messageList
 * @param {number} deps.beforeCount
 * @param {string|null} [deps.beforeContent] 重置前最新一条的正文（内容通道的基准）
 * @param {(() => string|null)|null} [deps.readLatestContent] 读当前最新正文
 * @param {number} [deps.timeout=8000]
 * @returns {Promise<number>} 重置后的消息数
 */
export async function waitForSessionReset({
  document: _document,
  findElements,
  messageList,
  beforeCount,
  beforeContent = null,
  readLatestContent = null,
  timeout = 8000,
}) {
  const deadline = Date.now() + timeout;
  let last = beforeCount;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    last = findElements(messageList).length;
    if (last < beforeCount) return last;

    // 🔧 2026-11-29（H-25）：**条数没降，但会话可能真的换了**。
    //
    // 判据只看 `last < beforeCount` 时，`beforeCount === 1` 的场景永远失败：
    // 会话里只剩一条欢迎语（或一条历史）⇒ 点「新对话」⇒ 新会话仍然是
    // 1 条 ⇒ `1 < 1` 不成立 ⇒ 抛 NEW_SESSION_NOT_CONFIRMED ⇒
    // strict 模式整步报废。而这一步其实**成功了**。
    //
    // 这正是本文件顶部「两档语义」最怕的那种假失败：用户什么也没做错。
    //
    // ⇒ 补一条内容通道：正文变了 ⇒ 已经不是之前那个会话。
    //   只在**有基准**时才启用（与 wait-policy 的 contentGrew 同一护栏：
    //   没有基准就地快照会把"旧会话"当成"新会话"，宁可少救不可放宽）。
    if (beforeContent !== null && typeof readLatestContent === "function") {
      const now = readLatestContent();
      if (
        typeof now === "string" &&
        now.trim() !== "" &&
        now.trim() !== String(beforeContent).trim()
      ) {
        return last;
      }
    }
  }
  const error = new Error(
    `点了「新对话」但消息数没有下降（${beforeCount} → ${last}），` +
      "无法确认会话已重置。",
  );
  error.code = "NEW_SESSION_NOT_CONFIRMED";
  throw error;
}

/**
 * 开一个新会话（Pack 的「会话边界」，由步骤的 `fresh_session` 触发）。
 *
 * ## 两档语义
 *   - strict（`true` / `"strict"`）：开不成 ⇒ **抛错**，后台据此判这一步失败，
 *     一条提示词都不会发出去。适合「上一轮的上下文会污染这一步」的 Pack。
 *   - 非 strict（`"prefer"`）：开不成 ⇒ 回 `available:false` + 原因，
 *     后台记进回执后**照常发送**，行为与修复前一致。
 *
 * 为什么非 strict 不能直接抛错：第一版的可见入口只覆盖 chatglm / 文心两站，
 * 一律 strict 会把本来跑得通的站打成 7/8。但降级必须可见。
 *
 * ## 为什么要记 `durationMs`
 * 会话边界上线后，chatglm 整包耗时 349.8s → 419.6s，光看总数既不能说
 * 「重置拖慢了」，也不能反过来说「重置免费」。把「找入口 + 点 + 等消息数
 * 下降」的耗时单独记下来，重置的**固定开销**才是一个可复核的数，
 * 而不是混在 AI 回答耗时里猜。见 RESULT §14。
 *
 * @param {object} deps
 * @param {Document} deps.document
 * @param {object} deps.config
 * @param {boolean} [deps.strict=false]
 * @param {(selectors: string[]) => Element|null} deps.findVisibleElement
 * @param {(el: Element) => boolean} deps.isElementRendered
 * @param {(selectors: string[]) => Element[]} deps.findElements
 * @param {(() => string|null)|null} [deps.readLatestContent] 读当前最新一条正文
 *   （用于「条数没降但会话换了」的内容通道，H-25）；不给则关闭该通道
 * @param {number} [deps.resetTimeout=8000] 等消息数下降的上限；单测里可调短
 * @param {string|null} [deps.platformId] 当前站点 platformId；给了就把能力矩阵
 *   的声明随回执带回（单一事实源：`session-capabilities.js`）
 * @returns {Promise<{available: boolean, verified: boolean, strategy: string,
 *   messageCountBefore: number, messageCountAfter: number, durationMs: number,
 *   reason?: string, platformId?: string, capability?: object}>}
 * @throws {Error} strict 模式下找不到入口 / 点了没生效
 */
export async function handleNewSession({
  document,
  config,
  strict = false,
  findVisibleElement,
  isElementRendered,
  findElements,
  readLatestContent = null,
  resetTimeout = 8000,
  platformId = null,
}) {
  if (!config) throw new Error("No adapter available");

  const capability = platformId ? getSessionCapability(platformId) : null;
  const startedAt = Date.now();
  /** 每条返回路径都带上耗时，包括降级——降级也要能看出它花了多久才放弃 */
  const finish = (result) => ({
    ...result,
    ...(platformId ? { platformId } : {}),
    ...(capability ? { capability } : {}),
    durationMs: Date.now() - startedAt,
  });
  const before = findElements(config.messageList).length;

  /**
   * 重置前最新一条的正文（H-25 内容通道的基准）。
   *
   * 只在**能读到非空文本**时才作为基准；读不到就留 null ⇒ 内容通道关闭，
   * 退回纯计数判据。绝不就地快照一个空串当基准——那会让「一直空着」
   * 被当成「已经变了」。
   */
  const beforeContent = (() => {
    if (before === 0 || typeof readLatestContent !== "function") return null;
    const text = readLatestContent();
    return typeof text === "string" && text.trim() !== "" ? text : null;
  })();

  /** strict 就抛，不 strict 就如实回报「没办成」 */
  const refuse = (reason, strategy, code) => {
    if (strict) {
      const error = new Error(reason);
      error.code = code;
      // 失败信封也要能带上能力声明：执行器据此给出「该站点无法新建会话」的可见警告。
      error.verified = false;
      if (platformId) error.platformId = platformId;
      if (capability) error.capability = capability;
      throw error;
    }
    return finish({
      available: false,
      // 没开成就是没验证过重置——即便外层把它当降级继续跑，也不能写成已验证。
      verified: false,
      strategy,
      reason,
      messageCountBefore: before,
      messageCountAfter: before,
    });
  };

  if (before === 0) {
    // 🔧 2026-11-29（H-11）：0 条有两个来源，此前被当成一个。
    //
    //   ① **真的是空会话**（刚打开的标签页）—— 没什么可重置的，返回成功正确。
    //   ② **选择器 0 命中**——站点改版 / 未登录 / 页面没加载完 / 回复容器尚未
    //      取证（duck.ai 就是这种）。此时会话里可能有一大段历史，而
    //      `findElements(messageList).length` 同样给出 0。
    //
    //   旧行为对两者一律回 `available:true / strategy:"already-empty"` ⇒
    //   fresh_session 被**静默跳过** ⇒ 提示词发进长会话 ⇒ 上下文污染，
    //   而这一步要防的正是这件事（strict 的「宁可不发」被绕过且无记录）。
    //
    //   二者在纯计数口径下**不可分辨**，所以这里至少要求一条**页面就绪证据**：
    //   能定位到输入框。连输入框都找不到，就不是"空会话"，是"页面没准备好"
    //   ⇒ 如实 refuse（strict 抛错 / 非 strict 回 available:false + 原因）。
    //
    //   ⚠️ 这一步只能挡住「页面没就绪」，挡不住「页面正常但选择器失效」——
    //   后者仍会被推定成空会话。所以回执里带 `verified:false`，明确写清这是
    //   **推定**而非确认，别让上层把它当成"已确认会话干净"。
    const composer = findVisibleElement?.(config.chatInput || []);
    if (!composer) {
      return refuse(
        "消息数为 0，但页面上定位不到输入框 —— 无法区分「真的是空会话」与" +
          "「页面没就绪 / 选择器失效」，不敢当成已重置。",
        "unverified-empty",
        "NEW_SESSION_EMPTY_UNVERIFIED",
      );
    }
    return finish({
      available: true,
      strategy: "already-empty",
      messageCountBefore: 0,
      messageCountAfter: 0,
      // 推定而非确认：0 条在「选择器失效」时同样成立（见上）。
      verified: false,
    });
  }

  const found = findNewSessionControl({
    document,
    config,
    findVisibleElement,
    isElementRendered,
  });
  if (!found) {
    return refuse(
      "找不到「新对话」入口：adapter 没有声明 newChat 选择器，" +
        `页面上也没有文案为 ${NEW_SESSION_TEXTS.slice(0, 4).join(" / ")} 等的可见控件。`,
      "none",
      "NEW_SESSION_CONTROL_NOT_FOUND",
    );
  }

  clickNewSessionControl(document, found.el);
  try {
    const after = await waitForSessionReset({
      document,
      findElements,
      messageList: config.messageList,
      beforeCount: before,
      // 内容通道的基准：点之前**记一次**最新正文（H-25）。
      // 没给 readLatestContent 时这条通道自动关掉，退回原来的纯计数判据。
      beforeContent,
      readLatestContent,
      timeout: resetTimeout,
    });
    return finish({
      available: true,
      // 消息数下降 / 内容变化 / URL 行为已确认会话真的换了 ⇒ 这是已验证的重置。
      verified: true,
      strategy: found.how,
      messageCountBefore: before,
      messageCountAfter: after,
    });
  } catch (error) {
    return refuse(error.message, "click-no-effect", error.code);
  }
}
