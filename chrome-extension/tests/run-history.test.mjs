/**
 * 执行历史的契约测试
 *
 * ## 这个文件在守什么（2026-11-24 验收留下的缺口）
 *
 * `PACK-CHAIN-ACCEPTANCE-2026-11-24.md` §9 第 2 条：
 *
 *   > **多次执行的产出归档不存在。** 现在 `lastOutputs` 只有一份，第二次执行
 *   > 覆盖第一次（T9 验证的是「不残留」，这是对的），但用户想留住三次执行的产出，
 *   > 只能每次手动导出三次。
 *
 * popup 那份「只留最后一次」是**对的**（旧产出冒充本轮更糟），所以修复方向不是
 * 改 popup，而是让后台记账。判据按本轮已确立的三条原则设计：
 *
 *   1. **落盘而不落返回值** —— 「记了几条」要在 storage 里数，不看 `recordRun()` 的返回；
 *   2. **上限要能验证淘汰** —— 只看「存进去了」的话，一个不淘汰的实现也能全绿，
 *      所以第 21 次要断言**最老那条真的没了**；
 *   3. **截断要留下证据** —— 产出被扔掉了，记录里必须有 `outputs_truncated`
 *      和原大小，否则用户会以为「这次执行本来就没产出」。
 *
 * ## 边界
 *
 * 纯函数（造记录 / 压尺寸 / 追加）直接调；storage 层用 `chrome.storage.local`
 * 的存根；消息接线（`GET_RUN_HISTORY` / `CLEAR_RUN_HISTORY`）走**真的**
 * service-worker 分发器 —— 消息类型写错一个字母，只有在这里才抓得到。
 *
 * 用法：node --test tests/run-history.test.mjs
 */

import test from "node:test";
import assert from "node:assert/strict";

const captured = {};
const store = {};

globalThis.chrome = {
  runtime: {
    onInstalled: { addListener(fn) { captured.onInstalled = fn; } },
    onMessage: { addListener(fn) { captured.onMessage = fn; } },
  },
  tabs: {
    onUpdated: { addListener() {} },
    query: async () => [],
    sendMessage: async () => ({ success: true }),
  },
  storage: {
    onChanged: { addListener() {} },
    local: {
      async get(keys) {
        const out = {};
        for (const k of [].concat(keys || [])) {
          if (k in store) out[k] = store[k];
        }
        return out;
      },
      async set(obj) {
        Object.assign(store, obj);
      },
    },
  },
};

const MOD = await import("../src/background/run-history.js");
const {
  RUN_HISTORY_KEY,
  MAX_RUN_HISTORY,
  MAX_RUN_RECORD_BYTES,
  buildRunRecord,
  capRecordSize,
  appendRunRecord,
  readRunHistory,
  recordRun,
  clearRunHistory,
} = MOD;

// 消息接线要跑真分发器
await import("../src/background/service-worker.js");

// settings.js 的纯函数（它导出了三个纯函数 + 一个文件名工具）
const UI = await import("../public/settings.js");

function resetStore() {
  for (const key of Object.keys(store)) delete store[key];
}

/** 走真消息总线，返回 service-worker 的响应。 */
function send(message) {
  return new Promise((resolve) => {
    captured.onMessage(message, {}, resolve);
  });
}

/** 一段确定性的「大产出」，用来触发尺寸上限。 */
function bigOutputs(bytes) {
  return { ai_reply: "字".repeat(Math.ceil(bytes / 3)) };
}

// ─────────────────────────────────────────────────────────────────────
// A. buildRunRecord：一条记录该长什么样
// ─────────────────────────────────────────────────────────────────────

test("成功记录：run_id / 起止时间 / 耗时 / 步数 / 产出都在", () => {
  const r = buildRunRecord({
    packId: "knowledge-query",
    packName: "知识问答",
    status: "success",
    startedAt: "2026-11-24T09:15:03.000Z",
    finishedAt: "2026-11-24T09:15:04.250Z",
    stepCount: 3,
    outputs: { ai_reply: "你好" },
  });

  assert.equal(r.pack_id, "knowledge-query");
  assert.equal(r.pack_name, "知识问答");
  assert.equal(r.status, "success");
  assert.equal(r.duration_ms, 1250, "耗时必须由起止时间算出来");
  assert.equal(r.step_count, 3);
  assert.deepEqual(r.outputs, { ai_reply: "你好" });
  assert.equal(r.error, "");
  assert.equal(r.outputs_truncated, false);
  assert.match(r.run_id, /^run-\d{8}T\d{6}Z-[0-9a-f]{4}$/, "run_id 要能在列表里一眼认出时间");
});

