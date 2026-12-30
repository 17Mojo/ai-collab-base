/**
 * Prompt Pack - Content Script (ESM Source)
 * 注入到 AI 聊天页面的脚本 — 动态适配所有平台
 *
 * 构建说明：
 * 此文件使用 ESM import 从适配器文件导入选择器配置。
 * Vite 构建时会将此文件打包为 IIFE 格式，解决 Manifest V3
 * content_scripts 不支持 type:module 的问题。
 * 选择器配置与适配器文件自动同步，无需手动维护两份配置。
 */

// ============================================================================
// 从适配器文件导入选择器配置（构建时自动同步）
// ============================================================================

// 等待策略：内容稳定性判据（防「太早成功」）+ 虚拟列表站点白名单
// + 「回复路径未取证」白名单（H-09：让 replyPathVerified 真正影响回执，
//   而不是躺在 adapter 字段里没人读）
import {
  sampleWaitState,
  shouldTrackBaselineContent,
  replyPathUnverifiedHint,
} from "../utils/wait-policy.js";
// ★「站点生成卡住」检测（2026-11-21 stepfun 真机实证）
import { findGenerationStuckSignal } from "./generation-stuck-detector.js";
// N180：登录态探测（只读 DOM，不碰 cookie）
import { probeLoginState } from "./login-probe.js";
// 失败语义：超时必须「续等」而不是重发（台账 N21）
import {
  DEFAULT_RESPONSE_TIMEOUT_MS,
  resolveResponseBudget,
} from "../utils/response-budget.js";
import {
  RESPONSE_TIMEOUT_CODE,
  DUPLICATE_SEND_DETECTED_CODE,
  SEND_ALREADY_ISSUED_CODE,
  EXECUTION_CANCELLED_CODE,
  SEND_OUTCOME,
  buildTimeoutError,
  classifySendOutcome,
  resolveBaselineContent,
  resolveInitialCount,
  sendReceiptError,
} from "../utils/retry-policy.js";
// 人机验证 / 登录墙检测（2026-12-18）：等待期间页面进入验证码挑战或要求登录时
// 立即判失败并说明是哪种原因，不自动绕过/代填。
import { detectInteractionBlocker } from "./challenge-detect.js";
// 发送日志（2026-12-18 刷新重复发送缺陷）：跨页面刷新认出「同一步已经发过」。
import {
  SEND_JOURNAL_STATES,
  clearSendJournal,
  isSendAlreadyIssued,
  promptFingerprint,
  readSendJournal,
  writeSendJournal,
} from "./send-journal.js";

import { SELECTORS as GEMINI_SELECTORS } from "../platforms/gemini-adapter.js";
import { SELECTORS as DUCK_SELECTORS } from "../platforms/duck-adapter.js";
import { SELECTORS as QIANWEN_SELECTORS } from "../platforms/qianwen-adapter.js";
import { SELECTORS as CHATGLM_SELECTORS } from "../platforms/chatglm-adapter.js";
import { SELECTORS as KIMI_SELECTORS } from "../platforms/kimi-adapter.js";
import { SELECTORS as YIYAN_SELECTORS } from "../platforms/yiyan-adapter.js";
import { SELECTORS as YUANBAO_SELECTORS } from "../platforms/yuanbao-adapter.js";
import { SELECTORS as LONGCAT_SELECTORS } from "../platforms/longcat-adapter.js";
import { SELECTORS as DEEPSEEK_SELECTORS } from "../platforms/deepseek-adapter.js";
import { SELECTORS as STEPFUN_SELECTORS } from "../platforms/stepfun-adapter.js";

import { handleNewSession as handleNewSessionCore } from "./new-session-control.js";
// 会话能力矩阵（单一事实源）：NEW_SESSION 回执随平台声明一起带回，
// 执行器据此在回执/界面上给出「该站点无法新建会话」的显式警告。
import { getSessionCapability } from "../platforms/session-capabilities.js";
// 发送动作（N65）：生产路径唯一实现。抽出来是为了能在 jsdom 里验——
// 这段逻辑内联时一条测试都没有，而它才是决定「发不发得出去」的那段。
import { clickSendCore, getLastSend, getSendTally } from "./send-control.js";
// 服务端错误码采集（N72 ①）：补上「服务端说了什么」这个维度。
// 2026-11-20：kimi 服务端返回 resource_exhausted（HTTP 200 + 业务错误码），
// 而回执只写得出「Response timeout」⇒ 排查方向整个错位。
import {
  installServerErrorWatch,
  installMainWorldBridge,
  getLastServerError,
  getRecentServerErrors,
  getConversationServerError,
} from "./server-error-watch.js";
import {
  detectNewRejectText,
  snapshotRejectTexts,
} from "./page-reject-detector.js";
// 遮挡诊断（N73）：模态框盖住输入框时，`el.click()` 仍会"派发成功"，
// 但站点收不到真实点击 ⇒ 消息没发出去 ⇒ 报「Response timeout」，
// 而服务端错误码是 null ⇒ 三个信号同时骗人。
import { findBlockingOverlay, dismissOverlays, createOverlayGuard } from "./overlay-watch.js";
import { loadOverlayPolicy, watchOverlayPolicy } from "./overlay-policy-client.js";
// 会话内同意卡片（2026-12-21）：Duck.ai 的定位询问卡片会卡住回复生成，
// 只自动点「拒绝」按钮，绝不点授权/登录/付费类按钮。
import { declineLocationConsentCard } from "./consent-card.js";

// 导入 DOM 操作工具函数
import {
  findElement,
  findElements,
  findVisibleElement,
  injectTextSmart,
  extractMessageContent,
  isElementRendered,
  isDisabled,
} from "../platforms/adapter-utils.js";

// ============================================================================
// 平台选择器配置（从适配器自动导入，域名别名手动映射）
// ============================================================================

/**
 * 平台 ID → 选择器配置的映射表
 *
 * 选择器配置直接从各适配器文件的 SELECTORS 常量导入，
 * 确保与适配器实现自动同步。
 *
 * 域名别名（如 kimi.moonshot.cn → kimi.com）需要在此手动映射，
 * 但选择器本身不需要重复维护。
 */
const PLATFORM_CONFIGS = {
  "gemini.google.com": GEMINI_SELECTORS,
  "duck.ai": DUCK_SELECTORS,
  "qianwen.com": QIANWEN_SELECTORS,
  "qianwen.aliyun.com": QIANWEN_SELECTORS,
  "tongyi.aliyun.com": QIANWEN_SELECTORS,
  "chatglm.cn": CHATGLM_SELECTORS,
  "kimi.com": KIMI_SELECTORS,
  "kimi.moonshot.cn": KIMI_SELECTORS,
  "yiyan.baidu.com": YIYAN_SELECTORS,
  "wenxin.baidu.com": YIYAN_SELECTORS,
  // ★ 2026-12-28（N282）：文心一言站点已迁到 chat.baidu.com。
  //   旧域名仍会 302 过去，但**内容脚本只按当前页域名查这张表** ⇒
  //   迁移后不登记新域名，扩展在新站上「装了但没反应」。
  "chat.baidu.com": YIYAN_SELECTORS,
  "yuanbao.tencent.com": YUANBAO_SELECTORS,
  "longcat.chat": LONGCAT_SELECTORS,
  "longcat.ai": LONGCAT_SELECTORS,
  "chat.deepseek.com": DEEPSEEK_SELECTORS,
  "studio.stepfun.com": STEPFUN_SELECTORS,
};

/**
 * 平台等待上限覆盖（毫秒）。key 与 {@link PLATFORM_CONFIGS} 一致（hostname）。
 *
 * ## 为什么需要这张表（2026-11-11 实测，RMR-2026-11-11-01）
 *
 * `adapter.getConfig().timeouts.response` 是一个**从未被接入**的配置：
 * 内容脚本只取 adapter 的 SELECTORS（见上面的 PLATFORM_CONFIGS 注释），
 * 拿不到 timeouts；而 `message.config` 传的是 **Pack 步骤的 config**
 * （min_output_length 那些），也没有 timeout 字段。
 *
 * 后果：全部平台一律吃 `handleSendToAI` 的 60s 默认值。deepseek / longcat
 * 在带深度思考 / 联网搜索时单步响应会突破 60s，被判超时后
 * pack-executor 重试 3 次 ⇒ 4×60s+3×1s ≈ 244s 全灭——而截图上 AI 回复
 * 其实早已生成完毕。deepseek 的 step_4 耗时 72.6s（= 60s 超时 + 12s 重试成功）
 * 就是这条路径留下的指纹。
 *
 * ## 这张表是技术债，不是终态
 *
 * 正确做法是让 adapter 的 timeouts 真正流过边界（adapter 导出 TIMEOUTS 常量、
 * 内容脚本 import），保持「单一事实源」。当前只列**例外站点**以缩小改动面，
 * 其余平台仍走 60s 默认值。收口时删掉本表。
 */
/**
 * 「等输入框内容变化」的上限（毫秒）。
 *
 * ⚠️ 为什么是 **2 秒**而不是更长：
 *   - 生产：站点清空输入框是异步的，但**实测 3 秒内就会清空**（stepfun）
 *   - 测试：jsdom 里的 `SEND_TO_AI` 用例有 10 秒超时
 *     ⇒ 等太久会让**测试超时**（实测第一版 8 秒 ⇒ 测试直接红）
 *   ⇒ 2 秒既够用（覆盖站点清空延迟）又不至于拖垮测试。
 */
