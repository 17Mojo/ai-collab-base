/**
 * 页面脚本清单的守护：测试不许自己另写一份
 *
 * ## 为什么需要这条
 *
 * 2026-11-26 加 `public/notebook-context.js` 时，**六个**测试文件同时炸了：
 * 它们各自硬编码「先 eval pack-field-labels.js、再 eval popup.js」，
 * 于是新脚本没被加载 ⇒ `NotebookContext is not defined` ⇒ popup 初始化里的
 * `resolveNotebookContext()` 抛错。因为抛在 async 函数里，报错形态是
 * **在测试结束后**触发的 unhandledRejection，位置还落在不相干的上一条用例上——
 * 43 条失败，真正的原因只有一句话。
 *
 * 这类错误有个共同点：**它不报错也能发生**。清单少一个脚本时，
 * 那些测试测的就是「生产里不存在的页面状态」，而它们照样绿 —— N96 就是这么来的。
 *
 * 所以这里不是「再写一条用例」，是把「清单只能有一个来源」变成可执行的判据：
 *
 * 1. **源码扫描**：任何测试文件里如果出现「读 `public/popup.js`」+「eval」的组合，
 *    直接红。要装载就用 `helpers/popup-harness.mjs` 的 `loadPopupScripts(window)`。
 * 2. **顺序不变量**：`notebook-context.js` 必须排在 `popup.js` **之前**。
 *    这条不是洁癖 —— popup.js 在初始化时就调用 `NotebookContext`，
 *    顺序反了，整个 popup 会停在第一行（连 Pack 列表都渲染不出来）。
 *
 * @file
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { EXT_ROOT, popupScriptSources } from "./helpers/popup-harness.mjs";

const TESTS_ROOT = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

/**
 * 递归列出测试目录下的 .mjs 文件（排除 helpers 自身）。
 *
 * @param {string} dir
 * @param {string[]} [out]
 * @returns {string[]}
 */
function listTestFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "helpers" || name === "node_modules") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      listTestFiles(full, out);
    } else if (name.endsWith(".mjs")) {
      out.push(full);
    }
  }
  return out;
}

test("页面脚本清单只有一个来源：测试里不许出现「读 popup.js + eval」", () => {
  const offenders = [];
  for (const file of listTestFiles(TESTS_ROOT)) {
    // 判据文件自己会提到这些字符串（就是下面这几行），跳过
    if (file === fileURLToPath(import.meta.url)) continue;
    const src = readFileSync(file, "utf-8");
    // 「读 popup.js」：`public/popup.js` 出现在 readFileSync/read 的参数里
    const readsPopup =
      /readFileSync\([^)]*popup\.js/.test(src) || /read\(\s*["']public\/popup\.js["']\s*\)/.test(src);
    const readsLabels = /readFileSync\([^)]*pack-field-labels\.js/.test(src);
    const evalsIt = /\.eval\s*\(/.test(src) || /\bvm\.runInNewContext\s*\(/.test(src);
    if ((readsPopup || readsLabels) && evalsIt) {
      offenders.push(relative(TESTS_ROOT, file));
    }
  }
  assert.deepEqual(
    offenders,
    [],
    "这些文件自己拼了页面脚本清单：\n  " +
      offenders.join("\n  ") +
      "\n改用 `import { loadPopupScripts } from './helpers/popup-harness.mjs'`，" +
      "再 `loadPopupScripts(window)` —— 清单只认 popup.html，" +
      "否则页面多一个脚本时，它们会安静地测一套生产里不存在的状态。",
  );
});

test("notebook-context.js 必须排在 popup.js 之前（否则 popup 初始化就断）", () => {
  const sources = popupScriptSources();
  const ctx = sources.indexOf("notebook-context.js");
  const popup = sources.indexOf("popup.js");
  assert.ok(ctx >= 0, `popup.html 没有加载 notebook-context.js，实际清单：${sources.join(", ")}`);
  assert.ok(popup >= 0, "popup.html 居然没有 popup.js？");
  assert.ok(
    ctx < popup,
    `notebook-context.js 必须在 popup.js 之前 —— popup.js 初始化时就调用 NotebookContext，` +
      `顺序反了整个 popup 会停在第一行。实际清单：${sources.join(" → ")}`,
  );
});

test("前置脚本一律是经典脚本（带 import/export 的会让 eval 装载失败）", () => {
  // `loadPopupScripts` 用的是 window.eval，它跑不了 ESM 语法。
  // 这条防的是「有人给前置脚本加了 export 让它更好测」—— 那会让所有 jsdom 测试一起炸。
  for (const src of popupScriptSources()) {
    if (src === "popup.js") continue;
    const code = readFileSync(join(EXT_ROOT, "public", src), "utf-8");
    assert.ok(
      !/^\s*(import|export)\s/m.test(code),
      `${src} 里出现了 import/export —— 页面里它是经典脚本，window.eval 装不了 ESM`,
    );
  }
});

test("public/*.html 引用的本地资源，构建清单里必须都有（否则装好的扩展里 404）", () => {
  // 2026-11-26 实测：popup.html 加了 `notebook-context.js`，但 `static-assets.cjs`
  // 的 STATIC_FILES 是另一份清单，没人同步 ⇒ 本地 jsdom 全绿（它直接读 public/），
  // 装进 Chromium 的 dist 里却 404 ⇒ 打开 popup 报 219 条 JS 错误、
  // 走查多出 1 条 blind。**本地绿而装机坏**，正是最难发现的一类。
  const { STATIC_FILES } = require("../static-assets.cjs");
  const publicDir = join(EXT_ROOT, "public");
  const missing = [];

  for (const name of readdirSync(publicDir)) {
    if (!name.endsWith(".html")) continue;
    const html = readFileSync(join(publicDir, name), "utf-8");
    // 只看本地相对引用：跳 http(s)://、//、data:、# 这类
    const refs = [
      ...[...html.matchAll(/<script\b[^>]*\bsrc\s*=\s*"([^"]+)"/g)].map((m) => m[1]),
      ...[...html.matchAll(/<link\b[^>]*\bhref\s*=\s*"([^"]+)"/g)].map((m) => m[1]),
    ].filter((h) => !/^(https?:)?\/\//.test(h) && !/^(data:|#|mailto:)/.test(h));

    for (const ref of refs) {
      const file = ref.replace(/^\.?\//, "");
      if (!STATIC_FILES.includes(file)) missing.push(`${name} → ${file}`);
    }
  }

  assert.deepEqual(
    missing,
    [],
    "这些本地资源没进 static-assets.cjs 的 STATIC_FILES：\n  " +
      missing.join("\n  ") +
      "\n本地测试读 public/ 会绿，但装进浏览器的 dist 里它们不存在（页面直接 404）。",
  );
});

test("STATIC_FILES 里每一项在 public/ 里都真存在（清单不许挂空条目）", () => {
  const { STATIC_FILES } = require("../static-assets.cjs");
  const publicDir = join(EXT_ROOT, "public");
  const ghost = STATIC_FILES.filter((f) => {
    try {
      return !statSync(join(publicDir, f)).isFile();
    } catch {
      return true;
    }
  });
  assert.deepEqual(ghost, [], `这些在清单里但 public/ 没有：${ghost.join(", ")}`);
});
