/**
 * L2 真机执行驱动（平台参数化版）
 *
 * 由 l2-qianwen-auto.mjs 泛化而来，供「真机 3 平台回归」补齐千问之外的平台。
 * 平台定义唯一事实源：tests/platforms.mjs（hostnames / url），不在此处硬编码域名。
 *
 * 两种模式：
 *   PRECHECK=1  只做勘察：加载 dist 扩展 → SW 自检 → 逐个打开候选平台 →
 *               判断输入框是否可见、是否被重定向到登录页。**不导入 Pack、不发消息**。
 *   默认       对 PLATFORM 指定的单个平台跑完整 L2（IMPORT_PACKS → EXECUTE_PACK）。
 *
 * 硬红线与 l2-qianwen-auto.mjs 相同：本脚本会真实发送消息、消耗账号额度，
 * 只允许在真机回归时跑，不进 CI、不进 npm test。
 *
 * 用法：
 *   PRECHECK=1 node tests/real-machine/l2-platform-auto.mjs
 *   PLATFORM=gemini OUT=... SHOT=... node tests/real-machine/l2-platform-auto.mjs
 *
 * 环境变量：
 *   PLATFORM   平台 id（默认 qianwen）
 *   CANDIDATES PRECHECK 模式下的候选 id，逗号分隔（默认全部活跃站，取自 ACTIVE_PLATFORM_IDS；
 *              2026-11-19 解冻 deepseek 后为 6 站，别在注释里写死数字）
 *   PROFILE    持久 profile 目录
 *   OUT / SHOT 回执与截图路径
 *   TOPIC / LEVEL   Pack 输入
 *   LOGIN_WAIT 等登录分钟数（默认 15）
 *   ALLOW_FROZEN=1  仅在用户明确解冻后允许跑冻结平台（见 platform-freeze.mjs）
 *   PACK_PATH  覆盖出厂 Pack 路径；A/B 对照时指向生成的变体（默认仍是出厂 Pack）
 *   PACK_VARIANT 只写进回执的标签，便于区分 A/B 两轮，不改变执行逻辑
 *
 * ## 平台冻结守卫（2026-11-11）
 *
 * 用户红线「仅保留 qianwen、yuanbao、chatglm、yiyan、kimi，其他冻结不去碰」
 * 由 `platform-freeze.mjs` 在 `launch()` 之前硬拦截：冻结站连浏览器都不启动。
 * 预检虽然不发包，但会打开页面，所以 `CANDIDATES` 同样过闸。
 * 守卫的放行结果写进回执 `platformPolicy`，便于从磁盘复核「谁解冻过」。
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { clearSwCaches } from "./clear-sw-cache.mjs";
import { attachOrLaunch } from "./browser-attach.mjs";
import { probeHost } from "./browser-host.mjs";
import {
  credentialFingerprintLine,
  credentialFingerprint,
  decodeJwtPayload,
} from "./credential-fingerprint.mjs";
import { overwriteNotice, precheckOutputPath } from "./evidence-paths.mjs";
import { probeLogin, verdictOf } from "./login-verdict.mjs";
import {
  ALL_CREDENTIALS,
  ALL_STORAGE_CREDENTIALS,
  CREDENTIAL_DISPOSITION,
  verdictOfCredentialFacts,
} from "./login-credential-verdict.mjs";
import { PLATFORMS, getPlatform } from "../platforms.mjs";
import {
  ACTIVE_PLATFORM_IDS,
  assertCandidatesAllowed,
  assertPlatformAllowed,
  evaluatePlatformPolicy,
  shouldAnnounceUnfreeze,
} from "./platform-freeze.mjs";

// 只在「直接执行本文件」时为真；被 import 时为假 ⇒ 顶层不跑任何东西。
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];


const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const EXT = fileURLToPath(new URL("../../dist", import.meta.url));
const PACK_PATH =
  process.env.PACK_PATH || `${REPO_ROOT}packs/examples/xiaohongshu_knowledge_creator.json`;
const PACK_VARIANT = process.env.PACK_VARIANT || "as-is";
const ALLOW_FROZEN = process.env.ALLOW_FROZEN === "1";
const PROFILE =
  process.env.PROFILE ||
  // 🔧 2026-11-11：原默认值 `rm-l2-multi-profile` 从未被创建（磁盘上不存在），
  // 导致不带 PROFILE 直接跑时 clearSwCaches 以「不是 Chrome profile」秒退。
  // 统一到与 clear-sw-cache.mjs / l2-qianwen-auto.mjs 相同的真机 profile（多站共用一份登录态）。
  `${homedir()}/Library/Application Support/rm-qianwen-l2-profile`;
const EVIDENCE_DIR = `${REPO_ROOT}collaboration/results/real-machine-runs/evidence`;
const TODAY = new Date().toISOString().slice(0, 10);
const PLATFORM = process.env.PLATFORM || "qianwen";
const PRECHECK = process.env.PRECHECK === "1";
// 默认候选集直接由白名单派生，不在这里再抄一份平台清单——
// 否则「白名单加了新站、这里漏了」又是一处静默漂移。
const CANDIDATES = (process.env.CANDIDATES || ACTIVE_PLATFORM_IDS.join(","))
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const OUT =
  process.env.OUT || `${EVIDENCE_DIR}/L2-${PLATFORM}-auto-${TODAY}.json`;
const SHOT = process.env.SHOT || OUT.replace(/\.json$/, ".png");
const TOPIC = process.env.TOPIC || "AI 智能体（Agent）到底是什么";
const LEVEL = process.env.LEVEL || "普通上班族";
const LOGIN_WAIT = Number(process.env.LOGIN_WAIT || 15);
/**
 * 凭据在且是真凭据时，给页面加载的**宽限轮数**（每轮 5 秒）。
 *
 * ⚠️ 2026-11-21 实测（yiyan）：站点会**跳转**（`yiyan.baidu.com` → `wenxin.baidu.com`）
 *   ⇒ 第 1 轮采样时输入框还没渲染 ⇒ 判「未登录」；
 *   而凭据判据说 `present` ⇒ 若立刻收场 ⇒ 报「登录未完成」⇒ **假失败**。
 * ⇒ 宽限 6 轮（30 秒）足够覆盖站点跳转。
 */
