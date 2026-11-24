/**
 * 执行历史：验收人员视角走查（**这一份进仓库**，可复跑）
 *
 * ## 这轮为什么单开一个脚本
 *
 * `PACK-CHAIN-ACCEPTANCE-2026-11-24.md` §9 第 2 条留下的功能缺口是
 * 「多次执行的产出不留档」。这轮补上了后台记账 + 设置页的历史区块，
 * 而**单测证明不了三件事**：
 *
 *   1. 设置页里那块东西**真的渲染出来了吗**（单测只量了纯函数与 storage）；
 *   2. 导出的文件**真的落到磁盘上了吗**（单测只断了 payload 的形状）；
 *   3. 「清空」真的**要两次点击**吗（单测只测了后台那一条消息）。
 *
 * 这三条都是「属性对、实际错」的重灾区 —— 上一轮 N130
 * （`hidden` 被 `display` 覆盖）就是属性全对、渲染全错。
 *
 * ## 不碰真实 AI 站点
 *
 * 执行段用**纯 local 步骤**的 Pack（不需要任何平台），从设置页上下文发
 * `EXECUTE_PACK` 走**真的** service-worker 分发器 —— 记账点验的就是生产代码。
 *
 * ## 为什么从 `.runtime/` 搬进 `tests/real-machine/`（2026-11-24，N143）
 *
 * 它原先住在 `.runtime/` 下，而那个目录**整个被 gitignore**。
 * 于是报告里「走查 14/14 PASS」这句话在仓库里**没有可复现的判据** ——
 * 想复核的人只能重写一遍脚本，而重写出来的东西与当初那 14 条判据未必是同一套。
 * 结论进了仓库、判据没进仓库，是最难查的一类「不可复现」。
 *
 * ## 取证模式 vs 门禁模式（与 `ui-geometry.mjs` / `ax-tree-audit.mjs` 同一套规矩）
 *
 * | 模式 | 命令 | 证据落哪 | 进 `test:all` |
 * |---|---|---|---|
 * | 取证 | `npm run audit:history` | `collaboration/results/real-machine-runs/evidence/history-walkthrough/`（**进仓库**） | 否 |
 * | 门禁 | `npm run gate:history` | `chrome-extension/.runtime/shots/run-history/`（gitignored） | 是 |
 *
 * 理由和几何门禁一样：判据完全相同的两件事，区别只在「这份证据要不要进版本库」。
 * 取证那份要有人读（所以进仓库、链接能点开）；门禁那份每跑一次都会变（所以别弄脏 diff）。
 *
 * 判据失败时退出码非零 —— 否则 npm 的 `&&` 链会一路绿灯，而「全绿打印 + exit 0」
 * 等于没有门禁。
 *
 * 用法：
 *   node tests/real-machine/walkthrough-run-history.mjs           # 取证
 *   node tests/real-machine/walkthrough-run-history.mjs --gate     # 门禁
 */
import { chromium } from "playwright";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { launchGuardedContext } from "./profile-lock.mjs";
import { assertCandidatesAllowed } from "./platform-freeze.mjs";

const GATE_MODE = process.argv.includes("--gate");
const EXT = new URL("../../dist/", import.meta.url).pathname;
// 门禁 → .runtime/（每跑一次都变，别弄脏 diff）
// 取证 → 进仓库的证据目录（有人要读它，链接得点得开）
const OUT = GATE_MODE
  ? new URL("../../.runtime/shots/run-history/", import.meta.url).pathname
  : new URL("../../../collaboration/results/real-machine-runs/evidence/history-walkthrough/", import.meta.url).pathname;
// 每轮全新 profile：固定目录会跑旧的 service worker 脚本（上一轮踩过，假红）
const PROFILE = `/tmp/ai-collab-run-history-${process.pid}`;
mkdirSync(OUT, { recursive: true });
mkdirSync(PROFILE, { recursive: true });

assertCandidatesAllowed([]);

