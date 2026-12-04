/**
 * 在 jsdom 里把**生产版** `public/style-editor.js` 跑起来。
 *
 * ## 为什么这一页一直缺 harness
 *
 * `popup` / `pack-editor` / `settings` 都有，只有 `style-editor` 没有 —— 于是它
 * 只有两类保护：**静态扫描**（form 按钮 type、XSS、主题变量）和
 * **real-machine 全量交互**（11 分钟 + 需要真实显示器）。中间那一层「几秒钟就能
 * 验一条交互逻辑」的能力，这一页一直是空的。
 *
 * 代价在 2026-11-25 连着付了两次：
 *   - N199（点「+ 创建新风格」会静默清空未保存内容）—— 逻辑错误，但要跑 11 分钟
 *     的浏览器测试才看得到；
 *   - `alreadySame`（重复点同一张卡会重填表单）—— 同一个坑的第二次。
 *
 * ## 与其它 harness 的差别：这一页的数据来自 **HTTP**，不是 storage
 *
 * `loadStyles()` 打的是 `http://127.0.0.1:8000/api/soul/styles`。所以这里桩的是
 * `window.fetch`，而不是 `chrome.storage`。直接复用 `style-api-stub.mjs` 的
 * `STYLE_FIXTURE`（预设 1 张 + 自定义 1 张），保证「预设只读」与「自定义可编辑」
 * 两条渲染分支都有对象可测 —— 两处 fixture 若各写一份，迟早对不上。
 */

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { JSDOM, VirtualConsole } from "jsdom";

import { STYLE_FIXTURE } from "../real-machine/style-api-stub.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const EXT_ROOT = resolve(HERE, "..", "..");

/**
 * 装载 style-editor 页面 + 生产脚本。
 *
 * @param {object} [opts]
 * @param {Array<object>} [opts.styles] `GET /api/soul/styles` 返回的 `styles`
 * @param {boolean} [opts.fetchFails] 让 `fetch` 直接 reject（测「无法连接后端」）
 * @param {boolean} [opts.confirmAnswer] `window.confirm` 的返回值；传 `false` 可测「用户取消」
 * @returns {Promise<{
 *   window: any, document: any,
 *   click: (sel: string) => Promise<void>,
 *   type: (sel: string, value: string) => void,
 *   toastText: () => string,
 *   toastShown: () => boolean,
 *   confirmCalls: string[],
 *   requests: Array<{method: string, url: string, body: any}>,
 * }>}
 */
