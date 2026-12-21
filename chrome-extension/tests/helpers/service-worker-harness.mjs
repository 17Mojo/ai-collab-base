/**
 * 测试台：起一个假的 chrome 环境，把**生产 service-worker** 跑起来。
 *
 * ## 为什么抽出来
 *
 * 此前这段只在 `extension-wiring.test.mjs` 里。2026-10-26 排演又查出一条
 * 「后台在 service worker 里调页面侧函数」的缺陷，要给它写守护用例时，
 * 需要的正是这套环境——与其抄一份（抄一份 = 又一个平行宇宙，
 * 生产接线断了它照样全绿），不如共用这一份。
 *
 * ## 关键点：sender
 *
 * `send()` 默认用**空 sender**（`{}`）——那正是 2026-10-26 之前所有测试的写法，
 * 于是 `sender.tab?.url` 恒为 undefined ⇒ `getAdapter("")` 恒为 null ⇒
 * 「后台能不能认出站点」这件事**从来没被测过**。
 * `sendAs()` 可以带上传入者，用来测这条路径。
 */

import assert from "node:assert/strict";

let swImportCounter = 0;

/**
 * 起一个假的 chrome 环境，把生产 service-worker 跑起来。
 *
 * @param {Object[]} packs - 放进 chrome.storage.local["packs"] 的 Pack
 * @param {Object} [options]
 * @param {any} [options.tabsSendMessageResponse] - 内容脚本对 `chrome.tabs.sendMessage`
 *   的回话。可以是**对象**（所有调用回同一份），也可以是**函数**
 *   `(tabId, msg) => 回话 | Promise<回话>`（按消息类型分别回话——
 *   验证「超时后改续等、不重发」这类多步链路时必须要后者）。
 *   默认 `{success: true, result: {content: ECHO_CONTENT}}`。
 *   传 `{success: false, error: "..."}` 可以模拟「内容脚本报告失败」。
 * @param {any} [options.runtimeSendMessageResponse] - 对
 *   `chrome.runtime.sendMessage`（**广播**投递，即没有目标标签页时）的回话。
 *   形状同上，默认 `undefined`（等于「没人接这条消息」）。
 * @returns {Promise<{listener: Function, send: Function, sendAs: Function,
 *   store: Object, tabMessages: Array, runtimeMessages: Array, fireInstalled: Function}>}
 */

/**
 * 默认回声正文。必须**长于**执行器的最短回复阈值（50 字符）——
 * 回声短了会被「碎片判失败」闸门拦下，成功路径的测试会误红。
 */
export const ECHO_CONTENT =
  "回声：这是一段足够长的模拟回复正文，用来通过 AI 回复可用性阈值校验，长度必须超过五十字符的默认下限才能不被碎片闸门误杀。";

