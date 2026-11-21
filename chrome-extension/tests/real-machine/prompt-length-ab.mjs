/**
 * **提示词长度 A/B**（N77 的坐实手段）
 *
 * ## 它要回答什么
 *
 * 2026-11-21：把 `step_8` 的 `{{visual_content}}`（878 字）去掉后，
 * **longcat 首次 8/8 跑通**（此前恒定 723–724s 超时）。
 *
 * ⚠️ 但那次成功里**两个变量混在一起**：
 * - ① 提示词变短（2351 → 907 字）
 * - ② **上游产出本身也短**（那轮 5 个字段里 4 个是历史最小）
 *
 * ⇒ **「缩短提示词救 longcat」这个因果关系没有被证实**。
 *
 * ## 唯一的拆法
 *
 * **同批上游产出** + 两种 fusion 模板。
 * ⇒ 变体 A（原版，含 `{{visual_content}}`）与变体 B（改后，不含）
 *   **必须吃同一份 `upstream`** ⇒ 变量只剩「模板」一个。
 *
 * ## 怎么做到「同批」
 *
 * 三个阶段，**上游只跑一次**：
 * 1. **上游**：用**删掉 step_8 的 Pack** 跑 7 步 ⇒ 产出 `upstream`
 * 2. **变体 A**：Pack = 只含 step_8（原版模板）；`input` 注入 `upstream` ⇒ 跑 1 步
 * 3. **变体 B**：Pack = 只含 step_8（改后模板）；**同一份** `input` ⇒ 跑 1 步
 *
 * ⚠️ `step_8` 声明 `fresh_session: prefer` ⇒ 两个 fusion **各自开新会话**
 *    ⇒ 变体 B 不会继承变体 A 的上下文 ⇒ 两轮**互不污染**。
 *
 * ## 红线
 *
 * ⚠️ **会真实发送消息**（3 轮：7 步 + 1 步 + 1 步）⇒ 消耗额度 ⇒
 *    **只允许在真机回归时跑**，不进 CI、不进 `npm test`。
 *
 * ## 用法
 *
 * ```bash
 * PLATFORM=longcat node tests/real-machine/prompt-length-ab.mjs
 * ```
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { attachOrLaunch } from "./browser-attach.mjs";
import { clearSwCaches } from "./clear-sw-cache.mjs";
import { probeHost } from "./browser-host.mjs";
import { credentialFingerprintLine } from "./credential-fingerprint.mjs";
import { guardPlatforms } from "./freeze-guard.mjs";
import { probeLogin } from "./login-verdict.mjs";
import { evaluatePlatformPolicy } from "./platform-freeze.mjs";
import { PLATFORMS } from "../platforms.mjs";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const EVIDENCE_DIR = `${REPO_ROOT}collaboration/results/real-machine-runs/evidence`;
const PACK_PATH = `${REPO_ROOT}packs/examples/xiaohongshu_knowledge_creator.json`;
const EXT = `${REPO_ROOT}chrome-extension/dist`;
const PROFILE =
  process.env.PROFILE ||
  `${process.env.HOME}/Library/Application Support/rm-qianwen-l2-profile`;

const argv = process.argv.slice(2);
const argOf = (n, d) => {
  const h = argv.find((a) => a.startsWith(`--${n}=`));
  return h ? h.split("=")[1] : d;
};
const PLATFORM = argOf("platform", process.env.PLATFORM || "longcat");
/**
 * 「固定上游」的入口：指定一份**历史回执** ⇒ 从它取 6 个字段当上游。
 * ⚠️ 不给这个参数 ⇒ **现场跑一次上游**（上游长度不可控 ⇒ 可能无判别力）。
 */
const UPSTREAM_FROM = argOf("upstream-from", process.env.UPSTREAM_FROM || "");
const TOPIC = argOf("topic", process.env.TOPIC || "AI 智能体（Agent）到底是什么");
const LEVEL = argOf("level", process.env.LEVEL || "普通上班族");
const TODAY = new Date().toISOString().slice(0, 10);
const OUT =
  argOf("out", `${EVIDENCE_DIR}/prompt-length-ab-${TODAY}.${PLATFORM}.json`) ||
  `${EVIDENCE_DIR}/prompt-length-ab-${TODAY}.${PLATFORM}.json`;

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

