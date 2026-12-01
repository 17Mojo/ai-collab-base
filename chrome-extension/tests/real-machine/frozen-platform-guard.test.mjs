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
 * 用静态特征：`launchPersistentContext` / `connectOverCDP` / `goto`。
 * 命中其中之一 ⇒ 它会碰页面 ⇒ 必须过闸。
 *
 * ⚠️ 2026-11-25 收窄（N163 ① 的提案生成器 `pack-actions-preview.mjs` 撞上这条）：
 * 判据原来还包括 `chromium.launch(` 与 `.newPage(`，于是**任何**起浏览器截图的脚本
 * 都被判成「会打开站点」。而那个脚本从头到尾只用 `page.setContent()` 渲染一段
 * 内联 HTML（本地 `theme.css` + 从 `pack-editor.html` 抠出的样式），连一个 URL 都没有。
 *
 * 「启动浏览器」≠「打开站点页面」，真正产生 URL 导航的只有三个动作：
 * - `launchPersistentContext` —— 本仓所有真机脚本都走这条，且随后必 goto；
 * - `connectOverCDP` —— 连到已开的浏览器；
 * - `.goto(` —— 真的导航。
 *
 * 收窄前逐脚本比对过影响面：touching 集合 41 → 40，**只少了这一个**，
 * 其余 40 个仍然命中（它们都靠 `launchPersistentContext` 或 `goto`）。
 * 并补了一条尺子自检（见文件末尾），确保「有 goto 必判碰站点」这条不会随下次改动松掉。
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
 * **只连不导航**的脚本：接上已开的浏览器，但从不 `goto`。
 *
 * 2026-11-26 新增 `verify-activetab.mjs`（N206 #1 的取证探针）。它用
 * `connectOverCDP` 接常驻实例 —— 于是被 `touchesSites` 判成「会打开站点页面」，
 * 要求接冻结闸门。可它**只读 tab 列表**，一个 URL 都不打开。
 *
 * 为什么不给它塞一个 `guardPlatforms({})`：那是一枚**假闸门** ——
 * 参数为空、什么也不拦，只是让静态检查变绿。用假闸门换真豁免，是把
 * 「闸门存在」这件事本身变成表演（这与 N161 那条「说明文字被当成代码扫到」
 * 是同一类问题的反面：那次是判据太粗，这次是判据对了但类别不全）。
 *
 * 所以改成显式登记，并把「它够不到站点」做成**可检验的断言**（见文件末尾那条
 * ★ 测试：这组脚本不许出现 `.goto(`，也不许出现站点 URL）。
 */
const READ_ONLY_ATTACH = new Set(["verify-activetab.mjs"]);

/** 豁免了冻结闸门、因此必须自证「够不到站点」的全部脚本 */
const EXEMPT_FROM_GATE = new Set([...COMPONENT_MODULES, ...READ_ONLY_ATTACH]);

/**
 * 组件层里唯一允许导航的目标类别：**扩展自己的页面**。
 *
 * N265 修常驻浏览器旧 SW 时，`browser-host.mjs` 需要打开
 * `chrome-extension://<id>/popup.html` 调 `chrome.runtime.reload()`。
 * 扩展页不是站点，冻结闸门管不到它；但「它有 goto」这件事不能一刀切放过，
 * 否则哪天有人在里面写 `goto('https://duck.ai/')` 也会绿。
 * ⇒ 只剥掉字面量为 `chrome-extension://` 的 goto，其余照旧判红。
 */