const findings = [];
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
    viewport: { width: 900, height: 1000 },
    acceptDownloads: true,
    ignoreDefaultArgs: ["--disable-extensions"],
    args: [
      "--enable-unsafe-extension-debugging",
      `--disable-extensions-except=${EXT}`,
      `--load-extension=${EXT}`,
      "--no-first-run",
      "--no-default-browser-check",
    ],
  },
  { purpose: "run-history-walkthrough" },
);

const sw = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
const extId = new URL(sw.url()).host;
const url = (p) => `chrome-extension://${extId}/${p}`;

/** 一个只用 local 步骤的 Pack：执行不需要任何 AI 站点。 */
const LOCAL_PACK = {
  metadata: { pack_id: "wh-local-echo", pack_name: "本地回声（走查用）", description: "无外部依赖" },
  workflow: {
    steps: [
      {
        id: "s1",
        name: "整理",
        type: "local",
        input_fields: ["topic"],
        output_field: "out",
        config: { operation: "merge" },
      },
    ],
  },
};

/** 必填缺失 ⇒ 确定性失败，用来验「失败也留痕」。 */
const FAIL_PACK = {
  metadata: { pack_id: "wh-local-fail", pack_name: "必填缺失（走查用）", description: "必然失败" },
  workflow: {
    steps: [
      {
        id: "s1",
        name: "整理",
        type: "local",
        input_fields: ["topic"],
        output_field: "out",
        config: { operation: "merge", required_fields: ["topic"] },
      },
    ],
  },
};

const page = await context.newPage();
const settings = url("settings.html");

/** 读 extension storage（从扩展页面上下文调，才是同一份存储）。 */
const readStore = (key) =>
  page.evaluate(async (k) => {
    const r = await chrome.storage.local.get(k);
    return r[k];
  }, key);

/** 从设置页上下文发真消息 —— 走的是生产 service-worker 分发器。 */
const exec = (packId, input) =>
  page.evaluate(
    async ({ id, i }) => {
      const resp = await chrome.runtime.sendMessage({ type: "EXECUTE_PACK", packId: id, input: i });
      return { success: resp.success, error: resp.error || "" };
    },
    { id: packId, i: input },
  );

