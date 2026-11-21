/**
 * **页面拒答文案**检测（N56 发现的缺陷）
 *
 * ## 它要补的洞
 *
 * `server-error-watch.js` 只采集**响应体里的错误码**（`error.code`）。
 * 而 2026-11-11 在 longcat 上实测到的失败形态是：
 *
 * ```
 * 服务出错啦，请稍后再试。
 * ```
 *
 * —— 这是**页面上的纯文案**，**没有错误码** ⇒ 采集不到 ⇒
 * `pack-executor` 没设 `notRetryable` ⇒ 走 **RETRY**
 * ⇒ **同一句提示词被重发 3 次**（失败截图左侧出现三条同名会话）
 * ⇒ 每次都等满 4×180s ⇒ 单步耗时 **723–724s**。
 *
 * ⇒ 而真相是「**平台明确拒答了**」⇒ 重发**完全无效**。
 *
 * ## 为什么这不只是 longcat 的问题
 *
 * 「页面把错误显示成一句人话」是**所有站**的通用做法
 * （chatglm / kimi / 元宝 / 文心 都可能这样）⇒
 * 这个缺陷在**活跃站**上同样存在，只是 longcat 最先暴露它。
 *
 * ## 匹配口径：**宁可漏判，不可误判**
 *
 * 误判的代价是**双向**的：
 * - 误判成「拒答」⇒ 该重试的不重试 ⇒ 可能漏掉一次本可恢复的失败；
 * - 漏判成「正常」⇒ 该不重试的重试 ⇒ 白等 12 分钟 + 重复提问 + 烧额度。
 *
 * ⇒ 因此本检测器**必须**同时满足三个条件才认：
 *
 * 1. **文案极窄** —— 只认明确的服务端拒答句式，**不认**泛泛的
 *    「出错了」「失败」这类可能出现在别处的词；
 * 2. **出现在发送动作之后** —— 否则可能是页面上一直有的静态提示
 *    （例如 footer 里的「服务可能出错」）；
 * 3. **是新增的** —— 发送前页面里没有、发送后才出现。
 *
 * ## 它只读
 *
 * 只读 DOM 文本，**不点、不写、不发**。
 */

// ─────────────────────────────────────────────────────────────────────
// 1 · 文案表
// ─────────────────────────────────────────────────────────────────────

/**
 * 明确的服务端拒答句式。
 *
 * ## 为什么这么窄（**只收有磁盘证据的**）
 *
 * 每一条都必须有**真机工件或历史回执**支撑，
 * 而不是「按惯例猜的」。
 *
 * ⚠️ **反例（不许加进来）**：
 * - 「出错了」—— 可能出现在任何地方（网络面板、加载失败、图片）
 * - 「请稍后重试」—— 出现在「重试」按钮上时是**按钮文案**，不是拒答
 * - 「服务异常」—— 也可能是页面加载失败
 *
 * ### 2026-11-21 收窄的记录（重要）
 *
 * 原表里还有「生成失败 / 回答生成失败 / 本次生成失败 / 输出生成失败 /
 * 本次回答失败」**五条** —— **全仓库搜过，没有任何一条有站点侧证据**：
 * - 「生成失败」只出现在 **ACK 生成**（我们自己的 CLI，见
 *   `TASK-P1-CLI-EXITCODE-001.md`）与**扩展 UI 的错误行**
 *   （`extension-wiring.test.mjs`）⇒ **不是站点文案**；
 * - 「回答失败」只有 1 次，且在同一类上下文里。
 *
 * ⇒ 按「**宁可漏判，不可误判**」⇒ **这五条全部删掉**。
 *   留着它们 = 用「猜的文案」去判「真的拒答」⇒ 误判风险白担。
 *
 * ### 有证据的（保留）
 *
 * | 文案 | 证据 |
 * |---|---|
 * | `服务出错啦，请稍后再试。` | **longcat** 真机截图（`L2-longcat-auto-2026-11-11.fix3.png`）+ **deepseek** 验收判据（`ab5-gate-a-verdict-2026-11-14.json` 的 visualGate 原文：「末条 AI 回复不得是『服务出错啦，请稍后再试。』」）|
 *
 * ⇒ **多个站共用同一句**（longcat 与 deepseek 都用它）⇒
 *   这一句**跨站通用**，不是某站专属。
 */
