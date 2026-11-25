import { test } from "node:test";
import assert from "node:assert/strict";

import { VERDICT_RANK, diffBaseline, gateViolations, itemKey } from "./interaction-baseline.mjs";

/**
 * 为什么要给「比对逻辑」写单测：
 * 它决定要不要拦一次发布。埋在 1100 行的浏览器脚本里，每个分支都只能靠真跑一轮
 * 11 分钟来验 —— 而「变差被吞掉」这种缺陷的症状恰恰是**门禁变绿**，
 * 真跑根本看不出来。
 */

const B = (items) => ({ at: "2026-11-25T00:00:00.000Z", items });
const ALL = new Set(["s1", "s2"]);

test("无基线返回 null —— 不是「全绿」", () => {
  assert.equal(diffBaseline(null, [{ state: "s1", el: "a", verdict: "ok" }], ALL), null);
  assert.equal(diffBaseline({ items: [] }, [{ state: "s1", el: "a", verdict: "ok" }], ALL), null);
  // 关键：没有基线时门禁必须拦，而不是放行
  assert.deepEqual(gateViolations(null), ["没有基线可比（先跑一轮 --update-baseline）"]);
});

test("完全一致 → 四项皆空，门禁通过", () => {
  const cur = [
    { state: "s1", el: "a", verdict: "ok" },
    { state: "s1", el: "b", verdict: "blind" },
  ];
  const d = diffBaseline(B(cur), cur, ALL);
  assert.deepEqual([d.added, d.gone, d.worse, d.better], [[], [], [], []]);
  assert.deepEqual(gateViolations(d), []);
});

test("★ ok → blind 判变差（这是最容易漏的一类：绝对结论里 blind 本来就有）", () => {
  const d = diffBaseline(
    B([{ state: "s1", el: "a", verdict: "ok" }]),
    [{ state: "s1", el: "a", verdict: "blind" }],
    ALL,
  );
  assert.equal(d.worse.length, 1);
  assert.equal(d.worse[0].was, "ok");
  assert.deepEqual(gateViolations(d), ["1 项变差"]);
});

test("blind → warn 判变好（有信号了），不拦", () => {
  const d = diffBaseline(
    B([{ state: "s1", el: "a", verdict: "blind" }]),
    [{ state: "s1", el: "a", verdict: "warn" }],
    ALL,
  );
  assert.equal(d.better.length, 1);
  assert.equal(d.worse.length, 0);
  assert.deepEqual(gateViolations(d), []);
});

test("等级序：blind 排在 warn 之后（没信号比「可疑」更该被看见）", () => {
  assert.ok(VERDICT_RANK.blind > VERDICT_RANK.warn);
  assert.ok(VERDICT_RANK.gap > VERDICT_RANK.blind);
  const d = diffBaseline(
    B([{ state: "s1", el: "a", verdict: "warn" }]),
    [{ state: "s1", el: "a", verdict: "blind" }],
    ALL,
  );
  assert.equal(d.worse.length, 1);
});

test("新增元素：ok 放行，非 ok 拦（新控件一上来就没信号，得有人看）", () => {
  const d1 = diffBaseline(B([{ state: "s1", el: "a", verdict: "ok" }]), [
    { state: "s1", el: "a", verdict: "ok" },
    { state: "s1", el: "新按钮", verdict: "ok" },
  ], ALL);
  assert.equal(d1.added.length, 1);
  assert.deepEqual(gateViolations(d1), []);

  const d2 = diffBaseline(B([{ state: "s1", el: "a", verdict: "ok" }]), [
    { state: "s1", el: "a", verdict: "ok" },
    { state: "s1", el: "新按钮", verdict: "gap" },
  ], ALL);
  assert.deepEqual(gateViolations(d2), ["1 个新增元素一上来就不是 ok"]);
});

test("消失也拦，且提示最可能的原因（改选择器 / 改文案）", () => {
  const d = diffBaseline(B([{ state: "s1", el: "旧按钮", verdict: "ok" }]), [], ALL);
  assert.equal(d.gone.length, 1);
  const v = gateViolations(d);
  assert.equal(v.length, 1);
  assert.match(v[0], /选择器或文案改了/);
});

test("★ 单页跑只比这一页：其余状态不许显示成「消失」", () => {
  const base = B([
    { state: "s1", el: "a", verdict: "ok" },
    { state: "s2", el: "b", verdict: "ok" },
  ]);
  // 只跑了 s1
  const d = diffBaseline(base, [{ state: "s1", el: "a", verdict: "ok" }], new Set(["s1"]));
  assert.deepEqual(d.gone, [], "把没跑的状态算成消失 = 一次单页跑就把基线读成半残");
  assert.deepEqual(d.compared_states, ["s1"]);
  assert.deepEqual(gateViolations(d), []);
});

test("未知等级不静默吞掉：认不出就按「变了」报出来", () => {
  const d = diffBaseline(
    B([{ state: "s1", el: "a", verdict: "ok" }]),
    [{ state: "s1", el: "a", verdict: "weird" }],
    ALL,
  );
  assert.equal(d.worse.length, 1, "拼错的等级必须进 worse，不许因为查不到 rank 就跳过");
});

test("元素键含状态：同名元素在两个状态里是两条记录", () => {
  assert.notEqual(itemKey({ state: "s1", el: "saveBtn" }), itemKey({ state: "s2", el: "saveBtn" }));
  const d = diffBaseline(
    B([{ state: "s1", el: "saveBtn", verdict: "ok" }]),
    [
      { state: "s1", el: "saveBtn", verdict: "ok" },
      { state: "s2", el: "saveBtn", verdict: "gap" },
    ],
    ALL,
  );
  assert.equal(d.added.length, 1, "s2 的 saveBtn 应算新增，不该与 s1 的互相抵消");
});