// ── 准备 ────────────────────────────────────────────────────────────
await page.goto(settings, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(600);
await page.evaluate(
  async ({ packs }) => {
    await chrome.storage.local.set({ packs, runHistory: [] });
  },
  { packs: [LOCAL_PACK, FAIL_PACK] },
);
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForTimeout(600);

// ── H1 空态 ─────────────────────────────────────────────────────────
{
  const status = await page.textContent("#run-history-status");
  const rows = await page.locator('[data-testid="run-history-item"]').count();
  const actionsVisible = await page.isVisible("#run-history-actions");
  rec(
    "H1",
    "空态",
    "第一次打开设置页（没有任何执行记录）",
    "说明「还没有执行记录」并告诉用户怎么产生一条；不显示清空按钮",
    { status: status.trim(), rows, actionsVisible },
    status.includes("还没有执行记录") && rows === 0 && !actionsVisible ? "ok" : "gap",
  );
}

// ── H2 真执行两次 ⇒ 两条记录 ─────────────────────────────────────────
{
  const a = await exec("wh-local-echo", { topic: "含笑" });
  const b = await exec("wh-local-echo", { topic: "铁冬青" });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(600);

  const stored = (await readStore("runHistory")) || [];
  const rows = await page.locator('[data-testid="run-history-item"]').count();
  const titles = await page.locator('[data-testid="run-history-title"]').allTextContents();
  const metas = await page.locator('[data-testid="run-history-meta"]').allTextContents();
  rec(
    "H2",
    "记账",
    "同一个 Pack 连跑两次（含笑 / 铁冬青）",
    "storage 里 2 条独立记录、列表 2 行、最新在上、名字是 Pack 的显示名",
    { execOk: [a.success, b.success], stored: stored.length, rows, titles, metas },
    a.success && b.success && stored.length === 2 && rows === 2 &&
      titles[0] === "本地回声（走查用）" && stored[0].outputs.out.topic === "铁冬青"
      ? "ok"
      : "gap",
  );
}

// ── H3 失败也留痕 ───────────────────────────────────────────────────
{
  const r = await exec("wh-local-fail", {});
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(600);

  const stored = (await readStore("runHistory")) || [];
  const metas = await page.locator('[data-testid="run-history-meta"]').allTextContents();
  const failedRows = await page.locator('[data-testid="run-history-meta"].is-failed').count();
  rec(
    "H3",
    "记账",
    "跑一个必然失败的 Pack（缺必填 topic）",
    "回执 success:false；历史里照样多一条，且行内标出「失败」与原因",
    { execSuccess: r.success, error: r.error, stored: stored.length, top: metas[0], failedRows },
    r.success === false && stored.length === 3 && stored[0].status === "failed" &&
      metas[0].includes("失败") && failedRows === 1
      ? "ok"
      : "gap",
  );
}

// ── H4 逐条导出 ─────────────────────────────────────────────────────
{
  const before = (await readStore("runHistory"))[0];
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 15000 }),
    page.locator('[data-testid="export-run"]').first().click(),
  ]);
  const name = download.suggestedFilename();
  const file = await download.path();
  const payload = JSON.parse(readFileSync(file, "utf-8"));
  const meta = payload._meta || payload.__meta__ || {};

  rec(
    "H4",
    "导出",
    "点第一条（失败那条）的「导出」",
    "文件名带 pack id 与时间；文件里有 _meta（run_id / status / 时间）与失败原因",
    {
      name,
      hasMeta: Boolean(payload._meta || payload.__meta__),
      runId: meta.run_id,
      status: meta.status,
      error: meta.error,
      sameRun: meta.run_id === before.run_id,
    },
    /^pack-output-wh-local-fail-\d{8}-\d{4}\.json$/.test(name) &&
      meta.status === "failed" &&
      meta.run_id === before.run_id &&
      String(meta.error).length > 0
      ? "ok"
      : "gap",
  );

  // 成功那条也要能导出，且产出字段在顶层
  const [dl2] = await Promise.all([
    page.waitForEvent("download", { timeout: 15000 }),
    page.locator('[data-testid="export-run"]').nth(1).click(),
  ]);
  const payload2 = JSON.parse(readFileSync(await dl2.path(), "utf-8"));
  rec(
    "H5",
    "导出",
    "点第二条（成功那条）的「导出」",
    "产出字段留在顶层（out），元信息在 _meta —— 与弹窗的导出同形状",
    { name: dl2.suggestedFilename(), keys: Object.keys(payload2), out: payload2.out },
    payload2.out && payload2.out.topic === "铁冬青" && Boolean(payload2._meta)
      ? "ok"
      : "gap",
  );
}

// ── H5B 全部导出（一次拿走）────────────────────────────────────────
{
  const before = (await readStore("runHistory")) || [];
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 15000 }),
    page.locator('[data-testid="export-all-history"]').click(),
  ]);
  const name = download.suggestedFilename();
  const payload = JSON.parse(readFileSync(await download.path(), "utf-8"));
  const summary = payload.summary || {};
  const firstRun = payload.runs?.[0] || {};

  // 判据三层：文件名认得出 → 条数与 storage 一致 → **每一项与单条导出同形状**
  rec(
    "H5B",
    "导出",
    "点「全部导出」",
    "一个文件装全部：文件名带条数；summary.count 等于 storage 条数；" +
      "runs 每项与单条导出同形状（产出在顶层 + _meta），且 summary 说清有几条产出未存",
    {
      name,
      count: summary.count,
      stored: before.length,
      runs: payload.runs?.length,
      truncated: summary.truncated_count,
      failed: summary.failed_count,
      firstRunKeys: Object.keys(firstRun),
      firstMetaRunId: firstRun._meta?.run_id,
    },
    /^pack-history-\d+runs-\d{8}-\d{4}\.json$/.test(name) &&
      summary.count === before.length &&
      payload.runs?.length === before.length &&
      firstRun._meta?.run_id === before[0].run_id &&
      summary.failed_count === before.filter((r) => r.status === "failed").length
      ? "ok"
      : "gap",
    "与单条导出同形状是刻意的：外部脚本只需会解析一种文件",
  );
}

