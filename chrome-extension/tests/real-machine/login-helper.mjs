/**
 * 登录助手（只登录，不发消息）
 *
 * ## 为什么需要它
 *
 * 2026-11-11 预检：deepseek 被重定向到 `/sign_in`（composerVisible=false），
 * longcat 是游客态（composerVisible=true 但页面带「请先登录」）。
 * 这两类阻塞**不是选择器能修的**——`findElements` 再准，也数不出一个没登录的账号
 * 不存在的消息。L2 的语义是「真实用户使用场景的端到端回归」，游客态不满足该语义，
 * 且历史会话不可复现（longcat 的 `/t` 短链会被重定向回首页）。
 *
 * 所以缺的是一次**真人登录**。本脚本只负责把窗口摆好、检测登录结果，
 * 登录态写进持久 profile（`rm-qianwen-l2-profile`），后续 `l2-platform-auto.mjs` 直接复用。
 *
 * ## 判据（两层，缺一层就会自欺）
 *
 * ### 第一层：**是否**已登录（决定 pass/fail）
 *
 * longcat 游客态**也能看到输入框**，只凭 composer 可见会误判成「已登录」。
 * 因此每个站点同时看三件事：
 *   1. composer（textarea / contenteditable / role=textbox）在视口内可见；
 *   2. 页面正文里**没有**登录提示语（「请先登录」「扫码登录」…）；
 *   3. URL 不在认证路径上（`sign_in` / `login` / `auth` / `passport`）。
 *
 * ### 第二层：登录的是**谁**（决定这条证据能不能用）
 *
 * 第一层只回答「有人登录了」。换一个号登录，第一层同样会亮绿灯——
 * 2026-11-11 的 dots 小号接入就差点栽在这：判定 `loggedIn: true`，
 * 但当时**没有任何字段能证明**登的是 `17Mojo` 还是新小号，
 * 只能回头读 `localStorage` 的 `auth_user_id` 才分清（两者相差 3 个数量级的账号）。
 *
 * 所以额外采集 `account`：
 *   - `userId`：`localStorage` 里键名匹配 `auth_user_id` / `user_id` / `uid` 的值；
 *   - `asideText`：侧栏文本（登录后含账号名与历史会话标题）；
 *   - `accountUnverified`：`loggedIn=true` 但**取不到 userId** 时置真
 *     —— 此时证据只能说「已登录」，不能说「是某某账号」。
 *
 * ⚠️ 已知边界：`userId` 取不到时**不能**反推为游客态。游客态是否也会有
 * `auth_user_id`（匿名身份）**未采样验证**，故该字段只用于**身份比对**，
 * 不参与第一层的 pass/fail —— 否则就是拿未验证的假设当判据。
 *
 * ## 硬红线
 *
 * 只打开页面并检测，**不发消息、不点发送、不导入 Pack、不改任何站点数据**。
 * 登录动作由真人在窗口里完成。
 *
 * ## 用法
 *
 *   SITES=deepseek,longcat WAIT_MIN=8 node tests/real-machine/login-helper.mjs
 *
 *   # 尚未登记的新平台（登记前必须先能登录，否则永远差一个环）
 *   SITES='dots@https://dots.ai' WAIT_MIN=8 node tests/real-machine/login-helper.mjs
 *
 * 环境变量：
 *   SITES     逗号分隔的平台 id（取自 tests/platforms.mjs）；
 *             也接受 `id@url` 形式，用于**尚未登记**的新平台——这类站点
 *             先要真人登录拿到账号态，之后才谈得上登记与探针。
 *   WAIT_MIN  最多等待分钟数（默认 8）
 *   PROFILE   持久 profile（默认与 l2-platform-auto.mjs 一致）
 *   OUT       结果 JSON 路径
 */

import { attachOrLaunch } from "./browser-attach.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { getPlatform } from "../platforms.mjs";
import { guardPlatforms } from "./freeze-guard.mjs";
import { runColdStartSelfCheck } from "./coldstart-selfcheck.mjs";
import {
  sampleLoginState,
  classifyLoginTimeline,
  credentialTimeline,
} from "./login-sample.mjs";
import { probeHost, stopHost } from "./browser-host.mjs";
import { chromium } from "playwright";

// 只在「直接执行本文件」时为真；被 import 时为假 ⇒ 顶层不跑任何东西。
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];


