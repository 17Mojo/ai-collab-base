/**
 * tab-order 探针的**覆盖范围**护栏（台账 N221）。
 *
 * ## 为什么这条要写成测试
 *
 * 「门禁覆盖了哪几页」这件事，此前只存在于脚本里的一个数组里。删掉一页、
 * 或者新加一页忘了加状态，门禁照样绿 —— 而绿的含义会从「四页都没问题」
 * 悄悄退化成「我量过的那两页没问题」。**没人会察觉变窄**，因为输出里不会
 * 写「本轮少测了两页」。
 *
 * 2026-11-27 补 popup / settings 时正是这个状态：探针标题写「两个编辑器」，
 * 四页里两页从未被键盘顺序量过，而它们是控件最多的两页（settings 21 个停靠点、
 * popup 展开态 21 个）。这类缺口不会自己暴露，只能靠清单钉住。
 *
 * ## 为什么用源码文本断言而不是跑真机
 *
 * 真机一轮要几十秒且需要显示器；而这里要钉的是「清单里有没有这一页」——
 * 纯文本事实，跑浏览器没有任何增益。
 *
 * 另有两条钉的是**判据本身**：
 * - 阳性对照必须还在（否则「0 违例」在探针坏掉时同样成立）；
 * - 「尺寸为 0 直接判死」这个过滤条件不许被写回来 —— 它会把视觉隐藏的原生控件
 *   （`opacity:0` + 兄弟节点承担外观）误判成不可达，2026-11-27 实测一次造出
 *   11 条假违例。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SRC = readFileSync(
  fileURLToPath(new URL("./real-machine/editor-tab-order.mjs", import.meta.url)),
  "utf-8",
);

/** `STATES` 数组字面量的内容（从 `const STATES = [` 到与之配对的 `];`） */
function statesBlock() {
  const start = SRC.indexOf("const STATES = [");
  assert.notEqual(start, -1, "找不到 STATES 数组 —— 改了结构就得同步改这份护栏");
  let depth = 0;
  for (let i = SRC.indexOf("[", start); i < SRC.length; i += 1) {
    if (SRC[i] === "[") depth += 1;
    else if (SRC[i] === "]") {
      depth -= 1;
      if (depth === 0) return SRC.slice(start, i + 1);
    }
  }
  throw new Error("STATES 数组没有闭合");
}

const BLOCK = statesBlock();

/** 四页都必须至少有一个状态被量过 —— 这是本护栏的核心 */
const PAGES = ["popup", "settings", "pack-editor", "style-editor"];

for (const page of PAGES) {
  test(`tab-order 覆盖 ${page} 页`, () => {
    assert.match(
      BLOCK,
      new RegExp(`page:\\s*"${page}"`),
      `STATES 里没有 ${page} —— 这一页的键盘顺序就没人量了，而门禁不会告诉你`,
    );
  });
}

test("每个状态都有非空 name（否则报告里会出现「popup/」这种没法引用的行）", () => {
  const names = [...BLOCK.matchAll(/name:\s*"([^"]*)"/g)].map((m) => m[1]);
  assert.ok(names.length >= PAGES.length, `状态数 ${names.length} 太少`);
  for (const n of names) assert.ok(n.trim().length > 0, "存在空 name 的状态");
});

test("阳性对照还在，且三条判据都被它覆盖", () => {
  assert.match(BLOCK, /selfTest:\s*true/, "阳性对照被删了 —— 「0 违例」从此不可信");
  const expected = [...BLOCK.matchAll(/expectRules:\s*\[([^\]]*)\]/g)]
    .flatMap((m) => m[1].split(",").map((s) => s.trim().replace(/^"|"$/g, "")))
    .filter(Boolean);
  for (const rule of ["positive-tabindex", "nameless", "order-drift"]) {
    assert.ok(expected.includes(rule), `阳性对照没有覆盖判据 ${rule}`);
  }
});

test("枚举判据保留「视觉隐藏但可用」的放行，不许退回「0 尺寸直接判死」", () => {
  // 旧写法：`if (r.width <= 0 && r.height <= 0) return false;` —— 一行就能把
  // settings 的 10 个开关误判成不可达。放行条件必须与 focusProxy 绑在一起。
  assert.match(
    SRC,
    /r\.width <= 0 && r\.height <= 0 && !focusProxy\(el\)/,
    "枚举过滤条件丢了 focusProxy 放行 —— 视觉隐藏的原生控件会被误判成不可达",
  );
  assert.match(SRC, /function focusProxy\(/, "focusProxy 没了");
  // type=hidden 永远拿不到焦点，必须单独排除（它的 tabIndex 也是 0）
  assert.match(SRC, /el\.type === "hidden"/, "没有排除 input[type=hidden]");
});

test("证据里带 expectedKeys / visitedKeys（数字对不上时能复核）", () => {
  assert.match(SRC, /expectedKeys:/);
  assert.match(SRC, /visitedKeys:/);
});
