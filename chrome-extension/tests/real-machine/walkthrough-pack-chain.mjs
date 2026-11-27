/**
 * Pack 导入 → 执行 → 产出导出：验收人员视角走查（**这一份进仓库，可复跑**）
 *
 * 与 UI 那轮走查（acceptance-walkthrough.mjs）的区别：那轮看「按钮长相与可达性」，
 * 这轮看**数据链路是否兑现承诺** —— 导入说成功、存进去的是不是一份可用的 Pack；
 * 导出说导出、拿到手的文件能不能认出是哪个 Pack 什么时候跑的。
 *
 * 判据来自 docs/EXTERNAL_USER_ONBOARDING.md（外部用户指南）与 docs/PACK_DEVELOPMENT_GUIDE.md
 * 承诺的步骤，不是我自己想的用例：验收人员的任务是把「文档承诺 vs 实际发生」对上。
 *
 * 不触碰任何真实 AI 站点：执行段在页面内替换 chrome.runtime.sendMessage 的 EXECUTE_PACK
 * 分支（只伪造回执，其余透传真后台），验的是「拿到回执之后到导出」这一段契约。
 *
 * ## 为什么从 `.runtime/` 搬进 `tests/real-machine/`（2026-11-24，N144）
 *
 * 它原先住在 `.runtime/`（整个目录被 gitignore）⇒ 这份报告的 §1–§8 全部立基于
 * 「走查 10/10」这句话，而**判据本身不在仓库里**。想复核的人只能重写一遍，
 * 重写出来的未必是同一套判据。结论进仓库、判据不进仓库 = 最难查的不复现。
 *
 * ## 取证 vs 门禁（与 walkthrough-run-history / ui-geometry 同一套规矩）
 *
 * | 模式 | 命令 | 证据落哪 |
 * |---|---|---|
 * | 取证 | `npm run audit:pack-chain` | `collaboration/results/real-machine-runs/evidence/pack-chain-walkthrough/` |
 * | 门禁 | `npm run gate:pack-chain` | `chrome-extension/.runtime/shots/pack-chain/`（gitignored） |
 */
import { chromium } from "playwright";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { launchGuardedContext } from "./profile-lock.mjs";
import { assertCandidatesAllowed } from "./platform-freeze.mjs";

const GATE_MODE = process.argv.includes("--gate");
const EXT = new URL("../../dist/", import.meta.url).pathname;
const OUT = GATE_MODE
  ? new URL("../../.runtime/shots/pack-chain/", import.meta.url).pathname
  : new URL("../../../collaboration/results/real-machine-runs/evidence/pack-chain-walkthrough/", import.meta.url).pathname;
const PROFILE = `/tmp/ai-collab-pack-chain-${process.pid}`; // 每次全新 profile：SW 脚本会被 profile 缓存，固定目录会跑旧代码
mkdirSync(OUT, { recursive: true });
mkdirSync(PROFILE, { recursive: true });

assertCandidatesAllowed([]);

const findings = [];
/**
 * @param {string} id
 * @param {string} stage
 * @param {string} action 用户做了什么
 * @param {string} expected 文档/文案承诺了什么
 * @param {any} actual 实际发生
 * @param {"ok"|"gap"|"warn"} verdict
 * @param {string} [note]
 */
const rec = (id, stage, action, expected, actual, verdict, note = "") => {
  findings.push({ id, stage, action, expected, actual, verdict, note });
  const mark = verdict === "ok" ? "✅" : verdict === "gap" ? "❌" : "⚠️ ";
  console.log(`${mark} ${id} [${stage}] ${action}`);
  console.log(`     期望：${expected}`);
  console.log(`     实际：${typeof actual === "string" ? actual : JSON.stringify(actual)}`);
  if (note) console.log(`     备注：${note}`);
};

