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

  // N180：平台默认不再全勾（要等「登没登录」的探测结果），所以本测试先显式勾上。
  // 本测试测的是**结果区文案**，不是默认勾选策略 —— 那条另有专门的门禁。
  setAllPlatforms(dom, true);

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

// ─────────────────────────────────────────────────────────────────────
// N120：禁用按钮「差什么」不能只写在 title 上
//
// 成因很朴素：`disabled` 元素**不可聚焦**，Tab 直接跳过，读屏也不会念它。
// 于是 N118 补的那句 `title` 对鼠标用户有效、对键盘与屏幕阅读器用户等于不存在 ——
// 「在最需要解释的人面前没有解释」。
//
// 所以判据不是「有没有 title」（N118 已经测过），而是**同一句话有没有变成可见文字**。
// 顺带钉死两条容易退化的细节：两处文案必须一致；提示清空后要能折叠（不留空白）。
// ─────────────────────────────────────────────────────────────────────

/** 把多平台面板的平台勾选状态整体改掉。 */
function setAllPlatforms(dom, checked) {
  const doc = dom.window.document;
  for (const cb of doc.querySelectorAll("#multi-platform-options input[data-platform]")) {
    cb.checked = checked;
    cb.dispatchEvent(new dom.window.Event("change"));
  }
}

test("★ N120：多平台按钮的「差什么」有可见文字，与 title 同句", async () => {
  const dom = await loadPopup([PACK_SIMPLE], async () => ({ success: true }));
  const doc = dom.window.document;

  const btn = doc.getElementById("execute-multi-platform-btn");
  const hint = doc.getElementById("multi-platform-hint");
  assert.ok(hint, "按钮下方必须有可见提示元素（N120）");

  // N180：平台默认**不勾**（要等「开没开、登没登」的探测结果回来）。
  // 所以初始缺的是平台，不是主题 —— 与 N120 写这条测试时的前提刚好相反。
  assert.equal(btn.disabled, true, "什么都没填时按钮应当禁用");
  assert.equal(hint.textContent, "请先勾选至少一个平台", "原因必须可见，不能只躺在 title 里");
  assert.equal(btn.title, hint.textContent, "title 与可见文字必须是同一句");

  // 勾上平台、主题仍空 ⇒ 原因换成「缺主题」
  setAllPlatforms(dom, true);
  assert.equal(btn.disabled, true, "只勾平台、不填主题时仍该禁用");
  assert.equal(hint.textContent, "请先填写主题", "原因要跟着当前的缺项走");
  assert.equal(btn.title, hint.textContent, "两处文案不一致比没有更坏");

  // 再取消 ⇒ 回到「缺平台」（顺序不能只测一个方向）
  setAllPlatforms(dom, false);
  assert.equal(btn.disabled, true);
  assert.equal(hint.textContent, "请先勾选至少一个平台");

  // 恢复勾选 + 填主题 ⇒ 可点，且提示清空（`.action-hint:empty` 会折叠，不留空白）
  setAllPlatforms(dom, true);
  const topic = doc.getElementById("multi-platform-topic");
  topic.value = "为什么冬天窗玻璃上会结冰花";
  topic.dispatchEvent(new dom.window.Event("input"));
  assert.equal(btn.disabled, false, "条件齐了就该能点");
  assert.equal(hint.textContent, "", "能点了就别再留着上一句原因");
  assert.equal(btn.title, "", "title 也要跟着清掉");
});

test("★ N120：Studio 生成按钮同样有可见原因，勾选后清空", async () => {
  const dom = await loadPopup([PACK_SIMPLE], async () => ({ success: true }));
  const doc = dom.window.document;

  const btn = doc.getElementById("generate-studio-btn");
  const hint = doc.getElementById("studio-hint");
  assert.ok(hint, "Studio 面板也要有可见提示元素");

  // 三个类型默认都不勾
  assert.equal(btn.disabled, true);
  assert.equal(hint.textContent, "请先勾选至少一种产物类型");
  assert.equal(btn.title, hint.textContent);

  const audio = doc.getElementById("studio-audio");
  audio.checked = true;
  audio.dispatchEvent(new dom.window.Event("change"));
  assert.equal(btn.disabled, false);
  assert.equal(hint.textContent, "", "勾了类型就该把原因撤掉");
});

