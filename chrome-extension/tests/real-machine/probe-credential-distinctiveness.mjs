/**
 * 「游客 vs 登录态」凭据可区分性探针（N152 的证据源）
 *
 * ## 它回答什么
 *
 * 一个凭据判据只有在**游客态与登录态读出不同东西**时才有资格下结论。
 * 本探针把两种态并排采一遍，逐项对照：
 *
 *   · cookie 库里该平台的关键 cookie 名（存在性、`is_httponly`、加密值**字节长度**）
 *   · 页面 `document.cookie` 的键名（HttpOnly 的读不到，这正是要看的）
 *   · `localStorage` 里 key 类键名的**名字与值长度**（不读值内容）
 *   · 页面判据（会不会被重定向到 `/sign_in`）
 *
 * ## 为什么不用真机 profile 与"我记得"对照
 *
 * 2026-11-24：N148 把 deepseek 的判据从「误判 absent」改成「判 PRESENT」，
 * 依据是「真机 profile 里 localStorage 有 userToken」。**没有人去看游客态**。
 * 当晚补冷启动自检时随手一比才发现：**游客态也有**（且 cookie 库里
 * `ds_session_id` 的加密长度一模一样）。⇒ 判据对这站恒 PRESENT。
 *
 * ⇒ 教训：**只采「有凭据的那一边」等于只采了一半证据。**
 *   要证明一把尺子能分辨，就得把两个极端都摆出来。
 *
 * ## 红线
 *
 * 只读**键名**与**长度**；`userToken` / `settingsJwt` 的**值一律不出页面**，
 * 只在 `page.evaluate` 里量 `length`。回执里不会出现任何 token 内容。
 *
 * ## 副作用
 *
 * 会开两个一次性实例（一个全新临时 profile、一个真机 profile）。
 * 真机 profile 需独占 ⇒ 常驻实例在跑时会被单实例锁挡住（那是**对的**，
 * 报错里会写清谁占着）。不发送任何消息、不点按、不输入。
 *
 * ## 用法
 *
 *     node tests/real-machine/probe-credential-distinctiveness.mjs --platform=deepseek
 *     node tests/real-machine/probe-credential-distinctiveness.mjs --platform=deepseek --out=/tmp/x.json
 */

import { chromium } from "playwright";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { guardPlatforms } from "./freeze-guard.mjs";
import { getPlatform } from "../platforms.mjs";
import {
  PLATFORM_CREDENTIALS,
  PLATFORM_STORAGE_CREDENTIALS,
} from "./login-credential-verdict.mjs";
import { readLiveCredentialFacts } from "./live-credential-facts.mjs";
import { probeLogin, verdictOf } from "./login-verdict.mjs";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const EVIDENCE_DIR = `${REPO_ROOT}collaboration/results/real-machine-runs/evidence`;
const REAL_PROFILE =
  process.env.PROFILE || `${homedir()}/Library/Application Support/rm-qianwen-l2-profile`;

function argOf(name, fallback) {
  const flag = `--${name}=`;
  const hit = process.argv.slice(2).find((a) => a.startsWith(flag));
  if (hit) return hit.slice(flag.length);
  return process.env[name.toUpperCase()] || fallback;
}

/** 复用 credential-fingerprint 的读法（不另写一份 sqlite 查询 —— N151 的教训）。 */
async function cookieRows(profile) {
  const { readCookieFingerprint } = await import("./credential-fingerprint.mjs");
  const fp = readCookieFingerprint(profile);
  if (!fp.ok) return { ok: false, reason: fp.reason, rows: [] };
  return {
    ok: true,
    total: fp.total,
    rows: fp.cookies.map((c) => ({
      host: c.host,
      name: c.name,
      httpOnly: c.httpOnly === true,
      persistent: c.persistent === true,
      encryptedLen: c.encryptedLen,
    })),
  };
}