const PRESENT_GRACE_ROUNDS = Number(process.env.PRESENT_GRACE_ROUNDS || 6);

/**
 * 要执行的 Pack id。
 *
 * ## 2026-11-24 修：这里以前写死 `"xiaohongshu-knowledge-creator"`
 *
 * 于是 `PACK_PATH` 只影响两件事 —— 导入哪个文件、`expectedSends` 按谁的步骤算 ——
 * 而**真正执行的是写死那个 id**。实测代价（当天真机）：
 *
 *   PACK_PATH=packs/examples/external-user-smoke.json
 *   ⇒ 导入结果 imported:["external-user-smoke"]
 *   ⇒ 实际执行 xiaohongshu-knowledge-creator（8 步、7 次真实发送）
 *   ⇒ 我还以为只发了 1 条
 *
 * 更坏的读数在回执里：`tally.expectedSends` 按**冒烟 Pack**算成 1，
 * 而实际发了 7 次 ⇒ `matchesExpected: false`。这个字段本来是给
 * 「多发/漏发」用的——**一个配置口误就被读成「页面重复发送」**，
 * 正是本项目最怕的假警报。
 *
 * ⇒ 现在单一事实源：**从 PACK_PATH 的文件里读 `metadata.pack_id`**。
 *   读不到（文件坏了 / 没有这个字段）才回落到出厂 id，并记进回执。
 */
const PACK_ID_FALLBACK = "xiaohongshu-knowledge-creator";
const PACK_ID_SOURCE = (() => {
  try {
    const id = JSON.parse(readFileSync(PACK_PATH, "utf8"))?.metadata?.pack_id;
    if (id) return { id, source: "metadata.pack_id", path: PACK_PATH };
  } catch (error) {
    return { id: PACK_ID_FALLBACK, source: `fallback（解析失败：${error.message}）`, path: PACK_PATH };
  }
  return { id: PACK_ID_FALLBACK, source: "fallback（文件里没有 metadata.pack_id）", path: PACK_PATH };
})();
const PACK_ID = PACK_ID_SOURCE.id;

const COMPOSER =
  'textarea, div[contenteditable="true"], div[data-slate-editor="true"], [role="textbox"], [contenteditable="true"]';
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

function tabPatterns(spec) {
  return spec.hostnames.map((h) => `*://${h}/*`).concat(
    spec.hostnames.map((h) => `*://*.${h}/*`),
  );
}

