/**
 * 交互验收走查（验收人员视角 · **这一份进仓库，可复跑**）
 *
 * 与门禁的区别：门禁问「有没有缺陷」，这里问「人用起来顺不顺」。
 * 因此每条都记录 **期望 vs 实际**，而不是 PASS/FAIL 二分 ——
 * 「按钮禁用但没说为什么」和「按钮根本没禁用」是两件事，验收要分清。
 *
 * 不触碰任何 AI 站点：只开 chrome-extension:// 页面，
 * 「运行 Pack」只在**前端校验阶段**验收（必填留空 / 无标签页），不发真实请求。
 *
 * ## 为什么从 `.runtime/` 搬进 `tests/real-machine/`（2026-11-24，N144）
 *
 * `UI-ACCEPTANCE-2026-11-24.md` 的 29 项结论全部立在这个脚本上，而它住在
 * gitignore 的目录里 ⇒ **判据不在仓库**。报告写得越详细，缺了判据就越像
 * 「一份无法复核的证词」。
 *
 * ## 为什么它是 `audit:*` 而不是 `gate:*`
 *
 * 它的结论是 **ok / warn / gap 三态**，而 `warn` 是**要人读的**（「按钮禁用了
 * 但没说为什么」这类）。把三态压成退出码 0/1 会丢掉 warn，进而逼着以后的人
 * 为了让门禁变绿把 warn 改成 ok。⇒ 它只取证，不进 `test:all`；
 * 机器可判的那部分（AX 树 / WCAG / 尺寸）已在 gate:ax / a11y / geometry 里。
 */
import { chromium } from "playwright";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { launchGuardedContext } from "./profile-lock.mjs";
import { assertCandidatesAllowed } from "./platform-freeze.mjs";
import { stubStyleApi } from "./style-api-stub.mjs";

// 证据进仓库（有人要读它）：报告里 29 项的原文都在这份 JSON 里
const OUT_DIR = new URL("../../../collaboration/results/real-machine-runs/evidence/ui-acceptance-walkthrough/", import.meta.url).pathname;
const EXT = new URL("../../dist/", import.meta.url).pathname;
const SHOTS = `${OUT_DIR}shots/`;
mkdirSync(SHOTS, { recursive: true });

assertCandidatesAllowed([]);

const findings = [];
/** @param {string} id @param {string} page @param {string} action @param {string} expected @param {any} actual @param {"ok"|"gap"|"warn"} verdict */
const rec = (id, page, action, expected, actual, verdict, note = "") =>
  findings.push({ id, page, action, expected, actual, verdict, note });

const context = await launchGuardedContext(
  chromium,
  "/tmp/ai-collab-radio-profile",
  {
    headless: false,
    viewport: { width: 420, height: 900 },
    ignoreDefaultArgs: ["--disable-extensions"],
    args: [
      "--enable-unsafe-extension-debugging",
      `--disable-extensions-except=${EXT}`,
      `--load-extension=${EXT}`,
      "--no-first-run",
      "--no-default-browser-check",
    ],
  },
  { purpose: "acceptance-walkthrough" },
);

const sw = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
const extId = new URL(sw.url()).host;
const url = (p) => `chrome-extension://${extId}/${p}`;

/**
 * 验收数据准备：本地 storage 里只有 2 个骨架 Pack（都不声明输入字段），
 * 输入面板那条路径根本走不到。验收要用**真实 Pack**，否则验的是空壳。
 * 取仓库里的 packs/templates/ai_collab_intro.json（12 字段，必填 topic / key_features）。
 */
const REAL_PACK = JSON.parse(
  readFileSync(new URL("../../../packs/templates/ai_collab_intro.json", import.meta.url), "utf-8"),
);
{
  const seed = await context.newPage();
  await seed.goto(url("popup.html"), { waitUntil: "domcontentloaded" });
  await seed.waitForTimeout(600);
  const seeded = await seed.evaluate(async (pack) => {
    const r = await chrome.storage.local.get("packs");
    const packs = r.packs || [];
    const id = pack.metadata?.pack_id;
    if (!packs.some((p) => p.metadata?.pack_id === id)) packs.push(pack);
    await chrome.storage.local.set({ packs });
    return { id, total: packs.length };
  }, REAL_PACK);
  console.log(`[setup] 已注入真实 Pack ${seeded.id}，storage 共 ${seeded.total} 个\n`);
  await seed.close();
}

