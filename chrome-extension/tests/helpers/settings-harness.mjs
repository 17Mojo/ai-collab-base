/**
 * settings 页的 jsdom 装载器：**真实加载生产 settings.html + settings.js**。
 *
 * ## 为什么不能照抄 popup-harness 的 window.eval
 *
 * popup.js / pack-editor.js 是普通脚本（`<script src>`），可以 `window.eval`；
 * settings.js 是 **ES module**（`<script type="module">` + 顶部 `import`），
 * jsdom 不执行 module script，`window.eval` 也吃不下 `import` / `export`。
 *
 * 这里不改生产源码、不维护第二份脚本清单：在 Node 侧注入全局 `document` 与
 * `chrome`，再**动态 import 生产的 settings.js**（带唯一 query 强制重新执行，
 * 触发模块末尾 `if (typeof document !== 'undefined') … init()`）。于是 init()
 * 在真实 DOM 上绑上 checkbox change / 参数 input / 保存按钮 click，测试操作的
 * 是生产代码本身，而不是一份为了好测而重写过的逻辑。
 *
 * settings-shared.js 由 settings.js 自己 import，走 Node 模块缓存，无需注入。
 */

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM, VirtualConsole } from "jsdom";

const HERE = fileURLToPath(new URL(".", import.meta.url));
export const EXT_ROOT = resolve(HERE, "..", "..");
const PUBLIC = join(EXT_ROOT, "public");

/** 每次装载递增，作为 import query 让 Node 重新执行模块（触发 init）。 */
let seq = 0;

/**
 * 装载一次设置页。
 *
 * @param {object} [opts]
 * @param {object|null} [opts.storedSettings] `chrome.storage.sync.get` 返回的设置；null 表示新装
 * @param {(msg: object) => any} [opts.onMessage] 自定义 `chrome.runtime.sendMessage`
 * @param {boolean} [opts.setFails] 让 `chrome.storage.sync.set` 抛错（测写盘失败）
 * @returns {Promise<object>} 见下方 return —— 含 click/toggle/type/blur 等操作与断言辅助
 */
export async function loadSettingsPage({ storedSettings = null, onMessage, setFails = false } = {}) {
  const html = readFileSync(join(PUBLIC, "settings.html"), "utf-8");

  const logs = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (e) =>
    logs.push({ kind: "jsdomError", msg: String(e?.message || e) }),
  );
  for (const level of ["error", "warn"]) {
    virtualConsole.on(level, (...args) =>
      logs.push({ kind: level, msg: args.map(String).join(" ") }),
    );
  }

  const dom = new JSDOM(html, {
    url: "chrome-extension://fake/settings.html",
    // outside-only：不执行页面里的经典脚本（page-nav / advanced-cards），
    // 那些与本用例无关；settings.js 由下面的动态 import 装载。
    runScripts: "outside-only",
    virtualConsole,
  });
  const { window } = dom;
  const sent = [];
  let store = storedSettings ? structuredClone(storedSettings) : null;

  globalThis.chrome = {
    storage: {
      sync: {
        get: async (key) =>
          key === "promptPackSettings" && store ? { promptPackSettings: store } : {},
        set: async (obj) => {
          if (setFails) throw new Error("disk full");
          // settings.js 存的是 `{ promptPackSettings: settings }`；桩里只留内层，
          // 让 getStore() 与传入的 storedSettings 保持同一形状，避免测试各记一套。
          store = structuredClone(obj?.promptPackSettings ?? obj);
        },
      },
    },
    runtime: {
      sendMessage: async (msg) => {
        sent.push(msg);
        if (onMessage) return onMessage(msg);
        if (msg.type === "REFRESH_PACKS") return { duplicates: [] };
        if (msg.type === "GET_RUN_HISTORY") return { success: true, history: [] };
        return {};
      },
    },
  };
  // settings.js 只引用全局 document / chrome / globalThis.PageNav（后者可选链）。
  // 注入 document 后，模块末尾的守卫会调用 init()。
  globalThis.document = window.document;

  const mod = await import(`../../public/settings.js?case=${++seq}`);

  // 保险：若 DOM 尚在解析，settings.js 把 init 挂在了 DOMContentLoaded 上。
  if (window.document.readyState === "loading") {
    window.document.dispatchEvent(new window.Event("DOMContentLoaded"));
  }
  await new Promise((r) => setTimeout(r, 0));

  const tick = () => new Promise((r) => setTimeout(r, 0));
  const el = (sel) => {
    const node = window.document.querySelector(sel);
    if (!node) throw new Error(`找不到元素：${sel}`);
    return node;
  };

  return {
    dom,
    window,
    document: window.document,
    mod,
    sent,
    logs,
    click: async (sel) => { el(sel).click(); await tick(); },
    toggle: async (sel) => {
      const node = el(sel);
      node.checked = !node.checked;
      node.dispatchEvent(new window.Event("change", { bubbles: true }));
      await tick();
    },
    type: (sel, value) => {
      const node = el(sel);
      node.value = value;
      node.dispatchEvent(new window.Event("input", { bubbles: true }));
    },
    blur: async (sel) => {
      el(sel).dispatchEvent(new window.Event("blur", { bubbles: false }));
      await tick();
    },
    hint: () => window.document.getElementById("dirty-hint"),
    status: () => window.document.getElementById("status")?.textContent || "",
    value: (sel) => el(sel).value,
    getStore: () => store,
  };
}
