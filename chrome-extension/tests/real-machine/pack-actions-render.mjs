/**
 * N163 ① 的**真页面**渲染：把真实 `pack-editor.html` + `theme.css` + `pack-editor.js`
 * 跑起来，截图并量测「列表操作列是否成列」。
 *
 * ## 它出生时是「三候选对比图」，现在只渲染现网形态
 *
 * 2026-11-25 决策前，这里同时渲染「现状 / A1 定宽 / A2 换序 / D 补灰删除」四版。
 * 方案 A2 落地后，那三个候选的 patch 全部失去意义 —— 它们都是针对**旧布局**写的
 * （A1 假设「编辑在最左」，A2 是把两个按钮反过来），套到已修的生产代码上只会互相打架：
 * 实测四版全报 68px 偏移。留着它们比删掉更危险，下一个人会以为那是回归。
 *
 * ⇒ 现在它只做一件事：渲染**当前生产代码**的列表，给出可复现的截图 + 「编辑」是否成列的实测。
 *   决策期的三候选对比图仍在 `evidence/n163-pack-actions/`（由 `pack-actions-preview.mjs` 生成，
 *   那个脚本渲染的是手写复刻，代表「当时假设的形态」，不随生产代码变化）。
 *
 * ## 与 `pack-actions-preview.mjs` 的区别（重要）
 *
 * 那个脚本渲染的是**手写 HTML 复刻** —— 结构照 `renderPack()`，但内容是自己拼的。
 * 它能出对比图，却有个躲不掉的毛病：**复刻会跟真页面漂移**，而漂移了的对比图
 * 仍然看得出「对齐了」，只是那已经不是这张卡片了。
 *
 * 本脚本换掉那套：读真的 `pack-editor.html` / `theme.css` / `pack-editor.js`，
 * 把 `<link>` 与 `<script src>` 换成就地内联（所以不需要任何 URL 导航 ——
 * 也就不用碰冻结闸门，这是「启动浏览器 ≠ 打开站点」的同一个区分），
 * 再在页面最前面塞一个假的 `chrome.runtime`，让**生产版的 `loadPacks()` 自己渲染**。
 *
 * 三个候选都只在这个真页面上做最小改动：
 *   A1  注入一条 CSS（`min-width`）
 *   A2  把每张卡的两个按钮换成「删除 + 编辑」
 *   D   给只有「编辑」的卡补一个 `disabled` 的删除
 *
 * ## 它不是门禁
 *
 * 三版都是**运行时注入**，生产代码一行没改。改完之后要变绿的是 `ui-geometry` 里
 * 「同一次渲染里所有 `.edit-btn` 的 left 只有 1 种值」，不是本脚本的输出。
 *
 * 用法：
 *   node tests/real-machine/pack-actions-render.mjs
 *   OUT=<目录> node tests/real-machine/pack-actions-render.mjs
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";

const HERE = dirname(fileURLToPath(import.meta.url));
const PUBLIC = resolve(HERE, "../../public");

function repoRoot() {
  let dir = HERE;
  for (let i = 0; i < 8; i += 1) {
    try {
      readFileSync(join(dir, "known_gaps.json"));
      return dir;
    } catch {
      /* 继续向上 */
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(`找不到 known_gaps.json（已从 ${HERE} 向上找 8 层）`);
}

const OUT =
  process.env.OUT ||
  join(repoRoot(), "collaboration/results/real-machine-runs/evidence/n163-pack-actions/real");

/** 真页面三件套。别改成手抄 —— 手抄的副本会跟真页面漂移，漂了还能"看出对齐"。 */
const HTML = readFileSync(join(PUBLIC, "pack-editor.html"), "utf8");
const CSS = readFileSync(join(PUBLIC, "theme.css"), "utf8");
const JS = readFileSync(join(PUBLIC, "pack-editor.js"), "utf8");

/**
 * 5 个 Pack：3 个默认（只有「编辑」）+ 2 个自定义（「编辑 + 删除」）。
 * 默认包排在前 —— 真实列表就是这个顺序，而对齐问题恰恰只在混排时看得出来。
 */
const PACKS = [
  {
    isDefault: true,
    metadata: {
      pack_id: "knowledge-qa",
      pack_name: "知识问答",
      description: "多平台并发查询 → 共识提取 → 灵魂注入",
    },
  },
  {
    isDefault: true,
    metadata: {
      pack_id: "article-writing",
      pack_name: "文章写作",
      description: "收集观点 → 共识整合 → 个性化输出并适配平台",
    },
  },
  {
    isDefault: true,
    metadata: {
      pack_id: "meeting-notes",
      pack_name: "会议纪要",
      description: "整理录音要点并生成待办与负责人清单",
    },
  },
  {
    isDefault: false,
    metadata: {
      pack_id: "ai-collab-intro",
      pack_name: "AI协作系统介绍文案生成器",
      description: "生成 AI 协作系统的介绍文案，支持多种风格和平台",
    },
  },
  {
    isDefault: false,
    metadata: {
      pack_id: "weekly-report",
      pack_name: "周报汇总",
      description: "按项目归并本周进展，输出给上级的一页纸",
    },
  },
].map((p) => ({ ...p, steps: [{ id: "step-1" }] }));

/**
 * 把真页面拼成一段可直接 `setContent()` 的 HTML。
 *
 * 用函数式替换：`String.replace` 的替换串里 `$&` / `$'` / `$1` 有特殊含义，
 * 而 `pack-editor.js` 里就有 `$` 开头的模板字符串 —— 一旦命中就是静默串味。
 */
