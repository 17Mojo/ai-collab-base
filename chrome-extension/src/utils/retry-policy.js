/**
 * 失败语义分流（台账 N21 的根治）
 *
 * ## 缺陷长什么样
 *
 * `_executeStep` 的 catch 里有一段**不看错误语义**的重试：
 * 失败了就再跑一遍这一步。对 AI 步骤来说，「再跑一遍」= 把同一句提示词
 * **再发一次**。
 *
 * 于是 `Response timeout` 这种失败被重试放大成灾难：
 *
 *   - 超时的语义是「**已经发出去了**，只是没等到回复」——不是「没发出去」。
 *   - 重发于是让会话里留下**重复提问**，AI 也会再答一遍（烧双倍额度）。
 *   - 2026-11-11 chatglm 的耗时指纹就是这么读出来的：
 *     step_2 用了 170.7s（≈60+60+50.7）、step_7 用了 151.3s（≈60+60+31.3），
 *     errors 却是空的 ⇒ 中途至少重发过一次，只是重发后碰巧等到了回复。
 *
 * ## 修法
 *
 * 超时**不重发**，改「续等」：让页面继续盯着同一个会话等，而不是再问一遍。
 * 判据必须来自**语义**（错误码），不能来自「是否抛错」这种形状——
 * 因为可重试的失败（输入框没找到、页面没适配）和不可重试的失败（超时）
 * 在形状上一模一样，都是一次 throw。
 *
 * 老路径（`adapter-utils.js` 的 `label: Response timeout`）没设错误码，
 * 所以留一条**收窄的**文案兜底：只认整串以 `Response timeout` 结尾的，
 * 不做子串包含——否则一句「Response timeout 后我改了选择器」会被误判。
 */

/** 分流结果 */
export const FAILURE_STRATEGY = {
  /** 已经发出去了但没等到 ⇒ 继续等同一个会话，**不许重发** */
  RESUME_WAIT: "resume-wait",
  /** 没送出去 / 送出去之前就失败了 ⇒ 重跑这一步是安全的 */
  RETRY: "retry",
  /** 重试也没用，直接失败（配置错误、前置条件不满足） */
  FAIL: "fail",
};

/** 内容脚本在等回复超时时使用的错误码（content-script.js） */
export const RESPONSE_TIMEOUT_CODE = "RESPONSE_TIMEOUT";

/**
 * ★ 页面在执行过程中被刷新/跳转（2026-12-18 能力边界实测阻塞缺陷）。
 *
 * 2026-12-18 匿名 Duck.ai 实测：Pack 执行到等待回复时刷新页面，
 * 旧内容脚本随页面卸载，`chrome.tabs.sendMessage` 的 promise 以
 * `A listener indicated an asynchronous response by returning true,
 *  but the message channel closed before a response was received` 拒绝
 * （见 capability-probe-2026-12-18/logs/probe-refresh-detail.json）。
 * 旧路径把这个拒绝包成**没有 code 的普通错误** ⇒ `failureStrategy()` 落到
 * RETRY ⇒ 执行器把同一句提示词再发一次；刷新后的页面还保留着第一条提问
 * （无回复的孤儿），于是会话里出现 **2 条相同提问**，扩展最终仍报成功。
 *
 * ⇒ 这个错误必须判 FAIL：页面已经换了文档，重发只会制造重复提问。
 */
export const PAGE_NAVIGATED_DURING_SEND_CODE = "PAGE_NAVIGATED_DURING_SEND";

/**
 * ★ 同一执行步骤已经发过一次，内容脚本拒绝再次发送。
 * 跨刷新记录在 sessionStorage 的发送日志里（send-journal.js）。
 */
export const SEND_ALREADY_ISSUED_CODE = "SEND_ALREADY_ISSUED";

/**
 * ★ 页面里检测到同一提示词出现多条用户消息（本次只应发送 1 次）。
 */
export const DUPLICATE_SEND_DETECTED_CODE = "DUPLICATE_SEND_DETECTED";

/**
 * ★ 页面出现人机验证 / 验证码挑战（2026-12-18 能力边界阻塞缺陷）。
 *
 * 2026-12-18 匿名 Duck.ai 走查：页面弹出人机验证时扩展没有任何检测，
 * popup 停在「执行中…」直到 180 秒超时，回执只说 Response timeout。
 * 新行为：检测到即判失败、不重试、不自动绕过/代填，并给明确原因。
 */
export const CHALLENGE_REQUIRED_CODE = "CHALLENGE_REQUIRED";

