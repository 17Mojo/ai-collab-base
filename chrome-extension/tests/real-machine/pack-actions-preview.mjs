/**
 * N163 ① 的视觉提案生成器：Pack 列表「操作列」对齐的三种排法对比图。
 *
 * ## 这不是门禁
 *
 * 它不做判定、不进 `npm test`、不给退出码意义。它只做一件事：
 * 把「改前 / 候选改法」并排渲染成图，让**人**看着选。
 * 台账 N163 写死的前提是「先出一版截图给人看再改」—— 这个脚本就是那一版。
 *
 * ## ⚠️ 它不是回归门禁，别拿它当
 *
 * 三版卡片都是**本文件里手写的 HTML 复刻**（结构照 `renderPack()`，但内容是自己拼的），
 * 不是生产代码的输出。改完 `pack-editor.js` 之后它**不会跟着变**：
 * `current` 那版永远是改前的样子，`editSpread` 永远是 68。
 *
 * 它证明的是「提案长什么样」；「生产代码改对了」要靠 `ui-geometry.mjs` 里那条
 * 「同一次渲染里所有 `.edit-btn` 的 left 只有 1 种值」的断言。
 *
 * ## 为什么不用真浏览器加载扩展
 *
 * 对比的是 `.pack-card` / `.pack-actions` 的排布，跟后台消息、storage、
 * 权限全无关。加载真扩展要临时 profile + 注入 fixture，成本全花在无关处，
 * 而且拿不到「同一屏三版并排」这种可以直接比的画面。
 *
 * ⇒ 用真 `theme.css` + **从 `pack-editor.html` 里抠出来的真 `<style>`**
 *   （不是手抄的副本，抄错了对比就没意义），只替换卡片列表的内容。
 *
 * ## 三版是什么
 *
 * | 版本 | 做法 | 代价 |
 * |---|---|---|
 * | current | 现状：`.pack-actions` 宽度自适应 + 贴右 | 「编辑」按钮左右错开约一个删除按钮的宽度 |
 * | a1      | 操作列定宽 + 左对齐 | 单按钮卡右侧留一段空白 |
 * | a2      | 操作列内「编辑」靠右、「删除」在它左边（只改 DOM 顺序）| 危险操作不再最靠右 |
 *
 * 量测一并落盘（`metrics.json`）：每一版里所有「编辑」按钮的 `left`，
 * 以及它们之间的最大偏移 —— 结论用数字说话，不靠「看着差不多」。
 *
 * 用法：
 *   node tests/real-machine/pack-actions-preview.mjs
 *   OUT=<目录> node tests/real-machine/pack-actions-preview.mjs
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";

const HERE = dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = resolve(HERE, "../..");
const PUBLIC = join(EXT_ROOT, "public");

/** 从本文件向上找仓库根：`known_gaps.json` 在根上。找不到就抛，不静默降级。 */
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
  join(repoRoot(), "collaboration/results/real-machine-runs/evidence/n163-pack-actions");

/** 从 pack-editor.html 抠出本页 `<style>` 的内容 —— 要的就是「真样式」。 */
function pageStyle() {
  const html = readFileSync(join(PUBLIC, "pack-editor.html"), "utf8");
  const m = html.match(/<style>([\s\S]*?)<\/style>/);
  if (!m) {
    throw new Error(
      "pack-editor.html 里找不到 <style> —— 页面样式可能被移到别处了。\n" +
        "本脚本刻意不内置一份样式副本（抄的副本会跟真页面漂移，对比图就说谎了）。",
    );
  }
  return m[1];
}

/**
 * 一张卡片。结构与 `pack-editor.js` 的 `renderPack()` 输出一致：
 * `[select][info][actions]`，actions 里默认包只有「编辑」，自定义包「编辑 + 删除」。
 *
 * `variant` 决定按钮组怎么排：a2 换成「删除 + 编辑」，d 给默认包补一个置灰的删除。
 */
function card({ name, desc, badge, isDefault, checked, variant }) {
  const edit = `<button class="edit-btn">编辑</button>`;
  const del = `<button class="delete-btn">删除</button>`;
  // d：默认包也渲染「删除」但置灰 —— 与 N93 勾选框同一口径（存在但 disabled + title 说明原因）
  const delOff = `<button class="delete-btn" disabled title="默认 Pack 不可删除">删除</button>`;
  let actions;
  if (isDefault) {
    actions = edit + (variant === "d" ? delOff : "");
  } else if (variant === "a2") {
    actions = del + edit; // 编辑靠右、危险操作在它左侧
  } else {
    actions = edit + del;
  }
  return `
  <div class="pack-card">
    <input type="checkbox" class="pack-select" ${isDefault ? "disabled" : ""} ${checked ? "checked" : ""}>
    <div class="pack-info">
      <h2>${name}</h2>
      <p>${desc}</p>
      <span class="pack-badge ${isDefault ? "default" : "user"}">${badge}</span>
    </div>
    <div class="pack-actions">${actions}</div>
  </div>`;
}

