/**
 * 服务源事件处理器（2026-12-01）。
 *
 * 设计约束：
 *  1. **每个按钮一个显式事件**，UI 不再从状态反推用户意图（用户裁定）。
 *  2. `SOURCE_TEST` 的判据来自真机事件交互实测（用户裁定 5），不是拍脑袋：
 *     原始信号 + 三条能力不同的 verdict 见 describeTestResult()；
 *     证据在 tests/real-machine/source-test-probe.mjs 与 SOURCE-TEST-CALIBRATION.json。
 *  3. 任意 URL 不在 manifest 的 `content_scripts.matches` 里 ⇒ 用已有的
 *     `scripting` 权限**动态注入**采集脚本，不改 manifest（裁定 5）。
 */

import {
  addSource,
  coCreateActiveIds,
  deleteSource,
  invalidateCache,
  listCoCreateViews,
  listLoginViews,
  listSources,
  listSourceViews,
  markLoginDone,
  parseSourceUrl,
  recordTest,
  setCacheState,
  CACHE_STATE,
  loadRegistry,
  saveRegistry,
} from "./source-registry.js";

/** 采集器：注入到目标页面，只读 DOM，返回**原始信号**而不是结论。 */
export function collectPageSignals() {
  const body = (document.body?.innerText || document.documentElement?.innerText || "").slice(0, 20000);
  const lower = body.toLowerCase();
  const hits = (words) => words.filter((w) => lower.includes(w.toLowerCase()));
  const loginHits = hits([
    "请先登录", "登录后", "扫码登录", "立即登录", "未登录", "登录 / 注册", "手机号登录", "邮箱登录",
    "sign in", "log in",
  ]);
  const logoutHits = hits(["退出登录", "退出账号", "切换账号", "注销登录", "sign out", "log out"]);
  const composer = document.querySelector(
    'textarea, [contenteditable="true"], input[type="text"]:not([type="hidden"])',
  );
  return {
    url: location.href,
    title: document.title || "",
    bodyLen: body.length,
    loginHits,
    logoutHits,
    hasComposer: !!composer,
    loginWallNodes: [...document.querySelectorAll("[class*=login i], [id*=login i], [class*=auth i], [id*=auth i], [class*=qrcode i], [class*=qr-code i]")]
      .filter((el) => {
        const s = getComputedStyle(el);
        return s.display !== "none" && s.visibility !== "hidden" && el.getBoundingClientRect().width > 0;
      })
      .slice(0, 5)
      .map((el) => `${el.tagName.toLowerCase()}.${String(el.className || el.id || "").slice(0, 60)}`),
  };
}

/** 找该 host 已打开的标签页（子域算，相邻域名不算）。 */
export async function findTabsForHost(host, tabsApi = globalThis.chrome?.tabs) {
  const want = String(host || "").toLowerCase();
  if (!want || !tabsApi) return [];
  let tabs;
  try {
    tabs = await tabsApi.query({});
  } catch (error) {
    // 没有 tabs 权限时 query({}) 会抛宿主权限错误 —— 不能让「新增一个源」
    // 被这个权限问题整个挡住。没有列表就当「没开着」，走新建标签页的路。
    console.warn("[source-manager] tabs.query 失败，按「没有已开标签页」处理：", error?.message || error);
    return [];
  }
  return tabs.filter((t) => {
    let h = "";
    try {
      h = new URL(t.url || "").hostname.toLowerCase();
    } catch {
      return false;
    }
    return h === want || h.endsWith(`.${want}`);
  });
}

/**
 * 对某个已打开的页面采集信号。
 *
 * 优先走 content script 的 PROBE_LOGIN（已有 adapter 的站，判据成熟）；
 * 失败则动态注入 `collectPageSignals`（任意 URL 都能覆盖）。
 */
export async function probeTab(tabId, api = globalThis.chrome) {
  try {
    const res = await api.tabs.sendMessage(tabId, { type: "PROBE_LOGIN" });
    if (res?.success && res.result) {
      return { via: "content-script", result: res.result };
    }
  } catch {
    // 任意新增的站没有 content script —— 动态注入是正常路径，不是故障
  }
  try {
    const injected = await api.scripting.executeScript({
      target: { tabId },
      func: collectPageSignals,
    });
    return { via: "injected", result: injected?.[0]?.result || null };
  } catch (error) {
    /*
     * ★ 2026-12-01 真机实测（SOURCE-TEST-CALIBRATION.json）：
     * `chrome.scripting.executeScript` 对**不在 host_permissions 里**的站会抛
     * "Cannot access contents of the page. Extension manifest must request permission…"
     * —— 有 `scripting` 权限也挡不住，必须另有 host 权限。
     *
     * 所以「任意 URL」的测试必须降级，否则测试按钮对大多数新源直接失败。
     * 降级到 tab 级信息（title/url/status 不需要 host 权限）—— 能证明通路，
     * 但**不能**判登录态。这是实测得出的方向，不是预先猜的默认值。
     */
    // 不调 tabs.get：无 tabs 权限时拿 url/title 也会抛宿主权限错误。
    // 这里只用调用方传入的 tabId 与已知 URL（由 SOURCE_TEST 的 result 补齐）。
    return {
      via: "tab-level",
      degraded: true,
      result: {
        tabId,
        title: "",
        status: "",
        domProbeBlocked: true,
        blockReason: error?.message || String(error),
      },
    };
  }
}

