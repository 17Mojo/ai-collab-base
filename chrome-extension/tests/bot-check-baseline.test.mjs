/**
 * 反自动化判据的**阳性对照**（N61）
 *
 * ## 它守什么
 *
 * N61 台账原文写得很准：
 *
 * > 目前活跃站侧没有阳性对照，此时写出来的采集器只能输出「0 命中」，
 * > 那正是把「未采集」伪装成「没发生」的机器。
 *
 * 2026-11-20 终于有了**真实阳性样本**（chatglm 的滑块 WAF），
 * 所以现在可以按台账说的顺序往下走：
 * 「先等第一次真实风控信号出现 → 把那次信号作为阳性样本落盘 →
 * 再按样本定义选择器与判据 → **拿它当阳性对照验证采集器不是恒假**」。
 *
 * 本文件就是最后那一环的守护。
 *
 * ## 为什么「恒假」是最坏的失败模式
 *
 * 一个永远输出「无风控」的判据：
 * - 看起来一切正常（跑得通、退出码 0）
 * - 但它给出的「基线」是**假的** ⇒ 交付说明里可以写「反自动化已验过」，
 *   而实际上**一次都没验过**
 *
 * ⇒ 必须有**阳性对照**钉住：拿真样本喂给它，它必须报阳性。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const EVIDENCE = join(ROOT, "..", "collaboration", "results", "real-machine-runs", "evidence");

/** 阳性对照：2026-11-20 chatglm 滑块 WAF 的 L1 快照 */
const WAF_POSITIVE = join(EVIDENCE, "L1-2026-11-20.chatglm-waf-positive.json");
/** 阳性样本的原始观测 */
const WAF_SAMPLE = join(EVIDENCE, "waf-positive-chatglm-2026-11-20.json");
/** 今天的基线（6 站全 pass） */
const BASELINE = join(EVIDENCE, "L1-2026-11-20.json");

function readJson(p) {
  return JSON.parse(readFileSync(p, "utf8"));
}

// ─────────────────────────────────────────────────────────────────────
// 1 · 工件必须存在（没有阳性样本就没法验判据）
// ─────────────────────────────────────────────────────────────────────

test("★ 阳性对照工件必须落盘（没有它，判据无法验证不是恒假）", () => {
  assert.ok(existsSync(WAF_POSITIVE), `缺 ${WAF_POSITIVE}`);
  assert.ok(existsSync(WAF_SAMPLE), `缺 ${WAF_SAMPLE}`);
  assert.ok(existsSync(BASELINE), `缺 ${BASELINE}`);
});

test("阳性样本必须真的被记成 bot_check（不是别的分类）", () => {
  const d = readJson(WAF_POSITIVE);
  const p = d.platforms.find((x) => x.outcome === "bot_check");
  assert.ok(p, "阳性样本里必须有 outcome=bot_check 的条目");
  assert.equal(p.platform, "chatglm");
  assert.match(
    String(p.botCheckSignal || ""),
    /dom-signature|text-marker|http-status/,
    "信号必须写明**怎么**判出来的（不然无法归因）",
  );
});

test("★ 信号必须带厂商名（否则只知道「被拦了」，不知道被谁拦的）", () => {
  const d = readJson(WAF_POSITIVE);
  const p = d.platforms.find((x) => x.outcome === "bot_check");
  const sig = String(p.botCheckSignal || "");
  assert.match(
    sig,
    /aliyun-nc|cloudflare|tencent-ts|generic-slider/,
    `信号必须带厂商名（实际：${sig}）—— 归因与后续跟进都要靠它`,
  );
});

// ─────────────────────────────────────────────────────────────────────
// 2 · 阳性样本的形态（判据必须覆盖它）
// ─────────────────────────────────────────────────────────────────────

test("★ 阳性样本是 HTTP 200 ⇒ 状态码判据救不了，必须靠 DOM/文案", () => {
  const sample = readJson(WAF_SAMPLE);
  assert.equal(
    sample.httpStatus,
    200,
    "2026-11-20 实测：chatglm 被滑块拦时 HTTP 是 **200** —— " +
      "⇒ 只看状态码会把风控页当成正常页",
  );
  assert.match(sample.findings.title, /滑动验证/);
});