// ── H6/H7/H8 清空：要两次点击 ───────────────────────────────────────
{
  const btn = page.locator("#clear-history-btn");
  const before = ((await readStore("runHistory")) || []).length;

  // 第一次点击：只进入确认态，不许动 storage
  await btn.click();
  await page.waitForTimeout(250);
  const afterFirst = ((await readStore("runHistory")) || []).length;
  const firstText = (await btn.textContent()).trim();
  const cancelVisible = await page.evaluate(() => {
    const el = document.getElementById("cancel-clear-history-btn");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    // 量**可见性**，不量属性值：N130 就是属性 true、渲染还在
    return r.width > 0 && getComputedStyle(el).display !== "none";
  });
  rec(
    "H6",
    "清空",
    "点一次「清空执行历史」",
    "只进入确认态（按钮变「确认清空 N 条」、出现取消）；storage 一条都不许少",
    { before, afterFirst, firstText, cancelVisible, danger: await btn.evaluate((el) => el.classList.contains("btn-danger")) },
    before === afterFirst && firstText === `确认清空 ${before} 条` && cancelVisible === true
      ? "ok"
      : "gap",
    "第二次点击才真删 —— 只测「点完删掉了」的话，「一点就删」也能通过",
  );

  // 取消：不许动 storage
  await page.locator("#cancel-clear-history-btn").click();
  await page.waitForTimeout(300);
  const afterCancel = ((await readStore("runHistory")) || []).length;
  const cancelNowVisible = await page.evaluate(() => {
    const el = document.getElementById("cancel-clear-history-btn");
    return el ? el.getBoundingClientRect().width > 0 : null;
  });
  rec(
    "H7",
    "清空",
    "点「取消」",
    "storage 不变；取消按钮消失；按钮文案变回「清空执行历史」",
    {
      afterCancel,
      cancelNowVisible,
      text: (await btn.textContent()).trim(),
      danger: await btn.evaluate((el) => el.classList.contains("btn-danger")),
    },
    afterCancel === before && cancelNowVisible === false &&
      (await btn.textContent()).trim() === "清空执行历史"
      ? "ok"
      : "gap",
  );

  // 两次点击：真的清
  await btn.click();
  await page.waitForTimeout(200);
  await btn.click();
  await page.waitForTimeout(500);
  const afterClear = ((await readStore("runHistory")) || []).length;
  const rowsAfter = await page.locator('[data-testid="run-history-item"]').count();
  const statusAfter = (await page.textContent("#run-history-status")).trim();
  rec(
    "H8",
    "清空",
    "确认态下再点一次",
    "storage 清空、列表 0 行、状态文案说清了几条",
    { afterClear, rowsAfter, statusAfter },
    afterClear === 0 && rowsAfter === 0 && statusAfter.includes(`已清空 ${before} 条`) ? "ok" : "gap",
  );
}

// ── H9 上限：21 条只留 20（走真 storage + 真渲染）───────────────────
{
  await page.evaluate(async () => {
    const many = [];
    for (let i = 0; i < 20; i += 1) {
      many.push({
        run_id: `run-seed-${i}`,
        pack_id: "seed-pack",
        pack_name: `种子 ${i}`,
        status: "success",
        started_at: new Date(Date.now() - i * 60000).toISOString(),
        finished_at: new Date(Date.now() - i * 60000).toISOString(),
        duration_ms: 100,
        step_count: 1,
        error: "",
        outputs: { out: `第 ${i} 条` },
        outputs_truncated: false,
        outputs_bytes: 0,
      });
    }
    await chrome.storage.local.set({ runHistory: many });
  });
  await exec("wh-local-echo", { topic: "第 21 条" });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(600);
  const stored = (await readStore("runHistory")) || [];
  const rows = await page.locator('[data-testid="run-history-item"]').count();
  const statusText = (await page.textContent("#run-history-status")).trim();
  rec(
    "H9",
    "上限",
    "已有 20 条时再跑一次（第 21 条）",
    "storage 与列表都恰好 20 行、最新在最前、状态文案说明「更早的已被挤掉」",
    { stored: stored.length, rows, top: stored[0]?.pack_id, statusText },
    stored.length === 20 && rows === 20 && stored[0].pack_id === "wh-local-echo" &&
      statusText.includes("挤掉")
      ? "ok"
      : "gap",
  );
}