test("失败记录：status=failed 且错误原文留在记录里", () => {
  const r = buildRunRecord({
    packId: "p",
    status: "failed",
    error: "Step s2 failed: 输入框没出现",
  });
  assert.equal(r.status, "failed");
  assert.equal(r.error, "Step s2 failed: 输入框没出现");
});

test("未知 status（undefined / 拼错 / 'running'）一律归为 success —— 不会把失败记成成功", () => {
  // 执行器把失败**收进结果**里（result.status === "failed"），调用方传来的就是它，
  // 所以这里的「宽松」不会导致漏记失败；反过来严格白名单会让 undefined 变成第三态。
  for (const status of [undefined, null, "running", "succeeded", "FAILED"]) {
    assert.equal(buildRunRecord({ packId: "p", status }).status, "success", `status=${status}`);
  }
});

test("起止时间缺失或非法时，duration_ms 是 null 而不是 NaN/负数", () => {
  // 只给 startedAt ⇒ finishedAt 取「现在」（记账发生在执行结束时）。
  // 断言的是「算得出一个非负的数」，不是具体值 —— 具体值取决于跑测试的时刻。
  const a = buildRunRecord({ packId: "p", startedAt: "2026-11-24T09:00:00.000Z" });
  assert.ok(a.duration_ms > 0 && Number.isFinite(a.duration_ms), "缺终点时终点=现在");

  const b = buildRunRecord({ packId: "p", startedAt: "不是时间", finishedAt: "也不是" });
  assert.equal(b.duration_ms, null);

  const c = buildRunRecord({
    packId: "p",
    startedAt: "2026-11-24T09:00:05.000Z",
    finishedAt: "2026-11-24T09:00:01.000Z",
  });
  assert.equal(c.duration_ms, null, "终点早于起点 ⇒ 不可信，记 null");
});

test("step_count / outputs 的类型不对时记 null，不写脏值", () => {
  assert.equal(buildRunRecord({ packId: "p", stepCount: "3" }).step_count, null);
  assert.equal(buildRunRecord({ packId: "p", stepCount: 2.5 }).step_count, null);
  assert.equal(buildRunRecord({ packId: "p", outputs: "一段字符串" }).outputs, null);
  assert.equal(buildRunRecord({ packId: "p", outputs: null }).outputs, null);
});

test("run_id 可由外部注入（否则上限/淘汰的测试要靠时钟碰运气）", () => {
  const r = buildRunRecord({ runId: "run-fixed-0001", packId: "p" });
  assert.equal(r.run_id, "run-fixed-0001");
});

// ─────────────────────────────────────────────────────────────────────
// B. capRecordSize：超限时先扔产出，不扔记录
// ─────────────────────────────────────────────────────────────────────

test("小记录原样返回，不打截断标记", () => {
  const r = buildRunRecord({ packId: "p", outputs: { ai_reply: "短" } });
  const { record, truncated, bytes } = capRecordSize(r);
  assert.equal(truncated, false);
  assert.equal(record.outputs_truncated, false);
  assert.deepEqual(record.outputs, { ai_reply: "短" });
  assert.ok(bytes > 0 && bytes < MAX_RUN_RECORD_BYTES);
});

test("★ 大记录：产出被扔掉，但元信息与「扔了多少字节」都在", () => {
  const r = buildRunRecord({
    packId: "article-writing",
    packName: "文章写作",
    status: "success",
    startedAt: "2026-11-24T09:15:03.000Z",
    finishedAt: "2026-11-24T09:15:04.000Z",
    stepCount: 2,
    outputs: bigOutputs(MAX_RUN_RECORD_BYTES * 2),
  });
  const { record, truncated, bytes } = capRecordSize(r);

  assert.equal(truncated, true, "超限必须被标出来");
  assert.equal(record.outputs, null, "产出要被扔掉");
  assert.equal(record.outputs_truncated, true, "扔掉这件事必须留在记录里");
  assert.ok(record.outputs_bytes > MAX_RUN_RECORD_BYTES, "要记下原始大小，否则用户以为本来就没产出");
  assert.ok(bytes > MAX_RUN_RECORD_BYTES);

  // 关键：记录本身不能消失
  assert.equal(record.pack_id, "article-writing");
  assert.equal(record.pack_name, "文章写作");
  assert.equal(record.status, "success");
  assert.equal(record.duration_ms, 1000);
  assert.ok(JSON.stringify(record).length < bytes, "压缩后必须真的更小");
});

