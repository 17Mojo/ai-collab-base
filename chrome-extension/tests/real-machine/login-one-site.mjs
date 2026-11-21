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
import { sampleLoginState } from "./login-sample.mjs";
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

/** 各站的首页（与 `tests/platforms.mjs` 一致）。 */
const SITE_URL = {
  longcat: "https://longcat.chat/",
  chatglm: "https://chatglm.cn/",
  kimi: "https://www.kimi.com/",
  deepseek: "https://chat.deepseek.com/",
  yuanbao: "https://yuanbao.tencent.com/",
  yiyan: "https://yiyan.baidu.com/",
  stepfun: "https://stepfun.com/",
};

const PLATFORM = argOf("platform", "longcat");
// ⚠️ 别叫 `URL` —— 会遮蔽全局 `URL` 构造函数（顶层 `new URL(...)` 会炸）
const TARGET_URL = argOf("url", SITE_URL[PLATFORM] || SITE_URL.longcat);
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
  guardPlatforms({ platform: PLATFORM });

  const { context, attached, release } = await attachOrLaunch({
    log,
    platform: PLATFORM,
    sites: [PLATFORM],
  });

  const page = await context.newPage();
  await page.goto(TARGET_URL, { waitUntil: "domcontentloaded", timeout: 60000 }).catch((e) => {
    log("⚠️ 首次跳转失败（不致命，等人手动处理）:", String(e.message || e).slice(0, 100));
  });
  log(`已打开 ${TARGET_URL}`);
  log("👉 请在窗口里完成登录（扫码等）。脚本会自己检测，登录成功后自动收尾。");

  const deadline = Date.now() + WAIT_MIN * 60 * 1000;
  let consecutive = 0;
  let last = null;
  let ok = false;

  while (Date.now() < deadline) {
    let sample = null;
    try {
      // ⚠️ 2026-11-21 实测踩到：页面还在跳转/不在目标域时，
      //   `document.cookie` 会抛 SecurityError（跨域或 about:blank）
      //   ⇒ 采样失败 ⇒ 会被误当成「没登录」。
      // ⇒ 先确认页面**已经在目标域上**，再采样。
      const host = new URL(page.url()).hostname || "";
      if (!host.includes(new URL(TARGET_URL).hostname.replace(/^www\./, ""))) {
        sample = {
          loggedIn: false,
          why: `页面还没到目标域（当前 ${host || page.url()}）`,
        };
      } else {
        sample = await sampleLoginState(page, PLATFORM);
      }
    } catch (e) {
      sample = { loggedIn: false, why: `采样失败：${String(e.message || e).slice(0, 80)}` };
    }
    last = sample;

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

  // ⚠️ **正常关闭**（不是 kill）：Chromium 关闭时才把内存里的 cookie 写回磁盘
  //   ⇒ kill 会让「刚扫的码」白扫。
  const attachedNote = attached
    ? "attached=true —— 浏览器不是我们开的，**不关**（只关自己开的标签页）"
    : "自己开的实例 → 正常 close()，让 cookie flush 到磁盘";
  log(attachedNote);

  const shot = `${EVIDENCE_DIR}/login-one-site-${PLATFORM}-${new Date().toISOString().slice(0, 10)}.png`;
  await page
    .screenshot({ path: shot })
    .catch(() => {});

  await release({ keepPages: false });

  const payload = {
    generatedAt: new Date().toISOString(),
    mode: "human-login",
    platform: PLATFORM,
    url: TARGET_URL,
    loggedIn: ok,
    last,
    screenshot: shot,
    note: attached
      ? "attached 常驻实例：只关了自己开的标签页，浏览器继续跑（cookie 由常驻实例持有）"
      : "自己开的实例：已正常 close()，cookie 已 flush 到磁盘",
  };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(payload, null, 2));
  log(ok ? "✅ 登录成功，证据已写:" : "❌ 未检测到登录，证据已写:", OUT);
  process.exit(ok ? 0 : 2);
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().catch((e) => {
    console.error("失败:", e.message);
    process.exit(1);
  });
}
