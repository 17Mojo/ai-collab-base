/**
 * Pack 导入链路的契约测试：**「导入成功」必须等于「能跑、且只有一份」**
 *
 * ## 这个文件在守什么（2026-11-24 走查发现）
 *
 * 走查（`.runtime/walkthrough-pack-chain.mjs`）按外部用户指南走了一遍
 * 「导入 → 执行 → 导出」，五条不通过里三条都指向导入处理器：
 *
 * | 走查 | 现象 | 根因 |
 * |---|---|---|
 * | T2 | 同一文件导两次 ⇒ storage 两条同 id | 「合并」策略实际是「再塞一份」 |
 * | T3 | 批量 2 个（1 已存在）⇒ 报「导入成功: 2 个」 | 回执不分 imported / skipped |
 * | T4 | 缺 workflow 的 Pack 也被收下 | 只验 pack_id，不验能不能跑 |
 *
 * 这三条的共同点很刺眼：**每一条都能通过「导入报成功」这个断言**。
 * 所以这里的判据不是「返回 imported 非空」，而是落盘之后 storage 里的形状。
 *
 * ## 边界
 *
 * 只 stub `chrome.*`（消息总线 + 存储），`onMessage` 分发、`IMPORT_PACKS`
 * 分支、去重与可执行性判据全部跑真代码。
 *
 * 用法：node --test tests/pack-import-chain.test.mjs
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");

const captured = {};
const store = {};

globalThis.chrome = {
  runtime: {
    onInstalled: { addListener(fn) { captured.onInstalled = fn; } },
    onMessage: { addListener(fn) { captured.onMessage = fn; } },
  },
  tabs: { onUpdated: { addListener() {} } },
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

await import("../src/background/service-worker.js");

function resetStore(packs = undefined) {
  for (const key of Object.keys(store)) delete store[key];
  if (packs !== undefined) store.packs = packs;
}

/** 走真消息总线，返回 service-worker 的响应。 */
function send(message) {
  return new Promise((resolve) => {
    captured.onMessage(message, {}, resolve);
  });
}

function importJson(payload, mergeStrategy) {
  const message = {
    type: "IMPORT_PACKS",
    jsonData: typeof payload === "string" ? payload : JSON.stringify(payload),
  };
  if (mergeStrategy !== undefined) message.mergeStrategy = mergeStrategy;
  return send(message);
}

/** 一个结构完整、能跑的 Pack。name 用来区分同 id 的不同版本。 */
function makePack(id, name = id) {
  return {
    metadata: { pack_id: id, pack_name: name, description: "夹具" },
    workflow: {
      steps: [
        { id: "s1", name: "回声", type: "ai", output_field: "out", prompt_template: "hi" },
      ],
    },
  };
}

function idsInStorage() {
  return (store.packs || []).map((p) => p.metadata?.pack_id);
}

// ─────────────────────────────────────────────────────────────────────
// 唯一性：同一 id 在 storage 里只能有一份
// ─────────────────────────────────────────────────────────────────────

test("★ 默认策略（合并）重复导入同一 Pack：storage 仍只有一份，且回执说「跳过」", async () => {
  resetStore();
  await importJson(makePack("dup-pack"));
  assert.deepEqual(idsInStorage(), ["dup-pack"], "第一次导入应当落库");

  // 不传 mergeStrategy ⇒ 走 UI 默认（「合并 (保留现有 Pack)」）
  const second = await importJson(makePack("dup-pack", "改过名字的第二版"));

  assert.deepEqual(
    idsInStorage(),
    ["dup-pack"],
    `同一 pack_id 只能有一份，实际：${JSON.stringify(idsInStorage())}`,
  );
  assert.deepEqual(second.imported, [], "第二次不该算「导入成功」");
  assert.equal(second.skipped?.length, 1, "要说清楚有一个被跳过（不是失败，也不是无声消失）");
  assert.match(second.skipped[0].reason, /已存在/, "跳过原因要可读");
});

test("显式 merge 与缺省策略同义（都是「保留现有」）", async () => {
  resetStore();
  await importJson(makePack("dup-pack"), "merge");
  const second = await importJson(makePack("dup-pack", "第二版"), "merge");
  assert.deepEqual(idsInStorage(), ["dup-pack"]);
  assert.deepEqual(second.imported, []);
  assert.equal(second.skipped?.length, 1);
});

test("overwrite 策略：仍然一份，且内容被替换", async () => {
  resetStore();
  await importJson(makePack("ow-pack", "第一版"));
  const second = await importJson(makePack("ow-pack", "第二版"), "overwrite");

  assert.deepEqual(idsInStorage(), ["ow-pack"], "覆盖不该产生第二条");
  assert.deepEqual(second.imported, ["ow-pack"], "覆盖属于「导入成功」");
  assert.equal(
    store.packs[0].metadata.pack_name,
    "第二版",
    "覆盖要真的换掉内容——只报成功不换内容是更坏的假成功",
  );
});