const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const EVIDENCE_DIR = `${REPO_ROOT}collaboration/results/real-machine-runs/evidence`;
const PROFILE =
  process.env.PROFILE ||
  `${homedir()}/Library/Application Support/rm-qianwen-l2-profile`;
const IDS = (process.env.SITES || "deepseek,longcat")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const WAIT_MIN = Number(process.env.WAIT_MIN || 8);
const TODAY = new Date();
const STAMP = `${TODAY.getFullYear()}-${String(TODAY.getMonth() + 1).padStart(2, "0")}-${String(
  TODAY.getDate(),
).padStart(2, "0")}`;
const OUT = process.env.OUT || `${EVIDENCE_DIR}/login-helper-${STAMP}.json`;

// ⚠️ 这一行在 8a09c1f（N34/N35 那次修）里被连带删掉了：那笔提交把本文件里
// 「登录判据的本地副本」整段（79 行）删掉改为 import login-verdict.mjs，
// 而 `const log` 正好落在那段范围内——13 处 `log(...)` 调用一个没动。
// 于是本脚本从 8a09c1f 起**一跑就死**（`ReferenceError: log is not defined`，
// 被顶层 catch 打成一行 `FAIL: log is not defined`），而它没有任何测试覆盖，
// 365 条单测全绿，直到 2026-11-18 真要给 deepseek 补登录态时才被发现。见台账 N51。
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// 判据唯一定义在 login-verdict.mjs —— 三个调用点（本文件 / l2-platform-auto /
// l2-qianwen-auto）共用同一把尺子，不在此处另写一份。见台账 N34。

/**
 * 把 SITES 里的 token 解析成 { id, name, url }。
 *
 * `id@url` 是给**尚未登记**的新平台留的口子：新站点要先进登录态，
 * 才谈得上登记进 platforms.mjs（登记后 `getPlatform` 才有东西返回）。
 * 先登记再登录是行不通的——登记表要跟生产层 PLATFORM_CONFIGS 对齐，
 * 而生产层需要一个真的 adapter 与真的选择器。
 */
function resolveSpec(token) {
  const at = token.indexOf("@");
  if (at > 0) {
    const id = token.slice(0, at).trim();
    const url = token.slice(at + 1).trim();
    if (!id || !url) throw new Error(`SITES 里的 "${token}" 形式不合法，应为 id@url`);
    return { id, name: `${id}（未登记，按 URL 直连）`, url, unregistered: true };
  }
  const spec = getPlatform(token);
  if (!spec) throw new Error(`平台未登记: ${token}（若是新平台，用 id@url 形式）`);
  return spec;
}

