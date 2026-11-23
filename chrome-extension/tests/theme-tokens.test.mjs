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
import { readFileSync } from "node:fs";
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