test("批量导入里「一个新增 + 一个已存在」：两个结果都要报，不能只报成功数", async () => {
  resetStore();
  await importJson(makePack("old-pack"));

  const resp = await importJson({
    packs: [makePack("old-pack", "旧版改名"), makePack("new-pack")],
  });

  assert.deepEqual(resp.imported, ["new-pack"]);
  assert.deepEqual(resp.skipped?.map((s) => s.packId), ["old-pack"]);
  assert.deepEqual(idsInStorage().sort(), ["new-pack", "old-pack"]);
});

// ─────────────────────────────────────────────────────────────
// 可执行性：「导入成功」必须等于「点运行不会立刻炸」
// ─────────────────────────────────────────────────────────────

test("★ 缺 workflow 的 Pack 必须拒收，并指出缺什么", async () => {
  resetStore();
  const resp = await importJson({ metadata: { pack_id: "broken-1", pack_name: "残缺" } });

  assert.deepEqual(idsInStorage(), [], "跑不起来的 Pack 不该落库");
  assert.equal(resp.imported.length, 0);
  assert.equal(resp.errors?.length, 1);
  assert.match(resp.errors[0].error, /workflow\.steps/, "报错要指到具体字段，用户才知道改哪里");
});

test("steps 为空数组 / 不是数组 / 步骤缺字段 都要拒收", async () => {
  const cases = [
    { id: "empty-steps", pack: { metadata: { pack_id: "empty-steps" }, workflow: { steps: [] } }, re: /workflow\.steps/ },
    { id: "steps-object", pack: { metadata: { pack_id: "steps-object" }, workflow: { steps: { a: 1 } } }, re: /workflow\.steps/ },
    {
      id: "step-no-type",
      pack: { metadata: { pack_id: "step-no-type" }, workflow: { steps: [{ id: "s1", name: "x" }] } },
      re: /workflow\.steps\[0\].*type/,
    },
  ];
  for (const c of cases) {
    resetStore();
    const resp = await importJson(c.pack);
    assert.deepEqual(idsInStorage(), [], `${c.id} 不该落库`);
    assert.match(resp.errors[0].error, c.re, `${c.id} 的报错要指明位置`);
  }
});

// ─────────────────────────────────────────────────────────────
// 历史脏数据：读的时候折叠，写的时候清理
// ─────────────────────────────────────────────────────────────

test("★ storage 里已有历史重复条目：下一次导入顺手清理，并报告折叠了几条", async () => {
  // 模拟 2026-11-24 之前「合并」策略留下的脏数据
  resetStore([makePack("dirty"), makePack("dirty"), makePack("dirty")]);

  const resp = await importJson(makePack("fresh"));

  assert.deepEqual(
    idsInStorage().sort(),
    ["dirty", "fresh"],
    `写回时应当把重复折叠掉，实际：${JSON.stringify(idsInStorage())}`,
  );
  assert.deepEqual(resp.foldedDuplicates, ["dirty", "dirty"], "折叠了几条要如实返回");
});

test("保留的是**第一份**（与执行器 find 第一个命中的行为一致）", async () => {
  resetStore([makePack("keep-first", "第一份"), makePack("keep-first", "第二份")]);
  await importJson(makePack("other"));
  const kept = store.packs.find((p) => p.metadata?.pack_id === "keep-first");
  assert.equal(
    kept.metadata.pack_name,
    "第一份",
    "折叠必须保留第一份：执行器与 selectPack 都取第一个命中，保留第二份会静默改变「实际跑的是哪个」",
  );
});

test("CREATE_PACK 写回时也顺手去重（数据自愈不能只在一半路径上做）", async () => {
  resetStore([makePack("dup"), makePack("dup")]);
  const resp = await send({
    type: "CREATE_PACK",
    packData: makePack("new-one"),
  });
  assert.equal(resp.success, true);
  assert.deepEqual(idsInStorage().sort(), ["dup", "new-one"], "新建之后 storage 不该还有重复");
});

// ─────────────────────────────────────────────────────────────
// 判据一致性：JS 与 Python 必须认同一组必填 step 字段
// ─────────────────────────────────────────────────────────────

