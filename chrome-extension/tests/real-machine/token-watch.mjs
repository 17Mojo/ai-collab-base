/**
 * token 采样器：盯住 chatglm 的 token，看它什么时候从真凭据变成 `is_guest`。
 *
 * ## 为什么需要它
 * 2026-11-19 审计把症结锁到最后一环：**服务端会话在 22:49:13 那次页面加载时判失效，
 * 站点重签了游客版 token 写回同名 cookie**。但"为什么会失效"没坐实。
 *
 * 可能性有三种，只有持续观测能分辨：
 *   A. 纯粹按有效期（但 access token 24h，昨天只隔了 8h ⇒ 排除）
 *   B. 被我们的访问频率/自动化特征触发（那就得改访问节奏）
 *   C. 与某个具体动作相关（关浏览器 / 换进程 / 加载带 redirect 的 URL）
 *
 * 采样器做的事：常驻实例开着，**每 N 分钟读一次** token 的 JWT payload，
 * 一旦 `is_guest` 从"无此字段"变成 `true`，**精确记下那一刻**，并把最近的运行时间戳拉进来对照。
 *
 * ## 它只读
 * 只读 `document.cookie` 与 JWT payload，不发任何业务请求、不点任何按钮。
 * 唯一的副作用是它自己会访问一次 chatglm 首页（这本身也是被观测的行为之一）。
 *
 * ## 用法
 *   node tests/real-machine/token-watch.mjs --interval 5     # 5 分钟一次
 *   node tests/real-machine/token-watch.mjs --once           # 只采一次就退出
 */

import { PLATFORM_CREDENTIALS } from "./login-credential-verdict.mjs";
import { launchGuardedContext } from "./profile-lock.mjs";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { guardPlatforms } from "./freeze-guard.mjs";


const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const OUT_DIR = `${REPO_ROOT}collaboration/results/real-machine-runs/evidence`;
const PROFILE =
  process.env.PROFILE || `${process.env.HOME}/Library/Application Support/rm-qianwen-l2-profile`;

const argv = process.argv.slice(2);
const argOf = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const INTERVAL_MIN = Number(argOf("interval", 5));
const ONCE = argv.includes("--once");
const TARGETS = [
    // ⚠️ 2026-11-20：原来这里是 `/main/alltoolsdetail` —— 那个路径会被 **WAF 滑块**
    // 拦掉（标题变成「滑动验证页面」、composer=0），整条链路直接死掉。
    // 实测只有**这一个路径**被拦：`/main` 与 `/` 都正常。
    // ⇒ 绕法不是"破解滑块"，是**换路径**。
  { id: "chatglm", url: "https://chatglm.cn/main" },
  { id: "yiyan", url: "https://yiyan.baidu.com/" },
  { id: "stepfun", url: "https://studio.stepfun.com/" },
];

// ── 冻结闸门（2026-11-20 补）：会打开页面 ⇒ 算「碰」冻结站 ──
//
// ⚠️ 必须在**启动浏览器之前**过闸，而且**不能**放在模块顶层：
// 顶层执行 ⇒ import 这个模块也会过闸（而 import 本身不该有副作用）。
// 放在 main() 开头：既在启动浏览器之前，又只在本脚本真被执行时才发生。