const COMPOSER_SETTLE_MS = 2000;

const PLATFORM_RESPONSE_TIMEOUT = {
  "chat.deepseek.com": 180000,
  "longcat.chat": 180000,
  "longcat.ai": 180000,
  // 2026-11-11 12:41 活跃 5 站回归（RMR-2026-11-11-03）：chatglm 走默认 60s 时，
  // step_2 用了 170.7s、step_7 用了 151.3s，且 errors 为空、字段全非空。
  // 形状 170.7≈60+60+50.7 / 151.3≈60+60+31.3 ⇒ 中途至少重发过 1 次
  // （N21：重发会污染会话、不报错、只在时长上留指纹）。
  // 抬到 180s 是为了让答案在一次尝试里等到稳定，从源头减少重发。
  // ⚠️ 该值**尚未实测验证**：改完后 chatglm 已对本 profile 弹滑块验证，无法复跑。
  "chatglm.cn": 180000,
  // ★ 2026-11-21：stepfun 之前**不在**这张表里 ⇒ `timeout` 落空成 `undefined`
  //   ⇒ `handleSendToAI(prompt, timeout = 60000)` 的**默认参数只在 undefined 时生效**
  //   ⇒ 于是它走的是 **60 秒**，而其它站是 180 秒。
  //   ⇒ 实测：stepfun 的 step_2 恒在 `dur ≈ 60369ms` 挂掉（= 60s + 收尾）
  //   ⇒ **恰好是 60 秒那一档** ⇒ 这是「等不够」而不是「发不出去」。
  //   ⇒ 抬到 180s（与其它慢站一致）。
  //
  // ⚠️ 另一个坑：**默认参数只挡 `undefined`，不挡 `null`**
  //   ⇒ `?? PLATFORM_RESPONSE_TIMEOUT[id]` 在表里有值时给值，
  //   没值时给 `undefined` ⇒ 正好落进默认参数 ⇒ 所以「表里没有」=
  //   「静默变成 60 秒」，**不会报错**（这才是它藏了这么久的原因）。
  "studio.stepfun.com": 180000,
  // ★ 2026-11-21 补齐：下面这 6 个站**之前也不在**表里 ⇒ 一直在用 60 秒默认。
  //   它们能跑通**不是因为超时设对了**，而是因为 AI 生成快（10–20 秒/步）。
  //   ⇒ 一旦站点变慢（过载/高峰），就会**静默**地每步都超时。
  //   ⇒ 统一抬到 180s（与其它慢站一致）。
  //
  // ⚠️ 这条「静默」的特性来自两处叠加：
  //   ① `message.config?.timeout ?? PLATFORM_RESPONSE_TIMEOUT[id]`
  //      —— 表里没有 ⇒ `??` 给出 **undefined**
  //   ② `handleSendToAI(prompt, timeout = 60000)`
  //      —— **默认参数只在 undefined 时生效** ⇒ 正好接住 ⇒ 变成 60 秒
  //   ⇒ **不报错、不告警、只是慢** ⇒ 能藏很久。
  "gemini.google.com": 180000,
  "duck.ai": 180000,
  "kimi.com": 180000,
  "kimi.moonshot.cn": 180000,
  "qianwen.com": 180000,
  "qianwen.aliyun.com": 180000,
  "tongyi.aliyun.com": 180000,
  "yiyan.baidu.com": 180000,
  "wenxin.baidu.com": 180000,
  // ★ 2026-12-28（N282）：跟着 PLATFORM_CONFIGS 一起补 chat.baidu.com。
  //   这张表少一行不会报错，只会**静默落回 60 秒默认**（见上面那段注释：
  //   `??` 给出 undefined ⇒ 正好接住 `handleSendToAI(prompt, timeout = 60000)`）
  //   ⇒ 站点一变慢就每步超时，且没有任何告警。
  "chat.baidu.com": 180000,
  "yuanbao.tencent.com": 180000,
};

/**
 * 本次「等回复」的上限（毫秒）。
 *
 * 规则本身在 `utils/response-budget.js`（纯函数、可单测）；这里只负责把
 * **本站的底线**喂进去：站点例外表 → 兜底。三处入口（SEND_TO_AI、
 * WAIT_FOR_RESPONSE、续等再超时）都必须走这里，否则会出现
 * 「首次等 180s、续等只等 60s」。
 *
 * @param {{config?: {timeout?: *}, settingsTimeout?: *, timeout?: *}} [message]
 * @returns {{ms: number, clampedFrom: number|null, source: 'step'|'settings'|'platform'}}
 */
function resolveResponseTimeout(message) {
  return resolveResponseBudget({
    // 续等消息里字段名是 timeout（老形状），也认作步骤级显式值。
    perStep: message?.config?.timeout ?? message?.timeout,
    settings: message?.settingsTimeout,
    siteFloor: PLATFORM_RESPONSE_TIMEOUT[currentPlatformId],
    fallback: DEFAULT_RESPONSE_TIMEOUT_MS,
  });
}

// ============================================================================
// Content Script 主逻辑
// ============================================================================
// 当前平台配置
let currentConfig = null;
// N254：设置值低于站点底线时只告警一次（每 500ms 轮询都打会刷屏）。
let timeoutClampWarned = false;
let currentPlatformId = null;

/**
 * 最近一次**发送动作**的时刻（N72 ①）。
 *
 * 用途：失败时用它筛选「与这次发送相关的服务端错误」。
 * 为什么需要：`getLastServerError()` 给的是**最近一条**服务端错误，
 * 而那可能是几分钟后无关的后台轮询（真机实测过：发送后 176.5s 的
 * MessageCenter 401 会盖掉发送后 0.2s 的 Chat resource_exhausted）。
 */
let lastSendAt = null;
// ★ 发送前的「页面拒答文案」快照（N56）——用来区分
//   「页面一直就有这句」与「这次发送后才出现这句」。
let rejectSnapshotBeforeSend = null;

/**
 * 最近一次发送时检测到的遮挡浮层（N73）。
 *
 * 为什么要有：2026-11-20 chatglm 的失败里，
 * `path:"button"` + `clicked:true` + `serverError:null` + 「Response timeout」
 * 四个信号同时指向"站点慢"，真相却是"页面被模态框挡住了"。
 * 把遮挡信息带进回执，下一次遇到同类问题**一眼就能认出来**。
 */
let lastOverlay = null;

/**
 * 会话内「同意卡片」处理记录（2026-12-21）。
 *
 * Duck.ai 的位置询问卡片会在发送后才出现在会话流里，不点它回复不会继续。
 * 等待循环每 500ms 调一次 maybeDeclineConsentCard()；这里保留最近处理过的事件
 * 供 GET_PAGE_STATE / 回执核对（只记状态与按钮文案，不记页面其他内容）。
 */
let lastConsentCard = null;
const consentCardEvents = [];

/**
 * 检查并（仅当能确定是已知拒绝按钮时）点击会话内的同意卡片拒绝按钮。
 * @returns {ReturnType<typeof declineLocationConsentCard>}
 */
function maybeDeclineConsentCard() {
  let result;
  try {
    result = declineLocationConsentCard(document);
  } catch (error) {
    result = { status: "none", reason: String(error?.message || error) };
  }
  if (result.status === "declined") {
    const event = {
      status: "declined",
      title: result.title,
      button: result.button,
      at: new Date().toISOString(),
    };
    lastConsentCard = event;
    consentCardEvents.push(event);
    if (consentCardEvents.length > 20) consentCardEvents.shift();
    console.debug(`[prompt-pack] 已拒绝会话内同意卡片：${result.button}`);
  } else if (result.status !== "none" && result.status !== "already_clicked") {
    const signature = `${result.status}|${result.title || ""}`;
    if (lastConsentCard?.signature !== signature) {
      const event = {
        status: result.status,
        title: result.title || null,
        button: result.button || null,
        reason: result.reason || null,
        at: new Date().toISOString(),
        signature,
      };
      lastConsentCard = event;
      consentCardEvents.push(
        Object.fromEntries(Object.entries(event).filter(([k]) => k !== "signature")),
      );
      if (consentCardEvents.length > 20) consentCardEvents.shift();
      console.debug(
        `[prompt-pack] 会话内卡片未自动点击（${result.status}）：${result.reason || ""}`,
      );
    }
  }
  return result;
}

// ── 发送日志 / 重复发送检测（2026-12-18 刷新重复发送缺陷）──────────────
// 存储不可用（极端沙箱）时退回模块内存，至少同页面内不放行二次发送。
let memorySendJournal = null;
// 最近一次发送的「用户消息重复检测」基准：同一页面的续等用它继续盯重复。
let lastSendEchoGuard = null;

/**
 * @returns {Storage|null}
 */
function sendJournalStorage() {
  try {
    return typeof window !== "undefined" && window.sessionStorage
      ? window.sessionStorage
      : null;
  } catch {
    return null;
  }
}

/**
 * 读发送日志（sessionStorage 优先，内存兜底）。
 * @returns {object|null}
 */
function readJournal() {
  const storage = sendJournalStorage();
  const fromStorage = storage ? readSendJournal(storage) : null;
  return fromStorage || memorySendJournal;
}

