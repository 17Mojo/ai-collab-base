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

import { acquireProfileLock } from "./profile-lock.mjs";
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
  // ★ purpose：写进 profile 事件日志 ⇒ 事后能区分「人工登录」与「普通跑批」
  //   （2026-11-21 加，N71 判定器需要它）
  purpose = "browser-attach",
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
    // Playwright 默认注入 --disable-extensions，会直接废掉 --load-extension。
    // 与 injection-path-probe.mjs 同一处理；不加则扩展 SW 永远起不来。
    ignoreDefaultArgs: ["--disable-extensions"],
    args: [
      ...(existsSync(extDir)
        ? [
            // Chrome 137+ 起 --load-extension 在正式版默认被忽略，
            // 必须同时带这个开关，否则扩展 SW 静默不加载（2026-11-22 实测 Chrome 147）。
            "--enable-unsafe-extension-debugging",
            `--disable-extensions-except=${extDir}`,
            `--load-extension=${extDir}`,
          ]
        : []),
      "--no-first-run",
      "--no-default-browser-check",
    ],
  };
  // ★ 单实例锁（N71 ①）：**自己开浏览器**时必须互斥。
  //
  // 为什么在这里（而不是调用方）：
  // - 本模块**才知道**这次会不会自己开浏览器（接常驻实例时**不该**取锁，
  //   否则是自己跟自己抢）；
  // - 所有走本模块的脚本**一次性**都被覆盖，不需要逐个脚本记得加锁。
  //
  // N71 第 3 条的机制：两个实例同时开同一 profile，各自写 `Default/Cookies`
  // ⇒ 后写的覆盖先写的 ⇒ 登录态被无声抹掉（BDUSS 直接消失）。
  //
  // 退出码 3 刻意与其他退出码区分 ⇒ 一眼看出「是锁挡住了，不是环境坏了」。
  // ★ purpose 要能区分「**人工登录**」与「普通跑批」（2026-11-21 加）。
  //
  //   为什么要分：N71 要判「cookie 变化是**开页面**触发的，还是**人登录**触发的」。
  //   事件日志里原先**所有**走本模块的进程都记 `browser-attach`
  //   ⇒ ⇒ **人工登录与普通跑批长得一模一样** ⇒ 判定器分不出「被动变化」与「人工干预」。
  //
  //   ⇒ 所以：**调用方显式声明**自己是干什么的
  //   （`login-one-site.mjs` 传 `human-login` ⇒ 判定器据此把变化归为「人工干预」）。
  const lock = acquireProfileLock(profile, {
    purpose,
    force: process.env.PROFILE_LOCK_FORCE === "1",
  });
  if (!lock.acquired) {
    console.error(
      `[profile-lock] 拒绝并发开 ${profile}\n` +
        `  持有者：${lock.holder}\n` +
        `  原因：${lock.reason}\n` +
        `  ⇒ 两个实例同时开同一 profile 会互相抹掉 cookie（N71）。` +
        `请先结束另一个实例；确认它已死可用 PROFILE_LOCK_FORCE=1 接管陈旧锁。`,
    );
    process.exit(3);
  }
  if (lock.stolen) {
    log(`⚠️ 接管了陈旧锁（${lock.reason}）；上一任：${lock.holder}`);
  }

  const context = await chromium.launchPersistentContext(profile, launchOptions);
  return {
    context,
    browser: context.browser(),
    attached: false,
    release: async () => {
      await context.close().catch(() => {});
      lock.release();
    },
  };
}
