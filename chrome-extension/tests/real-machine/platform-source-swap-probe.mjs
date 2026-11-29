/**
 * 真人 UI 验收：设置页「删除 Claude.ai / 以 Gemini 替换 ChatGPT」。
 *
 * 模拟人在 UI 上做的事：
 *   ① 打开设置页，滚动到平台区；
 *   ② 读一遍所有平台开关，断言 Gemini 在、Claude.ai 与 ChatGPT 都不在（本次变更核心）；
 *   ③ 真点 Gemini 开关（取消勾选 → 保存 → 重开 → 再勾回 → 保存），验证持久化；
 *   ④ 截图留证。
 *
 * 2026-11-28 首版验的是「加 Duck.ai / 删 Gemini」；2026-11-29 按用户新需求改成
 * 「删 Claude.ai / ChatGPT→Gemini」，截图另存 17-settings-gemini-replace-chatgpt.png，
 * 不覆盖上一轮证据。
 *
 * 不碰任何外部站点，不发送任何提示词。只操作扩展自己的设置页。
 *
 * 用法：node build.js && node tests/real-machine/platform-source-swap-probe.mjs
 * 退出码：0 = 全通过；1 = 断言失败；2 = 探针跑不起来。
 */
import { mkdirSync, rmSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { launchGuardedContext } from "./profile-lock.mjs";
import { assertCandidatesAllowed } from "./platform-freeze.mjs";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const EXT_DIR = resolve(REPO_ROOT, "chrome-extension/dist");
const PROFILE = "/tmp/ai-collab-platform-source-swap-profile";
const SHOTS = resolve(
  REPO_ROOT,
  "collaboration/results/real-machine-runs/evidence/human-walkthrough-2026-11-27",
);

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

async function main() {
  if (!existsSync(EXT_DIR)) {
    console.error(`先跑 node build.js：${EXT_DIR} 不存在`);
    process.exit(2);
  }
  rmSync(PROFILE, { recursive: true, force: true });
  mkdirSync(PROFILE, { recursive: true });
  mkdirSync(SHOTS, { recursive: true });

  assertCandidatesAllowed([]); // 只碰扩展自己的页面

  const steps = [];
  const ok = (id, label, pass, detail) => {
    steps.push({ id, label, pass, detail });
    console.log(`${pass ? "✅" : "❌"} ${id} ${label}${detail ? ` — ${detail}` : ""}`);
  };

  const context = await launchGuardedContext(
    chromium,
    PROFILE,
    {
      headless: false,
      viewport: { width: 1100, height: 1400 },
      ignoreDefaultArgs: ["--disable-extensions"],
      args: [
        "--enable-unsafe-extension-debugging",
        `--disable-extensions-except=${EXT_DIR}`,
        `--load-extension=${EXT_DIR}`,
        "--no-first-run",
        "--no-default-browser-check",
      ],
    },
    { purpose: "platform-source-swap-probe" },
  );

  try {
    const sw = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
    const extId = new URL(sw.url()).host;
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extId}/settings.html`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#platform-gemini", { state: "attached", timeout: 5000 });

    // ① 读一遍平台开关
    const toggles = await page.evaluate(() =>
      [...document.querySelectorAll("input[id^='platform-']")].map((el) => ({
        id: el.id,
        testid: el.getAttribute("data-testid"),
        checked: el.checked,
      })),
    );
    const ids = toggles.map((t) => t.id);
    ok("①", "设置页有 Gemini 开关", ids.includes("platform-gemini"), `实际 ${ids.join(", ")}`);
    ok("②", "设置页已无 Claude.ai 开关", !ids.includes("platform-claude"), `实际 ${ids.join(", ")}`);
    ok("③", "设置页已无 ChatGPT 开关", !ids.includes("platform-chatgpt"), `实际 ${ids.join(", ")}`);
    ok("④", "Gemini 开关有 data-testid（真人走查可定位）",
      toggles.find((t) => t.id === "platform-gemini")?.testid === "platform-gemini",
      JSON.stringify(toggles.find((t) => t.id === "platform-gemini")));

    const SHOT = resolve(SHOTS, "17-settings-gemini-replace-chatgpt.png");
    await page.screenshot({ path: SHOT, fullPage: true });

    // ⑤ 真人操作：取消勾选 Gemini → 保存 → 重开验证
    // input 是隐藏的（自定义 slider 样式），真人点的是 label[for=platform-gemini]。
    const gemini = page.locator("#platform-gemini");
    const geminiLabel = page.locator('label[for="platform-gemini"]');
    const before = await gemini.isChecked();
    await geminiLabel.click();
    await page.locator("#save-btn").click();
    await page.waitForTimeout(400);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector("#platform-gemini", { state: "attached", timeout: 5000 });
    const after = await gemini.isChecked();
    ok("⑤", "取消勾选 Gemini → 保存 → 重开后保持未勾选",
      before === true && after === false, `before=${before} after=${after}`);

    // ⑥ 再勾回来，恢复默认可用态，保存
    await geminiLabel.click();
    await page.locator("#save-btn").click();
    await page.waitForTimeout(400);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector("#platform-gemini", { state: "attached", timeout: 5000 });
    const restored = await gemini.isChecked();
    ok("⑥", "重新勾选 Gemini → 保存 → 重开后恢复勾选", restored === true, `restored=${restored}`);

    const pass = steps.every((s) => s.pass);
    console.log(`\n[结果] ${pass ? "PASS" : "FAIL"} · ${steps.filter((s) => s.pass).length}/${steps.length}`);
    console.log(`[截图] ${SHOT}`);
    process.exitCode = pass ? 0 : 1;
  } finally {
    await context.close();
    rmSync(PROFILE, { recursive: true, force: true });
  }
}

if (isMain) {
  main().catch((e) => {
    console.error(`[探针故障] ${e?.stack || e}`);
    process.exit(2);
  });
}