test("★ 准入判据必须是 Python schema 判据的**子集**（不是相等）", () => {
  // 判据第一版写的是「逐字相等」，结果把 `name` 也拉进准入条件，
  // 仓库自己的夹具 LOCAL_PACK（step 只有 id/type）当场被判「跑不起来」——
  // 而它真机执行成功。教训：**质量判据 ≠ 可用性判据**。
  // 所以这里断言的是子集关系 + 两个方向的具体内容都对。
  const jsSrc = readFileSync(join(REPO, "chrome-extension/src/background/service-worker.js"), "utf-8");
  const pySrc = readFileSync(join(REPO, "ai_collab/pack/schema_validator.py"), "utf-8");

  const jsMatch = /const REQUIRED_STEP_FIELDS = \[([^\]]+)\]/.exec(jsSrc);
  assert.ok(jsMatch, "应当能在 service-worker.js 里找到 REQUIRED_STEP_FIELDS");
  const pyMatch = /REQUIRED_STEP_FIELDS = \[([^\]]+)\]/.exec(pySrc);
  assert.ok(pyMatch, "应当能在 schema_validator.py 里找到 REQUIRED_STEP_FIELDS");

  const parse = (raw) =>
    raw
      .split(",")
      .map((s) => s.trim().replace(/^["']|["']$/g, ""))
      .filter(Boolean);

  const jsFields = parse(jsMatch[1]);
  const pyFields = parse(pyMatch[1]);

  assert.deepEqual(jsFields, ["id", "type"], "准入只该管「缺了就炸」的两项");
  assert.ok(
    jsFields.every((f) => pyFields.includes(f)),
    `准入判据不能超出 schema 判据：${jsFields} ⊄ ${pyFields}`,
  );
  assert.ok(
    !jsFields.includes("name"),
    "`name` 只是展示字段（执行器只把它抄进 stepResult），不该拦住能跑的 Pack",
  );
  assert.ok(
    pyFields.includes("name"),
    "schema 侧仍应要求 name —— 那是规范要求，与准入是两回事",
  );
});

// ─────────────────────────────────────────────────────────────
// 回执形状的向后兼容
// ─────────────────────────────────────────────────────────────

test("老调用方读 imported / errors 仍然工作（新字段只是追加）", async () => {
  resetStore();
  const resp = await importJson({ packs: [makePack("legacy-shape")] });
  assert.ok(Array.isArray(resp.imported), "imported 必须仍存在");
  assert.ok(Array.isArray(resp.errors), "errors 必须仍存在");
  assert.equal(resp.imported[0], "legacy-shape");
  assert.equal(resp.errors.length, 0);
});

test("整份 jsonData 都不能 parse 时也返回完整形状（不要只给 imported/errors）", async () => {
  resetStore();
  const resp = await importJson("{not json");
  assert.deepEqual(resp.imported, []);
  assert.ok(Array.isArray(resp.skipped), "skipped 字段必须存在，否则前端 `response.skipped || []` 之外的读法会炸");
  assert.ok(resp.errors.length > 0);
});

// ─────────────────────────────────────────────────────────────────────
// 显式清理入口（设置页「数据维护」）
//
// 写路径会自动折叠，但那只覆盖「恰好又写过一次」的人。只读不写的人需要
// 一个点得到的入口 —— 而「点得到」的前提是它只删该删的：同 id 的多余份。
// 旧格式残留（缺 metadata.pack_id）不是重复，不许顺手清掉。
// ─────────────────────────────────────────────────────────────────────

test("★ 显式清理：删掉多余份、保留第一份、返回每个 id 删了几条", async () => {
  resetStore([
    makePack("dup", "第一份"),
    makePack("dup", "第二份"),
    makePack("dup", "第三份"),
    makePack("ok"),
  ]);

  const resp = await send({ type: "CLEANUP_DUPLICATE_PACKS" });

  assert.equal(resp.success, true);
  assert.equal(resp.removedCount, 2, "三份同 id ⇒ 删两份");
  assert.deepEqual(resp.removed, [{ pack_id: "dup", count: 2 }], "要能说清删的是哪个 id、几条");
  assert.equal(resp.total, 2, "清理后剩 2 个 Pack");
  assert.deepEqual(idsInStorage(), ["dup", "ok"]);
  assert.equal(
    store.packs[0].metadata.pack_name,
    "第一份",
    "保留第一份：与执行器 find 第一个命中一致，清理前后「跑的是哪个」不变",
  );
});

test("没有重复时清理是空操作（不报错、不改变条数）", async () => {
  resetStore([makePack("a"), makePack("b")]);
  const resp = await send({ type: "CLEANUP_DUPLICATE_PACKS" });
  assert.equal(resp.success, true);
  assert.equal(resp.removedCount, 0);
  assert.deepEqual(resp.removed, []);
  assert.equal(store.packs.length, 2, "没重复就别动它");
});

test("孤儿条目（缺 metadata.pack_id）不参与清理：它们不是「重复」", async () => {
  resetStore([{ pack_id: "legacy-top-level" }, makePack("dup"), makePack("dup")]);

  const resp = await send({ type: "CLEANUP_DUPLICATE_PACKS" });

  assert.equal(resp.removedCount, 1, "只该删 dup 的那一份多余");
  assert.equal(store.packs.length, 2);
  assert.ok(
    store.packs.some((p) => p.pack_id === "legacy-top-level"),
    "旧格式残留要保留（N11：静默删用户数据比留着更难查）",
  );
});
