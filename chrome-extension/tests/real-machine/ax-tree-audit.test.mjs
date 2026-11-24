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

import { announce, audit } from "./ax-tree-audit.mjs";

const REPO = fileURLToPath(new URL("../../", import.meta.url));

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