/** 上游 7 步要用到的字段（step_8 的 6 个输入 + step_7 的产出）。 */
const UPSTREAM_FIELDS = [
  "hook_statement",
  "explanation_text",
  "use_cases",
  "boundary_notes",
  "takeaway_content",
  "visual_content",
];

/**
 * 造一个「只含 step_8」的 Pack。
 *
 * @param {object} pack - 出厂 Pack
 * @param {"original"|"short"} variant
 * @returns {object}
 */
export function makeFusionOnlyPack(pack, variant) {
  const steps = pack.workflow.steps.filter((s) => s.id === "step_8_output");
  if (!steps.length) throw new Error("Pack 里没有 step_8_output");
  const step = JSON.parse(JSON.stringify(steps[0]));

  if (variant === "original") {
    // 出厂原版：**带** `图片文案：{{visual_content}}`（878 字）
    step.prompt_template =
      "把以下内容整合成一条完整的小红书笔记正文：\n" +
      "开头：{{hook_statement}}\n" +
      "解释：{{explanation_text}}\n" +
      "场景：{{use_cases}}\n" +
      "边界：{{boundary_notes}}\n" +
      "可带走：{{takeaway_content}}\n" +
      "图片文案：{{visual_content}}\n" +
      "要求：顺序自然、语气统一，不重复，最后加一句互动引导。只输出整合后的笔记。";
  } else {
    // 改后：**不带** `{{visual_content}}`，并加禁止图稿信息的指令
    step.prompt_template =
      "把以下内容整合成一条完整的小红书笔记正文：\n" +
      "开头：{{hook_statement}}\n" +
      "解释：{{explanation_text}}\n" +
      "场景：{{use_cases}}\n" +
      "边界：{{boundary_notes}}\n" +
      "可带走：{{takeaway_content}}\n" +
      "要求：\n" +
      "1. 顺序自然、语气统一，**不要重复**同一句话；\n" +
      "2. **只输出笔记正文**——不要出现「图1」「封面」「主标题」「小标题」「配图文案」" +
      "「配图参考」「1/3」「40%」这类图片/排版信息，也不要照抄任何一份素材的原文清单；\n" +
      "3. 正文要覆盖上面五部分的关键信息，用连贯的话写出来（不是分点罗列）；\n" +
      "4. 最后加一句互动引导。\n" +
      "只输出整合后的笔记。";
  }

  return {
    ...pack,
    metadata: { ...pack.metadata, version: `${pack.metadata.version}-ab-${variant}` },
    workflow: { steps: [step] },
  };
}

/**
 * 从**历史回执**里读上游产出（6 个字段）。
 *
 * ## 为什么需要这个入口
 *
 * 「同批上游」有两种做法：
 * - ① **现场跑一次上游**（`makeUpstreamPack`）⇒ 上游由**这次**的模型生成
 *   ⇒ 长度不可控（可能偏短 ⇒ 两种模板都触发不了拒答 ⇒ **无判别力**）
 * - ② **从某份历史回执里取** ⇒ 上游**固定**
 *   ⇒ 特别是取**曾经失败过**的那份（长提示词能触发拒答）
 *   ⇒ 变量只剩「模板长度」一个 ⇒ **才有判别力**
 *
 * @param {string} receiptPath - 回执 JSON 路径
 * @returns {{upstream: Record<string,string>, lens: Record<string,number>, source: string}}
 */
export function loadUpstreamFromReceipt(receiptPath) {
  const raw = JSON.parse(readFileSync(receiptPath, "utf-8"));
  const out = (raw?.exec?.result?.output) || raw?.output || {};
  const upstream = {};
  const lens = {};
  for (const k of UPSTREAM_FIELDS) {
    if (typeof out[k] === "string" && out[k]) {
      upstream[k] = out[k];
      lens[k] = out[k].length;
    }
  }
  const missing = UPSTREAM_FIELDS.filter((k) => !upstream[k]);
  if (missing.length) {
    throw new Error(
      `回执 ${receiptPath} 里缺字段 ${missing.join(", ")} —— ` +
        `无法用它做「固定上游」的对照（上游不完整 ⇒ 模板不等价）`,
    );
  }
  return { upstream, lens, source: receiptPath };
}