async function launch() {
  // ── 常驻实例优先（N71 / N72，2026-11-19）──────────────────────────
  //
  // 旧写法每次 `launchPersistentContext` + `close()`，一天开约 49 个进程。
  // 直接后果：会话型 cookie（is_persistent=0）每跑一次就没了；罐子一旦被写坏，
  // 没有任何常驻进程持有内存里的有效凭据，也就没有任何回滚可能。
  //
  // 接上常驻实例时**不清 SW 缓存**：那是往别人正在用的 profile 上动土，
  // 而且清了也白清——下一次 load 立刻重建。
  const host = await probeHost();
  if (host) {
    log(`接上常驻实例（${host.browser}），跳过清 SW 缓存`);
  } else {
    const cleared = clearSwCaches(PROFILE);
    if (!cleared.ok) throw new Error("清缓存计划被拒: " + cleared.reason);
    log("已清 SW 缓存:", cleared.removed.length, "项");
  }

  const session = await attachOrLaunch({ profile: PROFILE, extDir: EXT, log });
  const { context } = session;

  // 凭据指纹进回执（N71 ②）：掉线时第一眼就能看出「凭据在不在」，
  // 不必再花时间翻 sqlite、更不必怀疑服务商 TTL。
  log(credentialFingerprintLine(PROFILE));

  let extId = null;
  for (let i = 0; i < 30 && !extId; i++) {
    for (const w of context.serviceWorkers()) {
      const m = w.url().match(/^chrome-extension:\/\/([^/]+)\//);
      if (m) extId = m[1];
    }
    if (!extId) await new Promise((r) => setTimeout(r, 500));
  }
  if (!extId) throw new Error("没等到扩展 service worker");
  log("extension id:", extId);

  const sw = context.serviceWorkers().find((w) => w.url().includes(extId));
  const probe = sw
    ? await sw
        .evaluate(async () => {
          const t = await fetch("/service-worker.js").then((r) => r.text());
          return {
            hasGate: t.includes("assertUsableAIContent"),
            hasStatusSelector: t.includes("data-status"),
            hasMin50: t.includes("MIN_AI_CONTENT_LENGTH_DEFAULT = 50"),
            size: t.length,
          };
        })
        .catch(() => null)
    : null;
  log("SW 自检:", JSON.stringify(probe ?? "探测失败"));
  if (probe && (!probe.hasGate || !probe.hasStatusSelector || !probe.hasMin50)) {
    throw new Error("SW 加载的不是带闸门的构建 —— 先 npm run build 并清缓存");
  }
  return { ...session, context, extId, probe };
}

async function precheck(context) {
  const results = [];
  for (const id of CANDIDATES) {
    const spec = getPlatform(id);
    if (!spec) {
      results.push({ platform: id, error: "平台未在 platforms.mjs 登记" });
      continue;
    }
    const page = await context.newPage();
    let row = { platform: id, url: spec.url };
    try {
      await page.goto(spec.url, { waitUntil: "domcontentloaded", timeout: 45000 });
      await page.waitForTimeout(4000);
      row.finalUrl = page.url();
      row.title = await page.title().catch(() => "");
      const composer = page.locator(COMPOSER).first();
      row.composerVisible = await composer.isVisible({ timeout: 2000 }).catch(() => false);
      row.composerCount = await page.locator(COMPOSER).count().catch(() => 0);
      // 🔧 2026-11-11 修正：原正则写的是 `signin`，匹配不上 deepseek 的 `/sign_in`
      // （带下划线）⇒ 该站明明是登录墙却报 looksLikeLogin=false，与
      // composerVisible=false 自相矛盾。认证路径的分隔符各站不同（sign_in /
      // sign-in / signin / log_in / login），一律用 `[_-]?` 吃掉。
      row.looksLikeLogin = /log[_-]?in|sign[_-]?in|passport|auth|登录|扫码/i.test(
        row.finalUrl + " " + row.title,
      );
      // 刻意**不**把 `composerVisible === false` 并进 looksLikeLogin：
      // 两者含义不同（「页面没渲染完」vs「需要登录」），合并会制造假信号。
      // 读者同时看两列即可——deepseek 那种 `composerVisible:false` +
      // `finalUrl:/sign_in` 的双信号才是有力证据。
      //
      // ⚠️ 但 `looksLikeLogin === false` 只说明「URL 与标题不像登录页」，它
      // **不是登录结论**。2026-11-19 的事故正是把这一列当成了登录判据。
      // 登录结论一律取自 login-verdict.mjs —— 与真跑门禁同一把尺子。
      const loginState = await probeLogin(page);
      const loginVerdict = verdictOf(loginState);
      row.loggedIn = loginVerdict.loggedIn;
      row.login = {
        verdict: loginVerdict.loggedIn ? "logged-in" : "not-logged-in",
        why: loginVerdict.why,
        // 只在第一层通过时有意义：true = 没有任何账号信号，只能说「看起来有人登录了」
        accountUnverified: loginVerdict.accountUnverified ?? null,
        hints: loginState?.hints || [],
        loginModal: loginState?.loginModal || null,
        accountSignal: loginState?.accountSignal || null,
        userId: loginState?.account?.userId || null,
        asideText: loginState?.account?.asideText || "",
      };
      // 「可以跑真机」的门槛比「看起来已登录」更高：必须拿到账号信号。
      // 拿不到就当场说清楚，而不是让下游用 Response timeout 去猜（N63）。
      row.loginConfirmed = loginVerdict.loggedIn && loginVerdict.accountUnverified === false;
      // 顺带采一份「消息容器选择器命中数」——handleWaitForResponse 的
      // countGrew 判据依赖它增长；0 命中或恒定命中都会导致永远超时。
      row.dom = await page
        .evaluate(() => {
          const sels = [
            '[class*="message"]',
            '[class*="response"]',
            ".message-item",
            '[class*="chat"]',
            '[data-conv-speaker]',
            '[data-message-id]',
            '[role="article"]',
          ];
          const counts = Object.fromEntries(
            sels.map((s) => [s, document.querySelectorAll(s).length]),
          );
          const cands = [...document.querySelectorAll("div,article,section")]
            .filter((e) => {
              const t = e.textContent.trim();
              return t.length > 40 && t.length < 500 && e.children.length < 12;
            })
            .slice(0, 8)
            .map((e) => ({
              cls: String(e.className || "").slice(0, 100),
              len: e.textContent.trim().length,
              attrs: [...e.attributes]
                .slice(0, 5)
                .map((a) => `${a.name}=${String(a.value).slice(0, 40)}`),
            }));
          return { counts, cands };
        })
        .catch((e) => ({ error: e.message.slice(0, 120) }));
    } catch (e) {
      row.error = e.message.slice(0, 160);
    }
    log(id, JSON.stringify(row));
    results.push(row);
    await page.close().catch(() => {});
  }
  // N22：文件名必须带候选集，否则「同日跑第二遍」会把上一次的预检证据
  // 静默覆盖掉（2026-11-11 13:32 就这么把 5 站记录写成了单站）。
  const outPath = precheckOutputPath({
    evidenceDir: EVIDENCE_DIR,
    date: TODAY,
    candidates: CANDIDATES,
    override: process.env.OUT,
  });
  mkdirSync(dirname(outPath), { recursive: true });
  const notice = overwriteNotice(outPath);
  if (notice) log("⚠️", notice, "—— 旧文件将被写入覆盖，若要保留请改用 OUT=...");
  const notLoggedIn = results.filter((r) => r.loggedIn !== true).map((r) => r.platform);
  const unconfirmed = results
    .filter((r) => r.loggedIn === true && r.loginConfirmed !== true)
    .map((r) => r.platform);
  const summary = {
    loggedIn: results.filter((r) => r.loggedIn === true).map((r) => r.platform),
    notLoggedIn,
    // 已登录但拿不到账号信号：可以跑，但不构成「真人已登录」的证据
    loginUnconfirmed: unconfirmed,
    // 「预检通过」= 每一站都判为已登录且拿到了账号信号。缺一条都不算。
    allConfirmed: notLoggedIn.length === 0 && unconfirmed.length === 0,
  };
  if (notLoggedIn.length) {
    log(
      "⛔ 未登录:",
      notLoggedIn.join(", "),
      "—— 先让真人登录，否则会把这些站误诊成 Response timeout（N34 / N63）",
    );
  }
  if (unconfirmed.length) {
    log("⚠️ 已登录但无账号信号，不能登记为登录证据:", unconfirmed.join(", "));
  }
  writeFileSync(
    outPath,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        mode: "precheck",
        candidates: CANDIDATES,
        platformPolicy: CANDIDATES.map((id) => ({
          id,
          ...evaluatePlatformPolicy(id, { allowFrozen: ALLOW_FROZEN }),
        })),
        summary,
        results,
      },
      null,
      2,
    ),
  );
  log("预检结果已写:", outPath);
  return results;
}