const context = await launchGuardedContext(
  chromium,
  PROFILE,
  {
    headless: false,
    viewport: { width: 900, height: 900 },
    ignoreDefaultArgs: ["--disable-extensions"],
    args: [
      "--enable-unsafe-extension-debugging",
      `--disable-extensions-except=${EXT}`,
      `--load-extension=${EXT}`,
      "--no-first-run",
      "--no-default-browser-check",
    ],
  },
  { purpose: "pack-chain-walkthrough" },
);

const sw = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
const extId = new URL(sw.url()).host;
const url = (p) => `chrome-extension://${extId}/${p}`;

const SMOKE_PATH = new URL("../../../packs/examples/external-user-smoke.json", import.meta.url).pathname;
const SMOKE = JSON.parse(readFileSync(SMOKE_PATH, "utf-8"));

/** 读 storage 里的 packs（从扩展页面上下文调，才是同一份存储）。 */
async function readPacks(page) {
  return page.evaluate(async () => {
    const r = await chrome.storage.local.get("packs");
    return r.packs || [];
  });
}

async function resetPacks(page, packs = []) {
  await page.evaluate(async (p) => {
    await chrome.storage.local.set({ packs: p });
  }, packs);
}

/** 在编辑器页里走一次「选文件 → 确认导入」，返回状态栏文本。 */
async function importFile(page, filePath, strategy = null) {
  await page.setInputFiles("#importFile", filePath); // 隐藏 input：只能走文件注入，点不了系统对话框
  await page.waitForTimeout(250);
  if (strategy) {
    await page.check(`input[name="mergeStrategy"][value="${strategy}"]`);
  }
  const optsVisible = await page.evaluate(() => {
    const el = document.getElementById("importOptions");
    return el ? el.classList.contains("visible") : false;
  });
  await page.click("#confirmImportBtn");
  await page.waitForTimeout(500);
  const status = await page.textContent("#statusBar"); // 编辑器是 #statusBar，popup 才是 #status
  return { status: (status || "").replace(/\s+/g, " ").trim(), optsVisible };
}

// ─────────────────────────────────────────────────────────────
// 入口：按指南路径「popup → 导入 / 管理」进编辑器
// ─────────────────────────────────────────────────────────────
const popup = await context.newPage();
await popup.goto(url("popup.html"), { waitUntil: "domcontentloaded" });
await popup.waitForTimeout(500);
await resetPacks(popup, []);
await popup.reload();
await popup.waitForTimeout(400);

const popupOpenPromise = context.waitForEvent("page");
await popup.click("#openPackEditorBtn");
const editor = await popupOpenPromise;
await editor.waitForLoadState("domcontentloaded");
await editor.waitForTimeout(600);

rec(
  "P1",
  "入口",
  "popup 点「📦 管理 Pack」",
  "按指南路径能打开 Pack 编辑器",
  // P0-2 之后入口 URL 带 `?from=popup`，用 endsWith 会判成没打开。
  // 判据改成「打开的是编辑器页」，查询串不影响结论。
  /pack-editor\.html/.test(editor.url()) ? `已打开 ${editor.url().split("/").pop()}` : editor.url(),
  /pack-editor\.html/.test(editor.url()) ? "ok" : "gap",
);

// ─────────────────────────────────────────────────────────────
// T1 首次导入（指南步骤 4：默认「合并」）
// ─────────────────────────────────────────────────────────────
const t1 = await importFile(editor, SMOKE_PATH);
const packs1 = await readPacks(editor);

rec(
  "T1",
  "导入",
  "选 external-user-smoke.json，保持默认「合并」→ 确认导入",
  "状态栏「导入成功: 1 个 Pack」（指南步骤 4 的成功标志），storage 里 1 条",
  `状态「${t1.status}」· 选项面板 visible=${t1.optsVisible} · storage ${packs1.length} 条`,
  t1.status.includes("导入成功: 1 个 Pack") && packs1.length === 1 ? "ok" : "gap",
  `id 列表：${packs1.map((p) => p.metadata?.pack_id).join(", ") || "(空)"}`,
);