async function main() {
  // 冻结闸门：必须在启动浏览器之前（2026-11-20）
  guardPlatforms({ sites: IDS });

  const specs = IDS.map(resolveSpec);

  // N71：优先接到常驻实例上——登录必须落进**同一个长活浏览器**，
  // 否则下次运行又是一个新进程，会话型 cookie 当场作废。
  const session = await attachOrLaunch({ profile: PROFILE, log });
  const context = session.context;

  const pages = [];
  for (const spec of specs) {
    const page = await context.newPage();
    await page.goto(spec.url, { waitUntil: "domcontentloaded", timeout: 60000 }).catch((e) => {
      log(`${spec.id} 打开失败: ${e.message.slice(0, 80)}`);
    });
    pages.push({ spec, page });
    log(`已打开 ${spec.name} — 请在窗口里完成登录`);
  }

  const deadline = Date.now() + WAIT_MIN * 60 * 1000;
  const results = new Map();
  // ★ 轮询历史（N71 ③）：**每一轮**都记，不只记最后一次。
  //
  // 为什么必须记全部：台账 N71 ③ 原文 ——
  // 「现在只存最终快照，无法区分『本来就在』和『刚登录完』，
  //   这是 R1 至今无法定案的直接原因。」
  //
  // R1（2026-11-19 那次「3 轮里 2 轮是误诊」的审计）之所以误诊，
  // 正是因为**只有最终快照** ⇒ 看不出「这个登录态是脚本启动前就有的，
  // 还是这轮等人扫码换来的」。
  //
  // ⇒ 每轮记 {checkedAt, loggedIn, why, credentialDisposition, chatglmToken}，
  //   事后用 `classifyLoginTimeline` 区分两种情形。
  const history = new Map(); // platform → Array<sample>
  while (Date.now() < deadline) {
    let allDone = true;
    for (const { spec, page } of pages) {
      if (results.get(spec.id)?.loggedIn) continue;
      const sample = await sampleLoginState(page, spec.id);
      const v = { loggedIn: sample.loggedIn, why: sample.why };
      if (!history.has(spec.id)) history.set(spec.id, []);
      history.get(spec.id).push(sample);
      results.set(spec.id, { platform: spec.id, state: sample, ...v, checkedAt: sample.checkedAt });
      if (!v.loggedIn) allDone = false;
    }
    if (allDone) {
      log("✅ 全部站点已登录");
      break;
    }
    const pending = [...results.values()]
      .filter((r) => !r.loggedIn)
      .map((r) => `${r.platform}(${r.why})`)
      .join("  ");
    log("等待中:", pending);
    await new Promise((r) => setTimeout(r, 5000));
  }

  // 收尾再采样一次并截图，作为登录态证据
  for (const { spec, page } of pages) {
    const sample = await sampleLoginState(page, spec.id);
    if (!history.has(spec.id)) history.set(spec.id, []);
    history.get(spec.id).push(sample);
    results.set(spec.id, {
      platform: spec.id,
      state: sample,
      loggedIn: sample.loggedIn,
      why: sample.why,
      checkedAt: sample.checkedAt,
    });
    await page
      .screenshot({ path: `${EVIDENCE_DIR}/login-${spec.id}-${STAMP}.png` })
      .catch(() => {});
  }

  // ── ★ 冷启动自检（N71 ⑤）──────────────────────────────────────────
  //
  // 「登录成功」这个结论，只有在**重启浏览器之后**还成立，才算数。
  //
  // Chromium 把 cookie 缓存在**内存**里，关闭时才写回磁盘
  // ⇒ 「页面上显示已登录」可能只是**内存里有**，磁盘上还没有。
  // ⇒ 撑不过冷启动 ⇒ 用户刚才那次扫码**白扫了**。
  //
  // ⚠️ 自检**必须自己开一次性实例**（不能接常驻实例 —— 常驻实例不重启，
  //   等于没测）。
  // ⚠️ 因此**要在自己开的 context 释放之后**再跑 ——
  //   否则两个实例抢同一 profile（单实例锁会挡住，那是对的）。
  const coldStart = [];
  // ⚠️ 提到外层：payload 构造之后还要用它来**重启常驻实例**
  let hostWasRunning = null;
  if (process.env.SKIP_COLDSTART === "1") {
    log("⏭ 已按 SKIP_COLDSTART=1 跳过冷启动自检");
  } else {
    // 先释放自己开的标签页/实例，让出 profile 锁
    await session.release();

    // ⚠️ **常驻实例必须先停掉**（2026-11-20）：
    //   常驻实例**自己持着 profile 锁**（它要一直占着这份 profile），
    //   而冷启动自检要**自己开一次性实例**（launch → close → 再 launch）
    //   ⇒ 不停常驻实例，自检必然被单实例锁挡住（exit 3）。
    //
    //   ⇒ 停掉 → 自检 → **再起回来**（别把用户的常驻窗口弄丢了）。
    hostWasRunning = await probeHost();
    if (hostWasRunning) {
      log("🛑 冷启动自检需要独占 profile ⇒ 先停掉常驻实例");
      const stopped = await stopHost();
      log(`   停常驻实例：${stopped.stopped ? `ok（pid ${stopped.pid}）` : stopped.reason}`);
    }

    for (const r of payload.results.filter((x) => x.loggedIn)) {
      const spec = specs.find((x) => x.id === r.platform);
      if (!spec) continue;
      try {
        log(`🔎 冷启动自检：${spec.name}（关浏览器 → 重开 → 再判）…`);
        const res = await runColdStartSelfCheck({
          chromium,
          profile: PROFILE,
          platform: spec.id,
          url: spec.url,
        });
        // ⚠️ **诚实标注这次是不是「真冷启动」**：
        //   接常驻实例时，本进程**没有**重启浏览器（常驻实例一直活着），
        //   但 `runColdStartSelfCheck` 自己开的是**一次性实例** ——
        //   它 launch → close → **再 launch**（新进程，从磁盘读）
        //   ⇒ 那两次 launch 之间**浏览器确实重启过** ⇒ 仍是真冷启动。
        //   ⚠️ 区别在于：自检期间**可能与常驻实例抢 profile** ⇒
        //   单实例锁会挡住（那是对的，且会明确报出「谁占着」）。
        res.realColdStart = true;
        coldStart.push(res);
        log(
          res.survived
            ? `   ✅ ${spec.name} 撑过了冷启动（凭据落盘了）`
            : `   ❌ ${spec.name} **撑不过冷启动**：${res.verdict} —— ${res.why}`,
        );
        for (const a of res.nextActions || []) log(`      - ${a}`);
      } catch (e) {
        log(`   ⚠️ ${spec.name} 冷启动自检自身异常：${e.message.slice(0, 120)}`);
        coldStart.push({
          platform: spec.id,
          error: e.message,
          verdict: "selfcheck-error",
        });
      }
    }
  }

  // ⚠️ 常驻实例被停掉后要**起回来**（别把用户的常驻窗口弄丢了）
  if (hostWasRunning) {
    try {
      const { serveHost } = await import("./browser-host.mjs");
      await serveHost({ profile: PROFILE });
      log("▶️ 常驻实例已重新启动");
    } catch (e) {
      log(`⚠️ 常驻实例重启失败：${e.message.slice(0, 120)}`);
    }
  }

  // ── ★ 轮询历史的时间线判据（N71 ③）──────────────────────────────
  //
  // 「本来就在」与「刚登录完」必须**可区分** ——
  // 这正是 2026-11-19 那次 R1 审计误判的直接原因（只有最终快照）。
  const timelines = {};
  for (const [id, hist] of history) {
    timelines[id] = {
      login: classifyLoginTimeline(hist),
      credential: credentialTimeline(hist),
      // 历史原样留着（可回查每一轮的 why）
      rounds: hist.map((h) => ({
        checkedAt: h.checkedAt,
        loggedIn: h.loggedIn,
        why: h.why,
        credentialDisposition: h.credentialDisposition,
        isGuest: h.chatglmToken?.isGuest ?? null,
        present: h.present,
      })),
    };
    const t = timelines[id].login;
    log(
      `  ${id}: ${t.kind} —— ${t.why}` +
        (t.loggedInAt ? `（${t.loggedInAt}）` : ""),
    );
    log(`     凭据时间线：${timelines[id].credential.note}`);
  }

  const payload = {
    generatedAt: new Date().toISOString(),
    mode: "login-helper",
    waitMinutes: WAIT_MIN,
    profile: PROFILE,
    results: [...results.values()],
    // ★ 轮询历史（N71 ③）—— 不只存最终快照
    timelines,
    // ★ 冷启动自检结果（N71 ⑤）
    coldStart,
  };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(payload, null, 2));
  log("结果已写:", OUT);
  for (const r of payload.results) {
    const uid = r.state?.account?.userId;
    log(`${r.loggedIn ? "✅" : "❌"} ${r.platform} — ${r.why}`);
    if (r.loggedIn) {
      log(`    账号: ${uid ? `userId=${uid}` : "⚠️ 未取到 userId"}`);
      if (r.state?.account?.asideText) log(`    侧栏: ${r.state.account.asideText.slice(0, 80)}`);
    }
  }
  if (payload.results.some((r) => r.loggedIn && r.accountUnverified)) {
    log("⚠️ 有站点登录成功但账号身份未取到 —— 这份证据只能证明「有人登录了」，不能证明「是谁」");
  }

  // release() 在接常驻实例时只关自己开的标签页，不关浏览器。
  await session.release();
  log("DONE");
}

// ── 只在直接执行本文件时才跑 ───────────────────────────────────────
//
// 2026-11-20（N52 ③）：这些脚本以前在模块顶层直接 main()，
// 于是**任何人 import 它们就会启动浏览器 / 起 profile / 落盘**。
// 实测代价：写测试时 import token-watch.mjs ⇒ 整个 node:test 进程被 SIGTERM（exit 137），
// 测试「失败」的原因与被测逻辑毫无关系。
if (isMain) {
  main().catch((e) => {
    console.error("FAIL:", e.message);
    process.exit(1);
  });
}