async function sample(profile, platformId, { fresh }) {
  // ⚠️ 两条路都走 `launchGuardedContext`（本仓硬性约定：任何脚本都不许直接
  //   `chromium.launchPersistentContext` —— 那会绕过单实例锁，两个实例互相抹 cookie）。
  //   游客侧虽然是**全新临时 profile**（锁各自独立、不会互抢），也仍然走同一个入口：
  //   「这次不会冲突」是**当下**的判断，而规矩要挡的是「下次有人照抄」。
  const { launchGuardedContext } = await import("./profile-lock.mjs");
  const ctx = await launchGuardedContext(
    chromium,
    profile,
    { headless: false, viewport: null },
    { purpose: `distinctiveness(${platformId},${fresh ? "fresh" : "real"})` },
  );

  const spec = getPlatform(platformId);
  try {
    const page = await ctx.newPage();
    await page.goto(spec.url, { waitUntil: "domcontentloaded", timeout: 60000 });
    // 给 SPA 一点时间跑重定向与写 storage（游客态的重定向是**异步**发生的）
    await page.waitForTimeout(4000);

    const st = await probeLogin(page);
    const v = verdictOf(st);

    // ★ 凭据事实走**共享实现**（N151 的规矩：这件事只许一份实现）。
    //   这里曾经自己 `document.cookie.split` + `Object.keys(localStorage)`，
    //   于是「第二个实现」又长出来了 —— 而且它看不见 `chatglm` 的区分力来源
    //   （`chatglmToken.isGuest`，那要解 JWT 才拿得到，只在共享实现里做）。
    const live = await readLiveCredentialFacts(page);

    // ⚠️ 有意例外：再量一次「键名对应值的长度」。
    //   · 共享实现的红线是「只采键名，不读任何 value」——这里读了 `length`，
    //     严格说是越过了那条线；
    //   · 保留的理由：长度是解释「为什么游客也有这个键」的**唯一线索**
    //     （deepseek 游客 30 字符 vs 登录态 92）；值本身不出页面，只回长度；
    //   · 它**不参与任何判据** —— `diff()` 只比 present/absent，不拿长度下结论。
    //   ⇒ 若哪天要更严格，删掉这一段即可，`diff()` 与结论不受影响。
    const lsLen = await page.evaluate(() => {
      const out = {};
      try {
        const ls = window.localStorage || {};
        for (const k of Object.keys(ls)) {
          if (!/token|jwt|user|auth|session/i.test(k)) continue;
          try {
            const v2 = ls.getItem(k);
            out[k] = v2 === null ? null : String(v2).length;
          } catch {
            out[k] = "unreadable";
          }
        }
      } catch {
        /* 受限上下文没有 storage */
      }
      return out;
    });

    return {
      profileKind: fresh ? "fresh(clean)" : "real(logged-in)",
      url: page.url(),
      loggedIn: v.loggedIn,
      loginWhy: v.why,
      accountUnverified: v.accountUnverified ?? null,
      userId: v.userId ?? null,
      // 页面 `document.cookie` 里读得到哪些键（HttpOnly 的永远读不到 —— 这正是要看的一半）
      pageCookieNames: await page.evaluate(() =>
        document.cookie
          .split(";")
          .map((s) => s.split("=")[0].trim())
          .filter(Boolean),
      ),
      // 共享实现给出的两路事实
      present: live.present || [],
      storagePresent: live.storagePresent || [],
      chatglmToken: live.chatglmToken || null,
      liveError: live.error || null,
      // 仅用于解释「为什么键在游客态也有」
      localStorage: Object.fromEntries(
        Object.keys(lsLen).map((k) => [k, { len: lsLen[k] }]),
      ),
    };
  } finally {
    await ctx.close?.().catch?.(() => {});
  }
}