/**
 * ★ 页面要求登录 / 出现登录墙（与 CHALLENGE_REQUIRED 分开，原因不同）。
 */
export const LOGIN_REQUIRED_CODE = "LOGIN_REQUIRED";

/**
 * ★ 用户取消了正在执行的 Pack。
 */
export const EXECUTION_CANCELLED_CODE = "EXECUTION_CANCELLED";

/**
 * ★ 已有执行在进行，第二个执行请求被拒绝（2026-12-19 并发锁）。
 *
 * 执行器只有一个执行槽 `currentExecution`；锁在 `PackExecutor.execute()` 里
 * 强制生效。这个错误不是步骤失败、不重试、不进入执行历史。
 */
export const EXECUTION_IN_PROGRESS_CODE = "EXECUTION_IN_PROGRESS";

/**
 * 判断 `chrome.tabs.sendMessage` 的拒绝是不是「页面在等待回话时被卸载/刷新」。
 *
 * 只认 Chrome 的「消息通道关闭」原文，**不认** `Receiving end does not exist`：
 * 后者是「内容脚本压根没注入」（扩展装好后页面没刷新），重试是安全的，
 * 既有的文案分层测试（ai-step-error-copy.test.mjs）也依赖那条路径继续报
 * 「刷新一次页面再跑一次」并走 RETRY。
 *
 * @param {string} message
 * @returns {boolean}
 */
export function isNavigationInterruptedSendError(message) {
  const text = typeof message === "string" ? message : String(message ?? "");
  return (
    /message port closed before a response was received/i.test(text) ||
    /message channel closed before a response was received/i.test(text) ||
    /page keeping the extension port is moved into back\/forward cache/i.test(text)
  );
}

/**
 * 重试也不会好的失败：配置错了、前置条件不满足。
 * 重试它们只是把同一个错误再打印一遍，白等 retryDelay。
 */
const NON_RETRYABLE_CODES = new Set([
  // 步骤声明的必填字段缺失（残句出城，重试还是残句）
  "MISSING_REQUIRED_FIELDS",
  // 步骤要求开新会话，但本次是广播投递——不知道该操作哪个页面
  "FRESH_SESSION_UNSUPPORTED",
  // 发送后输入框原文还在 ⇒ 消息根本没发出去（游客态 / 控件点了不生效）。
  // 重发一次仍然是同样的结果，只会把同一句话再塞回输入框（N70）。
  // 字面量与下方 SEND_NOT_SUBMITTED_CODE 一致；这里用字面量是因为
  // 常量声明在文件末尾，写引用会踩 TDZ。
  "SEND_NOT_SUBMITTED",
  // ★ 站点生成卡住（2026-11-21 stepfun 真机实证）：
  //   消息**已经发出去了**，是站点的生成一直没结束
  //   ⇒ 重发仍是同样的卡住 ⇒ 只烧额度、还在会话里留重复提问
  //   ⇒ 与服务端拒答同理：**不重试**，等站点恢复。
  //   字面量与 SITE_GENERATION_STUCK_CODE 一致（同上，避开 TDZ）。
  "SITE_GENERATION_STUCK",
  // ★ 刷新/跳转打断发送：页面已经换了文档，重发 = 重复提问（2026-12-18）。
  //   字面量与上方常量一致（常量在函数前已初始化，但这里沿用本表的字面量习惯）。
  "PAGE_NAVIGATED_DURING_SEND",
  // ★ 内容脚本凭发送日志拒绝重发（刷新后再次收到同一步的发送请求）。
  "SEND_ALREADY_ISSUED",
  // ★ 页面里已检测到同一提示词的重复用户消息。
  "DUPLICATE_SEND_DETECTED",
  // ★ 人机验证/验证码挑战：重试会被当成机器人反复冲击验证码，且仍过不去。
  //   扩展不自动绕过，判失败让用户手动完成后重新运行（2026-12-18）。
  "CHALLENGE_REQUIRED",
  // ★ 登录墙：重发同样发不出去，先让用户登录。
  "LOGIN_REQUIRED",
  // ★ 用户取消：这是用户意图，绝不能自动重试/重发。
  "EXECUTION_CANCELLED",
  // ★ 已有执行在进行：并发请求被拒绝，重试同样无效（应先等待或取消）。
  "EXECUTION_IN_PROGRESS",
]);

/**
 * 老路径的文案兜底：形如 `"千问: Response timeout"` 或 `"Response timeout"`。
 * 用 `$` 锚尾，且要求前面是开头或 `": "`，避免子串误伤。
 */