test("N120：提示不做成 live region，且在 DOM 顺序上紧跟按钮", () => {
  // 这一段随每次输入变化，挂 aria-live 会把读屏用户灌爆；
  // 它在正常阅读顺序里、需要的人念得到就够了。
  for (const id of ["multi-platform-hint", "studio-hint"]) {
    const tag = new RegExp(`<p[^>]*id="${id}"[^>]*>`).exec(POPUP_HTML)?.[0] || "";
    assert.ok(tag, `应当能找到 #${id}`);
    assert.ok(!/aria-live/.test(tag), `#${id} 不该是 live region（每次输入都会变）`);
  }

  // 顺序：按钮 → 提示 → 状态区。提示若跑到按钮前面，读屏用户会先听到「缺什么」
  // 再听到按钮，因果倒置。
  //
  // 定位用 `(?<![-\w])id="X"`：这三个元素都带 `data-testid="同一串"`，
  // 直接找 `id="X"` 会同时命中 `data-testid` 里那一段（第一次踩到就是这里）。
  const posOf = (id) => {
    const hits = [...POPUP_HTML.matchAll(new RegExp(`(?<![-\\w])id="${id}"`, "g"))];
    assert.equal(hits.length, 1, `#${id} 应当只出现一次真实 id 属性，实际 ${hits.length} 次`);
    return hits[0].index;
  };
  const order = ["execute-multi-platform-btn", "multi-platform-hint", "multi-platform-status"];
  const idx = order.map(posOf);
  assert.deepEqual(
    [...idx].sort((a, b) => a - b),
    idx,
    `DOM 顺序应当是 按钮 → 提示 → 状态区，实际下标 ${idx.join(" / ")}`,
  );
});

// ─────────────────────────────────────────────────────────────────────
// 展示层去重：storage 里的历史重复条目不许原样变成多行同名卡片
//
// 走查 T6（2026-11-24）：导入同一个文件两次之后，popup 列表出现 **3 行同 id**
// 的「冒烟自检」。用户点第二行，后台按 id `find` 到第一行 ⇒「我点的是这条，
// 跑的是那条」。后台已经修了写入路径，但展示层直接读 storage（不经后台），
// 所以历史脏数据必须在这里折叠掉。
// ─────────────────────────────────────────────────────────────────────

test("★ 同 id 重复条目：列表只出现一行（保留第一份），并说明折叠了几条", async () => {
  const dupFirst = {
    metadata: { pack_id: "dup.pack", pack_name: "重复包", description: "第一份" },
    workflow: { steps: [] },
  };
  const dupSecond = {
    metadata: { pack_id: "dup.pack", pack_name: "重复包", description: "第二份" },
    workflow: { steps: [] },
  };
  const other = {
    metadata: { pack_id: "other.pack", pack_name: "另一个包", description: "无关" },
    workflow: { steps: [] },
  };

  const dom = await loadPopup([dupFirst, dupSecond, other], async () => ({ success: true }));
  await settle();

  const doc = dom.window.document;
  const items = [...doc.querySelectorAll("#packList .pack-item")];
  assert.deepEqual(
    items.map((el) => el.dataset.id),
    ["dup.pack", "other.pack"],
    "同一个 id 只能占一行",
  );
  assert.equal(
    items[0].querySelector(".pack-desc").textContent,
    "第一份",
    "保留第一份：执行器与 selectPack 都取第一个命中，折叠不能改变「实际跑的是哪个」",
  );

  // 折叠不能静默 —— 用户有权知道 storage 里曾有多余的
  const status = doc.getElementById("status").textContent || "";
  assert.match(status, /1 条同 id 重复已折叠/, `状态栏要说明折叠了几条，实际：${status}`);
});