export async function loadStyleEditor({
  styles = STYLE_FIXTURE,
  fetchFails = false,
  confirmAnswer = true,
} = {}) {
  const html = readFileSync(join(EXT_ROOT, "public", "style-editor.html"), "utf-8");

  /**
   * 页面自己的 `console.error` 不能直接漏进测试输出。
   *
   * 生产代码在 `loadStyles()` 的 catch 里会 `console.error('Failed to load styles:', …)`
   * —— 那是**正确的**行为（失败要留痕），但 jsdom 默认把它连同堆栈打到 stderr，
   * 于是「我用 fetchFails 故意造了一次失败」看起来像测试自己出了问题。
   *
   * 改成收集起来：默认安静，需要时断言（见「后端连不上」那条用例）。
   */
  const logs = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (e) => logs.push({ kind: "jsdomError", msg: String(e?.message || e) }));
  for (const level of ["error", "warn"]) {
    virtualConsole.on(level, (...args) => logs.push({ kind: level, msg: args.map(String).join(" ") }));
  }

  const dom = new JSDOM(html, {
    url: "chrome-extension://fake/style-editor.html",
    runScripts: "dangerously",
    virtualConsole,
    // `:focus-visible` / `display:none` 的判定不需要完整布局，但 `getComputedStyle`
    // 在 jsdom 里对 `display:none` 是可靠的 —— 这正是「删除按钮可见」的判据。
  });
  const { window } = dom;
  const requests = [];
  /** @type {string[]} */
  const confirmCalls = [];

  window.chrome = {
    runtime: { getURL: (p) => `chrome-extension://fake/${p}` },
    tabs: {
      getCurrent: async () => ({ id: 1 }),
      update: async () => {},
    },
  };
  window.confirm = (msg) => {
    confirmCalls.push(String(msg));
    return confirmAnswer;
  };

  /**
   * 桩 fetch：只认 `/api/soul/styles` 那几个端点，其余一律 404。
   *
   * 响应形状照后端：列表 `{ styles: [...] }`，写操作 `{ success: true }`。
   * 记下每次请求的 method/url/body —— 「保存时 POST 了什么」比「页面看起来变了」
   * 更接近真相（同 pack-editor 里 `sent` 的用法）。
   */
  let db = styles.map((s) => ({ ...s }));
  /**
   * 是否让 `fetch` 网络层失败。用可变开关而不是闭包参数，是为了测「点重试 →
   * 后端起来了 → 列表出现」这条**跨两次请求**的路径（P2-3 的重试按钮）。
   */
  let offline = fetchFails;
  window.fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const body = init.body ? JSON.parse(init.body) : null;
    requests.push({ method, url: String(url), body });

    // 真机里 fetch 网络层失败抛的是 **TypeError**（Chrome 文案 `Failed to fetch`）。
    // 这里必须照真机来：桩若抛一个自定义 Error，生产代码按 `name === 'TypeError'`
    // 判「连不上」就判不出来 —— 测试会绿，上机却是另一套行为。
    if (offline) throw new TypeError("Failed to fetch");

    const json = (data) => ({
      ok: true,
      status: 200,
      json: async () => data,
      text: async () => JSON.stringify(data),
    });

    if (method === "GET" && String(url).endsWith("/api/soul/styles")) {
      return json({ styles: db });
    }
    if (method === "POST" && String(url).endsWith("/api/soul/styles")) {
      db = db.filter((s) => s.name !== body?.name).concat({ ...body, is_preset: false });
      return json({ success: true, style: { ...body, is_preset: false } });
    }
    if (method === "PUT" && String(url).includes("/api/soul/styles/")) {
      const name = decodeURIComponent(String(url).split("/").pop());
      db = db.map((s) => (s.name === name ? { ...s, ...body, is_preset: s.is_preset } : s));
      return json({ success: true });
    }
    if (method === "DELETE" && String(url).includes("/api/soul/styles/")) {
      const name = decodeURIComponent(String(url).split("/").pop());
      const target = db.find((s) => s.name === name);
      if (target?.is_preset) return { ok: false, status: 403, json: async () => ({ error: "预设不可删除" }) };
      db = db.filter((s) => s.name !== name);
      return json({ success: true });
    }
    return { ok: false, status: 404, json: async () => ({ error: "not found" }) };
  };

  // 生产里 style-editor.html 先加载 backend-config.js 再加载业务脚本；
  // harness 必须照同样顺序，否则测的是「配置缺失」这种生产里不存在的状态。
  for (const name of ["backend-config.js", "style-editor.js"]) {
    const code = readFileSync(join(EXT_ROOT, "public", name), "utf-8");
    const scriptEl = window.document.createElement("script");
    scriptEl.textContent = code;
    window.document.body.appendChild(scriptEl);
  }

  // 等首屏 loadStyles() 的那次 fetch 落地并渲染出卡片
  await new Promise((r) => setTimeout(r, 80));

  const $ = (sel) => window.document.querySelector(sel);

  return {
    window,
    document: window.document,
    requests,
    confirmCalls,
    logs,
    /** 按选择器点一下，并等一轮宏任务让 async handler 跑完 */
    click: async (sel) => {
      const el = $(sel);
      if (!el) throw new Error(`页面上没有 ${sel}`);
      el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 80));
    },
    /** 填值并派发 input —— 生产代码靠 `input` 事件置 formDirty */
    type: (sel, value) => {
      const el = $(sel);
      if (!el) throw new Error(`页面上没有 ${sel}`);
      el.value = value;
      el.dispatchEvent(new window.Event("input", { bubbles: true }));
    },
    toastText: () => ($("#toast")?.textContent || "").trim(),
    /** `showToast` 会加 `show` 类，2s 后移除 —— 文案本身不清空，所以两个都要看 */
    toastShown: () => ($("#toast")?.className || "").includes("show"),
    title: () => ($("#editorTitle")?.textContent || "").trim(),
    editorActive: () => ($("#editorPanel")?.className || "").includes("active"),
    /** 删除按钮「可见」的判据与生产代码一致：`style.display !== 'none'` */
    deleteVisible: () => {
      const el = $("#deleteBtn");
      return !!el && el.style.display !== "none";
    },
    fieldDisabled: (sel) => !!$(sel)?.disabled,
    fieldValue: (sel) => $(sel)?.value ?? null,
    /** 切换「后端是否可达」；配合「点重试」可测从失败态回到正常态 */
    setOffline: (next) => {
      offline = !!next;
    },
    /** 重新等一轮，让异步渲染落地（重试 / 保存失败后断言用） */
    settle: async (ms = 80) => {
      await new Promise((r) => setTimeout(r, ms));
    },
  };
}
