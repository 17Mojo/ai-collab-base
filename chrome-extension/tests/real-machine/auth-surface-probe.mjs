/**
 * 登录凭据「表面」探针 —— 只采键名，不读任何值。
 *
 * ## 为什么需要它
 *
 * 2026-11-19 晚诊断「登录态为什么反复丢」时，我从「yuanbao 只有 2 个 SESSION cookie」
 * 直接推出「关浏览器就丢凭据」。这个推断被 11-18 的三轮 8/8 推翻（每轮都完整
 * 启动/关闭过浏览器，登录态仍然保持），而且那 2 个 cookie 的名字是 `_TDID_CK`
 * （设备标识）与一串哈希 —— 根本不是登录凭据。
 *
 * 教训：**不要从「某个存储项的类型」推「凭据会不会丢」**，先确认凭据到底存在哪。
 *
 * ## 采什么（全部只读）
 *
 * ① `document.cookie` 的**键名**（值一律不取、不落盘）；
 * ② `localStorage` / `sessionStorage` 的**键名**；
 * ③ `indexedDB.databases()` 的**库名**（有些站点把 token 放在 IDB 里）；
 * ④ Playwright 侧 `context.cookies()` 的 name / domain / **session 标志** / expires
 *    —— 注意：Playwright 会返回值，本脚本**只映射元数据，不写入 value**；
 * ⑤ 登录判据（`login-verdict.mjs`）的 UI 结论，作为同一时刻的对照。
 *
 * ## 用途：横向对照
 *
 * 一次跑多个站，就能在同一时刻比较「还在登录的站」与「掉线的站」：
 * 如果登录站有 `xxx_token` 这类键、掉线站没有 ⇒ 凭据被删了；
 * 如果两边键名一样 ⇒ 客户端凭据还在，是**服务端**让它失效的（或判据误判）。
 * 这比从 cookie 属性做推理可靠得多。
 *
 * ## 硬红线
 *
 * 不输入、不发送、不点击、不登录。打开页面 → 采一次 → 关掉。
 * **不采集任何 cookie / storage 的 value**，只采键名与元数据。
 *
 * ## 用法
 *
 *   SITES=kimi,deepseek,yuanbao,chatglm,yiyan node tests/real-machine/auth-surface-probe.mjs
 *   SITES=... WAIT=5000 OUT=... json node tests/real-machine/auth-surface-probe.mjs
 *
 * 环境变量：
 *   SITES    逗号分隔平台 id（取自 tests/platforms.mjs）
 *   PROFILE  持久 profile（默认与 L2 相同）
 *   WAIT     每站渲染后等待毫秒（默认 5000；chatglm 的 token 刷新是异步的）
 *   OUT      输出 JSON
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
const PROFILE =
  process.env.PROFILE || `${homedir()}/Library/Application Support/rm-qianwen-l2-profile`;
const TODAY = new Date().toISOString().slice(0, 10);
const WAIT = Number(process.env.WAIT || 5000);

const IDS = (process.env.SITES || "kimi,deepseek,yuanbao,chatglm,yiyan")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

/**
 * 键名里像「凭据」的那些。
 *
 * 只用来**分组显示**，不作为判据 —— 关键字匹配永远可能漏（站点可以用任意名字）。
 * 真正的对照是「登录站有 / 掉线站没有」这个差集，不是关键字本身。
 */
const CRED_HINT = /token|auth|login|session|ticket|passport|credential|refresh|jwt|uid|userid|user_id/i;

/** 页面里采键名与库名。**不读 value**。 */
async function collectSurface() {
  const lsKeys = Object.keys(localStorage);
  const ssKeys = Object.keys(sessionStorage);
  let idbNames = [];
  try {
    if (indexedDB?.databases) {
      const dbs = await indexedDB.databases();
      idbNames = dbs.map((d) => d?.name).filter(Boolean);
    }
  } catch {
    idbNames = [];
  }
  // document.cookie 只取等号左边的键名
  const cookieNames = document.cookie
    .split(";")
    .map((s) => s.split("=")[0].trim())
    .filter(Boolean);

  return { url: location.href, title: document.title, cookieNames, lsKeys, ssKeys, idbNames };
}