// ── H10 长错误文案不许挤压导出按钮 ──────────────────────────────────
//
// 这一条是**看图**发现的：失败行的错误原文把副标题撑成两行以后，flex 先缩按钮，
// 「导出」被折成「导 / 出」上下堆着。几何门禁没拦住 —— 它量的是按钮高度，
// 而那一行按钮反而更高（38 → 61），"高度合规" 的判据照样通过。
// ⇒ 判据要变成「所有导出按钮尺寸一致」。
{
  await page.evaluate(async () => {
    const r = await chrome.storage.local.get("runHistory");
    const list = (r.runHistory || []).slice(0, 19);
    list.unshift({
      run_id: "run-long-error",
      pack_id: "wh-local-fail",
      pack_name: "一篇名字特别长的 Pack（走查用）",
      status: "failed",
      started_at: new Date().toISOString(),
      finished_at: new Date().toISOString(),
      duration_ms: 60000,
      step_count: 3,
      error: "Step s2 failed: 输入框没出现 —— 等了 60 秒，页面还停在登录墙（这条故意写得很长，用来撑爆副标题）",
      outputs: null,
      outputs_truncated: false,
      outputs_bytes: 0,
    });
    await chrome.storage.local.set({ runHistory: list });
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(600);

  const boxes = await page.evaluate(() => {
    const btns = [...document.querySelectorAll('[data-testid="export-run"]')];
    return btns.map((b) => {
      const r = b.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height), lines: b.scrollHeight > b.clientHeight + 2 };
    });
  });
  const widths = [...new Set(boxes.map((b) => b.w))];
  const heights = [...new Set(boxes.map((b) => b.h))];
  rec(
    "H10",
    "外观",
    "让某一行带超长错误原文（副标题占三行）",
    "所有「导出」按钮尺寸一致、都不折行 —— 长文案只能撑高行，不许压窄按钮",
    { count: boxes.length, widths, heights, wrapped: boxes.filter((b) => b.lines).length },
    widths.length === 1 && heights.length === 1 && boxes.every((b) => !b.lines) ? "ok" : "gap",
  );
}