test("阳性样本的 DOM 签名必须被判据覆盖", () => {
  const sample = readJson(WAF_SAMPLE);
  const src = readFileSync(join(ROOT, "tests", "real-machine", "dom-contract-probe.mjs"), "utf8");

  // 从样本里抽出实际的类名/ID
  const ids = new Set();
  for (const h of sample.findings.hits || []) {
    if (h.id) ids.add(`#${h.id}`);
    for (const c of String(h.cls || "").split(/\s+/).filter(Boolean)) ids.add(`.${c}`);
  }
  assert.ok(ids.size > 0, "样本里应能抽出选择器");

  for (const sel of ids) {
    assert.ok(
      src.includes(`"${sel}"`) || src.includes(`'${sel}'`),
      `判据必须覆盖阳性样本里的「${sel}」—— 否则这个样本照样抓不到`,
    );
  }
});

test("阳性样本的文案标记必须被判据覆盖", () => {
  const sample = readJson(WAF_SAMPLE);
  const src = readFileSync(join(ROOT, "tests", "real-machine", "dom-contract-probe.mjs"), "utf8");

  // ⚠️ 标记**从样本里抽**，不硬编码 —— 硬编码的话，样本换了文案
  //    这个测试仍然会绿，而判据可能已经抓不到了（2026-11-20 修正）。
  const sampleText = [
    sample.findings.title,
    sample.findings.textHead,
    ...(sample.findings.hits || []).map((h) => h.text),
  ].join(" ");
  const markers = ["访问验证", "滑动验证页面", "请按住滑块", "拖动到最右边"];
  for (const marker of markers) {
    assert.ok(
      sampleText.includes(marker),
      `阳性样本里应当真有「${marker}」—— 样本变了要同步更新判据与本测试`,
    );
    assert.ok(
      src.includes(`"${marker}"`),
      `判据的文案标记必须包含「${marker}」（来自阳性样本）`,
    );
  }
});

// ─────────────────────────────────────────────────────────────────────
// 3 · 判据必须多厂商（不能只认 Cloudflare）
// ─────────────────────────────────────────────────────────────────────

test("★ 判据必须覆盖多个厂商（2026-11-20 之前只有 Cloudflare ⇒ 阿里云漏网）", () => {
  const src = readFileSync(join(ROOT, "tests", "real-machine", "dom-contract-probe.mjs"), "utf8");
  for (const vendor of ["cloudflare", "aliyun-nc", "tencent-ts"]) {
    assert.ok(src.includes(vendor), `判据必须覆盖厂商 ${vendor}`);
  }
});

test("判据必须带厂商标记结构（vendor + selector），信号才带得出厂商名", () => {
  const src = readFileSync(join(ROOT, "tests", "real-machine", "dom-contract-probe.mjs"), "utf8");
  assert.ok(
    /vendor:\s*"[^"]+",\s*selector:/.test(src),
    "判据结构必须是 { vendor, selector } —— 否则信号里写不出厂商名",
  );
});

// ─────────────────────────────────────────────────────────────────────
// 4 · 基线本身（今天 6 站全 pass）
// ─────────────────────────────────────────────────────────────────────

test("★ 今天的基线必须覆盖 5 个活跃站（stepfun/yuanbao/chatglm/yiyan/kimi）", () => {
  const d = readJson(BASELINE);
  const byId = new Map(d.platforms.map((p) => [p.platform, p]));
  for (const id of ["stepfun", "yuanbao", "chatglm", "yiyan", "kimi"]) {
    assert.ok(byId.has(id), `基线里缺 ${id}`);
    assert.equal(byId.get(id).outcome, "pass", `${id} 的结果不是 pass`);
    assert.equal(byId.get(id).httpStatus, 200);
  }
});

test("★ 基线里的每一站都必须记 botCheckSignal（哪怕是 null）", () => {
  // 为什么：没有这个字段 ⇒ 无法区分「没采到」与「采到了但是阴性」。
  // 这正是 N61 台账原文说的「没有采集 ≠ 没有发生」。
  const d = readJson(BASELINE);
  for (const p of d.platforms) {
    assert.ok(
      "botCheckSignal" in p,
      `${p.platform} 的条目里没有 botCheckSignal 字段 —— 无法区分「未采集」与「阴性」`,
    );
  }
});

test("基线里不能有 bot_check 阳性（今天 6 站走的是正常路径）", () => {
  const d = readJson(BASELINE);
  const positives = d.platforms.filter((p) => p.outcome === "bot_check");
  assert.equal(
    positives.length,
    0,
    `今天的基线里出现了 bot_check：${positives.map((p) => p.platform).join(", ")}`,
  );
});