const LEGACY_TIMEOUT_RE = /(?:^|: )Response timeout$/;

/**
 * 判断这个失败该怎么处理。
 *
 * @param {Error & {code?: string}} error
 * @returns {string} FAILURE_STRATEGY 之一
 */
export function failureStrategy(error) {
  if (!error) return FAILURE_STRATEGY.RETRY;

  // 0. ★ 服务端明确拒答 ⇒ 不重试（N72 ①）
  //
  // 为什么这条要排在最前面：服务端拒答（配额耗尽 / 过载 / 会话失效）时，
  // **重发完全无效** —— 同一句提示词再发一遍还是被拒，而且会烧额度、
  // 在会话里留下重复提问。而旧的策略只看错误码与文案，
  // 服务端错误码压根不在它的视野里 ⇒ 一律走 RETRY ⇒ 无效重发。
  //
  // 唯一例外是会话失效（unauthenticated）：重新登录后重试是有意义的，
  // 由 pack-executor 决定要不要标 notRetryable（它见得到 serverError.code）。
  if (error.notRetryable === true) return FAILURE_STRATEGY.FAIL;

  // 1. 语义优先：有错误码就只信错误码
  //
  // ★ 「取回的正文太短」（2026-11-24 元宝真机实证）与**超时**同档：
  //   能取到内容 ⇒ 消息**已经发出去了**，页面也刷新出了新正文，
  //   只是我们判它「不像完整回复」（短于 min_output_length）。
  //   旧行为：这个断言抛裸 Error（无 code）⇒ 落到兜底 RETRY ⇒ 重发 3 次
  //   ⇒ 会话里留下 4 条一模一样的提问（真机实测 4 问 4 答、tally.button=4）。
  //   ⇒ 现在归 RESUME_WAIT：续等同一个会话，**不许重发**。
  //
  //   字面量与 wait-policy 的 AI_CONTENT_TOO_SHORT_CODE 一致（不 import 是为了
  //   让这个模块保持零依赖——它是所有失败分流的唯一入口，被到处 import）。
  if (error.code === "AI_CONTENT_TOO_SHORT") return FAILURE_STRATEGY.RESUME_WAIT;
  if (error.code === RESPONSE_TIMEOUT_CODE) return FAILURE_STRATEGY.RESUME_WAIT;

  // 2. 确定性的配置类失败：重试只是白等
  if (NON_RETRYABLE_CODES.has(error.code)) return FAILURE_STRATEGY.FAIL;

  // 3. 老路径兜底（没有错误码，只有文案）
  const msg = typeof error.message === "string" ? error.message : "";
  if (LEGACY_TIMEOUT_RE.test(msg)) return FAILURE_STRATEGY.RESUME_WAIT;

  return FAILURE_STRATEGY.RETRY;
}

/**
 * 「续等」时要用哪个基准条数。
 *
 * ## 为什么这件事必须钉住
 *
 * `handleWaitForResponse` 的完成判据里有 `countGrew: currentCount > initialCount`。
 * 续等如果重新快照一次 `initialCount`，而 AI 的回复恰好在超时之后、续等开始之前
 * 落到了页面上，那么：
 *
 *   initialCount = 已经包含回复的条数
 *   currentCount = 同一批条数
 *   ⇒ countGrew 恒为 false ⇒ 永远等不到 ready ⇒ 续等白等满一个超时窗口
 *
 * 也就是说：**续等必须沿用发送前那个基准**，不能重新数。这个函数把
 * 「用哪个数」这件事收成一处，免得下次改动又把它写成 `findElements(...).length`。
 *
 * @param {number} snapshotCount - 续等开始时现场数到的条数
 * @param {number|undefined|null} baselineCount - 发送前记录的基准条数
 * @returns {number}
 */
export function resolveInitialCount(snapshotCount, baselineCount) {
  if (Number.isInteger(baselineCount) && baselineCount >= 0) return baselineCount;
  return snapshotCount;
}

/**
 * 续等时「发送前最新正文」用哪个值。
 *
 * 与 {@link resolveInitialCount} 是一对，但**不就地快照**：计数没有基准就必须
 * 就地数（否则无从比较），正文却相反——续等开始时回复可能已经落地，就地取会把
 * 「新回答」当成基准，`contentGrew` 于是恒 false，等于亲手把内容通道关掉。
 *
 * 所以：只有随失败信封一路传过来的字符串基准才认；没有就回 `null`，
 * 由 `wait-policy.hasNewReply` 关闭内容通道、退回原来的计数判据。
 * 「不知道就别猜」比「猜一个看起来合理的基准」安全。
 *
 * @param {unknown} baselineContent - 失败信封 / WAIT_FOR_RESPONSE 消息里带的内容基准
 * @returns {string|null}
 */
