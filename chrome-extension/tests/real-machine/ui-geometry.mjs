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
 *   `--gate` 门禁模式：证据写进 `.runtime/`（gitignored），不碰版本库里的取证文件
 *
 * ## 为什么有 `--gate`（与 `ax-tree-audit.mjs` 同一套理由）
 *
 * 2026-11-24 起本脚本进 `test:all`。每跑一次 `generated_at` 都会变，若门禁也写
 * `collaboration/results/.../evidence/GEOMETRY-<date>.json`，**每次跑门禁都会弄脏
 * 工作区**。判据完全相同，只差落盘位置。
 *
 * ## 它和 `ax-tree-audit.mjs` 有没有重叠（2026-11-24 核实）
 *
 * **没有，一条都不重叠。** 我一度以为「几何的一部分已经在 `gate:ax` 里」，
 * 实测两边判据清单后否定：`ax-tree-audit` 只出 X1–X10（无障碍名、标题层级、
 * live region、焦点、键盘可达性），它那两处 `getBoundingClientRect` 是用来判
 * 「X9 有没有可聚焦后代」，不是尺寸断言；而本脚本 **0 处** 读 AX 树 / aria。
 * ⇒ 尺寸一致性与 AX 语义是两套互不相干的判据，各自都需要独立门禁。
 *
 * 退出码：0 = 尺子自检通过且无违规；1 = 有违规或尺子坏了。
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";

import { launchGuardedContext } from "./profile-lock.mjs";
import { assertCandidatesAllowed } from "./platform-freeze.mjs";
import { API_STUB_BASE, stubStyleApi } from "./style-api-stub.mjs";

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const EXT_DIR = resolve(REPO_ROOT, "chrome-extension/dist");
const PROFILE = "/tmp/ai-collab-geometry-profile";
const TODAY = new Date().toISOString().slice(0, 10);

/** 门禁模式：证据落 `.runtime/`，不弄脏版本库里的取证文件。见文件头说明。 */
const GATE_MODE = process.argv.includes("--gate");
const OUT = GATE_MODE
  ? resolve(REPO_ROOT, `chrome-extension/.runtime/geometry-gate-${TODAY}.json`)
  : resolve(REPO_ROOT, `collaboration/results/real-machine-runs/evidence/GEOMETRY-${TODAY}.json`);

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
      {
        // N107 补的状态：分支为空时 `.branch-config` 里的输入框根本不渲染，
        // 最差的那一处（嵌套容器底上的控件边框）就永远量不到。
        label: "编辑表单+1分支",
        open: async (p) => {
          await p.locator("#packList .edit-btn").first().click();
          await p.waitForTimeout(400);
          // ⚠️ `.add-branch-btn` 是共用样式类：「添加步骤」按钮（#addStepBtn）也带着它，
          // 且排在 DOM 前面 —— 只用类名会点到「添加步骤」，分支永远加不出来。
          const add = p.locator(".add-branch-btn[data-add-branch]").first();
          if ((await add.count()) === 0) throw new Error("找不到「添加分支」——N107 的最差场景会漏测");
          await add.click();
          await p.waitForTimeout(400);
          const rows = await p.locator(".branch-row").count();
          if (rows === 0) throw new Error("点了「添加分支」但没有 .branch-row —— 状态没生效");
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
          if ((await card.count()) === 0) {
            // 报错必须指向真原因。历史上这句只写「没有 .style-card」，
            // 而真因是外部后端没起（见 main 里的 page.route 注释）。
            throw new Error(
              "style-editor 没有 .style-card —— 两种可能，先分清再动手：\n" +
                `  ① 页面结构变了（卡片不再是 .style-card）；\n` +
                `  ② 门禁伪造的 ${API_STUB_BASE}/api/soul/styles 没被页面用上` +
                "（比如 API 路径改了）⇒ 页面显示「无法连接后端服务」。\n" +
                "  ⚠️ 别直接放宽这条断言：它红的时候多半是尺子坏了，不是页面坏了。",
            );
          }
          await card.click();
          await p.waitForTimeout(400);
        },
      },
    ],
  },
];

/**
 * 关于「铺满父容器的命中区」判据（N112 引出）。
 *
 * 由来：N112 把 style-card 的整卡点击换成 `<button class="style-card-open">`
 * （`position:absolute; inset:0`），高度自然等于卡片高度（实测 155px）。
 * 高度档位 28/32/38 管的是**有自己设计高度的单行控件**；一个铺满卡片的
 * 命中区没有独立高度可言，被量成「按钮太高」是尺子用错了对象。
 *
 * 判据写在 collect() 内部（必须自包含：page.evaluate 会把函数序列化到页面里跑，
 * 模块级闭包在那里不存在）。排除必须窄 —— 只认「绝对定位 + 四边与父容器
 * 对齐（±2px）」，普通的大按钮照样会被量出来。
 * 窄不窄不靠注释保证：.runtime/overlay-gauge-proof.mjs 用合成页面钉了正反两面。
 */