// ─────────────────────────────────────────────────────────────
// T2 ★ 同一个文件再导一次（默认「合并」）——
//     文案写「合并 (保留现有 Pack)」，用户读到的是「不覆盖、我的东西还在」。
//     真实用户行为：指南让保持默认合并，装完再导一次确认一下，很常见。
// ─────────────────────────────────────────────────────────────
const t2 = await importFile(editor, SMOKE_PATH);
const packs2 = await readPacks(editor);

rec(
  "T2",
  "导入",
  "同一个文件再导一次（仍默认「合并」）",
  "同一 pack_id 只有一份 —— 要么跳过并说明，要么覆盖；都不该出现两份",
  `状态「${t2.status}」· storage ${packs2.length} 条 · id 列表 [${packs2.map((p) => p.metadata?.pack_id).join(", ")}]`,
  packs2.length === 1 ? "ok" : "gap",
  packs2.length > 1 ? "同 id 重复条目：点第二个的时候后台按 id 找第一份 ⇒ 可能跑错的 Pack" : "",
);

// ─────────────────────────────────────────────────────────────
// T3 批量导入：一份新 + 一份已存在（默认「合并」）
//     期望：新增 1，已存在那个有说法；状态栏不能只报成功数。
// ─────────────────────────────────────────────────────────────
const batchPath = "/tmp/pack-chain-batch.json";
const NEW_PACK = {
  metadata: { pack_id: "walkthrough-new", pack_name: "走查新增", description: "x" },
  workflow: { steps: [{ id: "s1", name: "回声", type: "ai", input_fields: [], output_field: "out", prompt_template: "hi" }] },
};
writeFileSync(batchPath, JSON.stringify({ packs: [SMOKE, NEW_PACK] }, null, 2));
const beforeT3 = await readPacks(editor);
const t3 = await importFile(editor, batchPath);
const packs3 = await readPacks(editor);

rec(
  "T3",
  "导入",
  "批量导入 {packs:[已存在的冒烟, 新增]}（默认合并）",
  "新增 1 个；已存在那个要么跳过要么替换，状态里要说清楚",
  `状态「${t3.status}」· storage ${beforeT3.length} → ${packs3.length} 条`,
  packs3.length === beforeT3.length + 1 && /跳过|已存在|覆盖/.test(t3.status) ? "ok" : "gap",
);

// ─────────────────────────────────────────────────────────────
// T4 ★ 结构残缺的 Pack（有 pack_id，但没有 workflow / steps）
//     导入是否会说「这个 Pack 跑不起来」？
// ─────────────────────────────────────────────────────────────
const brokenPath = "/tmp/pack-chain-broken.json";
writeFileSync(
  brokenPath,
  JSON.stringify({ metadata: { pack_id: "walkthrough-broken", pack_name: "残缺 Pack" } }, null, 2),
);
const t4 = await importFile(editor, brokenPath);
const packs4 = await readPacks(editor);
const brokenStored = packs4.find((p) => p.metadata?.pack_id === "walkthrough-broken");

rec(
  "T4",
  "导入",
  "导入只有 metadata、没有 workflow 的 Pack",
  "导入时就说明它缺什么（否则用户会点运行，然后在执行期拿到看不懂的错）",
  `状态「${t4.status}」· 是否入库=${Boolean(brokenStored)}`,
  brokenStored ? "gap" : "ok",
  brokenStored ? "结构残缺的 Pack 被当成正常 Pack 收下了（导入成功≠能用）" : "",
);

