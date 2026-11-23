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
 * 装一个跑了 popup 脚本的 jsdom 窗口。
 *
 * @param {Array<object>} packs 让 `chrome.storage.local.get('packs')` 返回的内容
 * @param {(msg: object) => Promise<object>} [onMessage] `chrome.runtime.sendMessage` 的实现
 * @returns {Promise<JSDOM>}
 */
export async function loadPopup(packs, onMessage) {
  const html = readFileSync(join(PUBLIC, "popup.html"), "utf-8");
  // runScripts: "outside-only" —— 让 window.eval 在**窗口自己的 realm** 里跑。
  // 不加这一项时 jsdom 不会给窗口脚本环境，eval 会落到 Node 的 realm，
  // 于是 `document` 取到的是别的测试留下的全局（表现为元素全是 null）。
  const dom = new JSDOM(html, { url: "https://localhost/", runScripts: "outside-only" });

  dom.window.chrome = {
    storage: { local: { get: async () => ({ packs }) } },
    runtime: {
      sendMessage: async (msg) => (onMessage ? onMessage(msg) : { success: true }),
      getURL: (p) => `chrome-extension://fake-id/${p}`,
    },
    tabs: {
      query: async () => [{ id: 7 }],
      create: async () => ({ id: 8 }),
    },
  };

  for (const src of popupScriptSources()) {
    const file = join(PUBLIC, src);
    dom.window.eval(readFileSync(file, "utf-8"));
  }
  await new Promise((r) => setTimeout(r, 0));
  return dom;
}