/**
 * 写发送日志（sessionStorage + 内存各一份）。
 * @param {object} record
 */
function writeJournal(record) {
  memorySendJournal = record;
  const storage = sendJournalStorage();
  if (storage) writeSendJournal(storage, record);
}

/**
 * 清发送日志（仅当记录属于同一个 sendId 时才清，避免误清别的步骤）。
 * @param {string|null} sendId
 */
function clearJournalForSend(sendId) {
  if (sendId && memorySendJournal?.sendId === sendId) memorySendJournal = null;
  const storage = sendJournalStorage();
  if (!storage) return;
  const current = readSendJournal(storage);
  if (!current || !sendId || current.sendId === sendId) clearSendJournal(storage);
}

/**
 * 把文本规范化后用于「用户气泡里是否出现这句提示词」的比较。
 * @param {string} text
 * @returns {string}
 */
function normalizeEchoText(text) {
  return String(text ?? "").replace(/\s+/g, " ").trim();
}

/**
 * 数一数页面上有多少条**用户消息**包含这句提示词。
 *
 * 平台必须显式声明 `userMessageList` 才启用（Duck 已验证该容器）；
 * 未声明的平台返回 `null` ⇒ 不启用 DOM 重复检测（不猜选择器）。
 *
 * @param {string} prompt
 * @returns {number|null}
 */
function countPromptEchoes(prompt) {
  const selectors = currentConfig?.userMessageList;
  if (!Array.isArray(selectors) || selectors.length === 0) return null;
  const needle = normalizeEchoText(prompt);
  if (!needle) return null;
  const userMessages = findElements(selectors);
  let count = 0;
  for (const el of userMessages) {
    const text = normalizeEchoText(el.textContent ?? el.innerText ?? "");
    if (text.includes(needle)) count += 1;
  }
  return count;
}

/**
 * 初始化 Content Script
 */
async function initialize() {
  console.log("[Prompt Pack] Content Script initialized");

  // ★ 浮层策略：先把用户配置装上（没配置 = 内置默认清单，行为与旧版一致）。
  //   装载失败也不阻断 —— 保持默认清单继续跑。
  await loadOverlayPolicy();
  watchOverlayPolicy();

  // 请求获取适配器 ID（Service Worker 返回 { adapterId }）
  const response = await chrome.runtime.sendMessage({ type: "GET_ADAPTER" });

  if (response?.adapterId && PLATFORM_CONFIGS[response.adapterId]) {
    currentPlatformId = response.adapterId;
    currentConfig = PLATFORM_CONFIGS[currentPlatformId];
    console.log(`[Prompt Pack] Using adapter: ${currentPlatformId}`);
    setupEventListeners();
  } else {
    console.log("[Prompt Pack] No adapter available for this page");
  }
}

/**
 * 失败回话的统一信封
 *
 * ## 为什么要带上 code 与 baselineCount
 *
 * 只回 `{success:false, error}` 的话，后台只能靠**文案**猜这是哪一类失败。
 * 而失败语义决定后台能不能重试：超时重试 = 重发 = 会话里多一条重复提问。
 *
 * 所以把语义随信封一起带出去：
 *   - `code`：`RESPONSE_TIMEOUT` 时后台改「续等」，不再重发；
 *   - `baselineCount`：发送前的消息条数，续等时按它算 `countGrew`；
 *   - `baselineContent`：发送前的最新正文，虚拟列表站点续等时按它算内容型增长。
 *
 * 三者都可能在错误对象上不存在（例如早就失败的注入环节），
 * 此时如实回 null，让后台按「可重试」处理——不知道就别乱猜成超时。
 * 内容基准为 null 时 `hasNewReply` 会关掉内容通道、退回计数判据，
 * 所以「没带基准」是安全的降级，不是把旧回答误当新回复的理由。
 *
 * @param {Error & {code?: string, baselineCount?: number, baselineContent?: string|null}} error
 * @returns {{success: false, error: string, code: string|null,
 *   baselineCount: number|null, baselineContent: string|null}}
 */
// ── 取消与验证检测的模块级状态（2026-12-18）───────────────────────────

/** 当前正在等待回复的控制器（每个标签页同一时刻通常只有一个） */
const activeWaitHandles = new Set();

/**
 * 已收到取消请求的 runId。
 *
 * 取消消息可能先于 SEND_TO_AI/WAIT_FOR_RESPONSE 到达（例如在注入/点击的
 * 窗口里取消），所以不能只取消「当下正在等的那个」；记住 runId，后续进入
 * 等待时看到就立刻中止。10 分钟后自动过期，避免长期占用内存。
 */
const cancelledRunIds = new Map();
const CANCELLED_RUN_TTL_MS = 10 * 60 * 1000;

function pruneCancelledRuns(now = Date.now()) {
  for (const [id, at] of cancelledRunIds) {
    if (now - at > CANCELLED_RUN_TTL_MS) cancelledRunIds.delete(id);
  }
}

function markRunCancelled(runId) {
  if (runId === null || runId === undefined || runId === "") return;
  pruneCancelledRuns();
  cancelledRunIds.set(String(runId), Date.now());
}

function isRunCancelled(runId) {
  if (runId === null || runId === undefined || runId === "") return false;
  pruneCancelledRuns();
  return cancelledRunIds.has(String(runId));
}

function buildCancelledError() {
  const error = new Error("已取消执行（用户取消）——等待已中止，本次执行判为失败");
  error.code = EXECUTION_CANCELLED_CODE;
  error.notRetryable = true;
  return error;
}

function throwIfRunCancelled(runId) {
  if (isRunCancelled(runId)) throw buildCancelledError();
}

function registerWaitHandle(handle) {
  activeWaitHandles.add(handle);
}

function unregisterWaitHandle(handle) {
  activeWaitHandles.delete(handle);
}

/**
 * 取消符合 runId 的等待控制器；runId 为空时取消全部（兜底）。
 * @returns {number} 被通知取消的等待数
 */
function cancelActiveWaits(runId) {
  let count = 0;
  for (const handle of [...activeWaitHandles]) {
    if (!runId || !handle.runId || String(handle.runId) === String(runId)) {
      try {
        handle.cancel();
        count += 1;
      } catch {
        /* 单个控制器异常不能挡住其余取消 */
      }
    }
  }
  return count;
}

/** 把当前平台的消息/回复选择器交给检测器，避免把 AI 回复里的词误判成提示 */
function interactionBlockerOptions() {
  const cfg = currentConfig || {};
  const excludeSelectors = [];
  for (const key of ["messageList", "messageContent", "userMessageList"]) {
    if (Array.isArray(cfg[key])) excludeSelectors.push(...cfg[key]);
  }
  return {
    excludeSelectors,
    composerSelectors: Array.isArray(cfg.chatInput) ? cfg.chatInput : [],
  };
}

function detectCurrentBlocker() {
  try {
    return detectInteractionBlocker(
      document,
      typeof location !== "undefined" ? location : null,
      interactionBlockerOptions(),
    );
  } catch (error) {
    // 检测器自己抛错不能让等待流程崩掉；但也不能静默假装没看到
    console.debug(`[prompt-pack] 人机验证/登录墙检测异常：${error?.message || error}`);
    return null;
  }
}

function buildBlockerError(blocker) {
  const error = new Error(blocker.message);
  error.code = blocker.code;
  error.blocker = blocker;
  error.notRetryable = true;
  return error;
}

function throwIfInteractionBlocker() {
  const blocker = detectCurrentBlocker();
  if (blocker) throw buildBlockerError(blocker);
}

