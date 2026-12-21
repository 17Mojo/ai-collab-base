/**
 * Pack Executor
 * Pack 执行引擎，负责执行 Prompt Pack 的 workflow
 */

import {
  AI_CONTENT_TOO_SHORT_CODE,
  MIN_AI_CONTENT_LENGTH_DEFAULT,
  isUsableAIContent,
} from "../utils/wait-policy.js";
import {
  FAILURE_STRATEGY,
  EXECUTION_CANCELLED_CODE,
  EXECUTION_IN_PROGRESS_CODE,
  PAGE_NAVIGATED_DURING_SEND_CODE,
  failureStrategy,
  isNavigationInterruptedSendError,
} from "../utils/retry-policy.js";
// N258：把「只活在回执对象里」的诊断折进失败文案 —— 那是唯一到达人眼的通道。
import { failureNotes, withFailureNotes } from "../utils/failure-notes.js";
// 会话能力矩阵（单一事实源，2026-12-19 第七条缺陷）：fresh_session 校验与
// 用户可见警告都从这张表取值，不在执行器里另抄一份站点名单。
import {
  getSessionCapability,
  describeFreshSessionLimitation,
} from "../platforms/session-capabilities.js";

/**
 * Runtime Override 白名单 (prompt-pack-runtime-style Requirement 2)
 */
const ALLOWED_OVERRIDE_KEYS = [
  "user_query",
  "context_injection",
  "platform_selection",
  "model_preference",
];

/**
 * 执行状态枚举
 */
const ExecutionStatus = {
  IDLE: "idle",
  RUNNING: "running",
  PAUSED: "paused",
  COMPLETED: "completed",
  FAILED: "failed",
};

/**
 * 执行器内存里最多留几条执行对象。
 *
 * ## 它和 `run-history.js` 是**两件不同的事**（2026-11-24 对账）
 *
 * | | 这里（`executionHistory`） | `chrome.storage.local["runHistory"]` |
 * |---|---|---|
 * | 是什么 | 本进程里跑过的 `execution` 对象引用 | 落盘的、给用户看的执行记录 |
 * | 活多久 | service worker 一重启就没了 | 跨重启、有上限（20 条）与总量预算 |
 * | 谁读 | 没有生产消费者（`getStatus().historyCount`，而那条消息通道零发送方） | 设置页「执行历史」 |
 *
 * 也就是说：**用户可见的历史只有 runHistory 那一份**，这里的数组纯粹是
 * 执行器内部的滚动窗口。加界限不是为了「省配额」，是为了别在长命 SW 里
 * 无限涨 —— 每次执行都存着完整 `steps`（含每步的提示词与回复）。
 *
 * 20 与 runHistory 的上限对齐：数量级一致，读代码时不用记两个数。
 */
const MAX_EXECUTION_HISTORY = 20;

/**
 * 检查内容脚本对 SEND_TO_AI 的回话，失败就抛。
 *
 * ## 为什么必须有这一步
 *
 * 内容脚本是**如实**报告失败的：`sendResponse({success:false, error})`
 * （见 content-script.js 的 SEND_TO_AI 分支）。但执行器此前把回话
 * **原样返回**，`_executeStep` 紧接着无条件 `stepResult.success = true`
 * ⇒ 内容脚本说的失败被吞掉 ⇒ popup 显示「执行成功」。
 *
 * 2026-10-26 排演实测（第二十二步）：修好前三处断点后，排演在
 * **匿名会话**下拿到了 popup 的「状态: 执行成功」，但页面上
 * **提示词还留在输入框里**（压根没发出去），且页面上有「登录」。
 * 那正是这条缺陷在真实世界的样子——
 * 「成功」两个字是假的，外部用户会以为链路通了。
 *
 * 守护：tests/external-user-path.test.mjs 的
 * 「内容脚本报告失败时，整个 Pack 必须失败」。
 *
 * @param {any} response - 内容脚本的回话
 * @param {number|null} targetTabId - 目标标签页（null = 广播）
 * @throws {Error} 内容脚本报告失败时抛出
 */
/**
 * 按错误码给出**不同**的处置提示。
 *
 * 2026-11-19 之前所有失败都拼同一句「如果那个网站要求先登录，请先在页面上登录再重试」——
 * 对「站点慢」是误导，对「选择器看不见」是误导，只有对「没登录」是对的。
 * 一句话覆盖三种原因，等于三种都不说清（N70）。
 */
const HINT_BY_CODE = {
  SEND_NOT_SUBMITTED:
    "消息**没有发出去**（输入框里原文还在）——先确认这个页面当前能正常发送" +
    "（匿名可用的站点通常游客态就行；需要登录的站点请先在页面上登录），再重试。",
  // ★ 页面拒答被当成回复读回来了（2026-11-21 补）
  //   —— 长猫归因的连带发现：超时分支有拒答检测，但「拿到回复」那条路径没有
  //   ⇒ 站点**立刻**回拒答时，我们会把错误文案当成 AI 的回复读走。
  PAGE_REJECTED:
    "**站点明确写了拒答**（例如「服务出错啦，请稍后再试。」）——这不是 AI 的回复，" +
    "而是站点自己的错误提示；重发同一句提示词**完全无效**，别重试、也别重新登录。",
  // ★ 站点生成卡住（2026-11-21 stepfun 真机实证）
  //
  // ⚠️ 为什么必须单独一条：默认兜底是「如果那个网站要求先登录，请先在页面上登录再重试」
  //   ⇒ 在这个场景里**完全错误**（我们**已登录**，消息**也已发出**）
  //   ⇒ 而且它会诱发**无效副作用**（让人反复重登）
  SITE_GENERATION_STUCK:
    "**站点生成卡住**（页面显示「正在准备资源」这类状态，而且一直没结束）——" +
    "消息**已经发出去了**，卡住的是**站点侧的生成**；" +
    "**别重发**（还是同样的卡住，还烧额度、留重复提问），等站点恢复再试。",
  // ★ 页面在执行中被刷新/跳转（2026-12-18 Duck.ai 实测）：
  //   重发会在刷新后的会话里留下重复提问，明确说不重试。
  PAGE_NAVIGATED_DURING_SEND:
    "**页面在执行过程中被刷新或跳转**——内容脚本随旧页面卸载，提示词是否已经发出无法确认；" +
    "为避免把同一句提示词再发一遍，本次**不重试**、判为失败。等页面加载完成后再重新运行。",
  // ★ 内容脚本凭发送日志发现同一步已发送过，拒绝重发。
  SEND_ALREADY_ISSUED:
    "**同一提示词在这次执行里已经发过一次**（页面刷新/跳转后再次收到同一步的发送请求）——" +
    "已拒绝重发以免留下重复提问；本次判为失败。",
  // ★ 页面里出现同一提示词的多条用户消息。
  DUPLICATE_SEND_DETECTED:
    "**页面里检测到同一提示词出现多条用户消息**（本次只应发送 1 次）——" +
    "判定为重复发送，本次执行失败；**不重试**。",
  // ★ 人机验证 / 验证码挑战（2026-12-18 能力边界阻塞缺陷）。
  //   与 LOGIN_REQUIRED 分开说，因为用户要做的事不同。
  CHALLENGE_REQUIRED:
    "这是「**验证码 / 人机验证**」挑战——扩展不会自动绕过或代填任何信息，" +
    "请在页面上自己完成验证后再重新运行；本次执行判为失败、不重试。",
  // ★ 登录墙（与验证码挑战分开）。
  LOGIN_REQUIRED:
    "这是「**需要登录**」——扩展不会替你登录或填写任何信息，" +
    "请在页面上登录后再重新运行；本次执行判为失败、不重试。",
  // ★ 用户主动取消。
  EXECUTION_CANCELLED:
    "本次执行已按你的要求**取消**——后续步骤没有继续；如需再次执行请重新点「运行 Pack」。",
};

/**
 * 服务端错误码 ⇒ 该给什么提示（N72 ①）。
 *
 * ## 为什么必须单独分一类
 *
 * 之前所有失败都拼同一句「如果那个网站要求先登录，请先在页面上登录再重试」。
 * 这句话在**服务端过载**时是**误导**：2026-11-20 kimi 返回
 * `resource_exhausted`（reason: REASON_SERVER_OVERLOADED_FOR_FREE_USER），
 * 而提示说"去登录" ⇒ 排查的人跑去重新扫码登录 —— 而真正该做的是**等服务端恢复**。
 *
 * 更糟的是它会诱发**无效副作用**：让人以为登录能解决，反复重登。
 *
 * ## 分类判据
 *
 * 只看错误**码**，不看文案（文案会变，码相对稳定）：
 *   - 配额/限流/过载 ⇒ **不重试**，等服务端
 *   - 会话失效 ⇒ 重新登录（这才是那句默认提示真正适用的场景）
 *   - 其它 ⇒ 保守起见按「服务端问题，不重试」处理
 *
 * ⚠️ **不重试**是这里最要紧的处置：重发对配额/过载**完全无效**，
 * 只会把同一句话再发一遍（还会烧额度）。
 */
const SERVER_REJECT_HINTS = {
  // ★ 页面上写着的拒答文案（N56）——2026-11-11 longcat 实测：
  //   「服务出错啦，请稍后再试。」是**纯文案、没有错误码**
  //   ⇒ 响应体采集器采不到 ⇒ 以前判成 Response timeout ⇒ 重发 3 次。
  //
  // ⚠️ 这个码**只由页面文案触发**（`source: "page-text"`），
  //   不是结构化错误码 ⇒ 措辞要比错误码那几条更保守。
  page_rejected:
    "**页面明确写了拒答**（服务端把错误显示成了一句人话，没有结构化错误码）" +
    "——重发同一句提示词**完全无效**，别重试、也别重新登录；" +
    "这是服务端/站点侧的问题，等它恢复或换一条更短的提示词。",
  resource_exhausted:
    "**服务端拒绝服务**（额度/过载，不是我们的链路问题）——别重试、也别重新登录，等服务端恢复。",
  rate_limit: "**被服务端限流**——别重试，退避后再试。",
  quota_exceeded: "**配额用尽**——别重试，等额度恢复或换账号。",
  unauthenticated: "**服务端说会话已失效**——这时才该重新登录。",
  permission_denied: "**服务端拒绝了这次请求**——先确认账号对该功能有权限。",
};