export const REJECT_TEXT_PATTERNS = [
  // ★ longcat（2026-11-11 真机截图）+ deepseek（2026-11-14 验收判据）——
  //   两站共用的拒答句式。注意「请稍后再试试」也算（子串匹配）。
  "服务出错啦",
  // 同族的明确表述（「服务出错」「服务出错了」）—— 同一后端的不同措辞。
  "服务出错",
  "服务出错了",
  "服务出现错误",
  // ★ kimi（2026-11-21 真机截图）：「和Kimi聊天的人太多了，订阅会员可进入优先队列」
  //   ⇒ **服务端过载**（与「服务出错啦」同性质，只是多一个引导升级的入口）。
  //   ⚠️ 只取「优先队列」这 4 个字 —— 不取整句（「人太多」太口语，
  //   而 AI 正文里完全可能出现「排队」相关的正常内容）。
  "优先队列",
];

/**
 * 句子里出现这些词时**不判**为拒答（它们太泛）。
 *
 * ⚠️ 这是一层**否决**（veto），不是加分项。
 */
export const REJECT_TEXT_VETO_WORDS = [
  "加载失败", // 资源加载
  "图片加载",
  "网络",
  "连接",
  "上传",
  "下载",
  "文件",
  "插件",
  "扩展",
  "浏览器",
];

/**
 * 句子的最大长度（超出 ⇒ 那是正文，不是错误提示）。
 *
 * 2026-11-11 的教训：longcat 那句「服务出错啦，请稍后再试。」是 **14 字**。
 * ⇒ 上限 60 字，既能收下它，又能排除大段正文。
 */
export const MAX_REJECT_TEXT_LEN = 60;

// ─────────────────────────────────────────────────────────────────────
// 2 · 纯函数：判断一句话是不是拒答
// ─────────────────────────────────────────────────────────────────────

/**
 * 判断一句文本是不是「服务端拒答」。
 *
 * @param {string} text
 * @returns {{matched: boolean, pattern?: string, reason?: string}}
 */
export function matchRejectText(text) {
  const s = String(text || "").trim();
  if (!s) return { matched: false };

  // 太长 ⇒ 是正文，不是错误提示
  if (s.length > MAX_REJECT_TEXT_LEN) {
    return { matched: false, reason: `文本过长（${s.length} > ${MAX_REJECT_TEXT_LEN}）` };
  }

  // 否决词优先（泛义词不许当拒答）
  for (const w of REJECT_TEXT_VETO_WORDS) {
    if (s.includes(w)) {
      return { matched: false, reason: `含否决词「${w}」` };
    }
  }

  for (const p of REJECT_TEXT_PATTERNS) {
    if (s.includes(p)) {
      return { matched: true, pattern: p };
    }
  }
  return { matched: false };
}

// ─────────────────────────────────────────────────────────────────────
// 3 · DOM 扫描
// ─────────────────────────────────────────────────────────────────────

/**
 * ★★ 拒答提示**不在 AI 回复气泡里**（2026-11-21 真机实测加的判据）
 *
 * ## 为什么必须有这条
 *
 * 真机实测（longcat 历史会话）：会话里唯一含「出错」的文本是
 * **AI 正文里的一句话** ——
 * ```
 * 智能体：真的打开工具，把录音转成文字、排好版、发邮件，中间出错还会退回来重试。
 * ```
 * 它的 DOM 链是：
 * ```
 * <p> → .mt-markdown-body.result-streaming → .md-show-container
 *      → .v-chat-assistant-message → .assistant-main
 *      → .head-content → .assistant-wrapper → .assistant-message
 * ```
 * ⇒ 它在 **`.assistant-message`（AI 回复）** 里面。
 *
 * ⚠️ 若只按文案匹配 ⇒ **这句正文会被误判成拒答**
 *   ⇒ 该重试的不重试 ⇒ 白白放弃一次可能成功的请求。
 *
 * ⇒ 所以：**拒答提示必须落在 AI 回复容器之外**。
 *   站点自己的错误提示是**独立于对话流**的（长猫是裸文本，
 *   没有独立的 error/toast 容器 —— 实测确认过）。
 *
 * ## 判据
 *
 * 命中文案后，若该文本的祖先链里**有** AI 回复容器
 * （`.mt-markdown-body` / `.md-show-container` / `.markdown` /
 * `.assistant-message` / `.v-chat-assistant-message`）⇒ **不判**（那是 AI 说的话）。
 *
 * @param {Element} el - 文本节点的父元素
 * @returns {{insideReply: boolean, container?: string}}
 */
