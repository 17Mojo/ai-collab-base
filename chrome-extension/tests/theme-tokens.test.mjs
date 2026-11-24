/**
 * 统一主题的护栏（台账 N102）
 *
 * 视觉一致性靠人眼守不住 —— 这次就是四份 CSS 各自演化，长出 9 种按钮底色、
 * 3 种「危险红」、1 个白底页和 2.78:1 的对比度。所以把它变成门禁：
 *
 *   1. **单一来源**：四个页面都引 `theme.css`，页面自己的样式里不许再写颜色。
 *   2. **token 不许拼错**：`var(--pp-linee)` 这种笔误不会报错，只会静默渲染成
 *      透明/默认色 —— 所以页面里引用的每个 token 必须在 `:root` 里有定义。
 *   3. **对比度不许退化**：主操作填充色、危险色、正文色的 WCAG 对比度直接从
 *      token 算，调色时想「差不多就行」会立刻变红。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = resolve(HERE, "..");
const PUBLIC = join(EXT_ROOT, "public");

const PAGES = ["popup.html", "settings.html", "pack-editor.html", "style-editor.html"];
const THEME = readFileSync(join(PUBLIC, "theme.css"), "utf-8");

/** 取页面里的 `<style>` 内容（没有则空串）。 */
function pageStyle(html) {
  return /<style>([\s\S]*?)<\/style>/.exec(html)?.[1] || "";
}

/** 剥掉 CSS 注释：注释里出现颜色值（讲历史）是正常的。 */
function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