/** 页面内采集。 */
function collect() {
  const round = (n) => Math.round(n);
  const TOL = 2; // 「与外框对齐」的允许误差（px）

  /** 绝对定位且四边与 offsetParent 对齐 ⇒ 命中区，不是有设计高度的控件。 */
  const isOverlay = (el, r, s) => {
    if (s.position !== "absolute" && s.position !== "fixed") return false;
    const parent = el.offsetParent;
    if (!parent) return false;
    const p = parent.getBoundingClientRect();
    return (
      Math.abs(r.x - p.x) <= TOL &&
      Math.abs(r.y - p.y) <= TOL &&
      Math.abs(r.width - p.width) <= TOL &&
      Math.abs(r.height - p.height) <= TOL
    );
  };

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
      // 铺满父容器的「命中区按钮」（N112 的 style-card 整卡按钮）：绝对定位，
      // 且四边与 offsetParent 对齐。它没有自己的设计高度 —— 高度由卡片内容撑出，
      // 不属于「单行控件高度档位」约束的对象。见 judge() 里的用法。
      overlay: isOverlay(el, r, s),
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

  // N107：表单控件的「边界」够不够看得见，只有运行时才知道 ——
  // 同一个边框色，落在 --pp-bg / --pp-surface / 嵌套容器上对比度完全不同。
  const parseRgb = (s) => {
    const m = /rgba?\(([^)]+)\)/.exec(s || "");
    if (!m) return null;
    const p = m[1].split(/[,\s/]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  /** 往上找第一个「不透明」的祖先背景 —— 边框实际贴在它上面。 */
  const bgBehind = (el) => {
    let n = el.parentElement;
    while (n) {
      const s = getComputedStyle(n);
      const c = parseRgb(s.backgroundColor);
      if (c && c.a > 0.99) return s.backgroundColor;
      n = n.parentElement;
    }
    return getComputedStyle(document.body).backgroundColor;
  };

  const fields = [...document.querySelectorAll('input[type="text"], input[type="number"], input[type="url"], textarea, select')]
    .filter((el) => el.getBoundingClientRect().width > 0)
    .map((el) => {
      const s = getComputedStyle(el);
      return {
        id: el.id || el.className,
        border: s.borderTopColor,
        fill: s.backgroundColor,
        behind: bgBehind(el),
        width: s.borderTopWidth,
        style: s.borderTopStyle,
      };
    });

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
    fields,
    buttonRows: rows(buttons),
    controlRows: rows(controls),
    // N163①：列表「操作列」成不成列。
    //
    // 为什么这条必须放在运行时：错位不是某条 CSS 写错了，而是
    // `.pack-info{flex:1}` + `.pack-actions` 自适应宽度**共同**的结果 ——
    // 任何一条单独看都合理，只有真布局量出来的 x 坐标能证明它们错开了。
    // 判据只认「所有 .edit-btn 的 x 是否只有 1 种值」：同一个功能的按钮必须同一列。
    actionColumns: (() => {
      const edits = [...document.querySelectorAll(".edit-btn")].filter(
        (el) => el.getBoundingClientRect().width > 0,
      );
      if (edits.length === 0) return { count: 0, lefts: [], spread: 0 };
      const lefts = edits.map((el) => round(el.getBoundingClientRect().x));
      return { count: edits.length, lefts, spread: Math.max(...lefts) - Math.min(...lefts) };
    })(),
    docHeight: document.documentElement.scrollHeight,
    overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
  };
}

/* ── WCAG 1.4.11 非文本对比 ─────────────────────────────────────────── */

function parseCssRgb(text) {
  const m = /rgba?\(([^)]+)\)/.exec(text || "");
  if (!m) return null;
  const p = m[1].split(/[,\s/]+/).filter(Boolean).map(Number);
  return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
}

