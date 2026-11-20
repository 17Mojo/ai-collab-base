/**
 * MAIN world 的服务端错误采集器（N72 ①）
 *
 * ## 为什么必须在 MAIN world
 *
 * MV3 的 content script 默认跑在 **ISOLATED world** —— 它有自己的
 * `window`、自己的 `fetch`。**改 isolated world 的 `window.fetch` 对页面毫无作用**：
 * 页面发请求用的是 MAIN world 的那个 fetch。
 *
 * 2026-11-20 实测：hook 装在 isolated world 时，Playwright 在 MAIN world
 * 里看到 `window.fetch` 完全没被 patch，页面的 Chat 请求自然抓不到错误码。
 *
 * MV3 的 `content_scripts[].world: "MAIN"` 提供的正是这个能力：
 * 这个脚本与页面**同一个 JS 世界**，可以改页面自己的 fetch/XHR。
 *
 * ## 通信：postMessage
 *
 * MAIN → ISOLATED 用 `window.postMessage`。
 * 载荷只含 `{code, reason, api, httpStatus}` —— **不含响应体**（可能含用户内容）。
 *
 * ISOLATED 侧（`server-error-watch.js`）监听 message 并落库。
 *
 * ## 安全
 *
 * 只上报**错误**（业务错误码或 HTTP >= 400），不监听正常请求；
 * 不读取任何 cookie / token；不修改请求本身（只观察）。
 */

(() => {
  if (window.__serverErrorWatchMain) return;
  window.__serverErrorWatchMain = true;

  const MAX_KEEP = 5;
  const recent = [];

  /** 从响应体里抽错误码（与 isolated 侧同源，但这段必须在 MAIN world 里跑） */
  function extractServerError(body) {
    if (!body || typeof body !== "string") return null;

    const direct = extractFromJson(body);
    if (direct) return direct;
    return extractFromFrames(body);
  }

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
   * Connect / gRPC-web 的多帧格式（kimi 就是这个）。
   * 帧头：1 字节 flags + 4 字节长度（大端），长度含后续 5 字节头。
   */
  function extractFromFrames(body) {
    const frames = [];
    let i = 0;
    while (i + 5 <= body.length) {
      const len =
        ((body.charCodeAt(i + 1) & 0xff) << 24) |
        ((body.charCodeAt(i + 2) & 0xff) << 16) |
        ((body.charCodeAt(i + 3) & 0xff) << 8) |
        (body.charCodeAt(i + 4) & 0xff) >>> 0;
      if (len >= 5 && i + len <= body.length) {
        frames.push(body.slice(i + 5, i + len));
        i += len;
      } else {
        break;
      }
    }
    for (const f of frames) {
      const r = extractFromJson(f.trim());
      if (r) return r;
    }
    for (const chunk of jsonObjectsIn(body)) {
      const r = extractFromJson(chunk);
      if (r) return r;
    }
    return null;
  }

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

  function pickError(json) {
    if (!json || typeof json !== "object") return null;
    const err = json.error;
    if (typeof err === "string" && err) return { code: null, reason: err.slice(0, 160) };
    if (!err || typeof err !== "object") {
      if (typeof json.code === "string" && json.code && json.code !== "000") {
        return { code: json.code, reason: extractReason(json) };
      }
      return null;
    }
    const code = typeof err.code === "string" ? err.code : null;
    if (!code || code === "000") return null;
    return { code, reason: extractReason(err) ?? extractReason(json) };
  }

  function extractReason(obj) {
    const d = obj?.details?.[0]?.debug;
    const reason = d?.reason ?? d?.localizedMessage?.message ?? null;
    return typeof reason === "string" ? reason.slice(0, 200) : null;
  }

  function report(code, reason, api, httpStatus) {
    const rec = {
      code: code ?? null,
      reason: reason ?? null,
      api: api ?? null,
      httpStatus: httpStatus ?? null,
      at: Date.now(),
    };
    recent.unshift(rec);
    if (recent.length > MAX_KEEP) recent.length = MAX_KEEP;
    try {
      window.postMessage({ __serverError: rec }, window.location.origin);
    } catch {
      // postMessage 失败不致命
    }
  }

  // ── fetch ──────────────────────────────────────────────────────
  const origFetch = window.fetch;
  if (typeof origFetch === "function") {
    window.fetch = function patchedFetch(...args) {
      const p = origFetch.apply(this, args);
      return p.then(
        async (res) => {
          try {
            const text = await res.clone().text();
            const parsed = extractServerError(text);
            if (parsed) {
              report(parsed.code, parsed.reason, urlOf(args[0]), res.status);
            } else if (res.status >= 400) {
              report(null, `HTTP ${res.status}`, urlOf(args[0]), res.status);
            }
          } catch {
            // 读体失败（opaque 等）——不影响原流程
          }
          return res;
        },
        (err) => {
          report(null, `网络失败：${String(err?.message || err).slice(0, 120)}`, urlOf(args[0]), null);
          throw err;
        },
      );
    };
  }

  // ── XMLHttpRequest ────────────────────────────────────────────
  const XHR = window.XMLHttpRequest;
  if (XHR && typeof XHR.prototype?.open === "function") {
    const origOpen = XHR.prototype.open;
    const origSend = XHR.prototype.send;
    XHR.prototype.open = function patchedOpen(method, url, ...rest) {
      this.__serverErrorUrl = url;
      return origOpen.call(this, method, url, ...rest);
    };
    XHR.prototype.send = function patchedSend(...args) {
      this.addEventListener("load", () => {
        try {
          const parsed = extractServerError(this.responseText);
          if (parsed) report(parsed.code, parsed.reason, this.__serverErrorUrl, this.status);
          else if (this.status >= 400) report(null, `HTTP ${this.status}`, this.__serverErrorUrl, this.status);
        } catch {
          // 跨域读不到 responseText
        }
      });
      return origSend.apply(this, args);
    };
  }

  function urlOf(input) {
    try {
      if (typeof input === "string") return input;
      if (input && typeof input.url === "string") return input.url;
    } catch {}
    return null;
  }
})();