/**
 * 造一个「删掉 step_8」的 Pack（只跑上游 7 步）。
 *
 * @param {object} pack
 * @returns {object}
 */
export function makeUpstreamPack(pack) {
  const steps = pack.workflow.steps.filter((s) => s.id !== "step_8_output");
  return {
    ...pack,
    metadata: { ...pack.metadata, version: `${pack.metadata.version}-upstream` },
    workflow: { steps },
  };
}

/** 图稿/排版词（用来判「污染」）。 */
const DRAFT_WORDS = [
  "第1张",
  "第一张",
  "封面",
  "图1",
  "图2",
  "图3",
  "主标题",
  "副标题",
  "小标题",
  "底部一句话",
  "1/3",
  "40%",
  "设计说明",
  "图片文案",
  "配图文案",
  "配图参考",
  "超大号",
  "次行小字",
];

/**
 * 判一次 fusion 结果的「污染」与「长度」。
 *
 * @param {string} content
 */
export function judgeFusion(content) {
  const text = String(content || "");
  return {
    len: text.length,
    draftWords: DRAFT_WORDS.filter((w) => text.includes(w)),
    clean: !DRAFT_WORDS.some((w) => text.includes(w)),
  };
}

// ─────────────────────────────────────────────────────────────────────
// 真机部分
// ─────────────────────────────────────────────────────────────────────

/**
 * 导入 Pack。
 *
 * ⚠️ 协议必须是 `{type:"IMPORT_PACKS", jsonData: <字符串>, mergeStrategy:"overwrite"}`
 *   —— 与 `l2-platform-auto.mjs` 同一口径（2026-11-21 实测踩到：
 *   传 `{packs:[对象]}` ⇒ 返回 `imported:[]` + `errors:["unknown"]`）。
 *
 * @param {any} context
 * @param {string} extId
 * @param {object[]} packs
 */
async function importPacks(context, extId, packs) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extId}/pack-editor.html`, {
    waitUntil: "domcontentloaded",
    timeout: 30000,
  }).catch(() => {});
  const r = await page.evaluate(async (files) => {
    const imported = [];
    const errors = [];
    for (const f of files) {
      try {
        const res = await chrome.runtime.sendMessage({
          type: "IMPORT_PACKS",
          jsonData: JSON.stringify(f),
          mergeStrategy: "overwrite",
        });
        if (res?.ok || res?.imported?.length) imported.push(...(res.imported || [f.pack_id]));
        else errors.push(res?.error || "unknown");
      } catch (e) {
        errors.push(String(e.message || e).slice(0, 120));
      }
    }
    return { imported, errors };
  }, packs);
  await page.close().catch(() => {});
  return r;
}

/**
 * 在页面上触发一次 Pack 执行，取回结果。
 *
 * @param {any} context
 * @param {string} extId
 * @param {string} packId
 * @param {object} input
 * @param {number} tabId
 */
async function runPack(context, extId, packId, input, tabId) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extId}/popup.html`).catch(() => {});
  const res = await page.evaluate(
    async ({ packId: pid, input: inp, tabId: tid }) => {
      try {
        return await chrome.runtime.sendMessage({
          type: "EXECUTE_PACK",
          packId: pid,
          input: inp,
          tabId: tid,
        });
      } catch (e) {
        return { success: false, error: String(e.message || e).slice(0, 300) };
      }
    },
    { packId, input, tabId },
  );
  await page.close().catch(() => {});
  return res;
}