// ─────────────────────────────────────────────────────────────
// T5 非 JSON 文件（指南「卡住了怎么办」里承诺会报「文件格式错误」）
// ─────────────────────────────────────────────────────────────
const txtPath = "/tmp/pack-chain-notjson.json";
writeFileSync(txtPath, "this is not json");
await editor.setInputFiles("#importFile", txtPath);
await editor.waitForTimeout(300);
const t5status = (await editor.textContent("#statusBar")) || "";
rec(
  "T5",
  "导入",
  "选一个不是 JSON 的文件",
  "「文件格式错误: ...」（指南第 3 节承诺的提示）",
  `状态「${t5status.replace(/\s+/g, " ").trim()}」`,
  /文件格式错误/.test(t5status) ? "ok" : "gap",
);

// ─────────────────────────────────────────────────────────────
// T6 popup 列表是否把重复条目原样展示（同一个 id 出现两次）
// ─────────────────────────────────────────────────────────────
await popup.reload();
await popup.waitForTimeout(600);
const listInfo = await popup.evaluate(() => {
  const items = [...document.querySelectorAll("#packList .pack-item")];
  return items.map((el) => ({
    id: el.dataset.id,
    name: (el.querySelector(".pack-name")?.textContent || "").trim(),
    radio: el.querySelector(".pack-radio")?.value,
  }));
});
const dupIds = listInfo.map((x) => x.id).filter((v, i, a) => a.indexOf(v) !== i);
rec(
  "T6",
  "列表",
  "popup 刷新后看列表",
  "每个 Pack 一行，id 唯一（同 id 两条会让「我点的是哪一条」失去意义）",
  `${listInfo.length} 行 · id=[${listInfo.map((x) => x.id).join(", ")}] · 重复=${dupIds.join(",") || "无"}`,
  dupIds.length === 0 ? "ok" : "gap",
);

// ─────────────────────────────────────────────────────────────
// T7 执行段：伪造 EXECUTE_PACK 回执，验「回执 → 产出面板 → 导出文件」契约
// ─────────────────────────────────────────────────────────────
await popup.evaluate(() => {
  const real = chrome.runtime.sendMessage.bind(chrome.runtime);
  chrome.runtime.sendMessage = async (msg) => {
    if (msg?.type === "EXECUTE_PACK") {
      window.__lastExecute = { packId: msg.packId, input: msg.input, tabId: msg.tabId };
      return {
        success: true,
        result: {
          packId: msg.packId,
          output: { ai_reply: "你好，Prompt Pack 冒烟自检通过。", extra_note: "第二段产出" },
          steps: [{ stepId: "step_1_echo", status: "completed" }],
        },
      };
    }
    return real(msg);
  };
  // 选中无字段 Pack 并运行
  const radio = document.querySelector("#packList input.pack-radio[value='external-user-smoke']");
  if (radio) { radio.checked = true; radio.dispatchEvent(new Event("change", { bubbles: true })); }
});
await popup.waitForTimeout(400);
const panelAfterSelect = await popup.evaluate(() => ({
  panelHidden: document.getElementById("pack-input-panel")?.hidden,
  hint: (document.querySelector(".pack-no-input")?.textContent || "").trim(),
  runDisabled: document.getElementById("run-pack-btn")?.disabled,
}));
await popup.click("#run-pack-btn");
await popup.waitForTimeout(700);
const outState = await popup.evaluate(() => ({
  hidden: document.getElementById("pack-output-panel")?.hidden,
  fields: [...document.querySelectorAll("#pack-output-fields > details")].map((d) => d.dataset.field),
  status: (document.getElementById("status")?.textContent || "").replace(/\s+/g, " ").trim(),
  lastExecute: window.__lastExecute,
}));
rec(
  "T7",
  "执行",
  "选中「冒烟自检」（无输入字段）→ 点「运行 Pack」",
  "面板可见 + 明确「无需输入，可直接运行」；点运行后产出面板列出回执里的字段",
  `选中后 panel.hidden=${panelAfterSelect.panelHidden} 提示「${panelAfterSelect.hint}」run.disabled=${panelAfterSelect.runDisabled}；运行后 hidden=${outState.hidden} 字段=[${outState.fields.join(", ")}] 状态「${outState.status}」`,
  panelAfterSelect.panelHidden === false && outState.fields.length === 2 ? "ok" : "gap",
  `发给后台的包：packId=${outState.lastExecute?.packId} tabId=${outState.lastExecute?.tabId}`,
);

