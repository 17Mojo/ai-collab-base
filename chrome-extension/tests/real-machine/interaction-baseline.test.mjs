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

/* ───────── 收编审批痕迹 ───────── */

import { BASELINE_HISTORY_LIMIT, MIN_REASON_LENGTH, describeBaselineMeta, planBaselineUpdate, relaxationReasons } from "./interaction-baseline.mjs";

const REQ = (over = {}) => ({ runStates: ALL, pageArg: null, by: "tester", gitHead: "abc1234", ...over });
const ITEMS = (verdicts) =>
  Object.entries(verdicts).map(([el, verdict]) => ({ state: "s1", el, verdict }));

test("纯同步（全 ok、无增删）不强制理由 —— 逼人写「无变化」只会训练出敷衍", () => {
  const prev = B(ITEMS({ a: "ok", b: "ok" }));
  const cur = ITEMS({ a: "ok", b: "ok" });
  const diff = diffBaseline(prev, cur, ALL);
  assert.deepEqual(relaxationReasons(diff), []);
  const r = planBaselineUpdate({ current: cur, previous: prev, diff, request: REQ() });
  assert.equal(r.ok, true);
  assert.match(r.baseline.meta.reason, /同步/);
});

test("★ 有变差却不写理由 → 拒绝（这是「把回退当新常态」的唯一闸口）", () => {
  const prev = B(ITEMS({ a: "ok" }));
  const cur = ITEMS({ a: "gap" });
  const diff = diffBaseline(prev, cur, ALL);
  assert.deepEqual(relaxationReasons(diff), ["1 项变差"]);
  const r = planBaselineUpdate({ current: cur, previous: prev, diff, request: REQ() });
  assert.equal(r.ok, false);
  assert.match(r.error, /--reason/);
});

test("变差 + 理由够长 → 放行，且理由写进 meta", () => {
  const prev = B(ITEMS({ a: "ok" }));
  const cur = ITEMS({ a: "gap" });
  const diff = diffBaseline(prev, cur, ALL);
  const r = planBaselineUpdate({
    current: cur,
    previous: prev,
    diff,
    request: REQ({ reason: "这轮把执行按钮改成异步，失败态暂时没有可观察信号，已开 N199 跟踪" }),
  });
  assert.equal(r.ok, true);
  assert.match(r.baseline.meta.reason, /N199/);
  assert.deepEqual(r.baseline.meta.accepted_non_ok, [{ state: "s1", el: "a", verdict: "gap" }]);
});

test("理由长度卡在边界上：差一个字也不放行", () => {
  const prev = B(ITEMS({ a: "ok" }));
  const cur = ITEMS({ a: "gap" });
  const diff = diffBaseline(prev, cur, ALL);
  const short = "x".repeat(MIN_REASON_LENGTH - 1);
  assert.equal(planBaselineUpdate({ current: cur, previous: prev, diff, request: REQ({ reason: short }) }).ok, false);
  const exact = "y".repeat(MIN_REASON_LENGTH);
  assert.equal(planBaselineUpdate({ current: cur, previous: prev, diff, request: REQ({ reason: exact }) }).ok, true);
  // 只有空白字符等于没写
  assert.equal(planBaselineUpdate({ current: cur, previous: prev, diff, request: REQ({ reason: "        " }) }).ok, false);
});

test("新增非 ok / 元素消失 也都要理由", () => {
  const prev1 = B(ITEMS({ a: "ok" }));
  const cur1 = [...ITEMS({ a: "ok" }), { state: "s1", el: "新按钮", verdict: "blind" }];
  const d1 = diffBaseline(prev1, cur1, ALL);
  assert.deepEqual(relaxationReasons(d1), ["1 个新增元素非 ok"]);
  assert.equal(planBaselineUpdate({ current: cur1, previous: prev1, diff: d1, request: REQ() }).ok, false);

  const cur2 = [];
  const d2 = diffBaseline(prev1, cur2, ALL);
  assert.deepEqual(relaxationReasons(d2), ["1 项从基线消失"]);
  assert.equal(planBaselineUpdate({ current: cur2, previous: prev1, diff: d2, request: REQ() }).ok, false);
});