function failureEnvelope(error) {
  return {
    success: false,
    error: error?.message || String(error),
    code: error?.code || null,
    // 三分类结果（submitted / not-submitted / message-list-blind / unknown）。
    // 落进回执后，「这轮到底发出去没有」就不必再从文案里猜（N70）。
    sendOutcome: error?.sendOutcome || null,
    baselineCount: Number.isInteger(error?.baselineCount)
      ? error.baselineCount
      : null,
    baselineContent: resolveBaselineContent(error?.baselineContent),
    // ★ 服务端错误码（N72 ①）：这是「站点拒答」与「我们没发出去」的唯一分界。
    //
    // 2026-11-20：kimi 服务端返回 `resource_exhausted`（HTTP 200 + 业务错误码，
    // reason 是 REASON_SERVER_OVERLOADED_FOR_FREE_USER），而这里之前只带
    // `error.message` ⇒ 后台永远看不到服务端说了什么 ⇒
    // 排查的人去调超时、改选择器、查自动化风控 —— 全错。
    serverError: error?.serverError ?? null,
    // 遮挡浮层（N73）：与 serverError 正交 —— 一个是"对方怎么说"，
    // 一个是"我们这边被什么挡住了"。
    overlay: error?.overlay ?? lastOverlay ?? null,
    // ★ 「输入框确实被站点清空了」这条**正向证据**（H-12，2026-11-29）。
    //
    //   doSend 在超时后会等 settle 观察（COMPOSER_SETTLE_MS 内输入框有没有变空），
    //   变空就设 `error.inputCleared = true`。这条证据比 `classifySendOutcome`
    //   用的瞬时快照可靠得多——后者读的是超时那一刻的值，站点延迟清空时读到的是
    //   **过期值**（stepfun 真机踩过：本该判"发出了只是慢"，却写成"仍留着原文"）。
    //
    //   此前它只存在于内存里的 error 对象上，failureEnvelope 没搬 ⇒ 后台永远
    //   看不到 ⇒ 排查时无法区分「确实发出去了」和「选择器看不见」。
    //   这里只补**证据**，不改分流行为（超时仍走 RESUME_WAIT，见 retry-policy
    //   的老路径兜底）。
    inputCleared: error?.inputCleared === true ? true : null,
    // ★ 「等待期遮挡守卫自己瞎了几次」（N249，2026-11-30）。
    //
    //   createOverlayGuard 的 tick 用 `catch {}` 吞掉所有异常 —— 那是**对的**
    //   （守卫绝不能把等待流程弄崩）。但「吞掉」不等于「没发生」：如果
    //   findBlockingOverlay 每次都抛，守卫就是全程瞎子，而回执里一个字都没有，
    //   排查的人只会看到 Response timeout，然后去调超时、改选择器。
    //
    //   这里把次数搬出来（0 次不带，保持老回执形状不变）。它不改分流，
    //   只回答一个此前无法回答的问题：**这次的浮层判断可不可信**。
    overlayGuardErrors: Number.isInteger(error?.overlayGuardErrors)
      ? error.overlayGuardErrors
      : null,
    // N248：发送回执里那条「为什么没动」的原因（composer-empty / no-button）。
    // 文案里也写了，但文案给不了聚合统计 —— 这条能回答「到底是哪些站、
    // 以哪种方式发不出去」。
    sendReason: typeof error?.sendReason === "string" ? error.sendReason : null,
    // ★ 人机验证/登录墙证据（2026-12-18）：只留命中的类型与元素描述，
    //   让回执能区分「验证码挑战」和「需要登录」，不泄漏页面上的用户内容。
    blocker: error?.blocker ?? null,
  };
}

/**
 * 设置事件监听器
 */
function setupEventListeners() {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    switch (message.type) {
      // N180：告诉 popup「这个页面上用户登没登录」。
      //
      // 不点、不发、不读凭据 —— 只把页面当下可见的东西判一遍。
      // popup 打开时会对每个平台标签页问一次，用来决定默认勾选谁、
      // 以及把哪个平台标成「未登录，去登录」。
      case "PROBE_LOGIN":
        try {
          sendResponse({ success: true, result: probeLoginState() });
        } catch (error) {
          sendResponse({ success: false, error: error?.message || String(error) });
        }
        return false;

      // ★ 用户取消执行（2026-12-18）：后台通知内容脚本中止正在进行的等待。
      //   即使当前还没进入等待（注入/点击窗口），也记下 runId，后续进入
      //   等待时立刻按取消处理；不点按钮、不改页面。
      case "CANCEL_ACTIVE_WAIT": {
        const runId = message.runId ?? message.executionId ?? null;
        markRunCancelled(runId);
        const cancelledWaits = cancelActiveWaits(runId);
        sendResponse({ success: true, runId, cancelledWaits });
        return false;
      }
      case "INJECT_TEXT":
        handleInjectText(message.text)
          .then(() => sendResponse({ success: true }))
          .catch((error) =>
            sendResponse(failureEnvelope(error)),
          );
        return true;

      case "CLICK_SEND":
        handleClickSend()
          .then(() => sendResponse({ success: true }))
          .catch((error) =>
            sendResponse(failureEnvelope(error)),
          );
        return true;

      case "GET_PAGE_STATE":
        const state = getPageState();
        sendResponse(state);
        break;

      // 🔧 2026-11-11（Pack 会话边界）：开一个新会话。
      //
      // 为什么需要：deepseek / longcat 的 step_8（fusion）在同一会话里跑到第 8 轮
      // 时撞墙——deepseek 是答案超出 4×180s 窗口，longcat 直接报「服务出错」。
      // 隔离实验把那条 2437 字的 fusion 提示词原样发进**全新会话**：21 秒答完、
      // 产出 1481 字。⇒ 提示词本身没问题，**长会话才是变量**。
      //
      // 所以 Pack 需要一个显式的「会话边界」：某些步骤自足（所需字段全在
      // 提示词里内联），就不该继续背着前面 7 轮的上下文。
      case "NEW_SESSION":
        handleNewSession(message.strict === true)
          .then((result) => sendResponse({ success: true, result }))
          .catch((error) =>
            sendResponse({
              ...failureEnvelope(error),
              // 失败路径也把平台与会话能力带回去：strict 在 Duck 等不支持
              // 新建会话的站点上失败时，执行器仍要能给出明确的能力警告。
              platformId: error?.platformId ?? currentPlatformId,
              sessionCapability:
                error?.capability ??
                (currentPlatformId ? getSessionCapability(currentPlatformId) : null),
            }),
          );
        return true;

      case "WAIT_FOR_RESPONSE":
        // 🔧 2026-11-11（N21）：续等。后台在 AI 步骤超时后**不再重发**，
        // 而是让页面继续盯同一个会话——所以这里必须能把「发送前的基准条数」
        // 传回去。不传就等于重新快照，countGrew 会恒为 false
        // （见 retry-policy.resolveInitialCount 的注释）。
        // 🔧 2026-11-12：内容基准同理，但更严格——没有就回 null 关掉内容通道，
        // 绝不就地快照（那会把已落地的新回答当成基准）。
        // N254：续等与首次等必须用**同一个**上限（同一份解析），否则会出现
        // 「第一次等 180s、续等只等 60s」——续等还没等到就被判超时，白等一轮。
        const resumeBudget = resolveResponseTimeout(message);
        handleWaitForResponse(
          resumeBudget.ms,
          message.baselineCount,
          message.baselineContent,
          lastSendEchoGuard,
          { runId: message.runId ?? message.executionId ?? null },
        )
          .then((result) =>
            sendResponse({
              success: true,
              result: {
                ...result,
                timeoutMs: resumeBudget.ms,
                timeoutClampedFrom: resumeBudget.clampedFrom,
                timeoutSource: resumeBudget.source,
              },
            }),
          )
          .catch((error) => sendResponse(failureEnvelope(error)));
        return true;

      // Pack 执行链路的最后一环：后台 pack-executor 的 AI 步骤发的是
      // SEND_TO_AI。此前**没有任何分支处理它** ⇒ chrome.runtime.sendMessage
      // 拿不到响应 ⇒ 那个 AI 步骤拿到一个空值，却仍然被当成「成功」，
      // 流程照往下走，最后产物是空的——用户看到的是「点了没反应」。
      //
      // 这条分支是 Pack 能不能真正跑通的关键，不是可选的增强。
      case "SEND_TO_AI":
        // 🔧 2026-11-11：等待上限的正确来源是 PLATFORM_RESPONSE_TIMEOUT（见其注释）。
        // 踩过两次才定位（两次都被实测打回：244s 一秒没变）：
        //   1. `message.config?.timeout` —— message.config 是 **Pack 步骤的 config**，
        //      装 min_output_length / example_hooks，没有 timeout 字段；
        //   2. `message.config?.timeouts?.response` —— 同样落空；
        //   3. `currentConfig?.timeouts?.response` —— currentConfig 是
        //      PLATFORM_CONFIGS[hostname] = adapter 的 **SELECTORS**，也不含 timeouts。
        // 优先级：Pack 步骤级显式覆盖（config.timeout）≥ 设置页执行超时 ≥ 站点例外表 ≥ 60s。
        // N254：解析收进 resolveResponseTimeout，三处（SEND / WAIT / 续等）共用一份。
        const budget = resolveResponseTimeout(message);
        if (budget.clampedFrom !== null && !timeoutClampWarned) {
          timeoutClampWarned = true;
          console.warn(
            `[prompt-pack] 设置里的执行超时 ${Math.round(budget.clampedFrom / 1000)}s 低于本站底线 ` +
              `${Math.round(budget.ms / 1000)}s，按底线执行（调小不会让慢站提前放弃）。`,
          );
        }
        handleSendToAI(
          message.prompt,
          budget.ms,
          { sendId: message.sendId },
          message.runId ?? message.executionId ?? null,
        )
          .then((result) =>
            sendResponse({
              success: true,
              // 把这次实际用的上限带回去：设置页改了有没有生效，能从这里查。
              result: {
                ...result,
                timeoutMs: budget.ms,
                timeoutClampedFrom: budget.clampedFrom,
                timeoutSource: budget.source,
              },
            }),
          )
          .catch((error) => sendResponse(failureEnvelope(error)));
        return true;
    }
  });
}

/**
 * 获取页面状态
 *
 * `lastSend` / `sendTally`（N67）：本页最近一次发送走的是「点按钮」还是「敲 Enter」，
 * 以及累计各走了多少次。没有这两项时，真机回执只能说「发出去了」，
 * 说不了「怎么发出去的」——N64 收口就卡在这个说不清上。
 * 空态返回 `null` / 全 0，**不伪造**默认路径。
 */