test("错误文本本身超长（整页 DOM 回执）时也要截短 —— 但只截错误，不动记录", () => {
  const r = buildRunRecord({
    packId: "p",
    status: "failed",
    error: "E".repeat(MAX_RUN_RECORD_BYTES * 2),
  });
  const { record, truncated } = capRecordSize(r);
  assert.equal(truncated, true);
  assert.equal(record.error.length, 2000);
  assert.equal(record.pack_id, "p", "记录还在");
  assert.equal(record.status, "failed");
});

// ─────────────────────────────────────────────────────────────────────
// C. appendRunRecord：新的在前 + 上限淘汰
// ─────────────────────────────────────────────────────────────────────

test("新记录放在最前面（用户要看的永远是刚才那次）", () => {
  const old = { run_id: "a" };
  const { history, dropped } = appendRunRecord([old], { run_id: "b" });
  assert.deepEqual(history.map((r) => r.run_id), ["b", "a"]);
  assert.deepEqual(dropped, []);
});

test("★ 第 21 条把最老那条挤掉，且 dropped 里就是它（不是空数组）", () => {
  let history = [];
  for (let i = 0; i < MAX_RUN_HISTORY; i += 1) {
    history = appendRunRecord(history, { run_id: `r${i}` }).history;
  }
  assert.equal(history.length, MAX_RUN_HISTORY);
  assert.equal(history[0].run_id, `r${MAX_RUN_HISTORY - 1}`, "最新在最前");
  assert.equal(history.at(-1).run_id, "r0", "最老的在末尾");

  const { history: next, dropped } = appendRunRecord(history, { run_id: "r-new" });
  assert.equal(next.length, MAX_RUN_HISTORY, "上限不许被突破");
  assert.equal(next[0].run_id, "r-new");
  assert.deepEqual(dropped.map((r) => r.run_id), ["r0"], "被挤掉的必须能被回报出来");
  assert.ok(!next.some((r) => r.run_id === "r0"), "最老那条真的不在了");
});

test("形状不对的历史条目（null / 缺 run_id）被滤掉，不会在列表里留空行", () => {
  const { history } = appendRunRecord([null, { pack_id: "无 id" }, { run_id: "ok" }], { run_id: "new" });
  assert.deepEqual(history.map((r) => r.run_id), ["new", "ok"]);
});

test("limit 非法时回退到默认上限，而不是变成「一条都不留」", () => {
  for (const bad of [0, -1, 1.5, null, NaN, "20"]) {
    const { history } = appendRunRecord([{ run_id: "a" }], { run_id: "b" }, bad);
    assert.equal(history.length, 2, `limit=${String(bad)}`);
  }
});

// ─────────────────────────────────────────────────────────────────────
// D. storage 层：落盘、淘汰、清空、写失败
// ─────────────────────────────────────────────────────────────────────

test("recordRun 真的写进 storage（判据落盘，不看返回值）", async () => {
  resetStore();
  await recordRun({ packId: "p1", status: "success", outputs: { out: "x" } });
  assert.ok(Array.isArray(store[RUN_HISTORY_KEY]), "storage 里要有这个键");
  assert.equal(store[RUN_HISTORY_KEY].length, 1);
  assert.equal(store[RUN_HISTORY_KEY][0].pack_id, "p1");
  assert.deepEqual(store[RUN_HISTORY_KEY][0].outputs, { out: "x" });
});