export function isInsideReplyContainer(el) {
  if (!el || typeof el.closest !== "function") return { insideReply: false };
  // ⚠️ 顺序要紧：先查**最内层**的（`.mt-markdown-body` 在 `.assistant-message` 里面）
  const sel =
    ".mt-markdown-body, .md-show-container, .markdown, .assistant-message, .v-chat-assistant-message";
  const hit = el.closest(sel);
  if (!hit) return { insideReply: false };
  return { insideReply: true, container: String(hit.className || "").slice(0, 60) };
}

/**
 * ★★ 站点的**错误容器**（2026-11-21 真机实测加的**正向**信号）
 *
 * ## 实测事实（longcat 历史会话，逐条查出来的）
 *
 * ```
 * "服务出错啦，请稍后再试试。"
 *    ← DIV.error-text
 *      → DIV.v-chat-assistant-message → DIV.assistant-main
 *        → DIV.head-content → DIV.assistant-wrapper → DIV.assistant-message
 * ```
 *
 * ⚠️⚠️ **它就在 `.assistant-message`（AI 回复容器）里面** ——
 *   这**推翻了** 2026-11-21 上午「拒答提示在 AI 回复容器之外」的判断。
 *
 * ⇒ 所以「是否在 AI 回复容器里」**不能**作为「是不是拒答」的判据
 *   （那样会把**真的**拒答排除掉 ⇒ 永远检测不到）。
 *
 * ## 正确的判据（两条，配合）
 *
 * 1. **错误容器 ⇒ 强信号**（直接判拒答）
 *    站点自己给拒答准备了专门的容器（长猫是 `.error-text`）
 *    ⇒ 文案命中**且**在错误容器里 ⇒ **几乎必然是拒答**。
 * 2. **markdown 正文容器 ⇒ 弱信号**（正文里恰好提到这句话 ⇒ 不判）
 *    `.mt-markdown-body` / `.md-show-container` / `.markdown`
 *    ⇒ 那是 **AI 自己说的话**。
 *
 * @param {Element} el - 文本节点的父元素
 * @returns {{inErrorBox: boolean, inMarkdown: boolean, container?: string}}
 */
export function classifyRejectHost(el) {
  const empty = { inErrorBox: false, inMarkdown: false };
  if (!el || typeof el.closest !== "function") return empty;
  // ① 错误容器（站点的拒答专用容器）
  //   ⚠️ `closest` 只接受**字符串** ⇒ 数组要拼成选择器串
  const errHit = el.closest(ERROR_BOX_SELECTORS.join(", "));
  if (errHit) {
    return {
      inErrorBox: true,
      inMarkdown: false,
      container: String(errHit.className || "").slice(0, 60),
    };
  }
  // ② markdown 正文容器（AI 说的话）
  const mdHit = el.closest(MARKDOWN_SELECTORS.join(", "));
  if (mdHit) {
    return {
      inErrorBox: false,
      inMarkdown: true,
      container: String(mdHit.className || "").slice(0, 60),
    };
  }
  // ③ AI 回复卡（但不是 markdown）—— 语气弱：可能是站点在卡里显示的状态行
  const replyHit = el.closest(".assistant-message, .v-chat-assistant-message");
  if (replyHit) {
    return {
      inErrorBox: false,
      inMarkdown: false,
      container: String(replyHit.className || "").slice(0, 60),
    };
  }
  return empty;
}