/**
 * 服务端错误 ⇒ 提示文案 + 是否可重试。
 *
 * @param {{code?: string|null, reason?: string|null}|undefined} serverError
 * @returns {{hint: string, retryable: boolean}|null}
 */
export function serverErrorAdvice(serverError) {
  if (!serverError) return null;
  const code = typeof serverError.code === "string" ? serverError.code : null;
  const reason = typeof serverError.reason === "string" ? serverError.reason : null;

  const hint = code ? SERVER_REJECT_HINTS[code] : null;
  if (hint) {
    // 会话失效是唯一「重新登录才有用」的一类 —— 它**可以**重试（换新会话后）。
    const retryable = code === "unauthenticated";
    return { hint, retryable };
  }

  // 认不出的错误码：保守 —— 按「服务端问题」处理，**不重试**。
  // 为什么保守：重发对绝大多数服务端原因都无效，而重试会重复提问、烧额度。
  const label = code ? `服务端错误码 ${code}` : "服务端返回了错误";
  return {
    hint: `**${label}**${reason ? `（${reason.slice(0, 80)}）` : ""}——这是服务端拒答，不是我们的链路问题；` +
      `先别重试，也别重新登录，去看服务端返回的原始错误。`,
    retryable: false,
  };
}

/**
 * 把「页面在发送/续等期间被卸载」的 `tabs.sendMessage` 拒绝转成不可重试错误。
 *
 * 返回 `null` 表示不是导航打断 ⇒ 调用方走原有分类（例如
 * `Receiving end does not exist` 仍按「内容脚本没注入」重试 + 提示刷新）。
 *
 * @param {Error & {message?: string}} error - `tabs.sendMessage` 拒绝的原因
 * @param {number} targetTabId
 * @returns {Error|null}
 */
function navigationInterruptError(error, targetTabId) {
  const raw = error?.message || String(error);
  if (!isNavigationInterruptedSendError(raw)) return null;
  const interrupted = new Error(
    "页面在执行过程中被刷新或跳转（内容脚本随旧页面卸载，发送结果无法确认）。" +
      "为避免把同一句提示词再发一遍，本次执行判为失败、不重试；" +
      "等页面加载完成后重新运行。",
  );
  interrupted.code = PAGE_NAVIGATED_DURING_SEND_CODE;
  interrupted.diag = {
    stage: "tabs.sendMessage",
    tabId: targetTabId,
    raw,
  };
  return interrupted;
}

function assertAIStepSucceeded(response, targetTabId) {
  if (!response || response.success !== false) return;

  const where =
    targetTabId === null || targetTabId === undefined
      ? "页面"
      : `标签页 ${targetTabId}`;
  // ★ 服务端错误优先于通用提示（N72 ①）：服务端拒答时，
  // 「去重新登录」这句话是**误导**（2026-11-20 kimi 过载时就是这么误导的）。
  const advice = serverErrorAdvice(response.serverError);
  // ★ 遮挡浮层优先（N73）：被模态框挡住时，「重新登录」与「站点慢」都是错的。
  const overlayHint = response.overlay
    ? `**页面被浮层挡住了**（${response.overlay.overlayClass || "浮层"}` +
      `${response.overlay.buttons?.length ? `，里面有按钮「${response.overlay.buttons.join("」「")}」` : ""}` +
      `）——这才是消息没发出去的真正原因：按钮的 click() 事件派发了，` +
      `但站点收不到真实点击。`
    : null;
  // ★ 人机验证 / 登录要求 / 取消优先于通用「被浮层挡住」：
  //   挑战浮层可能同时被遮挡守卫记录，若被当成普通遮挡，用户会以为是
  //   「关掉弹窗就行」，看不到真正的原因（2026-12-18）。
  const blockerHint =
    response.code === "CHALLENGE_REQUIRED" ||
    response.code === "LOGIN_REQUIRED" ||
    response.code === "EXECUTION_CANCELLED"
      ? HINT_BY_CODE[response.code]
      : null;
  const hint = blockerHint
    ? blockerHint
    : overlayHint
      ? overlayHint
      : advice
        ? advice.hint
        : HINT_BY_CODE[response.code] ||
          "先看页面当前状态再决定下一步：停在登录或验证页就先在页面上完成；" +
            "如果消息已经发出去了，别重复点发送（会在会话里留下重复提问）。";
  // ★★ **不要把同一件事说两遍**（2026-11-21 实测）。
  //
  //   内容脚本的 `response.error` 已经带着**它自己的**完整解释
  //   （stepfun 实测：「**站点生成卡住**（站点显示「正在准备资源」）——消息**已经发出去了**……」），
  //   而 `hint` 又按**同一个错误码**给了一段几乎一样的解释
  //   ⇒ ⇒ 拼起来是**同一句话说两遍**（回执读起来啰嗦、还让人以为出两个问题）。
  //
  // ⇒ 判据：**hint 的核心结论已经在 error 里** ⇒ 就不再拼 hint。
  //   （用「结论标记」而不是整串比较 —— 文案会变，标记是稳定的。）
  const errorText = response.error || "未知原因";
  const hintAlreadyInError = hint && errorText.includes("**站点生成卡住**");
  const error = new Error(
    hintAlreadyInError
      ? `${where}没能完成这次发送：${errorText}。`
      : `${where}没能完成这次发送：${errorText}。${hint}`,
  );
  // 把失败语义随错误一起带上去。文案只是给人看的，**分流要看 code**
  // （N21）：超时若被当成「可重试」，重试就会把同一句话再发一遍。
  if (response.code) error.code = response.code;
  if (response.sendOutcome) error.sendOutcome = response.sendOutcome;
  if (response.blocker) error.blocker = response.blocker;
  // ★ 「输入框确实被站点清空了」这条正向证据（H-12，2026-11-29）。
  //
  //   它比 `sendOutcome` 的瞬时快照可靠：content-script 在超时后还会继续观察
  //   2 秒输入框有没有变空（站点清空是异步的，超时那一刻读到的是过期值）。
  //   ⇒ 这条为 true 时，「消息确实发出去了」是页面自证的事实，不是猜测。
  //
  //   只挂到 error 上随失败一起传播，**不改分流**：超时仍走 RESUME_WAIT
  //   （retry-policy 的老路径兜底已经接住），重发会污染会话（N21）。
  if (response.inputCleared === true) error.inputCleared = true;
  // N249：等待期遮挡守卫自己抛了几次 —— 只搬证据，不改分流。
  // 「守卫全程瞎」与「站点真的没浮层」在超时回执里长得一模一样，这条把两者分开。
  if (Number.isInteger(response.overlayGuardErrors) && response.overlayGuardErrors > 0) {
    error.overlayGuardErrors = response.overlayGuardErrors;
  }
  // N248：发送动作没有任何效果（clicked/enter 都没发生）。这个错误码已经是
  // SEND_NOT_SUBMITTED ⇒ 走 FAIL，不重试；这里只把「为什么」带下去。
  if (typeof response.sendReason === "string" && response.sendReason) {
    error.sendReason = response.sendReason;
  }
  // ★ 服务端错误码（N72 ①）：这是「站点拒答」与「我们没发出去」的唯一分界。
  //
  // 2026-11-20：kimi 服务端返回 `resource_exhausted`（HTTP 200 + 业务错误码，
  // reason 是 REASON_SERVER_OVERLOADED_FOR_FREE_USER），而回执只写得出
  // 「Response timeout」⇒ 排查的人去调超时、改选择器、查自动化风控 —— 全错。
  //
  // 它与 `sendOutcome` **正交**：
  //   sendOutcome = 我发没发出去（submitted / not-submitted / unknown）
  //   serverError = 对方怎么说（配额 / 过载 / 会话失效 / 4xx）
  if (response.overlay) error.overlay = response.overlay;
  if (response.serverError) {
    error.serverError = response.serverError;
    // 服务端拒答 ⇒ **默认不重试**。重发对配额/过载完全无效，
    // 只会把同一句提示词再发一遍（还烧额度）。
    // 唯一例外：会话失效（unauthenticated）—— 重新登录后重试有意义。
    if (advice && advice.retryable === false) error.notRetryable = true;
  }
  if (Number.isInteger(response.baselineCount)) {
    error.baselineCount = response.baselineCount;
  }
  // 虚拟列表站点的内容基准：只认字符串。缺失/null 时不挂到 error 上，
  // 续等会据此关掉内容通道、退回计数判据（不猜基准）。
  if (typeof response.baselineContent === "string") {
    error.baselineContent = response.baselineContent;
  }
  throw error;
}

/**
 * 校验 AI 步骤取回的正文是**可用的完整回复**，不是流式开头碎片。
 *
 * ## 为什么必须有这一步（2026-11-04 千问真机实锤）
 *
 * `assertAIStepSucceeded` 只看回话信封上的 success 位——而内容脚本
 * 在「太早成功」缺陷下会把流式开头碎片（'收到，'）如实当作 content
 * 交上来，信封照样是 success。于是 8 步 Pack 全部「成功」，
 * 产物却是 7 段碎片 + 1 个空串（空串那个连 output 字段都没进）。
 *
 * 这一步把「内容可用」变成硬闸门：空串 / 纯空白 / 短于阈值
 * （默认 20 字符，`step.config.min_output_length` 可按步骤覆盖）
 * 一律判失败——碎片冒充回复到此为止。
 *
 * 守护：tests/external-user-path.test.mjs 的
 * 「AI 步骤取回流式开头碎片时，整个 Pack 必须失败」。
 *
 * @param {string} content - 内容脚本交上来的正文
 * @param {Object} step - 步骤定义（读 `config.min_output_length`）
 * @param {number|null} targetTabId - 目标标签页（null = 广播）
 * @throws {Error} 内容为空或短于阈值时抛出
 */
