/**
 * 守护：AX 审计的判据本身（纯函数），以及朗读稿的「不念两遍」规则
 *
 * ## 为什么判据要单测
 *
 * `audit()` 决定「这条算不算缺陷」。它写错有两种后果，都很隐蔽：
 *
 * - **漏报**：树上明明有 3 个无名按钮，报 0 条 ⇒ 门禁绿，问题还在。
 * - **误报**：把正常结构判成缺陷 ⇒ 下一次有人改门禁让它「别那么严」，
 *   然后真的缺陷也跟着一起被放过。
 *
 * 真机审计只能证明「今天这四页没问题」，证明不了「判据本身对」。所以这里
 * 用合成 AX 树把每条规则的正反两面都钉住 —— 尤其反例（不该报的别报）。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  announce,
  audit,
  missingKeyboardPath,
  orderComparable,
  orderFindings,
  triState,
} from "./ax-tree-audit.mjs";

const REPO = fileURLToPath(new URL("../../", import.meta.url));

/** 本测试要钉的源码：有些护栏只能对着脚本本身断言（少一处调用、少一条守卫）。 */
const SRC = readFileSync(
  fileURLToPath(new URL("./ax-tree-audit.mjs", import.meta.url)),
  "utf-8",
);

/** 造一棵最小 AX 树。节点用简写，省得每个用例都写一堆 {}。 */
function tree(children) {
  const nodes = [
    { nodeId: "1", role: { value: "RootWebArea" }, name: { value: "test" }, childIds: [] },
  ];
  const add = (id, spec, parentId) => {
    const node = {
      nodeId: id,
      parentId,
      ignored: spec.ignored ?? false,
      role: { value: spec.role },
      name: spec.name ? { value: spec.name, sources: spec.nameSources } : { value: "" },
      properties: spec.props || [],
      childIds: [],
    };
    nodes.push(node);
    nodes.find((n) => n.nodeId === parentId)?.childIds.push(id);
    for (const c of spec.children || []) add(c.id, c, id);
    return id;
  };
  let i = 2;
  for (const c of children) {
    c.id = c.id || String(i++);
    add(c.id, c, "1");
  }
  return nodes;
}

const p = (name, value) => ({ name, value: { value } });

test("X1：可操作控件没有可访问名 ⇒ 拦截", () => {
  const nodes = tree([{ role: "button", name: "" }]);
  const r = audit(nodes);
  assert.equal(r.blocking.filter((b) => b.id === "X1-unnamed-control").length, 1);
});

test("X1 反例：有名字的控件不报（别把正常结构判成缺陷）", () => {
  const nodes = tree([{ role: "button", name: "运行 Pack" }]);
  const r = audit(nodes);
  assert.equal(r.blocking.length, 0);
});

test("X1 反例：容器类角色没名字不该报 —— 只有可操作角色才要求有名", () => {
  const nodes = tree([{ role: "generic", name: "" }, { role: "paragraph", name: "" }]);
  const r = audit(nodes);
  assert.equal(r.blocking.length, 0);
});

test("X2：h1 → h3 跳级 ⇒ 拦截", () => {
  const nodes = tree([
    { role: "heading", name: "标题一", props: [p("level", 1)] },
    { role: "heading", name: "标题三", props: [p("level", 3)] },
  ]);
  const r = audit(nodes);
  assert.equal(r.blocking.filter((b) => b.id === "X2-heading-skip").length, 1);
});

test("X2 反例：h1 → h2 → h3 连续不报", () => {
  const nodes = tree([
    { role: "heading", name: "一", props: [p("level", 1)] },
    { role: "heading", name: "二", props: [p("level", 2)] },
    { role: "heading", name: "三", props: [p("level", 3)] },
  ]);
  assert.equal(audit(nodes).blocking.length, 0);
});

test("X2：两个 h1 ⇒ 拦截（页面主旨不清）", () => {
  const nodes = tree([
    { role: "heading", name: "一", props: [p("level", 1)] },
    { role: "heading", name: "二", props: [p("level", 1)] },
  ]);
  const r = audit(nodes);
  assert.equal(r.blocking.filter((b) => b.id === "X2-multi-h1").length, 1);
});

