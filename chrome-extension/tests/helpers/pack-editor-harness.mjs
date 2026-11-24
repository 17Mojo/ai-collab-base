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

import { JSDOM } from "jsdom";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const EXT_ROOT = resolve(HERE, "..", "..");

/**
 * 装载 pack-editor 页面 + 生产脚本。
 *
 * @param {object} opts
 * @param {(msg: any) => Promise<any>} opts.sendMessage 假的后台；**由调用方决定它怎么失败**
 * @param {Record<string, any>} [opts.storage] `chrome.storage.local.get` 的返回
 * @returns {Promise<{window: any, document: any, statusText: () => string, click: (id: string) => Promise<void>, sent: any[]}>}
 */
export async function loadPackEditor({ sendMessage, storage = {} } = {}) {
  const html = readFileSync(join(EXT_ROOT, "public", "pack-editor.html"), "utf-8");
  const dom = new JSDOM(html, {
    url: "chrome-extension://fake/pack-editor.html",
    runScripts: "dangerously",
  });
  const { window } = dom;
  const sent = [];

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
  // jsdom 没有实现 confirm；「返回/离开前确认」那条路径会用到它
  window.confirm = () => true;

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
    statusText: () => window.document.getElementById("statusBar").textContent.trim(),
    /** 点一个带 id 的按钮，并等一轮宏任务让 async handler 跑完 */
    click: async (id) => {
      const el = window.document.getElementById(id);
      if (!el) throw new Error(`页面上没有 #${id}`);
      el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 80));
    },
  };
}
