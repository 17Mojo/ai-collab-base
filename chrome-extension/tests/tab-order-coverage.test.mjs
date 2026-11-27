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
 * 另有几条钉的是**判据本身**（它们是这份文件真正值钱的部分）：
 * - 阳性对照必须还在（否则「0 违例」在探针坏掉时同样成立）；
 * - 「尺寸为 0 直接判死」这个过滤条件不许被写回来 —— 它会把视觉隐藏的原生控件
 *   （`opacity:0` + 兄弟节点承担外观）误判成不可达，2026-11-27 实测一次造出
 *   11 条假违例；
 * - 「焦点可见」判据不许退回单点判据（只看 outline 宽度），也不许把 outline
 *   的四个属性平铺进指纹（`outline-offset` 会单独变化，制造「样式变了」的假象，
 *   2026-11-27 阳性对照当场抓到过一次）；
 * - 取代理的层不许扩散到「隔壁任意兄弟」—— 邻居换样式会把「没有焦点环」
 *   掩盖成「有变化」；
 * - 基线必须在 `blur()` 之后采（否则刚被 focus 过的元素基线自带焦点样式）。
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

/** 按名字切一个函数的源码（从 `function name(` 到与之配对的 `}`） */
function fnBody(name) {
  const start = SRC.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `找不到函数 ${name}`);
  let depth = 0;
  for (let i = SRC.indexOf("{", start); i < SRC.length; i += 1) {
    if (SRC[i] === "{") depth += 1;
    else if (SRC[i] === "}") {
      depth -= 1;
      if (depth === 0) return SRC.slice(start, i + 1);
    }
  }
  throw new Error(`函数 ${name} 没有闭合`);
}

/** 阳性对照声明它覆盖了哪几条判据 */
function expectedRules() {
  return [...BLOCK.matchAll(/expectRules:\s*\[([^\]]*)\]/g)]
    .flatMap((m) => m[1].split(",").map((s) => s.trim().replace(/^"|"$/g, "")))
    .filter(Boolean);
}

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

test("阳性对照还在，且四条判据都被它覆盖", () => {
  assert.match(BLOCK, /selfTest:\s*true/, "阳性对照被删了 —— 「0 违例」从此不可信");
  const expected = expectedRules();
  for (const rule of ["positive-tabindex", "nameless", "order-drift", "no-focus-indicator"]) {
    assert.ok(expected.includes(rule), `阳性对照没有覆盖判据 ${rule}`);
  }
});

test("阳性对照必须真的注入「无焦点指示」样本（判据不能只写在 expectRules 里）", () => {
  // 这一条是 2026-11-27 的教训：新加的判据先在真机上 0 违例，看起来很漂亮，
  // 其实是「永远绿」—— 注入一个焦点前后一模一样的控件之后才暴露出来。
  // 所以「expectRules 里写了」不算，必须真的往页面里塞一个这样的元素。
  // 只断言「出现过 selftest-nofocus 这个串」不够：样式规则里也有一份，
  // 把元素的 className 改掉之后串照样在，护栏仍然是绿的（注入验证时实测到）。
  // 所以要钉住「造了个元素、挂上这个类、并且真的塞进页面」三步。
  assert.match(BLOCK, /className = "selftest-nofocus"/, "没有造出无焦点指示的样本元素");
  assert.match(BLOCK, /appendChild\(nf\)/, "样本元素没有塞进页面 —— 走查永远遇不到它");
  assert.match(BLOCK, /outline:\s*none !important/, "样本没有把 outline 钉死");
  assert.match(BLOCK, /box-shadow:\s*none !important/, "样本没有把 box-shadow 钉死");
});

test("「焦点可见」判据保留三层比对，且代理层不许扩散到隔壁兄弟", () => {
  // 只比自身会漏掉视觉隐藏控件（焦点环画在兄弟 .slider 上）；
  // 但无条件把 focusProxy 拉进来又会把「隔壁无关邻居」当成一层 ——
  // 邻居随便换点样式就能把「没有焦点环」掩盖成「有变化」，是静默假绿。
  assert.match(SRC, /function focusLayers\(/, "focusLayers 没了");
  assert.match(
    SRC,
    /if \(!visibleBox\(el\)\) \{[\s\S]{0,200}?focusProxy\(el\)/,
    "focusLayers 无条件取代理 —— 会把隔壁兄弟算成一层，掩盖真的缺失焦点环",
  );
  assert.match(SRC, /el\.parentElement/, "focusLayers 没把父级（:focus-within）算进来");
});

test("outline 指纹必须条件化，不许把 outline-offset 平铺进指纹", () => {
  // outline-style:none 时 offset 仍可能被 :focus-visible 规则改成 2px，
  // 一个像素都没画，指纹却「变了」⇒ 判据永远抓不到东西。
  assert.match(SRC, /function outlinePrint\(/, "outline 指纹没有条件化（outlinePrint 缺失）");
  assert.match(
    SRC,
    /outlineStyle !== "none" && parseFloat\(cs\.outlineWidth\) > 0/,
    "outlinePrint 没有判「真的画出来了」",
  );
  // 只在 styleFingerprint 体内禁平铺：outlinePrint 里本来就该把四项拼起来
  assert.doesNotMatch(
    fnBody("styleFingerprint"),
    /cs\.outlineOffset/,
    "outline 四项又被平铺回指纹里了 —— 会造出 outline-offset 单独变化的假绿",
  );
});

test("基线在 blur 之后采（否则刚 focus 过的元素基线自带焦点样式）", () => {
  const enumIdx = SRC.indexOf("const ENUMERATE_EXPR");
  assert.notEqual(enumIdx, -1, "找不到 ENUMERATE_EXPR");
  const tail = SRC.slice(enumIdx);
  const blurAt = tail.indexOf("activeElement.blur()");
  const baseAt = tail.indexOf("baseline: layerPrints(el)");
  assert.notEqual(blurAt, -1, "枚举时没有先 blur —— 基线可能带着焦点样式");
  assert.notEqual(baseAt, -1, "没有采基线");
  assert.ok(blurAt < baseAt, "先采基线再 blur —— 整条判据会恒为假绿");
});

test("Tab 之后要等过渡落地（.toggle 有 transition: 0.3s）", () => {
  const walkIdx = SRC.indexOf("async function walkTabOrder");
  assert.notEqual(walkIdx, -1, "找不到 walkTabOrder");
  const seg = SRC.slice(walkIdx, walkIdx + 1200);
  assert.match(seg, /waitForTimeout\(\d+\)/, "Tab 之后没有等待 —— 会读到过渡起点，等于永远「没变化」");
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
