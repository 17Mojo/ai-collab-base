/**
 * popup 的层级与文案（台账 N97 / N100）+ 设置页按钮一致性（N101）
 *
 * 三件事的共同点：**代码都能跑，用户仍然读不懂**。
 *
 *   - N97：低频的「刷新」用主操作同款红底大按钮，把「运行 Pack」挤到离选中卡片
 *     更远的地方，扫一眼分不出主次；
 *   - N100：平台被设置停用后只是「少发了」，结果区不说，用户会以为那几个站挂了；
 *   - N101：设置页两个同级「打开」按钮一绿一红，颜色没有语义差别，红色那个
 *     反而像有风险的操作。
 *
 * 前两条靠行为测（点一次看输出），第三条靠结构测（两个按钮的 class 必须一模一样，
 * 否则以后必然再次分叉）。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { loadPopup, EXT_ROOT } from "./helpers/popup-harness.mjs";

const POPUP_HTML = readFileSync(join(EXT_ROOT, "public", "popup.html"), "utf-8");
const SETTINGS_HTML = readFileSync(join(EXT_ROOT, "public", "settings.html"), "utf-8");

/** 等几轮宏任务，让 popup 里的 await 链跑完。 */
async function settle(rounds = 3) {
  for (let i = 0; i < rounds; i += 1) await new Promise((r) => setTimeout(r, 5));
}

// ─────────────────────────────────────────────────────────────────────
// N97：工具动作不占主操作的位置与颜色
// ─────────────────────────────────────────────────────────────────────

test("刷新与导入是弱按钮，不再和主操作同色", () => {
  const tagOf = (id) => new RegExp(`<button[^>]*id="${id}"[^>]*>`).exec(POPUP_HTML)?.[0] || "";
  const classList = (tag) =>
    (/class="([^"]*)"/.exec(tag)?.[1] || "").split(/\s+/).filter(Boolean);

  const refresh = tagOf("refreshBtn");
  const importer = tagOf("openPackEditorBtn");
  assert.ok(refresh, "应当能找到刷新按钮");
  assert.ok(importer, "应当能找到导入按钮");

  // 按 class **词元**判，而不是子串：`btn-ghost` 里也含 "btn"
  assert.deepEqual(classList(refresh), ["btn-ghost"], "刷新只该用弱按钮样式");
  assert.deepEqual(classList(importer), ["btn-ghost"], "导入 / 管理只该用弱按钮样式");
});