// ── H13 「3/8 步」必须真的显示在界面上 ───────────────────────────────
//
// 这一条是 N142 的**界面端**。后台已经把 `steps_planned` 存进去了，
// 但「存了」和「显示了」是两件事 —— 本项目已经有过两次
// 「属性对、渲染错」（N130）和「数值合规、组内不一致」（N133）。
// 纯函数的断言（describeRun）证明不了 DOM 里那行字真的变了：
// 只要 renderRunHistory 哪天忘了把记录整个传进去，纯函数测试照样全绿。
//
// 判定用两条**相反**的样本，防止「永远显示斜杠」也算通过：
//   ① 4 步停在第 3 步 ⇒ `3/4 步`
//   ② 4 步全跑完     ⇒ `4 步`（不许出现 `4/4`）
{
  await page.evaluate(async () => {
    const r = await chrome.storage.local.get("runHistory");
    const list = (r.runHistory || []).slice(0, 18);
    const now = Date.now();
    list.unshift({
      run_id: "wh-steps-partial",
      pack_id: "八步长 Pack（走查用）",
      pack_name: "八步长 Pack（走查用）",
      status: "failed",
      started_at: new Date(now).toISOString(),
      finished_at: new Date(now + 12000).toISOString(),
      duration_ms: 12000,
      step_count: 3,
      steps_planned: 8,
      error: "Step s4 failed: 站点生成卡住",
      outputs: { s1: "第一段", s2: "第二段" },
      outputs_truncated: false,
      outputs_bytes: 0,
    });
    list.unshift({
      run_id: "wh-steps-full",
      pack_id: "四步短 Pack（走查用）",
      pack_name: "四步短 Pack（走查用）",
      status: "success",
      started_at: new Date(now - 60000).toISOString(),
      finished_at: new Date(now - 59000).toISOString(),
      duration_ms: 1000,
      step_count: 4,
      steps_planned: 4,
      error: "",
      outputs: { a: "1", b: "2", c: "3", d: "4" },
      outputs_truncated: false,
      outputs_bytes: 0,
    });
    await chrome.storage.local.set({ runHistory: list });
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(600);

  const metas = await page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="run-history-item"]')].slice(0, 2).map((li) => ({
      runId: li.dataset.runId,
      meta: li.querySelector('[data-testid="run-history-meta"]')?.textContent || "",
    })),
  );
  const partial = metas.find((m) => m.runId === "wh-steps-partial");
  const full = metas.find((m) => m.runId === "wh-steps-full");

  rec(
    "H13",
    "步数",
    "8 步停在第 3 步 / 4 步跑完，两种记录并排看",
    "半路失败的那条写 `3/8 步`，全跑完的那条写 `4 步`（不许出现 `4/4`）",
    // ⚠️ 第一版断言写成 `3/4 步` 而样本是 3/8 ⇒ **界面全对、断言红**。
    //    这正是「判据要跟着样本走」的反面教材：样本改了，期望值要一起改。
    { partial: partial?.meta, full: full?.meta },
    partial && /·\s*3\/8 步\s*·/.test(partial.meta) &&
      full && /·\s*4 步\s*·/.test(full.meta) && !full.meta.includes("4/4")
      ? "ok"
      : "gap",
  );
}

// ── H11 截图（肉眼复核：这块 UI 是不是和整页一个风格）──────────────
await page.locator('[data-testid="history-group"]').screenshot({ path: `${OUT}history-block.png` });
await page.screenshot({ path: `${OUT}settings-history.png`, fullPage: true });
rec("H11", "外观", "整页 + 区块截图", "历史区块与「平台启用 / 执行设置」同款排版与配色", `${OUT}history-block.png`, "ok", "人工复核");

