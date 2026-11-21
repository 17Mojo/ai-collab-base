/**
 * **人工登录一个站**（打开页面 → 等人扫码 → 关掉 → cookie 落盘）
 *
 * ## 它解决什么
 *
 * longcat 的只读探针（`conv-id-probe.mjs`）需要登录态才能回答
 * 「点『开启新对话』前后，服务端会话 ID 有没有变」。
 * 而 longcat **没有 cookie**（`longcat.chat` 域完全不在 cookie 库里）⇒ 必须先登录。
 *
 * ⇒ 本脚本负责「**人登录**」这一段：
 * ① 起浏览器并打开该站（接常驻实例，接不上就自己起）；
 * ② **等**人完成登录（轮询判据，登录了就自动进下一步）；
 * ③ **关掉浏览器**（正常 `close()`，不是 kill）
 *    —— ⚠️ **必须正常关闭**：Chromium 关闭时才把内存里的 cookie **写回磁盘**
 *      ⇒ kill 会让「刚扫的码」**白扫**；
 * ④ 落盘「登录是否成功」的证据。
 *
 * ## 它只做「打开页面 + 关闭」
 *
 * ❌ 不发任何消息
 * ❌ 不导入 Pack
 * ❌ 不点任何业务按钮
 *
 * ## 用法
 *
 * ```bash
 * node tests/real-machine/login-one-site.mjs --platform=longcat
 * # 浏览器会开出来 ⇒ 扫码登录 ⇒ 脚本自动检测到并收尾
 * ```
 */

import { attachOrLaunch } from "./browser-attach.mjs";
import { guardPlatforms } from "./freeze-guard.mjs";
import { PLATFORMS } from "../platforms.mjs";
import { sampleLoginState, classifyLoginTimeline } from "./login-sample.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const EVIDENCE_DIR = `${REPO_ROOT}collaboration/results/real-machine-runs/evidence`;

const argv = process.argv.slice(2);
const argOf = (name, dflt) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.split("=")[1];
  const i = argv.indexOf(`--${name}`);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--")) return argv[i + 1];
  return dflt;
};

/**
 * 各站的首页 —— **唯一事实源是 `tests/platforms.mjs`**，这里只做转换。
 *
 * ⚠️ 2026-11-21 实测踩到：本文件原先**自己抄了一份** URL 表，
 *   其中 `stepfun` 写成了 `https://stepfun.com/`（官网），
 *   而真实地址是 `https://studio.stepfun.com/`（studio）
 *   ⇒ 打开的是**没有输入框的官网** ⇒ 登录判据永远说「输入框不可见」。
 * ⇒ **两处清单漂移**（正是台账反复说的那种病）⇒ 改成从唯一事实源取。
 */
const SITE_URL = Object.fromEntries(
  PLATFORMS.map((p) => [p.id, p.url]),
);

/**
 * 要登录的平台（逗号分隔，可多个）。
 *
 * ⚠️ 为什么支持多个（2026-11-21 加）：
 *   一次扫码只登一个站 ⇒ 恢复 4 个站要人扫码 4 轮、断 4 次上下文。
 *   ⇒ 改成**一个浏览器窗口里依次登** ⇒ 人只扫 4 次码，脚本不用反复重启。
 * ⇒ 每个站**独立**等：登完一个关掉那个标签页，再开下一个。
 */
const PLATFORMS_ARG = argOf("platform", "longcat")
  .split(",")
  .map((x) => x.trim())
  .filter(Boolean);
const PLATFORM = PLATFORMS_ARG[0];
// ⚠️ 别叫 `URL` —— 会遮蔽全局 `URL` 构造函数（顶层 `new URL(...)` 会炸）
// ⚠️ 多站模式下每个站用自己的 URL ⇒ 不用这个全局的
const _TARGET_URL_UNUSED = argOf("url", SITE_URL[PLATFORM] || SITE_URL.longcat);
const OUT = argOf(
  "out",
  `${EVIDENCE_DIR}/login-one-site-${new Date().toISOString().slice(0, 10)}.${PLATFORM}.json`,
);
/** 登录判定：连续 N 次采样都登录才算数（避免刚跳转时的假阳）。 */
const CONFIRM_ROUNDS = Number(argOf("confirm", 2));
/** 最多等多久（分钟）。 */
const WAIT_MIN = Number(argOf("wait", 10));

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

async function main() {
  // ── 冻结闸门：必须在启动浏览器之前 ────────────────────────────────
  // ⚠️ 多站模式下**逐个过闸** —— 任何一个站被冻结 ⇒ 整个批次拒绝
  //   （不做「跳过冻结站、其余继续」的半吊子放行 —— 那会让回执看起来
  //   像「这轮只测了这些站」，掩盖了本轮其实想跑冻结站的事实）。
  for (const p of PLATFORMS_ARG) guardPlatforms({ platform: p });

  const { context, attached, release } = await attachOrLaunch({
    log,
    platform: PLATFORM,
    sites: PLATFORMS_ARG,
    // ★ 声明「这是**人工登录**」⇒ 写进 profile 事件日志
    //   ⇒ N71 的判定器据此把 cookie 变化归为「人工干预」而不是「被动掉登录」
    //   （2026-11-21 加）
    purpose: "human-login",
  });

  // ── 逐站登录 ──────────────────────────────────────────────────────
  const results = [];
  for (const plat of PLATFORMS_ARG) {
    const r = await loginOne(context, plat);
    results.push(r);
    if (!r.loggedIn) {
      log(`⚠️ ${plat} 没登成，继续下一个站（不让一个站的失败挡住其余）`);
    }
  }

  // ⚠️ 关掉浏览器（正常 `close()`，不是 kill）
  //   —— Chromium 关闭时才把内存里的 cookie 写回磁盘 ⇒ kill 会让扫码白扫。
  const attachedNote = attached
    ? "attached=true —— 浏览器不是我们开的，**不关**（只关自己开的标签页）"
    : "自己开的实例 → 正常 close()，让 cookie flush 到磁盘";
  log(attachedNote);
  await release({ keepPages: false });

  const payload = {
    generatedAt: new Date().toISOString(),
    mode: "human-login",
    platforms: PLATFORMS_ARG,
    results,
    note: attached
      ? "attached 常驻实例：只关了自己开的标签页，浏览器继续跑（cookie 由常驻实例持有）"
      : "自己开的实例：已正常 close()，cookie 已 flush 到磁盘",
  };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(payload, null, 2));
  const okCount = results.filter((r) => r.loggedIn).length;
  log(`✅ 登录成功 ${okCount}/${results.length}，证据已写:`, OUT);
  process.exit(okCount === results.length ? 0 : 2);
}

