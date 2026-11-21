/**
 * 「提示词长度 A/B」的**纯函数**部分（N77 的坐实手段）
 *
 * ## 它要回答什么
 *
 * 2026-11-21：把 `step_8` 的 `{{visual_content}}`（878 字）去掉后，
 * longcat 首次 8/8 跑通（此前恒定 723–724s 超时）。
 *
 * ⚠️ 但那次成功里**两个变量混在一起**：
 * ① 提示词变短（2351 → 907 字）② **上游产出本身也短**（5 个字段里 4 个历史最小）
 *
 * ⇒ **「缩短提示词救 longcat」这个因果关系没有被证实**。
 *
 * ## 唯一的拆法
 *
 * **同批上游产出** + 两种 fusion 模板 ⇒ 变量只剩「模板」一个。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  makeFusionOnlyPack,
  makeUpstreamPack,
  loadUpstreamFromReceipt,
  judgeFusion,
  judgeAB,
  promptLengthOf,
} from "./real-machine/prompt-length-ab.mjs";

const PACK = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../../packs/examples/xiaohongshu_knowledge_creator.json", import.meta.url)),
    "utf-8",
  ),
);

const UPSTREAM = {
  hook_statement: "x".repeat(40),
  explanation_text: "y".repeat(400),
  use_cases: "z".repeat(160),
  boundary_notes: "w".repeat(150),
  takeaway_content: "v".repeat(170),
  visual_content: "u".repeat(600),
};

// ─────────────────────────────────────────────────────────────────────
// 1 · Pack 构造
// ─────────────────────────────────────────────────────────────────────

test("上游包：删掉 step_8 ⇒ 只剩 7 步", () => {
  const up = makeUpstreamPack(PACK);
  assert.equal(up.workflow.steps.length, 7);
  assert.ok(!up.workflow.steps.some((s) => s.id === "step_8_output"));
});

test("两个变体：各只含 step_8 一步", () => {
  for (const v of ["original", "short"]) {
    const p = makeFusionOnlyPack(PACK, v);
    assert.equal(p.workflow.steps.length, 1);
    assert.equal(p.workflow.steps[0].id, "step_8_output");
  }
});

test("★ A 带 {{visual_content}}、B 不带", () => {
  const A = makeFusionOnlyPack(PACK, "original");
  const B = makeFusionOnlyPack(PACK, "short");
  assert.ok(A.workflow.steps[0].prompt_template.includes("{{visual_content}}"));
  assert.ok(!B.workflow.steps[0].prompt_template.includes("{{visual_content}}"));
});

test("★ B 的提示词比 A 短（省下 visual_content 的字数）", () => {
  const A = makeFusionOnlyPack(PACK, "original");
  const B = makeFusionOnlyPack(PACK, "short");
  const la = promptLengthOf(A, UPSTREAM);
  const lb = promptLengthOf(B, UPSTREAM);
  assert.ok(lb < la, `B(${lb}) 应短于 A(${la})`);
  // 省下的量 ≈ visual_content 的长度（B 的指令本身多几个字）
  assert.ok(la - lb > 400, `省得不够多：${la} → ${lb}`);
});

// ─────────────────────────────────────────────────────────────────────
// 2 · 污染判定
// ─────────────────────────────────────────────────────────────────────

test("★ 产物含图稿词 ⇒ 判为污染", () => {
  const j = judgeFusion("图1｜封面：AI智能体\n图2｜普通AI＝顾问");
  assert.equal(j.clean, false);
  assert.ok(j.draftWords.includes("封面"));
  assert.ok(j.draftWords.includes("图1"));
});

test("干净正文 ⇒ 不判污染", () => {
  const j = judgeFusion("你以为AI智能体是更聪明的聊天机器人，其实它自己会干活。");
  assert.equal(j.clean, true);
  assert.deepEqual(j.draftWords, []);
});

test("★ 「40%」「1/3」这类排版数字也算污染", () => {
  assert.equal(judgeFusion("封面标题占画面1/3以上").clean, false);
  assert.equal(judgeFusion("文字占比不超过40%").clean, false);
});

// ─────────────────────────────────────────────────────────────────────
// 3 · 裁定：**只做能证的事**
// ─────────────────────────────────────────────────────────────────────

test("★ A 污染、B 干净 ⇒ 判「certain」（污染确由 {{visual_content}} 造成）", () => {
  const v = judgeAB({
    promptLenA: 1600,
    promptLenB: 1100,
    runA: { success: true, judge: judgeFusion("图1 封面") },
    runB: { success: true, judge: judgeFusion("干净正文") },
  });
  // A 污染 ⇒ 命中「A 干净、B 有污染」那个分支？⇒ 不对：
  // 判据是「A 不干净 & B 干净」⇒ 确认「污染确由 {{visual_content}} 造成」
  const f = v.findings.find((x) => x.claim.includes("图稿污染"));
  assert.ok(f, `应有一条关于图稿污染的结论，实际：${JSON.stringify(v.findings)}`);
  assert.equal(f.verdict, "certain");
});

test("★ 两轮都成功 ⇒ **不可判**（longcat 本来就时好时坏）", () => {
  const v = judgeAB({
    promptLenA: 1600,
    promptLenB: 1100,
    runA: { success: true, judge: judgeFusion("干净") },
    runB: { success: true, judge: judgeFusion("干净") },
  });
  const f = v.findings.find((x) => x.claim.includes("无法区分"));
  assert.ok(f, "两轮都成功时应判「无法区分」");
  assert.equal(f.verdict, "inconclusive");
});

test("★ A 失败、B 成功 ⇒ 判「inconclusive」（单轮不能断言因果）", () => {
  const v = judgeAB({
    promptLenA: 1600,
    promptLenB: 1100,
    runA: { success: false, judge: judgeFusion("") },
    runB: { success: true, judge: judgeFusion("干净") },
  });
  const f = v.findings.find((x) => x.claim.includes("A 失败"));
  assert.ok(f);
  assert.equal(f.verdict, "inconclusive", "单轮成功**不能**当因果证据");
});

test("★ A 成功、B 失败 ⇒ 判「contradiction」（与预期相反）", () => {
  const v = judgeAB({
    promptLenA: 1600,
    promptLenB: 1100,
    runA: { success: true, judge: judgeFusion("干净") },
    runB: { success: false, judge: judgeFusion("") },
  });
  const f = v.findings.find((x) => x.verdict === "contradiction");
  assert.ok(f);
});

test("★ 每条结论都带 verdict（certain / inconclusive / contradiction）", () => {
  const v = judgeAB({
    promptLenA: 1600,
    promptLenB: 1100,
    runA: { success: true, judge: judgeFusion("干净") },
    runB: { success: true, judge: judgeFusion("干净") },
  });
  assert.ok(v.findings.length >= 2);
  for (const f of v.findings) {
    assert.ok(
      ["certain", "inconclusive", "contradiction"].includes(f.verdict),
      `verdict 非法: ${f.verdict}`,
    );
  }
});

// ─────────────────────────────────────────────────────────────────────
// 4 · ★ 固定上游：从历史回执取 6 个字段
//
// 「现场跑上游」的长度不可控 ⇒ 可能两种模板**都**触发不了拒答 ⇒ **无判别力**
// ⇒ 需要「**固定上游**」：取**曾经失败过**的那份 ⇒ 上游能触发拒答
//   ⇒ 变量只剩「模板长度」一个。
// ─────────────────────────────────────────────────────────────────────

test("★ 固定上游：能从回执里取到 6 个字段", () => {
  const receipt = fileURLToPath(
    new URL(
      "../../collaboration/results/real-machine-runs/evidence/L2-longcat-auto-2026-11-11.fix3.json",
      import.meta.url,
    ),
  );
  const r = loadUpstreamFromReceipt(receipt);
  assert.equal(Object.keys(r.upstream).length, 6);
  assert.ok(r.lens.explanation_text > 0);
  assert.ok(r.lens.visual_content > 0);
  assert.match(r.source, /L2-longcat-auto-2026-11-11\.fix3\.json/);
});

test("★ 固定上游：总长度就是那份失败轮的长度（2351 字）", () => {
  const receipt = fileURLToPath(
    new URL(
      "../../collaboration/results/real-machine-runs/evidence/L2-longcat-auto-2026-11-11.fix3.json",
      import.meta.url,
    ),
  );
  const r = loadUpstreamFromReceipt(receipt);
  const total = Object.values(r.lens).reduce((a, b) => a + b, 0);
  assert.equal(total, 2351, `固定上游应为 2351 字，实际 ${total}`);
});

test("★ 固定上游：A 的提示词应与那份失败轮**等长**（同输入同模板）", () => {
  const receipt = fileURLToPath(
    new URL(
      "../../collaboration/results/real-machine-runs/evidence/L2-longcat-auto-2026-11-11.fix3.json",
      import.meta.url,
    ),
  );
  const { upstream } = loadUpstreamFromReceipt(receipt);
  const A = makeFusionOnlyPack(PACK, "original");
  const lenA = promptLengthOf(A, upstream);
  // 原版的模板 = 出厂原版 ⇒ 长度应与历史失败轮当时的提示词长度一致（≈2437）
  assert.ok(lenA > 2300 && lenA < 2500, `A 的提示词长度应 ≈2437，实际 ${lenA}`);
});

test("★ 固定上游：缺字段的回执必须**报错**（上游不完整 ⇒ 模板不等价）", () => {
  const tmp = fileURLToPath(new URL("./.tmp-bad-receipt.json", import.meta.url));
  writeFileSync(
    tmp,
    JSON.stringify({ exec: { result: { output: { hook_statement: "只有这一个" } } } }),
  );
  try {
    assert.throws(
      () => loadUpstreamFromReceipt(tmp),
      /缺字段/,
      "缺字段必须报错 —— 否则会拿**不等价**的输入做对照",
    );
  } finally {
    rmSync(tmp, { force: true });
  }
});