function getPageState() {
  const lastSend = getLastSend();
  const sendTally = getSendTally();

  if (!currentConfig) {
    return {
      url: window.location.href,
      platformId: null,
      hasInput: false,
      messageCount: 0,
      lastSend,
      sendTally,
      lastConsentCard,
      consentCards: consentCardEvents.slice(),
    };
  }

  const input = findElement(currentConfig.chatInput);
  const messages = findElements(currentConfig.messageList);

  return {
    url: window.location.href,
    platformId: currentPlatformId,
    hasInput: !!input,
    messageCount: messages.length,
    // ★ 输入框当前还剩多少字（诊断用）。
    //   为什么加：2026-11-21 实测 stepfun 报「输入框里仍留着原文 —— 没有发出去」，
    //   但**页面上下文**实测输入框是**空的**（消息也确实发出去了，messageCount=2）
    //   ⇒ 说明「读到的输入框内容」与「页面真实状态」对不上
    //   ⇒ 没有这个字段就只能靠猜（2026-11-21 因此绕了很久）。
    //   ⚠️ 只给长度与前 60 字，**不给全文**（可能有用户自己的草稿）。
    composerTextLength: composerTextOrNull()?.length ?? null,
    composerTextPreview: (composerTextOrNull() || "").slice(0, 60),
    lastSend,
    sendTally,
    // 服务端最近一次错误（N72 ①）。没采到就是 null ——
    // **不写「服务端正常」**：未采集 ≠ 没发生。
    serverError: getLastServerError(),
    serverErrors: getRecentServerErrors(3),
    // 会话内同意卡片处理记录（2026-12-21）：没有就是 null / []。
    lastConsentCard,
    consentCards: consentCardEvents.slice(),
  };
}

/**
 * 处理文本注入
 */
async function handleInjectText(text) {
  if (!currentConfig) throw new Error("No adapter available");

  const input = findElement(currentConfig.chatInput);
  if (!input) throw new Error("Chat input not found");

  await injectTextSmart(input, text);
  await new Promise((resolve) => setTimeout(resolve, 150));
}

/**
 * 处理点击发送
 *
 * ## 这才是生产路径（N65，2026-11-19）
 *
 * 调用链：`pack-executor` 发 `SEND_TO_AI` → `handleSendToAI()` →
 * `handleInjectText()` + 本函数。各平台 adapter 里那 10 个 `clickSend()`
 * **不在这条链上**（src/ 里零调用点，只有单测在调）。
 *
 * ## 为什么改成调 `send-control.js`
 *
 * 旧实现内联在这里、直接摸全局 `document`，所以**一条测试都没有**，而它偏偏是
 * 真正决定「发不发得出去」的那段。其中一行是 `!button.disabled` —— 对
 * `div[role="button"]` 恒真（div 没有 `.disabled`），禁用判定形同不存在。
 *
 * 抽成可注入模块后，jsdom 里能拿真机工件（`div[role=button].ds-button--*`）
 * 摆进去验「空态回落 Enter / 有字态点按钮」。见 tests/send-control.test.mjs。
 */
async function handleClickSend() {
  if (!currentConfig) throw new Error("No adapter available");

  // ★ 记下发送时刻（N72 ①）：失败时要靠它把「这次发送相关的服务端错误」
  // 从「几分钟后无关的后台轮询错误」里挑出来。
  //   真机实测（kimi）：发送 +0.2s 是 Chat 的 resource_exhausted，
  //   +176.5s 是无关的 MessageCenter 401 —— 只看「最近一条」会指错原因。
  lastSendAt = Date.now();

  // ★ 发送**前**的页面拒答文案快照（N56）。
  //
  // 为什么需要：页面里**可能一直**有某句拒答文案（折叠面板里的说明等），
  // ⇒ 只看「发送后有没有」会误判 ⇒ 只认「**发送前没有、发送后才出现**」的。
  rejectSnapshotBeforeSend = snapshotRejectTexts(document);

  const result = await clickSendCore({
    document,
    config: currentConfig,
    findElement,
    isDisabled,
  });

  // 把走的是哪条路径记下来：历史回执里「点了按钮」与「敲了 Enter」完全同形，
  // 导致「按钮路径到底有没有被执行」无法从回执判断（N64 收口卡在这一点）。
  // 这行日志是唯一能事后回答该问题的痕迹。
  console.debug(
    `[prompt-pack] send path=${result.path} reason=${result.reason} enter=${result.enterDispatched}`,
  );

  return result;
}

/**
 * 开一个新会话 —— 具体实现在 ./new-session-control.js。
 *
 * 为什么抽出去：那段逻辑原先直接摸全局 document，node:test 里跑不了，
 * 于是只能靠每站 4–7 分钟的真机判断它对不对。抽成可注入模块后，
 * jsdom 里可以把 5 个活跃站的真实 DOM 各摆一遍，变异锚也终于能咬到
 * **行为**而不是源码长相。这里只负责把当前平台的依赖接进去。
 *
 * @param {boolean} strict 来自 Pack 步骤的 `fresh_session` 取值
 */
async function handleNewSession(strict = false) {
  return handleNewSessionCore({
    document,
    config: currentConfig,
    strict,
    // 会话能力矩阵按当前站点的 platformId 取值（单一事实源），随回执带回。
    platformId: currentPlatformId,
    findVisibleElement,
    isElementRendered,
    findElements,
    // H-25（2026-11-29）：给「条数没降但会话换了」的内容通道提供基准与读数。
    // 只用 config.messageContent 抽，不另立一套取法——基准与采样必须是
    // 同一把尺子（否则内容通道会静默失效，同 latestContentOf 的注释）。
    readLatestContent: () =>
      currentConfig ? latestContentOf(findElements(currentConfig.messageList)) : null,
  });
}

/**
 * 执行一次「向 AI 发消息并等回复」
 *
 * 后台 pack-executor 的 AI 步骤发的是 SEND_TO_AI（见 pack-executor.js 的
 * _executeAIStep）。这条链路此前是**断的**：内容脚本没有对应分支，
 * sendMessage 拿不到响应，AI 步骤拿到 undefined 还被当成成功，
 * 流程继续往下走 ⇒ Pack 「执行成功」但产物是空的。
 *
 * 这里把三件事串起来：注入文本 → 点发送 → 等回复。
 *
 * **三件事的验证状态不一样，不要一概而论**（见 docs/REAL_MACHINE_REGRESSION.md）：
 *   - 等回复：真机验证过；
 *   - 注入文本：**此前没有**被真机验证过。2026-10-26 W-D1 彩排实测发现，
 *     千问（Slate 编辑器）上注入只改了 DOM、**没进框架的模型** ⇒
 *     发送按钮保持 disabled ⇒ 点击等于没点 ⇒ 必然超时。
 *     现在由 slate-editor.js 的模型感知注入修掉，注入失败会**抛错**
 *     而不是留一个假成功。
 *
 * @param {string} prompt - 要发给 AI 的提示词
 * @param {number} [timeout=60000] - 等回复的超时（毫秒）
 * @returns {Promise<{messageCount: number, content: string, duration: number}>}
 */