async function main() {
  guardPlatforms({ platform: PLATFORM });

  const spec = PLATFORMS.find((p) => p.id === PLATFORM);
  if (!spec) throw new Error(`未知平台 ${PLATFORM}`);

  const pack = JSON.parse(readFileSync(PACK_PATH, "utf-8"));
  const upstreamPack = makeUpstreamPack(pack);
  const variantAPack = makeFusionOnlyPack(pack, "original");
  const variantBPack = makeFusionOnlyPack(pack, "short");

  // 冻结闸门：长猫是已解冻站 ⇒ allowed，但**不**带 ALLOW_FROZEN
  const policy = evaluatePlatformPolicy(PLATFORM, { allowFrozen: false });
  log("平台策略:", JSON.stringify(policy));
  if (!policy.allowed) {
    throw new Error(`${PLATFORM} 被冻结闸门拒绝（allowed=false）`);
  }

  // ── 起浏览器 ──────────────────────────────────────────────────────
  const host = await probeHost();
  if (!host) {
    const cleared = clearSwCaches(PROFILE);
    log("已清 SW 缓存:", cleared.removed.length, "项");
  }
  const session = await attachOrLaunch({ profile: PROFILE, extDir: EXT, log });
  const { context } = session;
  log(credentialFingerprintLine(PROFILE));

  let extId = null;
  for (let i = 0; i < 30 && !extId; i++) {
    for (const w of context.serviceWorkers()) {
      const m = w.url().match(/^chrome-extension:\/\/([^/]+)\//);
      if (m) extId = m[1];
    }
    if (!extId) await new Promise((r) => setTimeout(r, 500));
  }
  if (!extId) throw new Error("拿不到扩展 id");
  log("extension id:", extId);

  // ── 打开站点并确认登录 ────────────────────────────────────────────
  const page = await context.newPage();
  await page.goto(spec.url, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(6000);
  const login = await probeLogin(page, PLATFORM);
  log("登录判据:", JSON.stringify(login).slice(0, 240));
  const tabId = await resolveTabId(context, extId, spec);
  log("目标 tabId:", tabId);

  // ── 阶段 ① 上游 ────────────────────────────────────────────────────
  //
  // 两种模式：
  // ① `--upstream-from=<回执路径>` ⇒ **固定上游**（从历史回执取 6 个字段）
  //    ⇒ 上游长度**可控**（可取曾经失败过的那份）⇒ **才有判别力**
  // ② 不给参数 ⇒ **现场跑一次上游**（7 步）
  //    ⇒ 上游由这次模型生成 ⇒ 长度不可控 ⇒ 可能两种模板都不触发拒答
  let upstream;
  let upstreamLens;
  let upstreamMs = 0;
  let upstreamRun = null;
  let upstreamSource;

  if (UPSTREAM_FROM) {
    log("── 阶段① 固定上游（从历史回执取）──");
    const loaded = loadUpstreamFromReceipt(UPSTREAM_FROM);
    upstream = loaded.upstream;
    upstreamLens = loaded.lens;
    upstreamSource = loaded.source;
    log("上游来源:", upstreamSource);
    log("上游产出长度:", JSON.stringify(upstreamLens));
    log(
      `★ 上游合计 ${Object.values(upstreamLens).reduce((a, b) => a + b, 0)} 字` +
        `（固定 ⇒ 两变体吃的是**同一批**内容）`,
    );
  } else {
    log("── 阶段① 上游（7 步，现场跑一次）──");
    const upstreamPacks = [upstreamPack];
    const imported = await importPacks(context, extId, upstreamPacks);
    log("导入:", JSON.stringify(imported));
    const t0 = Date.now();
    upstreamRun = await runPack(
      context,
      extId,
      pack.metadata.pack_id,
      { topic: TOPIC, target_audience_level: LEVEL },
      tabId,
    );
    upstreamMs = Date.now() - t0;
    log(`上游完成：${upstreamMs}ms success=${upstreamRun?.success}`);

    const upstreamOut = upstreamRun?.result?.output || upstreamRun?.output || {};
    upstream = {};
    for (const k of UPSTREAM_FIELDS) {
      if (typeof upstreamOut[k] === "string") upstream[k] = upstreamOut[k];
    }
    upstreamLens = Object.fromEntries(
      UPSTREAM_FIELDS.map((k) => [k, (upstream[k] || "").length]),
    );
    log("上游产出长度:", JSON.stringify(upstreamLens));
    if (!Object.keys(upstream).length) {
      throw new Error(`上游没产出任何字段（success=${upstreamRun?.success}）`);
    }
    upstreamSource = "现场跑";
  }

  // ── 阶段 ② 变体 A（原版模板）─────────────────────────────────────
  log("── 阶段② 变体 A（原版模板，含 {{visual_content}}）──");
  const impA = await importPacks(context, extId, [variantAPack]);
  log("导入 A:", JSON.stringify(impA));
  const tA = Date.now();
  const runA = await runPack(
    context,
    extId,
    pack.metadata.pack_id,
    { topic: TOPIC, target_audience_level: LEVEL, ...upstream },
    tabId,
  );
  const aMs = Date.now() - tA;
  const outA = runA?.result?.output || runA?.output || {};
  const contentA = outA.final_content || "";
  const stepsA = runA?.result?.steps || runA?.steps || [];
  const judgeA = judgeFusion(contentA);
  log(
    `A：${aMs}ms success=${runA?.success} 输出 ${judgeA.len} 字 污染词 ${JSON.stringify(judgeA.draftWords)}`,
  );

  // ── 阶段 ③ 变体 B（改后模板）─────────────────────────────────────
  log("── 阶段③ 变体 B（改后模板，不含 {{visual_content}}）──");
  const impB = await importPacks(context, extId, [variantBPack]);
  log("导入 B:", JSON.stringify(impB));
  const tB = Date.now();
  const runB = await runPack(
    context,
    extId,
    pack.metadata.pack_id,
    { topic: TOPIC, target_audience_level: LEVEL, ...upstream },
    tabId,
  );
  const bMs = Date.now() - tB;
  const outB = runB?.result?.output || runB?.output || {};
  const contentB = outB.final_content || "";
  const stepsB = runB?.result?.steps || runB?.steps || [];
  const judgeB = judgeFusion(contentB);
  log(
    `B：${bMs}ms success=${runB?.success} 输出 ${judgeB.len} 字 污染词 ${JSON.stringify(judgeB.draftWords)}`,
  );

  // ── 汇总 ─────────────────────────────────────────────────────────
  const promptLenA = promptLengthOf(variantAPack, upstream);
  const promptLenB = promptLengthOf(variantBPack, upstream);

  const verdict = judgeAB({
    promptLenA,
    promptLenB,
    runA: { success: runA?.success, ms: aMs, judge: judgeA, steps: stepsA },
    runB: { success: runB?.success, ms: bMs, judge: judgeB, steps: stepsB },
    upstreamLens,
  });

  const payload = {
    generatedAt: new Date().toISOString(),
    mode: "prompt-length-ab",
    platform: PLATFORM,
    topic: TOPIC,
    level: LEVEL,
    profile: PROFILE,
    packId: pack.metadata.pack_id,
    upstream: {
      source: upstreamSource,
      fixed: Boolean(UPSTREAM_FROM),
      ms: upstreamMs,
      success: upstreamRun?.success,
      lens: upstreamLens,
    },
    variantA: {
      label: "original（含 {{visual_content}}）",
      promptLen: promptLenA,
      ms: aMs,
      success: runA?.success,
      error: runA?.error,
      judge: judgeA,
      content: contentA,
    },
    variantB: {
      label: "short（不含 {{visual_content}}）",
      promptLen: promptLenB,
      ms: bMs,
      success: runB?.success,
      error: runB?.error,
      judge: judgeB,
      content: contentB,
    },
    sameUpstream: true,
    verdict,
  };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(payload, null, 2));
  log("已写:", OUT);
  log("★ 结论:", JSON.stringify(verdict));

  await context.close().catch(() => {});
}

/** 渲染后的提示词长度（用真实上游产出算）。 */
export function promptLengthOf(pack, upstream) {
  let tpl = pack.workflow.steps[0].prompt_template;
  for (const [k, v] of Object.entries(upstream)) {
    if (typeof v === "string") tpl = tpl.replaceAll(`{{${k}}}`, v);
  }
  return tpl.length;
}

/**
 * A/B 裁定。
 *
 * ⚠️ **只做能证的事**：
 * - 「B 更干净」⇒ 可判（图稿污染是**确定性**的）
 * - 「B 更快」⇒ **不可判**（longcat 本来就时好时坏，单次对比是噪声）
 * - 「B 让 longcat 从失败变成功」⇒ **单轮不可判**（要多次重复）
 *
 * @param {object} o
 */
export function judgeAB(o) {
  const { promptLenA, promptLenB, runA, runB } = o;
  const findings = [];

  // ① 提示词长度差（**确定**）
  const saved = promptLenA - promptLenB;
  findings.push({
    claim: `提示词缩短 ${saved} 字（${promptLenA} → ${promptLenB}）`,
    verdict: "certain",
  });

  // ② 污染（**确定**，只要两轮都成功）
  //
  // ⚠️ 方向别搞反：**变体 A 带 `{{visual_content}}`** ⇒ **A 才可能污染**
  //    ⇒ 期望的形态是「**A 污染、B 干净**」⇒ 证明污染确由图稿原文造成。
  if (runA.judge && runB.judge) {
    if (!runA.judge.clean && runB.judge.clean) {
      findings.push({
        claim: "★ 变体 A（带 `{{visual_content}}`）的产物混进了图稿词，变体 B 没有 ⇒ **图稿污染确由 `{{visual_content}}` 造成**",
        verdict: "certain",
      });
    } else if (runA.judge.clean && !runB.judge.clean) {
      findings.push({
        claim: "★ 变体 A 干净、变体 B 有污染 ⇒ **与预期相反**（需查）",
        verdict: "contradiction",
      });
    } else if (runA.judge.clean && runB.judge.clean) {
      findings.push({
        claim: "两轮产物都干净 ⇒ 本轮**没有**复现污染（不足以断言 B 修好了它）",
        verdict: "inconclusive",
      });
    } else {
      findings.push({
        claim: "两轮产物**都**有污染 ⇒ 污染另有来源",
        verdict: "contradiction",
      });
    }
  }

  // ③ 成功与否（**单轮不可判**）
  if (runA.success && !runB.success) {
    findings.push({
      claim: "★ A 成功、B 失败 ⇒ **与「缩短有益」相反**（需多次重复才能判）",
      verdict: "contradiction",
    });
  } else if (!runA.success && runB.success) {
    findings.push({
      claim: "A 失败、B 成功 ⇒ **单轮不能**断言因果（longcat 本来就时好时坏）",
      verdict: "inconclusive",
    });
  } else if (runA.success && runB.success) {
    findings.push({
      claim: "两轮都成功 ⇒ 本轮**无法区分**（两变体都不触发拒答）",
      verdict: "inconclusive",
    });
  } else {
    findings.push({
      claim: "两轮都失败 ⇒ 本轮**无法区分**",
      verdict: "inconclusive",
    });
  }

  return {
    findings,
    summary: findings.map((f) => `[${f.verdict}] ${f.claim}`),
  };
}

/**
 * 找到目标标签页的 id。
 *
 * ⚠️ 与 `l2-platform-auto.mjs` 同一口径：**取最新的一个**匹配标签页
 *   （`chrome.tabs.query` 默认按 id 升序 ⇒ 新开的 tabId 更大 ⇒ 取最后一个）。
 *   原来取「第一个匹配」会打到**上一轮遗留的旧标签页**（2026-11-20 实测踩过：
 *   旧页面里有残留草稿 ⇒ 每步都 Response timeout，而回执 tabId 看起来正常）。
 *
 * @param {any} context
 * @param {string} extId
 * @param {object} spec
 */
async function resolveTabId(context, extId, spec) {
  const patterns = spec.hostnames
    .map((h) => `*://${h}/*`)
    .concat(spec.hostnames.map((h) => `*://*.${h}/*`));
  const extPage = await context.newPage();
  await extPage.goto(`chrome-extension://${extId}/popup.html`).catch(() => {});
  const tabId = await extPage.evaluate(async (ps) => {
    const all = [];
    for (const p of ps) {
      try {
        all.push(...(await chrome.tabs.query({ url: p })));
      } catch {}
    }
    if (all.length) {
      const byId = [...all].sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
      const last = byId[byId.length - 1];
      if (last?.id != null) return last.id;
    }
    return null;
  }, patterns);
  await extPage.close().catch(() => {});
  return tabId;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().catch((e) => {
    console.error("失败:", e.message);
    console.error(e.stack?.split("\n").slice(1, 4).join("\n"));
    process.exit(1);
  });
}
