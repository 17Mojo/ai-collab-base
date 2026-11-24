/**
 * 守护：真机脚本**必须**过冻结闸门（N71 补充 / 2026-11-20 补）
 *
 * ## 它守什么
 *
 * 用户 2026-11-11 的红线：「仅保留 qianwen、yuanbao、chatglm、yiyan、kimi，
 * 其他都暂时冻结不去碰。」2026-11-18 改判后活跃白名单是
 * stepfun / yuanbao / chatglm / yiyan / kimi / deepseek。
 *
 * 这条红线**已经**落成了代码：`tests/real-machine/platform-freeze.mjs` 的
 * `assertPlatformAllowed()`，而且 `l2-platform-auto.mjs` / `l2-qianwen-auto.mjs`
 * 都在 `launch()` 之前调它。
 *
 * **但 2026-11-20 盘点发现：17 个真机脚本里，只有 2 个过了闸。**
 * 其余的（各种 probe / discover / snapshot / helper）只要一个环境变量就能
 * 打开冻结站的页面。后果当场就发生了：`sendbtn-discover.mjs` 访问过
 * **longcat**（冻结站）与 **gemini**（非活跃站），还基于那份工件改了
 * longcat 的 adapter —— 全都违背「longcat 零触碰」。
 *
 * 根因与 N65 同型：**红线只写在报告里，挡不住一个环境变量**。
 *
 * ## 本文件守什么
 *
 * 1. 每个**会打开站点页面**的真机脚本都必须 import 并调用 `assertPlatformAllowed`
 *    （或 `assertCandidatesAllowed`）；
 * 2. 闸门调用必须出现在**启动浏览器之前**；
 * 3. 回归锚：钉住今天踩过的那两个站（longcat / gemini）不许再进探针配置。
 *
 * ## 怎么识别「会打开站点页面」
 *
 * 用静态特征：`launchPersistentContext` / `chromium.launch` / `newPage` / `goto`。
 * 命中其中之一 ⇒ 它会碰页面 ⇒ 必须过闸。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync , existsSync} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));

function scripts() {
  return readdirSync(HERE)
    .filter((f) => f.endsWith(".mjs") && !f.endsWith(".test.mjs"))
    .sort()
    .map((f) => join(HERE, f));
}

/** 这个脚本会不会打开站点页面 */
/**
 * **组件模块**（不是可执行脚本）：只提供能力，不决定去哪个站。
 *
 * 2026-11-20 新增 `profile-lock.mjs`（N71 ① 的单实例锁）——
 * 它里面也有 `launchPersistentContext`（因为它是那个调用的**包装层**），
 * 于是被 `touchesSites` 判成「会打开站点页面的脚本」⇒ 被要求接冻结闸门。
 *
 * ⚠️ 但它**不该**接冻结闸门：闸门要拦的是「**这次要碰哪些站**」，
 * 而组件层根本不知道站点（站点是调用方给的）。
 *
 * ⇒ 单独列出组件模块，并**另加一条守护**（见下方）确保它们
 *   自己不会 `.goto()` 任何站点 —— 那样它们确实碰不到冻结站。
 */
const COMPONENT_MODULES = new Set(["profile-lock.mjs", "browser-attach.mjs", "browser-host.mjs"]);

/**
 * 剥掉 JS 注释。
 *
 * ⚠️ 2026-11-25（N161）：不剥注释时，**说明文字**会被当成代码扫到。
 * `style-api-stub.mjs` 的注释里写着「必须在 `page.goto(style-editor.html)` 之前调用」，
 * 于是一个**只注册 route 拦截器、从不打开任何页面**的模块被要求接冻结闸门。
 *
 * 这类坑这个仓踩过两次（`mutation-check.test.mjs` 的清理守卫也栽在自己的说明文字上）。
 * 判据是「这个脚本会不会打开页面」，注释不会打开页面 —— 所以扫代码，不扫说明。
 *
 * 保留 `://` 里的斜杠，免得把 URL 当注释起点。
 */
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