/** 从 playwright 的 cookie 对象里只取元数据，丢掉 value。 */
function metaOnly(cookies) {
  return cookies.map((c) => ({
    name: c.name,
    domain: c.domain,
    path: c.path,
    // session=true 表示「浏览器会话期」cookie；但**这不能推出凭据会丢** ——
    // 凭据可能根本不在这里（2026-11-19 踩过这个坑）。
    session: c.expires === -1,
    expires: c.expires === -1 ? null : new Date(c.expires * 1000).toISOString(),
    httpOnly: c.httpOnly,
    secure: c.secure,
    sameSite: c.sameSite,
  }));
}

async function main() {
  // 冻结闸门：必须在启动浏览器之前（2026-11-20）
  guardPlatforms({ sites: IDS });

  const specs = IDS.map((id) => {
    const spec = getPlatform(id);
    if (!spec) throw new Error(`平台未登记: ${id}`);
    return spec;
  });

  const context = await launchGuardedContext(chromium, PROFILE, {
    headless: false,
    viewport: null,
    args: ["--no-first-run", "--no-default-browser-check"],
  });

  const rows = [];
  try {
    for (const spec of specs) {
      const page = await context.newPage();
      const row = { platform: spec.id, url: spec.url };
      try {
        await page.goto(spec.url, { waitUntil: "domcontentloaded", timeout: 45000 });
        await page.waitForTimeout(WAIT);

        const state = await probeLogin(page);
        const verdict = verdictOf(state);
        const surface = await page.evaluate(collectSurface);
        const cookies = metaOnly(await context.cookies(spec.url));

        const creds = {
          cookies: cookies.filter((c) => CRED_HINT.test(c.name)).map((c) => `${c.name}${c.session ? "(S)" : ""}`),
          localStorage: surface.lsKeys.filter((k) => CRED_HINT.test(k)),
          sessionStorage: surface.ssKeys.filter((k) => CRED_HINT.test(k)),
          idb: surface.idbNames.filter((n) => CRED_HINT.test(n)),
        };

        Object.assign(row, {
          loggedIn: verdict.loggedIn,
          why: verdict.why,
          accountUnverified: verdict.accountUnverified ?? null,
          finalUrl: surface.url,
          counts: {
            cookies: cookies.length,
            ls: surface.lsKeys.length,
            ss: surface.ssKeys.length,
            idb: surface.idbNames.length,
          },
          credLikeKeys: creds,
          // 全量键名留着做差集（键名不是秘密；值一个都没采）
          raw: {
            cookieNames: cookies.map((c) => `${c.name}${c.session ? "(S)" : ""}`),
            lsKeys: surface.lsKeys,
            ssKeys: surface.ssKeys,
            idbNames: surface.idbNames,
            cookieMeta: cookies,
          },
        });

        log(
          `${spec.id.padEnd(9)} loggedIn=${String(verdict.loggedIn).padEnd(5)} ` +
            `cookie=${cookies.length} ls=${surface.lsKeys.length} ss=${surface.ssKeys.length} idb=${surface.idbNames.length} ` +
            `| 疑似凭据 cookie=[${creds.cookies.join(",")}] ls=[${creds.localStorage.join(",")}] idb=[${creds.idb.join(",")}]`,
        );
      } catch (e) {
        row.error = String(e?.message || e).slice(0, 200);
        log(`${spec.id} 采集失败: ${row.error}`);
      }
      rows.push(row);
      await page.close().catch(() => {});
    }
  } finally {
    await context.close().catch(() => {});
  }

  const outPath = process.env.OUT || `${EVIDENCE_DIR}/auth-surface-${TODAY}.json`;
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(
    outPath,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        mode: "auth-surface-probe",
        readOnly:
          "只采键名与 cookie 元数据（name/domain/session/expires），**不采集任何 value**；不输入、不发送、不点击、不登录。",
        profile: PROFILE,
        rows,
      },
      null,
      2,
    ),
  );
  log("已写:", outPath);
}

isMain && main().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(1);
});