async function runOne(context, extId, spec, platformPolicy) {
  const page = await context.newPage();
  await page.goto(spec.url, { waitUntil: "domcontentloaded", timeout: 90000 });
  log(`${spec.name} 已打开；未登录请在窗口里扫码，最多等 ${LOGIN_WAIT} 分钟`);

  // ── 登录闸门（N34，2026-11-18 修）─────────────────────────────────
  //
  // 旧判据只有一句「输入框可见 ⇒ 已登录」。stepfun 游客态首页**同样渲染
  // textarea[data-slot=textarea]**，于是未登录被判成已登录，脚本照常导入 Pack
  // 发消息，在真实无响应的情况下超时，产出 `step_2_hook failed: Response timeout`
  // ——把「没登录」误诊成「产品链路超时」，并诱导人去改重试/超时策略。
  //
  // 现改为与 login-helper.mjs 共用 login-verdict.mjs 的三层判据：
  //   composer 可见 + 页面无登录提示语 + URL 不在认证路径。
  //
  // 取舍是**故意不对称**的：宁可误判「未登录」（本轮无结论，但原因写在错误里、
  // 一眼可查），也不要误判「已登录」（会产出归因错误的证据）。所以判据偏保守，
  // 且失败时把 why 与是否 composer 可见一并抛出，便于当场分辨是「没登录」
  // 还是「文案误命中」。
  let verdict = { loggedIn: false, why: "未开始探测" };
  let lastState = null;
  // ★ 凭据判据（N71 ④）：**先判凭据再决定要不要干等**。
  //
  // 2026-11-20 13:30 实测：chatglm 凭据明明在（`chatglm_token` ×1，持久，
  // 到期 2026-12-20），但动态层读出 `is_guest:true` ⇒ token 已被**同名覆盖
  // 成游客版** ⇒ **人扫码也换不回 cookie 里那一份** ⇒ 干等 15 分钟是白等。
  //
  // ⇒ 每次探测未就绪时读一次凭据事实，按处置分三种走法：
  //   - `absent`（凭据不在）⇒ **继续等**（该等人扫码）
  //   - `guest-covered`（游客版）⇒ **不等**，立刻说清（等也没用）
  //   - `present`（凭据在且真）⇒ **不等**，该查服务端会话（不是喊人能解决的）
  let credVerdict = null;
  let credFacts = null;
  // ★ 凭据在且是真凭据时，给页面加载的宽限轮数（每轮 5 秒）
  let presentGraceRounds = 0;
  const deadline = Date.now() + LOGIN_WAIT * 60 * 1000;
  while (Date.now() < deadline) {
    lastState = await probeLogin(page);
    verdict = verdictOf(lastState);
    if (verdict.loggedIn) break;

    // —— 读凭据事实（只读）——
    const live = await readLiveCredentialFacts(page);
    const staticFp = credentialFingerprint(PROFILE);
    credFacts = {
      platform: spec.id,
      present: live?.present || [],
      // ★ localStorage 侧键名（N148）：deepseek 的凭据压根不在 cookie 里
      storagePresent: live?.storagePresent || [],
      chatglmToken: live?.chatglmToken || null,
      staticFp: staticFp.ok ? staticFp : null,
      // ★ 读失败要**带上去**（N150）：错误被丢掉，判据就只能看到「空」，
      //   于是把「读不到」当成「读到 0」⇒ 判 absent ⇒ 喊人去扫一个可能不必扫的码。
      liveError: live?.error || null,
      staticError: staticFp.ok ? null : staticFp.reason || "cookie 库读取失败",
    };
    credVerdict = verdictOfCredentialFacts(credFacts);

    log(`${spec.name} 尚未就绪：${verdict.why}`);
    log(`  ↳ ${credVerdict.summary}`);

    // —— 凭据判据说「等下去没用」⇒ 立刻停，不再空等 ——
    //
    // ⚠️ 只对**游客版**与「凭据在但是真凭据」两种提前结束；
    //   `absent`（凭据不在）⇒ 继续等（该等人扫码）。
    if (
      credVerdict.disposition === CREDENTIAL_DISPOSITION.GUEST_COVERED
    ) {
      break;
    }
    // ⚠️ ★★ 2026-11-21 实测踩到：`PRESENT`（凭据在且真）**不等于**「页面永远不会就绪」
    //
    //   实测（yiyan）：第 1 轮采样时页面**还在跳转**（`yiyan.baidu.com`
    //   → `wenxin.baidu.com`）⇒ 输入框还没渲染 ⇒ 判「未登录」；
    //   而凭据判据说 `present` ⇒ **立刻 break** ⇒ 报「登录未完成」。
    //   但同一时刻用探针等 8 秒再看 ⇒ `loggedIn: true`（输入框可见 + 有账号信号）
    //   ⇒ **页面只是还没加载完**，不是「没戏」。
    //
    // ⇒ 所以 `PRESENT` 时**给页面加载宽限几轮**（宽限期内仍判定为已登录就收工）
    // ⇒ 超过宽限期仍未就绪 ⇒ 才按「等下去没用」收场（那时候才是真没戏）。
    if (credVerdict.disposition === CREDENTIAL_DISPOSITION.PRESENT) {
      if (presentGraceRounds >= PRESENT_GRACE_ROUNDS) {
        log(
          `  ↳ 宽限 ${PRESENT_GRACE_ROUNDS} 轮后仍未就绪 ⇒ 判定「等下去没用」`,
        );
        break;
      }
      presentGraceRounds++;
      log(
        `  ↳ 凭据在且是真凭据 ⇒ 可能是页面还在跳转/加载` +
          `⇒ 再宽限 ${PRESENT_GRACE_ROUNDS - presentGraceRounds} 轮`,
      );
    }
    await new Promise((r) => setTimeout(r, 5000));
  }
  if (!verdict.loggedIn) {
    const guest = lastState?.composerVisible
      ? "（输入框在，但仍检测到登录提示或认证路径 ⇒ 游客态，不能当已登录；见台账 N34）"
      : "";
    // ★ 凭据判据进错误消息 —— 让人**第一眼**就知道「是该等还是没戏」
    const credNote = credVerdict
      ? `\n凭据判据[${credVerdict.disposition}]：${credVerdict.why}`
      : "";
    const waitAdvice = credVerdict && !credVerdict.waitUseful
      ? `\n⇒ **继续等没用**：${credVerdict.headline}。` +
        `请改走「重新登录 / 让服务端会话恢复」这条路，而不是继续等扫码。` +
        (credVerdict.nextActions?.length
          ? `\n下一步：\n${credVerdict.nextActions.map((a) => `  - ${a}`).join("\n")}`
          : "")
      : "";
    // ⚠️ 措辞要准（2026-11-20 修）：凭据判据说「等没用」时我们会**立刻**退出，
    //   根本没等满 LOGIN_WAIT 分钟 ⇒ 说「2 分钟未完成登录」是**假的**。
    //   ⇒ 区分「等满了」与「提前判定等下去没用」。
    const waited = credVerdict && !credVerdict.waitUseful
      ? "登录未完成（**提前结束**：凭据判据判定等下去没有用）"
      : `${LOGIN_WAIT} 分钟未完成登录`;
    throw new Error(
      `${waited} —— ${spec.name}：${verdict.why}${guest}${credNote}${waitAdvice}`,
    );
  }
  log("✅ 已登录:", verdict.why);

  const extPage = await context.newPage();
  await extPage.goto(`chrome-extension://${extId}/pack-editor.html`, {
    waitUntil: "domcontentloaded",
    timeout: 30000,
  });

  const importRes = await extPage.evaluate(
    (json) =>
      chrome.runtime.sendMessage({
        type: "IMPORT_PACKS",
        jsonData: json,
        mergeStrategy: "overwrite",
      }),
    readFileSync(PACK_PATH, "utf8"),
  );
  log("导入结果:", JSON.stringify(importRes));
  if (!importRes?.imported?.length) throw new Error("导入失败: " + JSON.stringify(importRes));

  const patterns = tabPatterns(spec);
  const tabId = await extPage.evaluate(async (ps) => {
    // ⚠️ 2026-11-20 修：原来这里取「第一个 URL 匹配的标签页」——
    // 那个标签页**可能是上一轮遗留的**（浏览器不关标签页，于是旧页面一直在）。
    // 后果实测：kimi 的旧标签页里残留着 236 字的旧草稿 + 僵掉的编辑器状态，
    // 扩展往那个页面注入、发消息，而本轮新开的页面被晾在一边 ⇒
    // 每步都 `Response timeout`，而回执里的 tabId 看起来"完全正常"。
    //
    // 改成：**优先用本轮新开的那个标签页**（Chrome 的 tabId 拿不到，
    // 所以用「URL 匹配 + 取最新的一个」——`chrome.tabs.query` 默认按 id 升序，
    // 新开的 tabId 更大，所以取最后一个）。
    const all = [];
    for (const p of ps) {
      try {
        all.push(...(await chrome.tabs.query({ url: p })));
      } catch {}
    }
    if (all.length) {
      const byId = [...all].sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
      const last = byId[byId.length - 1];
      if (last?.id != null) return last.id;
    }
    return null;
  }, patterns);
  log("目标 tabId:", tabId, tabId === null ? "（广播）" : "（精确投递，取最新标签页）");

  log("▶ 触发 Pack，topic =", TOPIC);
  // 记下开跑时刻（N67 要用它判断回执里的 lastSend 是不是**本轮**的，
  // 而不是上一轮遗留的记录——页面不刷新时模块状态会一直留着）。
  const execStartedAt = Date.now();
  // 本轮**应该**发生几次发送（N67 的对照尺子）。
  //
  // 别拿「步骤数」当「发送数」：Pack 里 `type: "local"` 的步骤（如 step_1_topic）
  // 在本地拼装提示词，根本不调 AI、不发送。实测 8 步里只有 7 次发送。
  // 有了这个分母，「页面中途重载导致计数被重置」才认得出来（total 会小于它）。
  let expectedSends = null;
  try {
    const pack = JSON.parse(readFileSync(PACK_PATH, "utf8"));
    const steps = pack?.workflow?.steps || [];
    if (steps.length) expectedSends = steps.filter((s) => s?.type !== "local").length;
  } catch {
    // 解析失败就置 null —— 附带信息不该把整轮回执搞挂
  }
  // 不 await：PROBE_DURING 模式下要在 EXECUTE_PACK 进行中采真实消息 DOM。
  // 历史会话点开的探针拿不到「发送瞬间」的气泡（虚拟列表/游客态不持久），
  // 这是 11-10 首轮探针没做到位的地方。
  const execPromise = extPage.evaluate(
    ({ packId, input, tabId }) =>
      chrome.runtime.sendMessage({ type: "EXECUTE_PACK", packId, input, tabId }),
    { packId: PACK_ID, input: { topic: TOPIC, target_audience_level: LEVEL }, tabId },
  );

  if (process.env.PROBE_DURING === "1") {
    const samples = [];
    const t0 = Date.now();
    while (Date.now() - t0 < 90000) {
      const s = await page
        .evaluate(() => {
          const sels = [
            '[data-conv-speaker]',
            ".hyc-content-md-done",
            ".answer-content-wrap",
            ".conversation-item",
            ".conversation",
            ".chat-message",
            '[class*="message"]',
            '[class*="answer"]',
          ];
          const counts = Object.fromEntries(
            sels.map((s) => [s, document.querySelectorAll(s).length]),
          );
          const leaves = [...document.querySelectorAll("*")].filter(
            (e) =>
              e.textContent?.includes("你要写一条小红书") && e.children.length === 0,
          );
          const chains = leaves.slice(0, 1).map((e) => {
            const ch = [];
            let p = e;
            for (let i = 0; i < 7 && p; i++, p = p.parentElement) {
              ch.push(String(p.className || "").slice(0, 100));
            }
            return ch;
          });
          return { counts, chains, url: location.href };
        })
        .catch((e) => ({ error: e.message.slice(0, 120) }));
      samples.push({ t: Date.now() - t0, ...s });
      if (samples.length % 8 === 0) {
        log("  DOM 采样", samples.length, JSON.stringify(s.counts ?? s.error));
      }
      await page.waitForTimeout(2000);
    }
    const probePath = OUT.replace(/\.json$/, ".dom-samples.json");
    writeFileSync(probePath, JSON.stringify({ platform: spec.id, samples }, null, 2));
    log("发送期间 DOM 采样已写:", probePath);
  }

  const execRes = await execPromise;

  // ── N67：补采一次页面状态，把「这次走的是点按钮还是敲 Enter」落进回执 ──
  //
  // 不采的话，8/8 只能证明「发出去了」，证明不了「**怎么**发出去的」：
  // `clickSendCore()` 的两条路径都收尾成一次发送，回执里长得一模一样。
  // 站点若哪天把发送键改成「按下去没反应」，`clickSendCore` 点完直接 return、
  // 不再补敲 Enter ⇒ 现象是 Response timeout，而看的人会去查站点慢/网络抖/登录态。
  //
  // 通道：扩展页（pack-editor.html）直接 `chrome.tabs.sendMessage` —— 它已在本流程里
  // 用过 `chrome.tabs.query`，权限是现成的，不必再去 SW 里绕一圈。
  //
  // 取不到就**显式写 unknown + 原因**，不省略字段：省略会让人以为这版回执本来就没这项，
  // 而「有字段但值是 unknown」至少告诉你「问了，没问到」。
  let sendPath = { status: "unknown", why: "未查询（tabId 为空，属于广播投递）" };
  if (tabId !== null) {
    try {
      const pageState = await extPage.evaluate(
        (id) => chrome.tabs.sendMessage(id, { type: "GET_PAGE_STATE" }),
        tabId,
      );
      const last = pageState?.lastSend || null;
      const tally = pageState?.sendTally || null;
      // ★ 服务端错误码（N72 ①）：真机回执里要能一眼看到「服务端说了什么」。
      //
      // 2026-11-20 kimi 连挂 4 次，回执只有「Response timeout」——
      // 真因是服务端 `resource_exhausted`（HTTP 200 + 业务错误码），
      // 而那在旧回执里**完全看不见** ⇒ 排查绕了四个错方向。
      const serverError = pageState?.serverError || null;
      const serverErrors = pageState?.serverErrors || [];
      // 计数用 since（第一次发送时刻）判归属，不用最后一条的时间：
      // 页面不刷新时模块状态会一直留着，上一轮的计数会冒充本轮。
      const tallyBelongsToThisRun =
        tally && typeof tally.since === "number"
          ? tally.since >= execStartedAt - 2000
          : null;

      if (!last) {
        sendPath = {
          status: "unknown",
          why: "页面无 lastSend 记录（本轮没发出去，或内容脚本被重载过）",
          tally: tallyBelongsToThisRun ? tally : null,
          serverError,
          serverErrors,
        };
      } else {
        // 允许 2 秒时钟/传输宽容：lastSend.at 是页面侧时钟，两边同机但没有严格对齐保证
        const belongsToThisRun = last.at >= execStartedAt - 2000;
        sendPath = {
          status: belongsToThisRun ? "captured" : "stale",
          path: last.path,
          reason: last.reason,
          clicked: last.clicked,
          enterDispatched: last.enterDispatched,
          at: new Date(last.at).toISOString(),
          ageMs: Date.now() - last.at,
          belongsToThisRun,
          // 本轮累计：按钮几次、兜底几次。兜底比例从 0 变成 1 就是站点改版的早期信号。
          tally:
            tallyBelongsToThisRun && tally
              ? {
                  button: tally.button,
                  enter: tally.enter,
                  total: tally.total,
                  since: new Date(tally.since).toISOString(),
                  sinceAgeMs: Date.now() - tally.since,
                  // 对照：应为「非 local 步骤数」。total 少于它 ⇒ 中途可能页面重载过
                  // （模块状态随文档重置），此时 total 不是本轮总发送数，别当分母用。
                  expectedSends,
                  matchesExpected:
                    expectedSends == null ? null : tally.total === expectedSends,
                }
              : null,
          ...(tally && tallyBelongsToThisRun === false
            ? { tallyNote: "页面里的累计计数早于本轮，已丢弃（不拿上一轮的数冒充本轮）" }
            : {}),
          ...(belongsToThisRun
            ? {}
            : { why: "lastSend 早于本轮开始，可能是上一轮遗留的记录" }),
          // ★ 服务端错误码（N72 ①）：这一段是今天最要紧的补齐 ——
          // 真机回执里直接能看出「服务端说了什么」，
          // 不用再像今天这样绕四个方向去猜。
          serverError,
          serverErrors,
        };
      }
    } catch (e) {
      sendPath = {
        status: "unknown",
        why: `GET_PAGE_STATE 失败：${String(e?.message || e).slice(0, 120)}`,
      };
    }
  }
  log("发送路径:", JSON.stringify(sendPath));

  const out = {
    generatedAt: new Date().toISOString(),
    platform: spec.id,
    platformUrl: spec.url,
    packId: PACK_ID,
    // 执行的 id 与「按哪个文件算 expectedSends」必须是同一个来源，
    // 否则回执里的 matchesExpected 会替一次配置口误背锅（见 PACK_ID 注释）
    packIdSource: PACK_ID_SOURCE,
    packPath: PACK_PATH,
    packVariant: PACK_VARIANT,
    platformPolicy: platformPolicy || null,
    input: { topic: TOPIC, target_audience_level: LEVEL },
    tabIdUsed: tabId,
    delivery: tabId === null ? "broadcast" : "precise",
    // N67：本轮发送走的哪条路（button / enter）。status 可能是 unknown / stale——
    // 别把 unknown 读成「走了兜底」，那是两件事。
    sendPath,
    exec: execRes,
    // ★ 凭据指纹（N71 ②）：**结构化**进回执，不是只打一行日志。
    //
    // 为什么必须结构化：掉登录时最耗时间的不是「发现掉了」，
    // 而是「判断掉的是凭据还是别的」—— 那需要能**回查**的事实：
    // ① 各域 cookie 数（哪一域的凭据少了）；
    // ② 关键凭据的创建时刻（**罐级重写**的证据：N71 测到 chatglm.cn /
    //    .baidu.com / .www.kimi.com / chat.deepseek.com 在**同一瞬间**重建）；
    // ③ 到期时刻与是否持久。
    //
    // ⚠️ 只读 name/domain/时刻，**绝不读 value**（模块硬红线）。
    //   `is_guest` 那类字段要浏览器内读 document.cookie ⇒ 由 token-watch 负责。
    credentialFingerprint: credentialFingerprint(PROFILE),
    // ★ 动态凭据事实（N71 ②）：`is_guest` **只能**在浏览器里读 ——
    //   cookie 库里是加密的，而 chatglm_token 不是 HttpOnly ⇒ 页面 JS 能读到。
    //
    //   这条能分开两件完全不同的失败：
    //   ① token 变成了 `is_guest:true`（同名覆盖成游客版）⇒ 服务端不认；
    //   ② token 还是真凭据但服务端会话失效 ⇒ 另一条路。
    //
    //   ⚠️ 只读 `document.cookie` 里的 token 并**只解码不验签**
    //   （我们要的是「它是游客版」这个事实，不是真伪）。
    credentialLive: await readLiveCredentialFacts(page),
  };
  mkdirSync(dirname(OUT), { recursive: true });
  // L2 回执的默认名仍是 `L2-<platform>-auto-<date>.json`（同一天同一站
  // 复跑会覆盖上一次）。既有的复盘习惯是用 OUT 显式加后缀（.fix1 / .full5），
  // 所以这里不改命名，但**覆盖必须出声**——不然又是「静默丢证据」。
  const l2Notice = overwriteNotice(OUT);
  if (l2Notice) log("⚠️", l2Notice, "—— 同一站同日复跑请用 OUT=... 另存");
  writeFileSync(OUT, JSON.stringify(out, null, 2));
  log("回执已写:", OUT);
  const outputs = execRes?.result?.output || {};
  for (const [k, v] of Object.entries(outputs)) {
    if (typeof v === "string") log(`  ${k}: len=${v.length}`);
  }
  log("success:", execRes?.success, "| status:", execRes?.result?.status);
  await page.screenshot({ path: SHOT }).catch(() => {});
  log("会话截图:", SHOT);
  return out;
}

