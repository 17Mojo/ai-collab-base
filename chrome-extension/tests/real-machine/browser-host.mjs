/**
 * 常驻浏览器管理器（N71 / N72）。
 *
 * ## 为什么需要它
 * 原来 16 个真机脚本各自 `launchPersistentContext` + `close()`，一次运行一个新进程、
 * 一个新内核实例。今天（2026-11-19）一天开了约 49 次。后果：
 *   1. 会话型 cookie（`is_persistent=0`）每跑一次就没了——deepseek 的
 *      `HWWAFSESTIME`/`HWWAFSESID`/`ds_session_id` 全是会话型，每次跑完即消失；
 *   2. 罐子一旦被写坏，没有任何常驻进程持有内存里的有效凭据，也就没有任何回滚可能；
 *   3. 每次都要重新等扩展 service worker 起来，白等几十秒。
 *
 * ## 硬约束：必须由 Playwright 启动
 * Playwright 默认给 Chromium 塞了 `--password-store=basic` 与 `--use-mock-keychain`
 * （`playwright-core/lib/server/chromium/chromiumSwitches.js`）。也就是说 cookie 是用
 * **mock/basic 密码库**加密的，与 macOS 钥匙串里的 `Chrome Safe Storage` 无关。
 *
 * 如果拿裸 `spawn` / `open -na` 去启同一个 profile（不带这两个参数），它会用真钥匙串
 * 去解 mock 密文 —— 解不开就**把整罐加密 cookie 删掉**。本文件 2026-11-19 第一版就是
 * 这么写的，实测触发 `GPU process isn't usable` 并险些毁掉金档。所以这里只走
 * `chromium.launchPersistentContext`，参数与其它脚本完全一致，零漂移。
 *
 * ## 端口为什么是 9223
 * 9222 是本机真实 Google Chrome 用的，绝不能占。
 *
 * ## 用法
 *   node tests/real-machine/browser-host.mjs serve     # 前台常驻（用后台任务跑它）
 *   node tests/real-machine/browser-host.mjs status
 *   node tests/real-machine/browser-host.mjs stop
 */

import { acquireProfileLock } from "./profile-lock.mjs";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { guardPlatforms } from "./freeze-guard.mjs";

export const HOST_PORT = Number(process.env.HOST_PORT || 9223);
export const HOST_URL = `http://127.0.0.1:${HOST_PORT}`;

const RUNTIME_DIR = fileURLToPath(new URL("../../.runtime", import.meta.url));
const PID_FILE = join(RUNTIME_DIR, "browser-host.pid");
const LOG_FILE = join(RUNTIME_DIR, "browser-host.log");

export const DEFAULT_PROFILE =
  process.env.PROFILE || `${homedir()}/Library/Application Support/rm-qianwen-l2-profile`;

export const EXT_DIR = fileURLToPath(new URL("../../dist", import.meta.url));

/** 探测常驻实例是否活着（拿 /json/version 当唯一判据，不信 pid 文件）。 */
export async function probeHost(timeoutMs = 1200) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(`${HOST_URL}/json/version`, { signal: ac.signal });
    if (!r.ok) return null;
    const v = await r.json();
    return { url: HOST_URL, browser: v.Browser, protocolVersion: v["Protocol-Version"] };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function readPid(pidFile = PID_FILE) {
  try {
    return Number(readFileSync(pidFile, "utf8").trim()) || null;
  } catch {
    return null;
  }
}

function alive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function hostStatus() {
  const pid = readPid();
  return { pid, pidAlive: alive(pid), pidFile: PID_FILE, logFile: LOG_FILE };
}

/**
 * 刷新 unpacked 扩展，避免 N265：持久化 profile 缓存旧版 service worker。
 *
 * 实测 2026-12-01：常驻浏览器加载当前 dist 后，`SOURCE_TEST` 仍回
 * `Unknown message type` —— 跑的是 profile 里缓存的旧 SW，而 popup.js 是新的。
 * `chrome.runtime.reload()` 会原地重读磁盘代码，**不动站点 cookie**，
 * 所以这是常驻实例上唯一可接受的刷新方式（不要删 profile 里的 Service Worker 存储）。
 *
 * 版本号用 `SOURCE_TEST` 的非法 URL 回执里的 `stage` 字段当探针：
 * 新事件层回 `stage:"parse-url"`，旧版没有这个字段。
 */
