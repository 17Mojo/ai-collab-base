/**
 * 手工发送观测器（只读，不发任何消息）
 *
 * ## 为什么需要它
 *
 * 2026-11-19：kimi 在**已登录**状态下，L2 `step_2_hook` 连续两轮 `Response timeout`，
 * 且截图里用户消息**已经出现在对话区**、旁边带 kimi 自己的失败图标（红圈 ⊗）。
 * 这说明消息被注入并提交了，但站点侧没接受 / 没返回。
 *
 * 此时要二分的是一个很具体的问题：**是账号/站点侧不接受，还是扩展的发送路径不对？**
 * 最干净的切法是把这个扩展完全摘出去——真人在同一个 profile 里用键盘手动发一条短消息：
 *   - 手动也失败 ⇒ 账号 / 额度 / 风控 / 站点故障，与扩展无关；
 *   - 手动成功   ⇒ 问题在扩展的发送路径（注入 → 提交 → 等待回复信号），别去动账号。
 *
 * 本脚本只做三件事：摆好窗口、轮询页面文本量、在变化时留截图。
 * **绝不点击、绝不输入、绝不发送**——发送必须由真人完成，否则这条证据就没有意义。
 *
 * ## 用法
 *
 *   SITES=kimi MINUTES=8 node tests/real-machine/manual-send-probe.mjs
 *
 * 环境变量：
 *   SITES     逗号分隔的平台 id（取自 tests/platforms.mjs）
 *   MINUTES   等待分钟数（默认 8）
 *   PROFILE   持久 profile（默认与 l2-platform-auto.mjs 一致）
 *   OUT       结果 JSON 路径（默认写 evidence/manual-send-probe-<date>.<slug>.json）
 *
 * 输出：JSON 时间线 + 每个变化点的 PNG 截图。跑完把截图当证据看，不要只看文本量。
 */

import { launchGuardedContext } from "./profile-lock.mjs";
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { getPlatform } from "../platforms.mjs";
import { probeLogin, verdictOf } from "./login-verdict.mjs";
import { guardPlatforms } from "./freeze-guard.mjs";

// ── 只在直接执行本文件时才跑（N52 ③，2026-11-20）──────────────────
//
// 这些脚本以前在模块顶层直接 main()，于是**任何人 import 它们就会启动
// 浏览器 / 起 profile / 落盘**。实测代价：写测试时 import token-watch.mjs
// ⇒ 整个 node:test 进程被 SIGTERM（exit 137），测试「失败」的原因与
// 被测逻辑毫无关系 —— 比没有门禁更糟。
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];


const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const EVIDENCE_DIR = `${REPO_ROOT}collaboration/results/real-machine-runs/evidence`;
const TODAY = new Date().toISOString().slice(0, 10);
const PROFILE =
  process.env.PROFILE || `${homedir()}/Library/Application Support/rm-qianwen-l2-profile`;
const MINUTES = Number(process.env.MINUTES || 8);
const IDS = (process.env.SITES || "kimi")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

/** 页面上「文本量」的粗粒度指纹。只看总量与末尾片段，不解析语义。 */
async function textFingerprint(page) {
  return page
    .evaluate(() => {
      const body = document.body?.innerText || "";
      return {
        len: body.length,
        tail: body.slice(-240).replace(/\s+/g, " ").trim(),
      };
    })
    .catch((e) => ({ len: -1, tail: `ERR ${String(e.message).slice(0, 80)}` }));
}

async function main() {
  // 冻结闸门：必须在启动浏览器之前（2026-11-20）
  guardPlatforms({ sites: IDS });

  const specs = IDS.map((id) => {
    const s = getPlatform(id);
    if (!s) throw new Error(`平台未登记: ${id}`);
    return s;
  });

  const context = await launchGuardedContext(chromium, PROFILE, {
    headless: false,
    viewport: null,
    args: ["--no-first-run", "--no-default-browser-check"],
  });

  const pages = [];
  for (const spec of specs) {
    const page = await context.newPage();
    await page.goto(spec.url, { waitUntil: "domcontentloaded", timeout: 60000 }).catch((e) => {
      log(`${spec.id} 打开失败: ${String(e.message).slice(0, 80)}`);
    });
    // 先让页面渲染完再判登录。2026-11-19 第一版没等，`goto` 后立刻 probe，
    // 报「输入框不可见 / loggedIn=false」——那是渲染没完，不是没登录。
    // 用「输入框出现」当就绪信号，最多等 15 秒；超时也照常继续（只观测，不拦截）。
    await page
      .waitForSelector('textarea, div[contenteditable="true"], [role="textbox"]', { timeout: 15000 })
      .catch(() => log(`${spec.id} 15 秒内未见输入框，仍继续观测`));
    const state = await probeLogin(page);
    const v = verdictOf(state);
    log(`${spec.id} 登录判据: loggedIn=${v.loggedIn} — ${v.why}`);
    pages.push({ spec, page, baseline: await textFingerprint(page), timeline: [], login: { ...v } });
    log(`已打开 ${spec.name} — 请在窗口里**手动**发一条短消息（例如「你好」）`);
  }

  const deadline = Date.now() + MINUTES * 60 * 1000;
  let shotSeq = 0;
  while (Date.now() < deadline) {
    for (const p of pages) {
      const fp = await textFingerprint(p.page);
      const last = p.timeline[p.timeline.length - 1]?.len ?? p.baseline.len;
      if (fp.len !== last) {
        const shot = `${EVIDENCE_DIR}/manual-send-${TODAY}.${p.spec.id}.${++shotSeq}.png`;
        mkdirSync(dirname(shot), { recursive: true });
        await p.page.screenshot({ path: shot, fullPage: false }).catch(() => {});
        p.timeline.push({
          at: new Date().toISOString(),
          len: fp.len,
          delta: fp.len - last,
          tail: fp.tail,
          shot,
        });
        log(`${p.spec.id} 文本量变化 ${last} → ${fp.len}（Δ${fp.len - last}）`);
      }
    }
    await new Promise((r) => setTimeout(r, 3000));
  }

  const results = pages.map((p) => ({
    platform: p.spec.id,
    url: p.spec.url,
    loginAtOpen: p.login,
    baselineLen: p.baseline.len,
    finalLen: p.timeline[p.timeline.length - 1]?.len ?? p.baseline.len,
    // 只看「页面文本是否增长」。是否真的收到回复，必须由人看截图判定——
    // 文本量增长也可能只是站点的推荐语/广告加载。
    changed: p.timeline.length > 0,
    timeline: p.timeline,
  }));

  const outPath =
    process.env.OUT || `${EVIDENCE_DIR}/manual-send-probe-${TODAY}.${IDS.join("-")}.json`;
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(
    outPath,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        mode: "manual-send-probe",
        profile: PROFILE,
        minutes: MINUTES,
        note: "本脚本不发送任何消息；发送由真人完成。changed 只表示文本量变化，不代表收到回复。",
        results,
      },
      null,
      2,
    ),
  );
  log("结果已写:", outPath);
  log("DONE");
  await context.close().catch(() => {});
}

isMain && main().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(1);
});
