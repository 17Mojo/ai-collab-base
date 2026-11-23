/**
 * 四页「控件几何」运行时体检（N105）
 *
 * ## 为什么需要它
 *
 * `tests/theme-tokens.test.mjs` 里那几条几何规则守的是**源码**（间距值在不在
 * 4px 网格上、按钮有没有写死 height）。但源码正确不等于渲染正确 —— 实测踩到：
 * `.field-input { height: 32px }` 写对了，可同一行里的 `<input>` 被
 * `input[type="text"]`（0-1-1）压过去仍是 36px，于是同一网格行里
 * `select 32 / input 36`，差 4px。**静态规则看不出这个**，它只看见「你用了 token」。
 *
 * 本脚本在真浏览器里量：
 *   1. 按钮高度只允许落在两档（28 紧凑 / 38 常规 / 32 与字段同行的行内按钮）；
 *   2. 同一行并排的控件必须同高（放宽 1px 抗亚像素）；
 *   3. 卡片内边距只取三档（12 / 16 / 20）；
 *   4. 单行表单控件只取两档（36 / 32）。
 *
 * ## 边界
 *
 * - 只量**打开后可见**的控件：两个编辑器的表单需要先点开（脚本会点）。
 * - 不判「好不好看」，只判「一不一致」。审美不进断言。
 * - 要起真浏览器 ⇒ 不进 `npm test`，用 `npm run audit:geometry` 手动跑。
 *
 * 用法：
 *   node build.js && node tests/real-machine/ui-geometry.mjs [--json]
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";

import { launchGuardedContext } from "./profile-lock.mjs";
import { assertCandidatesAllowed } from "./platform-freeze.mjs";

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const EXT_DIR = resolve(REPO_ROOT, "chrome-extension/dist");
const PROFILE = "/tmp/ai-collab-geometry-profile";
const TODAY = new Date().toISOString().slice(0, 10);
const OUT = resolve(
  REPO_ROOT,
  `collaboration/results/real-machine-runs/evidence/GEOMETRY-${TODAY}.json`,
);

/** 允许的档位。改这些数字前先想清楚「为什么要多一档」。 */
const ALLOW = {
  buttonHeight: new Set([28, 32, 38]),
  fieldHeight: new Set([32, 36]),
  cardPadding: new Set([0, 12, 16, 20]), // 0 = 容器自己不设内边距
};
const SAME_ROW_TOLERANCE = 1; // 亚像素

const PAGES = [
  { name: "popup.html", width: 340, states: [{ label: "默认", open: null }] },
  { name: "settings.html", width: 620, states: [{ label: "默认", open: null }] },
  {
    // 两个编辑器要分两个状态量：进入编辑态时 pack-editor 会把列表
    // `display: none`（实测踩到：只在编辑态量，列表卡完全测不到，
    // 于是给 .pack-card 注入 10px 也照样 PASS —— 门禁是绿的，因为它没看）。
    name: "pack-editor.html",
    width: 620,
    states: [
      { label: "列表", open: null },
      {
        label: "编辑表单",
        open: async (p) => {
          const btn = p.locator("#packList .edit-btn").first();
          if ((await btn.count()) === 0) throw new Error("pack-editor 没有可点的「编辑」——体检会漏掉表单");
          await btn.click();
          await p.waitForTimeout(400);
        },
      },
    ],
  },
  {
    name: "style-editor.html",
    width: 440,
    states: [
      { label: "列表", open: null },
      {
        label: "编辑表单",
        open: async (p) => {
          const card = p.locator(".style-card").first();
          if ((await card.count()) === 0) throw new Error("style-editor 没有 .style-card ——体检会漏掉表单");
          await card.click();
          await p.waitForTimeout(400);
        },
      },
    ],
  },
];

/** 页面内采集。 */
function collect() {
  const round = (n) => Math.round(n);
  const box = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return {
      tag: el.tagName.toLowerCase(),
      type: el.type || "",
      id: el.id || "",
      cls: typeof el.className === "string" ? el.className : "",
      x: round(r.x),
      y: round(r.y),
      w: round(r.width),
      h: round(r.height),
      padTop: s.paddingTop,
      padBottom: s.paddingBottom,
      padLeft: s.paddingLeft,
      visible: r.width > 0 && r.height > 0,
    };
  };
  const buttons = [...document.querySelectorAll("button")]
    .map(box)
    .filter((b) => b.visible);
  const controls = [...document.querySelectorAll("input:not([type=hidden]), select, textarea")]
    .map(box)
    .filter((b) => b.visible);
  const cards = [...document.querySelectorAll(".panel, .pack-card, .style-card, .editor-panel, .import-export-section, .branch-item, .step-item")]
    .map(box)
    .filter((b) => b.visible && b.w > 40);

  // 同一行的判定：y 差 ≤ 2px 且不重叠横向
  const rows = (items) => {
    const groups = [];
    for (const it of [...items].sort((a, b) => a.y - b.y || a.x - b.x)) {
      const g = groups.find((grp) => Math.abs(grp[0].y - it.y) <= 2);
      if (g) g.push(it);
      else groups.push([it]);
    }
    return groups.filter((g) => g.length > 1);
  };

  return {
    buttons,
    controls,
    cards,
    buttonRows: rows(buttons),
    controlRows: rows(controls),
    docHeight: document.documentElement.scrollHeight,
    overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
  };
}

