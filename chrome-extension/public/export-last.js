/**
 * 一次性导出页：导出**最近一次**执行的产出 JSON，然后关掉自己。
 *
 * ## 为什么要有这个页面（而不是让 Service Worker 直接下载）
 *
 * 2026-12-22 实测（Chrome for Testing 156，CDP 驱动）：
 *
 *   - Service Worker 里没有 DOM ⇒ 没有 `<a download>` 可点；
 *   - `URL.createObjectURL` 在 ServiceWorkerGlobalScope 里**不存在**；
 *   - 于是只剩 `chrome.downloads.download({url})`，而它的 `url` 必须是 URL；
 *     Service Worker 里唯一能现造的 URL 是 `data:` URL。
 *
 * 而 `data:` URL 实测有**两个**问题（不是理论，是本机 Chrome 156 的实测结果）：
 *
 *   1. **`filename` 参数被忽略**：传 `filename: "pack-output-demo-20261222-0019.json"`，
 *      落盘的文件叫 `download.json`（从 MIME 推出来的默认名）。
 *      连 `https://` 的 URL 也一样被忽略 ⇒ 这不是 `data:` 的特例，
 *      而是 `chrome.downloads.download` 在这版 Chrome 里**根本不采用** `filename`。
 *   2. **同名会互相覆盖**：连续三次下载，落盘只有一个 `download.json`
 *      （`downloads.search` 里三条记录同名同状态）⇒ 导出两次就没法比对了。
 *
 * 而从**页面**里用 `URL.createObjectURL(blob)` + `<a download="名字.json">`，
 * 文件名**是** `download` 属性说了算（实测 `probe-blob-named.json` ✓）。
 *
 * ⇒ 下载这件事需要一个「有 DOM 的地方」。图标右键菜单触发时没有页面，
 *   所以后台开一个**后台标签页**（`active: false`，用户看不见）跑这一页，
 *   它下载完自己关掉。
 *
 * ## 形状与设置页「执行历史」逐条导出完全一致
 *
 * 都用 `run-export.js` 的 `buildRunExport()`：产出字段在顶层、元信息在 `_meta`。
 *
 * @file
 */

import { buildRunExport, historyFileName } from "./run-export.js";

/** storage.local 里执行历史的键名（与 `src/background/run-history.js` 一致）。 */
const RUN_HISTORY_KEY = "runHistory";

/** 页面状态元素。 */
const stateEl = document.getElementById("export-state");
const noteEl = document.getElementById("export-note");

/**
 * 把页面上的状态写出来（成功绿、失败红）。
 * @param {string} text
 * @param {'ok'|'err'} [kind]
 */
function setState(text, kind) {
  if (!stateEl) return;
  stateEl.textContent = text;
  stateEl.classList.remove("ok", "err");
  if (kind) stateEl.classList.add(kind);
}

/**
 * 向后台报告导出结果（后台据此给图标打角标、并回复发起方）。
 * @param {object} payload
 */
async function report(payload) {
  try {
    await chrome.runtime.sendMessage({ type: "EXPORT_LAST_RESULT_DONE", ...payload });
  } catch {
    /* 后台不在了也不影响用户拿到文件 */
  }
}

/**
 * 关掉自己。
 *
 * `window.close()` 只对「脚本打开的窗口」有效；这个标签页是
 * `chrome.tabs.create` 打开的 ⇒ 关不掉就退化成 `tabs.remove(自己)`。
 */
async function closeSelf() {
  try {
    const tab = await chrome.tabs?.getCurrent?.();
    if (tab?.id !== undefined && tab?.id !== null) {
      await chrome.tabs.remove(tab.id);
      return;
    }
  } catch {
    /* 落到 window.close() */
  }
  try {
    window.close();
  } catch {
    /* 关不掉就算了：文件已经下载了 */
  }
}

/**
 * 主流程：读历史 → 取最新一条 → 下载 → 报告 → 关闭。
 * @returns {Promise<void>}
 */
async function main() {
  const requestId = new URLSearchParams(location.search).get("requestId") || "";

  let history = [];
  try {
    const res = await chrome.storage.local.get(RUN_HISTORY_KEY);
    history = Array.isArray(res?.[RUN_HISTORY_KEY]) ? res[RUN_HISTORY_KEY] : [];
  } catch (error) {
    setState(`读取执行历史失败：${error?.message || error}`, "err");
    await report({ requestId, ok: false, error: `读取执行历史失败：${error?.message || error}` });
    await closeSelf();
    return;
  }

  const record = history.find((r) => r && r.run_id);
  if (!record) {
    setState("还没有执行记录可导出。", "err");
    await report({ requestId, ok: false, error: "还没有执行记录可导出" });
    await closeSelf();
    return;
  }

  const payload = buildRunExport(record);
  const filename = historyFileName(record);
  const json = JSON.stringify(payload, null, 2);

  try {
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    // ★ 文件名只能由这里的 `download` 属性决定（见文件头「为什么要有这个页面」）。
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    // 立刻 revoke 会让部分内核拿不到内容 ⇒ 延后一点。
    setTimeout(() => URL.revokeObjectURL(url), 30000);

    setState(`已导出 ${filename}`, "ok");
    await report({ requestId, ok: true, filename });
  } catch (error) {
    const message = `导出失败：${error?.message || error}`;
    setState(message, "err");
    await report({ requestId, ok: false, error: message });
  }

  // 给下载一点时间落盘，再关自己。
  setTimeout(() => {
    closeSelf();
  }, 800);
}

main();