/**
 * 登录一个站：开页面 → 等人扫码 → 检测到就收尾。
 *
 * @param {any} context
 * @param {string} plat
 */
async function loginOne(context, plat) {
  const url = SITE_URL[plat];
  if (!url) throw new Error(`未知平台 ${plat}`);
  const page = await context.newPage();
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 }).catch((e) => {
    log("⚠️ 首次跳转失败（不致命，等人手动处理）:", String(e.message || e).slice(0, 100));
  });
  log(`
━━━ ${plat}：已打开 ${url} ━━━`);
  log("👉 请在窗口里完成登录（扫码等）。脚本会自己检测，登录成功后自动收尾。");

  const deadline = Date.now() + WAIT_MIN * 60 * 1000;
  let consecutive = 0;
  let last = null;
  let ok = false;
  // ★ 轮询历史 —— 用来区分「**本轮**登录成功」与「**本来就**已登录」
  //   （`classifyLoginTimeline` 的 `kind`）：
  //   - `just-logged-in`  ⇒ 人刚扫完码 ⇒ **是登录证据**
  //   - `already-logged-in` ⇒ 脚本没参与 ⇒ **不能**当「本轮登录成功」的证据
  // ⚠️ 2026-11-21 实测踩到：我原先**只留最后一帧** ⇒ 这个区分**整个丢了**
  //   ⇒ 回执里的「✅ 登录成功」可能只是「它本来就在」。
  const history = [];

  while (Date.now() < deadline) {
    let sample = null;
    try {
      // ⚠️ 2026-11-21 实测踩到（踩了两次）：
      //   ① 页面还在跳转/不在目标域时，`document.cookie` 会抛 SecurityError
      //      （跨域或 about:blank）⇒ 采样失败 ⇒ 会被误当成「没登录」。
      //   ② ★ 但**登录中转页是合法的**（yiyan ⇒ `wenxin.baidu.com`、
      //      stepfun ⇒ `account.stepfun.com`）⇒ **不能因为不在目标域就不采样**
      //      ⇒ 否则会把「正在登录」误判成「没登录」，白等 12 分钟。
      // ⇒ 做法：**照常采样**，采样失败（SecurityError）才降级成「还在中转」。
      const host = new URL(page.url()).hostname || "";
      const targetHost = new URL(url).hostname.replace(/^www\./, "");
      const onTarget = host.includes(targetHost);
      try {
        sample = await sampleLoginState(page, plat);   // ★ 用**当前站**，不是第一个站
      } catch (e) {
        sample = {
          loggedIn: false,
          why: onTarget
            ? `采样失败：${String(e.message || e).slice(0, 80)}`
            : `页面还在登录中转（当前 ${host || page.url()}）`,
        };
      }
    } catch (e) {
      sample = { loggedIn: false, why: `采样失败：${String(e.message || e).slice(0, 80)}` };
    }
    last = sample;
    history.push(sample);

    if (sample.loggedIn) {
      consecutive++;
      log(`  看起来已登录（${consecutive}/${CONFIRM_ROUNDS}）：${sample.why}`);
      if (consecutive >= CONFIRM_ROUNDS) {
        ok = true;
        break;
      }
    } else {
      if (consecutive) log("  登录态又没了，继续等");
      consecutive = 0;
      log(`  等待中：${sample.why}`);
    }
    await new Promise((r) => setTimeout(r, 4000));
  }

  // 截图留证（每站一张）
  const shot = `${EVIDENCE_DIR}/login-one-site-${plat}-${new Date().toISOString().slice(0, 10)}.png`;
  await page
    .screenshot({ path: shot })
    .catch(() => {});

  // 关掉这个站的标签页（**不关浏览器** —— 下一个站还要用）
  await page.close().catch(() => {});

  // ★ 区分「本轮登录」与「本来就登录」
  const timeline = classifyLoginTimeline(history);
  log(
    ok
      ? `✅ ${plat} 登录成功（timeline.kind=${timeline.kind}）`
      : `❌ ${plat} 未检测到登录`,
  );
  if (ok && timeline.kind === "already-logged-in") {
    log(
      `⚠️ ${plat} **本来就是已登录**（脚本没参与这次登录）` +
        `⇒ **不能**把它当「本轮登录成功」的证据`,
    );
  }
  return { platform: plat, url, loggedIn: ok, timeline, last, screenshot: shot };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().catch((e) => {
    console.error("失败:", e.message);
    process.exit(1);
  });
}
