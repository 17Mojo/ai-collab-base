/**
 * 真人式真机走查：用 Playwright 真点、真填、真确认，逐页操作四个 UI 页面。
 *
 * 与 `walkthrough-interaction-full.mjs` 的区别：那个是枚举式探测
 * （列出元素 → 看在不在 → 比基线），本脚本是操作式走查
 * （点击 → 输入 → 观察 DOM 真实反应 → 截图留证）。
 *
 * 不接 18800 上的用户日常浏览器（那是登录态所在的实例），
 * 用独立 profile 起带扩展的浏览器，避免污染。
 * 不提交 Studio 生成请求、不消耗配额；唯一会写本地状态的是
 * settings 保存、Pack 新建后删除、Style 保存尝试（后端不可用时只留错误回执）。
 */
import { chromium } from "playwright";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve, dirname, join } from "node:path";
import { launchGuardedContext } from "./profile-lock.mjs";
import { assertCandidatesAllowed } from "./platform-freeze.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const EXT_DIR = resolve(HERE, "../../dist");
const REPO = resolve(HERE, "../../..");
const OUT_DIR = join(REPO, "collaboration/results/real-machine-runs/evidence/human-walkthrough-2026-11-27");
const PROFILE = join(HERE, ".runtime/human-walk-profile");
const RUN_ID = new Date().toISOString().replace(/[:.]/g, "-");
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

mkdirSync(OUT_DIR, { recursive: true });
mkdirSync(PROFILE, { recursive: true });

const log = [];
const checks = [];
const shots = [];
const dialogs = [];
const pageErrors = [];
const requestFailures = [];
/**
 * 走查**自己造成**的请求失败（STATUS-03 负向用例用 route.abort 打断的两次）。
 *
 * 不区分开的话，报告里会挂着两条 `net::ERR_FAILED` —— 那看起来像「页面在
 * 报错」，实际是探针故意拉的电闸。证据文件必须能自解释，否则下一个人先花
 * 十分钟排除一个不存在的问题。
 */
const intentionalFailures = [];
const pages = {};
let extId = null;
let context = null;
let status = "RUNNING";
let failure = null;
/**
 * 本机后端探测结果（见 `probeBackend`）。
 * STYLE-01 靠它决定「自定义项该不该有」，STYLE-03/04 靠它决定该不该跑。
 */
let backend = { reachable: false, error: "未探测" };

function record(step, action, target, observed, statusTag = "ok") {
  const entry = { at: new Date().toISOString(), step, action, target, observed, status: statusTag };
  log.push(entry);
  console.log(`[${step}] ${action} ${target} => ${observed}`);
}

function check(step, name, ok, detail = "") {
  const line = `${ok ? "PASS" : "FAIL"}${detail ? ` ${detail}` : ""}`;
  checks.push({ step, name, status: ok ? "PASS" : "FAIL", detail });
  record(step, "assert", name, line, ok ? "ok" : "fail");
  if (!ok) throw new Error(`${step} / ${name}: ${detail}`);
}

/**
 * STYLE-03 / STYLE-04 的负向用例 —— **不靠环境，自己造反向前置**（N230）。
 *
 * ## 为什么不能再用 `backend.reachable` 门控
 *
 * 旧写法是「后端不可达才测，否则 skip」。8000 从 2026-11-27 21:00 起一直
 * 活着（N218 解锁），于是这两条连续 10 轮 `status=warn, action=skip`。
 * 而 `checks` 的 55/55 全 PASS **根本不含它们** —— skip 只记在 `log` 里。
 * 聚合数字全绿与失败路径从未被验，可以同时为真。
 *
 * ## 手法（与 STATUS-03 同源）
 *
 * 用 `page.route` 在**独立页面**上真的打断请求，让页面走生产代码的 catch
 * 分支；不停用户的后端、不往页面里塞 mock。用独立页面是因为主 `style`
 * 页后面还要保存 + 回填 STYLE-05，不能让负向的失败态污染它。
 *
 * - STYLE-03：拦 GET `/api/soul/styles` ⇒ `renderBackendDown('unreachable')`
 * - STYLE-04：只拦 POST ⇒ 保存失败 ⇒ toast 必须带分类前缀
 */
async function runStyleNegativeChecks() {
  intentionalFailures.push("/api/soul/styles");

  // ── STYLE-03：后端不可达 ⇒ 空态 + 启动命令 + 复制 + 重试 ──
  const down = await context.newPage();
  attachPage(down, "style-editor-negative");
  await down.route("**/api/soul/styles", (route) => route.abort());
  await down.goto(`chrome-extension://${extId}/style-editor.html`, { waitUntil: "domcontentloaded" });
  await down.locator("#backendDown").waitFor({ timeout: 8000 }).catch(() => null);
  const downCount = await down.locator("#backendDown").count();
  const downKind = downCount > 0 ? await down.locator("#backendDown").getAttribute("data-kind") : null;
  const downTitle = downCount > 0 ? ((await down.locator("#backendDownTitle").textContent()) || "").trim() : "";
  const downCmd = downCount > 0 ? ((await down.locator("#backendCmd").textContent()) || "").trim() : "";
  const hasCopy = (await down.locator("#copyBackendCmdBtn").count()) > 0;
  const hasRetry = (await down.locator("#retryBackendBtn").count()) > 0;
  const downDetail = `count=${downCount} kind=${downKind} title="${downTitle}" cmd="${downCmd}" copy=${hasCopy} retry=${hasRetry}`;
  record("style-editor", "observe", "#backendDown (负向)", downDetail);
  check(
    "style-editor",
    "STYLE-03 后端不可达 ⇒ 空态说清「没有启动」+ 给出可复制的启动命令 + 可重试",
    downKind === "unreachable" &&
      downTitle.includes("后端没有启动") &&
      /uvicorn app\.main:app --port 8000/.test(downCmd) &&
      hasCopy &&
      hasRetry,
    downDetail,
  );
  await snap(down, "09b-style-editor-backend-down");
  await down.close();

  // ── STYLE-04：保存失败必须带分类前缀，不再是裸 Failed to fetch ──
  const fail = await context.newPage();
  attachPage(fail, "style-editor-save-fail");
  await fail.route("**/api/soul/styles", (route) => {
    if (route.request().method() === "POST") return route.abort();
    return route.continue();
  });
  await fail.goto(`chrome-extension://${extId}/style-editor.html`, { waitUntil: "domcontentloaded" });
  await fail.waitForTimeout(600);
  await fail.locator("#createBtn").click();
  const failName = `walkthrough-fail-${Date.now().toString().slice(-6)}`;
  await fail.locator("#styleName").fill(failName);
  await fail.locator("#displayName").fill("负向保存失败");
  await fail.locator("#stylePrefix").fill("前缀：");
  await fail.locator("#styleSuffix").fill("。后缀");
  await fail.locator("#styleTone").fill("简洁");
  await fail.locator("#styleKeywords").fill("负向,证据");
  await fail.locator("#saveBtn").click();
  await fail.waitForFunction(
    () => {
      const t = document.getElementById("toast");
      return !!t && t.classList.contains("show") && (t.textContent || "").length > 0;
    },
    null,
    { timeout: 8000 },
  ).catch(() => null);
  const failToast = ((await fail.locator("#toast").textContent()) || "").trim();
  const classified = /保存失败（未启动|网络|校验|服务端|其他）/.test(failToast);
  const naked = /^Failed to fetch$|^连不上本机后端$|^Error:/.test(failToast);
  check(
    "style-editor",
    "STYLE-04 保存失败带分类前缀（未启动/网络/校验），不再是裸 Failed to fetch",
    classified && !naked,
    `toast="${failToast}" classified=${classified} naked=${naked} name=${failName}`,
  );
  await snap(fail, "11b-style-editor-save-fail");
  await fail.close();
}

async function snap(page, name) {
  const path = join(OUT_DIR, `${name}.png`);
  await page.screenshot({ path, fullPage: true });
  shots.push(path);
}

function attachPage(page, label) {
  page.on("pageerror", (e) => {
    const item = { page: label, error: String(e) };
    pageErrors.push(item);
    record(label, "pageerror", "pageerror", String(e), "error");
  });
  page.on("requestfailed", (req) => {
    const item = { page: label, url: req.url(), failure: req.failure()?.errorText || "" };
    requestFailures.push(item);
    record(label, "requestfailed", req.url(), item.failure, "warn");
  });
  page.on("dialog", async (d) => {
    const item = { page: label, type: d.type(), message: d.message() };
    dialogs.push(item);
    record(label, "dialog", d.type(), d.message());
    await d.accept();
  });
}

async function openPage(name, file) {
  const p = await context.newPage();
  attachPage(p, name);
  await p.goto(`chrome-extension://${extId}/${file}`, { waitUntil: "domcontentloaded" });
  await p.waitForTimeout(400);
  pages[name] = p;
  record(name, "open", file, `title=${await p.title()} url=${p.url().slice(0, 90)}`);
  return p;
}

/**
 * 探测本机后端是否可达，以及它到底有几个自定义风格。
 *
 * ## 为什么要单独探一次，而不是「看页面有没有报错」
 *
 * 好几条断言的前提是**环境处于哪一侧**：STYLE-01 要说清「自定义项该不该有」，
 * STYLE-03/04 只在后端不可达时才成立。如果靠页面表现反推环境，就会出现
 * 「后端可达但下拉没拉到自定义项」被当成「后端不可达」而跳过 —— 那正是
 * 假绿的标准形状。
 *
 * 顺带验身份：`/health` 必须自报 `prompt-pack-api`。历史上 8000 被别的项目
 * 占过（N9），那时「接口 200」不等于「我们的后端在」。
 *
 * @returns {Promise<{reachable: boolean, service?: string, customCount?: number, error?: string}>}
 */
async function probeBackend() {
  const timeout = AbortSignal.timeout ? AbortSignal.timeout(2500) : undefined;
  try {
    const health = await fetch("http://127.0.0.1:8000/health", { signal: timeout });
    const healthBody = health.ok ? await health.json().catch(() => null) : null;
    const res = await fetch("http://127.0.0.1:8000/api/soul/styles", { signal: timeout });
    if (!res.ok) return { reachable: false, error: `/api/soul/styles http ${res.status}` };
    const data = await res.json();
    const styles = Array.isArray(data?.styles) ? data.styles : [];
    return {
      reachable: true,
      service: healthBody?.service || "(未自报)",
      customCount: styles.filter((s) => s && s.is_preset !== true).length,
    };
  } catch (error) {
    return { reachable: false, error: String(error?.message || error) };
  }
}


