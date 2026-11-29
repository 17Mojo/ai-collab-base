/**
 * stepfun 的 messageList 选择器不能是「整串精确匹配」（台账 N250）
 *
 * ## 缺陷长什么样
 *
 * 原选择器：
 *
 *     '[data-split-pane="chat"] div[class="flex flex-col gap-6"] > div'
 *
 * `[class="..."]` 是**属性整串相等**。真站只要给这个容器多挂一个类
 * （`dark:` 变体、`is-ios`、A/B 分组、`has-…` 状态类），整条选择器就 **0 命中**。
 *
 * 代价不是「少一条消息」，而是整条等待链断掉：
 *
 *     messageList 为空 ⇒ 条数永远不涨 ⇒ countGrew 恒 false
 *     ⇒ 每轮都等到超时 ⇒ 回执写「Response timeout」
 *     ⇒ 排查的人去调超时、改输入框选择器 —— 方向全错
 *
 * 而 stepfun 是**手动单站**平台（不在多平台目标白名单里），
 * 这条一旦断，只有真的在那个站手动跑一次 Pack 才会发现。
 *
 * ## 修法
 *
 * `[class~="flex-col"][class~="gap-6"]` —— 按**空白分隔的完整类名**匹配：
 *   - 多挂类不影响（这才是缺陷本身）；
 *   - 仍是词级精确，不会像 `*="gap-6"` 那样把 `gap-60` 也算进来；
 *   - 再加一条 `[data-role="message"]` 兜底，防止站点把容器类整个换掉。
 *
 * 本文件第 4 条是**反证**：把旧写法放回同一份 DOM 上，命中数必须是 0。
 * 这样「为什么改」不是注释里的说法，而是可执行的证据。
 *
 * @file
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { JSDOM } from "jsdom";

import { installGlobals } from "./adapter-matrix/adapter-test-utils.js";
import { findElements } from "../src/platforms/adapter-utils.js";
import { SELECTORS } from "../src/platforms/stepfun-adapter.js";

const FIXTURE = fileURLToPath(
  new URL("./adapter-matrix/fixtures/mock-dom-stepfun.html", import.meta.url),
);

/** 载入真机 fixture，返回 jsdom 的 document。 */
function load() {
  const html = readFileSync(FIXTURE, "utf-8");
  const dom = new JSDOM(html, {
    url: "https://studio.stepfun.com/",
    pretendToBeVisual: true,
  });
  // adapter-utils 的 findElements 走全局 document ⇒ 必须先铺 globals
  installGlobals(dom.window);
  return dom.window.document;
}

/** 真站上的消息容器（fixture 里就这一个）。 */
function containerOf(doc) {
  return doc.querySelector('[data-split-pane="chat"] div[class~="flex-col"][class~="gap-6"]');
}

test("原样 fixture：messageList 命中两条（提问 + 回答）", () => {
  load(); // findElements 走全局 document，装载即生效
  assert.equal(findElements(SELECTORS.messageList).length, 2);
});

test("★ 容器多挂一个类（真站常态）后，**首选项自身**仍然命中", () => {
  const doc = load();
  const box = containerOf(doc);
  assert.ok(box, "fixture 结构变了，测试前提失效");
  box.classList.add("dark");
  box.classList.add("is-ios");

  // ⚠️ 这里必须盯**首选项**，不能只看整体命中数。
  //    第一版只断言 findElements(...).length === 2，结果把选择器退回
  //    `[class="flex flex-col gap-6"]` 也照样绿 —— 因为回退链把它救了回来，
  //    遮挡了「首选项已经脆了」这个事实。判据要落在**被改的那一条**上。
  assert.equal(
    doc.querySelectorAll(SELECTORS.messageList[0]).length,
    2,
    "首选项没有容忍多挂类 ⇒ 真站一次改版就归零（回退链能兜住，但那说明首选已经废了）",
  );
  assert.equal(findElements(SELECTORS.messageList).length, 2);
});

test("首选项不许退回「整串精确匹配」的写法", () => {
  // 结构性防回归：`div[class="flex flex-col gap-6"]` 是属性整串相等，
  // 任何额外类都会让它 0 命中。用 `[class~="…"]` 词级匹配。
  const first = SELECTORS.messageList[0];
  assert.doesNotMatch(
    first,
    /\[class="[^"]*"\]/,
    `首选项又用了整串精确匹配：${first}`,
  );
  assert.match(first, /\[class~="flex-col"\]/, "必须用词级匹配 flex-col");
  assert.match(first, /\[class~="gap-6"\]/, "必须用词级匹配 gap-6");
});

test("容器类被整个换掉时，data-role 兜底仍然命中", () => {
  const doc = load();
  const box = containerOf(doc);
  box.removeAttribute("class"); // 站点改版：容器类没了

  assert.equal(
    findElements(SELECTORS.messageList).length,
    2,
    "回退链没接住 —— 容器类一变就全瞎",
  );
});

test("反证：旧的整串精确匹配在同一份 DOM 上命中 0", () => {
  const doc = load();
  const box = containerOf(doc);
  box.classList.add("dark");

  const OLD = '[data-split-pane="chat"] div[class="flex flex-col gap-6"] > div';
  assert.equal(
    doc.querySelectorAll(OLD).length,
    0,
    "旧写法居然还能命中 —— 那这条缺陷就不成立，请重新核验 N250",
  );
});