/**
 * 站点的**错误/拒答专用容器**（强信号）。
 *
 * ⚠️ `.mask` / `.next-sidebar__top-mask` 的依据（kimi，2026-11-21 真机）：
 *   截图实锤「和Kimi聊天的人太多了，订阅会员可进入优先队列」是一个
 *   **遮罩弹窗**（挡住了输入框 ⇒ 发送失败），页面里对应的容器类名是 `.mask`。
 *   ⇒ 遮罩上的文案 = 站点在**打断用户**的提示 ⇒ 属于「站点侧干扰」这一类。
 */
export const ERROR_BOX_SELECTORS = [
  ".error-text",
  ".error-message",
  ".error-box",
  "[class*='error-text']",
  "[class*='error-msg']",
  "[class*='error_box']",
  // kimi 的遮罩弹窗（2026-11-21 真机截图）
  ".mask",
  ".next-sidebar__top-mask",
];

/** markdown 正文容器（AI 说的话，弱信号 ⇒ 不判）。 */
export const MARKDOWN_SELECTORS = [
  ".mt-markdown-body",
  ".md-show-container",
  ".markdown",
];


/**
 * 在页面里找拒答文案。
 *
 * ## 扫描范围为什么这么窄
 *
 * 只扫**叶子节点**（没有子元素的元素）：
 * - 错误提示通常是独立的一小段文字 ⇒ 自己是叶子；
 * - 扫全树会把**包含**错误提示的大容器也捞进来
 *   （textContent 会带上整段正文）⇒ 误判 + 文案被污染。
 *
 * ## 可见性
 *
 * 必须**可见**（有尺寸、不 display:none）⇒
 * 隐藏的错误提示（预渲染在 DOM 里）不算数。
 *
 * @param {Document} document
 * @param {object} [opts]
 * @param {number} [opts.maxNodes=4000] - 扫描上限（防大页面卡顿）
 * @returns {{found: boolean, text?: string, pattern?: string, sample?: string}}
 */
export function findPageRejectText(document, opts = {}) {
  const { maxNodes = 4000 } = opts;
  if (!document) return { found: false };

  // ⚠️ `getComputedStyle` 是**浏览器全局**，Node 环境（node:test）里不存在
  //   ⇒ 直接调用会 ReferenceError（2026-11-21 实测踩到）。
  // ⇒ 取不到就**当作可见**（保守：宁可多看一眼，也别把真拒答漏掉）。
  const computeStyle =
    opts.getComputedStyle ||
    (typeof getComputedStyle === "function" ? getComputedStyle : null);

  let scanned = 0;
  const walker = document.createTreeWalker(document.body || document, SHOW_TEXT);
  let node;
  while ((node = walker.nextNode()) && scanned < maxNodes) {
    scanned++;
    const raw = node.nodeValue;
    if (!raw) continue;
    const text = raw.trim();
    if (!text || text.length > MAX_REJECT_TEXT_LEN) continue;

    const m = matchRejectText(text);
    if (!m.matched) continue;

    // 可见性：取父元素的盒子
    const el = node.parentElement;
    if (!el) continue;
    const rect = el.getBoundingClientRect();
    // ⚠️ **jsdom 没有布局引擎**，`getBoundingClientRect()` 永远返回 0
    //   （2026-11-21 实测踩到：⇒ 可见性检查把 jsdom 里的元素全滤掉
    //   ⇒ 检测器在 jsdom 里**永远不工作** ⇒ 没法单测）。
    //
    // ⇒ 判据改成：**只有当盒子明确「有尺寸但不可见」时才滤掉**；
    //   尺寸为 0（无布局引擎 / 未渲染）**不**据此判不可见。
    if (rect && rect.width > 0 && rect.height > 0) {
      if (rect.width < 4 || rect.height < 4) continue;
    }
    // 可见性
    const style = computeStyle ? computeStyle(el) : null;
    if (style) {
      if (style.visibility === "hidden" || style.display === "none") continue;
      if (Number(style.opacity || "1") < 0.05) continue;
    }

    // ★★★ 判据（2026-11-21 下午修正 —— **推翻了上午的版本**）：
    //
    // ⚠️ 上午的判据是「必须在 AI 回复容器**之外**」—— **那是错的**！
    //   真机实测：长猫的「服务出错啦」**就在** `.assistant-message` 里
    //   （`DIV.error-text` → `.v-chat-assistant-message` → … → `.assistant-message`）
    //   ⇒ 按上午的判据，**真的拒答会被排除掉 ⇒ 永远检测不到**。
    //
    // ⇒ 正确判据（两条配合）：
    //   ① **错误容器**（`.error-text` 等）⇒ **强信号** ⇒ 判拒答
    //   ② **markdown 正文容器** ⇒ 弱信号 ⇒ **不判**（那是 AI 自己说的话）
    //   ③ 其它位置 ⇒ 保守**不判**
    //
    // ⚠️⚠️ 这段**必须**在可见性判断**之外**（不能嵌在 `if (style)` 里）——
    //   Node 环境（node:test / jsdom）没有 `getComputedStyle`
    //   ⇒ 嵌在里面 ⇒ **整段判据被跳过** ⇒ 任何文案都判成拒答。
    //   （2026-11-21 实测踩到：修完判据后测试仍红 ⇒ 定位到这里）
    const host = classifyRejectHost(el);
    if (host.inMarkdown) continue;   // AI 正文里恰好提到「出错」
    if (!host.inErrorBox) continue;  // 不在错误容器里 ⇒ 没有硬证据，不判

    return {
      found: true,
      text: text.slice(0, MAX_REJECT_TEXT_LEN),
      pattern: m.pattern,
      sample: text.slice(0, 120),
    };
  }
  return { found: false };
}