// ─────────────────────────────────────────────────────────────
// T8 ★ 导出 JSON：文件里有没有「哪个 Pack、什么时候跑的」
//     —— 用户过几天打开这个名字叫 pack-output-1732xxx.json 的文件，能认出什么？
// ─────────────────────────────────────────────────────────────
const downloadPromise = popup.waitForEvent("download");
await popup.click("#export-output-btn");
const download = await downloadPromise;
const savedTo = `${OUT}${download.suggestedFilename()}`;
await download.saveAs(savedTo);
const exported = JSON.parse(readFileSync(savedTo, "utf-8"));
// 判据第一版写错了：在**顶层**找 pack_id / executedAt，而实现把元信息放在
// `_meta` 里（刻意保持顶层产出字段不变 —— 老用法读的是平表）。于是「命中无」
// 是尺子量错对象，不是功能缺失。这里按实现形状读，并同时要求产出字段仍在顶层。
const metaBlock = exported._meta || exported.__meta__ || null;
const outputKeys = Object.keys(exported).filter((k) => k !== "_meta" && k !== "__meta__");
const metaOk = Boolean(metaBlock && metaBlock.pack_id && metaBlock.executed_at);
const outputOk = outputKeys.length === 2;

rec(
  "T8",
  "导出",
  "执行完点「导出 JSON」",
  "文件能自证是哪一次执行：至少 pack_id / 执行时间；且产出字段仍在顶层（老用法不破）",
  `文件名「${download.suggestedFilename()}」· 顶层键 [${Object.keys(exported).join(", ")}] · _meta=${metaBlock ? JSON.stringify({ pack_id: metaBlock.pack_id, pack_name: metaBlock.pack_name, executed_at: metaBlock.executed_at }) : "无"} · 产出键 [${outputKeys.join(", ")}]`,
  metaOk && outputOk ? "ok" : "gap",
);

// ─────────────────────────────────────────────────────────────
// T9 二次执行后导出：产出是否互相污染 / 是否只留最后一次
// ─────────────────────────────────────────────────────────────
await popup.evaluate(() => {
  const real = chrome.runtime.sendMessage;
  const prev = real;
  chrome.runtime.sendMessage = async (msg) => {
    if (msg?.type === "EXECUTE_PACK") {
      return { success: true, result: { packId: msg.packId, output: { only_this: "第二次执行的产出" }, steps: [] } };
    }
    return prev(msg);
  };
  const radio = document.querySelector("#packList input.pack-radio[value='external-user-smoke']");
  if (radio) { radio.checked = true; radio.dispatchEvent(new Event("change", { bubbles: true })); }
});
await popup.waitForTimeout(300);
await popup.click("#run-pack-btn");
await popup.waitForTimeout(600);
const afterSecond = await popup.evaluate(() => ({
  fields: [...document.querySelectorAll("#pack-output-fields > details")].map((d) => d.dataset.field),
}));

rec(
  "T9",
  "执行",
  "再跑一次（回执里只有 another 字段）",
  "面板只显示本次的产出，不残留上一轮字段（清空逻辑必须在 executePack 开头）",
  `字段=[${afterSecond.fields.join(", ")}]`,
  afterSecond.fields.length === 1 && afterSecond.fields[0] === "only_this" ? "ok" : "gap",
);