test("★ 连跑 21 次：storage 里恰好 20 条，第 1 次的那条真的没了", async () => {
  resetStore();
  for (let i = 0; i < MAX_RUN_HISTORY + 1; i += 1) {
    await recordRun({ runId: `run-t-${i}`, packId: `p${i}` });
  }
  const stored = store[RUN_HISTORY_KEY];
  assert.equal(stored.length, MAX_RUN_HISTORY, "上限必须落在 storage 上");
  assert.equal(stored[0].run_id, `run-t-${MAX_RUN_HISTORY}`, "最新在最前");
  assert.ok(
    !stored.some((r) => r.run_id === "run-t-0"),
    "第 1 次执行应当被挤掉 —— 只看「存进去了」的话，不淘汰的实现也能全绿",
  );
});

test("recordRun 的返回里带 kept / dropped / truncated，调用方可据以提示", async () => {
  resetStore();
  const first = await recordRun({ packId: "p", outputs: bigOutputs(MAX_RUN_RECORD_BYTES * 2) });
  assert.equal(first.kept, 1);
  assert.deepEqual(first.dropped, []);
  assert.equal(first.truncated, true);
  assert.equal(first.error, "");
});

test("readRunHistory 对脏数据免疫（非数组 / null 条目 ⇒ 空 / 滤掉）", async () => {
  resetStore();
  store[RUN_HISTORY_KEY] = "坏掉了";
  assert.deepEqual(await readRunHistory(), []);

  store[RUN_HISTORY_KEY] = [null, { pack_id: "x" }, { run_id: "good" }];
  assert.deepEqual((await readRunHistory()).map((r) => r.run_id), ["good"]);
});

test("storage 写失败时 recordRun 返回 error，且绝不抛（记账失败不能升级成执行失败）", async () => {
  resetStore();
  const original = chrome.storage.local.set;
  chrome.storage.local.set = async () => {
    throw new Error("QUOTA_BYTES quota exceeded");
  };
  try {
    const info = await recordRun({ packId: "p" });
    assert.match(info.error, /quota/i);
    assert.equal(info.record, null);
  } finally {
    chrome.storage.local.set = original;
  }
});

test("clearRunHistory 回报清了几条，并把 storage 真的清空", async () => {
  resetStore();
  await recordRun({ packId: "a" });
  await recordRun({ packId: "b" });
  const { cleared } = await clearRunHistory();
  assert.equal(cleared, 2);
  assert.deepEqual(store[RUN_HISTORY_KEY], []);
});

// ─────────────────────────────────────────────────────────────────────
// E. 消息接线：设置页发的那两个 type 必须真的有人接
// ─────────────────────────────────────────────────────────────────────

test("GET_RUN_HISTORY 走真分发器能读回记录，并带上限（列表文案要用）", async () => {
  resetStore();
  await recordRun({ runId: "run-msg-1", packId: "p-msg" });
  const resp = await send({ type: "GET_RUN_HISTORY" });
  assert.equal(resp.success, true);
  assert.equal(resp.history.length, 1);
  assert.equal(resp.history[0].run_id, "run-msg-1");
  assert.equal(resp.limit, MAX_RUN_HISTORY);
});

test("CLEAR_RUN_HISTORY 走真分发器能清空并回报条数（清 0 条也要说实话）", async () => {
  resetStore();
  await recordRun({ packId: "a" });
  const first = await send({ type: "CLEAR_RUN_HISTORY" });
  assert.deepEqual({ success: first.success, cleared: first.cleared }, { success: true, cleared: 1 });

  const second = await send({ type: "CLEAR_RUN_HISTORY" });
  assert.equal(second.cleared, 0, "本来就没有 ⇒ 清 0 条，不许谎报 1");
});

// ─────────────────────────────────────────────────────────────────────
// F. 设置页的纯函数：一行字要说清「哪个 Pack、成没成、什么时候、多久」
// ─────────────────────────────────────────────────────────────────────

test("describeRun：成功行给出状态/时间/步数/耗时", () => {
  const line = UI.describeRun({
    status: "success",
    started_at: "2026-11-24T09:15:03.000Z",
    step_count: 3,
    duration_ms: 1200,
  });
  assert.match(line, /^成功 · \d\d-\d\d \d\d:\d\d · 3 步 · 1\.2 秒$/);
});