async function handleSendToAI(prompt, timeout = 60000, options = {}, runIdArg = null) {
  if (!currentConfig) throw new Error("No adapter available");
  if (!prompt || !String(prompt).trim()) {
    throw new Error("SEND_TO_AI requires a non-empty prompt");
  }

  const runId =
    options?.runId ??
    options?.executionId ??
    runIdArg ??
    (typeof options?.sendId === "string" && options.sendId.includes(":")
      ? options.sendId.slice(0, options.sendId.lastIndexOf(":"))
      : null) ??
    options?.sendId ??
    null;

  // ★ 取消（2026-12-18）：用户在注入/等待期间点了取消 ⇒ 不再继续发送。
  throwIfRunCancelled(runId);

  // ★ 人机验证 / 登录墙（2026-12-18）：发送前页面已经被验证码或登录要求挡住时，
  //   直接判失败并说明原因，不注入、不点击、不尝试绕过。
  throwIfInteractionBlocker();

  // ★ 发送幂等（2026-12-18 刷新重复发送缺陷）：按 sendId 查发送日志。
  //   页面刷新后 sessionStorage 仍在 ⇒ 旧内容脚本已把状态写成 issued/done，
  //   同一步的 SEND_TO_AI 再来时直接拒绝，绝不会在刷新后的页面里重发。
  const sendId =
    typeof options?.sendId === "string" && options.sendId ? options.sendId : null;
  const promptHash = promptFingerprint(prompt);
  if (sendId) {
    const prior = readJournal();
    if (isSendAlreadyIssued(prior, sendId)) {
      const error = new Error(
        "同一提示词在这次执行里已经发送过（页面刷新/跳转后再次收到同一步的发送请求）；" +
          "为避免在会话里留下重复提问，已拒绝重发，本次判为失败。",
      );
      error.code = SEND_ALREADY_ISSUED_CODE;
      error.sendOutcome = SEND_OUTCOME.SUBMITTED;
      throw error;
    }
    writeJournal({
      sendId,
      promptHash,
      state: SEND_JOURNAL_STATES.PREPARING,
      startedAt: Date.now(),
      updatedAt: Date.now(),
    });
  }

  // 发送**之前**数一次消息条数。这个数就是本次发送的「基准」：
  // 超时后后台改「续等」时要用它算 countGrew，不能重新数——否则
  // 「回复在超时之后、续等开始之前刚落地」这种情况会让 countGrew 恒 false，
  // 续等白等满一整个超时窗口。见 retry-policy.resolveInitialCount。
  const baselineMessages = findElements(currentConfig.messageList);
  const baselineCount = baselineMessages.length;

  // 2026-11-12：虚拟列表站点（deepseek / longcat）额外记一份「发送前最新正文」。
  // 这些站长会话会卸载旧回答：新回答落地时滚掉一条老的，条数**不涨**，
  // countGrew 恒 false ⇒ AI 明明答完仍判 Response timeout（A/B 四轮
  // 全失败在 723.x s = 4×180s）。正文文本变了才是这类页面里稳定的信号。
  // 白名单外的平台一律 null ⇒ 只走原来的计数判据，行为不变。
  const baselineContent = shouldTrackBaselineContent(currentPlatformId)
    ? latestContentOf(baselineMessages)
    : null;

  // ★ 发送前清遮挡（N73）
  //
  // 2026-11-20 chatglm 的教训：页面正中盖着「隐私政策更新」模态框时，
  // 按钮**点了**（`clicked:true`），但消息**没发出去** ——
  // `el.click()` 走 JS 调用，不做坐标命中测试，**无视遮挡**。
  // 于是回执里 path=button、serverError=null、错误是「Response timeout」，
  // 三个信号同时指向"站点慢"，而真相是"页面被遮住了"。
  //
  // 这里在**注入之前**就把已知的遮挡清掉；清不掉也不阻断（可能只是提示条），
  // 但要把遮挡信息带进后面的失败回执。
  const composerEl = findElement(currentConfig.chatInput);
  // ★ 用**循环**版：chatglm 的新手引导是多步的（浮层文本写着「1/3」），
  // 一次只清一层的话，下一层立刻又冒出来（2026-11-20 实测）。
  // 每次执行前重读一次浮层策略：用户在设置页改过清单后，不必刷新页面。
  await loadOverlayPolicy();
  const overlay = await dismissOverlays(composerEl);
  if (overlay.dismissed) {
    console.debug(`[prompt-pack] 已关闭遮挡浮层：${overlay.buttons.join(", ")}`);
  }
  // 关掉之后再看一次：还有就是没关掉，要记进回执。
  lastOverlay = overlay.remaining || findBlockingOverlay(composerEl);

  // ★ 发送前也看一眼会话内同意卡片（已有卡片时先拒绝，再注入）。
  maybeDeclineConsentCard();

  // 重复发送检测基准：发送前页面里已有多少条包含这句提示词的用户消息。
  // 只有平台声明了 userMessageList 才启用（未声明返回 null）。
  const echoBaseline = countPromptEchoes(prompt);
  lastSendEchoGuard = echoBaseline === null ? null : { prompt, baseline: echoBaseline };

  // 遮罩清理之后、注入之前再看一次：登录墙/验证码不能被当成普通浮层
  // 自动关闭，也不能继续往里注入。
  throwIfRunCancelled(runId);
  throwIfInteractionBlocker();

  await handleInjectText(prompt);
  // 注入期间可能收到取消请求（或被站点挂出验证码/登录墙）⇒ 点击前再确认。
  throwIfRunCancelled(runId);
  throwIfInteractionBlocker();
  // ★ 点发送**之前**就把日志写成 issued：只要 reload 发生在点击之后，
  //   刷新后的新内容脚本就能凭它拒绝重发（宁可在极小窗口里保守失败，
  //   也不冒重复提问的险）。
  if (sendId) {
    const prior = readJournal();
    writeJournal({
      sendId,
      promptHash,
      state: SEND_JOURNAL_STATES.ISSUED,
      startedAt: prior?.startedAt ?? Date.now(),
      issuedAt: Date.now(),
      updatedAt: Date.now(),
    });
  }
  const sendResult = await handleClickSend();

  // ★ N248：发送刚结束就能确定的「什么都没发生」，不要用 180 秒超时去发现它。
  //
  //   `clickSendCore` 已经如实返回了有没有真的动作；此前这个返回值只进了
  //   console.debug，于是 `reason: "composer-empty"`（输入框里没有我们的文字）
  //   这种**当场就确定没发出去**的情况，要白等一整轮超时、再靠「输入框空 +
  //   条数没涨」推成 `unknown` ⇒ 归 RESPONSE_TIMEOUT ⇒ 续等 ⇒ 再等一轮。
  //
  //   判据收得极窄：只有「既没点按钮、也没派发 Enter」。派发过的（button-disabled
  //   会派发 Enter）一律不判，因为那一下可能真的发出去了。
  const receiptError = sendReceiptError(sendResult);
  if (receiptError) {
    // 动作层面确定没发出去 ⇒ 日志清回 preparing/无，不把后续重试挡死。
    if (sendId) clearJournalForSend(sendId);
    throw receiptError;
  }

  // ★★ 记下**点击后**输入框的状态（2026-11-21 实测，stepfun）：
  //
  //   站点清空输入框是**异步**的 ⇒ 点击刚返回时输入框里**还是原文**
  //   （实测 `afterClick: valLen=112`）⇒ 但 3 秒后就空了（消息确实发出去了）。
  //   ⇒ 而超时时（180 秒后）再读，拿到的是**空** ⇒ 本该判「可能已发出只是慢」。
  //   ⇒ ★ 但真机回执里写的是「**输入框里仍留着原文** —— 没有发出去」
  //   ⇒ 说明超时那一刻读到的**仍是 112**（**过期值**）⇒ **判错了**。
  //
  // ⇒ 修法：**等输入框真的变了**再开始计时 ⇒
  //   - 若它在 N 秒内变了（变空）⇒ 说明消息**发出去了**
  //   - 若它一直没变 ⇒ 说明**真的没发出去**
  // ⇒ 这样「输入框内容」就是一个**可靠的判据**，而不是一个可能过期的快照。
  // ★★ **不阻塞**：settle 观察**并行**跑，不占用等待期的时间。
  //
  //   为什么改成不阻塞（2026-11-21 实测）：
  //   - 第一版：**等满 8 秒**才进等待期 ⇒ jsdom 的 SEND_TO_AI 用例（10 秒超时）直接红
  //   - 第二版：等满 2 秒 ⇒ 仍是**纯浪费**（虚拟列表站的输入框本来就不清空）
  //   ⇒ settle 判据的价值只是「提供**正向**证据」⇒ **不该挡路**
  //
  // ⚠️ 只把「输入框变空」当成「消息发出去了」的**正向**证据，
  //   **绝不**把「输入框一直非空」当成「没发出去」的证据：
  //   qianwen 虚拟列表站**发送后输入框仍然留着内容**（正常行为）
  //   ⇒ 第一版那样写 ⇒ **把正常判成失败**（测试直接红了）
  //
  // ⇒ 「输入框一直没变」有两种可能：① 真没发出去 ② 站点压根不清空
  //   ⇒ **不可分辨** ⇒ **不下结论** ⇒ 继续等回复。
  const composerBaseline = composerTextOrNull()?.length ?? null;
  const composerSettledPromise = waitComposerSettled(composerBaseline, COMPOSER_SETTLE_MS);

  try {
    const result = await handleWaitForResponse(timeout, baselineCount, baselineContent, lastSendEchoGuard, { runId });
    if (sendId) {
      const prior = readJournal();
      writeJournal({
        sendId,
        promptHash,
        state: SEND_JOURNAL_STATES.DONE,
        startedAt: prior?.startedAt ?? Date.now(),
        issuedAt: prior?.issuedAt ?? null,
        doneAt: Date.now(),
        updatedAt: Date.now(),
      });
    }
    // settle 观察只是「正向证据」；成功了就无所谓了
    composerSettledPromise?.catch?.(() => {});
    return result;
  } catch (error) {
    // ★ 取消 / 人机验证 / 登录墙必须立刻上报：不能白等 composer settle，
    //   否则用户点了取消还要等好几秒才看到失败。
    if (
      error?.code === EXECUTION_CANCELLED_CODE ||
      error?.blocker ||
      error?.code === "CHALLENGE_REQUIRED" ||
      error?.code === "LOGIN_REQUIRED"
    ) {
      composerSettledPromise?.catch?.(() => {});
      throw error;
    }
    // ★ 超时时把 settle 的观察结果带进错误消息（若有）：
    //   「输入框在 2 秒内变空」⇒ 消息**确实发出去了**（是服务端慢，不是没发出去）
    const settled = await composerSettledPromise.catch(() => null);
    if (settled && settled.changed && settled.text !== null && settled.text.length === 0) {
      error.inputCleared = true;
    }
    // 超时不是「没发出去」，是「发出去了没等到」。把两个基准挂上去，
    // 好让后台选择「续等」而不是「重发」（N21），且续等不丢内容基准。
    if (error?.code === RESPONSE_TIMEOUT_CODE) {
      error.baselineCount = baselineCount;
      error.baselineContent = baselineContent;
    }
    throw error;
  }
}

/**
 * 从一组消息元素里取「最新一条」的正文。
 *
 * 发送前基准与等待采样必须共用这一个函数：两边若各自写一遍提取逻辑，
 * 一旦某天改了 messageContent 的取法，基准和采样就会变成两把不同的尺子，
 * 内容型增长信号会静默失效（或更糟：把旧回答当成新回复）。
 *
 * @param {Element[]} messages - findElements(currentConfig.messageList) 的结果
 * @returns {string} 最新正文；没有消息时为空串
 */
function latestContentOf(messages) {
  return extractMessageContent(messages[messages.length - 1], currentConfig.messageContent);
}

