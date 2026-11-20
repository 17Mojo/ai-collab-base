/**
 * 输入区（composer）只读探针 —— 采集「发送控件到底长什么样」，落盘成工件
 *
 * ## 为什么需要它
 *
 * N60：deepseek 发送区的真实 DOM 从未落盘。台账里只留着一句文字描述
 * （`document.querySelectorAll("button")` 命中 0 个 / 紫色箭头是 `div.ds-icon > svg` /
 * 祖先六层哈希类名），**没有任何文件可复核**。而这句话正是「adapter 的 4 条
 * `button[...]` 选择器全是死的」这个结论的唯一依据。
 *
 * 结论可能对，但「记忆」不能当证据：将来有人质疑只能重新上真机；
 * 更糟的是若记错了，`mock-dom-deepseek.html` 里那条 `data-expect-send-button="none"`
 * 会把错误固化，矩阵还一路全绿。
 *
 * ## 采什么（严格按 N60 的修复方案，不多采不少采）
 *
 * ① 输入区容器的 `outerHTML`，连同**祖先 3 层**；
 * ② 整页 `document.querySelectorAll("button").length`，并列出每个 button 的
 *    tag / aria-label / data-testid / role / class（用来区分「真的一个都没有」与
 *    「有但没标签」）；
 * ③ 输入区**右侧 80px 内**的元素概况：tag / class / aria / role / 是否含 svg /
 *    outerHTML 片段 —— 那个紫色箭头应当落在这里。
 *
 * ## 硬红线
 *
 * **只读**：不输入、不发消息、不点任何控件、不改站点数据、不导入 Pack。
 * 打开页面 → 等渲染 → 采一次 → 关掉。可以安全地对已登录会话反复跑。
 *
 * ## 用法
 *
 *   SITE=deepseek node tests/real-machine/composer-probe.mjs
 *   SITE=deepseek OUT=.../evidence/deepseek-composer-2026-11-19.json WAIT=8000 \
 *     node tests/real-machine/composer-probe.mjs
 *
 * 环境变量：
 *   SITE     平台 id（取自 tests/platforms.mjs），或直接用 URL= 指定页面
 *   URL      覆盖页面地址（新平台未登记时用）
 *   OUT      输出 JSON（默认 evidence/composer-probe-<date>.<site>.json）
 *   PROFILE  持久 profile（默认与 l2-platform-auto.mjs 一致）
 *   WAIT     页面加载后等待毫秒（默认 6000，等输入区渲染完）
 *   BAND     右侧带宽像素（默认 80）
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
const SITE = process.env.SITE || "deepseek";
const WAIT = Number(process.env.WAIT || 6000);
const BAND = Number(process.env.BAND || 80);

const COMPOSER =
  'textarea, div[contenteditable="true"], div[data-slate-editor="true"], [role="textbox"]';

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

function resolveTarget() {
  if (process.env.URL) return { id: SITE, url: process.env.URL };
  const spec = getPlatform(SITE);
  if (!spec) throw new Error(`平台未登记: ${SITE}（可用 URL= 直连）`);
  return { id: spec.id, url: spec.url };
}

/** 在页面里采一次。纯读取，不派发任何事件。 */
function collect({ composerSel, band }) {
  const clip = (s, n) => (s && s.length > n ? `${s.slice(0, n)}…[截断,原长 ${s.length}]` : s || "");
  const describe = (el) => ({
    tag: el.tagName.toLowerCase(),
    cls: String(el.className || "").slice(0, 160),
    id: el.id || "",
    role: el.getAttribute("role") || "",
    aria: el.getAttribute("aria-label") || "",
    testid: el.getAttribute("data-testid") || "",
    type: el.getAttribute("type") || "",
  });

  const comps = [...document.querySelectorAll(composerSel)].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 50 && r.height > 10;
  });
  const composer = comps[0] || null;

  const result = {
    url: location.href,
    title: document.title,
    composerFound: Boolean(composer),
    composerCount: comps.length,
    composer: null,
    ancestors: [],
    buttons: { total: 0, items: [] },
    rightBand: [],
  };

  if (!composer) return result;

  const cr = composer.getBoundingClientRect();
  result.composer = {
    ...describe(composer),
    rect: { x: Math.round(cr.x), y: Math.round(cr.y), w: Math.round(cr.width), h: Math.round(cr.height) },
    placeholder: composer.getAttribute("placeholder") || "",
    outerHTML: clip(composer.outerHTML, 4000),
  };

  let node = composer.parentElement;
  for (let i = 0; i < 3 && node; i += 1) {
    const r = node.getBoundingClientRect();
    result.ancestors.push({
      level: i + 1,
      ...describe(node),
      childCount: node.children.length,
      rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      outerHTML: clip(node.outerHTML, 4000),
    });
    node = node.parentElement;
  }

  const btns = [...document.querySelectorAll("button")];
  result.buttons = {
    total: btns.length,
    items: btns.slice(0, 40).map((b) => {
      const r = b.getBoundingClientRect();
      return {
        ...describe(b),
        text: (b.innerText || "").replace(/\s+/g, " ").trim().slice(0, 40),
        visible: r.width > 0 && r.height > 0 && getComputedStyle(b).display !== "none",
        rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      };
    }),
  };

  // 输入行内的全部可见元素（最内层），带相对输入区的横向位置百分比。
  //
  // 第一版只采「输入区右侧 80px 内」，结果 0 个——因为 deepseek 的 textarea 是
  // 全宽（774px，右边界 x=1238），箭头**压在这条 textarea 内部的最右端**，
  // 不在它外面。按「右侧」去找永远找不到。改为按输入行（L2 祖先）整块枚举，
  // 用 relRightPct 标出谁贴着右边缘。
  const row = composer.parentElement?.parentElement || composer.parentElement;
  if (row) {
    const cands = [...row.querySelectorAll("div,button,span,svg,img,a,i")]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width >= 8 && r.height >= 8;
      });
    const inner = cands.filter((el) => !cands.some((o) => o !== el && el.contains(o)));
    result.inputRow = {
      tag: row.tagName.toLowerCase(),
      cls: String(row.className || "").slice(0, 160),
      childCount: row.children.length,
      items: inner.slice(0, 40).map((el) => {
        const r = el.getBoundingClientRect();
        const p = el.parentElement;
        const gp = p?.parentElement;
        return {
          ...describe(el),
          hasSvgChild: Boolean(el.querySelector("svg")),
          isSvg: el.tagName.toLowerCase() === "svg",
          rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
          // relRightPct：**距输入框右边缘**的距离占输入框宽度的百分比。
          // ⚠️ 数值越大越靠**左**（左端控件 ≈95-100%，贴右边缘的发送按钮 ≈5-6%）。
          //    第一版据此判方向时看反过，故在此写明。
          relRightPct: Math.round(((cr.right - r.left) / cr.width) * 100),
          // 装饰层往往只有一句 class（`<div class="ds-button__background">`），
          // 真正的语义（role / aria-label / disabled）挂在父级上，必须一并采，
          // 否则「两个一模一样的 div」无法区分谁是发送。
          parent: p ? { ...describe(p), html: clip(p.outerHTML, 700) } : null,
          grandparent: gp ? { ...describe(gp), html: clip(gp.outerHTML, 700) } : null,
          outerHTML: clip(el.outerHTML, 500),
        };
      }),
    };
  }

  // 输入区右侧 band 像素内、且纵向与输入区有交集的元素（保留：用于「箭头在框外」的站）。
  // 取「最内层」：元素的祖先也在带内时只留最内层，否则一个 svg 会被六层祖先淹没。
  const all = [...document.querySelectorAll("div,button,span,svg,img,a")];
  const inBand = all.filter((el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const rightOfComposer = r.left >= cr.right - 4;
    const withinBand = r.left <= cr.right + band;
    const overlapsY = r.top < cr.bottom && r.bottom > cr.top;
    return rightOfComposer && withinBand && overlapsY;
  });
  const innermost = inBand.filter((el) => !inBand.some((o) => o !== el && el.contains(o)));
  result.rightBand = innermost.slice(0, 25).map((el) => {
    const r = el.getBoundingClientRect();
    return {
      ...describe(el),
      hasSvgChild: Boolean(el.querySelector("svg")),
      isSvg: el.tagName.toLowerCase() === "svg",
      rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      outerHTML: clip(el.outerHTML, 800),
    };
  });

  return result;
}