function relLuminance({ r, g, b }) {
  const f = (v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrastRatio(a, b) {
  const [hi, lo] = [relLuminance(a), relLuminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** 控件边界是否可辨：边框或填充，任一对「背后的底色」达到 3:1 即可。
 *  这也是 WCAG 1.4.11 的口径 —— 要的是「能看出控件的边界」，
 *  不是「边框本身必须 3:1」。 */
function boundaryContrast(field) {
  const behind = parseCssRgb(field.behind);
  if (!behind) return null;
  const border = parseCssRgb(field.border);
  const fill = parseCssRgb(field.fill);
  const cands = [];
  if (border && border.a > 0.5) cands.push(contrastRatio(border, behind));
  if (fill && fill.a > 0.99) cands.push(contrastRatio(fill, behind));
  return cands.length ? Math.max(...cands) : null;
}

function judge(pageName, data) {
  const v = [];
  const px = (s) => Number(String(s).replace("px", ""));

  for (const b of data.buttons) {
    // 铺满卡片/容器的命中区按钮（N112 的 .style-card-open）没有自己的设计高度，
    // 高度由内容撑出，不属于高度档位的约束对象。见上方 OVERLAY 注释。
    if (b.overlay) continue;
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

  // N163①：列表「操作列」必须成列。
  //
  // ⚠️ 别把这条改成「允许 1 种以上 x」来放行 —— 它红的时候是真的有个按钮掉队了。
  //    真出现两列（比如以后真有卡只有「删除」），应该是那条卡片自己有问题，
  //    而不是这个判据太严。
  const ac = data.actionColumns;
  if (ac && ac.count > 1 && ac.spread > 0) {
    v.push(
      `${pageName}: 列表「编辑」没成列，左右差 ${ac.spread}px（left=${ac.lefts.join("/")}）\n` +
        `      成因：.pack-actions 宽度随按钮数自适应 ⇒ 只有「编辑」的卡与「编辑+删除」的卡\n` +
        `      错开一个删除按钮的宽度。修法在 pack-editor.js：先 append 删除、再 append 编辑。`,
    );
  }

  // N107：控件边界必须看得见（WCAG 1.4.11 要求 3:1）
  for (const f of data.fields || []) {
    const ratio = boundaryContrast(f);
    if (ratio === null) continue; // 无色信息（如 UA 默认边框），不假装判过
    if (ratio < 3) {
      v.push(
        `${pageName}: 控件 #${f.id} 边界只有 ${ratio.toFixed(2)}:1（边框 ${f.border} / 填充 ${f.fill} / 底 ${f.behind}）`,
      );
    }
  }
  return v;
}

/* ── 尺子自检 ─────────────────────────────────────────────────────────── */

/**
 * 合成页面：一张卡片里放「铺满卡片的命中区按钮」，旁边放一个同高的普通大按钮。
 * 前者不该被量成「按钮太高」，后者必须被量出来 —— 两条都在自检里断言。
 */
const SELF_CHECK_HTML = `<!doctype html><meta charset="utf-8"><style>
  body { margin: 0; font: 14px/1.4 sans-serif }
  .probe-card { position: relative; width: 240px; height: 155px; background: #eee }
  .probe-open { position: absolute; inset: 0; border: 0; padding: 0; background: transparent }
  .probe-plain { width: 240px; height: 155px; display: block; margin-top: 8px }
</style>
<div class="probe-card"><button id="overlay-btn" class="probe-open"></button></div>
<button id="plain-btn" class="probe-plain">普通大按钮</button>`;

/**
 * 为什么自检要跑在真浏览器里而不是单测：jsdom 不做布局，`getBoundingClientRect`
 * 全是 0，高度档位这条判据在单测里根本跑不起来。只有真布局引擎能验它。
 *
 * 为什么自检要放进门禁本身：如果只在一次性脚本里验过，「排除」后来被谁放宽成
 * 万能豁免了，没有任何东西会叫。放在这里 ⇒ 每次跑 geometry 都证明一次尺子还窄。
 *
 * @returns {Promise<string[]>} 问题清单（空 = 尺子正常）
 */
async function gaugeSelfCheck(page) {
  await page.goto(
    `data:text/html;charset=utf-8,${encodeURIComponent(SELF_CHECK_HTML)}`,
    { waitUntil: "domcontentloaded" },
  );
  const data = await page.evaluate(collect);
  const bad = judge("selfcheck", data);
  const overlay = data.buttons.find((b) => b.id === "overlay-btn");
  const plain = data.buttons.find((b) => b.id === "plain-btn");
  const problems = [];

  if (!overlay) problems.push("合成页没采到铺满按钮 —— 自检没真正跑起来");
  else if (!overlay.overlay) {
    problems.push("铺满父容器的按钮没被标记 overlay（排除失效 ⇒ style-editor 会一直误报「按钮太高」）");
  }

  if (!plain) problems.push("合成页没采到普通大按钮");
  else if (plain.overlay) {
    problems.push("普通 155px 大按钮被误标成 overlay（排除被放宽 ⇒ 真·高按钮问题会被放过）");
  }

  const flaggedPlain = bad.filter((v) => v.includes("plain-btn"));
  if (flaggedPlain.length !== 1) {
    problems.push(`普通 155px 按钮应报 1 条高度违规，实报 ${flaggedPlain.length} 条`);
  }
  const flaggedOverlay = bad.filter((v) => v.includes("overlay-btn"));
  if (flaggedOverlay.length !== 0) {
    problems.push(`铺满按钮不该报高度违规，实报 ${flaggedOverlay.length} 条`);
  }
  return problems;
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

    // style-editor 是四页里唯一要外部后端的页（详见 style-api-stub.mjs）。
    // 后端不在时它渲染成「无法连接后端服务」⇒ 没有卡片 ⇒ 表单态无从测量。
    await stubStyleApi(page);

    // 先证明尺子本身还准，再拿它量产品。尺子坏了要单独说，
    // 不能混进「产品违规」里让人以为页面真有 8 个毛病。
    const gaugeProblems = await gaugeSelfCheck(page);
    if (gaugeProblems.length) {
      console.error("门禁自检失败（尺子坏了，下面的产品结论不可信）：");
      for (const p of gaugeProblems) console.error(`  - ${p}`);
    }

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
          fields: (data.fields || []).length,
          minBoundaryContrast: (() => {
            const rs = (data.fields || []).map(boundaryContrast).filter((r) => r !== null);
            return rs.length ? Number(Math.min(...rs).toFixed(2)) : null;
          })(),
          docHeight: data.docHeight,
          // N163①：「编辑」成列这条必须**留证据**。
          // 只记 violations 不够 —— 判据是 `count > 1 && spread > 0`，
          // 万一哪天 count 变成 0（页面改了类名 / 列表空了），断言会静默空转，
          // 而报告里仍然是「PASS」。把 count 和 lefts 落盘，事后能看出它是不是真的量过。
          actionColumns: data.actionColumns || null,
          violations: bad,
        });
      }
    }

    const report = {
      generated_at: new Date().toISOString(),
      mode: GATE_MODE ? "ui-geometry-gate" : "ui-geometry",
      gate: GATE_MODE,
      tool: "ui-geometry",
      chrome_version: chromeVersion,
      extension_id: extId,
      allow: {
        buttonHeight: [...ALLOW.buttonHeight],
        fieldHeight: [...ALLOW.fieldHeight],
        cardPadding: [...ALLOW.cardPadding],
      },
      pages: reports,
      gauge_self_check: { ok: gaugeProblems.length === 0, problems: gaugeProblems },
      violation_count: violations.length,
      verdict: gaugeProblems.length === 0 && violations.length === 0 ? "PASS" : "FAIL",
    };

    mkdirSync(resolve(OUT, ".."), { recursive: true });
    writeFileSync(OUT, `${JSON.stringify(report, null, 2)}\n`);

    if (process.argv.includes("--json")) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`ui-geometry · Chrome ${chromeVersion}`);
      for (const r of reports) {
        // 「编辑列」只在真的量到 .edit-btn 时显示：没有就是没有，不印「0 个」冒充检查过。
        const cols =
          r.actionColumns && r.actionColumns.count > 0
            ? `  编辑列 ${r.actionColumns.count}个/偏移${r.actionColumns.spread}px`
            : "";
        console.log(
          `${r.page.padEnd(28)} 按钮 ${r.buttonHeights.join("/") || "-"}` +
            `  控件 ${r.controlHeights.join("/") || "-"}` +
            `  卡片内边距 ${r.cardPaddings.join("/") || "-"}` +
            `  边框最低 ${r.minBoundaryContrast === null ? "-" : `${r.minBoundaryContrast}:1`}` +
            cols +
            `  ${r.violations.length === 0 ? "OK" : `${r.violations.length} 条`}`,
        );
      }
      if (violations.length) {
        console.log("\n违规：");
        for (const v of violations) console.log(`  ${v}`);
      }
      console.log(`\n结论：${report.verdict}（${violations.length} 条）`);
      if (gaugeProblems.length === 0) {
        console.log("尺子自检：通过（铺满命中区不误报 · 普通高按钮仍被拦）");
      } else {
        console.log(`尺子自检：失败（${gaugeProblems.length} 条）—— 上面的产品结论不可信`);
      }
      console.log(`证据：${OUT}`);
    }

    process.exitCode = report.verdict === "PASS" ? 0 : 1;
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
