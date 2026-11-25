import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { packsDir } from "./helpers/repo-paths.mjs";

/**
 * `<form>` 里的 `<button>` 不写 `type`，浏览器按 **submit** 处理。
 *
 * 这不是理论风险：2026-11-25 全量交互测试（模拟真人点按）实测到
 * `pack-editor.html` 的「+ 添加步骤」少了 `type="button"` ——
 * 填好 Pack ID 与名称之后点它，表单被真的提交：**Pack 被保存、编辑器关闭**，
 * 而用户想要的那一行步骤没出现。storage 里的 Pack 从 1 个变成 2 个。
 *
 * 为什么静态门禁一直没抓到：尺寸、对比度、AX 树、DOM 契约都不会因为
 * 「button 默认 type」而变红 —— 它只在**真的点一下**的时候发作。
 */

/** 去掉注释，避免把注释里的示例标签当成真标签。 */
const stripComments = (html) => html.replace(/<!--[\s\S]*?-->/g, "");

const TAG_RE = /<(\/?)(form|button)\b([^>]*)>/gi;

/**
 * 找出「在 form 内、且没有显式 type」的 button。
 * @param {string} html
 */
function formButtonsWithoutType(html) {
  const out = [];
  let depth = 0;
  for (const m of stripComments(html).matchAll(TAG_RE)) {
    const [, closing, tag, attrs] = m;
    const name = tag.toLowerCase();
    if (name === "form") {
      depth += closing ? -1 : 1;
      continue;
    }
    if (closing || depth <= 0) continue;
    if (/\stype\s*=/i.test(attrs)) continue;
    const id = (attrs.match(/\sid\s*=\s*"([^"]*)"/i) || [])[1] || "<无 id>";
    out.push(id);
  }
  return out;
}

const PAGES = ["popup.html", "settings.html", "pack-editor.html", "style-editor.html"];

test("★ form 内的 button 必须显式声明 type（默认 submit 会把「加一行」变成「保存」）", () => {
  const bad = [];
  for (const page of PAGES) {
    // 用 packsDir() 反推仓库根：变异检查会在 chrome-extension/.mutation-tmp/ 副本里跑，
    // 写死 `../..` 会读到原文件 ⇒ 副本里的改动对这条用例无效 ⇒ 那根变异永远杀不死。
    const html = readFileSync(join(dirname(packsDir()), "chrome-extension", "public", page), "utf-8");
    for (const id of formButtonsWithoutType(html)) bad.push(`${page}: ${id}`);
  }
  assert.deepEqual(
    bad,
    [],
    `这些 button 在 <form> 里且没有 type，浏览器会按 submit 处理：\n  ${bad.join("\n  ")}\n` +
      "如果它不该提交表单，补 type=\"button\"；如果它就是提交按钮，显式写 type=\"submit\"（别靠默认值）。",
  );
});

test("扫描器本身有效：造一段最小 HTML，能抓到缺 type 的那个", () => {
  const html = `
    <form id="f">
      <button id="ok" type="button">好</button>
      <button id="bad">坏</button>
      <div><button id="bad-nested">也坏</button></div>
    </form>
    <button id="outside">外面不算</button>`;
  assert.deepEqual(formButtonsWithoutType(html), ["bad", "bad-nested"]);
});

test("扫描器不吃注释里的示例标签", () => {
  const html = `<form id="f"><!-- <button id="ghost">示例</button> --><button id="real" type="submit">存</button></form>`;
  assert.deepEqual(formButtonsWithoutType(html), []);
});