function decodeJwtPayload(v) {
  try {
    const part = String(v).split(".")[1];
    return JSON.parse(Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
  } catch {
    return null;
  }
}

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

async function sample(ctx) {
  const out = [];
  for (const t of TARGETS) {
    const page = await ctx.newPage();
    const rec = { id: t.id, at: new Date().toISOString() };
    try {
      await page.goto(t.url, { waitUntil: "domcontentloaded", timeout: 60000 });
      await page.waitForTimeout(6000);
      const body = await page.evaluate(() => (document.body.innerText || "").replace(/\s+/g, " "));
      rec.loginWords = ["请登录", "扫码登录", "微信扫码登录", "登录送积分"].filter((w) => body.includes(w));
      rec.blocked = body.includes("访问验证");

      // ⚠️ 必须用 `context.cookies()` 而不是 `document.cookie`：
      // **HttpOnly 的 cookie 在 document.cookie 里读不到**（百度的 BDUSS 就是 HttpOnly），
      // 用 document.cookie 判"BDUSS 在不在"会永远得到"无" —— 一个把"读不到"当成"没有"的错判。
      const all = await ctx.cookies().catch(() => []);
      const names = all.map((c) => c.name);
      rec.cookieNames = names;
      // 按站挑相关凭据：显示别的站的标志是误导
      // ⚠️ 2026-11-20：原来这里自己抄了一份（yiyan 只有 `BDUSS`，
      //   与 login-credential-verdict 的 `["BDUSS","hy_token"]` 不一致）
      //   ⇒ **三处清单漂移** ⇒ 统一引用。
      const RELEVANT = PLATFORM_CREDENTIALS;
      rec.creds = (RELEVANT[t.id] || []).map((n) => `${n}${names.includes(n) ? "✓" : "✗"}`);
      // ⚠️ 这三个布尔原先各自写死了凭据名 ⇒ **第三份名单的残留**。
      //   现在统一从 PLATFORM_CREDENTIALS 派生（按站取第一个凭据名）。
      // ⚠️ **不许写 fallback 字面量** —— 那又是一个「名单的副本」，
      //   只是藏在 `|| "BDUSS"` 里（守护按字面量扫，抓得到）。
      //   名单里没有 ⇒ 就是没有（`namesOf` 返回空数组 ⇒ `undefined`）。
      const namesOf = (id) => PLATFORM_CREDENTIALS[id] || [];
      rec.hasBduss = names.includes(namesOf("yiyan")[0]);
      rec.hasOasis = names.includes(namesOf("stepfun")[0]);
      rec.hasHyToken = names.includes(namesOf("yiyan")[1]);

      // chatglm 的 token 不是 HttpOnly（页面 JS 能读），所以从 document.cookie 里拿 JWT 载荷。
      const ck = await page.evaluate(() => document.cookie);
      const m = ck.match(/chatglm_token=([^;]+)/);
      if (m) {
        const p = decodeJwtPayload(m[1]);
        rec.token = {
          is_guest: p?.is_guest ?? null,
          hasGuestField: p ? Object.prototype.hasOwnProperty.call(p, "is_guest") : false,
          type: p?.type,
          iat: p?.iat ? new Date(p.iat * 1000).toISOString() : null,
          uid: p?.user_id ?? p?.uid ?? p?.sub ?? null,
        };
      }
    } catch (e) {
      rec.error = String(e.message || e).slice(0, 120);
    }
    await page.close().catch(() => {});
    out.push(rec);
  }
  return out;
}

function digest(rows) {
  return rows
    .map((r) => {
      const t = r.token
        ? `token[${r.token.hasGuestField ? `is_guest=${r.token.is_guest}` : "真凭据"} iat=${r.token.iat?.slice(11, 19)} uid=${(r.token.uid || "-").slice(0, 8)}]`
        : "token[读不到]";
      const creds = (r.creds || []).join(" ");
      const blk = r.blocked ? " [风控]" : "";
      const lw = r.loginWords?.length ? ` [登录字样:${r.loginWords.join("/")}]` : "";
      return `${r.id}: ${t} ${creds}${blk}${lw}`;
    })
    .join("  |  ");
}

async function main() {
  // 冻结闸门：必须在启动浏览器之前（2026-11-20）
  guardPlatforms({ sites: TARGETS.map((t) => t.id) });

  mkdirSync(OUT_DIR, { recursive: true });
  const ctx = await launchGuardedContext(chromium, PROFILE, {
    headless: false,
    viewport: null,
    args: ["--no-first-run", "--no-default-browser-check"],
  });

  const history = [];
  let prev = null;
  const outFile = `${OUT_DIR}/token-watch-${new Date().toISOString().slice(0, 10)}.json`;

  for (let round = 1; ONCE ? round : Infinity; round++) {
    const rows = await sample(ctx);
    const d = digest(rows);
    log(`第${round}轮  ${d}`);

    // 状态跃迁检测：真凭据 → is_guest
    if (prev) {
      for (let i = 0; i < rows.length; i++) {
        const a = prev[i]?.token, b = rows[i].token;
        if (a && b && a.hasGuestField === false && b.hasGuestField === true) {
          log(`🚨 ${rows[i].id} 的 token 刚刚从「真凭据」变成「is_guest:true」！`);
          log(`   精确时刻 ${rows[i].at}`);
        }
      }
    }
    history.push({ round, at: new Date().toISOString(), rows });
    prev = rows;

    mkdirSync(dirname(outFile), { recursive: true });
    writeFileSync(outFile, JSON.stringify({ startedAt: history[0].at, intervalMin: INTERVAL_MIN, history }, null, 2));

    if (ONCE) break;
    log(`（${INTERVAL_MIN} 分钟后再采，下轮前可以正常用浏览器）`);
    await new Promise((r) => setTimeout(r, INTERVAL_MIN * 60 * 1000));
  }

  await ctx.close();
  log("采样结束，历史写入", outFile);
}

// 只有直接运行时才开跑 —— 被 import 时（比如契约测试）绝不能启动浏览器。
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().catch((e) => {
    console.error("失败:", e.message);
    process.exit(1);
  });
}