async function refreshExtensionFromDisk(context, id) {
  const popupUrl = `chrome-extension://${id}/popup.html`;
  const p = await context.newPage();
  try {
    await p.goto(popupUrl, { waitUntil: "domcontentloaded" });
    // reload 会把当前 popup 页一起关掉 ⇒ evaluate 常以 "Target closed" 拒绝。
    // 那是预期结果，不是启动失败；真正的成功判据在下面的 stage 探针。
    await p.evaluate(() => chrome.runtime.reload()).catch(() => {});
  } finally {
    await p.close().catch(() => {});
  }
  for (let i = 0; i < 12; i += 1) {
    await new Promise((r) => setTimeout(r, 500));
    const check = await context.newPage();
    try {
      await check.goto(popupUrl, { waitUntil: "domcontentloaded" });
      const v = await check.evaluate(
        async () => await chrome.runtime.sendMessage({ type: "SOURCE_TEST", url: "not a url" }),
      );
      if (v?.stage === "parse-url") {
        console.log("[extension] SW 已刷新到当前 dist（stage=parse-url 探针通过）");
        return true;
      }
    } catch {
      // SW 重启窗口里的短暂失败：继续试，别当成通过
    } finally {
      await check.close().catch(() => {});
    }
  }
  console.warn("[extension] ⚠️ 重载后仍没看到新事件层（stage=parse-url）；N265：真机可能在跑旧代码");
  return false;
}

async function findExtensionId(context) {
  let sw = context.serviceWorkers()[0];
  if (!sw) sw = await context.waitForEvent("serviceworker", { timeout: 10000 }).catch(() => null);
  if (sw) return new URL(sw.url()).host;
  const bg = context.backgroundPages()[0];
  return bg ? new URL(bg.url()).host : null;
}

/**
 * 用 Playwright 起常驻实例并**一直持有**，直到收到信号。
 * 只有这样才能保证启动参数与其它脚本零漂移（见文件头「硬约束」）。
 */
export async function serveHost({
  profile = DEFAULT_PROFILE,
  extDir = EXT_DIR,
  sites = null,
  platform = null,
} = {}) {
  // ── 冻结闸门（2026-11-20 补）────────────────────────────────────
  //
  // 常驻实例启动后会被**任何**脚本接上去打开任意站点，所以「这次允许碰哪些站」
  // 必须在**启动常驻实例时**就定下来。给了 sites/platform 就过闸；
  // 都没给说明调用方还没想清楚 —— 那就按"全都不许碰"处理？
  // 不，常驻实例本身不打开任何页面（开的是 about:blank），
  // 所以没给就不拦 —— 拦在**接上去之后要开页面**的那一刻。
  if (sites || platform) {
    guardPlatforms({ sites, platform });
  }

  const existing = await probeHost();
  if (existing) return { already: true, ...existing };

  mkdirSync(RUNTIME_DIR, { recursive: true });
  writeFileSync(PID_FILE, String(process.pid));

  // ★ 单实例锁（N71 ①）：常驻实例**也占着**这份 profile ⇒ 它启动时也要取锁。
  //
  // 为什么这里必须取锁：常驻实例是**长期**持有 profile 的那个 ——
  // 它不取锁的话，别的脚本能同时开同一 profile ⇒ 两边都写 `Default/Cookies`
  // ⇒ 后写的覆盖先写的 ⇒ 登录态被无声抹掉（N71 第 3 条）。
  //
  // ⚠️ 常驻实例**不释放锁**（它要一直占着）⇒ 锁会随进程退出而变陈旧
  //   （持有进程不存在 ⇒ 可 force 接管）。
  const lock = acquireProfileLock(profile, {
    purpose: "browser-host（常驻实例）",
    force: process.env.PROFILE_LOCK_FORCE === "1",
  });
  if (!lock.acquired) {
    console.error(
      `[profile-lock] 拒绝启动常驻实例：${profile}\n` +
        `  持有者：${lock.holder}\n` +
        `  原因：${lock.reason}\n` +
        `  ⇒ 已有实例占着这份 profile（两个实例同时开 ⇒ 互相抹 cookie，N71）。`,
    );
    process.exit(3);
  }
  if (lock.stolen) {
    console.warn(`[profile-lock] 接管了陈旧锁（${lock.reason}）；上一任：${lock.holder}`);
  }

  const context = await chromium.launchPersistentContext(profile, {
    headless: false,
    viewport: null,
    // Playwright 默认注入 --disable-extensions，会直接废掉 --load-extension。
    // 与 injection-path-probe.mjs 同一处理；不加则扩展 SW 永远起不来。
    //
    // --enable-automation 也必须去掉：Google 登录页读 navigator.webdriver，
    // 为 true 就直接给 `accounts.google.com/v3/signin/rejected`（「此浏览器或
    // 应用可能不安全」），真人手工输入密码也过不去。2026-12-04 实测：同一
    // profile、同一扩展，只差这个开关 —— 有它 → rejected，没它 → 正常登录页。
    // 去掉它不改变 CDP 连接与扩展加载；受控浏览器仍靠 9223 端口识别。
    ignoreDefaultArgs: ["--disable-extensions", "--enable-automation"],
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
      // 只去掉 --enable-automation 还不够：Playwright 自带 --remote-debugging-pipe，
      // Chrome 仍会把 navigator.webdriver 置 true。这个开关直接关掉 Blink 的
      // AutomationControlled 特性（Chrome 官方参数），让 navigator.webdriver=false。
      // 不做自动化登录 —— 只是让真人能在受控扩展环境里手工登录。
      "--disable-blink-features=AutomationControlled",
      `--remote-debugging-port=${HOST_PORT}`,
      "--remote-debugging-address=127.0.0.1",
    ],
  });

  const deadline = Date.now() + 20_000;
  let ver = null;
  while (Date.now() < deadline && !ver) {
    ver = await probeHost();
    if (!ver) await new Promise((r) => setTimeout(r, 300));
  }
  if (!ver) {
    await context.close().catch(() => {});
    throw new Error(
      `Playwright 起来了但 ${HOST_URL}/json/version 不通 —— 可能被 --remote-debugging-pipe 顶掉`,
    );
  }

  // N265：先确认跑的是磁盘上的新扩展，再开放给真人登录/后续探针。
  // 这里只 reload 扩展，不碰 profile 里的 cookie（登录态是金档）。
  if (existsSync(extDir)) {
    const id = await findExtensionId(context);
    if (id) await refreshExtensionFromDisk(context, id);
    else console.warn("[extension] 找不到扩展 service worker，跳过 SW 刷新");
  }

  const shutdown = async (sig) => {
    console.log(`收到 ${sig}，正常退出（让 Chrome flush cookie）`);
    await context.close().catch(() => {});
    rmSync(PID_FILE, { force: true });
    process.exit(0);
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  console.log(`常驻实例就绪 pid=${process.pid} ${ver.browser} @ ${ver.url}`);
  console.log("登录窗口保持打开；按 Ctrl-C 或 SIGTERM 结束。");
  // 一直持有 context，别让它被 GC，也别退出进程。
  await new Promise(() => {});
  return { context, ...ver };
}