/**
 * 由真机实测（SOURCE-TEST-CALIBRATION.json）固化的「测试」判据。
 *
 * 三条路径的能力不一样，绝不混为一谈：
 *  - content-script：站点自己的判据给了布尔结论 ⇒ 可以直接判登录态；
 *  - injected：能读 DOM，但通用启发式只能给**保守提示**，判不了就 unknown；
 *  - tab-level：没有 host 权限，DOM 探测被拒 ⇒ 只证明标签页开得出来，
 *    **不能**判登录态，必须由人点「完成」确认（用户裁定 1）。
 */
export function describeTestResult(probe) {
  const cacheHint = signalToCache(probe?.result);
  if (probe?.via === "tab-level") {
    return {
      verdict: "opened-only",
      canJudgeLogin: false,
      cacheHint: cacheHint.state,
      note: "没有该站点的 host 权限，只能打开标签页，读不到页面内容；登录态请人工确认",
    };
  }
  if (probe?.via === "content-script" && typeof probe?.result?.loggedIn === "boolean") {
    return {
      verdict: "site-verdict",
      canJudgeLogin: true,
      cacheHint: cacheHint.state,
      note: "站点自身判据给出了登录态",
    };
  }
  if (probe?.via === "injected") {
    return {
      verdict: "dom-signals",
      canJudgeLogin: cacheHint.state !== CACHE_STATE.UNKNOWN,
      cacheHint: cacheHint.state,
      note:
        cacheHint.state === CACHE_STATE.UNKNOWN
          ? "读到页面了，但信号不足以判登录态，请人工确认"
          : "按页面可见信号给出保守提示，仍建议人工确认",
    };
  }
  return {
    verdict: "inconclusive",
    canJudgeLogin: false,
    cacheHint: CACHE_STATE.UNKNOWN,
    note: "页面信号不足以判登录态，请人工确认",
  };
}

/** 把原始信号映射成三态（供 SOURCE_STATE 用；TEST_SOURCE 仍返回原始信号）。 */
export function signalToCache(signal) {
  if (!signal) return { state: CACHE_STATE.UNKNOWN, signal: "no-signal", evidence: "拿不到页面信号" };
  // 降级信号（没有 host 权限，DOM 探测被拒）：绝不可猜登录态
  if (signal.domProbeBlocked) {
    return {
      state: CACHE_STATE.UNKNOWN,
      signal: "host-permission-missing",
      evidence: `只能看到标签页（${signal.title || signal.url || "无标题"}），读不到页面内容；判不了登录态`,
    };
  }
  // 来自 content script 的成熟判据，直接用
  if (typeof signal.loggedIn === "boolean") {
    return signal.loggedIn
      ? { state: CACHE_STATE.VALID, signal: signal.signal || "probe", evidence: signal.evidence || "页面判据判已登录" }
      : { state: CACHE_STATE.INVALID, signal: signal.signal || "probe", evidence: signal.evidence || "页面判据判未登录" };
  }
  // 动态注入的原始信号：这里只做**保守**判定，判不了就 unknown
  if ((signal.loginHits || []).length) {
    return { state: CACHE_STATE.INVALID, signal: "login-hint", evidence: `页面出现登录提示：${signal.loginHits.join("、")}` };
  }
  if ((signal.logoutHits || []).length) {
    return { state: CACHE_STATE.VALID, signal: "logout-affordance", evidence: `页面有退出入口：${signal.logoutHits.join("、")}` };
  }
  if (signal.hasComposer) {
    return { state: CACHE_STATE.VALID, signal: "composer", evidence: "输入框可见且无登录提示" };
  }
  return { state: CACHE_STATE.UNKNOWN, signal: "inconclusive", evidence: "既没登录墙也没输入框，判不了" };
}

/**
 * 打开（或切到）某源的页面。
 * @returns {Promise<{tabId:number, reused:boolean, created:boolean}>}
 */
export async function openSourceTab(entry, api = globalThis.chrome) {
  const existing = await findTabsForHost(entry.host, api.tabs);
  if (existing.length) {
    await api.tabs.update(existing[0].id, { active: true });
    return { tabId: existing[0].id, reused: true, created: false };
  }
  const tab = await api.tabs.create({ url: entry.url });
  return { tabId: tab.id, reused: false, created: true };
}

/* ── 事件：每个按钮一个 ─────────────────────────────────────────────── */

