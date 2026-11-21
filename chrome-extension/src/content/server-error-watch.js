/**
 * 服务端错误码采集 —— 补上「我们没采集的那一层」（N72 ①）
 *
 * ## 为什么需要它
 *
 * 2026-11-20 13:45 起 kimi 连续失败 4 次，回执只写得出两种话：
 * 「Response timeout」与「输入框里仍留着原文 —— 没有发出去」。
 *
 * 排查花了近 1.5 小时，绕了四个方向（注入追加 / 草稿残留 / 标签页取错 / 代码回归），
 * 全是错的 —— 因为**回执里没有任何一处承载服务端的错误码**。
 *
 * 真正的答案在第一个网络监听里就有：
 *
 *     [200] /apiv2/kimi.gateway.chat.v1.ChatService/Chat
 *            {"error":{"code":"resource_exhausted",
 *                      "details":[{"debug":{"reason":"REASON_SERVER_OVERLOADED_FOR_FREE_..."}}]}}
 *
 * ⇒ **kimi 服务端在聊天接口上直接拒答**（免费用户服务端过载）。
 * 这与「链路坏了」的处置完全相反：前者等服务端恢复，后者改代码。
 *
 * ## 为什么装在页面里（content-script）而不是扩展进程
 *
 * 服务端的错误码只出现在**页面自己的 fetch/XHR 响应体**里。扩展的
 * service worker 看不到页面请求；只有 content-script 与页面同处一个 JS 世界，
 * 才能 hook 到 `fetch` / `XMLHttpRequest`。
 *
 * ## 采集范围
 *
 * 只在**发送动作发生之后**采集，且只保留「看起来像服务端错误」的响应：
 *   - HTTP 状态码 >= 400；或
 *   - 响应体里带 `error.code` / `error.details` 字段。
 *
 * ⚠️ **为什么不能只看 HTTP 状态**：kimi 的 Chat 接口在过载时返回的是
 * **HTTP 200 + 业务错误码**（`resource_exhausted`）。只看状态码会完全漏掉它
 * —— 那正是今天踩的坑。
 *
 * ## 诚实性约定
 *
 * - **没采到**就报 `null`，绝不写「服务端正常」——「未采集」≠「没发生」；
 * - 只保留**最近一条**服务端错误（我们要的是「最近这次为什么被拒」）；
 * - **不记录响应体全文**（可能含用户内容与凭据），只留错误码与 reason。
 */

const MAX_KEEP = 5;

/** @type {{code: string|null, reason: string|null, api: string|null, httpStatus: number|null, at: number}|null} */
let lastServerError = null;

/** 最近若干条服务端错误（按时间倒序），供诊断用 */
const recent = [];

/**
 * 从响应体里抽出错误码。
 *
 * 兼容几种常见形态（2026-11-20 在 kimi / 百度 / deepseek 上各见过一种）：
 *   ① `{"error":{"code":"resource_exhausted","details":[{"debug":{"reason":"..."}}]}}`
 *   ② `{"code":"unauthenticated","details":[...]}`
 *   ③ `{"error":"some message"}`（裸字符串）
 *
 * ⚠️ **kimi 用的是 Connect 协议**（`content-type: application/connect+json`），
 * 响应体**不是**一个 JSON，而是**多帧拼接**：
 *
 *     \x00\x00\x00\x00\x10{"heartbeat":{}}\x00\x00\x00\x00\x1b{"eventOffset":1,"done":{}}
 *     \x02\x00\x00\x01\xef\xbf\xbd{"error":{"code":"resource_exhausted",...}}
 *
 * 每帧 = **1 字节标志 + 4 字节长度（大端）** + 载荷。所以整段 `JSON.parse`
 * 必然失败 —— 这正是第一次接入时 hook 没抓到任何东西的原因。
 *
 * @param {string} body
 * @returns {{code: string|null, reason: string|null}|null}
 */
export function extractServerError(body) {
  if (!body || typeof body !== "string") return null;

  // ① 先试整段 JSON（普通 REST 接口）
  const direct = extractFromJson(body);
  if (direct) return direct;

  // ② 再试 Connect / gRPC-web 的多帧格式
  return extractFromFrames(body);
}