test("X3：状态容器没有 live region ⇒ 拦截（这是本脚本存在的主要理由）", () => {
  const nodes = tree([{ role: "button", name: "x" }]);
  const r = audit(nodes, {
    statusContainers: [{ selector: "#status", liveRaw: null, text: "状态: 就绪" }],
  });
  const hit = r.blocking.filter((b) => b.id === "X3-status-not-live");
  assert.equal(hit.length, 1);
  assert.match(hit[0].detail, /#status/);
});

test("X3 反例：状态容器在 live region 里就不报", () => {
  const nodes = tree([{ role: "button", name: "x" }]);
  const r = audit(nodes, {
    statusContainers: [{ selector: "#status", liveRaw: "polite", text: "就绪" }],
  });
  assert.equal(r.blocking.length, 0);
});

test("X5：勾选类控件没有暴露 checked ⇒ 拦截", () => {
  const nodes = tree([{ role: "checkbox", name: "腾讯元宝" }]);
  const r = audit(nodes);
  assert.equal(r.blocking.filter((b) => b.id === "X5-state-missing").length, 1);
});

test("X5 反例：checked=false 也是「已暴露」，别把未选中当没状态", () => {
  const nodes = tree([{ role: "checkbox", name: "腾讯元宝", props: [p("checked", false)] }]);
  assert.equal(audit(nodes).blocking.length, 0);
});

test("X7：两个无名导航地标 ⇒ 提示（不是拦截）", () => {
  const nodes = tree([
    { role: "navigation", name: "" },
    { role: "navigation", name: "" },
  ]);
  const r = audit(nodes);
  assert.equal(r.blocking.length, 0);
  assert.equal(r.warn.filter((w) => w.id === "X7-unnamed-landmark").length, 1);
});

test("X8：名字只来自 placeholder ⇒ 提示", () => {
  const nodes = tree([
    { role: "textbox", name: "同一 prompt", nameSources: [{ type: "placeholder" }] },
  ]);
  const r = audit(nodes);
  assert.equal(r.warn.filter((w) => w.id === "X8-name-from-placeholder").length, 1);
});

test("X8 反例：名字来自 aria-label 不报", () => {
  const nodes = tree([
    { role: "textbox", name: "主题", nameSources: [{ type: "attribute", attribute: "aria-label" }] },
  ]);
  // 只断言「没有 X8」，不断言 warn 总数：这棵树没标题，会有一条 X2-no-heading 提示。
  // （第一版断言 warn.length===0，于是被那条无关提示带红 —— 正是「断言写过宽」的典型。）
  assert.equal(audit(nodes).warn.filter((w) => w.id === "X8-name-from-placeholder").length, 0);
});

test("★ X10：选中状态写进可访问名、同时又暴露 checked ⇒ 提示（同一件事念两遍）", () => {
  // 复刻 popup 实测到的那棵子树：CSS `::after { content: " · 已选" }` 进了名字。
  const nodes = tree([
    {
      role: "radio",
      name: "知识问答 · 已选 多平台并发查询 → 共识提取 → 灵魂注入",
      props: [p("checked", true)],
    },
  ]);
  const hits = audit(nodes).warn.filter((w) => w.id === "X10-state-in-name");
  assert.equal(hits.length, 1);
  assert.match(hits[0].detail, /checked=true/);
});

test("X10 反例：名字干净、状态只由 checked 承担 ⇒ 不报（修复后的真实形状）", () => {
  const nodes = tree([
    { role: "radio", name: "知识问答 多平台并发查询 → 共识提取 → 灵魂注入", props: [p("checked", true)] },
  ]);
  assert.equal(audit(nodes).warn.filter((w) => w.id === "X10-state-in-name").length, 0);
});

test("X10 反例：没有 checked 状态的元素在名字里写「已选」不算重复", () => {
  // 普通卡片没有原生状态可担，名字是唯一表达方式 —— 不能当作缺陷拦下。
  const nodes = tree([{ role: "generic", name: "知识问答 · 已选" }]);
  assert.equal(audit(nodes).warn.filter((w) => w.id === "X10-state-in-name").length, 0);
});

test("X10 反例：状态词只是名字的一部分（「已选模板」「清除已选项」）不报", () => {
  const nodes = tree([
    { role: "radio", name: "已选模板", props: [p("checked", true)] },
    { role: "radio", name: "清除已选项", props: [p("checked", false)] },
  ]);
  assert.equal(audit(nodes).warn.filter((w) => w.id === "X10-state-in-name").length, 0);
});

test("★ triState：CDP 的三态属性是字符串（不是布尔），必须归一", () => {
  // 真实 CDP 节点长这样：{"name":"checked","value":{"type":"tristate","value":"true"}}
  // 手写夹具如果只用布尔，就会测出一个浏览器不产出的形状 —— 单测全绿、产品从未生效。
  assert.equal(triState("true"), true);
  assert.equal(triState("false"), false);
  assert.equal(triState("mixed"), "mixed");
  assert.equal(triState(true), true); // 夹具写布尔也得继续支持
  assert.equal(triState(false), false);
  assert.equal(triState(undefined), undefined);
});

test("★ 朗读稿：checked 是字符串 \"true\" 时也要念「已选中」（此前真实页面一次都没念过）", () => {
  const nodes = tree([{ role: "radio", name: "知识问答", props: [p("checked", "true")] }]);
  const { lines } = announce(nodes);
  assert.ok(lines.some((l) => l.includes("已选中")), `朗读稿里没有「已选中」：\n${lines.join("\n")}`);
});

test("★ X10 用真实形状（checked 为字符串）也能咬住", () => {
  const nodes = tree([
    {
      role: "radio",
      name: "知识问答 · 已选 多平台并发查询 → 共识提取 → 灵魂注入",
      props: [p("checked", "true")],
    },
  ]);
  assert.equal(audit(nodes).warn.filter((w) => w.id === "X10-state-in-name").length, 1);
});

test("朗读稿：名字来自内容的按钮不再重复念它的文本子节点", () => {
  const nodes = tree([
    {
      role: "button",
      name: "刷新",
      nameSources: [{ type: "contents" }],
      children: [{ role: "StaticText", name: "刷新" }],
    },
  ]);
  const { lines } = announce(nodes);
  assert.equal(lines.filter((l) => l.includes("刷新")).length, 1, "「刷新」被念了两遍");
});

test("朗读稿：ignored 节点自身不念，但它的子节点要提上来", () => {
  const nodes = tree([
    {
      role: "generic",
      name: "",
      ignored: true,
      children: [{ role: "StaticText", name: "看得见的字" }],
    },
  ]);
  const { lines } = announce(nodes);
  assert.ok(
    lines.some((l) => l.includes("看得见的字")),
    "ignored 容器的文本整段消失了 —— 屏幕阅读器不会这样",
  );
});

test("朗读稿：勾选与禁用状态要念出来", () => {
  const nodes = tree([
    { role: "checkbox", name: "腾讯元宝", props: [p("checked", true)] },
    { role: "button", name: "并发注入", props: [p("disabled", true)] },
  ]);
  const { lines } = announce(nodes);
  assert.ok(lines.some((l) => l.includes("已选中")));
  assert.ok(lines.some((l) => l.includes("不可用")));
});

// ── 接线守卫：门禁不接进默认链，等于没有 ─────────────────────────
//
// 「写了脚本但没人跑」是本项目反复出现的形态：axe 审计跑过一次就再没进回归，
// 三个月后状态栏又长出「不播报」的毛病而没人知道。这两条把接线本身钉住。

function scripts() {
  return JSON.parse(readFileSync(resolve(REPO, "package.json"), "utf8")).scripts || {};
}

test("★ test:all 必须包含 gate:ax —— 否则这套门禁会静默腐烂", () => {
  const s = scripts();
  assert.match(
    s["test:all"] || "",
    /gate:ax/,
    "test:all 没跑 gate:ax：AX 树门禁退化成「写了但没人跑」，下次回归不会发现播报区丢了",
  );
  assert.ok(s["gate:ax"], "gate:ax 脚本不存在");
});

test("★ gate:ax 必须带 --gate —— 否则每次跑门禁都弄脏被跟踪的证据文件", () => {
  const s = scripts();
  assert.match(
    s["gate:ax"],
    /ax-tree-audit\.mjs --gate/,
    "gate:ax 少了 --gate：每次跑都会改写 collaboration/results 下的证据 JSON，" +
      "门禁跑得越勤 diff 噪音越大，最后没人愿意跑",
  );
});

test("★ gate:ax 必须先 build —— 跑的必须是当前源码构建出来的 dist", () => {
  const s = scripts();
  assert.match(
    s["gate:ax"],
    /node build\.js &&/,
    "gate:ax 没有先 build：审的是上一次的 dist，改了 HTML 却看不到变化（假绿）",
  );
});


// ── X9：鼠标能点、键盘到不了（N112）─────────────────────────────
//
// 这条判据是七条「同时成立」的合取，任何一条不满足就该放过。所以用表驱动，
// 每条只破坏一个条件 —— 反例比正例更重要：误报会让人去给容器委托加 tabindex。

/** 一个「典型缺陷」的完整事实：div + click + 手型光标 + 不可聚焦 + 无键盘后代。 */
function badFacts(over = {}) {
  return {
    hasClickListener: true,
    tag: "div",
    role: null,
    tabIndex: -1,
    hasFocusableDescendant: false,
    cursor: "pointer",
    hasHref: false,
    ariaHidden: null,
    ...over,
  };
}

test("X9：div + click + 手型光标 + 键盘无入口 ⇒ 判缺陷", () => {
  assert.equal(missingKeyboardPath(badFacts()), true);
});

test("X9 反例：没有 click 监听 ⇒ 不判（光有 cursor:pointer 不算）", () => {
  assert.equal(missingKeyboardPath(badFacts({ hasClickListener: false })), false);
});

test("X9 反例：原生按钮/输入框 ⇒ 不判", () => {
  for (const tag of ["button", "input", "select", "textarea", "summary"]) {
    assert.equal(missingKeyboardPath(badFacts({ tag })), false, tag);
  }
});

test("X9 反例：<a> 有 href 才算原生交互，没 href 的 a 仍要查", () => {
  assert.equal(missingKeyboardPath(badFacts({ tag: "a", hasHref: true })), false);
  assert.equal(missingKeyboardPath(badFacts({ tag: "a", hasHref: false })), true);
});

test("X9 反例：有交互型 role ⇒ 不判（作者已声明它是控件）", () => {
  assert.equal(missingKeyboardPath(badFacts({ role: "button" })), false);
});

test("X9 反例：自己可聚焦（tabIndex>=0）⇒ 不判", () => {
  assert.equal(missingKeyboardPath(badFacts({ tabIndex: 0 })), false);
});

test("X9 反例：内部有可聚焦后代 ⇒ 不判（键盘另有入口）", () => {
  assert.equal(missingKeyboardPath(badFacts({ hasFocusableDescendant: true })), false);
});

test("X9 反例：光标不是手型 ⇒ 不判（这是容器委托的常态，防误报的关键一条）", () => {
  assert.equal(missingKeyboardPath(badFacts({ cursor: "auto" })), false);
});

test("X9 反例：aria-hidden 的装饰层 ⇒ 不判", () => {
  assert.equal(missingKeyboardPath(badFacts({ ariaHidden: "true" })), false);
});

test("X9 反例：html / body 是事件委托根，不判", () => {
  assert.equal(missingKeyboardPath(badFacts({ tag: "html" })), false);
  assert.equal(missingKeyboardPath(badFacts({ tag: "body" })), false);
});

/* ────────────────────────────────────────────────────────────────
 * X11：朗读顺序 vs 视觉顺序（2026-11-27 补）
 *
 * 这条判据的第一版在真机上「0 违例」，看起来页面很干净 —— 实际是判据
 * 把控件也算进去了，于是把「卡片右上角的删除/编辑」这类正常布局全判成错位。
 * 下面既有正例，也把它误报过的**真实形状**钉成反例。
 * ──────────────────────────────────────────────────────────────── */

/** 造一条朗读条目：只有 role / name / top 是判据真正看的东西 */
const item = (role, name, top, extra = {}) => ({
  role,
  name,
  rect: top === null ? undefined : { top, left: 0, width: 100, height: 20 },
  ...extra,
});

test("★ X11：内容条目在视觉上往回跳 ⇒ 拦截", () => {
  const found = orderFindings([
    item("heading", "账号设置", 40),
    item("StaticText", "第一段说明", 100),
    item("StaticText", "页脚版权", 20), // 视觉在页首，却读在最后
  ]);
  assert.equal(found.length, 1);
  assert.equal(found[0].id, "X11-reading-order-jump");
  assert.match(found[0].detail, /页脚版权/);
  assert.match(found[0].detail, /第一段说明/);
});

test("X11 反例：一路向下的正常页面不报", () => {
  const found = orderFindings([
    item("heading", "标题", 40),
    item("StaticText", "说明一", 100),
    item("StaticText", "说明二", 160),
    item("StaticText", "说明三", 240),
  ]);
  assert.equal(found.length, 0);
});

test("X11 反例：同一行并排（top 相同）不报", () => {
  assert.equal(
    orderFindings([item("StaticText", "左栏", 120), item("StaticText", "右栏", 120)]).length,
    0,
  );
});

test("★ X11 反例：卡片右上角的操作按钮不报（实测形状，第一版就误报在这里）", () => {
  // pack-editor 的真实 DOM 序：勾选 → h2 标题 → p 描述 → span 徽标 → 删除 → 编辑；
  // 视觉上「删除/编辑」贴卡片右侧，top 比徽标高 40px 左右。这是「内容先于操作」
  // 的常规读法，不是缺陷 —— 控件顺序由 X6 负责。
  const found = orderFindings([
    item("heading", "AI协作系统介绍文案", 150),
    item("StaticText", "生成AI协作系统的介绍文案", 175),
    item("StaticText", "自定义", 219),
    item("button", "删除", 177),
    item("button", "编辑", 177),
  ]);
  assert.equal(found.length, 0);
});

test("X11 反例：播报区在页首、DOM 最后 不报（念的时机由变化决定，不由文档序）", () => {
  const found = orderFindings([
    item("StaticText", "很靠下的一句话", 1538),
    item("status", "", 20, { live: "polite" }),
  ]);
  assert.equal(found.length, 0);
});

test("X11：容差内的小抖动不报，超过容差才报", () => {
  assert.equal(
    orderFindings([item("StaticText", "甲", 200), item("StaticText", "乙", 190)]).length,
    0,
  );
  assert.equal(
    orderFindings([item("StaticText", "甲", 200), item("StaticText", "乙", 150)]).length,
    1,
  );
});

test("X11：拿不到坐标的条目不参与，也不会崩", () => {
  assert.equal(
    orderFindings([item("StaticText", "甲", null), item("StaticText", "乙", 50)]).length,
    0,
  );
});

test("★ X11 用「历史最低点」当基线：一处错位只报一次，不连累后面每条", () => {
  // 若按「上一条」比，乙(100) 之后的丙(120) 会因为 floor 降到 100 而不报；
  // 若按「历史最大」比，丙(120) 不小于 200-24 所以不报 —— 两种写法这里都对。
  // 关键是：错位那一条只产生 1 条报告，而不是把后面全标红。
  const found = orderFindings([
    item("StaticText", "甲", 400),
    item("StaticText", "乙", 100),
    item("StaticText", "丙", 120),
  ]);
  assert.equal(found.length, 1);
});

test("★ orderComparable：计数与判定必须同一口径", () => {
  assert.equal(orderComparable(item("StaticText", "正文", 100)), true);
  assert.equal(orderComparable(item("heading", "标题", 100)), true);
  assert.equal(orderComparable(item("button", "按钮", 100)), false);
  assert.equal(orderComparable(item("checkbox", "勾选", 100)), false);
  assert.equal(orderComparable(item("status", "", 100, { live: "polite" })), false);
  assert.equal(orderComparable(item("StaticText", "没坐标", null)), false);
});

test("★ 源码：X11 必须被「默认页」与「选中态」两处都调用（第一版漏了后者）", () => {
  const calls = SRC.match(/await orderCheck\(/g) || [];
  assert.ok(
    calls.length >= 2,
    `orderCheck 只被调用 ${calls.length} 次 —— popup 选中态那一轮会静默不跑 X11，报告里却仍算 PASS`,
  );
});

test("★ 源码：X11 必须有覆盖率守卫（拿不到坐标就抛错，而不是 0 违例）", () => {
  assert.match(SRC, /coverage < 0\.5/, "覆盖率守卫没了 —— X11 会在「一条坐标都没拿到」时假绿");
});

test("★ 源码：阳性对照注入的必须是内容，不是控件（控件已被判据排除）", () => {
  const start = SRC.indexOf("async function orderSelfTest");
  assert.notEqual(start, -1, "阳性对照函数没了 —— X11 的「0 违例」从此不可信");
  const seg = SRC.slice(start, start + 2000);
  assert.match(seg, /createElement\("p"\)/, "阳性对照没有注入段落内容");
  assert.match(seg, /insertBefore/, "阳性对照没有真的插进页面");
  assert.doesNotMatch(
    seg,
    /getElementById\("openSettingsBtn"\)/,
    "阳性对照又改回注入按钮了 —— 按钮被判据排除，测不到任何东西",
  );
});

test("★ 源码：阳性对照失败必须是退出码 2（审计坏了 ≠ 页面通过）", () => {
  assert.match(SRC, /if \(!orderSelfTestPassed\) process\.exitCode = 2;/);
});