async function main() {
  // 冻结闸门：必须在启动浏览器之前（2026-11-20）
  guardPlatforms({ platform: SITE });

  const target = resolveTarget();
  log(`${target.id} → ${target.url}`);

  const context = await launchGuardedContext(chromium, PROFILE, {
    headless: false,
    viewport: null,
    args: ["--no-first-run", "--no-default-browser-check"],
  });
  const page = await context.newPage();

  await page.goto(target.url, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForSelector(COMPOSER, { timeout: 20000 }).catch(() => {
    log("⚠️ 20 秒内未见输入区，仍尝试采集（结果里 composerFound=false）");
  });
  await page.waitForTimeout(WAIT);

  const state = await probeLogin(page);
  const verdict = verdictOf(state);
  log(`登录判据: loggedIn=${verdict.loggedIn} — ${verdict.why}`);

  const data = await page.evaluate(collect, { composerSel: COMPOSER, band: BAND });

  const shot = `${EVIDENCE_DIR}/composer-probe-${TODAY}.${target.id}.png`;
  mkdirSync(dirname(shot), { recursive: true });
  await page.screenshot({ path: shot }).catch(() => {});

  const payload = {
    generatedAt: new Date().toISOString(),
    mode: "composer-probe",
    site: target.id,
    targetUrl: target.url,
    profile: PROFILE,
    bandPx: BAND,
    readOnly:
      "只读采集：未输入文字、未发送消息、未点击任何控件、未修改站点数据。",
    login: {
      loggedIn: verdict.loggedIn,
      why: verdict.why,
      accountUnverified: verdict.accountUnverified ?? null,
      hints: state.hints || [],
    },
    ...data,
    screenshot: shot,
  };

  const outPath =
    process.env.OUT || `${EVIDENCE_DIR}/composer-probe-${TODAY}.${target.id}.json`;
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(payload, null, 2));

  log("composerFound =", data.composerFound, "| composerCount =", data.composerCount);
  log("整页 button 总数 =", data.buttons.total);
  log("右侧带内元素 =", data.rightBand.length, "个");
  if (data.composer) log("输入区 tag/class =", data.composer.tag, "/", data.composer.cls.slice(0, 60));
  log("已写:", outPath);
  log("DONE");

  await context.close().catch(() => {});
}

isMain && main().catch((e) => {
  console.error("FAIL:", e.message);
  process.exit(1);
});