const shot = async (page, name) => {
  await page.screenshot({ path: `${SHOTS}${name}.png` });
  return name;
};
/**
 * 按**用户的真实入口**打开编辑器：设置页 → 点「打开」→ 扩展用 chrome.tabs.create 开新标签。
 * 为什么不能直接 goto：`window.close()` 只对脚本打开的窗口生效，
 * 直接 goto 的标签页里点「返回」会被浏览器静默拦掉 —— 那样测出来的「行为」是假的。
 */
async function openViaSettings(btnId) {
  const opener = await context.newPage();
  await opener.goto(url("settings.html"), { waitUntil: "domcontentloaded" });
  await opener.waitForTimeout(700);
  const [tab] = await Promise.all([context.waitForEvent("page"), opener.locator(btnId).click()]);
  // style-editor 要外部后端（详见 style-api-stub.mjs）。不装桩的话，
  // Y1 拿到 0 张卡、Y2 的 click 等 30s 超时把整个走查带走（2026-11-25 实测）。
  // 装在这里而不是调用点：凡经设置页打开的页面都走这条路，一处覆盖全部。
  await stubStyleApi(tab);
  await tab.waitForLoadState("domcontentloaded");
  await tab.waitForTimeout(900);
  await opener.close();
  return tab;
}

const text = async (page, sel) =>
  (await page.locator(sel).first().innerText().catch(() => "")).replace(/\s+/g, " ").trim();