/** `:root { --x: value; }` 里的 token 定义。 */
function themeTokens() {
  // ⚠️ 先剥注释再匹配：注释里出现花括号（例如记录
  //    「`.style-card.preset{opacity:.85}` 把红压到 3.33」）会把
  //    `:root\{([\s\S]*?)\}` 的非贪婪匹配提前截断，于是 theme.css 里
  //    后半截 token 全被当成「未定义」——2026-11-23 真踩到，一次假红 50 条。
  const clean = stripComments(THEME);
  const root = /:root\s*\{([\s\S]*?)\}/.exec(clean)?.[1] || "";
  const out = {};
  for (const m of root.matchAll(/(--pp-[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    out[m[1]] = m[2].trim();
  }
  return out;
}

/** 相对亮度（WCAG 2.1）。 */
function luminance(hex) {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? [...h].map((c) => c + c).join("") : h;
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(full.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** 两色对比度。 */
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test("四个页面都引入 theme.css（颜色只有一个来源）", () => {
  for (const page of PAGES) {
    const html = readFileSync(join(PUBLIC, page), "utf-8");
    assert.match(
      html,
      /<link[^>]+href="theme\.css"/,
      `${page} 必须引入 theme.css，否则它又是一份独立的配色`,
    );
  }
});

test("页面样式里不许再出现硬编码颜色", () => {
  const offenders = [];
  for (const page of PAGES) {
    const css = stripComments(pageStyle(readFileSync(join(PUBLIC, page), "utf-8")));
    for (const m of css.matchAll(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/g)) {
      offenders.push(`${page}: ${m[0]}`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `颜色必须走 token（改主题才改得动）：${offenders.join("、")}`,
  );
});

/**
 * 剥掉 JS 注释，避免「注释里提到色值」被判成硬编码。
 *
 * 2026-11-24 的教训（N121 那轮）：静态断言最容易栽在**注释里出现同样的字**上 ——
 * 当时一条守卫因为注释里也写了 `assertCandidatesAllowed([])` 而变成假绿。
 * 所以这里先把注释拿掉再扫。
 *
 * `(?<!:)` 是为了不把 `https://` 当行注释；宁可多剥，也不要漏扫出假红。
 */
function stripJsComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

test("★ JS 动态注入的样式也不许出现硬编码颜色（页面之外的第二个颜色来源）", () => {
  // 为什么需要这条：上面那条只管 `.html` 里的 `<style>`。实测漏了 5 处
  //   popup.js      必填星号 `#c00`（在 --pp-bg 上 2.90:1，不合色板也不达 AA）
  //   popup.js      下载链接用了另一支浅蓝，而 `--pp-link` 早就定义好了
  //   pack-editor.js 三处 `#888`（12px 小字，4.48:1，差 0.02 不达 AA）
  // 它们的共同点是 `element.style.color = ...` 或 `innerHTML` 里的 inline style ——
  // 静态门禁只读 HTML 的话，这一整类都看不见。
  const offenders = [];
  for (const file of readdirSync(PUBLIC).filter((f) => f.endsWith(".js"))) {
    const src = stripJsComments(readFileSync(join(PUBLIC, file), "utf-8"));
    for (const m of src.matchAll(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/g)) {
      offenders.push(`${file}: ${m[0]}`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `JS 里也要走 token（否则改主题时这里改不动，且对比度无人把关）：${offenders.join("、")}`,
  );
});

test("页面引用的每个 token 都在 theme.css 里定义过", () => {
  const defined = new Set(Object.keys(themeTokens()));
  const missing = new Map();
  const scan = (label, css) => {
    for (const m of stripComments(css).matchAll(/var\((--pp-[a-z0-9-]+)/g)) {
      if (!defined.has(m[1])) missing.set(`${label}: ${m[1]}`, true);
    }
  };
  scan("theme.css", THEME);
  for (const page of PAGES) scan(page, pageStyle(readFileSync(join(PUBLIC, page), "utf-8")));

  assert.deepEqual(
    [...missing.keys()],
    [],
    `这些 token 没有定义（拼错的 token 不会报错，只会静默失效）：${[...missing.keys()].join("、")}`,
  );
});

test("按钮变体的颜色只在 theme.css 里定义（页面可以改布局，不许改配色）", () => {
  const COLOR_PROPS = /\b(background|background-color|color|border-color|box-shadow)\s*:/;
  for (const variant of ["btn-primary", "btn-secondary", "btn-ghost", "btn-danger"]) {
    assert.match(THEME, new RegExp(`\\.${variant}\\s*[,{]`), `theme.css 应当定义 .${variant}`);
    for (const page of PAGES) {
      const css = stripComments(pageStyle(readFileSync(join(PUBLIC, page), "utf-8")));
      for (const m of css.matchAll(new RegExp(`\\.${variant}\\s*\\{([^}]*)\\}`, "g"))) {
        assert.ok(
          !COLOR_PROPS.test(m[1]),
          `${page} 的 .${variant} 不该改配色（只允许宽度/间距这类布局覆盖）——那正是四个页面配色漂移的起点`,
        );
      }
    }
  }
});

test("关键配色的对比度不低于 4.5:1（WCAG AA）", () => {
  const t = themeTokens();
  const pairs = [
    ["主操作填充 vs 白字", t["--pp-accent-strong"], t["--pp-on-accent"]],
    ["主操作 hover vs 白字", t["--pp-accent-strong-hover"], t["--pp-on-accent"]],
    ["危险文字 vs 页面底色", t["--pp-danger-text"], t["--pp-bg"]],
    ["正文 vs 页面底色", t["--pp-text"], t["--pp-bg"]],
    ["次要文字 vs 页面底色", t["--pp-text-dim"], t["--pp-bg"]],
    ["次要文字 vs 面板底色", t["--pp-text-dim"], t["--pp-surface"]],
    ["次要文字 vs 输入框底色", t["--pp-text-dim"], t["--pp-surface-2"]],
    // 2026-11-23 axe 实测补的：品牌红当文字只有 4.15 ⇒ 另立文字版
    ["强调文字 vs 面板底色", t["--pp-accent-text"], t["--pp-surface"]],
    ["强调文字 vs 输入框底色", t["--pp-accent-text"], t["--pp-surface-2"]],
    ["强调文字 vs 页面底色", t["--pp-accent-text"], t["--pp-bg"]],
  ];

  const bad = [];
  for (const [label, fg, bg] of pairs) {
    assert.ok(/^#[0-9a-fA-F]{3,6}$/.test(fg || ""), `${label}：前景 token 必须是 hex`);
    assert.ok(/^#[0-9a-fA-F]{3,6}$/.test(bg || ""), `${label}：背景 token 必须是 hex`);
    const ratio = contrast(fg, bg);
    if (ratio < 4.5) bad.push(`${label} = ${ratio.toFixed(2)}:1`);
  }
  assert.deepEqual(bad, [], `这些组合没到 AA：${bad.join("、")}`);
});

test("强调色只做描边，不做文字（文字一律用 --pp-accent-text）", () => {
  // 这条补的是 axe 的**盲区**：实测把 popup 的 `.pack-name::after` 颜色改回
  // `--pp-accent`（4.15:1，11px 不合格），axe 仍报 0 违规 —— 说明 axe-core
  // 不评估伪元素的颜色。伪元素里的文字一样受 WCAG 1.4.3 约束，
  // 所以用静态规则兜住：任何 `color: var(--pp-accent)` 都算错。
  const sources = [["theme.css", THEME]];
  for (const page of PAGES) {
    sources.push([page, pageStyle(readFileSync(join(PUBLIC, page), "utf-8"))]);
  }

  const offenders = [];
  for (const [name, css] of sources) {
    // 注意不能用 /color:\s*var\(--pp-accent\)/ —— 会误伤 `accent-color:`。
    // 要求 `color` 前面是行首或空白，即属性名恰好是 color。
    for (const m of stripComments(css).matchAll(/(?:^|\n)\s*color\s*:\s*var\(--pp-accent\)\s*;/g)) {
      offenders.push(`${name}（偏移 ${m.index}）`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `--pp-accent 是描边色（面板底上仅 4.15:1），不能当文字色：${offenders.join("、")}`,
  );
});

test("preset 卡片降透明度后，徽标文字仍达 AA（合成色，不是 token 原色）", () => {
  // 实测踩到：`.style-card.preset { opacity: .85 }` 把整张卡连文字一起变淡，
  // 徽标红从 4.15 掉到 3.33。只算 token 原色的门禁**看不见这个**。
  const t = themeTokens();
  const css = stripComments(pageStyle(readFileSync(join(PUBLIC, "style-editor.html"), "utf-8")));
  const m = /\.style-card\.preset\s*\{([^}]*)\}/.exec(css);
  const alpha = m ? Number(/opacity\s*:\s*([\d.]+)/.exec(m[1])?.[1] ?? 1) : 1;

  const toRgb = (hex) => {
    const h = hex.replace("#", "");
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  };
  const mix = (fg, bg, a) => fg.map((v, i) => Math.round(a * v + (1 - a) * bg[i]));
  const hex = (rgb) => `#${rgb.map((v) => v.toString(16).padStart(2, "0")).join("")}`;

  const page = toRgb(t["--pp-bg"]);
  const fg = hex(mix(toRgb(t["--pp-accent-text"]), page, alpha));
  const bg = hex(mix(toRgb(t["--pp-surface"]), page, alpha));
  const ratio = contrast(fg, bg);

  assert.ok(
    ratio >= 4.5,
    `preset 卡（opacity ${alpha}）里徽标文字合成后只有 ${ratio.toFixed(2)}:1` +
      `（fg ${fg} on bg ${bg}）—— 降透明度会连文字一起压暗，改 opacity 前先算这笔账`,
  );
});

test("四个页面的底色与文字色完全一致（不再有白底页）", () => {
  const t = themeTokens();
  // 页面样式里不该覆盖 body 的底色/文字色；theme.css 统一给
  assert.match(THEME, /body\s*\{[\s\S]*background:\s*var\(--pp-bg\)/, "theme 必须给 body 定底色");
  assert.match(THEME, /body\s*\{[\s\S]*color:\s*var\(--pp-text\)/, "theme 必须给 body 定文字色");

  for (const page of PAGES) {
    const css = stripComments(pageStyle(readFileSync(join(PUBLIC, page), "utf-8")));
    const bodyRule = /body\s*\{([^}]*)\}/.exec(css)?.[1] || "";
    assert.ok(!/background/.test(bodyRule), `${page} 的 body 不该自己定底色`);
    assert.ok(!/\bcolor:/.test(bodyRule), `${page} 的 body 不该自己定文字色`);
  }
  assert.ok(t["--pp-bg"], "--pp-bg 必须存在");
});

/* ─────────────────────────────────────────────────────────────────────────
 * N105：控件几何的门禁
 *
 * 为什么需要这一组：上面那些规则守的是**颜色**，所以四页配色统一了；
 * 但「多大」没人守 —— 实测发现按钮三档高度（28/38/42）、单行控件四种高度
 * （30/32/33/35）、卡片内边距四档（10/12/15/20），其中「保存(42) + 取消(38)」
 * 并排，肉眼就是上下不齐。颜色不会自己漂，尺寸会 —— 因为每个页面都想
 * 「这里紧一点/松一点」。
 *
 * 三条规则对应三个决定：
 *   1. 间距只取 4px 网格（节奏靠台阶，不靠手感）；
 *   2. 按钮高度由 --pp-btn-h 定，不再靠 padding 相加（相加就会差 4px）；
 *   3. 卡片内边距只取三档 token（同一种卡的疏密，不因页面而变）。
 * ───────────────────────────────────────────────────────────────────────── */

/** 4px 网格：允许的间距值（px）。2 留给徽章这类光学微调。 */
const GRID = new Set([0, 2, 4, 8, 12, 16, 20, 24, 28, 32, 40, 48, 64]);

/** 间距族属性：padding / margin 及其四向子属性，加上 gap 族。
 *  ⚠️ 只写 `padding|margin|gap` 三个整属性会漏掉 `margin-bottom: 10px`
 *     这类子属性 —— 第一次跑这条规则时就漏了 8 处，还以为已经干净。 */
const SPACING_PROP =
  /^(?:padding|margin)(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?$|^(?:row-|column-)?gap$/;

function declarations(css) {
  const out = [];
  for (const m of stripComments(css).matchAll(/([a-z-]+)\s*:\s*([^;{}]+);/g)) {
    out.push([m[1].trim(), m[2].trim()]);
  }
  return out;
}

test("间距值只取 4px 网格（节奏靠台阶，不靠手感）", () => {
  const sources = [["theme.css", THEME]];
  for (const page of PAGES) {
    sources.push([page, pageStyle(readFileSync(join(PUBLIC, page), "utf-8"))]);
  }

  const offenders = [];
  for (const [name, css] of sources) {
    for (const [prop, value] of declarations(css)) {
      if (!SPACING_PROP.test(prop)) continue;
      if (value.includes("var(")) continue; // token 化的值由 token 自己保证
      for (const num of value.matchAll(/(-?\d+(?:\.\d+)?)px/g)) {
        const px = Number(num[1]);
        if (!GRID.has(px)) offenders.push(`${name} ${prop}: ${value}`);
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `这些间距不在 4px 网格上（要么改成台阶值，要么抽成 token）：\n  ${offenders.join("\n  ")}`,
  );
});

test("按钮高度由 --pp-btn-h 决定，不靠 padding 相加", () => {
  // 相加就会差 4px：主按钮 10px 上下 = 42，次要 8px 上下 = 38，
  // 并排时一高一低（实测 pack-editor 的「保存/取消」）。
  assert.match(
    THEME,
    /height:\s*var\(--pp-btn-h\)/,
    "theme.css 的按钮基类必须用 height: var(--pp-btn-h) 定高",
  );
  assert.match(THEME, /--pp-btn-h-sm:\s*28px/, "--pp-btn-h-sm 必须存在（紧凑档）");
  assert.match(THEME, /--pp-btn-h:\s*38px/, "--pp-btn-h 必须存在（常规档）");

  // 页面里不许给按钮类再写数字高度（宽度可以，高度不行）
  const BUTTON_CLASSES = /\.(btn|btn-primary|btn-secondary|btn-ghost|btn-danger|save-btn|create-btn|header-btn|back-btn|io-btn|edit-btn|delete-btn|branch-btn|btn-copy|regex-test-btn)\b/;
  const offenders = [];
  for (const page of PAGES) {
    const css = stripComments(pageStyle(readFileSync(join(PUBLIC, page), "utf-8")));
    for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
      if (!BUTTON_CLASSES.test(m[1])) continue;
      const bad = /(?:^|\s)height\s*:\s*\d+px/.exec(m[2]);
      if (bad) offenders.push(`${page} ${m[1].trim().slice(0, 40)} → ${bad[0].trim()}`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `按钮高度要跟着 token 走，别在页面里写死像素：${offenders.join("、")}`,
  );
});

test("单行表单控件统一由 --pp-field-h 定高（input 与 select 必须同高）", () => {
  assert.match(THEME, /--pp-field-h:\s*36px/, "--pp-field-h 必须存在（常规档）");
  assert.match(THEME, /--pp-field-h-sm:\s*32px/, "--pp-field-h-sm 必须存在（紧凑档）");

  // 常规档：那一组选择器里必须有 height: var(--pp-field-h)
  const group = /\.form-input,[\s\S]*?select\s*\{([^}]*)\}/.exec(stripComments(THEME))?.[1] || "";
  assert.match(
    group,
    /height:\s*var\(--pp-field-h\)/,
    "theme.css 的表单控件组必须用 height: var(--pp-field-h)（否则 input 33 / select 35）",
  );
  assert.match(group, /padding:\s*0 var\(--pp-field-pad-x\)/, "水平 padding 走 token，纵向由 height 管");
});

test("卡片内边距只取三档 token（同一种卡的疏密不因页面而变）", () => {
  // `.pack-option` 是 N111 之后 pack 卡片的**实际内边距所在**：卡片改成
  // 「li + 铺满式 label」后，li 只留边框与背景、内边距移到 label 上。
  // 判据要跟着结构走，否则会得出「这一页没有内边距」的假绿。
  const CARD_CLASSES =
    /\.(panel|pack-card|style-card|editor-panel|import-export-section|branch-item|step-item|pack-option)\b/;
  const offenders = [];
  for (const page of PAGES) {
    const css = stripComments(pageStyle(readFileSync(join(PUBLIC, page), "utf-8")));
    for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
      if (!CARD_CLASSES.test(m[1])) continue;
      // 只挡「非零」的写死值：`padding: 0` 是重置，不是疏密选择；
      // `padding: 0 var(--pp-…)` 是「纵向归零 + 横向走 token」，也该放行。
      if (/(?:^|\s)padding\s*:\s*[1-9]/.test(m[2])) {
        offenders.push(`${page} ${m[1].trim().slice(0, 40)}`);
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `卡片内边距要用 --pp-card-pad{,-sm,-lg}，别在页面里写死：${offenders.join("、")}`,
  );
});

/* ─────────────────────────────────────────────────────────────────────────
 * N106：开关与主操作层级
 *
 * 两条都是「语义」问题，不是纯审美：
 *   1. 开关的「开」原来用通用绿（--pp-success-text），而 popup 的 checkbox
 *      用品牌红（accent-color）—— 同一个「勾选/启用」语义两套颜色。
 *   2. popup 四个面板都用 `.btn-primary{width:100%}`，于是「全宽」和
 *      「主操作」被绑死，一屏出现多个同权重红块。
 * ───────────────────────────────────────────────────────────────────────── */

/** 解析 token（支持 `--a: var(--b)` 这种间接引用）。 */
function resolveToken(tokens, name) {
  let value = tokens[name];
  for (let i = 0; i < 5 && value; i += 1) {
    const m = /^var\(\s*(--pp-[a-z0-9-]+)\s*\)$/.exec(value.trim());
    if (!m) break;
    value = tokens[m[1]];
  }
  return value;
}

/** WCAG 1.4.11 非文本对比：UI 组件与状态至少 3:1。 */
function nonTextContrast(fg, bg, min = 3) {
  return contrast(fg, bg) >= min;
}

test("开关两态都达非文本对比 3:1（WCAG 1.4.11），且「开」用品牌色", () => {
  const t = themeTokens();
  const on = resolveToken(t, "--pp-toggle-on");
  const off = resolveToken(t, "--pp-toggle-off");
  const knob = resolveToken(t, "--pp-on-accent");
  const page = resolveToken(t, "--pp-bg");
  const success = resolveToken(t, "--pp-success-text");

  for (const [name, v] of [["--pp-toggle-on", on], ["--pp-toggle-off", off]]) {
    assert.ok(/^#[0-9a-fA-F]{3,6}$/.test(v || ""), `${name} 必须能解析成 hex，实际 ${v}`);
  }

  const bad = [];
  if (!nonTextContrast(knob, on)) bad.push(`旋钮 vs 开态轨道 ${contrast(knob, on).toFixed(2)}:1`);
  if (!nonTextContrast(on, page)) bad.push(`开态轨道 vs 页面底 ${contrast(on, page).toFixed(2)}:1`);
  if (!nonTextContrast(knob, off)) bad.push(`旋钮 vs 关态轨道 ${contrast(knob, off).toFixed(2)}:1`);
  if (!nonTextContrast(off, page)) bad.push(`关态轨道 vs 页面底 ${contrast(off, page).toFixed(2)}:1`);
  assert.deepEqual(bad, [], `开关有 ${bad.join("、")} 低于 3:1 —— 「开/关」要能被看出来`);

  // 语义：开态必须来自品牌强调色族，不能回退到通用成功绿。
  // 旧值 #66bb6a 的白旋钮只有 2.36:1，本身就不合格。
  assert.notEqual(
    on.toLowerCase(),
    String(success).toLowerCase(),
    "开关的「开」不该用 --pp-success-text：绿是状态色（.status.success），控件用品牌强调色",
  );
});

test("popup 是单屏，只允许一个主操作（全宽不等于主操作）", () => {
  const html = readFileSync(join(PUBLIC, "popup.html"), "utf-8");
  const primaries = [...html.matchAll(/class="btn-primary[^"]*"/g)];
  assert.equal(
    primaries.length,
    1,
    `popup 一屏里出现了 ${primaries.length} 个 btn-primary —— 同权重动作超过一个，等于没有主操作`,
  );

  // 四个区块动作都要占满一行（.btn-block），但只有「运行 Pack」是主色
  const blocks = [...html.matchAll(/class="[^"]*btn-block[^"]*"/g)];
  assert.equal(blocks.length, 4, `四个面板动作都该用 .btn-block 占满一行，实际 ${blocks.length} 个`);

  // 全宽必须来自 .btn-block，不许再靠 `.btn-primary { width: 100% }` 顺手取得
  const css = stripComments(pageStyle(html));
  const primaryBlock = /\.btn-primary\s*\{([^}]*)\}/.exec(css);
  assert.ok(
    !(primaryBlock && /width\s*:\s*100%/.test(primaryBlock[1])),
    "别把「全宽」写进 .btn-primary —— 那会让「全宽」和「主操作」绑死",
  );
});

test("表单控件边框达非文本对比 3:1（WCAG 1.4.11）", () => {
  // N107：`--pp-line` 对页面底只有 1.38:1、对卡片底 1.28:1。
  // 最要命的是 `.editor-panel` 底色与输入框填充**同为** `--pp-surface`
  // （对比 1.00）⇒ 边框是唯一分界线，而它只有 1.28:1。
  // 卡片边框/分割线不跟着提亮（卡片是容器，不在 1.4.11 的控件边界范围）。
  const t = themeTokens();
  const border = resolveToken(t, "--pp-field-border");
  assert.ok(
    /^#[0-9a-fA-F]{3,6}$/.test(border || ""),
    "--pp-field-border 必须存在且是 hex —— 表单边框不能继续借 --pp-line",
  );

  const bad = [];
  for (const [label, token] of [
    ["页面底", "--pp-bg"],
    ["卡片底", "--pp-surface"],
  ]) {
    const bg = resolveToken(t, token);
    const ratio = contrast(border, bg);
    if (ratio < 3) bad.push(`${label} ${ratio.toFixed(2)}:1`);
  }
  assert.deepEqual(bad, [], `--pp-field-border 对 ${bad.join("、")} 不足 3:1`);

  // theme 的表单控件组必须真的用上它（不然 token 定义了也没人用）
  const group = /\.form-input,[\s\S]*?select\s*\{([^}]*)\}/.exec(stripComments(THEME))?.[1] || "";
  assert.match(
    group,
    /border:\s*1px solid var\(--pp-field-border\)/,
    "表单控件组的 border 必须用 --pp-field-border，不能回退 --pp-line",
  );
});