export async function loadServiceWorker(packs, options = {}) {
  // H-01：settings-handler.initialize() 从 storage.sync 读 promptPackSettings。
  // 测试台补一份最小 sync mock，默认空设置；options.settings 可注入初始设置
  // （验证「保存过的平台开关在 SW 启动时被读回并应用」）。
  const store = {
    packs,
    promptPackSettings: options.settings ?? null,
  };
  // 2026-12-22：允许注入 storage.local 的其它键（此前只有 packs / promptPackSettings）。
  // 「导出上次结果」要读 `runHistory`，没有这条就只能测「没有记录」那条分支。
  if (options.storage && typeof options.storage === "object") {
    Object.assign(store, options.storage);
  }
  const listeners = [];
  const installedListeners = [];
  const tabMessages = [];
  const runtimeMessages = [];
  /** 2026-12-22：tabs.create 的调用记录（一次性导出页就是它开的）。 */
  const createdTabs = [];

  globalThis.chrome = {
    runtime: {
      sendMessage: async (msg) => {
        runtimeMessages.push(msg);
        const respond = options.runtimeSendMessageResponse;
        const reply =
          typeof respond === "function" ? await respond(msg) : respond;
        return reply;
      },
      onInstalled: { addListener: (fn) => installedListeners.push(fn) },
      onMessage: {
        addListener: (fn) => listeners.push(fn),
      },
      // 2026-12-22：一次性导出页的地址靠它拼（chrome.runtime.getURL）。
      getURL: (p) => `chrome-extension://fake-id/${p}`,
    },
    storage: {
      local: {
        get: async (key) => {
          if (key === "packs") return { packs: store.packs };
          // 其余键按需返回（此前一律返回 {}，于是 runHistory 永远是空的）。
          if (typeof key === "string" && key in store) return { [key]: store[key] };
          if (Array.isArray(key)) {
            const out = {};
            for (const k of key) if (k in store) out[k] = store[k];
            return out;
          }
          return {};
        },
        set: async (obj) => {
          Object.assign(store, obj);
        },
      },
      sync: {
        get: async (key) =>
          key === "promptPackSettings"
            ? { promptPackSettings: store.promptPackSettings }
            : {},
        set: async (obj) => {
          Object.assign(store, obj);
        },
      },
      onChanged: { addListener: () => {} },
    },
    tabs: {
      onUpdated: { addListener: () => {} },
      // 2026-12-22：tabs.query 可注入（「当前标签页是不是受支持站点」要问它）。
      query: options.tabsQuery || (async () => []),
      // 2026-12-22：tabs.create 要能看见（一次性导出页就是它开的）。
      create: async (opts) => {
        createdTabs.push(opts);
        return { id: 900000 + createdTabs.length };
      },
      sendMessage: async (tabId, msg) => {
        tabMessages.push({ tabId, msg });
        const respond = options.tabsSendMessageResponse;
        const reply =
          typeof respond === "function" ? await respond(tabId, msg) : respond;
        return reply ?? { success: true, result: { content: ECHO_CONTENT } };
      },
    },
    // 2026-12-22：downloads / contextMenus / action 可注入。
    // 「导出上次结果」要在 Service Worker 里下载文件（那里没有 DOM），
    // 没有这个桩就测不到那条路径。
    ...(options.downloads ? { downloads: options.downloads } : {}),
    ...(options.contextMenus ? { contextMenus: options.contextMenus } : {}),
    ...(options.action ? { action: options.action } : {}),
  };

  swImportCounter += 1;
  await import(`../../src/background/service-worker.js?bust=${swImportCounter}`);
  await new Promise((r) => setTimeout(r, 0));

  const listener = listeners[0];
  assert.ok(listener, "service-worker 必须注册 onMessage 监听器");

  /**
   * 给后台发一条消息并等它回话（**异步**回话型消息）。
   *
   * 断言 `keepAlive === true`：异步回话的消息必须保持通道开放，
   * 否则真实 Chrome 里 sendResponse 会被丢弃（消息直接哑掉）。
   *
   * @param {Object} message
   * @returns {Promise<any>}
   */
  const send = (message) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`${message.type} 没有响应`)),
        5000,
      );
      const keepAlive = listener(message, {}, (r) => {
        clearTimeout(timer);
        resolve(r);
      });
      assert.equal(
        keepAlive,
        true,
        `${message.type} 的监听器必须返回 true（保持消息通道开放）`,
      );
    });

  /**
   * 给后台发一条消息并等它回话，**可以带上传入者**。
   *
   * 断言放宽到「不能返回 false」：`undefined`（同步 sendResponse）也是合法的
   * ——例如 GET_ADAPTER 就在监听器里同步回话。
   * `false` 则是明确表示「这条消息我不处理」⇒ 一定收不到回答。
   *
   * @param {Object} message
   * @param {Object} [sender] - 传入者（默认空）
   * @returns {Promise<any>}
   */
  const sendAs = (message, sender = {}) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`${message.type} 没有响应`)),
        5000,
      );
      const keepAlive = listener(message, sender, (r) => {
        clearTimeout(timer);
        resolve(r);
      });
      // `true` = 异步回话，通道保持；`undefined` = 同步 sendResponse（同样有效，
      // 例如 GET_ADAPTER）；`false` = 明确表示不处理这条消息 ⇒ 一定收不到回答。
      assert.notEqual(
        keepAlive,
        false,
        `${message.type} 的监听器不能返回 false（那样消息就没人接了）`,
      );
    });

  /**
   * 触发 onInstalled 事件（N10 首装播种测试用）。
   * 等一个宏任务让监听器里的 async IIFE 跑完。
   *
   * @param {Object} details - 形如 {reason: "install"}
   */
  const fireInstalled = async (details) => {
    for (const fn of installedListeners) fn(details);
    await new Promise((r) => setTimeout(r, 0));
  };

  return {
    createdTabs,
    listener,
    send,
    sendAs,
    store,
    tabMessages,
    runtimeMessages,
    fireInstalled,
    // H-01：只读访问器，验证设置是否真进到运行时（平台开关 + 执行参数）。
    // 走 globalThis 而非模块内部，正是生产 SW 读的同一条路径。
    getSettings: () => globalThis.settingsHandler?.get?.(),
    getExecutorOptions: () => globalThis.packExecutor?.options ?? null,
  };
}