function assertUsableAIContent(content, step, targetTabId, baseline = {}) {
  const minLen = step?.config?.min_output_length ?? MIN_AI_CONTENT_LENGTH_DEFAULT;
  if (isUsableAIContent(content, minLen)) return;

  const text = typeof content === "string" ? content.trim() : "";
  const where =
    targetTabId === null || targetTabId === undefined
      ? "页面"
      : `标签页 ${targetTabId}`;
  const error = new Error(
    `${where}取回的 AI 回复不可用（长度 ${text.length} < ${minLen}）：` +
      "回复多半还没生成完就被取走（流式开头碎片）。" +
      "正在同一个会话里继续等（不会重发）；若反复出现，说明该站点的" +
      "「生成中」信号没被认出来，或者这一步本来就该声明更小的 min_output_length。",
  );
  // ★★ 必须挂码（2026-11-24 元宝真机实证）。
  //
  // 不挂码的后果不是「少一条信息」，而是**行为错**：failureStrategy() 落到
  // 兜底 RETRY ⇒ 重发 3 次 ⇒ 会话里 4 条一模一样的提问。
  // 这个错误的语义与 Response timeout 同档：**已经发出去了**（页面有新正文），
  // 只是内容不像完整回复 ⇒ 续等，不重发。
  error.code = AI_CONTENT_TOO_SHORT_CODE;
  // 续等要用**发送前**的基准。附着不上的话，续等会就地快照一次
  // （基准里已经包含那条短回复）⇒ countGrew 恒 false ⇒ 白等满一整个窗口。
  if (Number.isInteger(baseline.baselineCount)) {
    error.baselineCount = baseline.baselineCount;
  }
  if (typeof baseline.baselineContent === "string") {
    error.baselineContent = baseline.baselineContent;
  }
  // 续等**一次**为上限：一次足够分辨「是碎片」还是「站点就答这么短」。
  // 再等下去只是白等——而白等的代价是用户看着进度条不动几分钟。
  error.maxResumeAttempts = 1;
  throw error;
}

/**
 * 记录内容脚本回报的「等待预算来源」（N254 / 报告 §4.2 #7）。
 *
 * 内容脚本的 SEND_TO_AI / WAIT_FOR_RESPONSE 回执现在带 `timeoutMs`、
 * `timeoutSource`（step/settings/platform）、`timeoutClampedFrom`；此前执行器
 * 读完 `content` 就把它们丢了，弹窗回执看不到「这次等多久、为什么是这个数」。
 * 这里暂存到执行上下文，`_executeStep` 收口时写进 `stepResult`。
 *
 * 同时把内容脚本记录的会话内同意卡片处理结果（`consentCards`）带进回执，
 * 方便核对「等待期间扩展有没有自动拒绝卡片」。
 *
 * @param {Object} execution
 * @param {Object} response - chrome.tabs.sendMessage / runtime.sendMessage 的回执
 */
function recordResponseBudget(execution, response) {
  if (!execution || !response) return;
  const result = response.result;
  if (!result || typeof result !== "object") return;
  if (typeof result.timeoutMs === "number" || result.timeoutSource) {
    execution._timeoutBudget = {
      ms: typeof result.timeoutMs === "number" ? result.timeoutMs : null,
      source: result.timeoutSource || null,
      clampedFrom:
        typeof result.timeoutClampedFrom === "number" ? result.timeoutClampedFrom : null,
    };
  }
  if (Array.isArray(result.consentCards) && result.consentCards.length) {
    execution._consentCards = result.consentCards.slice();
  }
}

/**
 * 正则匹配器
 */
class RegexMatcher {
  /**
   * 单次匹配
   * @param {string} pattern - 正则模式
   * @param {string} text - 待匹配文本
   * @param {string} flags - 正则标志 (i, m, g)
   * @returns {Object} { matched, extracts, fullMatch }
   */
  static match(pattern, text, flags = "") {
    try {
      // 处理命名捕获组
      const regex = new RegExp(pattern, flags);
      const match = text.match(regex);

      if (!match) {
        return { matched: false, extracts: {}, fullMatch: null };
      }

      // 提取捕获组
      const extracts = match.groups || {};

      return {
        matched: true,
        extracts,
        fullMatch: match[0],
        index: match.index,
      };
    } catch (error) {
      console.error("RegexMatcher.match error:", error);
      return {
        matched: false,
        extracts: {},
        fullMatch: null,
        error: error.message,
      };
    }
  }

  /**
   * 全部匹配
   * @param {string} pattern - 正则模式
   * @param {string} text - 待匹配文本
   * @param {string} flags - 正则标志 (默认包含 g)
   * @returns {Array<Object>} 匹配结果数组
   */
  static matchAll(pattern, text, flags = "g") {
    try {
      const regex = new RegExp(pattern, flags);
      const matches = [...text.matchAll(regex)];

      return matches.map((match) => ({
        matched: true,
        extracts: match.groups || {},
        fullMatch: match[0],
        index: match.index,
      }));
    } catch (error) {
      console.error("RegexMatcher.matchAll error:", error);
      return [];
    }
  }
}

/**
 * 分支评估器
 */
class BranchEvaluator {
  /**
   * 评估分支条件
   * @param {Object} branch - 分支条件定义
   * @param {Object} execution - 执行上下文
   * @returns {Object} { matched, targetStep, extracts }
   */
  static evaluate(branch, execution) {
    const targetValue = this._getTargetValue(branch.target_field, execution);

    let matched = false;
    let extracts = {};

    switch (branch.condition_type) {
      case "regex_match":
        if (branch.regex_config) {
          const result = RegexMatcher.match(
            branch.regex_config.pattern,
            String(targetValue),
            branch.regex_config.flags || "",
          );
          matched = result.matched;
          extracts = result.extracts;
        }
        break;

      case "contains":
        matched = String(targetValue).includes(branch.condition_value);
        break;

      case "equals":
        matched = String(targetValue) === branch.condition_value;
        break;

      case "exists":
        matched =
          targetValue !== null &&
          targetValue !== undefined &&
          String(targetValue) !== "";
        break;

      case "threshold":
        const numValue = parseFloat(targetValue);
        const threshold = branch.threshold_value || 0;
        matched = !isNaN(numValue) && numValue >= threshold;
        break;

      default:
        console.warn("Unknown condition_type:", branch.condition_type);
        matched = false;
    }

    // 处理否定条件
    if (branch.negate) {
      matched = !matched;
    }

    return {
      matched,
      targetStep: matched ? branch.target_step : null,
      extracts,
    };
  }

  /**
   * 获取目标字段值
   * @param {string} targetField - 目标字段名
   * @param {Object} execution - 执行上下文
   * @returns {any}
   */
  static _getTargetValue(targetField, execution) {
    switch (targetField) {
      case "output":
        return execution.output || {};
      case "input":
        return execution.input || {};
      case "context":
        return execution.context || {};
      case "last_step_output":
        const lastStep = execution.steps[execution.steps.length - 1];
        return lastStep?.output || null;
      default:
        // 支持嵌套字段访问 (如: output.data)
        const parts = targetField.split(".");
        let value = execution;
        for (const part of parts) {
          value = value?.[part];
        }
        return value;
    }
  }
}

/**
 * Pack 执行器
 */
class PackExecutor {
  /**
   * @param {Object} options - 配置选项
   */
  constructor(options = {}) {
    this.packs = new Map();
    this.currentExecution = null;
    this.executionHistory = [];
    this.status = ExecutionStatus.IDLE;
    this.options = {
      maxRetries: 3,
      retryDelay: 1000,
      timeout: 60000,
      ...options,
    };
  }

  /**
   * 验证 runtime_overrides 白名单 (prompt-pack-runtime-style Requirement 2)
   * @param {Object} input - 输入数据
   * @returns {Object} 验证后的合法 overrides
   */
  _validateRuntimeOverrides(input) {
    const overrides = input?.runtime_overrides || {};
    const validOverrides = {};
    const invalidKeys = [];
    const warnings = [];

    for (const [key, value] of Object.entries(overrides)) {
      if (ALLOWED_OVERRIDE_KEYS.includes(key)) {
        validOverrides[key] = value;
      } else {
        invalidKeys.push(key);
        warnings.push(
          `Invalid runtime_override key: '${key}' - not in whitelist`,
        );
      }
    }

    // 记录验证警告 (prompt-pack-runtime-style: "SHALL log validation warnings for audit")
    if (warnings.length > 0) {
      console.warn(
        "[PackExecutor] Runtime override validation warnings:",
        warnings,
      );
    }

    return validOverrides;
  }

  /**
   * 加载 Pack
   * @param {Object} pack - Pack 定义
   */
  loadPack(pack) {
    if (!pack.metadata || !pack.metadata.pack_id) {
      throw new Error("Invalid pack: missing metadata or pack_id");
    }
    this.packs.set(pack.metadata.pack_id, pack);
  }

  /**
   * 用一批 Pack **整体替换**执行器里的 Pack
   *
   * 为什么要有这个口子：Pack 的事实源是 chrome.storage.local["packs"]
   * （service-worker 的 CREATE/UPDATE/DELETE/IMPORT 都写它），
   * 而此前执行器只提供了逐个添加的 loadPack()，**没有任何地方调用它**
   * ⇒ getPack() 恒为 null ⇒ 每次执行都报 "Pack not found: <id>"。
   *
   * 逐个添加的写法在「存储是事实源」这个模型下本来就不该用：
   * 删掉的 Pack 会留在执行器里，删了也还在。
   *
   * @param {Array<Object>} packs
   * @returns {string[]} 实际装进去的 pack_id
   */
  replacePacks(packs) {
    this.packs.clear();
    const loaded = [];
    for (const pack of packs || []) {
      try {
        this.loadPack(pack);
        loaded.push(pack.metadata.pack_id);
      } catch (error) {
        // 单个 Pack 不合法不该让整批都进不来——但要留下痕迹
        console.warn(
          "[PackExecutor] 跳过不合法的 Pack：",
          error.message,
          pack?.metadata?.pack_id || "(无 id)",
        );
      }
    }
    return loaded;
  }