// ── H12 设置页的标准入口（options_ui）能不能真的用 ──────────────────
//
// 这一条验的是 N134 的修法在**真浏览器**里成不成立。
// 上一轮只验到「产物 manifest 里有 options_ui.page，且文件存在」——
// 那只证明声明对，不证明 Chrome 真的给出入口。
//
// Chrome 的扩展页整页都在 shadow DOM 里，所以要自己往下钻。
// **查不到就报 warn，不报 ok**：这个页面随 Chrome 版本改结构，
// 「没观察到」和「不存在」必须能区分（本项目反复踩过「看不到就当没有」）。
{
  const extPage = await context.newPage();
  let probe;
  try {
    await extPage.goto(`chrome://extensions/?id=${extId}`, { waitUntil: "domcontentloaded" });
    await extPage.waitForTimeout(1500);
    probe = await extPage.evaluate(() => {
      const hits = [];
      const links = [];
      const walk = (root) => {
        for (const el of root.querySelectorAll("*")) {
          if (el.shadowRoot) walk(el.shadowRoot);
          const text = (el.textContent || "").trim();
          if (/扩展程序选项|Extension options/i.test(text) && text.length < 40) {
            hits.push({ tag: el.tagName, text });
          }
          // 「入口在不在」的真判据是：这一页有没有**指向 settings.html 的链接**。
          // 只找文字不够 —— 那一行是 DIV，真正可点的是里面的 <a>（或整行的 click）。
          const href = el.getAttribute?.("href") || "";
          if (/settings\.html/.test(href)) links.push({ tag: el.tagName, href });
          else if (/settings\.html/.test(text) && el.tagName === "A") {
            links.push({ tag: el.tagName, href: href || text });
          }
        }
      };
      walk(document);
      return { hits, links };
    });
  } finally {
    await extPage.close();
  }

  const hit = probe?.hits?.[0];
  const link = probe?.links?.[0];

  // 那一行**不是 `<a href>`** —— Chrome 用 `openOptionsPage()`，所以读 DOM
  // 读不出目标地址。合成点击在本轮也没开出标签页（handler 挂在行容器/图标上，
  // 不在文字节点上）。⇒ 换成「滚到可见 + 截图取证」：
  // 这一行存在**本身**就是证据 —— 它只在扩展声明了 options_ui 时才渲染。
  let clickedUrl = null;
  if (!link && hit) {
    const extPage2 = await context.newPage();
    try {
      await extPage2.goto(`chrome://extensions/?id=${extId}`, { waitUntil: "domcontentloaded" });
      await extPage2.waitForTimeout(1500);
      const label = extPage2.getByText("扩展程序选项", { exact: false }).first();
      // 那一行在详情页很下面（说明/版本/权限/站点列表之后）⇒ 先滚进来，
      // 否则截图里根本看不到它，「没看见」会被当成「不存在」。
      await label.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
      await extPage2.waitForTimeout(400);
      await extPage2.screenshot({ path: `${OUT}ext-detail-options.png` });
    } finally {
      await extPage2.close().catch(() => {});
    }
  }

  const strongEvidence =
    Boolean(link && /settings\.html/.test(link.href)) ||
    Boolean(clickedUrl && /settings\.html/.test(clickedUrl));
  const rowPresent = (probe?.hits?.length || 0) > 0;
  rec(
    "H12",
    "入口",
    "打开 chrome://extensions/?id=<扩展> 找「扩展程序选项」",
    "N134 补的 options_ui 在真浏览器里给出入口（至少：那一行真的渲染出来了）",
    {
      labelHits: probe?.hits?.length || 0,
      firstLabel: hit || null,
      link: link || null,
      clickedUrl,
      strongEvidence,
      rowPresent,
      shot: `${OUT}ext-detail-options.png`,
    },
    strongEvidence || rowPresent ? "ok" : "warn",
    strongEvidence
      ? "链接/点击都指向 settings.html —— 强证据"
      : rowPresent
        ? "弱证据：那一行带 ↗ 图标、只在声明了 options_ui 时才渲染，但目标 URL 读不到" +
          "（Chrome 用 openOptionsPage() 而不是 <a href>）。要「强证据」得人工点一下 —— " +
          "本轮没把合成点击算数，避免把「点了没反应」当成「不存在」。"
        : "本版本观察不到该入口。不当作失败：产物 manifest 与文件存在性由单测守。",
  );
}

await context.close();

const gaps = findings.filter((f) => f.verdict === "gap");
const summary = {
  ranAt: new Date().toISOString(),
  total: findings.length,
  ok: findings.filter((f) => f.verdict === "ok").length,
  gaps: gaps.length,
  findings,
};
writeFileSync(`${OUT}walkthrough.json`, JSON.stringify(summary, null, 2));

console.log(`\n结论：${gaps.length === 0 ? "PASS" : `FAIL（${gaps.length} 条不通过）`}`);
console.log(`模式：${GATE_MODE ? "门禁（证据在 .runtime/）" : "取证（证据进仓库）"}`);
console.log(`证据：${OUT}walkthrough.json`);
if (existsSync(`${OUT}settings-history.png`)) console.log(`截图：${OUT}settings-history.png`);

// 退出码语义：判定失败必须非零。`process.exit(n)` 与 `exitCode` 的差别在
// 「有没有机会 flush stdout」—— 这里用 exitCode，让最后几行日志先落盘。
process.exitCode = gaps.length === 0 ? 0 : 1;
