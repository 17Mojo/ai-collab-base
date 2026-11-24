/**
 * 单独补跑一次冷启动自检（N71 ⑤ 的**手动入口**）
 *
 * ## 为什么需要这个入口
 *
 * `coldstart-selfcheck.mjs` 是**库**（`judgeColdStart` 纯函数 + `runColdStartSelfCheck` 编排），
 * 而它唯一的调用方是 `login-helper.mjs` —— 也就是说：**只有走完一整轮登录流程才能触发自检**。
 *
 * 但「补一次自检」这个需求不该逼着人重跑登录：那个流程要扫码、会重写 token，
 * 而想补的往往只是「判据刚改过，拿一次真机证据」（2026-11-24 N151 就是这个场景）。
 *
 * ⇒ 本文件只做三件事：**解析参数 → 调 `runColdStartSelfCheck` → 落盘**。
 *   判据（`judgeColdStart`）与编排（launch/close/再 launch）**一行都不重复** ——
 *   N151 的教训是「同一件事两个实现，修一半等于没修」，刚立的规矩不能自己先破。
 *
 * ## 副作用（先说清楚）
 *
 * 它会**真的打开站点首页两次**（launch → close → 再 launch）。因此：
 *
 * · **不发消息、不点按、不输入** —— 只 `goto` 首页 + 读 `document.cookie` 键名与 localStorage 键名；
 * · 但**打开页面本身可能让站点刷新 cookie**（token-watch r65 实测过：attach 后首批请求
 *   就把 `hy_token` / `chatglm_token` rewritten 了）⇒ **观测会改变被观测对象**。
 *   这不是缺陷，是这类自检的固有代价，写进回执的 `sideEffects` 字段里，别让人事后对不上账。
 * · 会**独占 profile**（`launchGuardedContext` 取单实例锁）。若常驻实例在跑，默认**拒绝执行**
 *   并给出提示；只有显式 `--takeover` 才会「停掉 → 跑 → 起回来」（别偷偷关用户的窗口）。
 *
 * ## 用法
 *
 *     node tests/real-machine/coldstart-once.mjs                          # 默认 deepseek
 *     node tests/real-machine/coldstart-once.mjs --platform=yuanbao
 *     node tests/real-machine/coldstart-once.mjs --takeover             # ⚠️ 停常驻实例后跑
 *
 * 退出码：0 = 跑完（不管自检结论如何，结论在回执里）；2 = 被前置条件挡下（不跑）。
 */

import { chromium } from "playwright";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

import { runColdStartSelfCheck } from "./coldstart-selfcheck.mjs";
import { probeHost, serveHost, stopHost } from "./browser-host.mjs";
import { getPlatform } from "../platforms.mjs";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const EVIDENCE_DIR = `${REPO_ROOT}collaboration/results/real-machine-runs/evidence`;
const PROFILE =
  process.env.PROFILE ||
  `${homedir()}/Library/Application Support/rm-qianwen-l2-profile`;

/** 读 `--name=value`（也接受同名环境变量，便于 CI 里传） */
function argOf(name, fallback) {
  const flag = `--${name}=`;
  const hit = process.argv.slice(2).find((a) => a.startsWith(flag));
  if (hit) return hit.slice(flag.length);
  return process.env[name.toUpperCase()] || fallback;
}

async function main() {
  const platformId = argOf("platform", "deepseek");
  const takeover = process.argv.includes("--takeover");

  // 冻结闸门不在这里做：`runColdStartSelfCheck` 第一行就 `guardPlatforms({ platform })`，
  // 且它在**任何 launch 之前**。这里再写一遍就是第二个实现（见头注释）。
  let spec;
  try {
    spec = getPlatform(platformId);
  } catch (e) {
    console.error(`✖ 平台不认识：${platformId} —— ${e.message}`);
    process.exitCode = 2;
    return;
  }

  // ── 前置条件：profile 必须能被独占 ────────────────────────────────
  let hostWasRunning = false;
  const host = await probeHost();
  if (host) {
    if (!takeover) {
      console.error(
        [
          `✖ 常驻实例正在跑（${host.Browser || "chromium"} @ 9223），它持着 profile 锁。`,
          "  冷启动自检必须自己开一次性实例 ⇒ 需要独占 profile。",
          "",
          "  要么先停掉常驻实例：  node tests/real-machine/browser-host.mjs stop",
          "  要么显式接管：        node tests/real-machine/coldstart-once.mjs --takeover",
          "                        （会「停掉 → 跑 → 起回来」，别在你正用那个窗口时用）",
        ].join("\n"),
      );
      process.exitCode = 2;
      return;
    }
    console.log("🛑 --takeover：先停掉常驻实例（跑完会起回来）");
    const stopped = await stopHost();
    console.log(
      `   停常驻实例：${stopped.stopped ? `ok（pid ${stopped.pid}）` : stopped.reason}`,
    );
    hostWasRunning = true;
  }

  console.log(`🔎 冷启动自检：${spec.name}（${spec.url}）`);
  console.log(`   profile：${PROFILE}`);

  let res;
  try {
    res = await runColdStartSelfCheck({
      chromium,
      profile: PROFILE,
      platform: spec.id,
      url: spec.url,
    });
    res.realColdStart = true;
    // 如实标注副作用：两次 goto 都可能让站点重写 cookie
    res.sideEffects = [
      "打开了站点首页两次（launch → close → 再 launch）",
      "未发送任何消息、未点按、未输入",
      "静态指纹读到的是**跑之前**的磁盘状态；跑之后若要复核，请重新读库",
      "打开页面可能让站点刷新 cookie（观测会改变被观测对象）",
    ];
  } catch (e) {
    console.error(`✖ 自检自身异常：${e.message}`);
    process.exitCode = 1;
    return;
  } finally {
    if (hostWasRunning) {
      try {
        await serveHost({ profile: PROFILE });
        console.log("▶️ 常驻实例已重新启动");
      } catch (e) {
        console.error(`⚠️ 常驻实例重启失败：${e.message}`);
      }
    }
  }

  // ── 落盘（路径带时间戳：同一天跑两次不许互相覆盖，N147 的教训）────────
  if (!existsSync(EVIDENCE_DIR)) mkdirSync(EVIDENCE_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const out = `${EVIDENCE_DIR}/coldstart-once-${spec.id}-${stamp}.json`;
  writeFileSync(out, `${JSON.stringify(res, null, 2)}\n`);
  console.log(`💾 回执：${out}`);

  // ── 摘要：只打判据用得到的那几个字段 ────────────────────────────
  const pick = (s) => ({
    loggedIn: s?.loggedIn ?? null,
    disposition: s?.credentialDisposition ?? null,
    present: s?.present ?? null,
    storagePresent: s?.storagePresent ?? null,
    liveError: s?.liveError ?? null,
    staticError: s?.staticError ?? null,
  });
  console.log("\n冷启动前：", JSON.stringify(pick(res.before)));
  console.log("冷启动后：", JSON.stringify(pick(res.after)));
  console.log(
    `\n结论：${res.survived ? "✅ 撑过冷启动" : "❌ 没撑过"}（${res.verdict}）`,
  );
  console.log(`  ${res.why}`);
  for (const a of res.nextActions || []) console.log(`  - ${a}`);
}

// ⚠️ 必须有 isMain 守卫（本仓的硬性约定）：这个文件一旦被 import 就开浏览器，
//   而测试/工具会 import 目录里的模块。守卫由 `script-main-guard.test.mjs` 守着。
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  await main();
}