/** 三张卡：两张默认包（只有编辑）+ 一张自定义包（编辑+删除）。这是真实列表的常见形态。 */
const CARDS = [
  { name: "知识问答", desc: "多平台并发查询 → 共识提取 → 灵魂注入", badge: "默认", isDefault: true },
  {
    name: "文章写作",
    // 刻意比真实描述长一点：单按钮卡在 a1 里会少 68px 文字宽度，
    // 描述短到不换行就看不出这个代价 —— 用真实长度测等于没测。
    // 长度刻意卡在临界：宽文字区（a2）里一行放得下，窄文字区（a1）里放不下。
    // 这就是 a1 唯一的代价，必须有一条样本真的把它照出来，否则「会挤」只是嘴说。
    desc: "收集观点 → 共识整合 → 个性化输出并适配平台",
    badge: "默认",
    isDefault: true,
  },
  {
    name: "AI协作系统介绍文案生成器",
    desc: "生成 AI 协作系统的介绍文案，支持多种风格和平台",
    badge: "自定义",
    isDefault: false,
    checked: true,
  },
];

const VARIANTS = [
  {
    key: "current",
    title: "现状（改前）",
    note: "操作列宽度自适应：两张默认包的「编辑」比自定义包右移了一个删除按钮的宽度",
  },
  {
    key: "a1",
    title: "方案 A1：操作列定宽 + 左对齐",
    note: "「编辑」成一列；单按钮卡右侧留白（留白宽度 = 删除按钮 + 间距）",
  },
  {
    key: "a2",
    title: "方案 A2：「编辑」靠右、「删除」在它左侧",
    note: "零留白、「编辑」成一列；代价是危险操作不再最靠右（只改 DOM 顺序）",
  },
  {
    key: "d",
    title: "方案 D：默认包也画「删除」，置灰",
    note: "结构统一 ⇒ 「编辑」和「删除」各自成列；与 N93 勾选框同一口径（存在但 disabled + title 说明）",
  },
];

function panel(v, actionsMinWidth) {
  const cards = CARDS.map((c) => card({ ...c, variant: v.key })).join("");
  // a1 的定宽值由第一次量测得出（两按钮卡的自然宽度），不在源码里写死 ——
  // 写死就会在按钮 padding 变了以后悄悄失效。
  const override =
    v.key === "a1"
      // 只要 min-width：flex 的 justify-content 默认就是 flex-start，
      // 写上去看着"更明确"，实际上等于没写 —— 提案里少一行没用的代码。
      ? `.pane[data-v="a1"] .pack-actions { min-width: ${actionsMinWidth}px; }`
      : "";
  return `
  <section class="pane" data-v="${v.key}">
    <h3>${v.title}</h3>
    <p class="pane-note">${v.note}</p>
    <div class="pack-list">${cards}</div>
  </section>
  <style>${override}</style>`;
}