// ─────────────────────────────────────────────────────────────────────
// 4 · 状态机：发送前 / 发送后
// ─────────────────────────────────────────────────────────────────────

/**
 * `NodeFilter.SHOW_TEXT` 的数值（= 4）。
 *
 * ⚠️ 为什么不直接用 `NodeFilter.SHOW_TEXT`：
 *   `NodeFilter` 是**浏览器全局**，`Node` 环境（node:test / jsdom 之外的纯 Node）
 *   里**不存在** ⇒ 一引用就 ReferenceError（2026-11-21 实测踩到）。
 *   ⇒ 用数值 4（规范里 SHOW_TEXT 的固定值），两边都能跑。
 */
const SHOW_TEXT = 4;

/**
 * 记住「发送前页面里有哪些拒答文案」。
 *
 * ## 为什么需要「前后对比」
 *
 * 页面里**可能一直**有某句拒答文案（例如某个折叠面板里的说明）。
 * ⇒ 只看「发送后有没有」会误判。
 * ⇒ 只认「**发送前没有、发送后出现**」的。
 *
 * @param {Document} document
 * @returns {{before: Set<string>}}
 */
export function snapshotRejectTexts(document) {
  const before = new Set();
  if (!document) return { before };
  const walker = document.createTreeWalker(document.body || document, SHOW_TEXT);
  let node;
  let scanned = 0;
  while ((node = walker.nextNode()) && scanned < 4000) {
    scanned++;
    const text = (node.nodeValue || "").trim();
    if (!text || text.length > MAX_REJECT_TEXT_LEN) continue;
    if (!matchRejectText(text).matched) continue;
    // ★ 同理：AI 回复里的正文不算「页面拒答」
    const el = node.parentElement;
    // ★ 只有**错误容器**里的才算「页面拒答」（AI 正文里的不算）
    const host = el ? classifyRejectHost(el) : { inErrorBox: false };
    if (!host.inErrorBox) continue;
    before.add(text);
  }
  return { before };
}

/**
 * 比对前后快照，找出**新增**的拒答文案。
 *
 * @param {{before: Set<string>}} snapshot
 * @param {Document} document
 * @returns {{found: boolean, text?: string, pattern?: string, isNew?: boolean}}
 */
export function detectNewRejectText(snapshot, document) {
  const found = findPageRejectText(document);
  if (!found.found) return { found: false };
  const isNew = !snapshot?.before?.has(found.text);
  return { ...found, isNew };
}