/**
 * 检查 AI 是否正在输入
 */
function isTyping() {
  if (!currentConfig) return false;

  // 检查停止按钮
  // 停止按钮与打字指示器都必须做**可见性**判定：真实站点空闲态会把这类元素
  // 留在 DOM 里（display:none）。按「存在即命中」判定会让 isTyping() 恒为 true，
  // 于是 handleWaitForResponse 永远等不到「不再打字」，每次执行都超时。
  if (currentConfig.stopButton) {
    const stopButton = findVisibleElement(currentConfig.stopButton);
    if (stopButton) return true;
  }

  // 检查输入指示器
  if (currentConfig.typingIndicator) {
    const indicator = findVisibleElement(currentConfig.typingIndicator);
    if (indicator) return true;
  }

  return false;
}

/**
 * 等待「输入框内容变了」或「超时」。
 *
 * ## 为什么需要它（2026-11-21 实测，stepfun）
 *
 * 站点清空输入框是**异步**的 ⇒ 点击刚返回时输入框里**还是原文**
 * （实测 `afterClick: valLen=112`）⇒ 3 秒后才空（消息确实发出去了）。
 *
 * ⇒ 而「超时那一刻读到的输入框内容」如果是**点击瞬间的旧值**，
 *   就会被误判成「**输入框里仍留着原文 —— 没有发出去**」
 *   ⇒ **判错了**（真机回执里就出现过这条）。
 *
 * ⇒ 所以：**先等输入框真的变了**，再进等待期：
 * - 变了（通常变空）⇒ 消息**发出去了** ⇒ 继续等回复
 * - 一直没变 ⇒ 消息**真的没发出去** ⇒ 立刻报错（不白等 180 秒）
 *
 * @param {number|null} baselineLen - 点击后输入框的长度（null = 读不到）
 * @param {number} timeoutMs
 * @returns {Promise<{changed: boolean, text: string|null}>}
 */
async function waitComposerSettled(baselineLen, timeoutMs) {
  // ⚠️ `timeoutMs = 0` ⇒ **不等**（jsdom 测试用；生产是 8000）
  if (timeoutMs <= 0) return { changed: true, text: composerTextOrNull() };
  const deadline = Date.now() + timeoutMs;
  let text = composerTextOrNull();
  while (Date.now() < deadline) {
    text = composerTextOrNull();
    if (text === null) return { changed: true, text: null };   // 读不到 ⇒ 不下结论
    if (text.length !== baselineLen) return { changed: true, text };
    await new Promise((r) => setTimeout(r, 500));
  }
  return { changed: false, text };
}

/**
 * 输入框里现在还有没有文字。
 *
 * 读不到输入框返回 `null`（=证据不足），**不要用空串冒充「空的」**：
 * 「页面上没有输入框」与「输入框是空的」是两件事，前者不能用来推断消息已发出。
 *
 * @returns {string|null}
 */
function composerTextOrNull() {
  if (!currentConfig) return null;
  const el = findElement(currentConfig.chatInput || []);
  if (!el) return null;
  if (typeof el.value === "string") return el.value;
  return typeof el.textContent === "string" ? el.textContent : null;
}

/**
 * 等待 AI 响应完成
 *
 * 「完成」的定义（2026-11-04 起）：**内容稳定**——正文连续
 * 一段窗口（wait-policy 的 STABLE_MS_DEFAULT）不再变化才算生成结束。
 * 旧判据「消息数增加 且 不在生成中」在千问真机上提前返回，
 * 取回的全是流式开头碎片（'收到，'）——见 wait-policy.js 顶部。
 * `isTyping()` 仍保留为**继续等**的信号：指示器认得准的平台
 * 在思考暂停期不会被稳定性判据误放行。
 *
 * 「有新回复」现在有两条通道（`wait-policy.hasNewReply`）：
 *   计数增长（老判据，所有平台照旧）**或**内容相对发送前基准变了。
 * 后者只对白名单内的虚拟列表站点启用，且仍要过「正文非空 + 连续 8 秒稳定」。
 *
 * @param {number} [timeout=60000] - 等多久算超时（毫秒）
 * @param {number} [baselineCount] - 发送前的消息条数。给了就必须用它，
 *   **不许重新快照**（那是续等路径，见 retry-policy.resolveInitialCount）
 * @param {string|null} [baselineContent] - 发送前的最新正文。非字符串一律关掉
 *   内容通道（见 retry-policy.resolveBaselineContent），绝不就地快照
 */