export function resolveBaselineContent(baselineContent) {
  return typeof baselineContent === "string" ? baselineContent : null;
}

// ─────────────────────────────────────────────────────────────────────
// 发送结果的三种「失败」，此前全叫 Response timeout（N70）
// ─────────────────────────────────────────────────────────────────────

/** 发送后**没有**新消息，且输入框里原文还在 ⇒ 消息根本没发出去 */
export const SEND_NOT_SUBMITTED_CODE = "SEND_NOT_SUBMITTED";

/**
 * ★ 站点「生成卡住」的错误码（2026-11-21 加，stepfun 真机实证）。
 *
 * ⚠️ 为什么单独一档（而不是塞进「没发出去」或「已发出只是慢」）：
 *   - 说「**没发出去**」⇒ **完全错误**（消息确实发出去了，输入框已清空，
 *     `StartStudioWorkspaceRun` 返回 200，SSE 也连上了）⇒ 会让人去查错方向。
 *   - 说「**已发出只是慢**」⇒ 也**不准确**（站点页面明明白白写着「正在准备资源」，
 *     而且 32 秒 / 180 秒都不变 ⇒ 它不是"在慢慢生成"，它是**卡住了**）。
 *   ⇒ 所以第三档不够用 ⇒ 第四档：**站点自己说它还没准备好，而且一直没好**。
 */
export const SITE_GENERATION_STUCK_CODE = "SITE_GENERATION_STUCK";

/** 超时那一刻能做出的三种结论。**故意只有三种**，见 {@link classifySendOutcome} 里「不猜」那段。 */
export const SEND_OUTCOME = {
  /** 有新消息 ⇒ 真的发出去了，只是还没等到完成的回复 */
  SUBMITTED: "submitted",
  /** 没新消息 + 输入框还留着原文 ⇒ 没发出去（游客态 / 按钮无效） */
  NOT_SUBMITTED: "not-submitted",
  /** 证据不足，沿用原来的通用超时结论 */
  UNKNOWN: "unknown",
  /**
   * ★ 站点**自己**说它还在准备/生成中，且消息已发出 ⇒ **站点生成卡住**。
   * ⇒ 不是我们的问题 ⇒ **重发无效**（还烧额度、留重复提问）。
   */
  SITE_STUCK: "site-stuck",
};

/**
 * 超时那一刻，只回答一个能回答的问题：**输入框里那段话还在不在**。
 *
 * ## 为什么要分（2026-11-19 N68/N69 现场）
 *
 * stepfun 游客态下，注入的文字一直留在输入框里（截图可见），点「发送」没有任何反应，
 * 4 分钟后报 `Response timeout`，归因被引到「站点慢 / 产品链路超时」上——而真因是没登录。
 * 「输入框里原文还在」是一条**肉眼可验、页面自有**的事实，拿它就能把这种失败挑出来。
 *
 * ## 为什么**不**再往前推一步（这里踩过一次）
 *
 * 第一版还加了一档「没新消息 + 输入框已清空 ⇒ messageList 选择器看不见它」。
 * 当场上了一个测试红：`WAIT_FOR_RESPONSE 再超时` 期望的仍是 `RESPONSE_TIMEOUT`。
 * 想清楚之后发现那不是测试过时，是**判据错了**：
 *
 *   很多站点在回复落地之前，用户自己那条气泡**并不在** `messageList` 里
 *   （messageList 常常只覆盖 AI 侧容器）。于是「一个正在慢慢答的站点」
 *   与「选择器瞎了」在这一刻长得一模一样。
 *
 * 判成后者就会**快速失败一个本来会成功的步骤** —— 比原来的「白等几分钟」严重得多。
 * 所以这一档删掉了：不知道就回 UNKNOWN，沿用老结论。项目里那句「不知道就别猜」
 * 在这里是硬约束，不是修辞。
 *
 * @param {{initialCount: number, currentCount: number, composerText: string|null|undefined}} p
 * @returns {{outcome: string, code: string|null, why: string}}
 */