test("describeRun：失败行带错误原文开头，且长文本会截断（不能把整行挤没）", () => {
  const short = UI.describeRun({
    status: "failed",
    started_at: "2026-11-24T09:15:03.000Z",
    error: "输入框没出现",
  });
  assert.match(short, /^失败 · .* · — · 输入框没出现$/);

  const long = UI.describeRun({
    status: "failed",
    started_at: "2026-11-24T09:15:03.000Z",
    error: "错".repeat(60),
  });
  assert.ok(long.endsWith("…"), "超长错误要截断");
  assert.ok(long.length < 120, `一行不该这么长：${long.length}`);
});

test("describeRun：产出被截断时明确写出来（否则用户以为本来就没产出）", () => {
  const line = UI.describeRun({
    status: "success",
    started_at: "2026-11-24T09:15:03.000Z",
    duration_ms: 300,
    outputs_truncated: true,
  });
  assert.match(line, /产出过大未存/);
});

test("formatDuration 三档：毫秒 / 秒 / 非法", () => {
  assert.equal(UI.formatDuration(820), "820 毫秒");
  assert.equal(UI.formatDuration(1200), "1.2 秒");
  // 保留一位小数（四舍五入）：1250 → 1.3，用户不需要「1.25 秒」这种读数
  assert.equal(UI.formatDuration(1250), "1.3 秒");
  assert.equal(UI.formatDuration(null), "—");
  assert.equal(UI.formatDuration(-5), "—");
});

test("★ buildRunExport：顶层是产出字段，元信息在 _meta，且带 run_id/status", () => {
  const payload = UI.buildRunExport({
    run_id: "run-x",
    pack_id: "knowledge-query",
    pack_name: "知识问答",
    status: "success",
    started_at: "2026-11-24T09:15:03.000Z",
    finished_at: "2026-11-24T09:15:04.250Z",
    step_count: 3,
    duration_ms: 1250,
    outputs: { ai_reply: "你好" },
  });

  assert.equal(payload.ai_reply, "你好", "产出字段必须留在顶层（既有读法不破）");
  const meta = payload._meta;
  assert.equal(meta.pack_id, "knowledge-query");
  assert.equal(meta.executed_at, "2026-11-24T09:15:03.000Z");
  assert.equal(meta.run_id, "run-x");
  assert.equal(meta.status, "success");
  assert.equal(meta.schema_version, 1);
  assert.equal(meta.source, "prompt-pack-extension");
  assert.ok(meta.exported_at, "要有导出时刻");

  // 与 popup「导出产出」同契约：这七个字段两边都有（弹窗那份由
  // extension-wiring 的「导出 JSON 必须带 _meta」守，这里守同一组名字）
  for (const key of [
    "schema_version",
    "source",
    "pack_id",
    "pack_name",
    "executed_at",
    "step_count",
    "exported_at",
  ]) {
    assert.ok(key in meta, `_meta 缺 ${key}，两边形状就对不上了`);
  }
});

test("buildRunExport：产出字段恰好叫 _meta 时，元信息退让到 __meta__", () => {
  const payload = UI.buildRunExport({
    run_id: "run-y",
    pack_id: "p",
    outputs: { _meta: "这是真的产出" },
  });
  assert.equal(payload._meta, "这是真的产出", "真产出不许被元信息盖掉");
  assert.equal(payload.__meta__.run_id, "run-y");
});

test("buildRunExport：产出为 null（被截断）时仍然导出 —— 但文件里写明为什么空", () => {
  const payload = UI.buildRunExport({
    run_id: "run-z",
    pack_id: "p",
    status: "failed",
    error: "执行器抛异常",
    outputs: null,
    outputs_truncated: true,
  });
  assert.equal(Object.keys(payload).length, 1, "只有元信息");
  assert.equal(payload._meta.status, "failed");
  assert.equal(payload._meta.error, "执行器抛异常");
  assert.equal(payload._meta.outputs_truncated, true);
});

test("historyFileName 与 popup 同一规则：pack-output-<id>-<yyyymmdd-hhmm>.json", () => {
  const name = UI.historyFileName({
    pack_id: "knowledge-query",
    started_at: "2026-11-24T09:15:03.000Z",
  });
  assert.match(name, /^pack-output-knowledge-query-\d{8}-\d{4}\.json$/);
});

test("historyFileName：pack_id 里的非法字符被替换，不会拼出怪路径", () => {
  const name = UI.historyFileName({ pack_id: "../../etc/passwd", started_at: "" });
  assert.ok(!name.includes("/"), `文件名不该含路径分隔符：${name}`);
  assert.match(name, /^pack-output-[-\w.]+-\d{8}-\d{4}\.json$/);
});