/** 整段就是一个 JSON 的情形 */
function extractFromJson(body) {
  if (!/"error"\s*:|^\s*\{\s*"code"\s*:/.test(body)) return null;
  let json;
  try {
    json = JSON.parse(body);
  } catch {
    return null;
  }
  return pickError(json);
}

/**
 * Connect / gRPC-web 的多帧格式。
 *
 * 帧头：1 字节 flags + 4 字节长度（大端 uint32）。长度含**后续的 5 字节头**。
 * 我们不需要严格解析流，只需要**把每一帧的载荷当 JSON 试一遍** ——
 * 找到哪一帧带 error 就行。
 */
function extractFromFrames(body) {
  // 先按「5 字节头 + 载荷」切；切不准也不要紧 —— 下面还会逐个 JSON 试。
  const frames = [];
  let i = 0;
  while (i + 5 <= body.length) {
    const len = readUint32BE(body, i + 1);
    if (len >= 5 && i + len <= body.length) {
      frames.push(body.slice(i + 5, i + len));
      i += len;
    } else {
      // 长度不可信（可能有 UTF-8 替换字符导致字节数对不上）⇒ 退化成「按 { } 切」
      break;
    }
  }

  // 逐帧试 JSON
  for (const f of frames) {
    const r = extractFromJson(f.trim());
    if (r) return r;
  }

  // 退化路径：帧头可能对不齐（多字节字符），改成在整串里找 JSON 对象片段。
  // 用「从每个 { 开始、到匹配的 } 结束」的方式切出候选，逐个试。
  for (const chunk of jsonObjectsIn(body)) {
    const r = extractFromJson(chunk);
    if (r) return r;
  }
  return null;
}

/** 读 4 字节大端 uint32 */
function readUint32BE(str, at) {
  return (
    ((str.charCodeAt(at) & 0xff) << 24) |
    ((str.charCodeAt(at + 1) & 0xff) << 16) |
    ((str.charCodeAt(at + 2) & 0xff) << 8) |
    (str.charCodeAt(at + 3) & 0xff)
  ) >>> 0;
}

/** 从字符串里切出所有看起来像 JSON 对象的片段（花括号配平） */
function jsonObjectsIn(s) {
  const out = [];
  let depth = 0;
  let start = -1;
  let inStr = false;
  let esc = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0 && start >= 0) {
        out.push(s.slice(start, i + 1));
        start = -1;
      }
      if (depth < 0) depth = 0;
    }
  }
  return out;
}

/** 从一个已解析的 JSON 里挑出错误码与 reason */
function pickError(json) {
  if (!json || typeof json !== "object") return null;

  const err = json.error;
  if (typeof err === "string" && err) {
    return { code: null, reason: err.slice(0, 160) };
  }
  if (!err || typeof err !== "object") {
    // 顶层 `code` 形态（如 `{"code":"000"}` / `{"code":"unauthenticated"}`）
    if (typeof json.code === "string" && json.code && json.code !== "000") {
      return { code: json.code, reason: extractReason(json) };
    }
    return null;
  }

  const code = typeof err.code === "string" ? err.code : null;
  if (!code || code === "000") return null;
  return { code, reason: extractReason(err) ?? extractReason(json) };
}

/** 从 `details[0].debug` 里取 reason / localizedMessage.message */
function extractReason(obj) {
  const d = obj?.details?.[0]?.debug;
  const reason = d?.reason ?? d?.localizedMessage?.message ?? null;
  return typeof reason === "string" ? reason.slice(0, 200) : null;
}

/** 记一条服务端错误 */
function record(api, httpStatus, code, reason) {
  const rec = {
    code: code ?? null,
    reason: reason ?? null,
    api: api ?? null,
    httpStatus: httpStatus ?? null,
    at: Date.now(),
  };
  lastServerError = rec;
  recent.unshift(rec);
  if (recent.length > MAX_KEEP) recent.length = MAX_KEEP;
  return rec;
}

/**
 * 装上监听（幂等）。content-script 在每个页面注入一次，但同一个页面里
 * 可能有多个实例（扩展重载），所以要有防重标记。
 *
 * @param {{windowObj?: Window}} [opts]
 * @returns {boolean} 是否是这次新装的（false = 已经装过）
 */