function buildDoc(fakeChrome) {
  return HTML.replace('<link rel="stylesheet" href="theme.css">', () => `<style>${CSS}</style>`)
    .replace(
      '<script src="pack-editor.js"></script>',
      () => `<script>${fakeChrome}</script><script>${JS}</script>`,
    )
    .replace(
      "<body",
      () => "<body",
    );
}

const FAKE_CHROME = `window.chrome = { runtime: { lastError: null,
  sendMessage: async (msg) => (msg && msg.type === "GET_ALL_PACKS" ? { packs: ${JSON.stringify(
    PACKS,
  )} } : { success: true }) } };`;

/**
 * 只渲染现网形态。
 *
 * 决策期的三候选 patch 已删除（见文件头）。历史对比图由 `pack-actions-preview.mjs`
 * 生成 —— 那个脚本渲染的是手写复刻，它的价值恰恰在于**不随生产代码变化**，
 * 所以它现在仍能重现「改前三候长长什么样」，而本脚本重现「改完长什么样」。
 */
const VARIANTS = [{ key: "current", title: "当前生产代码", css: "", patch: null }];

async function measure(page) {
  return page.evaluate(() => {
    const cards = [...document.querySelectorAll(".pack-card")];
    const edit = cards.map((c) => c.querySelector(".edit-btn").getBoundingClientRect());
    return {
      editLefts: edit.map((r) => Math.round(r.left)),
      editWidths: edit.map((r) => Math.round(r.width)),
      actionsWidths: cards.map((c) =>
        Math.round(c.querySelector(".pack-actions").getBoundingClientRect().width),
      ),
      cardCount: cards.length,
      descHeights: cards.map((c) =>
        Math.round(c.querySelector(".pack-info p").getBoundingClientRect().height),
      ),
      infoWidths: cards.map((c) =>
        Math.round(c.querySelector(".pack-info").getBoundingClientRect().width),
      ),
      statusText: (document.getElementById("status") || {}).textContent || "",
    };
  });
}

async function render(browser, { viewport, dsf }, variant) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: dsf });
  const css = variant.css;
  await page.setContent(buildDoc(FAKE_CHROME), { waitUntil: "load" });
  if (css) await page.addStyleTag({ content: css });
  if (variant.patch) await page.evaluate(variant.patch);
  // 等生产版 loadPacks() 把卡片画完（它是顶层 await，但 setContent 的 load 事件不保证等它）
  await page.waitForFunction(() => document.querySelectorAll(".pack-card").length > 0, {
    timeout: 5000,
  });
  return { page, css };
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const wide = { viewport: { width: 900, height: 1000 }, dsf: 2 };
  const narrow = { viewport: { width: 460, height: 1100 }, dsf: 2 };

  // 先在真页面上量出「两按钮卡」的操作列自然宽度，供 A1 的 min-width 用。
  const probe = await render(browser, wide, VARIANTS[0]);
  const base = await measure(probe.page);
  await probe.page.close();
  const actionsMinWidth = Math.max(...base.actionsWidths);

  const results = { actionsMinWidth, wide: {}, narrow: {} };

  for (const v of VARIANTS) {
    for (const [name, cfg] of [
      ["wide", wide],
      ["narrow", narrow],
    ]) {
      const { page, css } = await render(browser, cfg, v);
      results[name][v.key] = { title: v.title, css, ...(await measure(page)) };
      await page.screenshot({ path: join(OUT, `${name}-${v.key}.png`), fullPage: true });
      // 列表区单独裁一张：整页图里页头和导入导出区占一大半，看不清按钮
      const list = await page.$("#packList");
      if (list) await list.screenshot({ path: join(OUT, `${name}-${v.key}-list.png`) });
      await page.close();
    }
  }

  await browser.close();

  // 自检：两个尺寸下「编辑」都必须成列。
  //
  // ⚠️ 2026-11-25 之前这里断言的是「current 必须不齐」—— 那时 `current` 渲染的是
  //    尚未修复的生产代码，不齐正是被对比的对象。方案 A2 落地后这个前提反了：
  //    `current` 现在就是已修状态，不齐反而是回归。
  //
  //    判据跟着事实改，不是跟着「让测试变绿」改 —— 改这一行之前先看
  //    `git log -p public/pack-editor.js` 里那次 append 顺序的改动。
  const bad = [];
  for (const name of ["wide", "narrow"]) {
    for (const v of VARIANTS) {
      const r = results[name][v.key];
      if (!r || r.editLefts.length === 0) {
        bad.push(`${name}/${v.key} 没渲染出卡片`);
        continue;
      }
      const d = Math.max(...r.editLefts) - Math.min(...r.editLefts);
      if (d !== 0) bad.push(`${name}/${v.key} 的「编辑」仍偏移 ${d}px`);
    }
  }
  if (bad.length) throw new Error("渲染结果自检未过：\n  " + bad.join("\n  "));

  writeFileSync(join(OUT, "metrics.json"), JSON.stringify(results, null, 2) + "\n");
  console.log(`产物：${OUT}`);
  console.log(`真页面里两按钮卡的操作列自然宽度：${actionsMinWidth}px`);
  for (const name of ["wide", "narrow"]) {
    for (const v of VARIANTS) {
      const r = results[name][v.key];
      const d = Math.max(...r.editLefts) - Math.min(...r.editLefts);
      console.log(
        `  ${name.padEnd(6)} ${v.key.padEnd(8)} 卡片 ${r.cardCount}  编辑 left=${r.editLefts.join(",")}  偏移 ${d}px`,
      );
    }
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) await main();
