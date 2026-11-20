/**
 * 注入必须**替换**而不是**追加**（2026-11-20 真机实测缺陷）
 *
 * ## 缺陷形状
 *
 * `adapter-utils` 的 `injectIntoContentEditable` / `injectIntoTextbox` 用
 * `execCommand('selectAll')` + `delete` + `insertText` 来"清空再插入"。
 *
 * 2026-11-20 在 **kimi.com** 真机实测：输入框里常驻着一条 **236 字的旧草稿**
 * （上一次 L2 运行残留的提示词）。结果是：
 *
 *   注入前 236 字 → 注入后 248 字
 *   新文本被插到【开头】，**旧草稿一字未删**
 *
 * ⇒ `selectAll` 在该站**根本没选中输入框里的内容**，于是 `delete` 没删掉任何东西，
 * `insertText` 变成追加。
 *
 * ## 后果为什么严重
 *
 * 发出去的是"新提示词 + 上次的旧草稿"的拼接。站点对这种超长拼接请求可能直接
 * 不响应 ⇒ L2 每次都 `Response timeout`。
 * 而回执里 `path:"button"`、`clicked:true`、`reason:"button-clicked"` 看起来
 * **一切正常** —— 门禁给绿灯，实际一步都没走通。
 *
 * 这类"绿灯但没干活"比红灯更坏：它让排查方向整个错位。
 *
 * ## 本文件守什么
 *
 *   1. 输入框里有旧内容时，注入后**只剩新内容**（旧内容必须消失）；
 *   2. 输入框为空时，注入后有新内容；
 *   3. 注入后必须派发 `input` 事件（否则编辑器模型收不到，发送按钮永远 disabled）；
 *   4. 回归锚：源码里不许再出现 `execCommand('selectAll')`。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { JSDOM } from "jsdom";

import { installGlobals } from "./adapter-matrix/adapter-test-utils.js";
import { clearAndInsert, injectIntoContentEditable } from "../src/platforms/adapter-utils.js";

/** 装一个带旧草稿的输入框 */
function mount(oldText) {
  const dom = new JSDOM(
    `<!doctype html><html><body>
       <div class="chat-input-editor" contenteditable="true" role="textbox">${oldText}</div>
     </body></html>`,
    { url: "https://www.kimi.com/", pretendToBeVisual: true },
  );
  installGlobals(dom.window);
  return dom;
}

const NEW_TEXT = "新提示词：AI 智能体（Agent）到底是什么";
const OLD_TEXT = "你要写一条小红书知识图文的开头。主题：AI 智能体（Agent）到底是什么。要求：……".repeat(3);

// ─────────────────────────────────────────────────────────────────────
// 1 · 核心：旧内容必须被替换掉
// ─────────────────────────────────────────────────────────────────────

test("输入框里有旧草稿时，注入后只剩新内容（旧草稿必须消失）", () => {
  const dom = mount(OLD_TEXT);
  const input = dom.window.document.querySelector(".chat-input-editor");
  assert.match(input.textContent, /小红书/, "前置：旧草稿确实在输入框里");

  injectIntoContentEditable(input, NEW_TEXT);

  assert.ok(
    !input.textContent.includes("小红书"),
    `旧草稿必须被清掉，实际内容：${input.textContent.slice(0, 120)}`,
  );
  assert.ok(
    input.textContent.includes(NEW_TEXT),
    `新内容必须在，实际内容：${input.textContent.slice(0, 120)}`,
  );
});

test("注入后长度约等于新内容长度（不是旧+新）", () => {
  const dom = mount(OLD_TEXT);
  const input = dom.window.document.querySelector(".chat-input-editor");
  injectIntoContentEditable(input, NEW_TEXT);
  assert.ok(
    input.textContent.length <= NEW_TEXT.length + 5,
    `注入后长度 ${input.textContent.length}，新文本长度 ${NEW_TEXT.length} —— 像是追加了`,
  );
});

// ─────────────────────────────────────────────────────────────────────
// 2 · 空输入框
// ─────────────────────────────────────────────────────────────────────

test("输入框为空时，注入后有新内容", () => {
  const dom = mount("");
  const input = dom.window.document.querySelector(".chat-input-editor");
  injectIntoContentEditable(input, NEW_TEXT);
  assert.ok(input.textContent.includes(NEW_TEXT));
});

// ─────────────────────────────────────────────────────────────────────
// 3 · 必须派发 input 事件
// ─────────────────────────────────────────────────────────────────────

test("注入后派发 input 事件（否则编辑器模型收不到，发送按钮永远 disabled）", () => {
  const dom = mount(OLD_TEXT);
  const input = dom.window.document.querySelector(".chat-input-editor");
  let fired = 0;
  input.addEventListener("input", () => { fired += 1; });
  injectIntoContentEditable(input, NEW_TEXT);
  assert.ok(fired >= 1, "必须派发 input");
});

// ─────────────────────────────────────────────────────────────────────
// 4 · clearAndInsert 本身
// ─────────────────────────────────────────────────────────────────────

test("clearAndInsert：内容被完全替换", () => {
  const dom = mount(OLD_TEXT);
  const input = dom.window.document.querySelector(".chat-input-editor");
  clearAndInsert(input, NEW_TEXT);
  assert.ok(!input.textContent.includes("小红书"));
  assert.ok(input.textContent.includes(NEW_TEXT));
});

// ─────────────────────────────────────────────────────────────────────
// 5 · 回归锚：源码里不许再出现 selectAll
// ─────────────────────────────────────────────────────────────────────

test("回归锚：adapter-utils 的代码里不许再出现 execCommand('selectAll')", () => {
  const src = readFileSync(
    fileURLToPath(new URL("../src/platforms/adapter-utils.js", import.meta.url)),
    "utf8",
  );
  // 注释里可以写"为什么不用 selectAll"——那正是这条缺陷的记录。
  // 所以只查**代码**：先剥掉所有注释，再找 selectAll。
  const code = src
    .replace(/\/\*[\s\S]*?\*\//g, "") // 块注释
    .replace(/^\s*\/\/.*$/gm, "") // 行注释
    .replace(/\/\/.*$/gm, ""); // 行尾注释
  assert.ok(
    !/execCommand\(\s*['"]selectAll['"]/.test(code),
    "selectAll 在真机上选不中输入框内容 ⇒ 新文本变追加。改用 clearAndInsert 的 Range 方案。",
  );
});
