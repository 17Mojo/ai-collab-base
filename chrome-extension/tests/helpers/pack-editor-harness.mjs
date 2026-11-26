/**
 * 在 jsdom 里把**生产版** `public/pack-editor.js` 跑起来。
 *
 * ## 为什么抽成 harness
 *
 * `external-user-path.test.mjs` 里已经有一份内联装载代码（导入链路那条用例），
 * 它是能用的，但只解决「选文件 → 导入」这一个场景。要验别的交互（比如点刷新后
 * 状态条说了什么），要么复制那 50 行，要么把它抽出来 —— 这个仓在凭据采集上
 * 已经为「两份实现、修一半」付过代价（N151），这里不再复制第二份。
 *
 * ⚠️ 本文件是**新增测试的统一入口**。`external-user-path.test.mjs` 里那份内联版
 *    暂时留着不动（它能跑、改它没有收益），但新写的用例请用这里。
 *
 * ## 为什么用 `runScripts: "dangerously"` + 手动插 `<script>`
 *
 * 生产脚本是**经典脚本**（`<script src="pack-editor.js">`，不是 module），
 * 必须在窗口自己的 realm 里跑才能拿到那个窗口的 `window` / `document` /
 * `chrome`。用 `runScripts: "outside-only"` 跑不了顶层 `const` 与 DOM 绑定。
 */

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { JSDOM, VirtualConsole } from "jsdom";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const EXT_ROOT = resolve(HERE, "..", "..");

/**
 * 装载 pack-editor 页面 + 生产脚本。
 *
 * @param {object} opts
 * @param {(msg: any) => Promise<any>} opts.sendMessage 假的后台；**由调用方决定它怎么失败**
 * @param {Record<string, any>} [opts.storage] `chrome.storage.local.get` 的返回
 * @param {boolean} [opts.confirmAnswer=true] `window.confirm` 返回什么。
 *   **必须可配**：`deletePack()` 的第一行就是 `if (!confirm(...)) return;`，
 *   写死 true 就只能测「确认后」那一半，取消分支（不许删）永远测不到。
 * @returns {Promise<{
 *   window: any, document: any, sent: any[], logs: {kind: string, msg: string}[],
 *   confirmCalls: string[], statusText: () => string,
 *   click: (id: string) => Promise<void>, clickSel: (sel: string, index?: number) => Promise<void>,
 * }>}
 */
export async function loadPackEditor({ sendMessage, storage = {}, confirmAnswer = true } = {}) {
  const html = readFileSync(join(EXT_ROOT, "public", "pack-editor.html"), "utf-8");

  // 页面里的 `console.error` 是**生产代码的正确行为**（失败要留痕），
  // 但 jsdom 默认会把它连堆栈打到 stderr，让「故意造的失败」看起来像测试故障。
  // 收进 logs 里，谁要断言谁去查。
  const logs = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (e) => logs.push({ kind: "jsdomError", msg: String(e?.message || e) }));
  for (const level of ["error", "warn"]) {
    virtualConsole.on(level, (...args) => logs.push({ kind: level, msg: args.map(String).join(" ") }));
  }

  const dom = new JSDOM(html, {
    url: "chrome-extension://fake/pack-editor.html",
    runScripts: "dangerously",
    virtualConsole,
  });
  const { window } = dom;
  const sent = [];
  const confirmCalls = [];

  window.chrome = {
    runtime: {
      sendMessage: async (msg) => {
        sent.push(msg);
        return sendMessage(msg);
      },
      getURL: (p) => `chrome-extension://fake/${p}`,
    },
    storage: {
      local: {
        get: async () => storage,
        set: async () => {},
      },
    },
  };
  // jsdom 没有实现 confirm；「返回/离开前确认」与「删除确认」都走它。
  // 记下被问的原文，好让用例能验「问的是不是这一条」—— 只验「问过」不验内容，
  // 把别的确认框当成删除确认也算通过。
  window.confirm = (msg) => {
    confirmCalls.push(String(msg));
    return confirmAnswer;
  };

  const script = readFileSync(join(EXT_ROOT, "public", "pack-editor.js"), "utf-8");
  const scriptEl = window.document.createElement("script");
  scriptEl.textContent = script;
  window.document.body.appendChild(scriptEl);

  // 等首屏那几次 await（loadPacks → GET_ALL_PACKS）落地
  await new Promise((r) => setTimeout(r, 80));

  return {
    window,
    document: window.document,
    sent,
    logs,
    confirmCalls,
    statusText: () => window.document.getElementById("statusBar").textContent.trim(),
    /**
     * 点一个**选择器**命中的元素（可指定第几个），并等一轮宏任务让 async handler 跑完。
     *
     * 存在的理由：列表卡片上的 `.edit-btn` / `.delete-btn` 是 `renderPack()` 动态建的，
     * 没有 id，只能按选择器 + 序号点。没有它就只能去 `window` 里掏内部函数，
     * 那验的就不是「用户点了按钮」，而是「我直接调了函数」——后者会把
     * 「事件没绑上」这类缺陷（N201 就是）整片放过。
     */
    clickSel: async (sel, index = 0) => {
      const els = window.document.querySelectorAll(sel);
      const el = els[index];
      if (!el) throw new Error(`选择器「${sel}」第 ${index} 个不存在（命中 ${els.length} 个）`);
      el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 80));
    },
    /** 点一个带 id 的按钮，并等一轮宏任务让 async handler 跑完 */
    click: async (id) => {
      const el = window.document.getElementById(id);
      if (!el) throw new Error(`页面上没有 #${id}`);
      el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 80));
    },
  };
}