// ─────────────────────────────────────────────────────────────────────
// G. 记账点：EXECUTE_PACK 分支必须真的写历史
//
// 上面 A–F 都是「把记录塞进 recordRun」，它们证明不了**执行时到底有没有调用它**。
// 这一节走真的 `EXECUTE_PACK` 消息分支，用一个纯 `local` 步骤的 Pack
// （不需要任何 AI 站点）跑通/跑挂各一次。
// ─────────────────────────────────────────────────────────────────────

/** 一个只用 local 步骤的 Pack —— 执行不需要任何 AI 站点，可在 Node 里跑完。 */
function localPack(id, name, extra = {}) {
  return {
    metadata: { pack_id: id, pack_name: name },
    workflow: {
      steps: [
        {
          id: "s1",
          name: "整理",
          type: "local",
          input_fields: ["topic"],
          output_field: "out",
          config: { operation: "merge", ...extra },
        },
      ],
    },
  };
}

test("★ 执行成功一次 ⇒ 历史里多一条成功的（含产出与步数）", async () => {
  resetStore();
  store.packs = [localPack("local-ok", "本地回声")];

  const resp = await send({ type: "EXECUTE_PACK", packId: "local-ok", input: { topic: "含笑" } });
  assert.equal(resp.success, true, `执行本身要先成功：${resp.error || ""}`);

  const history = store[RUN_HISTORY_KEY] || [];
  assert.equal(history.length, 1, "跑一次就该有一条 —— 0 条说明记账点没接上");
  const rec = history[0];
  assert.equal(rec.pack_id, "local-ok");
  assert.equal(rec.pack_name, "本地回声", "名字要来自 Pack 定义，不能是空");
  assert.equal(rec.status, "success");
  assert.equal(rec.step_count, 1);
  assert.deepEqual(rec.outputs, { out: { topic: "含笑" } });
  assert.equal(rec.error, "");
});

test("★ 执行失败一次 ⇒ 历史里照样有一条，且带错误原文", async () => {
  resetStore();
  // required_fields 声明了 topic 却没给输入 ⇒ 步骤确定性失败
  store.packs = [localPack("local-fail", "必填缺失", { required_fields: ["topic"] })];

  const resp = await send({ type: "EXECUTE_PACK", packId: "local-fail", input: {} });
  assert.equal(resp.success, false, "执行本身要报失败");

  const history = store[RUN_HISTORY_KEY] || [];
  assert.equal(history.length, 1, "失败也要留痕 —— 只记好事的账本比没有更误导");
  assert.equal(history[0].status, "failed");
  assert.match(history[0].error, /topic/, "错误原文要说清缺什么");
});

test("EXECUTE_PACK 抛异常（Pack 不存在）时也记一条失败 —— 「没跑起来」同样是一次经历", async () => {
  resetStore();
  store.packs = [];
  const resp = await send({ type: "EXECUTE_PACK", packId: "does-not-exist", input: {} });
  assert.equal(resp.success, false);

  const history = store[RUN_HISTORY_KEY] || [];
  assert.equal(history.length, 1);
  assert.equal(history[0].pack_id, "does-not-exist");
  assert.equal(history[0].status, "failed");
  assert.match(history[0].error, /not found/i);
});

test("连跑两次同一 Pack ⇒ 两条独立记录（run_id 不同），旧的没被覆盖", async () => {
  resetStore();
  store.packs = [localPack("local-ok", "本地回声")];
  await send({ type: "EXECUTE_PACK", packId: "local-ok", input: { topic: "第一次" } });
  await send({ type: "EXECUTE_PACK", packId: "local-ok", input: { topic: "第二次" } });

  const history = store[RUN_HISTORY_KEY] || [];
  assert.equal(history.length, 2, "这正是 §9 第 2 条要的：两次产出都留得住");
  assert.notEqual(history[0].run_id, history[1].run_id, "run_id 必须能区分两次");
  assert.deepEqual(history[0].outputs, { out: { topic: "第二次" } }, "新的在前");
  assert.deepEqual(history[1].outputs, { out: { topic: "第一次" } }, "旧的还在");
});