  /**
   * 获取 Pack
   * @param {string} packId
   * @returns {Object|null}
   */
  getPack(packId) {
    return this.packs.get(packId) || null;
  }

  /**
   * 执行 Pack
   * @param {string} packId - Pack ID
   * @param {Object} input - 输入数据
   * @param {Object} [options] - 执行选项
   * @param {number|null} [options.tabId] - 目标标签页 id
   * @returns {Promise<Object>}
   */
  async execute(packId, input = {}, options = {}) {
    // ── 并发锁（2026-12-19）：同一时间只允许一个执行 ──────────────────
    //
    // 此前只有一个执行槽 currentExecution，却没有锁：第二个 execute() 调用
    // 会直接覆盖 currentExecution / status，两个执行互相干扰、结果错配，
    // 而且关闭 popup 后重开或直接发 EXECUTE_PACK 都能绕过按钮禁用触发。
    //
    // 口径：单槽拒绝（不排队、不并行）。第二个请求明确报错并说明可以等它
    // 结束或先取消；正在执行的第一个请求完全不受影响。
    // 注意这里在 any await 之前同步检查并占槽，避免两个调用同时穿过检查。
    if (this.currentExecution) {
      const active = this.currentExecution;
      const error = new Error(
        `已有执行在进行${active?.packId ? `（Pack: ${active.packId}）` : ""}，本次执行已拒绝；` +
          "请等待当前执行结束，或先取消当前执行后再运行。",
      );
      error.code = EXECUTION_IN_PROGRESS_CODE;
      error.activeExecutionId = active?.id || null;
      error.activePackId = active?.packId || null;
      throw error;
    }

    const pack = this.getPack(packId);
    if (!pack) {
      throw new Error(`Pack not found: ${packId}`);
    }

    // 创建执行上下文
    const validatedOverrides = this._validateRuntimeOverrides(input);

    const execution = {
      // ★ 执行级唯一 id（2026-12-18）：AI 步骤的发送幂等键靠它 + step.id 组成。
      //   刷新页面后，内容脚本据此认出「这是同一次执行的同一步」，而不是新发送；
      //   popup 取消时也用它作为 runId（options.runId 由 popup 生成，跨页面可对应）。
      id:
        typeof options.runId === "string" && options.runId
          ? options.runId
          : `exec_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
      packId,
      input,
      runtime_overrides: validatedOverrides, // 存储验证后的合法 overrides
      // 目标标签页：AI 步骤要发到**哪一个**页面上去
      targetTabId: options.tabId ?? null,
      startTime: Date.now(),
      status: ExecutionStatus.RUNNING,
      steps: [],
      output: {},
      errors: [],
      extractedData: {}, // 存储正则提取的数据
      // 会话边界的实际执行情况（fresh_session）。回执里必须看得见
      // 「这一步到底有没有真的开成新会话」——否则「开了新会话」就是一句
      // 无法核验的声明。
      sessionResets: [],
      // ★ 会话能力的用户可见警告（2026-12-19，第七条阻塞缺陷）：
      //   - 站点不支持新建会话（strict 非空会失败 / prefer 沿用旧会话上下文）
      //   - 空会话以 already-empty 推定通过、未验证真实重置（verified:false）
      //   - 其他开新会话失败但仍然继续（prefer 降级）
      // 只追加警告，不改变 strict / prefer 原本的成功/失败结论。
      sessionWarnings: [],
      stepIndex: new Map(), // 步骤 ID 到索引的映射
      // ★ 用户取消标志（2026-12-18）：cancel() 置 true，各执行循环据此尽快停下。
      cancelled: false,
      cancelRequestedAt: null,
    };

    this.currentExecution = execution;
    this.status = ExecutionStatus.RUNNING;

    try {
      // 执行 workflow 步骤
      const workflow = pack.workflow || {};
      const steps = workflow.steps || [];

      // 构建步骤索引映射
      for (let i = 0; i < steps.length; i++) {
        execution.stepIndex.set(steps[i].id, i);
      }

      // 检查是否有分支逻辑
      const hasBranches = steps.some(
        (step) => step.branches && step.branches.length > 0,
      );

      if (hasBranches) {
        // 使用分支执行流程
        await this._executeWorkflowWithBranching(steps, execution);
      } else {
        // 使用传统顺序执行 (向后兼容)
        for (const step of steps) {
          this._throwIfCancelled(execution);
          const stepResult = await this._executeStep(step, execution);
          execution.steps.push(stepResult);

          if (stepResult.output) {
            execution.output[step.output_field || step.id] = stepResult.output;
          }

          if (!stepResult.success) {
            throw new Error(`Step ${step.id} failed: ${stepResult.error}`);
          }
          // ★ 取消检查：最后一步完成后、返回成功之前也要确认没有取消请求。
          this._throwIfCancelled(execution);
        }
      }

      // 标记完成
      execution.status = ExecutionStatus.COMPLETED;
      execution.endTime = Date.now();
      execution.duration = execution.endTime - execution.startTime;
    } catch (error) {
      execution.status = ExecutionStatus.FAILED;
      execution.endTime = Date.now();
      execution.duration = execution.endTime - execution.startTime;
      execution.errors.push({
        message: error.message,
        ...(error.code ? { code: error.code } : {}),
        timestamp: Date.now(),
      });
    } finally {
      // 执行槽释放必须放在 finally：成功、失败、取消，以及任何逃出上面的
      // 异常路径都必须归还执行槽，否则后续所有执行都会被锁永久拒绝（死锁）。
      //
      // 先记录历史；再套一层 finally 保证即使记账自己抛错也会清槽。
      // `currentExecution === execution` 守卫避免误清不是自己的槽位。
      try {
        // 保存历史（滚动窗口：每次执行都存着完整 steps，长命 SW 里不设限会一直涨）
        this.executionHistory.push(execution);
        if (this.executionHistory.length > MAX_EXECUTION_HISTORY) {
          this.executionHistory.shift();
        }
      } finally {
        if (this.currentExecution === execution) {
          this.currentExecution = null;
          this.status = ExecutionStatus.IDLE;
        }
      }
    }

    return execution;
  }

  /**
   * 请求取消当前正在执行的 Pack（2026-12-18）。
   *
   * 只置标志并返回执行信息；真正打断正在进行中的内容脚本等待由
   * service-worker 发送 CANCEL_ACTIVE_WAIT 完成。执行器在步骤之间、
   * 重试之前、等待返回后都会检查 cancelled 标志。
   *
   * @param {string|null} [runId] - popup 传来的执行 id；为空则取消当前任何执行
   * @returns {{cancelled: boolean, reason?: string, executionId?: string,
   *   targetTabId?: number|null, packId?: string, already?: boolean}}
   */
  cancel(runId = null) {
    const execution = this.currentExecution;
    if (!execution) {
      return { cancelled: false, reason: "no-active-execution" };
    }
    if (runId && String(execution.id) !== String(runId)) {
      return {
        cancelled: false,
        reason: "run-mismatch",
        executionId: execution.id,
        targetTabId: execution.targetTabId,
      };
    }
    const already = execution.cancelled === true;
    execution.cancelled = true;
    if (!already) execution.cancelRequestedAt = Date.now();
    return {
      cancelled: true,
      already,
      executionId: execution.id,
      packId: execution.packId,
      targetTabId: execution.targetTabId,
    };
  }

  /** 构造「已取消」错误（不重试） */
  _cancelledError() {
    const error = new Error(
      "已取消执行（用户取消）——后续步骤没有继续，本次执行判为失败。",
    );
    error.code = EXECUTION_CANCELLED_CODE;
    error.notRetryable = true;
    return error;
  }

  /** 执行流中的取消检查点 */
  _throwIfCancelled(execution) {
    if (execution?.cancelled === true) throw this._cancelledError();
  }

  /**
   * 使用分支逻辑执行 workflow
   * @param {Array} steps - 步骤列表
   * @param {Object} execution - 执行上下文
   */
  async _executeWorkflowWithBranching(steps, execution) {
    let currentStepIndex = 0;
    const executedSteps = new Set();
    const maxIterations = steps.length * 3; // 防止无限循环

    while (
      currentStepIndex < steps.length &&
      executedSteps.size < maxIterations
    ) {
      const step = steps[currentStepIndex];

      // 检查是否已执行过 (防止重复执行)
      if (executedSteps.has(step.id)) {
        console.warn(
          `Step ${step.id} already executed, skipping to prevent loop`,
        );
        currentStepIndex++;
        continue;
      }

      // 执行当前步骤
      this._throwIfCancelled(execution);
      const stepResult = await this._executeStep(step, execution);
      execution.steps.push(stepResult);
      executedSteps.add(step.id);

      // 更新 output
      if (stepResult.output) {
        execution.output[step.output_field || step.id] = stepResult.output;
      }

      // ★ 取消优先于 on_error/分支跳转：用户取消后不再继续任何后续步骤。
      this._throwIfCancelled(execution);

      // 处理错误分支
      if (!stepResult.success && step.on_error) {
        const errorStepIndex = execution.stepIndex.get(step.on_error);
        if (errorStepIndex !== undefined) {
          currentStepIndex = errorStepIndex;
          continue;
        }
      }

      // H-02（2026-11-29）：走到这里说明这步失败了、且没有 on_error 分支接管
      // （有接管的在上面已 continue）。此前这里不抛，会静默推进并最终落
      // COMPLETED —— 失败的 Pack 被回成「成功」。对齐顺序路径（:638-640）
      // 的语义：失败必须上抛，由 execute() 的外层 catch 落 FAILED 并留档。
      if (!stepResult.success) {
        throw new Error(`Step ${step.id} failed: ${stepResult.error}`);
      }

      // 确定下一步
      const nextStepId = this._determineNextStep(step, execution);

      if (nextStepId === "end") {
        // 明确结束
        break;
      }

      if (nextStepId) {
        // 跳转到指定步骤
        const nextIndex = execution.stepIndex.get(nextStepId);
        if (nextIndex !== undefined) {
          currentStepIndex = nextIndex;
        } else {
          console.warn(
            `Target step ${nextStepId} not found, continuing sequentially`,
          );
          currentStepIndex++;
        }
      } else {
        // 顺序推进
        currentStepIndex++;
      }
    }

    if (executedSteps.size >= maxIterations) {
      console.warn("Max iterations reached, potential infinite loop detected");
      execution.errors.push({
        message: "Max iterations reached",
        timestamp: Date.now(),
      });
    }
  }

  /**
   * 根据分支条件确定下一步
   * @param {Object} step - 当前步骤
   * @param {Object} execution - 执行上下文
   * @returns {string|null} 下一步 ID 或 null (顺序推进)
   */
  _determineNextStep(step, execution) {
    // 1. 检查显式 next_step
    if (step.next_step) {
      return step.next_step;
    }

    // 2. 检查分支条件
    if (step.branches && step.branches.length > 0) {
      for (const branch of step.branches) {
        const result = BranchEvaluator.evaluate(branch, execution);

        if (result.matched) {
          // 存储提取的数据
          if (result.extracts && Object.keys(result.extracts).length > 0) {
            execution.extractedData = {
              ...execution.extractedData,
              ...result.extracts,
            };
          }

          return result.targetStep;
        }
      }
    }

    // 3. 无分支匹配，顺序推进
    return null;
  }

  /**
   * 执行单个步骤
   * @param {Object} step - 步骤定义
   * @param {Object} execution - 执行上下文
   * @returns {Promise<Object>}
   */
  async _executeStep(step, execution) {
    this._throwIfCancelled(execution);
    // 每步重新收集：不能把上一步的预算来源/卡片记录冒充成这一步的。
    delete execution._timeoutBudget;
    delete execution._consentCards;
    const stepResult = {
      id: step.id,
      name: step.name,
      type: step.type,
      startTime: Date.now(),
      success: false,
      output: null,
      error: null,
      // N8：投递方式标记。判定与 _executeAIStep 的分支同源：
      // targetTabId 非空 ⇒ chrome.tabs.sendMessage 精确投递到那一个标签页；
      // 否则 chrome.runtime.sendMessage 广播——**每一个**内容脚本都会收到并各自发。
      // popup 据此提示「已广播到所有打开的 AI 页面」，否则用户以为只发了一次。
      // local 步骤不投递，null。
      delivery:
        step.type === "local"
          ? null
          : execution.targetTabId != null
            ? "precise"
            : "broadcast",
    };

    // N3：pack 自己声明的 required_fields 缺失（含空串）——确定性失败，
    // 不进重试、不带空洞继续。残句提示词（「主题：。」）出城是最坏一类失败：
    // 报 completed 但内容是残的。这里 fail 该步骤，顺序路径随即中止整个执行。
    const missing = this._missingRequiredFields(step, execution);
    if (missing.length) {
      stepResult.error = `缺少必填输入: ${missing.join(", ")}`;
      stepResult.endTime = Date.now();
      stepResult.duration = stepResult.endTime - stepResult.startTime;
      return stepResult;
    }

    // ── 声明了但本执行器不实现的字段（N171 / 2026-12-18 schema 一致性）──
    //
    // `ai_models: ["qianwen"]` 在 **Python 执行器**里是有作用的：它会关掉其余
    // provider 并走 ConsensusEngine（`pack_executor_mvp.py:167`）。本执行器
    // （Chrome 侧）没有这条路径 —— 投递目标只看用户当前活动标签页。
    // `parallel: true` 同理：Chrome 执行器逐步骤顺序执行，没有并行调度。
    //
    // 于是同一个 Pack 在两个执行器上语义不同，而且 Chrome 侧是**静默**不同：
    // 声明了千问、跑在元宝上，8 步照样全成功，回执里一个字都没有。
    // 「看起来有约束、实际没有」正是这一类字段最坏的地方。
    //
    // 这里不改行为（强行按 ai_models 选站 / 并行会直接拒绝用户现有 Pack），
    // 但把差异**明确写进回执**（并说明「当前不支持、该字段未生效」），
    // 由 popup 在状态栏一并提示用户。
    const unimplemented = [];
    if (Array.isArray(step.ai_models) && step.ai_models.length) {
      unimplemented.push({
        field: "ai_models",
        declared: step.ai_models.slice(),
        reason:
          "当前 Chrome 扩展执行器按当前活动标签页投递，不支持 ai_models 指定模型/站点（Python 执行器才用它选 provider / 走共识引擎）；该字段未生效",
      });
    }
    if (step.parallel === true) {
      unimplemented.push({
        field: "parallel",
        declared: true,
        reason:
          "当前 Chrome 扩展执行器逐步骤顺序执行，不支持 parallel 并行；该字段未生效，本步骤仍按顺序执行",
      });
    }
    if (unimplemented.length) stepResult.unimplemented = unimplemented;

    // N258：记住**最后一个**失败对象 —— 重试循环结束后它已经不在了，
    // 而它的诊断字段（inputCleared / overlayGuardErrors）是唯一能解释
    // 「为什么这次失败长这样」的东西。见文件顶部的 failure-notes 导入注释。
    let lastFailure = null;

    try {
      switch (step.type) {
        case "local":
          stepResult.output = await this._executeLocalStep(step, execution);
          break;

        case "ai":
        case "analysis":
        case "generation":
        case "validation":
        case "fusion":
        case "tracking":
          stepResult.output = await this._executeAIStep(step, execution);
          break;

        default:
          throw new Error(`Unknown step type: ${step.type}`);
      }

      // ★ 步骤执行期间收到取消（例如 AI 等待被中止 / 刚返回就点了取消）
      //   ⇒ 这一步按失败收口，不再继续后续重试或步骤。
      this._throwIfCancelled(execution);

      stepResult.success = true;
    } catch (error) {
      stepResult.error = error.message;
      lastFailure = error;
      // ★ 失败语义/诊断落进回执：错误码决定后台是否重试，blocker 区分
      //   验证码挑战与登录要求（2026-12-18）。
      if (error.code) stepResult.code = error.code;
      if (error.blocker) stepResult.blocker = error.blocker;
      // ★ 服务端错误码落到 stepResult（N72 ①）：回执里要能一眼看到
      // 「服务端说了什么」，而不只是「我们等超时了」。
      if (error.serverError) stepResult.serverError = error.serverError;
      if (error.overlay) stepResult.overlay = error.overlay;
      // 文案分层的另一半（N168）：`error.message` 只说该做什么，
      // 排查用的 tabId + 原始 message 走这里，跟着回执一起留档。
      // 没有它，「连不上」就只剩一句面向用户的话，而这句话对定位毫无用处。
      if (error.diag) stepResult.diag = error.diag;

      // ── 重试前的语义分流（N21 的根治）─────────────────────────────
      //
      // 改之前这里是一段**不看错误语义**的重试：失败就再跑一遍这一步。
      // 对 AI 步骤来说「再跑一遍」= 把同一句提示词**再发一次**。
      //
      // 而超时的语义是「**已经发出去了**，只是没等到回复」，不是「没发出去」。
      // 于是重试把超时放大成：会话里多一条重复提问、AI 再答一遍、烧双倍额度。
      // 2026-11-11 chatglm 的耗时指纹就是这么读出来的——step_2 用了 170.7s
      // （≈60+60+50.7）、step_7 用了 151.3s（≈60+60+31.3），errors 却是空的，
      // 说明中途至少重发过一次，只是重发后碰巧等到了回复。
      //
      // 现在：超时走「续等」——让页面盯着同一个会话继续等，**不重发**。
      const strategy = failureStrategy(error);
      const resumeOnly = strategy === FAILURE_STRATEGY.RESUME_WAIT;
      const retryable =
        strategy !== FAILURE_STRATEGY.FAIL && step.retry !== false;

      if (resumeOnly && execution.targetTabId == null) {
        // 广播投递：不知道该让哪一个页面续等。
        // 宁可失败，也不重发——重发是**确定的**副作用，等不到只是慢。
        //
        // ⚠️ 措辞不能说「超时后不重发」（2026-11-24 改）：走这条分支的
        //   不只是超时，还有「正文太短」——它压根没有超时，写「超时后」
        //   会让人以为上一步是等不到，排查方向立刻偏。
        stepResult.error =
          `${error.message}（**不重发**：重发会在会话里留下重复提问。` +
          "本次是广播投递，后台不知道该让哪一个页面续等——" +
          "请让扩展精确投递到目标标签页后重试。）";
      } else if (retryable) {
        // 续等与重发的次数**不该一样**：重发是「这次没成，再来一次」，
        // 每次都在会话里多一条提问；续等只是「接着等同一个回复」，
        // 次数多了纯白等。所以允许错误自己收紧上限（`maxResumeAttempts`）。
        // 目前只有「正文太短」用它——一次足够分辨「是碎片」还是「站点就这么短」。
        // N255：`step.retries || maxRetries` 会把**显式 0** 吞掉 ——
        // Pack 作者写 retries:0 表示「这一步别重试」，却会拿到全局默认的 3 次
        // ⇒ 重发 3 次 = 会话里 3 条重复提问（这个项目最贵的错误）。
        // 只有「没写」才回落到全局值；写 0 就是 0。
        const attemptCap = Number.isInteger(step.retries) ? step.retries : this.options.maxRetries;
        const retries =
          resumeOnly && Number.isInteger(error.maxResumeAttempts)
            ? Math.max(1, Math.min(attemptCap, error.maxResumeAttempts))
            : attemptCap;
        for (let i = 0; i < retries; i++) {
          if (execution.cancelled) {
            const cancelledError = this._cancelledError();
            stepResult.error = cancelledError.message;
            if (cancelledError.code) stepResult.code = cancelledError.code;
            lastFailure = cancelledError;
            break;
          }
          try {
            await this._delay(this.options.retryDelay);
            if (execution.cancelled) throw this._cancelledError();
            stepResult.output = resumeOnly
              ? await this._resumeWaitForResponse(
                  step,
                  execution,
                  error.baselineCount,
                  error.baselineContent,
                )
              : await this._executeStepByType(step, execution);
            if (execution.cancelled) throw this._cancelledError();
            stepResult.success = true;
            stepResult.error = null;
            if (resumeOnly) stepResult.resumeAttempts = i + 1;
            else stepResult.retryAttempts = i + 1;
            break;
          } catch (retryError) {
            stepResult.error = retryError.message;
            // 续等不是重发：分开计数，失败附注才不会把「只发了 1 次、续等 2 次」
            // 说成「共尝试 2 次」（报告 §4.2 #2 / #7）。
            if (resumeOnly) stepResult.resumeAttempts = i + 1;
            else stepResult.retryAttempts = i + 1;
            lastFailure = retryError;
            if (retryError.code) stepResult.code = retryError.code;
            // ★ N255：重试途中失败的**语义可能已经变了**。
            //
            //   第 1 次是「输入框找不到」（可重发）；第 2 次可能已经是
            //   「页面明确拒答」/「站点生成卡住」/「没发出去」——这几类**重发无效**，
            //   继续循环就是把同一句提示词再发一遍（会话里留重复提问 + 烧额度）。
            //
            //   旧代码只在**进入循环前**分流一次，之后不再看新错误的语义
            //   ⇒ 一轮最多能重发 3 次无效请求。这里补上「边重试边重新分流」。
            if (
              execution.cancelled ||
              retryError.code === EXECUTION_CANCELLED_CODE ||
              failureStrategy(retryError) === FAILURE_STRATEGY.FAIL
            ) {
              if (execution.cancelled || retryError.code === EXECUTION_CANCELLED_CODE) {
                const cancelledError = this._cancelledError();
                stepResult.error = cancelledError.message;
                stepResult.code = cancelledError.code;
                lastFailure = cancelledError;
              } else {
                stepResult.error =
                  `${retryError.message}（第 ${i + 1} 次尝试后停止：这一类失败重发无效）`;
              }
              break;
            }
          }
        }
      }
    }

    // N254 / 报告 §4.2 #7：把内容脚本回报的等待预算来源与同意卡片处理记录
    // 带进回执（成功/失败都带；没有回报时不写，老回执形状不变）。
    if (execution._timeoutBudget) {
      const budget = execution._timeoutBudget;
      if (budget.ms !== null) stepResult.timeoutMs = budget.ms;
      if (budget.source) stepResult.timeoutSource = budget.source;
      if (budget.clampedFrom !== null) stepResult.timeoutClampedFrom = budget.clampedFrom;
    }
    if (Array.isArray(execution._consentCards) && execution._consentCards.length) {
      stepResult.consentCards = execution._consentCards;
    }

    // 产出长度上限（N169 → 2026-12-18 schema 一致性修复）：按声明硬截断。
    //
    // 之前只把上限写进提示词并在回执记 output_oversize，产出原文不改 ——
    // Pack 作者声明的是「最多 N 字符」，实际却可能收到更长文本。现在超长时
    // 把 stepResult.output 截到前 cap 个字符，同时在回执保留
    // output_oversize: { declared, actual }（actual 是截断前长度），让下游步骤、
    // execution.output、弹窗产出与导出 JSON 拿到的是同一个受限结果。
    // 放在重试循环之后统一处理：首次成功与重试成功走同一条截断路径。
    if (stepResult.success) {
      const cap = this._resolveOutputCap(step);
      if (cap && typeof stepResult.output === "string" && stepResult.output.length > cap) {
        const actual = stepResult.output.length;
        stepResult.output = stepResult.output.slice(0, cap);
        stepResult.output_oversize = { declared: cap, actual };
      }
    }

    // N258：把诊断折进文案 —— 这是**唯一**会到达人眼的通道。
    //
    //   失败时 `execution.errors[0].message` 会经 `recordRun()` 存进
    //   `runHistory`，设置页「执行历史」直接显示；除此之外所有结构化字段
    //   （diag / serverError / overlayGuardErrors / inputCleared / retryAttempts）
    //   都**没有任何消费者**。只把证据搬到内存对象上，等于没搬。
    if (!stepResult.success) {
      stepResult.error = withFailureNotes(
        stepResult.error,
        failureNotes(lastFailure, {
          retryAttempts: stepResult.retryAttempts,
          resumeAttempts: stepResult.resumeAttempts,
        }),
      );
    }
    stepResult.endTime = Date.now();
    stepResult.duration = stepResult.endTime - stepResult.startTime;

    return stepResult;
  }

  /**
   * 根据类型执行步骤
   */
  async _executeStepByType(step, execution) {
    switch (step.type) {
      case "local":
        return this._executeLocalStep(step, execution);
      case "ai":
      case "analysis":
      case "generation":
      case "validation":
      case "fusion":
      case "tracking":
        return this._executeAIStep(step, execution);
      default:
        throw new Error(`Unknown step type: ${step.type}`);
    }
  }

  /**
   * 执行本地步骤
   * @param {Object} step
   * @param {Object} execution
   * @returns {Promise<any>}
   */
  async _executeLocalStep(step, execution) {
    // 本地步骤：处理数据、转换格式等
    const config = step.config || {};
    const inputFields = step.input_fields || [];

    // 收集输入数据
    const inputData = {};
    for (const field of inputFields) {
      inputData[field] = execution.input[field] || execution.output[field];
    }

    // 简单的数据处理逻辑
    if (config.operation === "merge") {
      return { ...inputData };
    }

    return inputData;
  }

  /**
   * 检查 pack 声明的 config.required_fields 是否齐备（N3）。
   *
   * 空串/纯空白也算缺——`execution.input[field] || ...` 这类取值会把空串
   * 静默吞成 undefined，popup 留空提交时残句就是这么产生的。
   * 值从 input + 上游 output 的并集里找（步骤输入两处都可能来）。
   *
   * @param {Object} step
   * @param {Object} execution
   * @returns {string[]} 缺失的字段名
   */
  _missingRequiredFields(step, execution) {
    const required = (step.config || {}).required_fields || [];
    const pool = { ...(execution.output || {}), ...(execution.input || {}) };
    return required.filter((field) => {
      const value = pool[field];
      if (value === undefined || value === null) return true;
      if (typeof value === "string" && value.trim() === "") return true;
      return false;
    });
  }

  /**
   * 执行 AI 步骤
   * @param {Object} step
   * @param {Object} execution
   * @param {number|null} execution.targetTabId - 目标标签页（null = 广播）
   * @returns {Promise<any>}
   */
  async _executeAIStep(step, execution) {
    // AI 步骤：需要与 AI 平台交互
    // 这里发送消息给 content script 执行
    this._throwIfCancelled(execution);
    const config = step.config || {};

    // 构建提示词
    const prompt = this._buildPrompt(step, execution);

    // 发送消息到 content script
    //
    // 发到**哪一个**页面上去，这件事以前是含糊的：
    // 用 `chrome.runtime.sendMessage` 发 ⇒ 扩展里**每一个**内容脚本都会收到
    // ⇒ 用户开着 3 个 AI 页面时，提示词会在 3 个页面里各发一次
    // （聊天记录凭空多出三条，对第一次用的人来说是「这扩展在乱发消息」）。
    //
    // 所以：**已知目标标签页时一律用 `chrome.tabs.sendMessage` 精确投递**；
    // 不知道目标标签页时才退回广播，并在结果里标明是广播。
    const targetTabId = execution.targetTabId;

    // ★ 发送幂等键（2026-12-18）：同一次执行 + 同一个步骤在重试/刷新后仍是同一个
    //   sendId ⇒ 内容脚本的发送日志能认出「已经发过」，拒绝第二次发送。
    const executionId = execution.id || `exec_${execution.startTime ?? "adhoc"}`;
    const sendId = `${executionId}:${step.id}`;

    // ── 会话边界（Pack 声明的 fresh_session）────────────────────────
    //
    // deepseek / longcat 的 step_8 在同一会话里跑到第 8 轮时撞墙：deepseek
    // 答案超出 4×180s 窗口，longcat 直接报「服务出错」。隔离实验把那条
    // 2437 字的 fusion 提示词原样发进**全新会话** —— 21 秒答完、1481 字。
    // ⇒ 提示词没问题，**长会话是变量**。
    //
    // 所以「这一步该不该继续背着前面几轮的上下文」变成 Pack 的显式声明，
    // 而不是执行器的默认假设。默认不开——共用会话对某些 Pack 是有意义的
    // （例如「把上面那版再改短一点」），只有自足的步骤才该声明。
    if (step.fresh_session) {
      await this._resetSession(execution, step);
      this._throwIfCancelled(execution);
    }

    if (targetTabId !== null && targetTabId !== undefined) {
      let response;
      try {
        // 注意：消息体是**内联**写的字面量，不是提前存进变量。
        // 静态护栏（tests/extension-wiring.test.mjs）要能从调用点
        // 直接看出发的是哪种消息——存进变量它就看不出来了。
        response = await chrome.tabs.sendMessage(targetTabId, {
          type: "SEND_TO_AI",
          prompt,
          config,
          // N254：设置页的「执行超时」此前写进 this.options.timeout 后**没人读**，
          // 那个控件是死的。这里显式传下去；内容脚本按 max(用户值, 站点底线) 解析，
          // 调大立刻生效，调小被站点底线挡住但会在回执里带 timeoutClampedFrom。
          settingsTimeout: this.options.timeout,
          // 幂等键：刷新后的页面据此看出是「同一次执行的同一步」，不是新发送。
          executionId,
          stepId: step.id,
          sendId,
          // 用户取消时后台用同一个 id 通知内容脚本中止等待（2026-12-18）。
          runId: executionId,
        });
      } catch (error) {
        // 最常见的原因：那个标签页不是受支持的 AI 站点，
        // 或者页面在扩展装好之前就打开着（内容脚本没注入）。
        //
        // ── 文案分两层（N168）──────────────────────────────────────
        //
        // 用户看到的（`error.message`，最终进状态栏）**只说该做什么**：
        // 原来的写法把 `标签页 1785715469` 和 Chrome 原文
        // `Could not establish connection. Receiving end does not exist.`
        // 一起塞进状态栏 —— 一个用户从没见过的数字加一句浏览器内部错误。
        // 那句原文的意思其实是「页面里没有我的接收端」，用户能做的最有效的
        // 动作只有一个：刷新。所以只留这个动作。
        //
        // 排查需要的（tabId + 原始 message）走 `error.diag`，由上层
        // `_executeStep` 落到 `stepResult.diag`，跟着执行回执一起存下来 ——
        // 比 `console.warn` 更可靠：Service Worker 一睡，console 就没了，
        // 而这条信息恰恰是「为什么没连上」唯一的现场。
        console.warn(
          `[pack-executor] tabs.sendMessage 失败 tabId=${targetTabId}: ${error.message}`,
        );
        // ★ 2026-12-18：若页面在等待回话时刷新/跳转，消息通道会以「closed before
        //   a response was received」关闭。旧路径把它当普通错误走了 RETRY ⇒
        //   在刷新后的页面里把同一句提示词再发一遍（重复提问 + 假成功）。
        //   这里识别为导航打断：直接判失败、不重试。
        const navError = navigationInterruptError(error, targetTabId);
        if (navError) throw navError;
        const friendly = new Error(
          "这个页面不是受支持的 AI 站点，或者扩展装好后它重新加载过。" +
            "刷新一次这个页面，再跑一次；仍然失败就换一个 AI 站点标签页。",
        );
        friendly.diag = {
          stage: "tabs.sendMessage",
          tabId: targetTabId,
          raw: error.message,
        };
        throw friendly;
      }
      // 先记下预算来源/卡片记录（成功与失败回执都能带上）。
      recordResponseBudget(execution, response);
      // 消息**送达**了，但内容脚本可能报告自己没干成活
      // （例如页面上是登录墙，提示词压根没发出去）。
      // 这一步在 try/catch **外面**——否则它的错误信息会被
      // 上面的「无法把提示词发到标签页」再包一层，读起来像消息没送到。
      assertAIStepSucceeded(response, targetTabId);
      const content = response?.result?.content ?? "";
      // 基准随成功信封一起回来（2026-11-24 加）：没有它，下面的
      // assertUsableAIContent 抛错时就带不出「发送前的条数」，
      // 续等只能就地快照 ⇒ countGrew 恒 false ⇒ 白等满一整个超时窗口。
      assertUsableAIContent(content, step, targetTabId, {
        baselineCount: response?.result?.baselineCount,
        baselineContent: response?.result?.baselineContent,
      });
      this._throwIfCancelled(execution);
      return content;
    }

    // 没有目标标签页：广播。**每个**内容脚本都会收到并各自执行。
    const response = await chrome.runtime.sendMessage({
      type: "SEND_TO_AI",
      prompt,
      config,
      settingsTimeout: this.options.timeout,
      // 广播路径同样带幂等键（多个内容脚本各自执行时按同一 sendId 记日志）。
      executionId,
      stepId: step.id,
      sendId,
      runId: executionId,
    });
    recordResponseBudget(execution, response);
    assertAIStepSucceeded(response, null);
    const content = response?.result?.content ?? "";
    assertUsableAIContent(content, step, null, {
      baselineCount: response?.result?.baselineCount,
      baselineContent: response?.result?.baselineContent,
    });
    this._throwIfCancelled(execution);
    return content;
  }

  /**
   * 开新会话（Pack 步骤声明 `fresh_session` 时，在发送**之前**调用）。
   *
   * ## 两档语义，差别只在「开不成」时怎么办
   *
   * | 取值 | 开不成时 | 给谁用 |
   * |---|---|---|
   * | `true` / `"strict"` | **这一步直接失败**，一条提示词都不发 | 真的必须隔离会话的 Pack（例如前一步的上下文会污染后一步） |
   * | `"prefer"` | 记一条 `available:false` 后**照常发送**（行为与修复前一致） | 想拿收益但不愿为此让站点跑不通的 Pack |
   *
   * 为什么要有 `prefer`：2026-11-11 实测发现 5 个活跃站里只有
   * chatglm（`div.new-session`）与文心（`div.new-dialog-container-plain`）
   * 有可识别的「新对话」入口；千问是纯 Tailwind 类名，元宝/Kimi 压根不用
   * 这个措辞。若一律 strict，一个结构性优化会直接把这几个**本来跑得通**的
   * 站点打成 7/8。宁可降级也要降级得**可见**：`sessionResets` 会随回执落盘。
   *
   * @param {Object} execution
   * @param {Object} step
   * @returns {Promise<void>} 结果写进 `execution.sessionResets`
   * @throws {Error} strict 模式下没开成
   */
  async _resetSession(execution, step) {
    const mode =
      step.fresh_session === "prefer" ? "prefer" : "strict";
    const targetTabId = execution.targetTabId;
    const base = { stepId: step.id, mode };

    if (targetTabId === null || targetTabId === undefined) {
      const reason =
        "本次是广播投递，后台不知道该让哪一个页面开新会话。请让扩展精确投递到目标标签页。";
      if (mode === "strict") {
        const error = new Error(`步骤 ${step.id} 声明了 fresh_session，但${reason}`);
        error.code = "FRESH_SESSION_UNSUPPORTED";
        throw error;
      }
      this._recordSessionReset(execution, {
        ...base,
        available: false,
        strategy: "unsupported-broadcast",
        reason,
      });
      return;
    }

    let record;
    try {
      const response = await chrome.tabs.sendMessage(targetTabId, {
        type: "NEW_SESSION",
        strict: mode === "strict",
      });
      if (response && response.success === false) {
        const error = new Error(
          `标签页 ${targetTabId} 开新会话失败：${response.error || "未知原因"}。`,
        );
        if (response.code) error.code = response.code;
        // 内容脚本在失败信封里带回平台与会话能力（旧版内容脚本可能没有）。
        error.platformId = response.platformId ?? null;
        error.capability =
          response.sessionCapability ??
          (error.platformId ? getSessionCapability(error.platformId) : null);
        error.strategy = response.code === "NEW_SESSION_CONTROL_NOT_FOUND" ? "none" : "failed";
        throw error;
      }
      const result = response?.result ?? {};
      const merged = {
        ...base,
        available: result.available !== false,
        ...result,
      };
      // 能力声明以内容脚本带回的为准；缺省时按 platformId 从矩阵补。
      const platformId =
        merged.platformId ?? response?.platformId ?? null;
      const capability =
        merged.capability ??
        response?.sessionCapability ??
        (platformId ? getSessionCapability(platformId) : null);
      record = {
        ...merged,
        ...(platformId ? { platformId } : {}),
        ...(capability ? { capability } : {}),
        // 只有明确 verified:true 才算已验证；already-empty / 未回报一律 false。
        verified: merged.verified === true,
      };
    } catch (error) {
      if (mode === "strict") {
        // strict 失败也要留下会话边界记录与警告：失败回执里必须看得出
        // 「这是站点不支持新建会话 / 没验证」而不只是一句普通步骤失败。
        this._recordSessionReset(execution, {
          ...base,
          available: false,
          verified: false,
          strategy: error.strategy || "failed",
          reason: error.message,
          ...(error.platformId ? { platformId: error.platformId } : {}),
          ...(error.capability ? { capability: error.capability } : {}),
        });
        const wrapped = new Error(
          `${error.message}这一步声明了 fresh_session —— 宁可不发，也不把提示词发进旧会话。`,
        );
        if (error.code) wrapped.code = error.code;
        throw wrapped;
      }
      record = {
        ...base,
        available: false,
        verified: false,
        strategy: "failed",
        reason: error.message,
        ...(error.platformId ? { platformId: error.platformId } : {}),
        ...(error.capability ? { capability: error.capability } : {}),
      };
    }

    this._recordSessionReset(execution, record);
  }

  /**
   * 会话边界的结果落进 `execution.sessionResets`（回执里可见）。
   * 降级时必须出声——否则「开了新会话」与「没开成」在证据上长得一样。
   *
   * @param {Object} execution
   * @param {Object} record
   */
  _recordSessionReset(execution, record) {
    // 能力声明尽量补齐：record 里没带就按 platformId 从矩阵取（单一事实源）。
    const capability =
      record.capability && typeof record.capability === "object"
        ? record.capability
        : record.platformId
          ? getSessionCapability(record.platformId)
          : null;
    const normalized = {
      ...record,
      ...(capability ? { capability } : {}),
      // 只有明确 verified:true 才算已验证；缺失/推定一律 false。
      verified: record.verified === true,
    };
    if (!Array.isArray(execution.sessionResets)) execution.sessionResets = [];
    execution.sessionResets.push(normalized);

    if (!Array.isArray(execution.sessionWarnings)) execution.sessionWarnings = [];
    const warnings = [];
    if (capability && capability.supportsNewSession === false) {
      // 站点能力层面的警告：不管这次是 strict 失败还是 prefer 降级/空会话推定，
      // 都要明确告诉用户「这个站点开不了新会话」以及两种模式的后果。
      warnings.push({
        code: "FRESH_SESSION_SITE_UNSUPPORTED",
        stepId: record.stepId,
        mode: record.mode,
        platformId:
          normalized.platformId ?? capability.platformId ?? null,
        message:
          `步骤 ${record.stepId}：${describeFreshSessionLimitation(capability)}` +
          `（本次 fresh_session="${record.mode}"）。`,
      });
    } else if (!normalized.available) {
      warnings.push({
        code: "FRESH_SESSION_NOT_AVAILABLE",
        stepId: record.stepId,
        mode: record.mode,
        platformId: normalized.platformId ?? null,
        message:
          `步骤 ${record.stepId} 未能新建会话` +
          `（${record.reason || record.strategy || "未知原因"}）：` +
          (record.mode === "prefer"
            ? "prefer 已沿用旧会话上下文继续发送"
            : "strict 已按失败处理、未发送提示词") +
          "。",
      });
    }
    if (normalized.available && normalized.verified === false) {
      warnings.push({
        code: "FRESH_SESSION_UNVERIFIED",
        stepId: record.stepId,
        mode: record.mode,
        platformId: normalized.platformId ?? null,
        message:
          `步骤 ${record.stepId} 以「${normalized.strategy || "unknown"}」推定通过，` +
          `但未验证真实重置（verified:false）——` +
          "这是推定，不是已确认的全新会话。",
      });
    }
    for (const warning of warnings) {
      execution.sessionWarnings.push(warning);
      console.warn(`[pack-executor] ${warning.message}`);
    }

    if (!record.available) {
      console.warn(
        `[pack-executor] 步骤 ${record.stepId} 未能开新会话` +
          `（${record.reason || record.strategy || "未知原因"}）——` +
          `按 fresh_session="${record.mode}" 继续，行为与修复前一致。`,
      );
    }
  }

  /**
   * 续等：不重发，让页面继续盯着**同一个**会话等回复（N21）。
   *
   * ## 和 `_executeAIStep` 的区别只有一个动作
   *
   * `_executeAIStep` 是先注入、再点发送、再等——三步。续等**不碰前两步**，
   * 只让内容脚本把「等」继续下去。这一字之差就是会话里有没有重复提问。
   *
   * ## 为什么要带 `baselineCount`
   *
   * 页面判完成用的 `countGrew` 是 `currentCount > initialCount`。
   * 续等如果让页面重新数一次 `initialCount`，而回复恰好在「超时」与
   * 「续等开始」之间落地，就会变成「拿已经含回复的条数当基准」⇒
   * `countGrew` 恒 false ⇒ 白等满一整个超时窗口。
   * 所以必须把**发送前**那个数带回去（见 retry-policy.resolveInitialCount）。
   *
   * @param {Object} step - 步骤定义（读 `config.timeout`，不设则内容脚本按站点例外表回落）
   * @param {Object} execution - 执行上下文（读 `targetTabId`）
   * @param {number|undefined} baselineCount - 发送前的消息条数
   * @param {string|undefined} baselineContent - 发送前的最新正文（虚拟列表站点才有）
   * @returns {Promise<string>} 取回的正文
   * @throws {Error} 没有目标标签页 / 没有基准条数 / 续等又超时
   */
  async _resumeWaitForResponse(step, execution, baselineCount, baselineContent) {
    const targetTabId = execution.targetTabId;
    if (targetTabId === null || targetTabId === undefined) {
      // 调用方已经拦过这种情况，这里再兜一次：静默退化成「重新数」是最坏的
      const error = new Error(
        "无法续等：本次是广播投递，不知道该让哪一个页面继续等。",
      );
      error.code = "RESUME_WAIT_NO_TARGET";
      throw error;
    }
    if (!Number.isInteger(baselineCount) || baselineCount < 0) {
      // 没有基准条数就续等 = 重新快照 = countGrew 恒 false = 白等。
      // 与其假装在等，不如如实报出来（调用方据此判失败）。
      const error = new Error(
        "无法续等：内容脚本没有报告发送前的消息条数（baselineCount），" +
          "重新数会把已经落地的回复算进基准，导致永远等不到完成。",
      );
      error.code = "RESUME_WAIT_NO_BASELINE";
      throw error;
    }

    this._throwIfCancelled(execution);
    const response = await chrome.tabs.sendMessage(targetTabId, {
      type: "WAIT_FOR_RESPONSE",
      // 不传 timeout 时内容脚本按 PLATFORM_RESPONSE_TIMEOUT 回落，
      // 与第一次发送用的是同一个上限——不用在这里复制一份站点表。
      timeout: step?.config?.timeout,
      // N254：续等也要带上设置页的上限，否则「首次等 180s、续等只等 60s」。
      settingsTimeout: this.options.timeout,
      baselineCount,
      // 内容基准必须跟着续等一路走：丢了就等于把内容通道关掉，
      // 虚拟列表站点第二次续等又会退化成「计数不涨 ⇒ 假超时」。
      baselineContent,
      // 续等同样可被用户取消（2026-12-18）。
      runId: execution.id ?? null,
    }).catch((error) => {
      // ★ 2026-12-18：续等期间页面刷新同样会让消息通道关闭。旧路径把它当普通
      //   错误走 RETRY ⇒ 首次发送已发过、这里又重发一次。识别为导航打断：直接
      //   判失败、不重发。
      const navError = navigationInterruptError(error, targetTabId);
      throw navError || error;
    });
    recordResponseBudget(execution, response);
    assertAIStepSucceeded(response, targetTabId);
    const content = response?.result?.content ?? "";
    // 续等回来的正文还要过同一道长度闸（碎片可能续等之后仍是碎片）。
    // 基准照传：再失败时错误里仍带着「发送前」的数，语义依然是「可续等」。
    assertUsableAIContent(content, step, targetTabId, { baselineCount, baselineContent });
    this._throwIfCancelled(execution);
    return content;
  }

  /**
   * 构建提示词
   * @param {Object} step
   * @param {Object} execution
   * @returns {string}
   */
  /**
   * 模板变量值转字符串（N4）。
   *
   * `prompt.replace(..., value)` 遇到对象会隐式调用 String(value) ⇒ 字面量
   * [object Object] 进提示词。对象/数组走 JSON.stringify，其余走 String()；
   * 非字符串值一律 console.warn 留痕（pack 作者据此发现自己的模板在消费对象）。
   *
   * @param {string} key - 变量名（仅用于告警）
   * @param {any} value
   * @returns {string}
   */
  _stringifyVarValue(key, value) {
    if (typeof value === "string") return value;
    console.warn(
      `[pack-executor] 模板变量 {{${key}}} 的值不是字符串（${typeof value}），已序列化后替换`,
    );
    if (value === null) return "null";
    if (typeof value === "object") {
      try {
        return JSON.stringify(value);
      } catch {
        return String(value);
      }
    }
    return String(value);
  }

  _buildPrompt(step, execution) {
    const template = step.prompt_template || "";
    const input = execution.input || {};
    const output = execution.output || {};
    const overrides = execution.runtime_overrides || {};
    const vars = { ...output, ...input };

    // 模板替换 - 优先使用 runtime_overrides 白名单字段
    let prompt = template;

    // 1. 替换 runtime_overrides 字段 (白名单约束)
    for (const key of ALLOWED_OVERRIDE_KEYS) {
      if (overrides[key] !== undefined) {
        prompt = prompt.replace(
          new RegExp(`{{${key}}}`, "g"),
          this._stringifyVarValue(key, overrides[key]),
        );
      }
    }

    // 2. 替换其他变量字段 (上游 output + 初始 input)
    for (const [key, value] of Object.entries(vars)) {
      if (key !== "runtime_overrides" && value !== undefined) {
        prompt = prompt.replace(
          new RegExp(`{{${key}}}`, "g"),
          this._stringifyVarValue(key, value),
        );
      }
    }

    // 3. 长度约束写进提示词（N169）
    //
    // 背景：`xiaohongshu-knowledge-creator` 的 step_2_hook 结尾原话是
    // 「**只输出这一句开头。**」，模型仍然追加了 30 字反问
    //（「要不要我接着按…继续拆 REA？」）。也就是说**提示词挡不住这件事**，
    // 光靠「写得再清楚一点」是无效的方向。
    //
    // 所以约束变成 Pack 的可选声明 `max_output_chars`，执行器做两件事：
    //   ① 把数字**字面写进提示词**（模型对具体数字的遵守率高于形容词）；
    //   ② 回来后超长则按声明硬截断产出，并在回执记 `output_oversize`
    //      （见 _executeStep）。
    //
    // 不失败：一段超长但仍可用的产出不该整体作废；但也不放任超长，
    // 按作者声明的上限截断，使声明与实际产出一致。
    const cap = this._resolveOutputCap(step);
    if (cap) {
      prompt +=
        `\n\n【长度硬约束】最多 ${cap} 个字符，只输出要求的内容本身。` +
        `不要追问、不要反问、不要提议下一步、不要解释你在做什么。`;
    }

    return prompt;
  }

  /**
   * 读出这一步声明的输出长度上限（N169）
   *
   * 只认**正整数**。字符串 `"80"` 也认（Pack 是手写 JSON，作者不一定记得写数字），
   * 但 `0` / 负数 / 小数 / 非数字一律当没声明 —— 一个被读错的阈值比没有阈值更坏：
   * 它会让每一步都报超长（`0`），或者永远不报（`NaN` 比较恒为 false）。
   *
   * @param {Object} step
   * @returns {number|null}
   */
  _resolveOutputCap(step) {
    const raw = step?.max_output_chars;
    if (raw === undefined || raw === null || raw === "") return null;
    const n = Number(raw);
    return Number.isInteger(n) && n > 0 ? n : null;
  }

  /**
   * 延迟
   * @param {number} ms
   * @returns {Promise<void>}
   */
  _delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * 获取执行状态
   * @returns {Object}
   */
  getStatus() {
    return {
      status: this.status,
      currentExecution: this.currentExecution
        ? {
            packId: this.currentExecution.packId,
            startTime: this.currentExecution.startTime,
            stepsCompleted: this.currentExecution.steps.filter((s) => s.success)
              .length,
            stepsTotal: this.currentExecution.steps.length,
          }
        : null,
      historyCount: this.executionHistory.length,
      loadedPacks: Array.from(this.packs.keys()),
    };
  }

  // 2026-11-24 删除了 `getHistory()` / `clearHistory()`：
  // 两者**零调用**（生产代码与测试都没有），而「清空历史」现在有了真正的
  // 用户入口（设置页 →「清空执行历史」→ `CLEAR_RUN_HISTORY`）。
  // 留着两个同名的清空语义，下一个人一定会改错那一份 ——
  // 这正是本项目 `loadPack()` 「定义了却没人调用」那一类。
}

export default PackExecutor;