async function handleWaitForResponse(
  timeout = 60000,
  baselineCount,
  baselineContent,
  duplicateGuard = null,
  options = {},
) {
  if (!currentConfig) throw new Error("No adapter available");
  const runId = options?.runId ?? null;

  // ★ 取消 / 人机验证 / 登录墙：进入等待前先判一次，避免开始一段注定要中止的等待。
  throwIfRunCancelled(runId);
  throwIfInteractionBlocker();

  const startTime = Date.now();
  const initialCount = resolveInitialCount(
    findElements(currentConfig.messageList).length,
    baselineCount,
  );
  const initialContent = resolveBaselineContent(baselineContent);
  let lastContent = null;
  let lastChangeAt = null;

  // ★ 等待期的遮挡守卫（N73 剩余项①）。
  //
  // 发送前的清理只解决「**发送时**页面已被挡住」。但有些站的浮层是
  // **发完消息才弹的**（发完给推荐、弹引导、提示升级）——
  // 那时消息已经发出去了，但浮层盖住了回复区域 ⇒ 采集器看不见回复
  // ⇒ 又是「Response timeout」。
  //
  // ⇒ 等待期间每 2 秒看一眼（不是每 500ms 轮询都查 —— 那个遍历全页 + getComputedStyle
  // 在真机上不便宜），有浮层就关掉。
  const overlayGuard = createOverlayGuard({
    target: findElement(currentConfig.chatInput),
    onDismiss: ({ button }) => {
      console.debug(`[prompt-pack] 等待期关掉了遮挡浮层：${button}`);
      lastOverlay = null;
    },
    onBlocked: ({ overlay, reason }) => {
      // 关不掉也要**记住** —— 超时时回执里要能说出「被什么挡住了」。
      lastOverlay = overlay;
      console.debug(`[prompt-pack] 等待期有遮挡浮层且关不掉：${reason}`);
    },
  });

  // 进入等待前先处理一次（卡片可能刚在发送后出现）。
  maybeDeclineConsentCard();

  return new Promise((resolve, reject) => {
    let interval = null;
    let settled = false;

    const cleanupWait = () => {
      if (interval) clearInterval(interval);
      interval = null;
      overlayGuard.stop();
      unregisterWaitHandle(waitHandle);
    };
    const failWait = (error) => {
      if (settled) return;
      settled = true;
      cleanupWait();
      reject(error);
    };
    const waitHandle = {
      runId,
      cancel: () => {
        failWait(buildCancelledError());
      },
    };
    registerWaitHandle(waitHandle);

    interval = setInterval(() => {
      if (settled) return;

      // ★ 用户取消（2026-12-18）：取消消息可能先于等待登记到达 ⇒ 每 tick 自查一次。
      if (isRunCancelled(runId)) {
        failWait(buildCancelledError());
        return;
      }

      // ★ 人机验证 / 登录墙（2026-12-18）：等待期间页面被挑战或登录要求挡住时
      //   立刻判失败并带上原因（区分验证码挑战与需要登录），不继续空等超时，
      //   也不自动点击/绕过验证。
      const blocker = detectCurrentBlocker();
      if (blocker) {
        const error = buildBlockerError(blocker);
        error.baselineCount = initialCount;
        error.baselineContent = initialContent;
        failWait(error);
        return;
      }

      // ★ 会话内同意卡片（2026-12-21）：Duck.ai 的位置询问卡片会卡住回复生成，
      //   等待期间每 500ms 看一眼；只点已知「拒绝」按钮，不确定就不点。
      maybeDeclineConsentCard();

      // ★ 重复发送检测（2026-12-18）：页面里的用户消息数若比发送前多出 **2 条以上**
      //   包含同一提示词的气泡，说明这一步被发了不止一次 ⇒ 判失败、不再报成功。
      //   发送前基准在 handleSendToAI 里取（发送前页面已有多少条同文案用户消息）。
      if (duplicateGuard) {
        const echoes = countPromptEchoes(duplicateGuard.prompt);
        if (echoes !== null && echoes > duplicateGuard.baseline + 1) {
          const error = new Error(
            `检测到同一提示词在页面上出现了 ${echoes} 条用户消息（本次只应发送 1 次）——` +
              "判定为重复发送，本次执行失败、不重试。",
          );
          error.code = DUPLICATE_SEND_DETECTED_CODE;
          error.sendOutcome = SEND_OUTCOME.SUBMITTED;
          error.baselineCount = initialCount;
          error.baselineContent = initialContent;
          failWait(error);
          return;
        }
      }
      if (Date.now() - startTime > timeout) {
        // 先分辨「慢」「没发出去」「看不见」—— 这三件事此前全叫 Response timeout（N70）。
        // 判据只有两条，都是页面自身的事实：消息多了没有、输入框空了没有。
        // ★★ 先问「站点自己有没有说它还没准备好」
        //   （2026-11-21 stepfun：消息发出去了，但页面显示「正在准备资源」，
        //    32 秒 / 180 秒都不变 ⇒ **站点生成卡住**，不是我们的问题）
        const generationStuck = findGenerationStuckSignal(document);
        const verdict = classifySendOutcome({
          initialCount,
          currentCount: findElements(currentConfig.messageList).length,
          composerText: composerTextOrNull(),
          generationStuck,
        });
        // 只有「真的发出去了」才沿用 Response timeout（后台据此续等而不是重发）。
        // 另外两种都换成专属错误码：重发治不好它们，只会把同一句话再发一遍。
        // ⚠️ 文案要说清楚**是哪一种**超时（2026-11-20 修正）：
        //   此前一律叫「Response timeout」，而 `verdict.why` 里其实已经区分了
        //   「没发出去」「读不到输入框」「可能已发出只是慢」三种。
        //   ⇒ 把 why 一起放进 error.message，别让排查只能靠猜。
        //
        // 🔧 2026-11-29（H-09）：再补一种——「回复侧容器还没真机取证」。
        //   duck.ai 的回复容器在站点 84f2 期间拿不到，adapter 里写着
        //   replyPathVerified=false 却没人读 ⇒ 它的超时看起来和「站点慢」
        //   一模一样。这里把限定语拼进文案，让原因一眼可见。
        //   未取证平台之外 hint 为空串 ⇒ 原有文案一个字节都不变。
        const unverifiedHint = replyPathUnverifiedHint(currentPlatformId);
        // N247：构造收进 retry-policy.buildTimeoutError，生产与测试共用一份。
        // 那里有一行 `code = verdict.code || RESPONSE_TIMEOUT_CODE` 是
        // 「unknown 不许重发」的唯一防线 —— 以前写在这里，测试只能复刻，
        // 而复刻的测试验证的不是生产。
        const error = buildTimeoutError(verdict, unverifiedHint);
        // ★ 服务端错误码（N72 ①）：这是「站点拒答」与「我们没发出去」的唯一分界。
        // 之前两者在回执里长得一模一样（都叫 Response timeout），
        // 于是配额/过载/会话失效这类**服务端原因**看起来像链路坏了。
        // 优先用「发送附近」的那条（±窗口）；没有就退回「最近一条」。
        // 遮挡浮层（N73）：超时时若页面被模态框盖着，这才是真正的原因。
        const ov = lastOverlay;
        if (ov) {
          error.overlay = {
            overlayClass: ov.overlayClass,
            zIndex: ov.zIndex,
            buttons: ov.buttons,
            text: ov.text,
            selectorHint: ov.selectorHint,
            // ★ 结构指纹（N73 剩余项③）：**不含任何文本**，
            //   但足够在 DevTools 里定位到同一个浮层。
            //   不落 outerHTML —— 浮层里可能有用户昵称/输入内容。
            structure: ov.structure,
          };
        }
        // ★★ 必须**过滤掉站点常驻接口的失败**（2026-11-21 实测，stepfun）
        //
        //   页面**一打开**就有一个常驻 404：
        //   `/api/step.recsys.abtest.ABTestService/AssignAllVariant`（分流实验）
        //   ⇒ 原来的兜底 `getLastServerError()` **不看时间、不看接口**
        //   ⇒ **只要最近有一条错误就拿来当拒答**
        //   ⇒ ⇒ 分流 404 被当成了「这次发送被服务端拒答」
        //   ⇒ ⇒ 错误消息写「**服务端返回了错误**（HTTP 404）——这是服务端拒答」⇒ **完全误导**
        //
        //   现象：stepfun **连续 6 轮**在 step_2 挂掉，每次都报 404，
        //   而那个接口是 **abtest（分流）**，跟对话毫无关系。
        //
        // ⇒ 只把「**对话接口**的失败」当拒答（分流/埋点/监控/配置一律不算）。
        const srv = getConversationServerError(lastSendAt) || getConversationServerError();
        if (srv) {
          error.serverError = {
            code: srv.code,
            reason: srv.reason,
            api: srv.api,
            httpStatus: srv.httpStatus,
            at: srv.at,
          };
        }

        // ★★ 页面拒答文案（N56）：longcat 实测的失败形态是
        //   「服务出错啦，请稍后再试。」—— **纯页面文案，没有错误码**
        //   ⇒ 上面那个采集器（只认响应体里的 error.code）**采不到**
        //   ⇒ 判成 Response timeout ⇒ 重发 3 次 ⇒ 每次等满 4×180s。
        //
        // ⇒ 这里补一个来源：**发送后新出现**的拒答文案。
        //   ⚠️ 必须用「发送前快照」对比，否则页面里一直有的说明文字会误判。
        const pageReject = detectNewRejectText(rejectSnapshotBeforeSend, document);
        if (pageReject.found && pageReject.isNew) {
          // ⚠️ 不覆盖已有的 serverError —— 错误码比文案**更可信**
          //   （错误码是结构化的，文案可能是巧合命中）。
          if (!error.serverError) {
            error.serverError = {
              // 没有结构化错误码 ⇒ 用一个**明确的**自定义码，
              // 让后台知道这是「页面上写着的拒答」而不是「响应体里的错误码」。
              code: "page_rejected",
              reason: pageReject.text,
              api: null,
              httpStatus: null,
              at: new Date().toISOString(),
              source: "page-text",
            };
          }
        }
        // 续等**再超时**时也要把基准带下去。此前这里没挂，第二次续等
        // 就会拿不到 baselineCount → 后台直接抛 RESUME_WAIT_NO_BASELINE，
        // 明明还能等却不许等了。内容基准同理。
        error.baselineCount = initialCount;
        error.baselineContent = initialContent;
        // N249：守卫自己出了几次异常 —— 0 次不带（老回执形状不变）。
        if (overlayGuard.errors > 0) error.overlayGuardErrors = overlayGuard.errors;
        failWait(error);
        return;
      }

      const messages = findElements(currentConfig.messageList);
      const currentCount = messages.length;
      const content = latestContentOf(messages);

      const state = sampleWaitState({
        countGrew: currentCount > initialCount,
        content,
        baselineContent: initialContent,
        now: Date.now(),
        lastContent,
        lastChangeAt,
      });
      lastContent = state.lastContent;
      lastChangeAt = state.lastChangeAt;

      if (state.ready && !isTyping()) {
        // ★★★ 拿到的「回复」可能**根本不是回复** —— 而是站点的拒答文案。
        //
        // 2026-11-21 补（longcat 归因的连带发现）：
        //   超时分支有页面拒答检测，但**这条「拿到回复」的路径没有**。
        //   ⇒ 若站点**立刻**回了拒答（不等满 4×180s），我们的等待逻辑会
        //     判定「有回复了」⇒ **把错误文案当成 AI 的回复读走**
        //   ⇒ 产物里混进「服务出错啦，请稍后再试。」
        //   ⇒ 上层完全看不出这是失败（回执 success=true）。
        //
        // ⇒ 这里补一次检测：命中 ⇒ 当**失败**处理，并挂上 serverError
        //   ⇒ 后台据此判「不重试」（重发完全无效）。
        const pageRejectOnReady = detectNewRejectText(rejectSnapshotBeforeSend, document);
        if (pageRejectOnReady.found && pageRejectOnReady.isNew) {
          const error = new Error(
            `站点明确写了拒答（${pageRejectOnReady.text}）——这不是回复，重发无效。`,
          );
          error.code = "PAGE_REJECTED";
          error.serverError = {
            code: "page_rejected",
            reason: pageRejectOnReady.text,
            api: null,
            httpStatus: null,
            at: new Date().toISOString(),
            source: "page-text",
          };
          error.sendOutcome = "submitted";
          error.baselineCount = initialCount;
          error.baselineContent = initialContent;
          failWait(error);
          return;
        }

        if (settled) return;
        settled = true;
        cleanupWait();
        resolve({
          messageCount: currentCount,
          content,
          duration: Date.now() - startTime,
          // ★ 基准随成功信封一起交出去（2026-11-24 加）。
          //
          // 超时分支本来就挂了这两个值（上面 reject 那段），但**成功**分支
          // 一直没挂。而「拿到内容了、只是内容太短」这个失败恰恰发生在
          // **成功分支返回之后**（后台的 assertUsableAIContent）——
          // 那时后台要续等，却拿不到发送前的基准 ⇒ 只能就地快照 ⇒
          // 快照里已经包含那条短回复 ⇒ countGrew 恒 false ⇒ 白等满整个窗口。
          baselineCount: initialCount,
          baselineContent: initialContent,
          consentCards: consentCardEvents.slice(),
        });
      }
    }, 500);
  });
}

// 启动
initialize();

// ── 服务端错误码采集（N72 ①）──────────────────────────────────────
//
// 装在**页面加载时**（而不是发送时）：站点可能在任何时刻拒答，
// 而我们要的是「最近一次服务端说了什么」，包括发送之前发生的那些。
//
// 幂等：扩展重载会在同一页面里再注入一次，`installServerErrorWatch` 有防重标记。
//
// ⚠️ isolated world 里的 hook 对页面**无效**（页面用自己的 fetch）。
//    真正抓错误码的是 MAIN world 那个脚本（main-world-server-error.js），
//    它用 postMessage 报过来 —— 这里负责接收。
installMainWorldBridge();
installServerErrorWatch();
