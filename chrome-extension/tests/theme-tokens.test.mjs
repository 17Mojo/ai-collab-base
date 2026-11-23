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
  const root = /:root\s*\{([\s\S]*?)\}/.exec(THEME)?.[1] || "";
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