export function classifySendOutcome({ initialCount, currentCount, composerText, generationStuck = null }) {
  const grew = Number.isInteger(initialCount) && currentCount > initialCount;
  if (grew) {
    return {
      outcome: SEND_OUTCOME.SUBMITTED,
      code: null,
      why: `消息数 ${initialCount} → ${currentCount}，已发出，只是没等到完成的回复`,
    };
  }

  // ★★ 站点「生成卡住」优先于其它两档（2026-11-21 stepfun 真机实证）。
  //
  //   实测：消息**确实发出去了**（输入框已清空、发送接口 200、SSE 连上了），
  //   但页面显示「**正在准备资源**」，且 32 秒 / 180 秒都不变。
  //   ⇒ 若按「没发出去」报 ⇒ **完全错误**（会让人去查链路）
  //   ⇒ 若按「已发出只是慢」报 ⇒ 也不准（它不是慢，是**卡住**）
  //   ⇒ 所以这里给专属措辞 + 专属错误码 ⇒ **重发无效**（归 FAIL，不是 RETRY）
  if (generationStuck) {
    const detail = generationStuck.text
      ? `站点显示「${generationStuck.text}」`
      : "站点一直在准备资源";
    return {
      outcome: SEND_OUTCOME.SITE_STUCK,
      code: SITE_GENERATION_STUCK_CODE,
      why:
        `**站点生成卡住**（${detail}）——消息**已经发出去了**（不是我们没发出去），` +
        `但站点的生成一直没结束 ⇒ 这是**站点侧**的问题，` +
        `**重发没用**（还是同样的卡住），等站点恢复再试。`,
    };
  }

  // 读不到输入框（页面上找不到 composer）⇒ 证据不足。
  // 这时说「没发出去」是猜测，说「发出去了」也是猜测——宁可回到老结论。
  if (typeof composerText !== "string") {
    return {
      outcome: SEND_OUTCOME.UNKNOWN,
      code: null,
      why: "读不到输入框内容，无法判断消息是否发出，退回通用超时结论",
    };
  }

  if (composerText.trim() !== "") {
    return {
      outcome: SEND_OUTCOME.NOT_SUBMITTED,
      code: SEND_NOT_SUBMITTED_CODE,
      why: `消息数停在 ${initialCount} 且输入框里仍留着原文 —— 没有发出去`,
    };
  }

  // 输入框已空但没看到新消息：可能发出去了只是慢，也可能选择器看不见。
  // 这两种**在这一刻不可分辨**，所以不下结论。
  return {
    outcome: SEND_OUTCOME.UNKNOWN,
    code: null,
    why: `消息数停在 ${initialCount}，输入框已清空 —— 可能已发出只是慢，也可能选择器看不见，不猜`,
  };
}

/**
 * 由 {@link classifySendOutcome} 的结论造一个「超时错误」信封。
 *
 * ## 为什么这个构造函数必须生产与测试共用一份（台账 N247）
 *
 * 这段里有一行**安全关键的兜底**：
 *
 *     error.code = verdict.code || RESPONSE_TIMEOUT_CODE;
 *
 * `unknown` 的 code 本来是 `null`，靠这一行才落到 `RESPONSE_TIMEOUT` ⇒ `RESUME_WAIT`。
 * 漏掉它，`unknown` 会走 `RETRY` ⇒ 把同一句提示词**再发一次** ⇒ 会话里留重复提问、
 * 烧双倍额度，而用户看到的只是「答案好像出现了两次」，联想不到是我们重发了。
 *
 * 而 `LEGACY_TIMEOUT_RE` 那条文案兜底救不了场：它是**锚尾**正则，新路径的消息
 * 一律长成 `Response timeout（…）`（还可能拼平台限定语），永远不命中。
 * ⇒ 看起来两道防线，其实只有这一行。
 *
 * 它原本写在 `content-script.js` 里，测试只能**复刻**一遍去验证 —— 而复刻的测试
 * 验证的是复刻品，不是生产（这与 N245/H-19 的「影子实现」是同一种病）。
 * ⇒ 把构造收进这里：生产调它、测试调它，同一份代码，永不漂移。
 *
 * @param {{code: string|null, outcome: string, why: string}} verdict
 * @param {string} [hint] 平台限定语（如「回复侧容器尚未真机取证」）
 * @returns {Error & {code: string, sendOutcome: string}}
 */
