/**
 * 只开窗、不判定 —— 给「判据说已登录，但人不这么认为」的情况用
 *
 * ## 为什么需要它
 *
 * 2026-11-19 N68 收口时撞上：stepfun 真机回执 `Response timeout`，
 * 截图里页面左下角还是「登录」按钮、注入的文字留在输入框没发出去 —— 明显的游客态。
 * 但 `login-helper.mjs` 打开窗口后**秒判「✅ 已登录」**，连等都没等：
 * 游客态的 stepfun 恰好满足它的全部三条第一层判据
 * （输入框可见 + 正文无登录提示语 + URL 不在认证路径上）。
 *
 * 于是陷入死循环：判据说好了，工具就不肯给你时间登录；而不登录又跑不过。
 * 这个脚本的作用就是把「判定」和「给人留时间」解耦——
 * **它不做任何判断**，只负责把窗口摆在目标站点上，等够时间或你按 Ctrl+C。
 *
 * ## 与 login-helper 的分工
 *
 * - `login-helper.mjs`：判定 + 自动收尾。**前提是判据可信**。
 * - `login-window.mjs`（本文件）：只开窗。**判据不可信时的唯一出路**。
 *
 * 用完请自己回头跑一次预检（`PRECHECK=1 l2-platform-auto.mjs`）确认登录态，
 * 不要凭「我刚登过」当证据 —— 那正是 N63 / N68 反复踩的同一个坑。
 *
 * ## 用法
 *
 *   URL=https://yuewen.cn/ WAIT_MIN=15 node tests/real-machine/login-window.mjs
 *   PLATFORM=stepfun WAIT_MIN=20 node tests/real-machine/login-window.mjs
 *
 * 环境变量：URL 或 PLATFORM / WAIT_MIN（默认 15）/ PROFILE
 */

import { launchGuardedContext } from "./profile-lock.mjs";
import { chromium } from "playwright";
import { homedir } from "node:os";
import { guardPlatforms } from "./freeze-guard.mjs";

const PROFILE =
  process.env.PROFILE || `${homedir()}/Library/Application Support/rm-qianwen-l2-profile`;

const SITES = {
  // 与 tests/platforms.mjs 的 `url` 逐字一致（2026-11-19 核对）
  stepfun: "https://studio.stepfun.com/",
  yuanbao: "https://yuanbao.tencent.com/",
  yiyan: "https://yiyan.baidu.com/",
  kimi: "https://www.kimi.com/",
    // ⚠️ 2026-11-20：原来这里是 `/main/alltoolsdetail` —— 那个路径会被 **WAF 滑块**
    // 拦掉（标题变成「滑动验证页面」、composer=0），整条链路直接死掉。
    // 实测只有**这一个路径**被拦：`/main` 与 `/` 都正常。
    // ⇒ 绕法不是"破解滑块"，是**换路径**。
  chatglm: "https://chatglm.cn/main",
  deepseek: "https://chat.deepseek.com/",
};

const PLATFORM = (process.env.PLATFORM || "").trim();
const URL_TARGET = process.env.URL || SITES[PLATFORM];
const WAIT_MIN = Number(process.env.WAIT_MIN || 15);

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

if (!URL_TARGET) {
  console.error(`要么给 URL，要么给 PLATFORM（${Object.keys(SITES).join("|")}）`);
  process.exit(1);
}

log(`打开 ${URL_TARGET}（profile: ${PROFILE}）`);
log(`等你 ${WAIT_MIN} 分钟。**本脚本不做任何登录判定** —— 登完自己回头跑预检。`);

// ── 冻结闸门（2026-11-20 补）：本脚本会打开站点页面 ⇒ 算「碰」冻结站 ──
// 必须在这一行之前 —— 页面一旦打开，闸门再抛错也晚了。
guardPlatforms({ platform: PLATFORM, url: PLATFORM ? undefined : URL_TARGET });

const context = await launchGuardedContext(chromium, PROFILE, {
  headless: false,
  viewport: null,
  args: ["--no-first-run", "--no-default-browser-check"],
});
const page = await context.newPage();
await page.goto(URL_TARGET, { waitUntil: "domcontentloaded", timeout: 60000 }).catch((e) => {
  log(`导航失败：${e.message}（窗口仍开着，你可以手动输入网址）`);
});

const deadline = Date.now() + WAIT_MIN * 60_000;
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 5000));
  const left = Math.ceil((deadline - Date.now()) / 1000);
  if (left % 60 < 5) log(`剩 ${left}s`);
}

log("时间到，关闭窗口。记得跑预检确认。");
await context.close().catch(() => {});
