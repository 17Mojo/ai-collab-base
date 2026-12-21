/**
 * popup 的 jsdom 装载器：**按 popup.html 里声明的顺序**加载所有页面脚本。
 *
 * ## 为什么不让每个测试文件自己 eval popup.js
 *
 * 修复前 `tests/extension-wiring.test.mjs` 里各自写死一句
 * `dom.window.eval(readFileSync("popup.js"))`。于是当 popup 多出一个前置脚本
 * （N96 的 `pack-field-labels.js`）时，测试跑的是**生产里不存在的状态**：
 * 页面会先加载 labels 再加载 popup.js，测试却只加载一半。
 *
 * 那种偏移不会报错——只会让测试安静地测另一套东西。所以这里改成解析
 * `popup.html` 的 `<script src>` 列表并按序 eval：以后再加脚本，测试自动跟上。
 *
 * @file
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { JSDOM } from "jsdom";

const HERE = dirname(fileURLToPath(import.meta.url));
export const EXT_ROOT = resolve(HERE, "..", "..");
const PUBLIC = join(EXT_ROOT, "public");

/** popup.html 里按出现顺序排列的脚本路径（相对 public/）。 */
export function popupScriptSources() {
  const html = readFileSync(join(PUBLIC, "popup.html"), "utf-8");
  return [...html.matchAll(/<script\b[^>]*\bsrc\s*=\s*"([^"]+)"/g)].map((m) => m[1]);
}

/**
 * 把 popup.html 声明的**全部**页面脚本按序 eval 进给定的 window。
 *
 * 给「自己搭 DOM / 自己桩 chrome」的测试用 —— 它们不该各自维护一份脚本清单。
 * 2026-11-26 实测：新增 `notebook-context.js` 后，六个文件因为硬编码了
 * 「先 labels 再 popup.js」，全部在测试结束后抛
 * `ReferenceError: NotebookContext is not defined`（以 unhandledRejection 形式，
 * 报错位置还落在不相干的上一条用例上，很难读）。
 *
 * 这正是本文件头写的那个坑：**测试跑的脚本清单一旦和 popup.html 分叉，
 * 它测的就是生产里不存在的状态**。所以清单只有一个来源，就是 popup.html。
 *
 * @param {Window} window 一个 `runScripts: "outside-only"` 的 jsdom window
 */
export function loadPopupScripts(window) {
  for (const src of popupScriptSources()) {
    window.eval(readFileSync(join(PUBLIC, src), "utf-8"));
  }
}

/**
 * 装一个跑了 popup 脚本的 jsdom 窗口。
 *
 * @param {Array<object>} packs 让 `chrome.storage.local.get('packs')` 返回的内容
 * @param {(msg: object) => Promise<object>} [onMessage] `chrome.runtime.sendMessage` 的实现
 * @param {object} [options]
 * @param {string|null} [options.tabUrl] 当前标签页地址。**默认 `null` ⇒ 返回的 tab 里没有 `url`**，
 *   模拟 `activeTab` 拿不到地址的情形（N205 里 Studio 的前置拦截就靠这个分支）。
 * @param {() => Promise<Array<object>>} [options.tabQuery] 整个替换 `chrome.tabs.query`
 *   （要模拟「查询抛错」时用）
 * @param {object} [options.storage] `chrome.storage.local.get` 的返回值（默认 `{ packs }`）。
 *   2026-12-22 加：`runHistory` 要能从这里灌进去，才能测「头部导出按钮的可用态」。
 * @returns {Promise<JSDOM>}
 */
export async function loadPopup(packs, onMessage, options = {}) {
  const { tabUrl = null, tabQuery = null, storage = null } = options;
  const html = readFileSync(join(PUBLIC, "popup.html"), "utf-8");
  // runScripts: "outside-only" —— 让 window.eval 在**窗口自己的 realm** 里跑。
  // 不加这一项时 jsdom 不会给窗口脚本环境，eval 会落到 Node 的 realm，
  // 于是 `document` 取到的是别的测试留下的全局（表现为元素全是 null）。
  const dom = new JSDOM(html, { url: "https://localhost/", runScripts: "outside-only" });

  dom.window.chrome = {
    storage: { local: { get: async () => (storage || { packs }) } },
    runtime: {
      sendMessage: async (msg) => (onMessage ? onMessage(msg) : { success: true }),
      getURL: (p) => `chrome-extension://fake-id/${p}`,
    },
    tabs: {
      query: tabQuery || (async () => (tabUrl === null ? [{ id: 7 }] : [{ id: 7, url: tabUrl }])),
      create: async () => ({ id: 8 }),
    },
  };

  loadPopupScripts(dom.window);
  await new Promise((r) => setTimeout(r, 0));
  return dom;
}