test("history 追加在前、超限截断 —— 且旧条目不丢理由", () => {
  let prev = B(ITEMS({ a: "ok" }));
  prev.meta = { by: "older", reason: "第一任" };
  let cur = prev.items;
  let diff = diffBaseline(prev, cur, ALL);
  let r = planBaselineUpdate({ current: cur, previous: prev, diff, request: REQ({ reason: "第二任收编，全 ok" }) });
  let lastReason = "";
  for (let i = 0; i < BASELINE_HISTORY_LIMIT + 3; i++) {
    prev = r.baseline;
    cur = prev.items;
    diff = diffBaseline(prev, cur, ALL);
    lastReason = `第 ${i + 3} 次收编，全 ok`;
    r = planBaselineUpdate({ current: cur, previous: prev, diff, request: REQ({ reason: lastReason }) });
  }
  assert.equal(r.baseline.meta.history.length, BASELINE_HISTORY_LIMIT);
  // 最新一条在最前
  assert.equal(r.baseline.meta.history[0].reason, lastReason);
  // 顶层 meta 只留最近一次，读的人不必翻数组
  assert.equal(r.baseline.meta.by, "tester");
  assert.equal(r.baseline.meta.reason, lastReason);
  // 截断丢掉的是**最旧**的，不是最新几条
  assert.ok(
    !r.baseline.meta.history.some((h) => h.reason === "第一任"),
    "最旧的记录应被截掉",
  );
});

test("单页收编只替换本页状态，其余沿用 —— 且 history 记下这次覆盖了哪些状态", () => {
  const prev = B([
    { state: "s1", el: "a", verdict: "ok" },
    { state: "s2", el: "b", verdict: "ok" },
  ]);
  const cur = [{ state: "s1", el: "a", verdict: "warn" }];
  const diff = diffBaseline(prev, cur, new Set(["s1"]));
  const r = planBaselineUpdate({
    current: cur,
    previous: prev,
    diff,
    request: REQ({ runStates: new Set(["s1"]), pageArg: "s1", reason: "单页重跑，a 变成 warn 属已知" }),
  });
  assert.equal(r.ok, true);
  const states = r.baseline.items.map((x) => x.state).sort();
  assert.deepEqual(states, ["s1", "s2"], "s2 必须保留");
  assert.deepEqual(r.baseline.meta.history[0].states, ["s1"]);
  assert.equal(r.baseline.meta.history[0].pageArg, "s1");
});

test("describeBaselineMeta：旧格式要明说「没有审批记录」，不许静默", () => {
  const lines = describeBaselineMeta(undefined);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /没有审批记录/);
  assert.match(describeBaselineMeta({ at: "x", items: [] })[0], /没有审批记录/);
});

test("describeBaselineMeta：说清是谁、何时、为什么，以及接受了多少条", () => {
  const prev = B(ITEMS({ a: "ok", b: "ok" }));
  const cur = ITEMS({ a: "blind", b: "warn" });
  const diff = diffBaseline(prev, cur, ALL);
  const r = planBaselineUpdate({
    current: cur,
    previous: prev,
    diff,
    request: REQ({ reason: "两个按钮都是幂等的，已人工确认" }),
  });
  const text = describeBaselineMeta(r.baseline.meta).join("\n");
  assert.match(text, /by tester/);
  assert.match(text, /abc1234/);
  assert.match(text, /两个按钮都是幂等的/);
  assert.match(text, /本轮接受的非 ok：2 条（blind 1 · warn 1）/);
});

test("★ meta 必须自带 at —— 否则打印出「收编于 ?」，一条说不出时间的审批等于没审批", () => {
  const prev = B(ITEMS({ a: "ok" }));
  const cur = ITEMS({ a: "ok" });
  const r = planBaselineUpdate({
    current: cur,
    previous: prev,
    diff: diffBaseline(prev, cur, ALL),
    request: REQ(),
  });
  // 三层时间戳必须一致：顶层（diff 对比用）、history（逐次追溯）、meta（打印用）
  assert.equal(r.baseline.meta.at, r.baseline.at);
  assert.equal(r.baseline.meta.at, r.baseline.meta.history[0].at);
  const first = describeBaselineMeta(r.baseline.meta)[0];
  assert.ok(!first.includes("收编于 ?"), `实际打印：${first}`);
  assert.match(first, /收编于 \d{4}-\d{2}-\d{2}T[\d:.]+Z/);
});