/**
 * 在**活着的页面**里读「凭据的事实」（只读，不点不写）。
 *
 * ## 为什么静态读库不够
 *
 * cookie 库里 `encrypted_value` 是加密的 ⇒ 静态读只能拿到 name/时刻。
 * 而 `chatglm_token` 不是 HttpOnly ⇒ 页面里 `document.cookie` 能读到它
 * ⇒ 能解出 JWT payload 里的 `is_guest`。
 *
 * ## 判据
 *
 * - `is_guest === true` ⇒ 这是**游客版 token**（同名覆盖了真凭据）
 * - `is_guest === false` 或**没有这个字段** ⇒ 是真凭据
 * - `is_guest === null` ⇒ **拿不到**（没登录 / 读不到 / token 不是 JWT）
 *   ⇒ 这三件事**不可分辨**，不许猜。
 *
 * @param {object} page
 * @returns {Promise<object>}
 */
async function readLiveCredentialFacts(page) {
  try {
    // ⚠️ 凭据名单**只用一处**（login-credential-verdict.mjs 的 ALL_CREDENTIALS）：
    //   此前本文件自己抄了一份 `["chatglm_token","BDUSS","hy_token","Oasis-Token","yb_token"]`，
    //   与 PLATFORM_CREDENTIALS **对不上**（少 chatglm_refresh_token / Oasis-Webid /
    //   yb_user_id / ds_session_id）⇒ 两处清单漂移，正是台账反复说的那种病。
    const names = ALL_CREDENTIALS;
    // ★ localStorage 侧同理只在判据模块里定义（N148）：deepseek 的凭据压根不在 cookie 里。
    const storageNames = ALL_STORAGE_CREDENTIALS;
    const facts = await page.evaluate(
      ({ names, storageNames }) => {
        const jar = {};
        for (const part of document.cookie.split(";")) {
          const eq = part.indexOf("=");
          if (eq < 0) continue;
          jar[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
        }
        // ★ localStorage 只读**键名**，不读任何 value（与 auth-surface-probe 同一红线）。
        //   采不到就返回 []，别抛错：有些站点在 about:blank / 受限上下文里没有 storage。
        let lsKeys = [];
        try {
          lsKeys = Object.keys(window.localStorage || {});
        } catch {
          lsKeys = [];
        }
        return {
          // 只把「在不在」带出去，**不把值带出去**（值是凭据本身）
          present: names.filter((n) => !!jar[n]),
          // 只报「命中清单的那几个键名」，不回传全部键名（少一点无关数据进回执）
          storagePresent: storageNames.filter((n) => lsKeys.includes(n)),
          // chatglm_token 的 JWT payload（只解码不验签）
          chatglmTokenPayload: null, // 下面在 Node 侧解（避免在页面里处理凭据）
          hasChatglmToken: !!jar["chatglm_token"],
          _chatglmToken: jar["chatglm_token"] || null,
        };
      },
      { names, storageNames },
    );

    // ⚠️ token 的**值**在 Node 侧解，且**不回进回执** ——
    //   回执只留解码后的 `is_guest` 这一个事实。
    const payload = facts._chatglmToken
      ? decodeJwtPayload(facts._chatglmToken)
      : null;
    delete facts._chatglmToken;

    return {
      present: facts.present,
      storagePresent: facts.storagePresent,
      chatglmToken: {
        present: facts.hasChatglmToken,
        isGuest: payload?.is_guest ?? null,
        hasGuestField: payload
          ? Object.prototype.hasOwnProperty.call(payload, "is_guest")
          : false,
        type: payload?.type ?? null,
        iat: payload?.iat ? new Date(payload.iat * 1000).toISOString() : null,
      },
      note:
        "is_guest=true ⇒ 同名覆盖成游客版 token；false/无字段 ⇒ 真凭据；" +
        "null ⇒ 拿不到（没登录/读不到/不是 JWT），不可分辨",
    };
  } catch (e) {
    return { error: `读活凭据失败：${e.message}` };
  }
}

async function main() {
  // 冻结闸门必须在 launch() 之前：冻结站连浏览器都不启动，更不打开页面。
  // 预检的 CANDIDATES 也过同一道闸（打开页面就算「碰」）。
  if (PRECHECK) {
    assertCandidatesAllowed(CANDIDATES, { allowFrozen: ALLOW_FROZEN });
  } else {
    assertPlatformAllowed(PLATFORM, { allowFrozen: ALLOW_FROZEN });
  }

  const spec = getPlatform(PLATFORM);
  if (!spec) throw new Error(`未知平台 ${PLATFORM}；可选: ${PLATFORMS.map((p) => p.id).join(",")}`);
  const policy = evaluatePlatformPolicy(PLATFORM, { allowFrozen: ALLOW_FROZEN });
  // ── 解冻留痕（N35，2026-11-18 修）──────────────────────────────────
  //
  // 旧写法 `if (!policy.active)` 拿「是否活跃」当「是否已解冻」的代理。
  // 在 PRECHECK 模式下会误报：PLATFORM 默认仍是已被移出白名单的 qianwen，
  // 于是 active=false、unfrozenBy=null、ALLOW_FROZEN 也没设，却打出
  // 「⚠️ 冻结平台已按 ALLOW_FROZEN=1 放行: qianwen」——一句与事实相反的日志，
  // 而预检实际只打开 CANDIDATES（五个活跃站），压根没碰 qianwen。
  //
  // 这条日志是「谁在什么时候解冻过」的唯一运行时线索，假报会污染解冻审计。
  // 判据抽到 platform-freeze.shouldAnnounceUnfreeze 以便单测（含「预检下不打」
  // 与「字段缺失不等于已解冻」两条），本处只负责调用。
  if (shouldAnnounceUnfreeze(policy, { precheck: PRECHECK })) {
    log("⚠️ 冻结平台已按 ALLOW_FROZEN=1 放行:", PLATFORM, "—— 请确认用户已明确解冻");
  }
  const session = await launch();
  const { context, extId } = session;
  try {
    if (PRECHECK) {
      await precheck(context);
    } else {
      await runOne(context, extId, spec, policy);
    }
  } finally {
    // 接上常驻实例时 release() 只关自己开的标签页；自己起的那种才会真关浏览器。
    await session.release();
  }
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