function judge(pageName, data) {
  const v = [];
  const px = (s) => Number(String(s).replace("px", ""));

  for (const b of data.buttons) {
    if (!ALLOW.buttonHeight.has(b.h)) {
      v.push(`${pageName}: 按钮 #${b.id || b.cls} 高度 ${b.h} 不在允许档位 ${[...ALLOW.buttonHeight]}`);
    }
  }
  for (const c of data.controls) {
    if (c.tag === "textarea") continue; // 多行控件按内容撑高
    // 勾选框 / 单选框是 UA 控件（macOS 上 13×13），不参与「单行输入」高度口径 ——
    // 它们的可点面积由外层 <label> 决定，不该被量成「控件太矮」。
    if (c.type === "checkbox" || c.type === "radio") continue;
    if (!ALLOW.fieldHeight.has(c.h)) {
      v.push(`${pageName}: 控件 #${c.id || c.cls} 高度 ${c.h} 不在允许档位 ${[...ALLOW.fieldHeight]}`);
    }
  }
  for (const c of data.cards) {
    const pad = px(c.padTop);
    if (!ALLOW.cardPadding.has(pad)) {
      v.push(`${pageName}: 卡片 .${c.cls.split(" ")[0]} 内边距 ${pad} 不在允许档位 ${[...ALLOW.cardPadding]}`);
    }
    if (px(c.padTop) !== px(c.padBottom) || px(c.padLeft) !== px(c.padTop)) {
      v.push(`${pageName}: 卡片 .${c.cls.split(" ")[0]} 四边内边距不等（${c.padTop}/${c.padLeft}）`);
    }
  }
  for (const row of data.buttonRows) {
    const hs = row.map((r) => r.h);
    if (Math.max(...hs) - Math.min(...hs) > SAME_ROW_TOLERANCE) {
      v.push(
        `${pageName}: 同一行按钮高矮不一 ${row.map((r) => `${r.id || r.cls}(${r.h})`).join(" / ")}`,
      );
    }
  }
  for (const row of data.controlRows) {
    const hs = row
      .filter((r) => r.tag !== "textarea" && r.type !== "checkbox" && r.type !== "radio")
      .map((r) => r.h);
    if (hs.length > 1 && Math.max(...hs) - Math.min(...hs) > SAME_ROW_TOLERANCE) {
      v.push(
        `${pageName}: 同一行控件高矮不一 ${row.map((r) => `${r.id || r.cls}(${r.h})`).join(" / ")}`,
      );
    }
  }
  if (data.overflowX) v.push(`${pageName}: 出现横向溢出`);
  return v;
}

async function main() {
  assertCandidatesAllowed([]); // 本脚本不开任何站点

  const context = await launchGuardedContext(
    chromium,
    PROFILE,
    {
      headless: false,
      viewport: { width: 620, height: 1200 },
      ignoreDefaultArgs: ["--disable-extensions"],
      args: [
        "--enable-unsafe-extension-debugging",
        `--disable-extensions-except=${EXT_DIR}`,
        `--load-extension=${EXT_DIR}`,
        "--no-first-run",
        "--no-default-browser-check",
      ],
    },
    { purpose: "ui-geometry" },
  );

  try {
    const sw = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
    const extId = new URL(sw.url()).host;
    const chromeVersion = context.browser()?.version() ?? "unknown";
    const page = await context.newPage();

    const reports = [];
    const violations = [];
    for (const spec of PAGES) {
      for (const state of spec.states) {
        await page.setViewportSize({ width: spec.width, height: 1200 });
        await page.goto(`chrome-extension://${extId}/${spec.name}`, { waitUntil: "domcontentloaded" });
        await page.waitForTimeout(600);
        if (state.open) await state.open(page);
        const data = await page.evaluate(collect);
        const label = `${spec.name}（${state.label}）`;
        const bad = judge(label, data);
        violations.push(...bad);
        reports.push({
          page: label,
          buttons: data.buttons.length,
          buttonHeights: [...new Set(data.buttons.map((b) => b.h))].sort((a, b) => a - b),
          controls: data.controls.length,
          controlHeights: [...new Set(data.controls.filter((c) => c.tag !== "textarea" && c.type !== "checkbox" && c.type !== "radio").map((c) => c.h))].sort((a, b) => a - b),
          cards: data.cards.length,
          cardPaddings: [...new Set(data.cards.map((c) => Number(String(c.padTop).replace("px", ""))))].sort((a, b) => a - b),
          docHeight: data.docHeight,
          violations: bad,
        });
      }
    }

    const report = {
      generated_at: new Date().toISOString(),
      tool: "ui-geometry",
      chrome_version: chromeVersion,
      extension_id: extId,
      allow: {
        buttonHeight: [...ALLOW.buttonHeight],
        fieldHeight: [...ALLOW.fieldHeight],
        cardPadding: [...ALLOW.cardPadding],
      },
      pages: reports,
      violation_count: violations.length,
      verdict: violations.length === 0 ? "PASS" : "FAIL",
    };

    mkdirSync(resolve(OUT, ".."), { recursive: true });
    writeFileSync(OUT, `${JSON.stringify(report, null, 2)}\n`);

    if (process.argv.includes("--json")) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`ui-geometry · Chrome ${chromeVersion}`);
      for (const r of reports) {
        console.log(
          `${r.page.padEnd(28)} 按钮 ${r.buttonHeights.join("/") || "-"}` +
            `  控件 ${r.controlHeights.join("/") || "-"}` +
            `  卡片内边距 ${r.cardPaddings.join("/") || "-"}` +
            `  ${r.violations.length === 0 ? "OK" : `${r.violations.length} 条`}`,
        );
      }
      if (violations.length) {
        console.log("\n违规：");
        for (const v of violations) console.log(`  ${v}`);
      }
      console.log(`\n结论：${report.verdict}（${violations.length} 条）`);
      console.log(`证据：${OUT}`);
    }

    process.exitCode = violations.length === 0 ? 0 : 1;
  } finally {
    await context.close().catch(() => {});
  }
}

if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

export { judge, ALLOW };