// ─────────────────────────────────────────────────────────────
// T10 ★ 显式清理入口（设置页「数据维护」）
//     判据三层，缺一层这功能就不算对：
//       ① 有重复时入口出现并说清楚删几条
//       ② **第一次点击不能删**（只进入确认态），取消也不删
//       ③ 第二次点击才删，且保留第一份
// ─────────────────────────────────────────────────────────────
const CLEAN_PACK = {
  metadata: { pack_id: "dup.pack", pack_name: "重复包", description: "第一份" },
  workflow: { steps: [{ id: "s1", name: "回声", type: "ai", output_field: "out", prompt_template: "hi" }] },
};
await editor.evaluate(async (pack) => {
  const second = { ...pack, metadata: { ...pack.metadata, description: "第二份" } };
  const keep = {
    metadata: { pack_id: "keep.pack", pack_name: "保留包" },
    workflow: { steps: [{ id: "s1", name: "回声", type: "ai", output_field: "out", prompt_template: "hi" }] },
  };
  await chrome.storage.local.set({ packs: [pack, second, keep] });
}, CLEAN_PACK);

const settingsPage = await context.newPage();
await settingsPage.goto(url("settings.html"), { waitUntil: "domcontentloaded" });
await settingsPage.waitForTimeout(700);

const seedCount = (await readPacks(settingsPage)).length;
const offered = await settingsPage.evaluate(() => {
  const cancel = document.getElementById("cancel-cleanup-btn");
  const actions = document.getElementById("duplicate-actions");
  return {
    status: (document.getElementById("duplicate-status")?.textContent || "").replace(/\s+/g, " ").trim(),
    actionsHidden: actions?.hidden,
    btn: (document.getElementById("cleanup-duplicates-btn")?.textContent || "").trim(),
    cancelHidden: cancel?.hidden,
    // 光看 hidden 属性不够：`.btn-inline { display: inline-flex }` 会盖掉
    // UA 的 [hidden]{display:none}，属性为 true 也照样显示（本轮实测踩到）。
    // 所以直接量可见性 —— 这才是用户看到的东西。
    cancelVisible: cancel ? cancel.getBoundingClientRect().width > 0 && getComputedStyle(cancel).display !== "none" : null,
  };
});

// ① 入口出现 + 文案说清
rec(
  "T10a",
  "清理",
  "storage 里预置 3 条（其中 2 条同 id），打开设置页",
  "显示「发现 1 条重复」与「×2」，给出清理按钮，**且不该有「取消」**（还没进入确认态）",
  `storage ${seedCount} 条 · 状态「${offered.status}」· actions.hidden=${offered.actionsHidden} · 按钮「${offered.btn}」· 取消 hidden=${offered.cancelHidden} 可见=${offered.cancelVisible}`,
  offered.actionsHidden === false &&
    /发现 1 条重复/.test(offered.status) &&
    /×2/.test(offered.status) &&
    offered.cancelVisible === false
    ? "ok"
    : "gap",
);

await settingsPage.screenshot({ path: `${OUT}settings-cleanup-offered.png`, fullPage: true });

// ② 第一次点击只进入确认态，不删
await settingsPage.click("#cleanup-duplicates-btn");
await settingsPage.waitForTimeout(250);
const armed = await settingsPage.evaluate(() => ({
  status: (document.getElementById("duplicate-status")?.textContent || "").replace(/\s+/g, " ").trim(),
  btn: (document.getElementById("cleanup-duplicates-btn")?.textContent || "").trim(),
  cancelHidden: document.getElementById("cancel-cleanup-btn")?.hidden,
  danger: document.getElementById("cleanup-duplicates-btn")?.classList.contains("btn-danger"),
}));
const countAfterArm = (await readPacks(settingsPage)).length;
await settingsPage.screenshot({ path: `${OUT}settings-cleanup-armed.png`, fullPage: true });

rec(
  "T10b",
  "清理",
  "点一次「清理重复条目」",
  "只进入确认态：按钮变「确认清理 1 条」、出现「取消」，**storage 不动**",
  `storage ${seedCount} → ${countAfterArm} 条 · 按钮「${armed.btn}」(btn-danger=${armed.danger}) · 取消 hidden=${armed.cancelHidden} · 状态「${armed.status}」`,
  countAfterArm === seedCount && /确认清理 1 条/.test(armed.btn) && armed.cancelHidden === false && armed.danger === true
    ? "ok"
    : "gap",
);