export function buildTimeoutError(verdict, hint = "") {
  // 有专属码时文案就是 why 本身（它已经在说「没发出去」「站点卡住」）；
  // 只有「说不清」的那种才需要 Response timeout 前缀，让排查知道这是超时分支。
  const message =
    (verdict.code ? verdict.why : `Response timeout（${verdict.why}）`) + (hint || "");
  const error = new Error(message);
  // ★ 这一行是「未知结果不许重发」的唯一防线，别删。删之前先给 unknown 一个
  //   明确的非 null 错误码，并同步改 `tests/timeout-strategy-contract.test.mjs`。
  error.code = verdict.code || RESPONSE_TIMEOUT_CODE;
  error.sendOutcome = verdict.outcome;
  return error;
}

/**
 * 发送动作**刚结束**那一刻的回执判定：这一下到底动没动（台账 N248）。
 *
 * ## 为什么要单独判一次
 *
 * `clickSendCore` 已经把「有没有真的动作」如实返回了
 * （`{path, reason, clicked, enterDispatched}`），但生产链拿到之后**只看日志**：
 *
 *     await handleInjectText(prompt);
 *     await handleClickSend();      // ← 返回值被丢掉
 *
 * 于是 `reason: "composer-empty"`（输入框里没有我们的文字 ⇒ 什么都没点）这种
 * **当场就确定没发出去**的情况，要继续等满一整个超时窗口（默认 180s），
 * 然后在超时那一刻靠「输入框空 + 条数没涨」推成 `unknown`
 * ⇒ 归 `RESPONSE_TIMEOUT` ⇒ **续等** ⇒ 再等一轮 180s ⇒ 才失败。
 *
 * 也就是说：一条**已经写在手里的确定事实**，被换成了 6 分钟的空等和一个
 * 含糊结论。这与 N244（`inputCleared` 只设不搬）是同一种浪费。
 *
 * ## 判据为什么收这么窄
 *
 * 只有 `clicked === false && enterDispatched === false` —— 字面意义上的
 * 「既没点按钮、也没派发 Enter」。**不做任何推断**：
 *   - `button-disabled` 会派发 Enter（`enterDispatched: true`）⇒ 不判失败，
 *     因为那一下可能真的发出去了；
 *   - 「输入框发送后一直非空」（qianwen 虚拟列表站正常行为）⇒ 与此无关，
 *     这里看的是**发送前**输入框有没有我们的文字，不是发送后清没清空。
 *
 * ⚠️ 这与「用输入框没变来证明没发出去」**不是同一件事**（后者早被
 * `composer-settle.test.mjs` 拦掉，因为不可分辨）。这里是**动作层面**的事实：
 * 连一个事件都没派发过，就不存在「站点收到但界面没更新」的可能。
 *
 * ## 为什么复用 SEND_NOT_SUBMITTED 而不是新造一个码
 *
 * 语义完全相同（消息没发出去），分流也应该相同（不重试：重跑一次还是同样的
 * 注入结果）。新造码只会让 `failureStrategy` 多一个没有独立行为的分支。
 *
 * @param {{clicked?: boolean, enterDispatched?: boolean, reason?: string}|null|undefined} result
 *   `clickSendCore` 的返回值
 * @returns {(Error & {code: string, sendOutcome: string, sendReason: string})|null}
 *   `null` = 至少派发了一个动作，交给后续等待/超时判据；非 null = 什么都没发生
 */
export function sendReceiptError(result) {
  if (!result || typeof result !== "object") return null;

  // ★ 回执**完整**才敢判（2026-11-30，被自己的用例抓住）：
  //   第一版只写 `clicked === true || enterDispatched === true` 就放行，
  //   于是 `{}` 这种半个回执会被判成「什么都没发生」⇒ 给老调用方加了一个
  //   假失败。判据必须要求两个字段**都是布尔**：缺字段 = 不知道，不知道就不判。
  if (typeof result.clicked !== "boolean" || typeof result.enterDispatched !== "boolean") {
    return null;
  }

  if (result.clicked === true || result.enterDispatched === true) return null;

  const reason = typeof result.reason === "string" && result.reason ? result.reason : "unknown";
  const detail =
    reason === "composer-empty"
      ? "输入框里没有我们的文字（注入进去的文字不在了）"
      : reason === "no-button"
        ? "既找不到发送按钮，Enter 也没能派发出去"
        : `发送动作没有生效（${reason}）`;

  const error = new Error(`发送没有任何效果：${detail} —— 消息没有发出去。`);
  error.code = SEND_NOT_SUBMITTED_CODE;
  error.sendOutcome = SEND_OUTCOME.NOT_SUBMITTED;
  error.sendReason = reason;
  return error;
}
