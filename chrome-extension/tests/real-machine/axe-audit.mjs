/**
 * 四页 axe-core 运行时审计（真 Chrome + 真扩展）
 *
 * ## 与 `tests/e2e/test_ui_accessibility.py` 的分工
 *
 * 那个 Python 门禁是**静态**的：查标签在不在、伪类有没有、对比度手算 7 组。
 * 它答不了「浏览器里实际渲染出来是什么样」——例如：
 *   - 深底上某个 `--pp-text-dim` 到底达不达标（手算的是 token，不是最终合成色）；
 *   - 表单控件有没有可访问名（`<label for>` 与 `id` 真连上了吗）；
 *   - 动态渲染出来的元素（Pack 列表 / 平台开关）有没有被漏掉。
 *
 * 本脚本做**运行时**审计：在真浏览器里把 axe-core 注入每个页面跑一遍。
 *
 * ## 它不是屏幕阅读器实测
 *
 * 说清楚边界：axe 查的是**可判定的规则**（可访问名、对比度、ARIA 合法性、
 * 地标唯一性…）。屏幕阅读器的真实体验（朗读顺序是否顺、冗长程度、上下文是否清楚）
 * axe 判不了。所以这份报告能回答「有没有硬伤」，不能回答「好不好用」。
 *
 * ## 为什么走加锁入口 + 空候选集
 *
 * 与 `popup-keyboard-probe.mjs` 同一处理：`launchGuardedContext`（profile 互斥），
 * 且启动前 `assertCandidatesAllowed([])` —— 本脚本一个站点都不开，
 * 只 goto 扩展自己的页面。
 *
 * 用法：
 *   node build.js && node tests/real-machine/axe-audit.mjs [--json] [--all]
 *   `--all` 连 moderate/minor 一起列（默认只看 critical/serious 决定退出码）
 *   `--gate` 门禁模式：证据写进 `.runtime/`（gitignored），不碰版本库里的取证文件
 *
 * ## 为什么有 `--gate`（与 `ax-tree-audit.mjs` 同一套理由）
 *
 * 2026-11-24 起本脚本进 `test:all`。每跑一次 `generated_at` / `evaluatedNodes` 都会变，
 * 若门禁也写 `collaboration/results/.../evidence/AXE-<date>.json`，**每次跑门禁都会弄脏
 * 工作区** —— 越勤跑 diff 噪音越大，最后没人愿意跑。判据完全相同，只差落盘位置。
 *
 * 退出码：0 = 无阻断级违规；1 = 有阻断级违规。
 */

import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";

import { launchGuardedContext } from "./profile-lock.mjs";
import { assertCandidatesAllowed } from "./platform-freeze.mjs";
import { stubStyleApi } from "./style-api-stub.mjs";

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const EXT_DIR = resolve(REPO_ROOT, "chrome-extension/dist");
const AXE_SRC = resolve(REPO_ROOT, "chrome-extension/node_modules/axe-core/axe.min.js");
const PROFILE = "/tmp/ai-collab-axe-profile";
const TODAY = new Date().toISOString().slice(0, 10);

/** 门禁模式：证据落 `.runtime/`，不弄脏版本库里的取证文件。见文件头说明。 */
const GATE_MODE = process.argv.includes("--gate");
const OUT = GATE_MODE
  ? resolve(REPO_ROOT, `chrome-extension/.runtime/axe-gate-${TODAY}.json`)
  : resolve(REPO_ROOT, `collaboration/results/real-machine-runs/evidence/AXE-${TODAY}.json`);

const PAGES = ["popup.html", "settings.html", "pack-editor.html", "style-editor.html"];

/** WCAG 2.0 A/AA + 2.1 AA。best-practice 另算，不混进硬门禁。 */
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const BLOCKING = new Set(["critical", "serious"]);

async function auditPage(page, axeSource, url, label, prep) {
  await page.goto(url, { waitUntil: "domcontentloaded" });
  // 等动态内容渲染：settings 注入平台开关、两个编辑器注入列表
  await page.waitForTimeout(600);
  if (prep) await prep(page);

  // 用 evaluate 执行源码而不是 addScriptTag：扩展页面有 CSP，
  // <script> 注入会被拦；Runtime.evaluate 不受页面 CSP 限制。
  await page.evaluate(axeSource);

  const out = await page.evaluate(async (tags) => {
    const res = await window.axe.run(document, {
      runOnly: { type: "tag", values: tags },
      resultTypes: ["violations"],
    });
    return {
      url: location.pathname,
      // 统计扫到的节点数，避免「零违规但其实什么都没扫」的假绿
      evaluatedNodes: document.querySelectorAll("*").length,
      violations: res.violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        help: v.help,
        description: v.description,
        wcag: v.tags.filter((t) => t.startsWith("wcag")),
        nodes: v.nodes.map((n) => ({
          target: n.target.join(" "),
          summary: (n.failureSummary || "").split("\n").slice(0, 3).join(" | "),
        })),
      })),
    };
  }, TAGS);

  return { page: label, ...out };
}