/**
 * 停：按 pid 文件发 SIGTERM，让 serve 自己正常收尾（不要直接杀 Chrome）。
 *
 * `pidFile` 可注入，**只**是为了测试：契约测试必须能验证「没有活着的 pid 时
 * 幂等返回」这条分支，而又不许碰真实的常驻实例 —— 真机登录态是金档（N71），
 * 跑一次 `npm test` 就把真人正在登录的窗口 SIGTERM 掉，是不可接受的副作用。
 */
export async function stopHost({ timeoutMs = 15_000, pidFile = PID_FILE } = {}) {
  const pid = readPid(pidFile);
  if (!pid || !alive(pid)) {
    if (existsSync(pidFile)) rmSync(pidFile, { force: true });
    return { stopped: false, reason: "没有活着的 pid" };
  }
  try {
    process.kill(pid, "SIGTERM");
  } catch {}
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!alive(pid)) {
      rmSync(pidFile, { force: true });
      return { stopped: true, pid, how: "SIGTERM" };
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return { stopped: false, reason: `pid ${pid} 未在 ${timeoutMs}ms 内退出（它可能不是 serve 进程）` };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const cmd = process.argv[2] || "status";
  const run = async () => {
    if (cmd === "serve") {
      const r = await serveHost();
      if (r.already) console.log(`常驻实例已在跑：${r.browser} @ ${r.url}`);
    } else if (cmd === "install") {
      const { install, launchdStatus } = await import("./browser-host-launchd.mjs");
      const r = install();
      console.log("已装 launchd 作业:");
      console.log(`  label ${r.label}`);
      console.log(`  plist ${r.plist}`);
      console.log(`  日志  ${r.log}`);
      console.log(`  错误  ${r.err}`);
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        const v = await probeHost();
        if (v) {
          const s = launchdStatus();
          console.log(`常驻实例就绪：${v.browser} @ ${v.url}（launchd pid=${s.pid}）`);
          return;
        }
        await new Promise((r2) => setTimeout(r2, 500));
      }
      console.error(`30s 内没等到 ${HOST_URL} —— 看 ${r.err}`);
      process.exit(1);
    } else if (cmd === "uninstall") {
      const { uninstall } = await import("./browser-host-launchd.mjs");
      const r = uninstall();
      console.log(`launchd 作业已卸载: ${r.removed}`);
    } else if (cmd === "stop") {
      const r = await stopHost();
      console.log(`常驻实例: ${r.stopped ? `已停止 pid=${r.pid} (${r.how})` : r.reason}`);
    } else {
      const v = await probeHost();
      const s = hostStatus();
      const { launchdStatus } = await import("./browser-host-launchd.mjs");
      const ld = launchdStatus();
      console.log(v ? `常驻实例: 在跑 —— ${v.browser} @ ${v.url}` : "常驻实例: 未运行");
      console.log(`  pid 文件 ${s.pidFile} → ${s.pid ?? "无"}${s.pidAlive ? "（活）" : "（不在）"}`);
      console.log(`  launchd  ${ld.state}${ld.pid ? ` pid=${ld.pid}` : ""}`);
      console.log(`  日志 ${s.logFile}`);
    }
  };
  run().catch((e) => {
    console.error("失败:", e.message);
    process.exit(1);
  });
}