function touchesSites(rawSrc) {
  const src = stripComments(rawSrc);
  return (
    /launchPersistentContext/.test(src) ||
    /chromium\s*\.\s*launch\s*\(/.test(src) ||
    /connectOverCDP/.test(src) ||
    /\.newPage\s*\(/.test(src) ||
    /\.goto\s*\(/.test(src)
  );
}

/** 有没有接冻结闸门 */
function hasFreezeGuard(src) {
  return (
    /assertPlatformAllowed/.test(src) ||
    /assertCandidatesAllowed/.test(src) ||
    /guardPlatforms/.test(src) || // 统一接入助手（freeze-guard.mjs）
    /isPlatformActive/.test(src)
  );
}

const all = scripts();
const touching = all.filter(
  (f) => touchesSites(readFileSync(f, "utf8")) && !COMPONENT_MODULES.has(f.split("/").pop()),
);
const unguarded = touching.filter((f) => !hasFreezeGuard(readFileSync(f, "utf8")));

// ─────────────────────────────────────────────────────────────────────
// 1 · 静态判定：碰页面的脚本必须过闸
// ─────────────────────────────────────────────────────────────────────

test("每个会打开站点页面的真机脚本都必须接冻结闸门", () => {
  const missing = unguarded.map((f) => f.split("/").pop());
  assert.deepEqual(
    missing,
    [],
    `这些脚本只要一个环境变量就能打开冻结站页面：${missing.join(", ")}\n` +
      `接法：import { assertPlatformAllowed } from "./platform-freeze.mjs";\n` +
      `      assertPlatformAllowed(PLATFORM, { allowFrozen: ALLOW_FROZEN });  // 必须在启动浏览器之前`,
  );
});

test("★ 组件模块自己不得 goto 任何站点（它们被豁免闸门，靠这条兜住）", () => {
  // 组件模块被豁免冻结闸门的前提是：它们**碰不到站点**。
  // ⇒ 它们不得出现 `.goto(` / `.newPage(` / 站点 URL。
  const offenders = [];
  for (const name of COMPONENT_MODULES) {
    const p = join(HERE, name);
    if (!existsSync(p)) continue;
    const src = readFileSync(p, "utf8");
    if (/\.goto\s*\(/.test(src)) offenders.push(`${name}（有 .goto()）`);
    if (/https?:\/\/(www\.)?(chatgpt|claude|gemini|deepseek|kimi|longcat|qianwen|yiyan|yuanbao|chatglm|stepfun)\./.test(src)) {
      offenders.push(`${name}（硬编码了站点 URL）`);
    }
  }
  assert.deepEqual(offenders, [], offenders.join("; "));
});

test("盘点本身不是空转（判据写坏了要能看出来）", () => {
  assert.ok(touching.length >= 8, `只认出 ${touching.length} 个碰页面的脚本，判据可能坏了`);
  assert.ok(all.length >= 30, `脚本总数对不上：${all.length}`);
});

// ─────────────────────────────────────────────────────────────────────
// 2 · 回归锚：今天踩过的两个站不许再进探针配置
// ─────────────────────────────────────────────────────────────────────

test("回归锚：sendbtn-discover.mjs 的站点配置里不许有 longcat / gemini（2026-11-20 曾越界）", () => {
  const src = readFileSync(join(HERE, "sendbtn-discover.mjs"), "utf8");
  // 只看 SITES 配置块，不看注释里那些"曾经有过"的说明
  const sitesBlock = src.split("const SITES = {")[1]?.split("\n};")[0] ?? "";
  assert.ok(
    !/longcat\s*:\s*\{/.test(sitesBlock),
    "longcat 是冻结站，不许出现在探针的站点配置里",
  );
  assert.ok(
    !/gemini\s*:\s*\{/.test(sitesBlock),
    "gemini 不在活跃白名单里，不许出现在探针的站点配置里",
  );
});

test("回归锚：sendbtn-discover.mjs 必须过冻结闸门", () => {
  const src = readFileSync(join(HERE, "sendbtn-discover.mjs"), "utf8");
  assert.ok(
    /assertPlatformAllowed/.test(src),
    "探针会打开页面，必须过冻结闸门 —— 否则 PLATFORM=longcat 就能越界",
  );
});

// ─────────────────────────────────────────────────────────────────────
// 3 · 闸门本身：冻结站必须被拒
// ─────────────────────────────────────────────────────────────────────

test("闸门对冻结站确实抛错（qianwen / gemini）", async () => {
  const { assertPlatformAllowed, ACTIVE_PLATFORM_IDS } = await import("./platform-freeze.mjs");
  // ⚠️ 样例：longcat 已于 2026-11-21 获授权解冻（只读探针范围）⇒ 不再是冻结站。
  //   换样例而不是删断言——这道门守的是「闸门确实拦得住」，与具体站点无关。
  for (const id of ["qianwen", "gemini"]) {
    assert.throws(
      () => assertPlatformAllowed(id, { allowFrozen: false }),
      /冻结/,
      `${id} 不在活跃白名单里，必须被拒`,
    );
  }
  // 白名单里的必须放行
  for (const id of ACTIVE_PLATFORM_IDS) {
    const p = assertPlatformAllowed(id, { allowFrozen: false });
    assert.equal(p.allowed, true, `${id} 是活跃站，必须放行`);
  }
});