export function installServerErrorWatch(opts = {}) {
  const w = opts.windowObj ?? (typeof window !== "undefined" ? window : undefined);
  if (!w) return false;
  if (w.__serverErrorWatchInstalled) return false;
  w.__serverErrorWatchInstalled = true;

  // ── fetch ──────────────────────────────────────────────────────
  const origFetch = w.fetch;
  if (typeof origFetch === "function") {
    w.fetch = function patchedFetch(...args) {
      const p = origFetch.apply(this, args);
      return p.then(
        async (res) => {
          try {
            // 只看状态码异常的；业务错误码（200 + error.code）需要读体，
            // 读体要 clone —— 所以对 2xx 也读，但只读一小段。
            const clone = res.clone();
            const text = await clone.text();
            const parsed = extractServerError(text);
            if (parsed) {
              record(urlOf(args[0]), res.status, parsed.code, parsed.reason);
            } else if (res.status >= 400) {
              record(urlOf(args[0]), res.status, null, `HTTP ${res.status}`);
            }
          } catch {
            // 读体失败（opaque 响应等）——不影响原流程
          }
          return res;
        },
        (err) => {
          record(urlOf(args[0]), null, null, `网络失败：${String(err?.message || err).slice(0, 120)}`);
          throw err;
        },
      );
    };
  }

  // ── XMLHttpRequest ────────────────────────────────────────────
  const XHR = w.XMLHttpRequest;
  if (XHR && typeof XHR.prototype?.open === "function") {
    const origOpen = XHR.prototype.open;
    const origSend = XHR.prototype.send;
    XHR.prototype.open = function patchedOpen(method, url, ...rest) {
      this.__serverErrorUrl = url;
      this.__serverErrorMethod = method;
      return origOpen.call(this, method, url, ...rest);
    };
    XHR.prototype.send = function patchedSend(...args) {
      this.addEventListener("load", () => {
        try {
          const parsed = extractServerError(this.responseText);
          if (parsed) {
            record(this.__serverErrorUrl, this.status, parsed.code, parsed.reason);
          } else if (this.status >= 400) {
            record(this.__serverErrorUrl, this.status, null, `HTTP ${this.status}`);
          }
        } catch {
          // 跨域响应读不到 responseText —— 忽略
        }
      });
      return origSend.apply(this, args);
    };
  }

  return true;
}

/** 从 fetch 的第一个参数里取出 URL（可能是 Request 对象或字符串） */
function urlOf(input) {
  try {
    if (typeof input === "string") return input;
    if (input && typeof input.url === "string") return input.url;
  } catch {}
  return null;
}

/**
 * 接收 MAIN world 报来的错误（N72 ①）。
 *
 * ## 为什么需要这一段
 *
 * MV3 的 content script 默认在 **ISOLATED world** —— 改它的 `window.fetch`
 * 对页面**毫无作用**（页面用的是 MAIN world 的 fetch）。
 * 2026-11-20 实测证实：hook 装在 isolated world 时，Playwright 在 MAIN world
 * 里看到 `window.fetch` 完全没被 patch。
 *
 * 所以真正的 hook 必须在 MAIN world（`main-world-server-error.js`，
 * manifest 里 `world:"MAIN"`），它用 `postMessage` 把错误报过来，
 * 由这一段接收并落库。
 *
 * @param {MessageEvent} event
 */
function onMainWorldMessage(event) {
  // 只收同源消息（避免别的页面/扩展注入的假消息）
  if (event.source !== window) return;
  const data = event.data;
  if (!data || typeof data !== "object") return;
  if (!("__serverError" in data)) return;
  const rec = data.__serverError;
  if (!rec || typeof rec !== "object") return;
  if (typeof rec.code !== "string" && typeof rec.reason !== "string") return;
  record(rec.api ?? null, rec.httpStatus ?? null, rec.code ?? null, rec.reason ?? null);
}

/** 装上 postMessage 接收（幂等）。 */
export function installMainWorldBridge() {
  const w = typeof window !== "undefined" ? window : undefined;
  if (!w) return false;
  if (w.__serverErrorBridgeInstalled) return false;
  w.__serverErrorBridgeInstalled = true;
  w.addEventListener("message", onMainWorldMessage);
  return true;
}

/**
 * 取最近一次服务端错误。
 * @returns {{code: string|null, reason: string|null, api: string|null, httpStatus: number|null, at: number}|null}
 */
export function getLastServerError() {
  return lastServerError;
}

/**
 * 取「发送那一刻附近」的服务端错误 —— 这才是解释这次失败的错误。
 *
 * ## 为什么不能只看「最近一条」
 *
 * 2026-11-20 真机实测（kimi）：
 *
 *   发送时刻            07:00:04.320
 *   +0.2s   200 resource_exhausted   ← ChatService/Chat：**发消息那次的拒答**
 *   +176.5s 401 unauthenticated      ← 三分钟后的 MessageCenter，与本次发送无关
 *
 * 「最近一条」拿到的是那条 401 ⇒ 回执会指向**错误的**原因。
 *
 * ## 窗口怎么定
 *
 * 默认 10 秒：服务端的拒答是**同步返回**的（Chat 接口 0.2s 就回了错误帧），
 * 而无关的后台轮询（消息中心、订阅状态）通常在几十秒到几分钟之后。
 * 10 秒既能覆盖同步拒答，又不至于把几分钟后���轮询算进来。
 *
 * @param {number} [sinceMs] - 发送时刻（epoch ms）；不给就用「最近 N 毫秒内」
 * @param {number} [windowMs=10000] - 窗口大小
 */