// ②b 取消也不删
await settingsPage.click("#cancel-cleanup-btn");
await settingsPage.waitForTimeout(400);
const afterCancelCount = (await readPacks(settingsPage)).length;
const afterCancel = await settingsPage.evaluate(() => ({
  btn: (document.getElementById("cleanup-duplicates-btn")?.textContent || "").trim(),
  cancelHidden: document.getElementById("cancel-cleanup-btn")?.hidden,
}));

rec(
  "T10c",
  "清理",
  "点「取消」",
  "回到未确认态，storage 仍不动",
  `storage ${afterCancelCount} 条 · 按钮「${afterCancel.btn}」· 取消 hidden=${afterCancel.cancelHidden}`,
  afterCancelCount === seedCount && /清理重复条目/.test(afterCancel.btn) && afterCancel.cancelHidden === true ? "ok" : "gap",
);

// ③ 两次点击才真删
await settingsPage.click("#cleanup-duplicates-btn");
await settingsPage.waitForTimeout(200);
await settingsPage.click("#cleanup-duplicates-btn");
await settingsPage.waitForTimeout(600);
const cleaned = await settingsPage.evaluate(() => ({
  status: (document.getElementById("duplicate-status")?.textContent || "").replace(/\s+/g, " ").trim(),
  actionsHidden: document.getElementById("duplicate-actions")?.hidden,
}));
const finalPacks = await readPacks(settingsPage);
const keptFirst = finalPacks.find((p) => p.metadata?.pack_id === "dup.pack");

rec(
  "T10d",
  "清理",
  "再点一次并确认",
  "删掉多余那 1 条、保留第一份，并报「已清理 1 条」",
  `storage ${seedCount} → ${finalPacks.length} 条 · 保留的 description=「${keptFirst?.metadata?.description}」· 状态「${cleaned.status}」· actions.hidden=${cleaned.actionsHidden}`,
  finalPacks.length === 2 &&
    keptFirst?.metadata?.description === "第一份" &&
    /已清理 1 条重复/.test(cleaned.status) &&
    cleaned.actionsHidden === true
    ? "ok"
    : "gap",
);

// ─────────────────────────────────────────────────────────────
await popup.screenshot({ path: `${OUT}popup-final.png`, fullPage: true });
await settingsPage.screenshot({ path: `${OUT}settings-cleanup.png`, fullPage: true });
await editor.screenshot({ path: `${OUT}editor-final.png`, fullPage: true });

const summary = {
  ran_at: new Date().toISOString(),
  extension_id: extId,
  total: findings.length,
  ok: findings.filter((f) => f.verdict === "ok").length,
  gap: findings.filter((f) => f.verdict === "gap").length,
  warn: findings.filter((f) => f.verdict === "warn").length,
  findings,
};
writeFileSync(`${OUT}walkthrough.json`, JSON.stringify(summary, null, 2));

console.log(`\n=== 汇总 ===`);
console.log(`共 ${summary.total} 项：通过 ${summary.ok} · 不通过 ${summary.gap} · 需改进 ${summary.warn}`);
console.log(`证据：${OUT}walkthrough.json`);

await context.close();
// 退出码：**按仓库既有写法** `通过 ? 0 : 1`。
// 写成 `gap > 0 ? 1 : 0` 语义一样，但 gate-chain 的静态判据（正则找 `: 1` 结尾）
// 认不出来 —— 那会让「门禁失败必须非零退出码」这条守护对本脚本失效。统一写法。
// 用 `exitCode` 而不是 `exit()`，让最后几行日志先 flush。
process.exitCode = summary.gap === 0 ? 0 : 1;