export async function handleSourceEvent(message, api = globalThis.chrome) {
  const storage = api.storage?.local;
  const type = message.type;

  if (type === "SOURCE_LIST") {
    const reg = await loadRegistry(storage);
    // 人的启用开关在 settings.platforms（storage.sync），不写进注册表：
    // 否则设置页与源管理器各写一份 enabled，又会变成两个真相。
    let flags = {};
    try {
      const sync = api.storage?.sync;
      if (sync?.get) {
        const got = await sync.get("promptPackSettings");
        flags = got?.promptPackSettings?.platforms || {};
      }
    } catch {
      flags = {};
    }
    const sources = listSourceViews(reg, { flags });
    return {
      success: true,
      result: {
        sources,
        // 三个界面只读同一份清单的不同筛选视图。
        views: {
          settings: sources,
          login: listLoginViews(reg, { flags }),
          coCreate: listCoCreateViews(reg, { flags }),
        },
        activeIds: coCreateActiveIds(),
      },
    };
  }

  if (type === "SOURCE_MARK_LOGIN_DONE") {
    const reg = await loadRegistry(storage);
    const next = markLoginDone(reg, message.id);
    if (next === reg) return { success: false, error: "源不存在或已删除" };
    await saveRegistry(next, storage);
    return { success: true, result: { loginCompletedAt: next.entries[message.id].loginCompletedAt } };
  }

  if (type === "SOURCE_DELETE") {
    const reg = await loadRegistry(storage);
    const next = deleteSource(reg, message.id);
    if (next === reg) return { success: false, error: "源不存在或已删除" };
    await saveRegistry(next, storage);
    return { success: true, result: { id: message.id, archived: true } };
  }

  if (type === "SOURCE_RELOGIN") {
    const reg = await loadRegistry(storage);
    const entry = reg.entries[message.id];
    if (!entry || entry.removedAt) return { success: false, error: "源不存在或已删除" };
    // 裁定 4：先强制失效当前会话（扩展侧标记，不碰站点 cookie）
    let next = invalidateCache(reg, message.id);
    await saveRegistry(next, storage);
    // 是否打开登录页待实测决定；当前先打开，让人能立刻操作
    const opened = await openSourceTab(entry, api);
    return { success: true, result: { ...opened, cacheInvalidated: true } };
  }

  if (type === "SOURCE_TEST") {
    const parsed = parseSourceUrl(message.url);
    if (!parsed.ok) return { success: false, stage: "parse-url", error: parsed.error };
    // 不保存：只开一个标签页采信号，采完关掉（若原本就开着则不关）
    // 阶段标记是为了真机定位：N265 曾出现「降级逻辑写了但真机仍失败」，
    // 没有 stage 就只能猜是哪一步抛的。保留在产物里，便于以后对账。
    let tabId;
    let reused = false;
    try {
      const opened = await findTabsForHost(parsed.host, api.tabs);
      reused = opened.length > 0;
      tabId = reused ? opened[0].id : (await api.tabs.create({ url: parsed.url })).id;
    } catch (error) {
      return { success: false, stage: "open-tab", error: error?.message || String(error) };
    }
    try {
      await new Promise((r) => setTimeout(r, 2500));
      const probe = await probeTab(tabId, api);
      return {
        success: true,
        result: {
          url: parsed.url,
          host: parsed.host,
          via: probe.via,
          signals: { url: parsed.url, ...(probe.result || {}) },
          ...describeTestResult(probe),
        },
      };
    } catch (error) {
      return { success: false, stage: "probe-tab", error: error?.message || String(error) };
    } finally {
      if (!reused) await api.tabs.remove(tabId).catch(() => {});
    }
  }

  if (type === "SOURCE_SAVE") {
    const reg = await loadRegistry(storage);
    const out = addSource(reg, message.url);
    if (out.error) return { success: false, error: out.error };
    let next = out.registry;
    if (message.testReport) next = recordTest(next, out.id, message.testReport);
    await saveRegistry(next, storage);
    return { success: true, result: { id: out.id, restored: out.restored, url: next.entries[out.id].url } };
  }

  if (type === "SOURCE_STATE") {
    const reg = await loadRegistry(storage);
    const states = [];
    for (const entry of listSources(reg)) {
      const tabs = await findTabsForHost(entry.host, api.tabs);
      if (!tabs.length) {
        states.push({ id: entry.id, opened: false, cache: reg.entries[entry.id].cache });
        continue;
      }
      const probe = await probeTab(tabs[0].id, api);
      const cache = signalToCache(probe.result);
      // 探测结果落地（扩展只显示状态，判定来自站点页面）
      const updated = setCacheState(reg, entry.id, cache);
      await saveRegistry(updated, storage);
      states.push({ id: entry.id, opened: true, via: probe.via, cache });
    }
    return { success: true, result: { states } };
  }

  return null; // 不是本模块的消息
}
