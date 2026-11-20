/**
 * 接上常驻浏览器，接不上再自己起（N71 / N72）。
 *
 * 用法：
 *   const { context, attached, release } = await attachOrLaunch({ log });
 *   try { ...干活... } finally { await release(); }
 *
 * 关键约定：
 *   - `attached === true` 时，浏览器不是我们的，**绝不能** `context.close()` / `browser.close()`，
 *     那会把常驻实例整个关掉（连带把所有站的会话型 cookie 一起埋掉）。
 *   - `release()` 已经封装了这件事：只关自己开的标签页，不碰浏览器生命周期。
 *   - attached 时**不要清 SW 缓存**：那是在别人正在用的 profile 上动土。
 */

import { chromium } from "playwright";
import { existsSync } from "node:fs";
import { DEFAULT_PROFILE, EXT_DIR, HOST_URL, probeHost } from "./browser-host.mjs";
import { guardPlatforms } from "./freeze-guard.mjs";

/**
 * @param {object} [opts]
 * @param {string} [opts.profile]  要打开的 profile（仅在需要自己起时使用）
 * @param {string} [opts.extDir]   扩展目录
 * @param {(m:string)=>void} [opts.log]
 * @returns {Promise<{context:any, browser:any, attached:boolean, release:(o?:{keepPages?:boolean})=>Promise<void>}>}
 */
export async function attachOrLaunch({
  profile = DEFAULT_PROFILE,
  extDir = EXT_DIR,
  log = () => {},
  platform = null,
  sites = null,
} = {}) {
  // ── 冻结闸门（2026-11-20 补）────────────────────────────────────
  //
  // 本模块是**通用组件**（不指定站点），但它启动的浏览器会被调用方拿去
  // 打开任意站点 —— 所以闸门要挂在**启动浏览器的那一刻**，由调用方把
  // 「我这次要碰哪些站」传进来。
  //
  // 之前这条红线只挂在 `l2-platform-auto.mjs` 上，于是其它 20 个真机脚本
  // 只要一个环境变量就能打开冻结站页面（2026-11-20 实测发生过）。
  if (sites || platform) {
    guardPlatforms({ sites, platform });
  }

  const host = await probeHost();

  if (host) {
    const browser = await chromium.connectOverCDP(HOST_URL);
    const context = browser.contexts()[0];
    if (!context) {
      await browser.close().catch(() => {});
      throw new Error("接上常驻实例但拿不到默认 context");
    }
    log(`已接上常驻实例（${host.browser}）`);
    const opened = [];
    const origNewPage = context.newPage.bind(context);
    context.newPage = async () => {
      const p = await origNewPage();
      opened.push(p);
      return p;
    };
    return {
      context,
      browser,
      attached: true,
      release: async ({ keepPages = false } = {}) => {
        if (keepPages) return;
        for (const p of opened) await p.close().catch(() => {});
        await browser.close().catch(() => {});
      },
    };
  }

  log("⚠️ 常驻实例不在，降级为自己起一个（本次运行的登录态不会跨进程延续）");
  const launchOptions = {
    headless: false,
    viewport: null,
    args: [
      ...(existsSync(extDir) ? [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`] : []),
      "--no-first-run",
      "--no-default-browser-check",
    ],
  };
  const context = await chromium.launchPersistentContext(profile, launchOptions);
  return {
    context,
    browser: context.browser(),
    attached: false,
    release: async () => {
      await context.close().catch(() => {});
    },
  };
}