test("旧的大红按钮样式已从 popup 删除（变体统一由 theme.css 提供）", () => {
  // popup 自己的样式只该剩布局；.btn / .btn-secondary 是修复前那套「同色大按钮」，
  // 已经没有任何按钮在用，留着只会被下次复用。
  assert.ok(!/\.btn\s*\{/.test(POPUP_HTML), ".btn（红底 12px）已无人使用");
  assert.ok(!/\.btn-secondary\s*\{/.test(POPUP_HTML), ".btn-secondary 已无人使用");
  // 变体定义在 theme.css，popup 只覆盖间距（N102）
  //
  // N106：「占满一行」原来靠 `.btn-primary { width: 100% }` 顺手取得，
  // 于是「全宽」和「主操作」被绑死 —— 一屏四个面板全是全宽红块。
  // 现在宽度独立成 `.btn-block` 工具类，主次仍由变体决定。
  // 判据随之改，**意图不变**：运行按钮仍然占满一行。
  const runTag = /<button[^>]*id="run-pack-btn"[^>]*>/.exec(POPUP_HTML)?.[0] || "";
  assert.ok(runTag, "应当能找到运行按钮");
  assert.match(runTag, /class="[^"]*btn-block/, "运行按钮仍应占满一行（用 .btn-block，不是 width:100% 写在变体上）");
  assert.ok(
    !/\.btn-primary\s*\{[^}]*width:\s*100%/.test(POPUP_HTML),
    "别把「全宽」写进 .btn-primary —— 那会让「全宽」和「主操作」重新绑死",
  );
});

test("Pack 列表与输入面板之间不夹按钮：运行按钮紧贴被选中的卡片", () => {
  const listAt = POPUP_HTML.indexOf('id="packList"');
  const panelAt = POPUP_HTML.indexOf('id="pack-input-panel"');
  assert.ok(listAt > 0 && panelAt > listAt, "packList 必须在 pack-input-panel 之前");
  const between = POPUP_HTML.slice(listAt, panelAt);
  assert.ok(!/<button/i.test(between), "列表与输入面板之间不该再有按钮（会把运行按钮推远）");
});

// ─────────────────────────────────────────────────────────────────────
// N100：被设置跳过的平台要说出来
// ─────────────────────────────────────────────────────────────────────

const PACK_SIMPLE = {
  metadata: { pack_id: "ux-pack", pack_name: "层级测试", description: "x" },
  workflow: { steps: [{ input_fields: ["topic"] }] },
};

/** 点一次「并发注入并共创」，返回状态区文本。 */
async function runMultiPlatform(response) {
  const dom = await loadPopup([PACK_SIMPLE], async (msg) => {
    if (msg.type === "EXECUTE_MULTI_PLATFORM") return response;
    return { success: true };
  });
  const doc = dom.window.document;
  const topic = doc.getElementById("multi-platform-topic");
  topic.value = "为什么冬天窗玻璃上会结冰花";
  topic.dispatchEvent(new dom.window.Event("input"));

  const btn = doc.getElementById("execute-multi-platform-btn");
  assert.equal(btn.disabled, false, "有勾选平台 + 有 prompt 时按钮应当可点");
  btn.click();
  await settle();

  return doc.getElementById("multi-platform-status").textContent.replace(/\s+/g, " ");
}

test("结果区说明「已按设置跳过：xxx」，并给出恢复办法", async () => {
  const text = await runMultiPlatform({
    success: true,
    result: {
      realResponseCount: 3,
      platformExecution: { skippedDisabledPlatforms: ["yuanbao", "chatgpt"] },
    },
  });

  assert.match(text, /共创成功/, "成功那行必须还在（不能被跳过提示覆盖）");
  assert.match(text, /已按设置跳过：腾讯元宝/, "被跳过的平台要用中文名说清楚");
  assert.match(text, /chatgpt/, "未登记显示名的平台至少要把 id 露出来，不能吞掉");
  assert.match(text, /设置页重新启用/, "只说跳过了不够，得告诉用户怎么改回来");
});

test("没有平台被跳过时不出现该提示（避免日常刷屏）", async () => {
  const text = await runMultiPlatform({
    success: true,
    result: { realResponseCount: 4, platformExecution: { skippedDisabledPlatforms: [] } },
  });
  assert.match(text, /共创成功/);
  assert.ok(!/已按设置跳过/.test(text), "没有跳过就别写这一行");
});

test("老回执没有 platformExecution 字段时也不许报错", async () => {
  const text = await runMultiPlatform({ success: true, result: { realResponseCount: 2 } });
  assert.match(text, /共创成功/);
  assert.ok(!/已按设置跳过/.test(text));
});

// ─────────────────────────────────────────────────────────────────────
// N101：设置页同级按钮必须同款
// ─────────────────────────────────────────────────────────────────────

test("两个「打开」按钮的 class 完全一致", () => {
  const tags = [...SETTINGS_HTML.matchAll(/<button[^>]*id="(openStyleEditorBtn|openPackEditorBtn)"[^>]*>/g)];
  assert.equal(tags.length, 2, "应当能找到两个「打开」按钮");
  const classes = tags.map((m) => /class="([^"]*)"/.exec(m[0])?.[1] || "");
  assert.equal(classes[0], classes[1], `同级按钮的 class 必须一致，实际：${classes.join(" vs ")}`);
  assert.ok(classes[0].includes("btn-inline"), "应当用统一的 .btn-inline");
});

test("设置页不再用内联 style 给按钮上色", () => {
  const tagStyles = [...SETTINGS_HTML.matchAll(/<[a-z]+[^>]*\bstyle="([^"]*)"/gi)].map((m) => m[1]);
  const colored = tagStyles.filter((s) => /background|color\s*:/i.test(s));
  assert.deepEqual(
    colored,
    [],
    `颜色应写在 class 里（改 CSS 才改得动），这些标签仍有内联配色：${colored.join(" | ")}`,
  );
});