/**
 * 把两边并排对照，逐项标「同 / 不同」。
 *
 * ⚠️ 这是**纯函数**（不碰浏览器）⇒ 能单测，见 `probe-credential-distinctiveness.test.mjs`。
 *   一个"判断尺子灵不灵"的探针，自己不能是没人守的黑盒 —— 否则它说
 *   「indistinctive」时，没人知道是站点确实不可区分，还是对照逻辑写漏了一项。
 *
 * ## 两条必须遵守的口径（都是被实测打出来的）
 *
 * **① 宿主作用域**：同名 cookie 在不同宿主上是**不同的东西**。实测 `BDUSS` 有 3 条：
 *   `.apollo.auto`（非 HttpOnly）、`.baidu.com`（HttpOnly）、`.yoojia.com`（HttpOnly）。
 *   浏览器只会把 `.baidu.com` 那条发给 `yiyan.baidu.com`。
 *   ⇒ 不过滤就取第一条（`.apollo.auto`）会得到「非 HttpOnly，页面读得到」——
 *   **数量和可见性两处都错**。这是 N149 在探针里的复发。
 *
 * **② 同名多条要聚合**（count / httpOnly 几条 / 加密长度集合），不能 `find()` 取一条。
 *
 * @param {{cookieRows?: object, localStorage?: object}} guest
 * @param {{cookieRows?: object, localStorage?: object}} real
 * @param {string} platformId
 * @param {string[]} [hostnames] 该平台的 hostname（来自 `platforms.mjs`）。给空数组 = 不过滤（仅测试用）
 * @returns {Array<{kind: string, name: string, guest: string, real: string, distinctive: boolean}>}
 */
export function diff(guest, real, platformId, hostnames = []) {
  const cookieNames = PLATFORM_CREDENTIALS[platformId] || [];
  const storageNames = PLATFORM_STORAGE_CREDENTIALS[platformId] || [];
  const rows = [];

  /** 浏览器会不会把 host 上的 cookie 发给该平台（同域后缀） */
  const reachable = (cookieHost, host) => {
    const c = String(cookieHost || "").replace(/^\./, "");
    if (!c) return false;
    return host === c || host.endsWith("." + c);
  };
  const keep = (r) =>
    hostnames.length === 0 || hostnames.some((h) => reachable(r.host, h));

  /** 同一名字下的所有 cookie 聚合成一句可复核的描述 */
  const describe = (all) => {
    const list = (all || []).filter(keep);
    if (!all || !list.length) return "absent";
    const httpOnly = list.filter((x) => x.httpOnly).length;
    const encs = [...new Set(list.map((x) => x.encryptedLen))].sort((a, b) => a - b);
    return (
      `present(n=${list.length}` +
      (list.length !== (all || []).length ? `/${(all || []).length}` : "") +
      `, enc=${encs.join("/")}B, httpOnly=${httpOnly}/${list.length})`
    );
  };
  for (const n of cookieNames) {
    // 取「该名字下的**全部** cookie」，再按宿主过滤、聚合 —— 不是 find() 取一条
    const gAll = (guest.cookieRows?.rows || []).filter((r) => r.name === n);
    const rAll = (real.cookieRows?.rows || []).filter((r) => r.name === n);
    rows.push({
      kind: "cookie(库)",
      name: n,
      guest: describe(gAll),
      real: describe(rAll),
      distinctive: describe(gAll) !== describe(rAll),
    });
  }
  for (const n of storageNames) {
    const g = guest.localStorage?.[n];
    const r = real.localStorage?.[n];
    rows.push({
      kind: "localStorage",
      name: n,
      guest: g ? `present(len=${g.len})` : "absent",
      real: r ? `present(len=${r.len})` : "absent",
      // 只看「在不在」的话不可区分；长度不同只是**事后**才看得出的线索
      distinctive: (g ? "present" : "absent") !== (r ? "present" : "absent"),
    });
  }

  // ★ 有些站的区分力**不在键名上**，在 token 的 payload 里 —— `chatglm` 就是：
  //   游客态也种 `chatglm_token`（键名两边都有），但解码后 `is_guest=true`。
  //   只看键名会把 chatglm 判成「不可区分」，而那是**探针的盲区**，不是站点的属性。
  //   ⇒ 有这个 token 就多对照一行 payload 事实。
  const gTok = guest.chatglmToken;
  const rTok = real.chatglmToken;
  if (gTok?.present || rTok?.present) {
    rows.push({
      kind: "token payload",
      name: "chatglmToken.isGuest",
      guest: gTok?.present ? `present(isGuest=${gTok.isGuest})` : "absent",
      real: rTok?.present ? `present(isGuest=${rTok.isGuest})` : "absent",
      distinctive:
        Boolean(gTok?.present) !== Boolean(rTok?.present) ||
        String(gTok?.isGuest) !== String(rTok?.isGuest),
    });
  }
  return rows;
}