/* ══════════════════ popup ══════════════════ */
{
  const page = await context.newPage();
  // 拦截发往 Service Worker 的消息：验收要看**副作用**，不能只看界面变没变
  await page.addInitScript(() => {
    window.__sent = [];
    const orig = chrome.runtime.sendMessage;
    chrome.runtime.sendMessage = function (...args) {
      window.__sent.push(args[0]?.type ?? "?");
      return orig.apply(this, args);
    };
  });
  await page.goto(url("popup.html"), { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1200);

  const n = await page.locator(".pack-item").count();
  rec("P1", "popup", "首屏加载", "Pack 列表出现且有条目", `列表 ${n} 项`, n > 0 ? "ok" : "gap");

  // 未选 Pack 时，运行按钮是否可见 / 是否禁用 / 禁用有没有解释
  const pre = await page.evaluate(() => {
    const panel = document.getElementById("pack-input-panel");
    const btn = document.getElementById("run-pack-btn");
    const r = btn.getBoundingClientRect();
    return {
      panelHidden: panel.hidden,
      btnVisible: r.width > 0 && r.height > 0,
      btnDisabled: btn.disabled,
      btnTitle: btn.getAttribute("title") || "",
      checked: document.querySelectorAll(".pack-radio:checked").length,
    };
  });
  rec(
    "P2",
    "popup",
    "未选 Pack 时的运行入口",
    "要么不可见，要么禁用并说明原因",
    `输入面板 hidden=${pre.panelHidden} · 按钮可见=${pre.btnVisible} · disabled=${pre.btnDisabled} · title=${pre.btnTitle || "（无）"}`,
    pre.panelHidden && !pre.btnVisible ? "ok" : pre.btnDisabled ? "warn" : "gap",
  );
  await shot(page, "01-popup-initial");

  // 点「带输入字段」的那张卡（ai-collab-intro）：输入面板 / 字段标签
  await page.locator('.pack-item[data-id="ai-collab-intro"]').click();
  await page.waitForTimeout(500);
  const after = await page.evaluate(() => {
    const panel = document.getElementById("pack-input-panel");
    const labels = [...document.querySelectorAll("#pack-input-fields label")].map((l) =>
      l.textContent.replace(/\s+/g, " ").trim(),
    );
    const inputs = [...document.querySelectorAll("#pack-input-fields input")].map((i) => ({
      id: i.id,
      labelFor: document.querySelector(`label[for="${i.id}"]`)?.textContent.trim() || null,
    }));
    return { panelHidden: panel.hidden, labels, inputs, status: document.getElementById("status").textContent.trim() };
  });
  rec(
    "P3",
    "popup",
    "点选 Pack",
    "输入面板出现且字段有中文标签、label 与输入框关联",
    `panel.hidden=${after.panelHidden} · 字段=${after.inputs.length} · 标签=${JSON.stringify(after.labels)} · 未关联=${after.inputs.filter((i) => !i.labelFor).length}`,
    after.panelHidden === false && after.inputs.every((i) => i.labelFor) ? "ok" : "warn",
  );

  // 必填留空 → 点运行
  await page.evaluate(() => document.querySelectorAll("#pack-input-fields input").forEach((i) => (i.value = "")));
  await page.locator("#run-pack-btn").click();
  await page.waitForTimeout(400);
  const emptyRun = await text(page, "#status");
  rec(
    "P4",
    "popup",
    "必填留空直接运行",
    "拦住并指名缺哪个字段",
    `状态栏：「${emptyRun}」`,
    /请填写|缺/.test(emptyRun) ? "ok" : "gap",
  );
  await shot(page, "02-popup-required-empty");

  // 无产出时点导出
  const exportState = await page.evaluate(() => {
    const b = document.getElementById("export-output-btn");
    const r = b.getBoundingClientRect();
    return { visible: r.width > 0 && r.height > 0, disabled: b.disabled };
  });
  rec(
    "P5",
    "popup",
    "无产出时的导出入口",
    "不可见，或可见但禁用（避免点了没反应）",
    `可见=${exportState.visible} · disabled=${exportState.disabled}`,
    !exportState.visible || exportState.disabled ? "ok" : "gap",
  );

  // 刷新按钮
  await page.locator("#refreshBtn").click();
  await page.waitForTimeout(700);
  const refreshStatus = await text(page, "#status");
  rec("P6", "popup", "点刷新", "有可见反馈且列表重载", `状态栏：「${refreshStatus}」· 列表先=${n} 后=${await page.locator(".pack-item").count()}`, "ok");

  // 键盘：Tab 进列表后按 ↓ 是否换项且面板跟随
  await page.evaluate(() => document.querySelector(".pack-radio").focus());
  const k1 = await page.evaluate(() => document.querySelectorAll(".pack-radio:checked")[0]?.value ?? null);
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(400);
  const k2 = await page.evaluate(() => ({
    checked: document.querySelectorAll(".pack-radio:checked")[0]?.value ?? null,
    title: document.getElementById("pack-input-title").textContent.trim(),
  }));
  rec(
    "P7",
    "popup",
    "键盘 ↑↓ 切换 Pack",
    "选中态与输入面板同步跟随",
    `${k1} → ${k2.checked} · 面板标题「${k2.title}」`,
    k2.checked && k2.checked !== k1 ? "ok" : "gap",
  );
  await shot(page, "03-popup-keyboard-switched");

  // K1：方向键**只应浏览**，绝不应执行。用发往 SW 的消息类型判定（界面看不出这件事）
  // 自包含测量：先落到「有输入字段」的 Pack（它不会自动执行），清零计数，
  // 再用方向键切到「无输入字段」的 Pack —— 这一步才是被判定的动作。
  await page.locator('.pack-item[data-id="ai-collab-intro"]').click();
  await page.waitForTimeout(600);
  await page.evaluate(() => {
    window.__sent = [];
    document.querySelector(".pack-radio:checked")?.focus();
  });
  const sentBefore = await page.evaluate(() => (window.__sent || []).filter((t) => t === "EXECUTE_PACK").length);
  await page.keyboard.press("ArrowUp");
  await page.waitForTimeout(900);
  const afterArrow = await page.evaluate(() => ({
    execCount: (window.__sent || []).filter((t) => t === "EXECUTE_PACK").length,
    selected: document.querySelector(".pack-radio:checked")?.closest(".pack-item")?.dataset.id ?? null,
    status: document.getElementById("status").textContent.trim(),
    panelHidden: document.getElementById("pack-input-panel").hidden,
  }));
  rec(
    "K1",
    "popup",
    "用 ↓/↑ 在 Pack 列表上浏览（切到「无输入字段」的 Pack）",
    "只切换选中项，不发执行请求",
    `切到「${afterArrow.selected}」· 本次新增 EXECUTE_PACK ${afterArrow.execCount - sentBefore} 次 · 状态「${afterArrow.status.slice(0, 40)}」`,
    afterArrow.execCount === sentBefore ? "ok" : "gap",
    "根源：selectPack() 里 `if (fields.length === 0) await executePack(...)`（2026-11-03 起）；N111 改成 radio 后，方向键也走同一条路",
  );
  await shot(page, "03c-popup-arrow-executed");

  // M0：次要面板默认收起（N175），且能展开
  //
  // ⚠️ 必须先量「默认收起 → 点开」，再判 M1/M2 的可见性。否则下面的
  // `visible=false` 分支会把「面板压根没展开」记成 ok —— 那是假绿灯：
  // 旧写法 `mp.visible ? "gap" : "ok"` 里，不可见**等于**没问题。
  const collapsed = await page.evaluate(() => {
    const pairs = [
      ["multi-platform-toggle", "multi-platform-body"],
      ["studio-toggle", "studio-body"],
    ];
    return pairs.map(([t, b]) => ({
      toggle: t,
      hiddenBody: document.getElementById(b)?.hidden,
      ariaExpanded: document.getElementById(t)?.getAttribute("aria-expanded"),
      mark: (document.querySelector(`#${t} .section-toggle-mark`)?.textContent || "").trim(),
    }));
  });
  const collapsedOk =
    collapsed.every((c) => c.hiddenBody === true && c.ariaExpanded === "false" && c.mark === "展开");
  rec(
    "M0",
    "popup",
    "次要面板默认收起（400×600 首屏还给主路径）",
    "两个面板 body 都 hidden、aria-expanded=false、按钮文字「展开」",
    collapsed.map((c) => `${c.toggle}: hidden=${c.hiddenBody} aria=${c.ariaExpanded} mark=${c.mark}`).join(" · "),
    collapsedOk ? "ok" : "gap",
    collapsedOk ? "" : "hidden 与 aria-expanded 分叉，或没默认收起（N175）",
  );

  // 展开两个面板，后面的可见性断言才有意义
  for (const id of ["multi-platform-toggle", "studio-toggle"]) {
    await page.evaluate((tid) => {
      const t = document.getElementById(tid);
      if (t && t.getAttribute("aria-expanded") === "false") t.click();
    }, id);
  }
  const expanded = await page.evaluate(() => ({
    mp: !document.getElementById("multi-platform-body").hidden,
    studio: !document.getElementById("studio-body").hidden,
  }));
  if (!expanded.mp || !expanded.studio) {
    throw new Error(`面板点不开：${JSON.stringify(expanded)} —— 后面的 M1/M2 会在「看不见」的状态下空转`);
  }

  // M1：多平台共创面板——两个前置条件（勾平台 + 填主题）都没满足时，按钮应禁用且能说明原因
  const mp = await page.evaluate(() => {
    const btn = document.getElementById("execute-multi-platform-btn");
    const boxes = [...document.querySelectorAll("#multi-platform-options input[type=checkbox]")];
    return {
      visible: btn.getBoundingClientRect().width > 0,
      disabled: btn.disabled,
      title: btn.getAttribute("title") || "",
      checked: boxes.filter((b) => b.checked).length,
      total: boxes.length,
      topicEmpty: !document.getElementById("multi-platform-topic").value.trim(),
    };
  });
  rec(
    "M1",
    "popup",
    "多平台共创：未勾平台/未填主题",
    "按钮禁用，且用户能知道差什么（title 或文案）",
    `可见=${mp.visible} · 已勾 ${mp.checked}/${mp.total} · 主题空=${mp.topicEmpty} · 禁用=${mp.disabled} · title=${mp.title || "（无）"}`,
    // 展开之后仍不可见 ⇒ 是 gap，不是 ok（旧写法把不可见当没问题）
    !mp.visible ? "gap" : mp.disabled ? (mp.title ? "ok" : "warn") : "gap",
    mp.disabled && !mp.title ? "按钮禁用但没写原因" : "",
  );

  // M2：Studio 面板——未选类型时应禁用
  const studio = await page.evaluate(() => {
    const btn = document.getElementById("generate-studio-btn");
    const boxes = [...document.querySelectorAll("#studio-panel input[type=checkbox]")];
    return {
      visible: btn.getBoundingClientRect().width > 0,
      disabled: btn.disabled,
      title: btn.getAttribute("title") || "",
      checked: boxes.filter((b) => b.checked).length,
      total: boxes.length,
    };
  });
  rec(
    "M2",
    "popup",
    "Studio 产物：未选类型",
    "按钮禁用，且用户能知道差什么",
    `可见=${studio.visible} · 已选 ${studio.checked}/${studio.total} · 禁用=${studio.disabled} · title=${studio.title || "（无）"}`,
    !studio.visible ? "gap" : studio.disabled ? (studio.title ? "ok" : "warn") : "gap",
    studio.disabled && !studio.title ? "按钮禁用但没写原因" : "",
  );
  await shot(page, "03b-popup-panels");

  await page.close();
}

/* ══════════════════ settings ══════════════════ */
{
  const page = await context.newPage();
  await page.goto(url("settings.html"), { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(900);

  const base = await page.evaluate(() => ({
    toggles: document.querySelectorAll(".toggle input").length,
    timeout: document.getElementById("timeout").value,
    retries: document.getElementById("retries").value,
  }));
  rec("S1", "settings", "首屏", "开关与数值项回填当前设置", JSON.stringify(base), "ok");
  await shot(page, "04-settings-initial");

  // 关一个平台开关 → 视觉与状态
  const firstToggle = page.locator(".toggle input").first();
  const beforeChecked = await firstToggle.isChecked();
  // 用户点的是可见的开关本体（label.toggle 里的滑块），不是隐藏的 input
  await page.locator(".toggle").first().click();
  await page.waitForTimeout(200);
  const afterChecked = await firstToggle.isChecked();
  rec(
    "S2",
    "settings",
    "点平台开关",
    "立刻反映为开/关（不需保存才变）",
    `${beforeChecked} → ${afterChecked}`,
    beforeChecked !== afterChecked ? "ok" : "gap",
  );

  // 越界数值：填 999 后失焦（设计上 blur 只夹值，说明跟着保存一起说）
  await page.fill("#timeout", "999");
  await page.locator("#timeout").blur();
  await page.waitForTimeout(300);
  const clamped = await page.evaluate(() => document.getElementById("timeout").value);
  const blurMsg = await text(page, "#status");
  rec(
    "S3",
    "settings",
    "执行超时填 999 后失焦",
    "夹到上限；并**在保存时说清原值被调整**（不能静默改）",
    `失焦后值=${clamped} · 此时状态栏「${blurMsg || "（空，设计如此：说明随保存一起给）"}」`,
    clamped === "300" ? "ok" : "gap",
  );
  await shot(page, "05-settings-clamped");

  // 保存
  await page.locator("#save-btn").click();
  await page.waitForTimeout(700);
  const saveMsg = await text(page, "#status");
  rec(
    "S4",
    "settings",
    "点保存",
    "给出明确结果，且把越界纠偏一并说明",
    `状态：「${saveMsg}」`,
    saveMsg && /已保存|未保存|失败/.test(saveMsg) ? (/调整为|允许/.test(saveMsg) ? "ok" : "warn") : "gap",
    /调整为|允许/.test(saveMsg) ? "" : "保存没有提到超时被改到 300",
  );

  // 重载后是否保持
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(900);
  const persisted = await page.evaluate(() => ({
    timeout: document.getElementById("timeout").value,
    firstToggle: document.querySelector(".toggle input").checked,
  }));
  rec(
    "S5",
    "settings",
    "刷新页面后检查持久化",
    "开关与数值保持上次保存的结果",
    `timeout=${persisted.timeout} · 首个开关=${persisted.firstToggle}`,
    persisted.timeout === clamped ? "ok" : "gap",
  );
  await shot(page, "06-settings-persisted");

  // 清理：把验收过程中关掉的开关恢复（否则等于改了用户的设置）
  if (persisted.firstToggle === false) {
    await page.locator(".toggle").first().click();
    await page.locator("#save-btn").click();
    await page.waitForTimeout(700);
    const restored = await page.evaluate(() => document.querySelector(".toggle input").checked);
    rec("S6", "settings", "恢复验收前的开关状态", "验收不留副作用", `恢复后 checked=${restored}`, restored ? "ok" : "warn");
  }

  await page.close();
}

/* ══════════════════ pack-editor ══════════════════ */
{
  const page = await openViaSettings("#openPackEditorBtn");

  const listCount = await page.locator(".pack-card").count();
  rec("E1", "pack-editor", "首屏", "列表出现且每项有可点的编辑入口", `卡片 ${listCount} 项`, listCount > 0 ? "ok" : "gap");
  await shot(page, "07-packeditor-list");

  // 卡片键盘可达性
  const reachable = await page.evaluate(() => {
    const cards = [...document.querySelectorAll(".pack-card")];
    return cards.map((c) => ({
      tabIndex: c.tabIndex,
      buttons: c.querySelectorAll("button").length,
      editLabel: c.querySelector("button")?.textContent.trim() || null,
    }));
  });
  rec(
    "E2",
    "pack-editor",
    "卡片能否用键盘进入",
    "每张卡内部有可聚焦按钮",
    JSON.stringify(reachable),
    reachable.every((r) => r.buttons > 0) ? "ok" : "gap",
  );

  // 新建 → 空表单直接保存（表单是 type=submit + required，先量原生校验）
  await page.locator("#newPackBtn").click();
  await page.waitForTimeout(400);
  await page.locator("#saveBtn").click();
  await page.waitForTimeout(400);
  const emptySave = await page.evaluate(() => {
    const bar = document.getElementById("statusBar");
    return {
      status: bar.textContent.trim(),
      errFields: document.querySelectorAll(".form-input.error").length,
      formNoValidate: document.getElementById("packForm").noValidate,
      packIdError: document.getElementById("packId").classList.contains("error"),
      packNameError: document.getElementById("packName").classList.contains("error"),
    };
  });
  rec(
    "E3",
    "pack-editor",
    "新建后不填任何字段直接保存",
    "应用自己的状态栏给出可读的缺项清单，并标红对应字段",
    `novalidate=${emptySave.formNoValidate} · 状态栏「${emptySave.status}」· 标红字段 ${emptySave.errFields} 个（id=${emptySave.packIdError} 名称=${emptySave.packNameError}）`,
    emptySave.formNoValidate && /验证失败|不能为空/.test(emptySave.status) && emptySave.errFields >= 2 ? "ok" : "gap",
  );
  await shot(page, "08-packeditor-empty-save");

  // 填一个名字但不保存 → 点「← 返回」：
  //   ① 应先弹确认；取消 ⇒ 留在编辑器、改动还在
  //   ② 再点一次并确认 ⇒ 回设置页（文案承诺的行为）
  await page.fill("#packName", "验收用的临时名字");
  await page.waitForTimeout(200);
  const backLabel = await text(page, "#backBtn");

  let e4Dialog = "";
  page.once("dialog", async (d) => {
    e4Dialog = d.message();
    await d.dismiss(); // 先取消
  });
  await page.locator("#backBtn").click({ timeout: 6000 }).catch(() => {});
  await new Promise((r) => setTimeout(r, 700));
  const afterDismiss = await page.evaluate(() => ({
    url: location.pathname.split("/").pop(),
    name: document.getElementById("packName")?.value ?? null,
  })).catch(() => ({ url: "（页面已关）", name: null }));

  rec(
    "E4a",
    "pack-editor",
    "编辑后点「← 返回」，在确认框里选取消",
    "弹确认 → 取消后留在编辑器，改动还在",
    `确认框「${e4Dialog || "（没弹）"}」· 当前页=${afterDismiss.url} · packName=${afterDismiss.name}`,
    /未保存/.test(e4Dialog) && afterDismiss.name === "验收用的临时名字" ? "ok" : "gap",
  );

  // 再来一次，这次确认
  page.once("dialog", async (d) => d.accept());
  await page.locator("#backBtn").click({ timeout: 6000 }).catch(() => {});
  await new Promise((r) => setTimeout(r, 1200));
  const afterAccept = page.isClosed() ? "（标签页被关闭）" : await page.evaluate(() => location.pathname.split("/").pop()).catch(() => "（已关）");
  rec(
    "E4b",
    "pack-editor",
    "确认离开",
    "按文案承诺回到设置页（settings.html），而不是关掉窗口",
    `按钮文案「${backLabel}」· 确认后落在=${afterAccept}`,
    afterAccept === "settings.html" ? "ok" : "gap",
  );

  if (!page.isClosed()) await page.close();
}

/* ══════════════════ style-editor ══════════════════ */
{
  const page = await openViaSettings("#openStyleEditorBtn");

  const cards = await page.locator(".style-card").count();
  const presets = await page.locator(".style-badge:not(.custom)").count();
  rec("Y1", "style-editor", "首屏", "风格列表出现，预设与自定义可区分", `卡片 ${cards} 项（预设 ${presets}）`, cards > 0 ? "ok" : "gap");
  await shot(page, "09-styleeditor-list");

  // Y2：打开预设 → 只读态必须**表达清楚**，否则用户会白改一通
  await page.locator(".style-card", { has: page.locator(".style-badge:not(.custom)") }).locator(".style-card-open").first().click();
  await page.waitForTimeout(500);
  const presetView = await page.evaluate(() => {
    const fields = ["styleName", "displayName", "stylePrefix", "styleSuffix", "styleTone", "styleKeywords"];
    return {
      title: document.getElementById("editorTitle").textContent.trim(),
      badge: document.getElementById("styleBadge").textContent.trim(),
      disabledFields: fields.filter((f) => document.getElementById(f).disabled).length,
      totalFields: fields.length,
      saveDisabled: document.getElementById("saveBtn").disabled,
      deleteVisible: getComputedStyle(document.getElementById("deleteBtn")).display !== "none",
    };
  });
  rec(
    "Y2",
    "style-editor",
    "打开预设风格",
    "标题写明「查看」、字段与保存禁用、删除入口不出现",
    `标题「${presetView.title}」· 徽标「${presetView.badge}」· 禁用字段 ${presetView.disabledFields}/${presetView.totalFields} · 保存禁用=${presetView.saveDisabled} · 删除可见=${presetView.deleteVisible}`,
    presetView.title.includes("查看") && presetView.saveDisabled && !presetView.deleteVisible && presetView.disabledFields === presetView.totalFields
      ? "ok"
      : "gap",
  );
  await shot(page, "10-styleeditor-preset-readonly");
  await page.locator("#cancelBtn").click();
  await page.waitForTimeout(300);

  // Y3：新建但名称留空 → 保存
  await page.locator("#createBtn").click();
  await page.waitForTimeout(400);
  await page.locator("#saveBtn").click();
  await page.waitForTimeout(500);
  const emptyStyleToast = await text(page, "#toast");
  rec(
    "Y3",
    "style-editor",
    "新建风格但不填名称直接保存",
    "拦住并说明必填",
    `Toast「${emptyStyleToast}」`,
    /必填|请填/.test(emptyStyleToast) ? "ok" : "gap",
  );

  // Y4：填齐 → 保存 → 列表出现
  const stamp = Date.now() % 100000;
  const styleKey = `acceptance-${stamp}`;
  const displayName = `验收临时风格-${stamp}`;
  await page.fill("#styleName", styleKey);
  await page.fill("#displayName", displayName);
  await page.fill("#stylePrefix", "【验收】");
  await page.fill("#styleSuffix", "（完）");
  await page.fill("#styleTone", "克制、直接");
  await page.waitForTimeout(200);
  const livePreview = await page.evaluate(() => document.getElementById("previewStyled").textContent);
  await page.locator("#saveBtn").click();
  await page.waitForTimeout(900);
  const createToast = await text(page, "#toast");
  const createdInList = await page.locator(".style-name", { hasText: displayName }).count();
  rec(
    "Y4",
    "style-editor",
    "新建风格并保存",
    "Toast 确认 + 列表立刻出现；前缀后缀实时进预览",
    `Toast「${createToast}」· 列表命中 ${createdInList} 项 · 预览「${livePreview.slice(0, 30)}」`,
    createToast && createdInList > 0 && livePreview.includes("【验收】") ? "ok" : "gap",
  );
  await shot(page, "11-styleeditor-created");

  // Y5：改名保存 → 列表更新
  const renamed = `${displayName}-改`;
  await page.locator(".style-card", { hasText: displayName }).locator(".style-card-open").first().click();
  await page.waitForTimeout(500);
  await page.fill("#displayName", renamed);
  await page.locator("#saveBtn").click();
  await page.waitForTimeout(900);
  const renameToast = await text(page, "#toast");
  const namesAfterRename = await page.evaluate(() =>
    [...document.querySelectorAll(".style-name")].map((n) => n.textContent.trim()),
  );
  const renameInList = namesAfterRename.filter((n) => n === renamed).length;
  const oldResidue = namesAfterRename.filter((n) => n === displayName).length;
  rec(
    "Y5",
    "style-editor",
    "改名后保存",
    "Toast 确认 + 列表反映新名字、旧名字消失",
    `Toast「${renameToast}」· 新名字精确命中 ${renameInList} · 旧名字残留 ${oldResidue}`,
    renameToast && renameInList === 1 && oldResidue === 0 ? "ok" : "gap",
  );

  // Y6：改名后取消 → 不落盘（也不残留脏状态）
  await page.locator(".style-card", { hasText: renamed }).locator(".style-card-open").first().click();
  await page.waitForTimeout(500);
  await page.fill("#displayName", "不该被保存的名字");
  await page.locator("#cancelBtn").click();
  await page.waitForTimeout(600);
  const afterCancel = await page.evaluate(() => ({
    names: [...document.querySelectorAll(".style-name")].map((n) => n.textContent.trim()),
    editorOpen: document.getElementById("editorPanel").classList.contains("active"),
  }));
  rec(
    "Y6",
    "style-editor",
    "改名后点取消",
    "改动被丢弃、编辑器关闭、列表保持原值",
    `编辑器仍开=${afterCancel.editorOpen} · 含脏名字=${afterCancel.names.includes("不该被保存的名字")} · 列表=${JSON.stringify(afterCancel.names.slice(0, 4))}`,
    !afterCancel.editorOpen && !afterCancel.names.includes("不该被保存的名字") ? "ok" : "gap",
  );

  // Y7：删除 → 二次确认（取消一次，确认一次做清理）
  await page.locator(".style-card", { hasText: renamed }).locator(".style-card-open").first().click();
  await page.waitForTimeout(500);
  let dialogText = "";
  page.once("dialog", async (d) => {
    dialogText = d.message();
    await d.dismiss();
  });
  await page.locator("#deleteBtn").click();
  await page.waitForTimeout(600);
  const stillThere = await page.locator(".style-name", { hasText: renamed }).count();
  rec(
    "Y7",
    "style-editor",
    "点删除后取消确认",
    "二次确认点名是哪一条；取消后条目仍在",
    `确认框「${dialogText || "（没弹）"}」· 取消后仍在=${stillThere > 0}`,
    /确定删除/.test(dialogText) && stillThere > 0 ? "ok" : "gap",
  );

  // 清理：真删掉验收临时风格，避免污染后端数据
  page.once("dialog", async (d) => d.accept());
  await page.locator("#deleteBtn").click();
  await page.waitForTimeout(900);
  const cleanedUp = (await page.locator(".style-name", { hasText: renamed }).count()) === 0;
  rec(
    "Y8",
    "style-editor",
    "确认删除后清理",
    "条目消失（验收不留垃圾数据）",
    `残留=${!cleanedUp}`,
    cleanedUp ? "ok" : "warn",
    cleanedUp ? "" : "需手工清理 " + renamed,
  );

  // Y9：Toash 显示期间点「返回」——此前被 Toast 挡住会超时
  const backLabelStyle = await text(page, "#backBtn");
  const backHit = await page.evaluate(() => {
    const b = document.getElementById("backBtn");
    const r = b.getBoundingClientRect();
    const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return { top: at ? `${at.tagName}#${at.id || "-"}.${at.className || "-"}` : null, toastShown: document.getElementById("toast").classList.contains("show") };
  });
  let styleClickErr = null;
  try {
    await page.locator("#backBtn").click({ timeout: 6000 });
  } catch (e) {
    styleClickErr = e.message.split("\n")[0];
  }
  await new Promise((r) => setTimeout(r, 1200));
  const afterBack = page.isClosed() ? "（标签页被关闭）" : await page.evaluate(() => location.pathname.split("/").pop()).catch(() => "（已关）");
  rec(
    "Y9",
    "style-editor",
    "Toast 显示期间点「← 返回设置」",
    "点得动（不被 Toast 遮挡）且回到设置页",
    `文案「${backLabelStyle}」· 该点最上层=${backHit.top} · Toast显示中=${backHit.toastShown} · 点击${styleClickErr ? `失败(${styleClickErr})` : "成功"} · 落在=${afterBack}`,
    !styleClickErr && afterBack === "settings.html" ? "ok" : "gap",
  );

  if (!page.isClosed()) await page.close();
}

/* ══════════════════ 汇总 ══════════════════ */
await context.close();

const summary = {
  generatedAt: new Date().toISOString(),
  total: findings.length,
  ok: findings.filter((f) => f.verdict === "ok").length,
  warn: findings.filter((f) => f.verdict === "warn").length,
  gap: findings.filter((f) => f.verdict === "gap").length,
  findings,
};
writeFileSync(`${OUT_DIR}acceptance-findings.json`, JSON.stringify(summary, null, 2));

console.log(`走查 ${summary.total} 项：ok ${summary.ok} / warn ${summary.warn} / gap ${summary.gap}\n`);
for (const f of findings) {
  const mark = f.verdict === "ok" ? "✅" : f.verdict === "warn" ? "⚠️ " : "❌";
  console.log(`${mark} [${f.id}] ${f.page} · ${f.action}`);
  console.log(`     期望：${f.expected}`);
  console.log(`     实际：${typeof f.actual === "string" ? f.actual : JSON.stringify(f.actual)}`);
  if (f.note) console.log(`     备注：${f.note}`);
}

/**
 * 退出码：有 gap 就必须非 0。
 *
 * 2026-11-27 全量真机跑发现：本脚本此前**没有任何 process.exitCode**，
 * E4b / Y9 两条 gap 明明白白打在输出里，进程照样返回 0 ——
 * 只看退出码的调用方（跑全量的脚本、CI）会把这一轮当成「验收通过」。
 * 报告里有红、退出码是绿，是比不跑更坏的一种状态。
 *
 * 约定与其它门禁一致：0 = 全绿（warn 不拦，它是「值得看一眼」）；
 * 1 = 有 gap；2 = 脚本自己崩了（由 unhandledRejection 自然带出）。
 */
if (summary.gap > 0) {
  console.log(`\n[退出码] gap ${summary.gap} 条 ⇒ 1（有红不许报绿）`);
  process.exitCode = 1;
}