/**
 * 跑一次 CLI，拿**文本**输出（STATUS-01/03 的比对基线）。
 *
 * 为什么拿文本而不拿 JSON：后端两个端点已经把库结果转成 JSON 了，若再拿同一份
 * JSON 当基线，比的只是「我这边的序列化有没有丢字段」——等于自己跟自己对账。
 * CLI 走的是**另一条渲染路径**（argparse → cmd_* → 人读的表格），它和卡片一致
 * 才算「两处都读到了同一份真值」。
 *
 * 为什么在走查里跑而不是在单测里跑：单测跑 python 会把扩展的测试套件绑到
 * python 环境上；走查本来就在真机真环境里，且失败时可以记 skip 而不是红。
 *
 * @param {string[]} args
 * @returns {{ok: boolean, out: string, error: string}}
 */
function runCli(args) {
  const env = { ...process.env, PYTHONPATH: REPO };
  // 沙箱注入的两个变量会让子进程的删除/调用行为异常（本轮实测踩过），
  // 这里显式摘掉 —— 只影响这个只读子进程，不改环境。
  delete env.CODEBUDDY_SAFE_DELETE_BULK_STATE_DIR;
  delete env.CODEBUDDY_TOOL_CALL_ID;
  try {
    const out = execFileSync("python3", args, {
      cwd: REPO,
      env,
      encoding: "utf-8",
      timeout: 30000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, out, error: "" };
  } catch (error) {
    return { ok: false, out: String(error?.stdout || ""), error: String(error?.message || error) };
  }
}

/** 从 `cli orchestration status` 的人读输出里抽字段。 */
function parseOrchestrationCli(text) {
  return {
    binding: /绑定状态:\s*(\S+)/.exec(text)?.[1] || "",
    mode: /启动模式:\s*(\S+)/.exec(text)?.[1] || "",
    roles: [...text.matchAll(/^\s*[●○]\s+(\S+)\s+→/gm)].map((m) => m[1]),
  };
}

/** 从 `cli codex hooks --action status` 的人读输出里抽字段。 */
function parseHooksCli(text) {
  return {
    settingsFile: (/设置文件:\s*(.+)/.exec(text)?.[1] || "").trim(),
    installed: /安装状态:\s*(\S+)/.exec(text)?.[1] || "",
    hooks: [...text.matchAll(/^\s*-\s+(\w+):\s*(ON|OFF)\s*$/gm)].map((m) => ({
      name: m[1],
      enabled: m[2] === "ON",
    })),
  };
}


async function openFromButton(label, page, selector, expectedFile, name) {
  const [newPage] = await Promise.all([
    context.waitForEvent("page", { timeout: 10000 }),
    page.locator(selector).click(),
  ]);
  attachPage(newPage, name);
  // P0-2 之后编辑器 URL 都带 `?from=...`，而 glob `**/style-editor.html`
  // 要求路径**就此结束**，带查询串就不匹配（实测 10s 超时）。
  // 判据改成「URL 里含这个文件名」，与「页面开出来了」这件事等价。
  await newPage.waitForURL(new RegExp(expectedFile.replace(/\./g, "\\.")), { timeout: 10000 });
  await newPage.waitForTimeout(400);
  pages[name] = newPage;
  record(label, "click-navigate", selector, `${name} => ${newPage.url().slice(0, 90)}`);
  return newPage;
}

/**
 * 当前 HEAD 与工作区是否干净。
 *
 * 只跑两次 `git`，失败一律返回 `(unknown)` —— 走查不该因为「这里不是 git 仓库」
 * 就整体失败，但也不能因此伪造一个 commit 号。
 *
 * **dirty 判定要排除本脚本自己的证据目录。** 截图是在走查过程中一张张写盘的，
 * 所以到收尾算报告时证据目录必然是脏的 —— 不排除的话 dirty 永远为 true，
 * 这个字段就退化成噪声。它要回答的是「**被测代码**是否处于提交状态」，
 * 不是「我有没有刚覆盖自己的截图」。
 *
 * @returns {{commit: string, dirty: boolean|null}}
 */
let gitCache = null;
function gitInfo() {
  if (gitCache) return gitCache;
  const run = (args) => {
    try {
      return execFileSync("git", args, { cwd: REPO, encoding: "utf-8", timeout: 10000 }).trim();
    } catch {
      return "";
    }
  };
  const commit = run(["rev-parse", "--short", "HEAD"]) || "(unknown)";
  const evidenceRel = "collaboration/results/real-machine-runs/evidence/human-walkthrough-2026-11-27";
  const porcelain = run(["status", "--porcelain", "--", ".", `:(exclude)${evidenceRel}`]);
  // 空串 = 干净；空串也可能是 git 挂了 ⇒ 用 commit 是否拿到过来区分
  gitCache = { commit, dirty: commit === "(unknown)" ? null : porcelain.length > 0 };
  return gitCache;
}

function buildReport() {
  const summary = {
    at: new Date().toISOString(),
    run_id: RUN_ID,
    // 证据要能钉到某一次提交上，否则「52/52 PASS」只是一句没有主语的话
    // （G1 tag/HEAD、G10 worktree-vs-commit 要的就是这两个字段）。
    // dirty=true 时这条结论只代表工作区，不代表 HEAD —— 不许当 commit 级结论引用。
    head_commit: gitInfo().commit,
    worktree_dirty: gitInfo().dirty,
    status,
    failure,
    ext_id: extId,
    files: Object.fromEntries(Object.entries(pages).map(([k, p]) => [k, p.url()])),
    steps: log.length,
    checks: {
      total: checks.length,
      passed: checks.filter((c) => c.status === "PASS").length,
      failed: checks.filter((c) => c.status === "FAIL").length,
    },
    // N230：skip 只记在 `log`、不进 `checks`。过去只看 checks 的 PASS 数，
    // 于是「55/55 全绿」与「两条反向用例连着 10 轮 skip」可以同时为真。
    // 这里强制把 skip 显式计数 —— 哪怕是 0 也要写出来，免得下次又看不见。
    skips: {
      total: log.filter((e) => e.action === "skip").length,
      targets: [...new Set(log.filter((e) => e.action === "skip").map((e) => e.target))],
    },
    page_errors: pageErrors,
    request_failures: requestFailures.filter((f) => !intentionalFailures.some((u) => f.url.includes(u))),
    intentional_request_failures: requestFailures.filter((f) => intentionalFailures.some((u) => f.url.includes(u))),
    dialogs,
    shots,
    boundaries: [
      "未提交 Studio 生成请求，未消耗生成配额。",
      "Style 保存会请求 http://127.0.0.1:8000；若该后端不可达，记录真实失败回执，不伪装成功。",
      "使用独立持久 profile，不触碰 18800 上的用户日常浏览器登录态。",
    ],
  };
  return { summary, checks, log };
}

async function main() {
  try {
    if (!existsSync(join(EXT_DIR, "manifest.json"))) {
      throw new Error(`扩展 dist 不存在: ${EXT_DIR}`);
    }
    // 冻结闸门：本脚本只开扩展自己的四个页面，一个站点都不打开。
    // 传空候选集而不是省掉这一句 —— 省掉就等于「没声明」，以后有人往这里
    // 加一句 goto 站点页时不会有人拦。空集是明确的事实陈述。
    assertCandidatesAllowed([], { allowFrozen: false });

    // 走带锁入口：同一份 profile 不许被两个进程同时开（会互抹 cookie）。
    // 直接 chromium.launchPersistentContext 会绕过单实例锁，tests/real-machine
    // /profile-lock.test.mjs 对全目录静态扫这一条。
    context = await launchGuardedContext(
      chromium,
      PROFILE,
      {
        headless: false,
        viewport: { width: 1280, height: 900 },
        ignoreDefaultArgs: ["--disable-extensions"],
        args: [
          "--enable-unsafe-extension-debugging",
          `--disable-extensions-except=${EXT_DIR}`,
          `--load-extension=${EXT_DIR}`,
          "--no-first-run",
          "--no-default-browser-check",
        ],
      },
      { purpose: "human-walkthrough" },
    );

    // 冷启动时 service worker 要几秒才注册；先从 SW 找 id，再用 CDP target 兜底。
    for (let i = 0; i < 20 && !extId; i++) {
      for (const sw of context.serviceWorkers()) {
        const m = sw.url().match(/chrome-extension:\/\/([^/]+)/);
        if (m) {
          extId = m[1];
          break;
        }
      }
      if (!extId) await new Promise((r) => setTimeout(r, 500));
    }
    if (!extId) {
      try {
        const cdp = await context.newCDPSession(context.pages()[0] || (await context.newPage()));
        const { targetInfos } = await cdp.send("Target.getTargets");
        for (const t of targetInfos) {
          const m = (t.url || "").match(/chrome-extension:\/\/([^/]+)/);
          if (m) {
            extId = m[1];
            break;
          }
        }
        await cdp.detach();
      } catch (e) {
        record("setup", "cdp-fallback", "Target.getTargets", String(e), "warn");
      }
    }
    record("setup", "resolve-extension-id", "serviceWorker/CDP", extId || "FAILED");
    check("setup", "扩展 ID 可解析", !!extId, extId || "拿不到扩展 id");

    // 先固定环境事实：后端到底在不在、是不是我们那个后端。
    // 不先探清楚，STYLE-01 就没法判断「自定义项该不该有」，
    // STYLE-03/04 也不知道该跑还是该 skip。
    backend = await probeBackend();
    record(
      "setup",
      "probe",
      "127.0.0.1:8000",
      backend.reachable
        ? `up service=${backend.service} customStyles=${backend.customCount}`
        : `down ${backend.error}`,
      backend.reachable ? "ok" : "warn",
    );

    // ── 1. popup：Pack 选择、多平台、Studio 七种产物 ──
    const popup = await openPage("popup", "popup.html");
    await snap(popup, "01-popup-initial");

    await popup.waitForSelector(".pack-radio", { timeout: 8000 }).catch(() => null);
    const nPacks = await popup.locator(".pack-radio").count();
    if (nPacks > 0) {
      // 真人是点整张 Pack 卡（label），不是去点被文字遮住的原生 radio。
      const firstPackLabel = popup.locator(".pack-option").first();
      await firstPackLabel.click();
      const checkedByLabel = await popup.locator(".pack-radio").first().isChecked();
      check("popup", "点击 Pack 卡后单选生效", checkedByLabel, `checked=${checkedByLabel}`);
      const panelHidden = await popup.locator("#pack-input-panel").getAttribute("hidden");
      check("popup", "点击 Pack 后输入面板出现", panelHidden === null, `hidden=${panelHidden}`);
      const packInput = popup.locator('#pack-input-fields input[type="text"]').first();
      if (await packInput.count()) {
        await packInput.fill("真人走查的 Pack 输入");
        check(
          "popup",
          "Pack 输入可填写",
          (await packInput.inputValue()) === "真人走查的 Pack 输入",
          `value=${await packInput.inputValue()}`,
        );
      }
    } else {
      record("popup", "skip", ".pack-radio", "独立 profile 暂无 Pack，跳过 Pack 选择");
    }

    await popup.locator("#multi-platform-toggle").click();
    const mpHidden = await popup.locator("#multi-platform-body").getAttribute("hidden");
    check("popup", "多平台面板可展开", mpHidden === null, `hidden=${mpHidden}`);
    const platformCb = popup.locator("#multi-platform-options input[data-platform]").first();
    await platformCb.click();
    await popup.locator("#multi-platform-topic").fill("全量走查：同一主题");
    const mpBtnDisabled = await popup.locator("#execute-multi-platform-btn").isDisabled();
    check(
      "popup",
      "勾选平台并填主题后按钮可用",
      !mpBtnDisabled,
      `checked=${await platformCb.isChecked()} topic=${await popup.locator("#multi-platform-topic").inputValue()} disabled=${mpBtnDisabled}`,
    );
    // ── STYLE-01：风格下拉（P2-1） ──
    //
    // 两个方向都要钉住，缺一个就能造假：
    //  - 后端不可达时：内置三项必须齐，且必须有一条 disabled 说明项
    //    （否则用户分不清「我没有自定义风格」和「读不到」）；
    //  - 后端可达时：自定义项**必须**出现在下拉里 —— 否则「数据链变成 UI 链」
    //    这句话就是空的。只验「有内置三项」在后端可达时恰好会放过这个 bug。
    const soulState = await popup.evaluate(() => {
      const sel = document.getElementById("soulProfileSelect");
      if (!sel) return null;
      return {
        value: sel.value,
        options: [...sel.options].map((o) => ({ value: o.value, text: o.textContent, disabled: o.disabled })),
      };
    });
    const soulIds = (soulState?.options || []).filter((o) => !o.disabled).map((o) => o.value);
    const soulNote = (soulState?.options || []).find((o) => o.disabled);
    const presetsPresent = ["dongyuhui", "luoyonghao", "daojie"].every((id) => soulIds.includes(id));
    const hasCustom = soulIds.some((id) => !["dongyuhui", "luoyonghao", "daojie"].includes(id));
    // 后端可达 ⇒ 自定义项的有无必须与后端一致；不可达 ⇒ 必须有说明项。
    const soulSideOk = backend.reachable
      ? hasCustom === (backend.customCount > 0)
      : !!soulNote;
    record(
      "popup",
      "observe",
      "#soulProfileSelect",
      `value=${soulState?.value} options=${JSON.stringify(soulIds)} note="${soulNote?.text || ""}" hasCustom=${hasCustom} backend=${backend.reachable ? `up(service=${backend.service}, custom=${backend.customCount})` : `down(${backend.error})`}`,
    );
    check(
      "popup",
      "STYLE-01 风格下拉：内置三项齐 + 默认 dongyuhui + 自定义项与后端一致",
      presetsPresent && soulState?.value === "dongyuhui" && soulSideOk,
      `options=${JSON.stringify(soulIds)} value=${soulState?.value} hasCustom=${hasCustom} backendCustom=${backend.customCount} sideOk=${soulSideOk}`,
    );

    // ── STYLE-02：执行消息里的 soulProfile = 所选值（P2-2） ──
    //
    // 真机上要看见「消息里到底是什么」，只能拦 `chrome.runtime.sendMessage`。
    // 拦截只针对 `EXECUTE_MULTI_PLATFORM`（返回一个明确的未执行回执），
    // 其余消息原样放行 —— 否则后面的 Pack 执行会被一起挡掉。
    //
    // 这是**降级证据**：验的是「消息参数构造对不对」，不是「共创跑通没」。
    // 断言文案与回执里都写明这一点，不许把它读成端到端 PASS。
    await popup.evaluate(() => {
      window.__walkthroughSent = [];
      const runtime = chrome.runtime;
      if (!runtime.__walkthroughOrigSend) runtime.__walkthroughOrigSend = runtime.sendMessage.bind(runtime);
      const orig = runtime.__walkthroughOrigSend;
      runtime.sendMessage = (msg, ...rest) => {
        window.__walkthroughSent.push(msg);
        if (msg?.type === "EXECUTE_MULTI_PLATFORM") {
          return Promise.resolve({ success: false, error: "走查拦截：未真实执行（只验证消息参数）" });
        }
        return orig(msg, ...rest);
      };
    });
    await popup.locator("#soulProfileSelect").selectOption("daojie");
    await platformCb.check();
    await popup.locator("#multi-platform-topic").fill("走查：风格传参");
    await popup.locator("#execute-multi-platform-btn").click();
    const gotSent = await popup
      .waitForFunction(
        () => (window.__walkthroughSent || []).some((m) => m?.type === "EXECUTE_MULTI_PLATFORM"),
        null,
        { timeout: 8000 },
      )
      .then(() => true)
      .catch(() => false);
    const sentMsg = await popup.evaluate(
      () => (window.__walkthroughSent || []).find((m) => m?.type === "EXECUTE_MULTI_PLATFORM") || null,
    );
    const soulNow = await popup.locator("#soulProfileSelect").inputValue();
    // 记住选择：change 事件里写 storage，给一点时间落盘
    await popup.waitForTimeout(250);
    const soulStored = await popup.evaluate(
      (key) => new Promise((r) => chrome.storage.local.get(key, (o) => r(o?.[key] ?? null))),
      "pp.soulProfile",
    );
    record(
      "popup",
      "observe",
      "EXECUTE_MULTI_PLATFORM 消息",
      `sent=${gotSent} soulProfile=${sentMsg?.soulProfile} select=${soulNow} stored=${soulStored} topic=${sentMsg?.topic}`,
    );
    check(
      "popup",
      "STYLE-02 执行消息 soulProfile = 所选值（选中即传，且落 storage）",
      gotSent && sentMsg?.soulProfile === "daojie" && sentMsg.soulProfile === soulNow && soulStored === "daojie",
      `sent=${gotSent} soulProfile=${sentMsg?.soulProfile} select=${soulNow} stored=${soulStored}`,
    );
    // 复位，避免影响后面的截图与步骤：
    // 1) 把 sendMessage 还原成真通道（后面 Pack 执行要走真消息）；
    // 2) 清掉这次拦截产生的失败回执 —— 它是探针的产物，不是产品状态。
    //    证据在上面的 record 与 walkthrough.json 里，不靠截图留。
    await popup.evaluate(() => {
      const runtime = chrome.runtime;
      if (runtime.__walkthroughOrigSend) runtime.sendMessage = runtime.__walkthroughOrigSend;
      const result = document.getElementById("multi-platform-result");
      if (result) {
        result.hidden = true;
        result.textContent = "";
      }
      const status = document.getElementById("multi-platform-status");
      if (status) status.textContent = "";
    });
    await popup.locator("#soulProfileSelect").selectOption("dongyuhui");
    await popup.waitForTimeout(120);

    await platformCb.uncheck();
    await snap(popup, "02-popup-multi-platform");

    await popup.locator("#studio-toggle").click();
    record("popup", "click", "#studio-toggle", "展开 Studio 面板");
    const studioHidden = await popup.locator("#studio-body").getAttribute("hidden");
    check("popup", "Studio 面板可展开", studioHidden === null, `hidden=${studioHidden}`);

    const studioTypes = ["audio", "video", "slides", "infographic", "mindmap", "flashcards", "briefing"];
    for (const t of studioTypes) {
      const cb = popup.locator(`#studio-${t}`);
      await cb.click();
      const checked = await cb.isChecked();
      const btnDisabled = await popup.locator("#generate-studio-btn").isDisabled();
      check("popup", `Studio 勾选 ${t}`, checked && !btnDisabled, `checked=${checked} generateBtn.disabled=${btnDisabled}`);
    }
    const focus = popup.locator("#studio-focus-text");
    await focus.fill("全量走查：测试焦点输入");
    record("popup", "fill", "#studio-focus-text", `value=${await focus.inputValue()}`);
    check("popup", "Studio 焦点可填写", (await focus.inputValue()) === "全量走查：测试焦点输入", `value=${await focus.inputValue()}`);
    await snap(popup, "03-popup-all-checked");

    for (const t of studioTypes) {
      await popup.locator(`#studio-${t}`).uncheck();
    }
    const disabledAfterNone = await popup.locator("#generate-studio-btn").isDisabled();
    const hint = (await popup.locator("#studio-hint").textContent()) || "";
    check(
      "popup",
      "取消全选后按钮禁用且给出原因",
      disabledAfterNone && hint.includes("请先勾选至少一种产物类型"),
      `disabled=${disabledAfterNone} hint="${hint}"`,
    );

    // ── 2. settings：先从 popup 的「⚙ 设置」真点进去（NAV-01） ──
    //
    // 这一段此前是 `openPage("settings", "settings.html")` —— 直接敲 URL 当然
    // 打不开才怪，等于**替用户把门推开**，根本没验「popup 里有没有门」。
    // 现在改成真点按钮：门不存在，这一步就红。
    const editorEntryLabel = ((await popup.locator("#openPackEditorBtn").textContent()) || "").trim();
    const editorEntryAria = (await popup.locator("#openPackEditorBtn").getAttribute("aria-label")) || "";
    record("nav", "observe", "#openPackEditorBtn", `text="${editorEntryLabel}" aria-label="${editorEntryAria}"`);
    check(
      "nav",
      "NAV-04 「导入 / 管理」已拆义：可见文字说「管理」，完整动作在名字里",
      /管理/.test(editorEntryLabel) && /导入/.test(editorEntryAria) && /导出/.test(editorEntryAria),
      `text="${editorEntryLabel}" aria-label="${editorEntryAria}"`,
    );

    record("nav", "click", "#openSettingsBtn", "popup 头部设置按钮");
    const [settingsPage] = await Promise.all([
      context.waitForEvent("page", { timeout: 10000 }),
      popup.locator("#openSettingsBtn").click(),
    ]);
    attachPage(settingsPage, "settings");
    await settingsPage.waitForURL(/settings\.html/, { timeout: 10000 });
    await settingsPage.waitForTimeout(500);
    const settings = settingsPage;
    pages.settings = settings;
    check(
      "nav",
      "NAV-01 popup 点「⚙ 设置」→ 设置页打开",
      settings.url().includes("settings.html"),
      `url=${settings.url().slice(0, 90)}`,
    );
    await snap(settings, "04-settings-initial");

    const deepseekInput = settings.locator("#platform-deepseek");
    const beforeToggle = await deepseekInput.isChecked();
    await settings.locator("#platform-deepseek + .slider").click();
    record("settings", "click", "#platform-deepseek + .slider", `可见滑块被真点`);
    const afterToggle = await deepseekInput.isChecked();
    check(
      "settings",
      "平台开关可点击切换",
      beforeToggle !== afterToggle,
      `#platform-deepseek ${beforeToggle} -> ${afterToggle}`,
    );

    await settings.locator("#timeout").fill("90");
    await settings.locator("#save-btn").click();
    await settings.waitForFunction(
      () => (document.getElementById("status")?.textContent || "").includes("设置已保存"),
      null,
      { timeout: 8000 },
    );
    const settingsStatus = (await settings.locator("#status").textContent()) || "";
    check("settings", "设置保存有可见回执", settingsStatus.includes("设置已保存"), `status="${settingsStatus}" timeout=${await settings.locator("#timeout").inputValue()}`);
    await snap(settings, "05-settings-after-save");

    // ── 3. pack-editor：从设置页按钮进入（NAV-02a / NAV-03） ──
    //
    // 连点两次是**故意的**：P0-3 之前每次点击都 `chrome.tabs.create`，
    // 点两次就并排两个编辑器，各自持有一份表单状态，B 里保存会把 A 覆盖掉。
    // 这里第二次点击不等待新 page 事件 —— 等不到才是对的（复用已有 tab）。
    const editorOpenPromise = context.waitForEvent("page", { timeout: 10000 });
    await settings.locator("#openPackEditorBtn").click();
    const editor = await editorOpenPromise;
    attachPage(editor, "pack-editor");
    await editor.waitForURL(/pack-editor\.html/, { timeout: 10000 });
    await editor.waitForTimeout(500);
    record("settings", "click", "#openPackEditorBtn", "设置页第一次点「打开 Pack 编辑器」");

    await settings.locator("#openPackEditorBtn").click();
    await new Promise((r) => setTimeout(r, 900));
    const editorTabs = context.pages().filter((p) => p.url().includes("pack-editor.html"));
    record("settings", "click", "#openPackEditorBtn", `设置页第二次点「打开 Pack 编辑器」→ 编辑器 tab 数=${editorTabs.length}`);
    check(
      "nav",
      "NAV-03 重复点「打开 Pack 编辑器」只保留 1 个 tab",
      editorTabs.length === 1,
      `pack-editor tabs=${editorTabs.length}（${editorTabs.map((p) => p.url().slice(-40)).join(" , ")}）`,
    );

    const editorUrl = editor.url();
    const backText = ((await editor.locator("#backBtn").textContent()) || "").trim();
    record("nav", "observe", "#backBtn", `text="${backText}" url=${editorUrl.slice(0, 90)}`);
    check(
      "nav",
      "NAV-02a 从设置页进入：URL 带 from=settings 且按钮写「返回设置」",
      /from=settings/.test(editorUrl) && backText.includes("返回设置"),
      `url=${editorUrl.slice(0, 90)} back="${backText}"`,
    );
    pages["pack-editor"] = editor;
    await snap(editor, "06-pack-editor-initial");

    // 清理上一轮失败留下的探针 Pack。
    // 不清理的话每跑一次失败就多一条 `walkthrough-probe-*`，
    // 下一次跑看到的「已加载 N 个」和勾选数量都跟着变 —— 环境在漂移，
    // 断言却假装自己在测同一个状态。
    const staleIds = await editor.evaluate(async () => {
      const packs = (await chrome.storage.local.get("packs")).packs || [];
      return packs
        .map((p) => p.metadata?.pack_id)
        .filter((id) => typeof id === "string" && id.startsWith("walkthrough-probe-"));
    });
    for (const staleId of staleIds) {
      await editor.evaluate(
        (id) => chrome.runtime.sendMessage({ type: "DELETE_PACK", packId: id }),
        staleId,
      );
    }
    if (staleIds.length) {
      record("pack-editor", "cleanup", "walkthrough-probe-*", `清理 ${staleIds.length} 条上一轮残留：${staleIds.join("、")}`);
      await editor.locator("#refreshBtn").click();
      await editor.waitForTimeout(600);
    }

    const formInitiallyHidden = await editor.locator("#editorSection").isVisible();
    check("pack-editor", "编辑表单初始隐藏", !formInitiallyHidden, `editorSection.visible=${formInitiallyHidden}`);
    await editor.locator("#newPackBtn").click();
    record("pack-editor", "click", "#newPackBtn", "展开新建表单");
    const formVisible = await editor.locator("#editorSection").isVisible();
    check("pack-editor", "点击新建后表单展开", formVisible, `editorSection.visible=${formVisible}`);

    // ── PACK-03：空表单提交，错误必须"看得见 + 指得到字段" ──
    //
    // 这是真机上最容易做成假绿的一条：状态栏里写一行"验证失败"很容易，
    // 但用户在 20 个步骤的表单里要的是"哪一格错了"。所以断言三件事：
    // 状态栏分行列出（不是糊成一行）、字段带 aria-invalid、焦点落在第一个错处。
    record("pack-editor", "click", "#saveBtn", "空表单点保存（PACK-03）");
    await editor.locator("#saveBtn").click();
    await editor.waitForTimeout(300);
    const validationText = (await editor.locator("#statusBar").textContent()) || "";
    const idInvalid = await editor.locator("#packId").getAttribute("aria-invalid");
    const nameInvalid = await editor.locator("#packName").getAttribute("aria-invalid");
    const focusedId = await editor.evaluate(() => document.activeElement?.id || "");
    const statusLines = await editor.evaluate(() => {
      const el = document.getElementById("statusBar");
      return {
        wrap: getComputedStyle(el).whiteSpace,
        lines: (el.textContent || "").split("\n").filter((l) => l.trim().startsWith("•")).length,
      };
    });
    record(
      "pack-editor",
      "observe",
      "#statusBar",
      `text="${validationText.replace(/\n/g, " / ")}" aria-invalid: packId=${idInvalid} packName=${nameInvalid} focus=${focusedId} whiteSpace=${statusLines.wrap}`,
    );
    check(
      "pack-editor",
      "PACK-03 空表单校验：状态栏分行列出、字段标 aria-invalid、焦点落到第一个错处",
      validationText.includes("验证失败") &&
        statusLines.lines >= 2 &&
        statusLines.wrap === "pre-wrap" &&
        idInvalid === "true" &&
        nameInvalid === "true" &&
        focusedId === "packId",
      `bullet 行数=${statusLines.lines} whiteSpace=${statusLines.wrap} aria-invalid=${idInvalid}/${nameInvalid} focus=${focusedId}`,
    );

    // ── EX6-01a：版本只读可见（范例六） ──
    const versionShown = ((await editor.locator("#packVersionView").textContent()) || "").trim();
    const versionTag = await editor.locator("#packVersionView").evaluate((el) => el.tagName);
    const targetShown = await editor.locator("#compatTarget").inputValue();
    record("pack-editor", "observe", "#packVersionView", `version=${versionShown} tag=${versionTag} target=${targetShown}`);
    check(
      "pack-editor",
      "EX6-01a 版本只读展示（不是输入框，不能就地改）+ 目标版本可填",
      /^\d+\.\d+\.\d+$/.test(versionShown) && versionTag === "SPAN" && !!targetShown.trim(),
      `version="${versionShown}" tag=${versionTag} target="${targetShown}"`,
    );

    const packId = `walkthrough-probe-${Date.now().toString().slice(-6)}`;
    await editor.locator("#packId").fill(packId);
    await editor.locator("#packName").fill("真人走查 Pack");
    await editor.locator("#packDescription").fill("由真人式真机走查自动填写");
    record("pack-editor", "fill", "#packId/#packName/#packDescription", `packId=${packId} name=真人走查 Pack`);
    check(
      "pack-editor",
      "Pack 三个字段可填写",
      (await editor.locator("#packId").inputValue()) === packId &&
        (await editor.locator("#packName").inputValue()) === "真人走查 Pack" &&
        (await editor.locator("#packDescription").inputValue()).includes("真人式"),
      `packId=${packId} name=${await editor.locator("#packName").inputValue()}`,
    );

    const stepsBefore = await editor.locator(".step-id-input").count();
    await editor.locator("#addStepBtn").click();
    const stepsAfter = await editor.locator(".step-id-input").count();
    check("pack-editor", "添加步骤生效", stepsAfter === stepsBefore + 1, `${stepsBefore} -> ${stepsAfter}`);
    await editor.locator(".step-name-input").nth(1).fill("真人走查步骤");
    check(
      "pack-editor",
      "步骤名称可填写",
      (await editor.locator(".step-name-input").nth(1).inputValue()) === "真人走查步骤",
      `value=${await editor.locator(".step-name-input").nth(1).inputValue()}`,
    );

    await editor.locator("#showJsonToggle").click();
    const jsonVisible = await editor.locator("#workflowJson").isVisible();
    const jsonValue = (await editor.locator("#workflowJson").inputValue()) || "";
    check(
      "pack-editor",
      "原始 JSON 可展开且同步步骤",
      jsonVisible && jsonValue.includes("真人走查步骤"),
      `visible=${jsonVisible} hasStep=${jsonValue.includes("真人走查步骤")}`,
    );
    await snap(editor, "07-pack-editor-filled");

    // ── EX6-01b：复制兼容性检查命令（P1-2b / 台账 N220） ──
    //
    // N220 的原话：扩展页没有 clipboardRead 权限，`readText()` 会抛；为了一条
    // 断言去加权限属于「改被测物迁就尺子」。而最省事的替代写法
    // `await btn.click(); assert(!error)` 对**空串**也通过 —— 断言绿、用户手里空。
    //
    // 所以这一条拆成四份互相独立的证据：
    //   ① 主证据（必做）：真点一次 → 页面常显命令 + toast 里带**同一条**命令
    //   ② 加强项 A（可选）：readText 回读，读到了才做严格相等；
    //      读不到记 skip-with-reason，**不算 PASS**
    //   ③ 加强项 B（本轮新增）：包装 `writeText` 记录**入参** —— 它比回读更接近
    //      真相（入参是代码真正传出去的东西），且完全不需要权限
    //   ④ 负向（必做）：清空目标版本 → 一次都不许写，也不许把 `--target ` 结尾的
    //      坏命令摊在页面上让人手抄
    await editor.locator("#copyCompatCmdBtn").click();
    await editor.waitForTimeout(300);
    const cmdShown = ((await editor.locator("#compatCmdText").textContent()) || "").trim();
    const cmdStatus = ((await editor.locator("#statusBar").textContent()) || "").trim();
    const expectCmd = `python3 -m ai_collab.cli pack check-compat --source ${versionShown} --target ${targetShown.trim()}`;

    // ② 回读：读得到就比对，读不到必须留下 skip 记录（而不是悄悄混过去）
    let clipboardText = null;
    try {
      clipboardText = await editor.evaluate(() => navigator.clipboard.readText());
    } catch {
      clipboardText = null;
    }
    if (clipboardText === null) {
      record(
        "pack-editor",
        "skip",
        "EX6-01b 加强项（剪贴板回读）",
        "扩展页无 clipboardRead 权限，readText 抛错 ⇒ 本项 skip-with-reason，不计入 PASS（N220 fix 第 2 条）",
        "warn",
      );
    }
    record(
      "pack-editor",
      "observe",
      "#compatCmdText",
      `cmd="${cmdShown}" clipboard=${clipboardText === null ? "读不到（无 clipboardRead 权限）" : JSON.stringify(clipboardText)}`,
    );
    check(
      "pack-editor",
      "EX6-01b 页面常显命令 = toast 里的完整命令串（同源证据，不依赖回读）",
      cmdShown === expectCmd && cmdStatus.includes(expectCmd) && /^python3 -m ai_collab\.cli pack check-compat --source \S+ --target \S+$/.test(cmdShown),
      `页面="${cmdShown}" 期望="${expectCmd}" 状态栏含命令=${cmdStatus.includes(expectCmd)} 回读=${clipboardText === null ? "skip" : clipboardText === expectCmd ? "一致" : "不一致"}`,
    );
    // 加强项 A 只在真读到的时候才作为硬判据 —— 读不到时上面那条 skip 记录已经说明白了
    if (clipboardText !== null) {
      check(
        "pack-editor",
        "EX6-01b 加强项：剪贴板回读严格等于页面命令（有权限才成立）",
        clipboardText === expectCmd,
        `回读="${clipboardText}"`,
      );
    }

    // ③ 包装 writeText 取入参。这不是 mock 生产代码，是在页面里替换宿主 API —— 
    //    与 STYLE-02 包装 sendMessage 同法；断言后立刻还原，不留在产品状态里。
    await editor.evaluate(() => {
      const cb = navigator.clipboard;
      window.__wtCalls = [];
      window.__wtOrig = cb.writeText.bind(cb);
      cb.writeText = async (text) => {
        window.__wtCalls.push(String(text));
      };
    });
    await editor.locator("#copyCompatCmdBtn").click();
    await editor.waitForTimeout(250);
    const wtCalls = await editor.evaluate(() => window.__wtCalls.slice());
    const cmdShownAgain = ((await editor.locator("#compatCmdText").textContent()) || "").trim();
    record("pack-editor", "observe", "navigator.clipboard.writeText 入参", `calls=${JSON.stringify(wtCalls)}`);
    check(
      "pack-editor",
      "EX6-01b 加强项：writeText 的入参严格等于页面常显命令（比回读更接近真相，且不需权限）",
      wtCalls.length === 1 && wtCalls[0] === cmdShownAgain && cmdShownAgain === expectCmd,
      `calls=${wtCalls.length} 入参="${wtCalls[0] || ""}" 页面="${cmdShownAgain}"`,
    );

    // ④ 负向：清空目标版本，再点一次。判据三条：不写剪贴板、状态栏报错、页面上没有坏命令。
    const targetBeforeNegative = await editor.locator("#compatTarget").inputValue();
    await editor.evaluate(() => {
      window.__wtCalls = [];
    });
    await editor.locator("#compatTarget").fill("");
    await editor.locator("#copyCompatCmdBtn").click();
    await editor.waitForTimeout(250);
    const wtCallsAfterEmpty = await editor.evaluate(() => window.__wtCalls.slice());
    const statusEmpty = ((await editor.locator("#statusBar").textContent()) || "").trim();
    const cmdBoxEmpty = await editor.locator("#compatCmdText").evaluate((el) => ({
      hidden: el.hidden,
      text: (el.textContent || "").trim(),
    }));
    await snap(editor, "07b-compat-cmd-empty-target");
    record(
      "pack-editor",
      "negative",
      "#compatTarget 清空后点复制",
      `writeText=${wtCallsAfterEmpty.length} 次 status="${statusEmpty.slice(0, 40)}" cmdHidden=${cmdBoxEmpty.hidden} cmd="${cmdBoxEmpty.text}"`,
    );
    check(
      "pack-editor",
      "EX6-01b 负向：目标版本为空 ⇒ 一次都不写剪贴板，且页面不显示 `--target ` 结尾的坏命令",
      wtCallsAfterEmpty.length === 0
        && /请先填写目标版本/.test(statusEmpty)
        && cmdBoxEmpty.hidden === true
        && !/--target\s*$/.test(cmdBoxEmpty.text),
      `写入=${wtCallsAfterEmpty.length} 次 status="${statusEmpty.slice(0, 36)}" cmdHidden=${cmdBoxEmpty.hidden} cmd="${cmdBoxEmpty.text}"`,
    );
    // 还原：把目标版本填回去、把 writeText 换回真的（后续步骤不该看到探针状态）
    await editor.locator("#compatTarget").fill(targetBeforeNegative);
    await editor.evaluate(() => {
      const cb = navigator.clipboard;
      if (window.__wtOrig) cb.writeText = window.__wtOrig;
      delete window.__wtCalls;
      delete window.__wtOrig;
    });

    await editor.locator("#saveBtn").click();
    await editor.waitForFunction(
      () => (document.getElementById("statusBar")?.textContent || "").includes("保存成功"),
      null,
      { timeout: 8000 },
    );
    const savedStatus = (await editor.locator("#statusBar").textContent()) || "";
    check("pack-editor", "保存 Pack 有可见回执", savedStatus.includes("保存成功"), `status="${savedStatus}"`);
    const card = editor.locator(`.pack-card[data-pack-id="${packId}"]`);
    await card.waitFor({ state: "visible", timeout: 8000 });
    record("pack-editor", "observe", `.pack-card[data-pack-id=${packId}]`, "saved card visible");

    // PACK-01：保存后 popup 列表必须**自己**更新，不能等用户点「↻ 刷新」。
    // 断言的是另一张页面（popup 从没被点过刷新），所以这里只要它出现就算通过；
    // 若把监听去掉，popup 里永远没有这一项 —— 这条会红。
    const popupGotNew = await popup
      .waitForFunction(
        (id) => !!document.querySelector(`input[name="pp-pack"][value="${id}"]`),
        packId,
        { timeout: 6000 },
      )
      .then(() => true)
      .catch(() => false);
    record("popup", "observe", `input[name=pp-pack][value=${packId}]`, `auto-refreshed=${popupGotNew}`);
    check(
      "popup",
      "PACK-01 pack-editor 保存后 popup 列表自动出现新 Pack",
      popupGotNew,
      `packId=${packId}（未点过「↻ 刷新」）`,
    );

    // ── EX6-01a 续：重新打开已保存的 Pack，版本必须来自 metadata ──
    await card.locator(".edit-btn").click();
    await editor.waitForTimeout(400);
    const storedPacks = await editor.evaluate(async () => (await chrome.storage.local.get("packs")).packs || []);
    const storedVersion = storedPacks.find((p) => p.metadata?.pack_id === packId)?.metadata?.version;
    const reopenedVersion = ((await editor.locator("#packVersionView").textContent()) || "").trim();
    record("pack-editor", "observe", "#packVersionView", `reopened=${reopenedVersion} storage=${storedVersion}`);
    check(
      "pack-editor",
      "EX6-01a 打开已有 Pack 时版本取自 metadata.version",
      !!storedVersion && reopenedVersion === storedVersion,
      `页面="${reopenedVersion}" storage="${storedVersion}"`,
    );
    await editor.locator("#cancelBtn").click();
    await editor.waitForTimeout(300);

    // ── PACK-05：导出选中要说清「导出了哪几个」，且勾选不被清空（P1-5） ──
    //
    // 注意：默认 Pack 的勾选框是 **disabled** 的（「默认 Pack 不参与导出选中」），
    // 所以只能挑 `:not([disabled])` 的。第一版没排除，locator 卡在
    // 「element is not enabled」上重试到超时 —— 断言写错和功能坏掉长得一样。
    const enabledBoxes = editor.locator(".pack-select:not([disabled])");
    const nSelectable = await enabledBoxes.count();
    let exportDetail = "没有可勾选的自定义 Pack，无法验证「导出选中」";
    let exportOk = false;
    if (nSelectable >= 1) {
      const picked = Math.min(nSelectable, 2);
      for (let i = 0; i < picked; i += 1) {
        await enabledBoxes.nth(i).click();
      }
      record("pack-editor", "click", `.pack-select:not([disabled]) ×${picked}`, "勾选可导出的 Pack");
      const checkedIds = await editor.evaluate(() =>
        [...document.querySelectorAll(".pack-select:checked")].map(
          (b) => b.closest(".pack-card")?.dataset.packId,
        ),
      );
      // 下载事件挂在 **page** 上：本机实测 context 级 `download` 不派发，
      // 挂在 context 上会永远等不到，于是「有没有真的导出文件」这条证据白丢。
      const dlPromise = editor.waitForEvent("download", { timeout: 5000 }).catch(() => null);
      await editor.locator("#exportSelectedBtn").click();
      const dl = await dlPromise;
      await editor.waitForTimeout(500);
      const exportStatus = ((await editor.locator("#statusBar").textContent()) || "").trim();
      const stillChecked = await editor.evaluate(
        () => document.querySelectorAll(".pack-select:checked").length,
      );
      exportOk =
        checkedIds.length === picked &&
        exportStatus.includes(`已导出 ${picked} 个`) &&
        checkedIds.every((id) => exportStatus.includes(id)) &&
        stillChecked === picked;
      exportOk = exportOk && !!dl;
      exportDetail = `勾选 ${picked} 个=${JSON.stringify(checkedIds)} 状态="${exportStatus}" 导出后仍勾选=${stillChecked} 下载文件=${dl ? dl.suggestedFilename() : "无"}`;
      record("pack-editor", "observe", "#statusBar", exportDetail);
    }
    check(
      "pack-editor",
      "PACK-05 导出选中：状态栏点名导出了哪几个、勾选不被清空、真的产出了文件",
      exportOk,
      exportDetail,
    );

    // ── PACK-04：导入失败按「文件畸形 / 缺字段」分类（P1-4） ──
    const runImportFixture = async (name, content) => {
      await editor.locator("#importFile").setInputFiles({
        name,
        mimeType: "application/json",
        buffer: Buffer.from(content, "utf-8"),
      });
      await editor.waitForTimeout(500);
      const panelVisible = await editor
        .locator("#importOptions")
        .evaluate((el) => el.classList.contains("visible"));
      const confirmDisabled = await editor.locator("#confirmImportBtn").isDisabled();
      // 前端就拦下的（非法 JSON）不会有面板；能进到后台的才点确认。
      if (panelVisible && !confirmDisabled) {
        await editor.locator("#confirmImportBtn").click();
        await editor.waitForTimeout(700);
      }
      const status = ((await editor.locator("#statusBar").textContent()) || "").trim();
      record("pack-editor", "observe", `导入夹具 ${name}`, `status="${status}" panel=${panelVisible} confirmDisabled=${confirmDisabled}`);
      return { status, panelVisible, confirmDisabled };
    };

    const malformedCase = await runImportFixture("broken.json", "这不是 JSON");
    check(
      "pack-editor",
      "PACK-04a 非法 JSON ⇒ 报「文件畸形」，且不放出合并选项、确认按钮不可点",
      malformedCase.status.includes("文件畸形") &&
        malformedCase.status.includes("文件格式错误") &&
        malformedCase.panelVisible === false &&
        malformedCase.confirmDisabled === true,
      `status="${malformedCase.status}" panel=${malformedCase.panelVisible} confirmDisabled=${malformedCase.confirmDisabled}`,
    );

    const missingFieldCase = await runImportFixture(
      "missing-id.json",
      JSON.stringify({ packs: [{ workflow: { steps: [] } }] }),
    );
    check(
      "pack-editor",
      "PACK-04b 合法 JSON 但缺 metadata.pack_id ⇒ 报「缺字段」（不是笼统一句导入失败）",
      missingFieldCase.status.includes("缺字段") && missingFieldCase.status.includes("metadata.pack_id"),
      `status="${missingFieldCase.status}"`,
    );

    // ── PACK-02：`?action=import` 直达，导入区已展开（P1-1） ──
    const importDirect = await context.newPage();
    attachPage(importDirect, "pack-editor-import");
    await importDirect.goto(`chrome-extension://${extId}/pack-editor.html?action=import&from=settings`, {
      waitUntil: "domcontentloaded",
    });
    await importDirect.waitForTimeout(900);
    const directPanel = await importDirect
      .locator("#importOptions")
      .evaluate((el) => el.classList.contains("visible"));
    const directDisabled = await importDirect.locator("#confirmImportBtn").isDisabled();
    const directStatus = ((await importDirect.locator("#statusBar").textContent()) || "").trim();
    const directFocus = await importDirect.evaluate(() => document.activeElement?.id || "");
    record(
      "pack-editor-import",
      "observe",
      "#importOptions",
      `visible=${directPanel} confirmDisabled=${directDisabled} focus=${directFocus} status="${directStatus}"`,
    );
    check(
      "pack-editor",
      "PACK-02 ?action=import 直达：导入区已展开、确认按钮待文件、焦点落在「导入 Pack」",
      directPanel && directDisabled && directStatus.includes("选择") && directFocus === "importBtn",
      `visible=${directPanel} confirmDisabled=${directDisabled} focus=${directFocus} status="${directStatus}"`,
    );
    await snap(importDirect, "08c-pack-editor-import-direct");
    await importDirect.close();
    // 临时页启动时会 `registerSelf()`，把登记表里的 `pack-editor.html` 抢成它自己；
    // 它一关，登记表就指向一个死 tab。后面 PACK-02b 点「导入」会先拿这个死 id
    // 去 `tabs.get`、抛错、再新建 —— 于是断言看到「多开了一个 tab」，红得莫名其妙。
    // 这里让真正还在的那个编辑器重新登记，把环境恢复成真机本来该有的样子。
    await editor.evaluate(() => globalThis.PageNav?.registerSelf?.());
    await new Promise((r) => setTimeout(r, 200));

    await card.locator(".delete-btn").click();
    await editor.waitForFunction(
      () => (document.getElementById("statusBar")?.textContent || "").includes("删除成功"),
      null,
      { timeout: 8000 },
    );
    const deletedStatus = (await editor.locator("#statusBar").textContent()) || "";
    check("pack-editor", "确认删除后 Pack 从列表消失", deletedStatus.includes("删除成功"), `status="${deletedStatus}"`);
    await snap(editor, "08-pack-editor-after-delete");

    // PACK-01 的另一半：删除也要同步到 popup，否则「删了还在」会被当成没删掉。
    const popupLostDeleted = await popup
      .waitForFunction(
        (id) => !document.querySelector(`input[name="pp-pack"][value="${id}"]`),
        packId,
        { timeout: 6000 },
      )
      .then(() => true)
      .catch(() => false);
    check(
      "popup",
      "PACK-01b pack-editor 删除后 popup 列表同步移除",
      popupLostDeleted,
      `packId=${packId}`,
    );

    // ── PACK-02b：设置页「导入」按钮是真实可达入口（P1-1 的前半句） ──
    //
    // PACK-02 只是手拼 URL 证明「页面认这个查询串」；但节点原话是
    // 「点『导入』后导入区已就绪」—— 如果 UI 里根本没有这个按钮，
    // 那条断言的证据就只是「我把地址栏打对了」。
    //
    // 这一条走真实点击，并且刻意在**编辑器 tab 已存在**时点：
    // 那正是 page-nav 的复用分支，只 `update({active:true})` 不换 URL 的话，
    // `?action=import` 会被静默吞掉（用户看到上次的列表页，且不报错）。
    //
    // 位置放在删除之后：这一步会把编辑器导航走，前面还要用它读列表。
    const importEntryPromise = context.waitForEvent("page", { timeout: 2500 }).catch(() => null);
    await settings.locator("#importPackBtn").click();
    const importEntryNewPage = await importEntryPromise;
    await new Promise((r) => setTimeout(r, 1200));
    const importEntryUrl = editor.url();
    const importEntryPanel = await editor
      .locator("#importOptions")
      .evaluate((el) => el.classList.contains("visible"))
      .catch(() => false);
    const importEntryFocus = await editor.evaluate(() => document.activeElement?.id || "").catch(() => "");
    record(
      "settings",
      "click",
      "#importPackBtn",
      `newPage=${!!importEntryNewPage} url=${importEntryUrl.slice(-46)} visible=${importEntryPanel} focus=${importEntryFocus}`,
    );
    check(
      "pack-editor",
      "PACK-02b 设置页点「导入」：复用同一个编辑器 tab 并导航到 action=import，导入区已展开",
      !importEntryNewPage && /action=import/.test(importEntryUrl) && importEntryPanel && importEntryFocus === "importBtn",
      `newPage=${!!importEntryNewPage} url=${importEntryUrl.slice(-46)} visible=${importEntryPanel} focus=${importEntryFocus}`,
    );
    await snap(editor, "08d-settings-import-entry");

    // ── 3b. NAV-02b：从**弹窗**进编辑器，「完成」应关闭本页而不是送去设置页 ──
    //
    // 先关掉从设置页开的那个编辑器，否则 popup 点进编辑会复用已有 tab
    // （P0-3 的复用按页面路径判同），那样就测不到「弹窗来源」这条分支了。
    await editor.close();
    await new Promise((r) => setTimeout(r, 400));

    const popupEditorPromise = context.waitForEvent("page", { timeout: 10000 });
    await popup.locator("#openPackEditorBtn").click();
    const popupEditor = await popupEditorPromise;
    attachPage(popupEditor, "pack-editor-from-popup");
    await popupEditor.waitForURL(/pack-editor\.html/, { timeout: 10000 });
    await popupEditor.waitForTimeout(500);
    record("popup", "click", "#openPackEditorBtn", "弹窗点「管理 Pack」进编辑器");
    const popupEditorUrl = popupEditor.url();
    const popupBackText = ((await popupEditor.locator("#backBtn").textContent()) || "").trim();
    record("nav", "observe", "#backBtn", `text="${popupBackText}" url=${popupEditorUrl.slice(0, 90)}`);
    check(
      "nav",
      "NAV-02b 从弹窗进入：URL 带 from=popup 且按钮写「完成」",
      /from=popup/.test(popupEditorUrl) && popupBackText.includes("完成"),
      `url=${popupEditorUrl.slice(0, 90)} back="${popupBackText}"`,
    );
    await snap(popupEditor, "08b-pack-editor-from-popup");

    let popupEditorClosed = false;
    popupEditor.once("close", () => {
      popupEditorClosed = true;
    });
    await popupEditor.locator("#backBtn").click();
    await new Promise((r) => setTimeout(r, 900));
    check(
      "nav",
      "NAV-02b2 「完成」关掉标签页（弹窗来源没有可返回的页面）",
      popupEditorClosed || popupEditor.isClosed(),
      `closed=${popupEditorClosed}`,
    );

    // ── 4. style-editor：从设置页按钮进入，先看预设只读，再新建填写 ──
    const style = await openFromButton("settings", settings, "#openStyleEditorBtn", "style-editor.html", "style-editor");
    await snap(style, "09-style-editor-initial");

    // ── STYLE-03 / STYLE-04：负向用例（N230） ──
    //
    // 不再拿 `backend.reachable` 门控 —— 那会让后端常开时两条连续 skip，
    // 而 `checks` 的 55/55 根本不含它们（skip 只记在 log）。改成用
    // page.route 在**独立页面**造真失败，两条都在同一轮真跑。
    // 见 runStyleNegativeChecks 的说明：不停用户的后端、不塞 mock。
    await runStyleNegativeChecks();

    const styleCards = style.locator(".style-card-open");
    const nStyleCards = await styleCards.count();
    if (nStyleCards > 0) {
      await styleCards.first().click();
      const saveDisabled = await style.locator("#saveBtn").isDisabled();
      const noteVisible = await style.locator("#presetNote").isVisible();
      check(
        "style-editor",
        "点预设风格进入只读态并给出解释",
        saveDisabled && noteVisible,
        `saveBtn.disabled=${saveDisabled} presetNote.visible=${noteVisible}`,
      );
      await snap(style, "10-style-editor-preset");
      await style.locator("#cancelBtn").click();
    } else {
      record("style-editor", "skip", ".style-card-open", "后端不可达，风格列表为空，跳过预设只读检查（不是 PASS）", "warn");
    }

    await style.locator("#createBtn").click();
    record("style-editor", "click", "#createBtn", "展开新建风格表单");
    const stylePanelVisible = await style.locator("#editorPanel").isVisible();
    check("style-editor", "点击创建新风格后表单展开", stylePanelVisible, `editorPanel.visible=${stylePanelVisible}`);

    const styleName = `walkthrough-probe-style-${Date.now().toString().slice(-6)}`;
    await style.locator("#styleName").fill(styleName);
    await style.locator("#displayName").fill("真人走查风格");
    await style.locator("#stylePrefix").fill("走查前缀：");
    await style.locator("#styleSuffix").fill("。走查后缀");
    await style.locator("#styleTone").fill("简洁、可验证");
    await style.locator("#styleKeywords").fill("走查,证据,真机");
    record("style-editor", "fill", "六个风格字段", `styleName=${styleName}`);
    const previewText = (await style.locator("#previewStyled").textContent()) || "";
    check(
      "style-editor",
      "六个风格字段可填写且前后缀实时预览",
      (await style.locator("#styleName").inputValue()) === styleName &&
        previewText.startsWith("走查前缀：") &&
        previewText.endsWith("。走查后缀"),
      `styleName=${styleName} preview="${previewText}"`,
    );
    await snap(style, "11-style-editor-filled");

    // 等首次「加载风格失败」的 toast 自然消失，避免把旧提示误读成保存回执。
    await style
      .waitForFunction(() => !document.getElementById("toast")?.classList.contains("show"), null, { timeout: 5000 })
      .catch(() => null);
    record("style-editor", "click", "#saveBtn", "提交风格保存");
    await style.locator("#saveBtn").click();
    await style.waitForFunction(
      () => {
        const t = document.getElementById("toast");
        return !!t && t.classList.contains("show") && (t.textContent || "").length > 0;
      },
      null,
      { timeout: 8000 },
    );
    const toastText = (await style.locator("#toast").textContent()) || "";
    const toastIsError = (await style.locator("#toast").getAttribute("class"))?.includes("error");
    record(
      "style-editor",
      "observe",
      "#toast after save",
      `text="${toastText}" isError=${toastIsError}`,
      toastIsError ? "warn" : "ok",
    );
    if (!toastIsError && toastText.includes("已保存")) {
      // ── STYLE-05：自定义风格保存后重开 popup 可选中（P2-5） ──
      //
      // 这是 N218 里写死的「解锁后必测三步」：
      //   ① style-editor 新建唯一命名风格并保存成功（上面刚做完）
      //   ② 关闭并重开 popup
      //   ③ 下拉中出现该名称，且选中后执行消息的 soulProfile 等于该名称
      //
      // 为什么必须重开而不是直接读当前 popup：不重开就只是「同一个页面里的
      // 内存值」，证明不了「存进去的东西能被重新读出来」—— 而后者才是
      // 「风格数据链变成 UI 链」的实际含义。
      await popup.reload({ waitUntil: "domcontentloaded" });
      const soulBackfilled = await popup
        .waitForFunction(
          (name) => {
            const sel = document.getElementById("soulProfileSelect");
            return !!sel && [...sel.options].some((o) => o.value === name && !o.disabled);
          },
          styleName,
          { timeout: 8000 },
        )
        .then(() => true)
        .catch(() => false);
      const afterReload = await popup.evaluate(() => {
        const sel = document.getElementById("soulProfileSelect");
        return { value: sel?.value || "", options: [...(sel?.options || [])].map((o) => o.value) };
      });
      record(
        "popup",
        "reload",
        "popup.html",
        `backfilled=${soulBackfilled} default="${afterReload.value}" options=${JSON.stringify(afterReload.options)}`,
      );

      await popup.locator("#multi-platform-toggle").click();
      await popup.locator("#soulProfileSelect").selectOption(styleName);
      await popup.locator("#multi-platform-options input[data-platform]").first().check();
      await popup.locator("#multi-platform-topic").fill("走查：回填风格");
      await popup.evaluate(() => {
        window.__walkthroughSent5 = [];
        const rt = chrome.runtime;
        if (!rt.__walkthroughOrigSend5) rt.__walkthroughOrigSend5 = rt.sendMessage.bind(rt);
        const orig = rt.__walkthroughOrigSend5;
        rt.sendMessage = (msg, ...rest) => {
          window.__walkthroughSent5.push(msg);
          if (msg?.type === "EXECUTE_MULTI_PLATFORM") {
            return Promise.resolve({ success: false, error: "走查拦截：未真实执行（STYLE-05）" });
          }
          return orig(msg, ...rest);
        };
      });
      await popup.locator("#execute-multi-platform-btn").click();
      const sent5 = await popup
        .waitForFunction(
          () => (window.__walkthroughSent5 || []).some((m) => m?.type === "EXECUTE_MULTI_PLATFORM"),
          null,
          { timeout: 8000 },
        )
        .then(() => true)
        .catch(() => false);
      const msg5 = await popup.evaluate(
        () => (window.__walkthroughSent5 || []).find((m) => m?.type === "EXECUTE_MULTI_PLATFORM") || null,
      );
      check(
        "popup",
        "STYLE-05 自定义风格保存后重开 popup：下拉可见、可选中、执行消息 soulProfile = 该风格",
        soulBackfilled && sent5 && msg5?.soulProfile === styleName,
        `backfilled=${soulBackfilled} sent=${sent5} soulProfile=${msg5?.soulProfile} expect=${styleName}`,
      );
      await snap(popup, "13-popup-soul-backfilled");

      // 复位：还原消息通道、清掉拦截回执（探针产物不是产品状态）
      await popup.evaluate(() => {
        const rt = chrome.runtime;
        if (rt.__walkthroughOrigSend5) rt.sendMessage = rt.__walkthroughOrigSend5;
        const result = document.getElementById("multi-platform-result");
        if (result) {
          result.hidden = true;
          result.textContent = "";
        }
        const st = document.getElementById("multi-platform-status");
        if (st) st.textContent = "";
      });

      const styleCard = style.locator(`.style-card:has-text("真人走查风格")`).first();
      await styleCard.locator(".style-card-open").click();
      await style.locator("#deleteBtn").click();
      await style.waitForFunction(
        () => {
          const t = document.getElementById("toast");
          return !!t && t.classList.contains("show") && (t.textContent || "").includes("已删除");
        },
        null,
        { timeout: 8000 },
      );
      record("style-editor", "cleanup", "自定义风格", `保存成功并回填验证通过，已通过 UI 删除测试风格 ${styleName}`);
      // STYLE-04 不再在这里 skip：失败路径已由 runStyleNegativeChecks 在独立页面
      // 用 page.route 拦 POST 真跑过，不依赖「这一轮恰好保存失败」（N230）。
    } else {
      record("style-editor", "boundary", "本地后端 127.0.0.1:8000", "保存未成功；按真实回执记录，不伪装成功，无残留风格需要清理");
      // ── STYLE-04：保存失败必须带分类前缀（P2-4） ──
      //
      // 旧行为是 `showToast(error.message)`，用户看到的是 `Failed to fetch`
      // —— 既不知道这是「服务没起」、也不知道该去干嘛。判据只认三类前缀之一：
      // 未启动 / 网络 / 校验。看到裸异常文案就是 FAIL。
      const classified = /保存失败（未启动|网络|校验|服务端|其他）/.test(toastText);
      const naked = /^Failed to fetch$|^连不上本机后端$|^Error:/.test(toastText.trim());
      check(
        "style-editor",
        "STYLE-04 保存失败带分类前缀（未启动/网络/校验），不再是裸 Failed to fetch",
        classified && !naked,
        `toast="${toastText}" classified=${classified} naked=${naked}`,
      );
    }
    if (await style.locator("#cancelBtn").isVisible()) {
      await style.locator("#cancelBtn").click();
    }
    await snap(style, "12-style-editor-after");

    // ── STATUS-01/02/03：高级能力三张卡（Phase3 · N219） ──
    //
    // N219 定的验收不是「卡片能打开」，而是三件事：
    //   ① 正向：卡片字段与本机 CLI 输出**逐字段一致**（不许是前端常量）；
    //   ② 负向：取数失败时三张卡**一张都不许是绿**（这是 N219 的硬约束，
    //      也是这一整片功能存在的理由 —— 假绿比没有卡片更坏）；
    //   ③ 研究卡按路径 2 明确降级为「未检测 + 给命令」，不假装知道。
    //
    // 负向怎么造：★不去停用户的后端★（那会影响别的走查步骤），而是用 Playwright
    // 把这个页面到两个 status 端点的请求**真的打断** —— 页面收到的是真实的
    // 网络失败，走的是生产代码的 catch 分支，不是往页面里塞 mock。
    const advState = async (testid) =>
      settings.locator(`[data-testid="${testid}"]`).evaluate((el) => ({
        state: el.dataset.state,
        text: (el.textContent || "").trim(),
      })).catch(() => ({ state: null, text: "" }));
    const waitAdvSettled = async () => {
      await settings.waitForFunction(
        () => {
          const a = document.getElementById("orchState");
          const b = document.getElementById("hooksState");
          return !!a && !!b && a.dataset.state !== "loading" && b.dataset.state !== "loading";
        },
        null,
        { timeout: 8000 },
      ).catch(() => {});
    };

    await waitAdvSettled();
    const orchBadge = await advState("adv-orch-state");
    const hooksBadge = await advState("adv-hooks-state");
    const researchBadge = await advState("adv-research-state");
    record(
      "settings",
      "observe",
      "高级能力三卡",
      `orch=${orchBadge.state}/${orchBadge.text} hooks=${hooksBadge.state}/${hooksBadge.text} research=${researchBadge.state}/${researchBadge.text}`,
    );

    // STATUS-02：研究卡 —— 无论后端在不在，都只能是「未检测」，且命令必须可见。
    const researchCmd = (await settings.locator('[data-testid="adv-research-cmd"]').textContent()) || "";
    const researchSource = (await settings.locator('[data-testid="adv-research-source"]').textContent()) || "";
    check(
      "settings",
      "STATUS-02 研究卡明确降级：徽标「未检测」+ 命令明文可见 + 标注「不检测」的来源",
      researchBadge.state === "unknown"
        && researchBadge.text === "未检测"
        && researchCmd.trim() === "nlm login --check"
        && /不检测/.test(researchSource),
      `state=${researchBadge.state} text="${researchBadge.text}" cmd="${researchCmd.trim()}" source="${researchSource.trim()}"`,
    );

    // STATUS-03：负向 —— 打断到两个 status 端点的请求，三卡必须全部变未知。
    intentionalFailures.push("/api/orchestration/status", "/api/hooks/status");
    await settings.route("**/api/orchestration/status", (route) => route.abort());
    await settings.route("**/api/hooks/status", (route) => route.abort());
    await settings.locator('[data-testid="adv-refresh"]').click();
    await settings.waitForFunction(
      () => document.getElementById("orchState")?.dataset.state !== "loading",
      null,
      { timeout: 8000 },
    ).catch(() => {});
    const orchDown = await advState("adv-orch-state");
    const hooksDown = await advState("adv-hooks-state");
    const researchDown = await advState("adv-research-state");
    const orchDownNote = ((await settings.locator('[data-testid="adv-orch-note"]').textContent()) || "").trim();
    const hooksDownNote = ((await settings.locator('[data-testid="adv-hooks-note"]').textContent()) || "").trim();
    await snap(settings, "14-advanced-cards-backend-down");
    record(
      "settings",
      "negative",
      "高级能力三卡（请求被真的打断）",
      `orch=${orchDown.state} hooks=${hooksDown.state} research=${researchDown.state} note="${orchDownNote.slice(0, 30)}"`,
    );
    check(
      "settings",
      "STATUS-03 取数失败 ⇒ 三卡全 unknown、无一显示绿，且给出失败原因（N219 硬约束）",
      orchDown.state === "unknown"
        && hooksDown.state === "unknown"
        && researchDown.state === "unknown"
        && !/已检测|已安装|已就绪/.test(orchDown.text + hooksDown.text)
        && /取不到状态/.test(orchDownNote)
        && /取不到状态/.test(hooksDownNote),
      `orch=${orchDown.state}/${orchDown.text} hooks=${hooksDown.state}/${hooksDown.text} research=${researchDown.state} notes="${orchDownNote.slice(0, 24)}" / "${hooksDownNote.slice(0, 24)}"`,
    );

    // 还原：撤掉拦截并重新检测，后面还要截图与继续走查。
    await settings.unroute("**/api/orchestration/status");
    await settings.unroute("**/api/hooks/status");
    await settings.locator('[data-testid="adv-refresh"]').click();
    await waitAdvSettled();

    // STATUS-01：正向 —— 卡片字段与本机 CLI 文本输出逐字段比对。
    if (!backend.reachable) {
      record(
        "settings",
        "skip",
        "STATUS-01",
        `后端不可达（${backend.error}）⇒ 只能验负向，正向字段比对无法进行（不是 PASS）`,
        "warn",
      );
    } else {
      const orchRun = runCli(["-m", "ai_collab.cli", "orchestration", "status"]);
      const hooksRun = runCli(["-m", "ai_collab.cli", "codex", "hooks", "--action", "status"]);
      if (!orchRun.ok || !hooksRun.ok) {
        record(
          "settings",
          "skip",
          "STATUS-01",
          `CLI 跑不起来（orch=${orchRun.ok} hooks=${hooksRun.ok}）⇒ 没有独立基线，不算 PASS：${(orchRun.error || hooksRun.error).slice(0, 120)}`,
          "warn",
        );
      } else {
        const orchCli = parseOrchestrationCli(orchRun.out);
        const hooksCli = parseHooksCli(hooksRun.out);

        const domBinding = ((await settings.locator('[data-testid="adv-orch-binding"]').textContent()) || "").trim();
        const domMode = ((await settings.locator('[data-testid="adv-orch-mode"]').textContent()) || "").trim();
        const domRoles = await settings
          .locator('[data-testid="adv-orch-roles"] li')
          .evaluateAll((els) => els.map((el) => el.dataset.role));
        const domHooks = await settings
          .locator('[data-testid="adv-hooks-list"] li')
          .evaluateAll((els) =>
            els.map((el) => ({
              name: el.dataset.hook,
              on: (el.querySelector(".adv-flag")?.textContent || "").trim() === "ON",
            })),
          );
        const domHooksPath = ((await settings.locator('[data-testid="adv-hooks-path"]').textContent()) || "").trim();
        const hooksBadgeAgain = await advState("adv-hooks-state");

        const cliOn = hooksCli.hooks.filter((h) => h.enabled).length;
        const expectedBadge = hooksCli.installed === "installed"
          ? `已安装 · ${cliOn}/${hooksCli.hooks.length} 开`
          : "未安装";

        record(
          "settings",
          "compare",
          "卡片 vs CLI",
          `binding ${domBinding}/${orchCli.binding} mode ${domMode}/${orchCli.mode} roles ${domRoles.length}/${orchCli.roles.length} hooks ${domHooks.length}/${hooksCli.hooks.length} badge "${hooksBadgeAgain.text}"/"${expectedBadge}"`,
        );
        check(
          "settings",
          "STATUS-01 卡片字段 = 本机 CLI 文本输出（绑定/模式/角色/各 Hook 开关/设置文件）",
          orchBadge.state === "detected"
            && domBinding === orchCli.binding
            && domMode === orchCli.mode
            && domRoles.join(",") === orchCli.roles.join(",")
            && domHooks.map((h) => h.name).join(",") === hooksCli.hooks.map((h) => h.name).join(",")
            && domHooks.map((h) => h.on).join(",") === hooksCli.hooks.map((h) => h.enabled).join(",")
            && hooksBadgeAgain.state === "detected"
            && hooksBadgeAgain.text === expectedBadge
            && domHooksPath.includes(hooksCli.settingsFile),
          `binding="${domBinding}"(cli "${orchCli.binding}") mode="${domMode}"(cli "${orchCli.mode}") roles=${domRoles.join("/")}(cli ${orchCli.roles.join("/")}) badge="${hooksBadgeAgain.text}"(cli "${expectedBadge}") path="${domHooksPath}"(cli "${hooksCli.settingsFile}")`,
        );
      }
    }
    await snap(settings, "15-advanced-cards-detected");

    check("all", "四页均有真实点击/输入记录", ["popup", "settings", "pack-editor", "style-editor"].every((p) => log.some((e) => e.step === p && ["click", "fill", "click-navigate"].includes(e.action))), "popup/settings/pack-editor/style-editor");
    status = "PASS";
  } catch (e) {
    status = "FAIL";
    failure = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    record("run", "fail", "human-walkthrough", failure, "error");
    console.error("WALKTHROUGH FAILED:", e);
  } finally {
    const report = JSON.stringify(buildReport(), null, 2);
    writeFileSync(join(OUT_DIR, "walkthrough.json"), report);
    // 归档一份带 run_id 的副本。
    //
    // 为什么要多这一份：`walkthrough.json` 是**单槽**的，今天一天跑了四轮，
    // 后一轮直接把前一轮覆盖了 —— 而 P2-3/P2-4 只在「后端不可达」时触发，
    // 它们唯一一次 PASS 的证据就是这么没的。稳定路径继续给引用用，
    // 归档目录让「不同环境下的两轮」能同时存在（截图仍只留最新一轮）。
    const archiveDir = join(OUT_DIR, "runs");
    mkdirSync(archiveDir, { recursive: true });
    writeFileSync(join(archiveDir, `walkthrough-${RUN_ID}.json`), report);
    if (context) await context.close();
  }

  const report = buildReport();
  console.log("\n=== SUMMARY ===");
  console.log(JSON.stringify(report.summary, null, 2));
  // 单独打一行，别只埋在 JSON 里：看报告的人得先看到「有没有东西没测」。
  console.log(
    `[skip] ${report.summary.skips.total} 条${report.summary.skips.total ? `（${report.summary.skips.targets.join(" / ")}）` : ""}` +
      " —— checks 的 PASS 数不含 skip，两者必须分开看。",
  );
  if (status !== "PASS") process.exitCode = 1;
}

// isMain 守卫：被 import 时**不许**启动浏览器。
// tests/real-machine/script-side-effect-guard.test.mjs 会真的起子进程 import
// 每个脚本，看它能不能自己退出 —— 没有守卫的会在 import 时就开一个 Chromium。
if (isMain) {
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
}