/**
 * 从对照表读出结论 —— **纯函数**，能单测。
 *
 * ## 为什么不能只看 `every(r => !r.distinctive)`
 *
 * `distinctive === false` 有两种完全不同的成因：
 *
 *   ① 两边**都有**、形状一样（deepseek）⇒ 读数**分不清**登录与游客 ⇒ 判据必须给 UNKNOWN
 *   ② 两边**都没有**（这站的真机 profile 其实没登录）⇒ 这不是「尺子不行」，
 *      而是**没有证据** ⇒ 该说的是「先确认这站登录态」，不是「判据无区分力」
 *
 * 把 ② 读成 ① 会得出一个很糟的结论：一个从来没登录过的站，会被登记进
 * 「凭据判据对它无效」的名单 —— 而它的判据说不定完全正常，只是没被测到。
 *
 * @param {Array<{kind:string,name:string,guest:string,real:string,distinctive:boolean}>} rows
 */
export function verdictOfRows(rows) {
  if (!rows.length) {
    return "no-credentials-registered（这站没登记凭据名 ⇒ 无从对照，先补清单）";
  }
  const present = (s) => !/^absent/.test(String(s || ""));
  const anyPresent = rows.some((r) => present(r.guest) || present(r.real));
  if (!anyPresent) {
    return "inconclusive（两边都没有凭据 ⇒ 先确认这站登没登录，别当成「尺子无效」）";
  }
  if (rows.every((r) => !r.distinctive)) {
    return "indistinctive（全部不可区分 ⇒ 判据必须给 UNKNOWN）";
  }
  return "distinctive（至少一项可区分 ⇒ 判据站得住）";
}

async function main() {
  const platformId = argOf("platform", "deepseek");
  guardPlatforms({ platform: platformId });

  console.log(`🔎 凭据可区分性对照：${platformId}`);
  const freshDir = mkdtempSync(join(tmpdir(), `distinct-${platformId}-`));
  console.log(`   游客侧 profile（全新，跑完即弃）：${freshDir}`);
  console.log(`   登录侧 profile：${REAL_PROFILE}`);

  const guest = await sample(freshDir, platformId, { fresh: true });
  guest.cookieRows = await cookieRows(freshDir);
  const real = await sample(REAL_PROFILE, platformId, { fresh: false });
  real.cookieRows = await cookieRows(REAL_PROFILE);

  const hosts = getPlatform(platformId).hostnames || [];
  const rows = diff(guest, real, platformId, hosts);
  const out = {
    generatedAt: new Date().toISOString(),
    mode: "credential-distinctiveness",
    platform: platformId,
    purpose:
      "证明「键在不在」这个读数能否区分游客与登录。distinctive 全为 false ⇒ 判据对本平台无区分力，不许下 PRESENT/ABSENT。",
    guest,
    real,
    rows,
    verdict: verdictOfRows(rows),
    sideEffects: [
      "开了两个一次性实例（全新临时 profile + 真机 profile）",
      "未发送消息、未点按、未输入",
      "只读键名与长度，token 值不出页面",
    ],
  };

  const outPath = argOf("out", `${EVIDENCE_DIR}/credential-distinctiveness-${platformId}-${out.generatedAt.replace(/[:.]/g, "-").slice(0, 19)}.json`);
  if (!existsSync(EVIDENCE_DIR)) mkdirSync(EVIDENCE_DIR, { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(out, null, 2)}\n`);
  console.log(`💾 回执：${outPath}`);

  for (const r of rows) {
    console.log(
      `   ${r.distinctive ? "≠" : "="} ${r.kind}.${r.name}  游客: ${r.guest}  登录: ${r.real}`,
    );
  }
  console.log(`\n结论：${out.verdict}`);
  console.log(`  游客 URL：${guest.url}（loggedIn=${guest.loggedIn}）`);
  console.log(`  登录 URL：${real.url}（loggedIn=${real.loggedIn}）`);
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  await main();
}