export function getServerErrorNear(sinceMs, windowMs = 10_000) {
  const list = sinceMs == null ? recent : recent.filter((r) => r.at >= sinceMs - 1000);
  for (const r of list) {
    if (sinceMs == null) return r;
    if (r.at >= sinceMs - 1000 && r.at <= sinceMs + windowMs) return r;
  }
  return null;
}

/**
 * 取最近若干条服务端错误（诊断用）。
 * @param {number} [n=3]
 */
export function getRecentServerErrors(n = 3) {
  return recent.slice(0, Math.max(1, n));
}

// ─────────────────────────────────────────────────────────────────────
// ★ 这个失败**算不算**「对话接口的失败」
//
// ## 它挡的是什么
//
// ⚠️ 2026-11-21 实测（stepfun）：页面**一打开**就有一个常驻 404：
//   `/api/step.recsys.abtest.ABTestService/AssignAllVariant`（分流实验）
// ⇒ 而 `content-script.js` 的兜底是
//   `getServerErrorNear(lastSendAt) || getLastServerError()`
//   ⇒ **`getLastServerError()` 不看时间、不看接口** ⇒ **只要最近有一条错误就拿来当拒答**
//   ⇒ ⇒ 页面加载时的**分流 404** 被当成了「这次发送被服务端拒答」
//   ⇒ ⇒ 错误消息写「**服务端返回了错误**（HTTP 404）——这是服务端拒答」
//   ⇒ ⇒ **完全是误导**（真因是别的：stepfun 那次连对话都没发出去）
//
// ⇒ 现象：stepfun **连续 6 轮**都在 step_2 挂掉，每次都报 404
//   ⇒ 而 404 的接口是 **abtest（分流）**，跟对话毫无关系。
//
// ## 判据
//
// - **命中「对话特征」**（chat / conversation / completion / message /
//   generate / stream / ask / reply）⇒ **算**对话接口的失败
// - **命中「站点常驻特征」**（abtest / recsys / track / monitor / collect /
//   stat / report / log / config / banner / upload）⇒ **不算**
// - 两者都没命中 ⇒ **算**（保守：宁可多报也别漏报真拒答）
//
// ⚠️ 路径特征是**启发式**的 —— 各站接口命名不同 ⇒ 宁可放宽（命中常驻特征就排除，
//   其余都算对话接口）⇒ 宁可多报一次，也不要把真拒答漏成「超时」。
//
// @param {string|null|undefined} api
// @returns {boolean}
export function isConversationApiError(api) {
  const u = String(api || "").toLowerCase();
  if (!u) return true; // 没有接口信息 ⇒ 保守算
  // 站点常驻（分流/埋点/监控/配置…）⇒ 不算对话接口
  const RESIDENT = [
    "abtest",
    "recsys",
    "track",
    "monitor",
    "collect",
    "stat",
    "report",
    "log",
    "config",
    "banner",
    "upload",
    "beacon",
    "analytics",
    "slardar",
    "sentry",
  ];
  for (const k of RESIDENT) {
    if (u.includes(k)) return false;
  }
  return true;
}

/**
 * 取**最近一条「对话接口」的**服务端错误（诊断用）。
 *
 * ⚠️ 与 {@link getLastServerError} 的区别：**过滤掉站点常驻接口的失败**
 *   （分流/埋点/监控…）⇒ 那些不是「服务端拒答我们的对话」。
 *
 * @param {number|null} [sinceMs]
 * @param {number} [windowMs]
 */
export function getConversationServerError(sinceMs = null, windowMs = 10_000) {
  const list = sinceMs == null ? recent : recent.filter((r) => r.at >= sinceMs - 1000);
  for (const r of list) {
    if (!isConversationApiError(r.api)) continue;
    if (sinceMs == null) return r;
    if (r.at >= sinceMs - 1000 && r.at <= sinceMs + windowMs) return r;
  }
  return null;
}

/** 清空（仅供测试使用） */
export function resetServerErrorWatch() {
  lastServerError = null;
  recent.length = 0;
}