function doc(actionsMinWidth) {
  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="UTF-8">
<style>${pageStyle()}</style>
<style>
  /* 沙盘自己的排版：只负责把三版并排摆开，不碰卡片内部任何样式 */
  html, body { background: var(--pp-bg); }
  body { max-width: none !important; padding: 0; margin: 0; }
  .board { display: flex; gap: 24px; padding: 24px; align-items: flex-start; }
  .pane { width: 600px; flex: 0 0 600px; position: relative; }
  /* 对照线：穿过所有「编辑」按钮的左边缘。偏移是 0 的时候它就贴着按钮边框。 */
  .guide { position: absolute; border-left: 1px dashed rgba(255,183,77,.55); pointer-events: none; }
  .guide b { position: absolute; left: 5px; top: 0; font-size: 11px; font-weight: 600;
    color: #ffb74d; background: var(--pp-bg); padding: 0 4px; white-space: nowrap; }
  .pane h3 { font-size: 15px; margin: 0 0 4px; color: var(--pp-text); font-weight: 600; }
  .pane-note { font-size: 12px; color: var(--pp-text-dim); margin: 0 0 12px; line-height: 1.5; min-height: 36px; }
  .pane .pack-list { width: 600px; }
</style>
</head><body><div class="board">${VARIANTS.map((v) => panel(v, actionsMinWidth)).join("")}</div></body></html>`;
}

/** 量一版：所有「编辑」按钮的 left、操作列宽度。 */
async function measure(page, key) {
  return page.evaluate((k) => {
    const pane = document.querySelector(`.pane[data-v="${k}"]`);
    const cards = [...pane.querySelectorAll(".pack-card")];
    return {
      // 只看「编辑」：功能相同的按钮才谈得上「该不该对齐」
      editLefts: cards.map((c) => Math.round(c.querySelector(".edit-btn").getBoundingClientRect().left)),
      actionsWidths: cards.map((c) => Math.round(c.querySelector(".pack-actions").getBoundingClientRect().width)),
      editWidths: cards.map((c) => Math.round(c.querySelector(".edit-btn").getBoundingClientRect().width)),
      cardRight: Math.round(cards[0].getBoundingClientRect().right),
    };
  }, key);
}

const spread = (xs) => Math.max(...xs) - Math.min(...xs);

/** 量所有版本。换一个页面重新摆版式之后必须重新量 —— 位置是布局的结果，不能复用旧数。 */
async function measureAll(page) {
  const out = {};
  for (const v of VARIANTS) out[v.key] = await measure(page, v.key);
  return out;
}

/**
 * 在三版上各画一条竖线，穿过该版所有「编辑」按钮的**最左**那个左边缘。
 *
 * 只画线不够：偏移是 0 的版本上线会刚好贴着按钮边框（看着像没事），
 * 所以线尾挂一行字，把这版的**实际偏移量**写出来 —— 结论由数字说，不靠眼看。
 */
async function drawGuides(page, results) {
  await page.evaluate((res) => {
    for (const [key, v] of Object.entries(res)) {
      const pane = document.querySelector(`.pane[data-v="${key}"]`);
      const list = pane.querySelector(".pack-list");
      const paneRect = pane.getBoundingClientRect();
      const listRect = list.getBoundingClientRect();
      const line = document.createElement("div");
      line.className = "guide";
      line.style.left = `${Math.min(...v.editLefts) - paneRect.left}px`;
      line.style.top = `${listRect.top - paneRect.top}px`;
      line.style.height = `${listRect.height}px`;
      const tag = document.createElement("b");
      const d = Math.max(...v.editLefts) - Math.min(...v.editLefts);
      tag.textContent = d === 0 ? "「编辑」全部对齐 偏移 0px" : `「编辑」最大偏移 ${d}px`;
      line.append(tag);
      pane.append(line);
    }
  }, results);

  // 尺子自检：线画歪了，这张对比图就在替一个不存在的问题作证。
  // 「画上去」和「画准」是两件事，必须量回来。
  const drift = await page.evaluate(
    (keys) =>
      keys.map((k) => {
        const pane = document.querySelector(`.pane[data-v="${k}"]`);
        const lefts = [...pane.querySelectorAll(".edit-btn")].map((b) =>
          b.getBoundingClientRect().left,
        );
        const line = pane.querySelector(".guide").getBoundingClientRect().left;
        return { key: k, drift: Math.round(Math.abs(lefts.reduce((a, b) => Math.min(a, b)) - line)) };
      }),
    Object.keys(results),
  );
  const off = drift.filter((d) => d.drift > 1);
  if (off.length) {
    throw new Error(
      `对照线画歪了：${off.map((d) => `${d.key} 差 ${d.drift}px`).join("，")}\n` +
        "图上的线比实际位置偏一点，肉眼几乎看不出，但结论就是假的。先修 drawGuides。",
    );
  }
}

async function main() {
  mkdirSync(OUT, { recursive: true });

  // 第一遍：用「现状」量出操作列的自然宽度（两按钮卡），供 a1 的 min-width 用。
  const probe = await chromium.launch();
  const p1 = await probe.newPage({ viewport: { width: 1920, height: 900 } });
  await p1.setContent(doc(0));
  await p1.addStyleTag({ path: join(PUBLIC, "theme.css") });
  const base = await measure(p1, "current");
  await probe.close();

  const actionsMinWidth = Math.max(...base.actionsWidths);
  const html = doc(actionsMinWidth);
  writeFileSync(join(OUT, "preview.html"), html);

  const browser = await chromium.launch();
  const results = {};

  // 宽屏：三版并排，一张图看完。deviceScaleFactor 2 —— 按钮高 32px，
  // 1x 下截图里 1px 的边框和 68px 的错位都不好分辨。
  const wide = await browser.newPage({
    viewport: { width: 1920, height: 900 },
    deviceScaleFactor: 2,
  });
  await wide.setContent(html);
  await wide.addStyleTag({ path: join(PUBLIC, "theme.css") });
  for (const v of VARIANTS) results[v.key] = await measure(wide, v.key);
  await wide.screenshot({ path: join(OUT, "compare-1920.png"), fullPage: true });
  await drawGuides(wide, results);
  await wide.screenshot({ path: join(OUT, "compare-1920-guided.png"), fullPage: true });

  // 放大两份卡片：
  //   ① 只有「编辑」的那张（第 1 张）—— a1 的留白、a2 的贴边都体现在这里，
  //      而两按钮卡在三版里长得一模一样，截它看不出任何差异；
  //   ② 带「删除」的那张（第 3 张）—— a2 把顺序反过来了，只有这张能看见。
  for (const v of VARIANTS) {
    for (const [n, label] of [
      [1, "single"],
      [3, "double"],
    ]) {
      const el = await wide.$(`.pane[data-v="${v.key}"] .pack-card:nth-of-type(${n})`);
      if (el) await el.screenshot({ path: join(OUT, `zoom-${label}-${v.key}.png`) });
    }
  }

  // 竖排版：横排要来回扫视才看得出「是不是一列」，竖排三版叠起来正好把这件事摆直。
  // 2x 是为了让 68px 的错位和 1px 边框在缩略图里也留得住。
  const stacked = await browser.newPage({
    viewport: { width: 700, height: 900 },
    deviceScaleFactor: 2,
  });
  await stacked.setContent(html);
  await stacked.addStyleTag({ path: join(PUBLIC, "theme.css") });
  await stacked.addStyleTag({
    // ⚠️ `flex:0 0 600px` 在横排时是宽度、竖排时变成**高度** —— 三版会各占 600px 高。
    //    竖排必须显式改回 `0 0 auto`，否则图会比内容高出一倍多。
    content: `.board{flex-direction:column;gap:32px;padding:20px 24px}
              .pane{flex:0 0 auto} .pane .pack-list{width:600px;flex:0 0 600px}
              .pane h3{font-size:16px} .pane-note{min-height:0;margin-bottom:10px}`,
  });
  await drawGuides(stacked, await measureAll(stacked));
  await stacked.screenshot({ path: join(OUT, "compare-stacked.png"), fullPage: true });

  // 窄屏：a1 的定宽在窄卡片里会不会挤 —— 这是 a1 唯一的风险，必须单独看一眼
  const narrow = await browser.newPage({ viewport: { width: 460, height: 1000 } });
  await narrow.setContent(html);
  await narrow.addStyleTag({ path: join(PUBLIC, "theme.css") });
  await narrow.addStyleTag({
    // 同上：column 方向 flex-basis 是高度，`.pane` 必须写回 auto
    content: `.board{flex-direction:column;padding:16px;gap:20px}
              .pane{flex:0 0 auto} .pane .pack-list{width:420px;flex:0 0 420px}`,
  });
  // 描述被挤成几行，不能靠看图数 —— 直接量高度（行高 × 行数）。
  const narrowMetrics = await narrow.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll(".pane")].map((pane) => [
        pane.dataset.v,
        [...pane.querySelectorAll(".pack-card")].map((c) => {
          const desc = c.querySelector(".pack-info p");
          return {
            descHeight: Math.round(desc.getBoundingClientRect().height),
            // 文字区可用宽度：a1 与 a2/d 的差别全在这一个数上
            infoWidth: Math.round(c.querySelector(".pack-info").getBoundingClientRect().width),
          };
        }),
      ]),
    ),
  );
  await narrow.screenshot({ path: join(OUT, "compare-420.png"), fullPage: true });
  // 第二张卡（临界长度描述）在窄屏下单独放大：a1/d 多一行之后，
  // 卡片高度够不够装下徽章，只有放大才看得清。
  for (const v of VARIANTS) {
    const el = await narrow.$(`.pane[data-v="${v.key}"] .pack-card:nth-of-type(2)`);
    if (el) await el.screenshot({ path: join(OUT, `zoom-420-card2-${v.key}.png`) });
  }

  await browser.close();

  const summary = Object.fromEntries(
    Object.entries(results).map(([k, v]) => [
      k,
      {
        editLefts: v.editLefts,
        editWidths: v.editWidths,
        editSpread: spread(v.editLefts),
        actionsWidths: v.actionsWidths,
        cardRight: v.cardRight,
      },
    ]),
  );
  writeFileSync(
    join(OUT, "metrics.json"),
    JSON.stringify({ actionsMinWidth, variants: summary, narrow420: narrowMetrics }, null, 2) +
      "\n",
  );

  console.log(`产物目录：${OUT}`);
  console.log(`两按钮卡的操作列自然宽度：${actionsMinWidth}px`);
  for (const [k, v] of Object.entries(summary)) {
    console.log(`  ${k.padEnd(8)} 「编辑」left=${v.editLefts.join(",")}  最大偏移=${v.editSpread}px`);
  }
}

/**
 * isMain 守卫（本仓硬性约定）：import 本文件不许起浏览器。
 * `script-side-effect-guard.test.mjs` 会扫这一点 —— 它拦下的不是洁癖，
 * 而是「测试进程被一个 import 拖起 Chromium 然后 SIGTERM」那类事故。
 */
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) await main();