async function main() {
  const showAll = process.argv.includes("--all");
  const axeSource = readFileSync(AXE_SRC, "utf-8");

  assertCandidatesAllowed([]); // 本脚本不开任何站点

  const context = await launchGuardedContext(
    chromium,
    PROFILE,
    {
      headless: false,
      viewport: { width: 420, height: 900 },
      ignoreDefaultArgs: ["--disable-extensions"],
      args: [
        "--enable-unsafe-extension-debugging",
        `--disable-extensions-except=${EXT_DIR}`,
        `--load-extension=${EXT_DIR}`,
        "--no-first-run",
        "--no-default-browser-check",
      ],
    },
    { purpose: "axe-audit" },
  );

  try {
    const sw = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
    const extId = new URL(sw.url()).host;
    const chromeVersion = context.browser()?.version() ?? "unknown";
    const page = await context.newPage();

    // style-editor 要外部后端（详见 style-api-stub.mjs）。不装桩时页面只有
    // 「无法连接后端服务」空态 ⇒ 这一页的无障碍审计**只覆盖了空态**，
    // 而报告上写着「style-editor 通过」——最坏的一种假绿（2026-11-25 实测）。
    await stubStyleApi(page);

    const results = [];
    for (const name of PAGES) {
      results.push(await auditPage(page, axeSource, `chrome-extension://${extId}/${name}`, name));
    }

    // ── 交互态补扫 ────────────────────────────────────────────────
    // 默认态扫不到「只在交互后才渲染」的元素。已实测踩到：
    // popup 的 `.pack-item.selected .pack-name::after`（"· 已选"）用小字红色，
    // 默认态没有选中项 ⇒ 这段根本不渲染 ⇒ 静止态审计必然漏掉。
    results.push(
      await auditPage(
        page,
        axeSource,
        `chrome-extension://${extId}/popup.html`,
        "popup.html（选中态）",
        async (p) => {
          const first = p.locator(".pack-item").first();
          if ((await first.count()) === 0) {
            throw new Error("popup 没有 .pack-item —— 选中态审计会变成空转，拒绝继续");
          }
          await first.click();
          await p.waitForTimeout(400);
          // 必须真的选中：否则「选中态 0 违规」是个假绿
          const selected = await p.locator(".pack-item.selected").count();
          if (selected !== 1) {
            throw new Error(`期望恰好 1 个 .pack-item.selected，实际 ${selected} —— 选中态未生效`);
          }
        },
      ),
    );

    const blocking = results.flatMap((r) =>
      r.violations.filter((v) => BLOCKING.has(v.impact)).map((v) => ({ page: r.page, ...v })),
    );
    const totalNodes = results.reduce((n, r) => n + r.evaluatedNodes, 0);
    const report = {
      generated_at: new Date().toISOString(),
      mode: GATE_MODE ? "axe-gate" : "axe-audit",
      gate: GATE_MODE,
      tool: "axe-core",
      axe_version: JSON.parse(
        readFileSync(resolve(REPO_ROOT, "chrome-extension/node_modules/axe-core/package.json"), "utf-8"),
      ).version,
      chrome_version: chromeVersion,
      extension_id: extId,
      tags: TAGS,
      evaluated_nodes_total: totalNodes,
      pages: results,
      blocking_count: blocking.length,
      verdict: blocking.length === 0 ? "PASS" : "FAIL",
    };

    mkdirSync(resolve(OUT, ".."), { recursive: true });
    writeFileSync(OUT, `${JSON.stringify(report, null, 2)}\n`);

    if (process.argv.includes("--json")) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`axe-core ${report.axe_version} · Chrome ${chromeVersion}`);
      for (const r of results) {
        const shown = showAll ? r.violations : r.violations.filter((v) => BLOCKING.has(v.impact));
        console.log(`\n${r.page}  节点 ${r.evaluatedNodes}  违规 ${r.violations.length}（阻断级 ${shown.length}）`);
        for (const v of shown) {
          console.log(`  [${v.impact}] ${v.id} — ${v.help}`);
          for (const n of v.nodes.slice(0, 4)) {
            console.log(`      ${n.target}`);
            if (n.summary) console.log(`        ${n.summary.slice(0, 160)}`);
          }
          if (v.nodes.length > 4) console.log(`      …还有 ${v.nodes.length - 4} 个节点`);
        }
      }
      const skipped = results.reduce(
        (n, r) => n + r.violations.filter((v) => !BLOCKING.has(v.impact)).length,
        0,
      );
      console.log(`\n结论：${report.verdict}（阻断级 ${blocking.length} 条；另有 non-blocking ${skipped} 条，--all 可看）`);
      console.log(`证据：${OUT}`);
    }

    process.exitCode = blocking.length === 0 ? 0 : 1;
  } finally {
    await context.close().catch(() => {});
  }
}

if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