const EXTENSION_PAGE_GOTO = new Set(["browser-host.mjs"]);
function hasSiteGoto(name, src) {
  if (!EXTENSION_PAGE_GOTO.has(name)) return /\.goto\s*\(/.test(src);
  // popupUrl 只能是扩展页；一旦有人把它改成站点 URL，先把这条判红
  const assign = src.match(/(?:const|let|var)\s+popupUrl\s*=\s*`?([^`;\s]+)/);
  if (assign && !assign[1].startsWith("chrome-extension://")) return true;
  const scoped = src
    .replace(/\.goto\(\s*(['"`])chrome-extension:\/\/[^'"`]*\1\s*\)/g, "<extension-page-navigation>")
    .replace(/\.goto\(\s*popupUrl\s*,[^)]*\)/g, "<extension-page-navigation>")
    .replace(/(?:const|let|var)\s+popupUrl\s*=\s*`chrome-extension:\/\/[^`]*`;/g, "");
  return /\.goto\s*\(/.test(scoped);
}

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
    /connectOverCDP/.test(src) ||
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
  (f) => touchesSites(readFileSync(f, "utf8")) && !EXEMPT_FROM_GATE.has(f.split("/").pop()),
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

test("★ 组件模块与只连不导航的脚本自己不得 goto 任何站点（它们被豁免闸门，靠这条兜住）", () => {
  // 被豁免冻结闸门的前提是：它们**碰不到站点**。
  // ⇒ 它们不得出现 `.goto(` / 站点 URL。
  //
  // 豁免清单有两个来源（都不是「我保证不碰」的口头承诺）：
  //   - COMPONENT_MODULES：库，站点由调用方给；
  //   - READ_ONLY_ATTACH：只连已开浏览器读 tab，从不导航。
  // 两者共用这一条兜底断言 —— 由此「豁免」与「证明够不到站点」被绑定在一起，
  // 谁想往清单里加名字，就得同时接受这条断言的约束。
  const offenders = [];
  for (const name of EXEMPT_FROM_GATE) {
    const p = join(HERE, name);
    if (!existsSync(p)) continue;
    // ★ 必须剥注释再扫 —— 与 `touchesSites` 保持一致。
    //
    // 2026-11-26 实测踩到：`verify-activetab.mjs` 的**注释**里写了一句
    // 「不许出现 `.goto(` 与站点 URL」，于是这条断言把「解释这条规则」的说明文字
    // 判成了「真的调用了 goto」。这与 N161（同文件顶部那段）是同一个坑的第二次：
    // 那次是 `touchesSites` 没剥注释，这次是**这条兜底断言**没剥。
    //
    // 修法不是让后来者把注释写歪，而是让判据只看代码 —— 注释不会 goto。
    const src = stripComments(readFileSync(p, "utf8"));
    if (hasSiteGoto(name, src)) offenders.push(`${name}（有 .goto()）`);
    if (/https?:\/\/(www\.)?(chatgpt|claude|gemini|deepseek|kimi|longcat|qianwen|yiyan|yuanbao|chatglm|stepfun)\./.test(src)) {
      offenders.push(`${name}（硬编码了站点 URL）`);
    }
  }
  assert.deepEqual(offenders, [], offenders.join("; "));
});

test("★ 兜底断言本身不是空转：把一条真 goto 塞进去必须能被抓到", () => {
  // 上面那条用 `stripComments` 之后有个新风险：**剥过头** ⇒ 永远抓不到。
  // 这里用一段合成源码做阳性对照，钉住「剥注释 ≠ 把代码也剥掉」。
  const clean = stripComments("/** 注释里写 `.goto(x)` 不算 */\nconst a = 1;\n");
  assert.ok(!/\.goto\s*\(/.test(clean), "注释里的 goto 必须被剥掉");
  const dirty = stripComments("/** 注释 */\nawait page.goto('https://x.test');\n");
  assert.ok(/\.goto\s*\(/.test(dirty), "真代码里的 goto 必须留下 —— 剥过头会让上一条断言变成假绿");
  // 放宽给 browser-host 的只是「扩展页 goto」这一类；站点 goto 仍必须判红
  assert.ok(!hasSiteGoto("browser-host.mjs", "await p.goto('chrome-extension://abc/popup.html');"));
  assert.ok(hasSiteGoto("browser-host.mjs", "await p.goto('https://duck.ai/');"));
  assert.ok(hasSiteGoto("browser-host.mjs", "const popupUrl = 'https://duck.ai/';"));
  assert.ok(hasSiteGoto("verify-activetab.mjs", "await p.goto('chrome-extension://abc/popup.html');"));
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

test("闸门对冻结站确实抛错（qianwen / stepfun）", async () => {
  const { assertPlatformAllowed, ACTIVE_PLATFORM_IDS } = await import("./platform-freeze.mjs");
  // ⚠️ 样例：longcat 已于 2026-11-21 获授权解冻（只读探针范围）⇒ 不再是冻结站。
  //   换样例而不是删断言——这道门守的是「闸门确实拦得住」，与具体站点无关。
  for (const id of ["qianwen", "stepfun"]) {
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

// ─────────────────────────────────────────────────────────────────────
// 4 · 尺子自检：`touchesSites` 本身判得对不对
// ─────────────────────────────────────────────────────────────────────
//
// 2026-11-25 收窄了判据（去掉 `chromium.launch(` 与 `.newPage(`）。
// **放宽判定必须同时证明尺子还准** —— 否则下一次有人再删一个条件，
// 这道门会安静地变成永远 pass，而它守的是一条用户红线。

test("尺子：有 goto / persistentContext / CDP 的一律判「碰站点」", () => {
  const mustCatch = [
    'await page.goto("https://example.com");',
    "const ctx = await chromium.launchPersistentContext(dir, {});",
    "await chromium.connectOverCDP('http://127.0.0.1:9222');",
  ];
  for (const src of mustCatch) {
    assert.equal(touchesSites(src), true, `这条必须被判成碰站点，否则漏检：${src}`);
  }
});

test("尺子：只 setContent 渲染内联 HTML 的不判「碰站点」", () => {
  const mustPass = [
    "const page = await browser.newPage(); await page.setContent(html);",
    "await page.addStyleTag({ path: css });",
    "const browser = await chromium.launch();",
  ];
  for (const src of mustPass) {
    assert.equal(touchesSites(src), false, `这条不该被判成碰站点，否则会逼人加假闸门：${src}`);
  }
});

test("尺子：注释里的 goto 不算（N161 踩过）", () => {
  assert.equal(touchesSites("// 必须在 page.goto(url) 之前注册\nawait page.route(...)"), false);
});
