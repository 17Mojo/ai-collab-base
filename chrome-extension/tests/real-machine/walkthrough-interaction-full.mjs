/**
 * 扩展 UI 全量交互测试（模拟真人点按与输入）
 *
 * ## 要回答的问题
 * 「界面上每一个能点/能输入的东西，真人去点一下、输一段，会发生什么？」
 * 与 gate:* 的分工：门禁守「尺寸/对比度/AX 树」这些**静态**属性；这里逐个元素**真按**，
 * 记录「期望 vs 实际副作用」，并把「点了完全没反应」单独标成 gap。
 *
 * ## 为什么按「状态」枚举（而不是一次性 querySelectorAll）
 * 四个页面都是状态机，静态 HTML 里能看到的控件只占一部分：
 * - popup：不选 Pack 就没有输入区；两个折叠面板（多平台 / Studio）不展开就没有子控件；
 * - settings：`toggle` 的 `<input>` 是 `opacity:0;width:0;height:0`，真人点的是旁边的 `.slider`；
 * - pack-editor / style-editor：不点「新建 / 编辑」就没有表单，不点「添加步骤」就没有步骤行。
 * ⇒ 一次性枚举会漏掉大半控件，还会把「视觉隐藏的 input」误判成不存在。
 *
 * ## 判据（**四**态 —— 不把「判不了」压成「坏了」）
 * - `ok`   ：有预期中的可观察副作用
 * - `warn` ：有反应但值得人看一眼（只改了样式、只弹了确认框、按钮禁用、动作幂等）
 * - `blind`：**没有任何可观察信号** —— 既证明不了它在工作，也证明不了它坏了
 * - `gap`  ：有**明确的负面证据**（动作抛错、该出现的没出现）
 *
 * 为什么一定要有 `blind`：有些按钮的全部作用就是「让后台重算一遍」或「直接读
 * storage 再重绘」。数据没变时，它们的执行结果与没执行**在 DOM 上完全一致**。
 * 把这种情况记成 `gap`，等于把「我看不到」说成「它坏了」——这与
 * 「读不到 ≠ 盘上为空」是同一类错误，会把人送去修一个没坏的东西。
 *
 * ## 安全边界
 * 1. 只开 `chrome-extension://` 页面，**不打开任何 AI 站点**；
 * 2. `confirm/alert/prompt` 被接管并记录（默认 cancel）⇒ 走 `confirm` 的破坏性操作只取证不执行；
 *    ⚠️ 但这**拦不住两段式确认**（清空历史 / 清理重复都是「第一下进确认态、第二下真删」，
 *    全程不碰 `confirm`）。所以真正的护栏是下一条的「每个元素跑之前把 storage 重置回基线」：
 *    破坏性动作允许真的发生（那才是它的真实行为），但**不许影响下一条**。
 * 3. 下载事件被拦截（`download.delete()`），不入盘；
 * 4. 每个元素动完**重置 storage + 重载回到同一状态**，避免上一条污染下一条；
 * 5. 结束时对比 storage 快照，差异写入报告。
 *
 * ## 跨轮基线：门禁判的是「有没有变差」，不是「这轮绿不绿」
 *
 * 绝对结论里必然有 `blind`（幂等按钮就长这样），把它当红灯会让门禁永远是红的，
 * 然后所有人学会忽略它 —— 那比没有门禁更糟。所以：
 *
 * | 模式 | 做什么 | 何时用 |
 * |---|---|---|
 * | （默认） | 跑完与 `baseline.json` 比对并打印 diff | 日常看结果 |
 * | `--gate` | 有变差 / 元素消失 / 新增非 ok ⇒ 退出码 1 | 发布前、打 tag 前 |
 * | `--update-baseline` | 把这轮结果收编为新基线（只覆盖本次跑过的状态） | 人判读完 diff 之后 |
 *
 * ⚠️ 元素键含「元素名」，改了选择器或文案会显示成「消失 + 新增」—— 那是**提醒人看一眼**，
 * 不是 bug。判据实现在 `interaction-baseline.mjs`，有独立单测。
 *
 * 用法：
 *   node tests/real-machine/walkthrough-interaction-full.mjs                    # 四页全跑
 *   node tests/real-machine/walkthrough-interaction-full.mjs --page=popup       # 只跑一页
 *   node tests/real-machine/walkthrough-interaction-full.mjs --inventory        # 只枚举不交互
 *   node tests/real-machine/walkthrough-interaction-full.mjs --gate             # 相对基线门禁
 *   node tests/real-machine/walkthrough-interaction-full.mjs --update-baseline  # 收编基线
 */
import { chromium } from "playwright";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { resetShotDir } from "./shot-dir.mjs";
import { launchGuardedContext } from "./profile-lock.mjs";
import { assertCandidatesAllowed } from "./platform-freeze.mjs";
import { stubStyleApiOn } from "./style-api-stub.mjs";
import { EXPECTED_RESOURCE_FAILURES, expectedFailure } from "./expected-console-failures.mjs";
import { buildBlockedRe, matchBlocked, unblockedHosts } from "./outbound-blocklist.mjs";
import { allKnownHosts, createRegistry } from "../../src/background/source-registry.js";
import { describeBaselineMeta, diffBaseline, gateViolations, planBaselineUpdate } from "./interaction-baseline.mjs";
import { computeSourceDigest } from "./interaction-stamp.mjs";
import { execFileSync } from "node:child_process";

const ARGS = process.argv.slice(2);
const INVENTORY_ONLY = ARGS.includes("--inventory");
const ONLY_PAGE = (ARGS.find((a) => a.startsWith("--page=")) || "").split("=")[1] || null;
const argValue = (name) => {
  const hit = ARGS.find((a) => a.startsWith(`--${name}=`));
  return hit === undefined ? null : hit.slice(name.length + 3);
};

const OUT_DIR = new URL(
  "../../../collaboration/results/real-machine-runs/evidence/ui-interaction-full/",
  import.meta.url,
).pathname;
const SHOTS = `${OUT_DIR}shots/`;
// 截图目录由本脚本独占：先清场再生成。
// 不清的话，单页跑（`--page=X`）会留下 `01-X-*`，而四页全量的编号是跨页连续的
// （`06-X-*`），两套并存 ⇒ 证据目录里混着两轮不同代码的截图，看的人分不清
// 哪张对应当前结论（2026-11-25 实测：14 个状态留了 23 张图）。
//
// N256：这里原来是 `rmSync(SHOTS, {recursive:true, force:true})` —— 在本仓的
// 执行环境里**必崩**：`gate:*` 前缀的 `node build.js` 一次就用满沙箱「每 turn
// 50 次删除」的配额，清场成了第 51 次，直接
// `SAFE_DELETE_BULK_CONFIRM_REQUIRED` 退出（实测栈见 shot-dir.mjs 顶部）。
// 过去每轮靠人工 `mv shots /tmp/...` 绕过，新人不可能知道要这么做。
// 现在改成整目录 `rename` 到 `.runtime/stale-shots/`：不计数、原子、旧图还留得住。
const STALE_SHOTS_ROOT = new URL("../../.runtime/stale-shots/", import.meta.url).pathname;
const shotReset = resetShotDir(SHOTS, { stashRoot: STALE_SHOTS_ROOT });
if (shotReset.stashedTo) {
  console.warn(
    `[shots] 上一轮 ${shotReset.moved} 个条目已挪到 ${shotReset.stashedTo} ` +
      `（沙箱每 turn 50 次删除，删不起；需要旧图去那儿找）`,
  );
}
const EXT = new URL("../../dist/", import.meta.url).pathname;

// profile 与它的锁目录要先存在：profile-lock 在「启动之前」就建 `${profile}/.ai-collab-profile-lock`，
// 而 profile 目录本身是 Playwright 启动时才创建 ⇒ 不预建会报
// `创建锁目录失败：No such file or directory`（实测 2026-11-25）。
/*
 * ★ N265（2026-12-01）：固定 profile 会缓存旧版 unpacked 扩展的 service worker。
 * 真机实测：popup.js 是新的（会发 SOURCE_LIST），SW 却是旧的 ⇒
 * `SOURCE_LIST` 返回 "Unknown message type" ⇒ 源列表永远空、状态永远未达成。
 * 走查不需要保留登录态（storage 每轮 reseed），所以用 pid 建全新 profile；
 * 与 walkthrough-pack-chain.mjs 同一策略。
 */
const PROFILE = process.env.PROFILE || `/tmp/ai-collab-interaction-${process.pid}`;
mkdirSync(`${PROFILE}/.ai-collab-profile-lock`, { recursive: true });

assertCandidatesAllowed([]);

const results = [];
const inventory = {};
const consoleErrors = [];
/**
 * 「预期内的失败」——与 `consoleErrors` 分开存，但同样落进 result.json。
 *
 * 分栏的规矩照 N219 的 `intentional_request_failures`：**不隐瞒、也不算绿**，
 * 只是别把「我们自己造的」混进「页面有病」里。混在一起时实测一轮攒出
 * 178~192 条 `Failed to load resource: 404`，全是桩对未实现路径的故意 404，
 * 条数随状态数放大 —— 它会把真报错埋掉（`pageerror` 其实是 0）。
 */
const expectedConsoleErrors = [];
/** DOM 变更通道阳性对照失败的状态。非空 = 探针本身坏了，与页面结论无关。 */
const mutChannelBroken = [];
let shotSeq = 0;

/**
 * 「尺子坏了」的熔断计数。见 {@link rec} 里的说明。
 */
const ABORT_AFTER_REPEAT = 20;
let repeatFingerprint = null;
let repeatCount = 0;

/**
 * @param {string} page 页面
 * @param {string} state 状态
 * @param {string} el 元素
 * @param {string} action 做了什么
 * @param {string} expected 期望
 * @param {string} actual 实际
 * @param {"ok"|"warn"|"blind"|"gap"} verdict
 */
const rec = (page, state, el, action, expected, actual, verdict) => {
  results.push({ page, state, el, action, expected, actual, verdict });

  /*
   * ───── 熔断：连续 20 条**完全相同**的 gap ⇒ 是探针自己抛错，不是 20 个按钮一起坏
   *
   * 实测 2026-11-27：往 rec 的调用路径上新加了一行 `OPAQUE_EFFECT_NOTE[label]`，
   * 而 `label` 在那个位置还没初始化（TDZ）⇒ 每个元素都抛同一个
   * `ReferenceError: Cannot access 'label' before initialization` ⇒
   * 363 个元素全被记成 `gap`。整轮结论作废，而发现它的时机是**16 分钟后**看汇总。
   *
   * 更坏的是误读方向：363 条 gap 会被读成「产品大面积坏了」，而不是「探针有个笔误」。
   * 所以宁可跑 3 分钟就停 —— 判据故意保守（连续 + 文本完全相同），
   * 真有 20 个按钮以一字不差的方式同时坏，几乎不可能。
   *
   * 用 `process.exit(2)` 而不是设 exitCode：目的是**中断**这次长跑。
   * 代价是跳过 context.close()，profile 锁可能留痕 —— 相比白跑 16 分钟更划算，
   * 而且退出码 2 与 ax-tree-audit 的「探针坏了 ≠ 页面通过」是同一套约定。
   */
  if (verdict === "gap") {
    if (actual === repeatFingerprint) {
      repeatCount += 1;
    } else {
      repeatFingerprint = actual;
      repeatCount = 1;
    }
    if (repeatCount >= ABORT_AFTER_REPEAT) {
      console.log("\n[熔断] 连续 " + repeatCount + " 个元素得到一字不差的 gap 结论：");
      console.log("  " + actual);
      console.log("  这不是 " + repeatCount + " 个按钮一起坏 —— 是探针自身在抛同一个错。");
      console.log("  先修探针，别拿这一轮的结论去改产品。");
      process.exit(2);
    }
  } else {
    repeatFingerprint = null;
    repeatCount = 0;
  }
};

const context = await launchGuardedContext(
  chromium,
  PROFILE,
  {
    headless: false,
    viewport: { width: 460, height: 940 },
    ignoreDefaultArgs: ["--disable-extensions"],
    args: [
      "--enable-unsafe-extension-debugging",
      `--disable-extensions-except=${EXT}`,
      `--load-extension=${EXT}`,
      "--no-first-run",
      "--no-default-browser-check",
      // 物理层的出网闸（`context.route` 只是逻辑层的）。
      //
      // 为什么两条都要：点「打开」是 `chrome.tabs.create` 出一个**新标签页**，
      // 而 Playwright 对新 target 的接管有**时间差** —— 那个标签页的**首个文档请求**
      // 常常在 route 挂上去之前就发出去了。2026-11-25 实测到证据：
      // 拦截日志里有 34 条 `chatglm.cn/assets/*` 子资源，却**没有一条**文档级请求
      // （子资源存在 ⇒ 文档当时是加载了的 ⇒ 文档那次请求没经过拦截器）。
      // 所以「route 拦住了」不能等于「没出网」。加这条让所有域名在 **DNS 阶段**就失败，
      // 与 Playwright 什么时候接管无关。
      //
      // `MAP *` 只匹配主机名：扩展页走 `chrome-extension://`（无 DNS），
      // style 桩走 `127.0.0.1`（IP 字面量，不被 `*` 重映射），两边都不受影响。
      "--host-resolver-rules=MAP * ~NOTFOUND",
    ],
  },
  { purpose: "ui-interaction-full" },
);

/* ───────── 安全闸：外部站点一律拦下（只记录，不真连） ─────────
 * 测试必须模拟「点开平台」这个动作，但**不许真的去访问 AI 站点**（与 walkthrough-ui-acceptance
 * 同一条边界）。拦在 context.route 层：既阻止出网，又能证明「这个按钮确实会跳外站」。
 */
// 清单本体在 `outbound-blocklist.mjs`（那是唯一一份），这里只用它编译出的正则。
// 抽出去的理由写在那个文件的头部：这份表不能只靠人记着往这里加站点 ——
// 漏一行的后果不是「多跑了网络」，而是该站的报错全落进 `consoleErrors`，
// 把「边界生效」读成「扩展有 N 个 bug」。
const outboundAttempts = [];
// 只拦**目标站点**（用正则让不匹配的请求走原生快路径）。
// 反面教材：写成 context.route("**/*") 时，扩展页每个资源都要过一次 JS 拦截，
// 实测把单元素耗时从 ~1s 拖到 ~30s（2026-11-25）。
const BLOCKED_RE = buildBlockedRe();
// N265 联动：服务源清单（含已删除档案）里若出现没进拦网清单的 host，
// 这个源恢复后就能在走查里真出网且不留 outboundAttempts —— 直接拒绝启动。
const unblockedSources = unblockedHosts(allKnownHosts(createRegistry()));
if (unblockedSources.length) {
  throw new Error(
    `[outbound-blocklist] 服务源 host 没被拦网覆盖：${unblockedSources.join("、")}；` +
      "请在 tests/real-machine/outbound-blocklist.mjs 的 BLOCKED_HOSTS 补一行（不要自动生成）",
  );
}
await context.route(BLOCKED_RE, async (route) => {
  const u = route.request().url();
  let host = "";
  try {
    host = new URL(u).hostname;
  } catch {
    host = "";
  }
  outboundAttempts.push({ host, url: u.slice(0, 120) });
  return route.abort();
});

/**
 * 这个 URL 是不是「我们自己拦下的外部站点」。
 *
 * 为什么要判：点「打开」会真的 `chrome.tabs.create` 出 kimi / 元宝 / DeepSeek 的页面，
 * 然后被 BLOCKED_RE abort ⇒ 那个页面必然打出一串 `Failed to load resource: net::ERR_FAILED`。
 * 那是**测试边界生效的证明**，不是被测页面的缺陷。
 * 实测 2026-11-25：不区分的话 popup 一轮攒出 101 条「页面 JS 报错」，
 * 全是这些被拦的外站，会把人往「扩展有 101 个 bug」这个方向带。
 */
const isBlockedUrl = (u) => matchBlocked(u, BLOCKED_RE);

/**
 * 「预期内的资源 404」——声明与判定都放在 `expected-console-failures.mjs` 里。
 *
 * 抽出去的唯一理由是**可测**：这段判定错一个字符，整套分栏就静默失效
 * （白名单声明了却一条也没滤掉），而真机跑一轮 16 分钟才看得到。
 * 放在模块里就能用单测把「URL 在 location() 而不在 text()」这个坑钉死。
 */

context.on("page", (p) => {
  p.on("pageerror", (e) => {
    if (isBlockedUrl(p.url())) return;
    consoleErrors.push({ url: p.url().split("/").pop() || p.url(), error: String(e).slice(0, 300) });
  });
  p.on("console", (m) => {
    if (m.type() !== "error") return;
    // 被拦站点的资源加载失败属预期，见 isBlockedUrl 的说明
    if (isBlockedUrl(p.url())) return;
    const text = m.text();
    // ⚠️ 网络类报错的 URL 只在 location() 里，`m.text()` 只有
    // 「the server responded with a status of 404」这句通用话术。
    // 拿 text 去匹配路径是匹配不上的 —— 这个坑实测过 2026-11-27。
    let locUrl = "";
    try {
      locUrl = m.location()?.url || "";
    } catch {
      locUrl = "";
    }
    const exp = expectedFailure(locUrl, text);
    if (exp) {
      expectedConsoleErrors.push({
        url: locUrl.slice(0, 160) || (p.url().split("/").pop() || p.url()),
        error: text.slice(0, 300),
        why: exp.why,
      });
      return;
    }
    /*
     * 没被声明命中的报错 —— **一定要把资源 URL 一起记下来**。
     *
     * 404/500 这类失败的 `text` 是一句通用话术，不含 URL；只记 text 的话，
     * 「192 条 404 到底是哪个路径」永远说不清，只能靠猜（第一版就猜错了：
     * 写成 /api/notebooklm/status，而页面其实打的是 /api/orchestration/status）。
     * 带上 `resource` 之后，下一条没被声明的路径会直接现形。
     */
    const entry = { url: p.url().split("/").pop() || p.url(), error: text.slice(0, 300) };
    if (locUrl) entry.resource = locUrl.slice(0, 160);
    consoleErrors.push(entry);
  });
  p.on("download", async (d) => {
    results.push({
      page: p.url().split("/").pop(),
      state: "-",
      el: "(download)",
      action: `触发下载 ${d.suggestedFilename()}`,
      expected: "可触发，不落盘",
      actual: "已触发并被拦截",
      verdict: "ok",
    });
    await d.delete().catch(() => {});
  });
});

const sw = context.serviceWorkers()[0] || (await context.waitForEvent("serviceworker"));
const extId = new URL(sw.url()).host;
const url = (p) => `chrome-extension://${extId}/${p}`;

// context 级装桩：点「打开风格编辑器」会 chrome.tabs.create 出新标签页，
// 那个页不受 page.route 管辖。挂在 context 上，新页自动继承（实测 2026-11-25：
// 不挂的话每跑一轮都会往 consoleErrors 里塞 ERR_CONNECTION_REFUSED，把
// 「测试环境没起后端」混成「被测页面有 JS 错」）。
await stubStyleApiOn(context);

/* ───────── 数据准备 ───────── */
const REAL_PACK = JSON.parse(
  readFileSync(new URL("../../../packs/templates/ai_collab_intro.json", import.meta.url), "utf-8"),
);

const SEED_HISTORY = [
  {
    run_id: "seed-run-1",
    pack_id: "ai-collab-intro",
    pack_name: "AI协作系统介绍文案生成器",
    status: "success",
    started_at: "2026-11-25T10:00:00.000Z",
    finished_at: "2026-11-25T10:00:12.000Z",
    output: "种子产出 A",
  },
  {
    run_id: "seed-run-2",
    pack_id: "knowledge-qa",
    pack_name: "知识问答",
    status: "failed",
    started_at: "2026-11-24T09:00:00.000Z",
    finished_at: "2026-11-24T09:00:05.000Z",
    error: "种子失败样本",
  },
];

/** 一份「同 pack_id 两条」的数据 —— settings 的「清理重复条目」只在真有重复时才出现。 */
const DUPLICATE_PACK = {
  ...REAL_PACK,
  metadata: { ...REAL_PACK.metadata, name: `${REAL_PACK.metadata?.name || "Pack"}（重复副本）` },
};

/**
 * 常驻的种子页：所有 storage 读写都从这里发。
 *
 * 为什么不是「每次新开一页写完就关」：一个元素一次 reseed，200+ 个元素就是
 * 200+ 次导航（每次 ~700ms），纯属把测试时间花在建页面又拆页面上。
 * 它必须被排除在「清理游离标签页」之外，否则第一条元素跑完就被自己的清理逻辑关掉。
 */
const seeder = context.pages()[0] || (await context.newPage());
await seeder.goto(url("popup.html"), { waitUntil: "domcontentloaded" });
await seeder.waitForTimeout(800);

/**
 * storage 基线：扩展**自己初始化完之后**的全量快照。
 * reseed = `clear()` + 写回基线 + 写回本状态的种子变体 ⇒ 每个元素都从同一个初态出发。
 *
 * 为什么连基线都要存：`save-btn` 会把平台开关写进 `settings`，`installId` / schema
 * 版本这类键由扩展自己维护。只重置 `packs`/`runHistory` 的话，前面元素改过的设置
 * 会一路带下去，后面的元素其实在测一个「被别人改过的页面」。
 */
const BASELINE = await seeder.evaluate(() => chrome.storage.local.get(null));

/**
 * @param {"clean"|"dup"} variant `dup` 会额外塞一份重复 Pack
 */
async function reseed(variant = "clean") {
  return seeder.evaluate(
    async ({ baseline, pack, dup, history, variant }) => {
      await chrome.storage.local.clear();
      await chrome.storage.local.set(baseline);
      const packs = [pack];
      if (variant === "dup") packs.push(dup);
      await chrome.storage.local.set({ packs, runHistory: history });
      return packs.length;
    },
    { baseline: BASELINE, pack: REAL_PACK, dup: DUPLICATE_PACK, history: SEED_HISTORY, variant },
  );
}

const seededN = await reseed("clean");
console.log(
  `[setup] 基线 ${Object.keys(BASELINE).length} 个键 · 注入 Pack ${REAL_PACK.metadata?.pack_id} + ${SEED_HISTORY.length} 条历史（packs=${seededN}）`,
);

/* ───────── 接管原生弹窗 + 观察消息通道 + 接管文件选择器 ───────── */
async function preparePage(page) {
  /**
   * 文件选择器。
   *
   * `pack-editor` 的「📥 导入 Pack」是个 `<button>`，点了只是去 `importFile.click()`
   * —— 真正弹出来的是**系统文件对话框**，它不在页面里，页面 DOM 一动不动。
   * 不接管就只能记成「无信号，判不了」（实测 2026-11-25），而那是对按钮的冤枉：
   * 它工作得好好的。接管后「弹出选择器」本身就是一个可观察副作用，
   * 再把文件喂进去，后面的解析/校验/导入链路也就一起被测到了。
   */
  page.__fcCount = 0;
  page.__fcIds = [];
  /**
   * 网络请求计数 —— 第五条观察通道。
   *
   * 为什么需要它（2026-11-27 全量真机跑实测）：`#advRefreshBtn`
   * （高级卡片「↻ 重新检测」）的唯一副作用是「让后端重算一遍」。
   * 它先写「检测中…」、拿到结果再写回结论 —— 而目标地址不通时这两步在
   * **5 毫秒内**完成（实测：`未知 → 检测中… → 未知`）。探针在点击后
   * 150ms 才采样，看到的永远是「什么都没变」，于是被判成 `blind`
   * （「无信号，判不了」）。可它明明发出了 2 个请求 ——
   * 出站请求数就是最直接的「它确实做了一件事」的证据。
   *
   * 只记条数：够回答「有没有反应」，不把 URL 搬进证据。
   */
  page.__reqCount = 0;
  page.on("request", () => {
    page.__reqCount += 1;
  });
  page.on("filechooser", async (fc) => {
    page.__fcCount += 1;
    try {
      page.__fcIds.push(await fc.element().then((h) => h.getAttribute("id")).catch(() => null));
    } catch {
      page.__fcIds.push(null);
    }
    await fc.setFiles(TMP_PICK_JSON).catch(() => {});
  });

  await page.addInitScript(() => {
    window.__dialogs = [];
    window.__confirmAnswer = false;
    window.confirm = (msg) => {
      window.__dialogs.push({ kind: "confirm", msg: String(msg) });
      return window.__confirmAnswer;
    };
    window.alert = (msg) => window.__dialogs.push({ kind: "alert", msg: String(msg) });
    window.prompt = (msg) => {
      window.__dialogs.push({ kind: "prompt", msg: String(msg) });
      return null;
    };

    /**
     * 消息通道的观察点。
     *
     * 为什么必须记这个：有些按钮的**全部作用**就是「让后台重新算一遍」——
     * 比如 popup 的「↻ 刷新」。数据没变时重绘出的 DOM 和原来一模一样，
     * 于是「DOM/storage 均无变化」被判成 gap（实测 2026-11-25：6 个元素里 3 个假 gap）。
     * 把 `sendMessage` 的 type 记下来，「这个按钮确实让扩展做了一件事」就有了证据，
     * 而**不需要**去改页面或放宽判据。
     *
     * 只记录 type 与条数：既够判定「有没有反应」，又不把整包请求塞进证据文件。
     */
    window.__msgs = [];
    window.__msgPatch = "none";
    /**
     * `EXECUTE_PACK` 的桩回执（默认 null = 不短路）。
     *
     * ## 为什么是「短路消息」，不是「手工改 DOM」
     *
     * `popup/有产出` 这一态原先被显式记成边界，理由是「只能手工把 DOM 改成有产出的样子，
     * 而那样 `lastOutputs` 仍是 null，点『导出 JSON』测到的是另一条分支」——这个理由
     * **成立**，伪造 DOM 测出来的绿比不测更糟。
     *
     * 但还有第三条路：让 `chrome.runtime.sendMessage('EXECUTE_PACK')` 直接返回一份
     * 假回执。这样 `renderOutputs()` 是**真跑**的，`lastOutputs` / `lastOutputMeta`
     * 都被真实赋值，产出面板、复制按钮、导出 JSON 走的全是生产分支。
     * 唯一的假是「AI 站点那一段」，而那一段本来就不在 UI 走查的范围内
     * （真跑需要登录 + 几十秒生成，门禁不该依赖它）。
     *
     * 与 `popup-keyboard-probe.mjs` 同一个手法，那边短路它是为了不真的外发；
     * 这边短路它是为了**不必真的外发也能走到「有产出」这个界面状态**。
     */
    window.__stubExecute = null;
    /**
     * `GENERATE_STUDIO_ARTIFACTS` 的桩回执 + 当前标签页 URL 的桩（默认 null = 不短路）。
     *
     * ## 为什么这两个必须一起桩（台账 N206 #3）
     *
     * `popup/Studio已勾选` 让 `#generate-studio-btn` 真的可点了，但点下去**还是不会**
     * 走到产物列表：`generateStudioArtifacts()` 第一件事是 `resolveNotebookContext()`
     * 去 `chrome.tabs.query({active:true})` 读当前标签页 URL，解析不出笔记本 id 就
     * `setStudioStatusMessage('无法生成：…')` 之后 return。
     *
     * 走查里 popup 是直接 `goto` 打开的扩展页面，当前标签页就是它自己
     * （`chrome-extension://.../popup.html`）—— 永远解析不出笔记本。
     * 于是 `#studio-status` 的**产物列表在真机状态里一次也没出现过**：
     * 唯一覆盖到的分支是「认不出笔记本」那条错误提示。
     *
     * 这与 N205「绿勾但零产物」是同一个盲区的两面：那边是「假成功没人抓」，
     * 这边是「成功的样子从来没被渲染过」。桩掉 URL + 回执之后，
     * `displayStudioStatus()` 整个函数（三态判色、白名单 href、error 文案）
     * 走的都是生产分支，假的只有「NotebookLM 那一段生成」——
     * 那段真跑要 2~4 分钟并消耗配额，门禁不该依赖它。
     */
    window.__stubStudio = null;
    window.__stubTabUrl = null;
    try {
      const tabs = chrome.tabs;
      const origQuery = tabs.query.bind(tabs);
      tabs.query = function (q, ...rest) {
        if (window.__stubTabUrl) {
          return Promise.resolve([{ id: 1, active: true, url: window.__stubTabUrl }]);
        }
        return origQuery(q, ...rest);
      };
    } catch {
      /* 补丁打不上时 __stubTabUrl 保持无效，reach 里的断言会因此变红而不是假绿 */
    }
    try {
      const rt = chrome.runtime;
      const orig = rt.sendMessage.bind(rt);
      rt.sendMessage = function (...a) {
        let t = "?";
        try {
          t = a[0] && typeof a[0] === "object" ? a[0].type : typeof a[0];
          window.__msgs.push(String(t || "?"));
        } catch {
          /* 记录失败不该影响被测功能 */
        }
        if (t === "EXECUTE_PACK" && window.__stubExecute) {
          return Promise.resolve(window.__stubExecute);
        }
        if (t === "GENERATE_STUDIO_ARTIFACTS" && window.__stubStudio) {
          return Promise.resolve(window.__stubStudio);
        }
        return orig(...a);
      };
      window.__msgPatch = "ok";
    } catch (e) {
      // 补丁打不上就明说：否则「消息层没有变化」会被误读成「这个按钮没发消息」
      window.__msgPatch = `fail:${String(e).slice(0, 80)}`;
    }

    /**
     * DOM 变更计数器 —— 「有没有反应」的兜底观察通道。
     *
     * 为什么需要它：有些响应**不进**我列的任何快照字段。实测 2026-11-25：
     * pack-editor 点「保存」时校验失败，`showValidationErrors()` 只调
     * `updateStatus()` 并给 input 加 `.error` 类 —— 如果状态栏文案恰好与
     * 点击前相同（上一轮已经报过同样的错），快照就完全看不出动过。
     * 只记条数与前几个变更目标：够回答「有没有反应」，又不把整份 DOM 搬进证据。
     */
    window.__mut = 0;
    window.__mutWhat = [];
    window.__mutErr = "";
    try {
      /**
       * ⚠️ 观察目标必须是 `document`，不能是 `document.documentElement`。
       *
       * 这条通道从诞生起就是死的（实测 2026-11-27）。原因：`addInitScript`
       * 在「新文档刚创建、`readyState === 'loading'`」时执行，那一刻
       * `document.documentElement` **还是 null**，而 `observe(null, …)` 抛
       * `TypeError: Failed to execute 'observe' on 'MutationObserver':
       *  parameter 1 is not of type 'Node'.` —— 落进下面的 catch，
       * `__mut` 被写成 -1。
       *
       * 更坏的是它**看不出来**：差分拿 `-1` 和 `-1` 比 = 没变化，
       * 与「0 次变更」完全不可区分 ⇒ 报告一路绿，而第五条通道一直空转。
       * 这就是「判据永远绿」那一族毛病的又一例（N222 / N223 / N226 同型）。
       *
       * `document` 本身在任何时刻都是 Node，`subtree: true` 让
       * documentElement 及其后代全部落在观察范围里 —— 与原来的覆盖等价。
       * 另外把失败原因写进 `__mutErr`，并且**每个状态都做一次阳性对照**
       * （见 `probeMutationChannel`）：光把 -1 和 0 分开还不够，
       * 得证明「真动一下 DOM 时它真的会涨」。
       */
      new MutationObserver((recs) => {
        window.__mut += recs.length;
        for (const r of recs) {
          if (window.__mutWhat.length >= 8) break;
          const t = r.target;
          // `t === document` 时没有 tagName —— 原来会写成 `dom:undefined#`，
          // 一个看不出是什么的字符串出现在报告里。
          const tag = t === document ? "#document" : `${t.tagName?.toLowerCase()}#${t.id || ""}`;
          const desc = r.type === "attributes" ? `attr:${tag}.${String(r.attributeName || "")}` : `dom:${tag}`;
          if (!window.__mutWhat.includes(desc)) window.__mutWhat.push(desc);
        }
      }).observe(document, {
        childList: true,
        subtree: true,
        attributes: true,
        characterData: true,
      });
    } catch (e) {
      // -1 = 这个通道不可用，别当成「没有变更」。原因一并留下，否则
      // 下一个人只能看到「DOM 变更 = -1」而不知道是哪一步坏的。
      window.__mut = -1;
      window.__mutErr = String((e && e.message) || e).slice(0, 160);
    }
  });
}

/**
 * 阳性对照：DOM 变更通道**真的在记账**吗？
 *
 * ## 为什么非做不可
 *
 * 这条通道坏了整整一轮没人发现，原因是「坏了」和「没变化」长得一样。
 * 修好之后仍然需要一条能**随时**证明它还活着的证据 —— 否则下次换个写法
 * （比如有人又改回 `documentElement`）它照样静默失效，而报告依旧全绿。
 *
 * 手法：在 `<html>` 上加一个属性再立刻删掉。
 * - 属性变更落进 `attributes: true` 的观察范围；
 * - 不碰文字、不碰结构，`bodyLen` / 各计数一格都不动，不会污染快照；
 * - 连加带删至少 2 条记录，`__mut` 必然 +2。
 *
 * ⚠️ 回调是**微任务**，evaluate 返回前必须等一拍再读，否则读到的是旧值
 * —— 那会变成「测了但测的是还没涨的瞬间」，和没测一样。
 *
 * @param {import("playwright").Page} page
 * @returns {Promise<{ok: boolean, delta: number, err: string}>}
 */
async function probeMutationChannel(page) {
  return page.evaluate(async () => {
    const before = window.__mut;
    if (before < 0) return { ok: false, delta: 0, err: window.__mutErr || "未知原因" };
    const root = document.documentElement;
    if (!root) return { ok: false, delta: 0, err: "documentElement 还不存在（观测装早了吗）" };
    root.setAttribute("data-mut-probe", "1");
    root.removeAttribute("data-mut-probe");
    await new Promise((r) => setTimeout(r, 0));
    const after = window.__mut;
    return {
      ok: after >= before + 2,
      delta: after - before,
      err: after >= before + 2 ? "" : `注入 2 次变更后计数只涨了 ${after - before}`,
    };
  });
}

/* ───────── 枚举 ───────── */
async function enumerate(page, stateName) {
  const els = await page.evaluate(() => {
    const visible = (el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      const st = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
    };

    /**
     * 「真人能不能真的点到它」——比 `visible()` 严格两档。
     *
     * 反面教材（实测 2026-11-25）：popup 的 Pack 卡片是 N111 改造过的原生 radio，
     * 那个 `<input>` 是 `1px×1px + opacity:0 + pointer-events:none`。
     * 它**满足** visible()（宽高都 > 0），于是被当成点击目标，Playwright 每次
     * 都等到 3s 超时报 `locator.click: Timeout` —— 看上去像「卡片点不动」，
     * 其实真人点的是包住它的 `<label.pack-option>`。
     * `pointer-events:none` 与「小于 4px」这两条正是「视觉上不可点」的机械判据。
     */
    const clickable = (el) => {
      if (!el) return false;
      const st = getComputedStyle(el);
      if (st.pointerEvents === "none") return false;
      if (st.opacity === "0" || Number(st.opacity) === 0) return false;
      if (!visible(el)) return false;
      const r = el.getBoundingClientRect();
      return r.width >= 4 && r.height >= 4;
    };

    // 视觉隐藏但真人能点的控件：toggle 的 input 是 0×0，点的是旁边的 .slider / 外层 label
    const clickTargetOf = (el) => {
      if (clickable(el)) return el;
      if (el.id) {
        const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (clickable(l)) return l;
      }
      const wrap = el.closest("label");
      if (clickable(wrap)) return wrap;
      for (const sib of [el.nextElementSibling, el.previousElementSibling]) {
        if (clickable(sib) && sib.matches(".slider, .toggle, .switch")) return sib;
      }
      return null;
    };

    /**
     * 选择器必须**唯一** —— 不唯一就意味着 actOn 的 `.first()` 可能点在别的元素上，
     * 测出来的结论与被测对象对不上（比不测更糟）。
     *
     * 曾经写成 `parts.length < 5` 截断，结果平台勾选框的选择器变成
     * `div:nth-child(2) > div:nth-child(1) > …`（没有 id/testid 锚点，4 个平台全同），
     * `.first()` 永远命中第一个 —— 「点腾讯元宝」实际点在别的行上。
     * 现在：优先稳定属性锚点，否则一路补到 `body`，保证唯一。
     */
    const cssPath = (el) => {
      if (el.id) return `#${CSS.escape(el.id)}`;
      const tid = el.getAttribute("data-testid");
      if (tid) return `[data-testid="${tid}"]`;
      const plat = el.getAttribute("data-platform");
      if (plat) return `[data-platform="${plat}"]`;
      const parts = [];
      let cur = el;
      while (cur && cur.nodeType === 1 && cur.tagName.toLowerCase() !== "body") {
        let part = cur.tagName.toLowerCase();
        const parent = cur.parentElement;
        if (!parent) break;
        part += `:nth-child(${[...parent.children].indexOf(cur) + 1})`;
        parts.unshift(part);
        cur = parent;
      }
      return ["body", ...parts].join(" > ");
    };

    const labelOf = (el) => {
      if (el.id) {
        const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (l) return l.textContent.replace(/\s+/g, " ").trim();
      }
      const wrap = el.closest("label");
      if (wrap) return wrap.textContent.replace(/\s+/g, " ").trim().slice(0, 60);
      return el.getAttribute("aria-label") || "";
    };

    const semantic = [...document.querySelectorAll(
      "button, input, select, textarea, a[href], [role=button], [role=switch], [role=tab], summary, [contenteditable=true]",
    )];

    // 非语义但可点的容器（Pack 卡片、风格卡、历史项、步骤行…）
    let pointer = [...document.querySelectorAll("div, li, span, section, article")].filter((el) => {
      if (!visible(el)) return false;
      // 已经被语义控件覆盖的（button 里的 span / label 里的 input）不要重复计数
      if (el.closest("button, a, label, select")) return false;
      const cls = String(el.className || "");
      const looksClickable = el.dataset.id || /(^|[-_])(item|card|row|tab|option|chip|entry|toggle)([-_]|$)/i.test(cls);
      return looksClickable && getComputedStyle(el).cursor === "pointer";
    });
    // 只保留最外层可点容器：否则 li 和它里面的 span 会被枚举成两个元素
    const pointerSet = new Set(pointer);
    pointer = pointer.filter((el) => {
      let cur = el.parentElement;
      while (cur) {
        if (pointerSet.has(cur)) return false;
        cur = cur.parentElement;
      }
      return true;
    });

    const seen = new Set();
    const out = [];
    for (const el of [...semantic, ...pointer]) {
      const target = clickTargetOf(el);
      if (!target) continue;
      const clickSel = cssPath(target);
      // 去重键用**点击目标**：同一个 label 被两个元素指向时只记一次，
      // 否则同一个动作会被测两遍，把「唯一选择器」这个数字撑虚。
      if (seen.has(clickSel)) continue;
      seen.add(clickSel);
      const r = target.getBoundingClientRect();
      /*
       * 「它在默认收起的 <details> 里吗」—— 2026-11-26 加 `popup/有产出` 之后才需要。
       *
       * 产出面板每个字段是一个 `<details>`，只有成品那块默认展开；其余三块的
       * 复制按钮**看得见形状、却点不到**（内容被 `<details>` 收起）。而
       * `clickable()` 的判据（rect 非 0、opacity 非 0、pointer-events 非 none）
       * 在这里与 Playwright 的可操作性判断**不一致**：我们放行，Playwright 拒点，
       * 于是记成「动作抛错 → gap」。那是把**探针的口径差异**说成了**产品缺陷**。
       *
       * 所以这里把结构事实记下来，交给 catch 分支降级成 warn 并写明原因：
       * 「要先展开才能点」是设计，不是坏。
       */
      const closedDetails = target.closest("details:not([open])");
      out.push({
        sel: cssPath(el),
        inClosedDetails: !!closedDetails,
        clickSel,
        tag: el.tagName.toLowerCase(),
        type: el.getAttribute("type") || "",
        id: el.id || "",
        testid: el.getAttribute("data-testid") || "",
        label: labelOf(el),
        text: (el.innerText || "").replace(/\s+/g, " ").trim().slice(0, 50),
        disabled: !!el.disabled,
        checked: el.type === "checkbox" || el.type === "radio" ? !!el.checked : null,
        value: el.value === undefined ? null : String(el.value).slice(0, 40),
        rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      });
    }
    return out;
  });

  inventory[stateName] = els;
  return els;
}

/* ───────── 状态快照 ───────── */
/**
 * 快照 + Node 侧的请求计数。
 *
 * 页面里的 `evaluate` 看不到 Node 侧 `page.on("request")` 的累计值，
 * 所以在外面拼一次。没接通道时给 -1（与 `__mut` 同一约定：-1 = 不可用，
 * 别当成「没有变化」）。
 */
async function snap(page) {
  return { ...(await snapshot(page)), req: page.__reqCount ?? -1 };
}

async function snapshot(page) {
  return page.evaluate(async () => {
    const count = (sel) => document.querySelectorAll(sel).length;
    const txt = (sel) => (document.querySelector(sel)?.textContent || "").trim().slice(0, 160);
    let storageLen = 0;
    let storageKeys = "";
    try {
      const all = await chrome.storage.local.get(null);
      storageKeys = Object.keys(all).sort().join(",");
      storageLen = JSON.stringify(all).length;
    } catch {
      storageKeys = "<unavailable>";
    }
    return {
      url: location.href,
      bodyLen: document.body.innerText.replace(/\s+/g, " ").trim().length,
      packs: count(".pack-item"),
      styles: count(".style-card"),
      steps: count(".step-item, .step-row, [data-step-index], .step-card"),
      rows: count("tbody tr"),
      dialogs: (window.__dialogs || []).length,
      lastDialog: (window.__dialogs || []).slice(-1)[0]?.msg?.slice(0, 80) || "",
      status: [txt("#status"), txt("#statusBar"), txt("#save-status"), txt("#toast"), txt("#style-status")].join("|"),
      storageLen,
      storageKeys,
      hiddenPanels: [...document.querySelectorAll("[hidden]")].length,
      // 输入类控件的当前值：不记这个，「敲了字但页面别处没变」会被误判成「点了没反应」
      formDigest: [...document.querySelectorAll("input, textarea, select")]
        .map((n) => `${n.id || n.name || n.type}=${String(n.value ?? "").slice(0, 24)}`)
        .join("|")
        .slice(0, 4000),
      jsonVisible: (() => {
        const t = document.getElementById("workflowJson");
        return t ? getComputedStyle(t).display !== "none" : null;
      })(),
      checkedCount: count("input:checked"),
      // 消息层：见 preparePage 里的说明。`msgLast` 让「发了哪个消息」可读，
      // `msgSeq` 让「有没有新增」可比。
      msgSeq: (window.__msgs || []).length,
      msgLast: (window.__msgs || []).slice(-1)[0] || "",
      msgPatch: window.__msgPatch || "none",
      // DOM 变更计数：见 preparePage 里的 MutationObserver 说明
      mut: window.__mut ?? -1,
      /*
       * `mutWhat` **读一次就清空**，是「上次读取以来」的窗口。
       *
       * 原来它只增不减、满 8 条就 break —— 通道活着的时候这个设计立刻露馅：
       * 页面解析本身就产生 7~8 条变更，窗口在 `goto` 阶段就被占满，
       * 之后无论点哪个按钮，报告里显示的永远是 `dom:#document` / `dom:html`
       * 这些**解析期**的目标，看不出这个动作动了什么。
       * 通道死着的时候没人发现，因为那个字段从来没被读到过（见文件头的说明）。
       */
      mutWhat: (() => {
        const s = (window.__mutWhat || []).join(",");
        window.__mutWhat = [];
        return s;
      })(),
      // 通道不可用的**原因**。不带这个字段的话，报告里只有一句
      // 「DOM 变更 = -1」，看的人不知道是装早了、被禁了，还是代码又被改回去了。
      /*
       * 这里**故意不**读 `window.__ppLoginState`。
       *
       * 2026-11-30 第一版在这里加过 `loginState` 字段，还写了一段「这样登录态变化
       * 会以『变化：登录态』出现在证据行里」。两处都错：
       *
       * ① `__ppLoginState` 是 `defineProperty` 上去的**函数**，写成
       *    `window.__ppLoginState || null` 拿到的是函数对象，Playwright 序列化时
       *    静默丢成 `undefined` ⇒ 字段恒同、零信息量（台账 N264）；
       * ② 就算改成调用，走查的采样窗口是点击后 **150ms**，而 popup 的自动重探在
       *    **2.5s** 之后 —— 结构上不可能在同一次采样里看到登录态变化。
       *    实测：改对之后重跑一轮 popup，159 条证据行里「登录态」一次没出现。
       *
       * ⇒ 登录态的真实消费者是 `login-assist-probe.mjs`（真机 7 断言，含
       *    「快照随点击变化」；它自己等 2.5s 再读）。留一个永远不变、永远不进 diff
       *    的字段不是「覆盖」，是噪音，会让人以为走查在看登录态。所以撤掉。
       */
      mutErr: window.__mutErr || "",
    };
  });
}

const diffSnap = (a, b) =>
  Object.keys(a).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));

/** 快照字段 → 人话。审计报告是给人看的，`bodyLen` 这种名字只对写脚本的人有意义。 */
const SNAP_LABEL = {
  url: "URL",
  bodyLen: "页面文本长度",
  packs: "Pack 卡片数",
  styles: "风格卡数",
  steps: "步骤行数",
  rows: "表格行数",
  dialogs: "弹窗记录",
  lastDialog: "最后弹窗",
  status: "状态文案",
  storageLen: "storage 体积",
  storageKeys: "storage 键",
  hiddenPanels: "隐藏面板数",
  formDigest: "表单值",
  jsonVisible: "JSON 视图",
  checkedCount: "勾选数",
  msgSeq: "后台消息",
  msgLast: "最后消息",
  msgPatch: "消息钩子",
  mut: "DOM 变更",
  mutWhat: "变更目标",
  mutErr: "变更通道故障",
  req: "网络请求",
};

/**
 * 「副作用天生难观察」的元素 —— 把**为什么只看到这一个信号**写进结论里。
 *
 * 不加这段说明的话，`actual` 只剩一句「发出 7→9 个网络请求」，读的人无从判断
 * 这是「探针漏掉了界面反馈」还是「界面上本来就没什么可看」。两件事的处置完全
 * 不同：前者该改探针，后者该改产品（给状态一个最短可见时长）。
 *
 * 键取自元素名的头一个来源（`id → data-testid → label → 文本 → 选择器`），
 * 所以改 id 会让这条说明**静默失效** —— 但那时基线里会出现「消失 + 新增」，
 * 有人会去看一眼，不算无声无息。
 */
const OPAQUE_EFFECT_NOTE = {
  advRefreshBtn:
    "注：这是**幂等重检测**，唯一的用户可见反馈是状态栏在「未知 → 检测中… → 未知」之间闪一下；" +
    "目标地址不通时实测全程 <5ms（30 次 ×5ms 采样只看到两端），探针点击后 150ms 才采样，抓不到中间态。" +
    "所以以出站请求为准 —— 它证明「按钮确实让后端重算了一遍」，但**不证明**「用户真能看见检测中」；" +
    "后者要给状态加最短可见时长（改产品），不是改探针。",
};

const shot = async (page, name) => {
  const p = `${String(++shotSeq).padStart(2, "0")}-${name}.png`;
  await page.screenshot({ path: `${SHOTS}${p}` }).catch(() => {});
  return p;
};

/* ───────── 状态机：每个页面「怎么走到某个状态」 ─────────
 * `seed` 是**数据维度**的状态：同一页面在「无重复 Pack」和「有重复 Pack」下
 * 出现的是不同的控件集合。把它当成状态的另一半，才能做到「一次只变一个变量」——
 * 否则 `settings/初始` 会莫名其妙多出「确认清理」按钮，截图和断言都对不上。
 */
const STATES = {
  popup: [
    { name: "popup/初始", reach: async () => {} },
    {
      name: "popup/已选Pack",
      expect: "#run-pack-btn",
      reach: async (p) => {
        await p.locator('.pack-item[data-id="ai-collab-intro"]').click({ timeout: 2500 }).catch(() => {});
        await p.waitForTimeout(500);
      },
    },
    {
      name: "popup/多平台展开",
      expect: "#execute-multi-platform-btn",
      reach: async (p) => {
        await p.locator("#multi-platform-toggle").click({ timeout: 2500 }).catch(() => {});
        await p.waitForTimeout(400);
      },
    },
    {
      name: "popup/Studio展开",
      expect: "#generate-studio-btn",
      reach: async (p) => {
        await p.locator("#studio-toggle").click({ timeout: 2500 }).catch(() => {});
        await p.waitForTimeout(400);
      },
    },
    {
      /*
       * 「已勾选」界面态 —— 2026-11-26 新增（台账 N205）。
       *
       * 加它的原因不是「多覆盖一个勾选框」，而是原文的判据有**结构性盲区**：
       * 每个元素跑之前都把页面重置回基线态（Studio 展开但**未勾选**），
       * 而 `updateGenerateBtnState()` 在未勾选时把生成按钮设成 disabled，
       * 于是 `#generate-studio-btn` 在每次枚举里都以「disabled ⇒ warn，未点击」
       * 结案 —— **这个按钮从来没有被真点过**。而它恰恰就是假成功的那个入口。
       *
       * 补法与当初补 `packEditor/编辑已有` 抓出 N201 是同一手法：
       * 把「前置条件满足」做成一个独立状态，让被判元素在这一态里真的可点。
       *
       * `expect` 挂在 `#generate-studio-btn:not([disabled])` 上：如果哪天有人
       * 改成永久禁用（比如「为诚实起见直接禁掉」），这一态会先变红，
       * 提醒「你顺手把可点性也拿掉了」。
       */
      name: "popup/Studio已勾选",
      expect: "#generate-studio-btn:not([disabled])",
      reach: async (p) => {
        await p.locator("#studio-toggle").click({ timeout: 2500 }).catch(() => {});
        await p.waitForTimeout(300);
        await p.locator("#studio-audio").click({ timeout: 2500 }).catch(() => {});
        await p.waitForTimeout(300);
      },
    },
    {
      /*
       * 「Studio 有产物」界面态 —— 2026-11-26 新增（台账 N206 #3）。
       *
       * `popup/Studio已勾选` 只解决「按钮可点」，点下去仍然走不到产物列表：
       * `generateStudioArtifacts()` 先 `resolveNotebookContext()` 读当前标签页 URL，
       * 而走查里 popup 自己就是当前标签页（`chrome-extension://.../popup.html`）
       * ⇒ 永远解析不出笔记本 ⇒ 早退成「无法生成：…」。
       * 于是 `#studio-status` 的 `.artifact-item` **在真机状态里一次也没渲染过**，
       * 而它正是 N205「绿勾但零产物」那个 bug 的现场。
       *
       * 桩两件、不桩第三件：URL（本机没有真的 NotebookLM 标签页）、
       * GENERATE_STUDIO_ARTIFACTS 回执（真跑 2~4 分钟且消耗配额）；
       * `displayStudioStatus()` 本身**不桩** —— 三态判色、`^https?://` 白名单、
       * 失败时把 error 写出来，这些全走生产分支，正是要测的东西。
       *
       * 回执特意给三条不同形态，一处渲染就能同时验到三分支：
       *   - audio：`success:true` + 合法 https 链接 → 绿 ✓ + 可点「下载」
       *   - video：`mode:'pending'` → 黄 ! + 「生成完成后可下载」
       *   - slides：`success:false` → 红 ✗ + 把 error 原文带出来
       */
      name: "popup/Studio有产物",
      expect: "#studio-status .artifact-item",
      reach: async (p) => {
        await p.locator("#studio-toggle").click({ timeout: 2500 }).catch(() => {});
        await p.waitForTimeout(300);
        await p.locator("#studio-audio").click({ timeout: 2500 }).catch(() => {});
        await p.waitForTimeout(200);
        await p.evaluate(() => {
          window.__stubTabUrl = "https://notebooklm.google.com/notebook/aaaaaaaa-1111-2222-3333-444444444444";
          window.__stubStudio = {
            success: true,
            artifacts: [
              {
                content_type: "audio",
                success: true,
                mode: "real",
                download_url: "https://example.invalid/stub-audio.m4a",
              },
              {
                content_type: "video",
                success: false,
                mode: "pending",
                download_url: "https://example.invalid/stub-video.mp4",
              },
              {
                content_type: "slides",
                success: false,
                mode: "unavailable",
                error: "NotebookLM 侧生成失败：quota exhausted",
              },
            ],
          };
        });
        await p.locator("#generate-studio-btn").click({ timeout: 2500 }).catch(() => {});
        await p.waitForTimeout(900);
      },
    },
    {
      /*
       * 「登录辅助展开」界面态 —— 2026-11-29 新增。
       *
       * 加它的原因与 `popup/Studio已勾选` 完全同类：**判据有结构性盲区**。
       *
       * 登录辅助面板默认收起（`#login-assist-body[hidden]`）。走查每个元素跑之前
       * 都把页面重置回基线态，而基线态里这个面板是**关着**的 —— 于是
       * `#login-assist-options` 里的两行（duck / gemini 的徽标 + 「打开」按钮）
       * 和 `#login-assist-status` 从来没进过元素清单。实测 2026-11-29：
       * 首轮 `--page=popup` 的 8 条新增全是 `login-assist-toggle`，
       * 面板里**一个元素都没有** —— 4 行零覆盖，而它们正是「真人在这里点、在这里登录」
       * 的那 4 个控件。
       *
       * `expect` 挂在 `#login-assist-options .platform-row` 上：如果哪天面板改成
       * 「没检测到登录态就整块不渲染」，这一态会先红，提醒「入口没了」，
       * 而不是静默退化成「这一态少了一堆元素」。
       *
       * 这一态里的「打开」按钮会被**真点**（走 `OPEN_LOGIN_TAB` →
       * `chrome.tabs.create`），新标签页随即被出网闸 abort 掉，
       * 判定依赖的是「新开 1 个标签页 / 发了 1 条消息」这类信号，不需要真连上网。
       */
      name: "popup/登录辅助展开",
      expect: "#login-assist-options .platform-row",
      reach: async (p) => {
        await p.locator("#login-assist-toggle").click({ timeout: 2500 }).catch(() => {});
        // 源行由 SOURCE_LIST 异步渲染；固定 sleep 会在后台冷启动时先于回执采样
        // （真机 2026-12-01：1.4s 采样时 0 行，2.3s 时 2 行）。等目标出现。
        await p
          .locator("#login-assist-options .platform-row")
          .first()
          .waitFor({ state: "attached", timeout: 4000 })
          .catch(() => {});
        await p.waitForTimeout(200);
      },
    },
    {
      /*
       * N262 同类：服务源的编辑区默认 hidden，「删除 / 重新登录」只在点「编辑」
       * 之后才进 DOM 可见集合。若只靠上面的展开态，这两个按钮又是一条都没测过。
       * expect 挂在 [data-testid^="source-edit-"] 上 —— 编辑区不渲染就先红。
       */
      name: "popup/服务源编辑展开",
      expect: '[data-testid^="source-edit-"] button',
      reach: async (p) => {
        await p.locator("#login-assist-toggle").click({ timeout: 2500 }).catch(() => {});
        await p
          .locator("#login-assist-options .platform-row")
          .first()
          .waitFor({ state: "attached", timeout: 4000 })
          .catch(() => {});
        await p.locator("#login-assist-options .source-edit").first().click({ timeout: 2500 }).catch(() => {});
        await p.locator('[data-testid^="source-edit-"] button').first().waitFor({ state: "visible", timeout: 2500 }).catch(() => {});
        await p.waitForTimeout(200);
      },
    },
    {
      /*
       * 新增源表单同样默认 hidden。这里只展开、只填 URL —— 不点「测试」（会开
       * 标签页）、也不点「保存」（会写注册表），所以走查不会污染后续状态。
       */
      name: "popup/新增源表单",
      expect: "#source-form #source-url",
      reach: async (p) => {
        await p.locator("#login-assist-toggle").click({ timeout: 2500 }).catch(() => {});
        await p.locator("#source-add-btn").waitFor({ state: "visible", timeout: 4000 }).catch(() => {});
        await p.locator("#source-add-btn").click({ timeout: 2500 }).catch(() => {});
        await p.locator("#source-url").waitFor({ state: "visible", timeout: 2500 }).catch(() => {});
        await p.waitForTimeout(200);
      },
    },
    {
      name: "popup/已选Pack+双面板",
      expect: "#run-pack-btn",
      reach: async (p) => {
        await p.locator('.pack-item[data-id="ai-collab-intro"]').click({ timeout: 2500 }).catch(() => {});
        await p.waitForTimeout(300);
        await p.locator("#multi-platform-toggle").click({ timeout: 2500 }).catch(() => {});
        await p.locator("#studio-toggle").click({ timeout: 2500 }).catch(() => {});
        await p.waitForTimeout(400);
      },
    },
    {
      /*
       * 「有产出」界面态 —— 2026-11-25 之前这里是显式边界，理由是「只能伪造 DOM，
       * 而伪造 DOM 会让 lastOutputs 保持 null，点导出 JSON 测到的是另一条分支」。
       * 那个理由**成立**，但它的前提错了一半：还有第三条路 —— 短路 EXECUTE_PACK
       * 的**回执**（见 preparePage 里的 `__stubExecute`）。渲染、`lastOutputs`、
       * `lastOutputMeta`、复制/导出按钮全部走生产分支，唯一假的是「AI 站点那一段」，
       * 而它本来就不在 UI 走查的范围内（真跑要登录 + 几十秒，门禁不该依赖它）。
       *
       * `expect` 挂在 `details.output-item` 上：产出块没渲染出来就判 gap，
       * 而不是退化成「这一态少了一堆元素」那种更难读的形态。
       */
      name: "popup/有产出",
      expect: "#pack-output-fields details.output-item",
      reach: async (p) => {
        await p.locator('.pack-item[data-id="ai-collab-intro"]').click({ timeout: 2500 }).catch(() => {});
        await p.waitForTimeout(400);
        // 必填留空会被 N3 拦下（那是正确行为），所以真填
        await p
          .locator('#pack-input-fields input[data-field="topic"]')
          .fill("AI 协作系统", { timeout: 2000 })
          .catch(() => {});
        await p
          .locator('#pack-input-fields input[data-field="key_features"]')
          .fill("多引擎调度, 治理层", { timeout: 2000 })
          .catch(() => {});
        // 桩回执的字段名照 `packs/templates/ai_collab_intro.json` 的 output_field，
        // 这样 `pack-field-labels.js` 的中文名映射也被真验到
        await p.evaluate(() => {
          window.__stubExecute = {
            success: true,
            result: {
              output: {
                collected_inputs: "主题：AI 协作系统；关键特性：多引擎调度, 治理层",
                analysis_result: "要点：三层结构（KB / ComfyUI / 排版）+ 一层治理。",
                intro_copy:
                  "AI 协作系统把「想清楚」「画出来」「排好版」拆成三段流水线，" +
                  "中间由一层治理把住放行条件 —— 每一段都能单独替换，整条链却能复现。",
                validation_result: "校验通过：无事实断言，长度在目标区间内。",
              },
              steps: [],
            },
          };
        });
        await p.locator("#run-pack-btn").click({ timeout: 2500 }).catch(() => {});
        await p.waitForTimeout(800);
      },
    },
  ],
  settings: [
    { name: "settings/初始", reach: async () => {} },
    {
      name: "settings/清空历史已武装",
      expect: "#cancel-clear-history-btn:not([hidden])",
      reach: async (p) => {
        await p.locator("#clear-history-btn").click({ timeout: 2500 }).catch(() => {});
        await p.waitForTimeout(400);
      },
    },
    {
      name: "settings/去重已武装",
      seed: "dup",
      expect: "#cancel-cleanup-btn:not([hidden])",
      reach: async (p) => {
        await p.locator("#cleanup-duplicates-btn").click({ timeout: 2500 }).catch(() => {});
        await p.waitForTimeout(400);
      },
    },
  ],
  packEditor: [
    { name: "packEditor/列表", reach: async () => {} },
    {
      name: "packEditor/新建表单",
      // `:not([disabled])` 是必须的，不是装饰：编辑态与新建态都能让 `#packId` 可见，
      // 若 expect 只写 `#packId`，reach 点错（点了「编辑」）也会被当成「新建态达成」，
      // 两个状态就会测成同一个东西。ID 框可改 = 新建，锁定 = 编辑，这是它们唯一
      // 稳定互斥的机械标记（openEditor 里 `packIdInput.disabled = true` 那一行）。
      expect: "#packId:not([disabled])",
      reach: async (p) => {
        await p.locator("#newPackBtn").click({ timeout: 2500 }).catch(() => {});
        await p.waitForTimeout(500);
      },
    },
    {
      // 「编辑已有 Pack」这条分支此前**从未被遍历过**：4 个状态全是新建。
      // 它和一键新建不一样的地方在于 ID 被锁定、删除按钮冒出来、表单被真实数据填充，
      // 而「填进去的值对不对」正是 populateForm 最容易出错的地方。
      name: "packEditor/编辑已有",
      expect: "#packId[disabled]",
      reach: async (p) => {
        await p.locator(".edit-btn").first().click({ timeout: 2500 }).catch(() => {});
        await p.waitForTimeout(500);
      },
    },
    {
      name: "packEditor/新建+加步骤",
      expect: ".step-item, .step-row, [data-step-index], .step-card",
      reach: async (p) => {
        await p.locator("#newPackBtn").click({ timeout: 2500 }).catch(() => {});
        await p.waitForTimeout(400);
        await p.locator("#addStepBtn").click({ timeout: 2500 }).catch(() => {});
        await p.waitForTimeout(500);
      },
    },
    {
      name: "packEditor/新建+JSON视图",
      expect: "#workflowJson:visible",
      reach: async (p) => {
        await p.locator("#newPackBtn").click({ timeout: 2500 }).catch(() => {});
        await p.waitForTimeout(300);
        await p.locator("#showJsonToggle").check({ force: true, timeout: 2500 }).catch(() => {});
        await p.waitForTimeout(400);
      },
    },
  ],
  styleEditor: [
    { name: "styleEditor/列表", reach: async () => {} },
    {
      name: "styleEditor/新建表单",
      expect: "#styleName",
      reach: async (p) => {
        await p.locator("#createBtn").click({ timeout: 2500 }).catch(() => {});
        await p.waitForTimeout(500);
      },
    },
    {
      // 「编辑自定义风格」：删除按钮可见是它与新建态的唯一稳定区别
      // （openEditor 里 `deleteBtn.style.display = 'inline-block'`）。
      name: "styleEditor/编辑自定义",
      expect: "#deleteBtn:visible",
      reach: async (p) => {
        await p.locator('.style-card[data-name="warm"] .style-card-open').click({ timeout: 2500 }).catch(() => {});
        await p.waitForTimeout(500);
      },
    },
    {
      // 「查看预设风格」：整段 `if (style.is_preset)` 分支此前没有任何测试走过 ——
      // 6 个字段全部 disabled、保存禁用、删除按钮隐藏、标题变「查看风格」。
      // 这是四页里逻辑密度最高、却最没被验证的一段。
      // 判据用 `#styleName[disabled]`：只有预设分支会把字段锁上。
      name: "styleEditor/查看预设",
      expect: "#styleName[disabled]",
      reach: async (p) => {
        await p.locator('.style-card[data-name="concise"] .style-card-open').click({ timeout: 2500 }).catch(() => {});
        await p.waitForTimeout(500);
      },
    },
  ],
};

const PAGE_FILE = {
  popup: "popup.html",
  settings: "settings.html",
  packEditor: "pack-editor.html",
  styleEditor: "style-editor.html",
};

/**
 * 开到某个状态。返回 `{ page, ready }` —— **ready 必须逐次判**。
 *
 * 曾经的坑：只在 probe 页判一次 expect，然后每个元素都假设「状态还在」。
 * 结果是 `cancel-clear-history-btn` 点不动报 3s 超时，看着像按钮有病，
 * 真因是上一个元素（`clear-history-btn` 的第二次点击）**真的把种子历史清空了**，
 * 这一轮 `armClearHistory()` 因为 `total=0` 直接 early-return，取消按钮根本没出现。
 * 把「状态没到」和「点了没反应」记成同一件事，就会去改页面 —— 改错地方。
 */
async function openState(pageKey, state) {
  await reseed(state.seed || "clean");
  const page = await context.newPage();
  await preparePage(page);
  await page.goto(url(PAGE_FILE[pageKey]), { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(700);
  await state.reach(page);
  await page.waitForTimeout(300);

  /*
   * 阳性对照放在**每个状态**里，不是只放一次。
   *
   * 这条通道是 per-document 的：`addInitScript` 每个新文档跑一遍，
   * 所以「某个页面能记账」推不出「所有页面都能」。只在第一个状态验一次，
   * 后面三个页面的通道坏了照样全绿 —— 那正是它坏了一整轮都没人发现的原因。
   */
  const mutProbe = await probeMutationChannel(page);
  if (!mutProbe.ok) {
    mutChannelBroken.push(`${pageKey}/${state.name}: ${mutProbe.err}`);
    console.log(`[mut] ✗ ${pageKey}/${state.name} DOM 变更通道不可用：${mutProbe.err}`);
  }

  const ready = state.expect ? (await page.locator(state.expect).count().catch(() => 0)) > 0 : true;
  return { page, ready };
}

/* ───────── 单元素动作 ───────── */
const SAMPLE_TEXT = "交互测试样本内容";
const SAMPLE_NUM = "45";
/** 模拟「用户挑了一个文件」时喂进去的内容。 */
const TMP_PICK_JSON = "/tmp/interaction-test-pick.json";
writeFileSync(
  TMP_PICK_JSON,
  JSON.stringify({ metadata: { pack_id: "interaction-pick-pack", pack_name: "交互测试导入" }, workflow: { steps: [] } }, null, 1),
);

async function actOn(page, el) {
  const target = page.locator(el.clickSel).first();
  const kind =
    el.tag === "input" && el.type === "checkbox"
      ? "checkbox"
      : el.tag === "input" && el.type === "radio"
        ? "radio"
        : el.tag === "select"
          ? "select"
          : el.tag === "textarea"
            ? "fill"
              : el.tag === "input" && (el.type === "" || el.type === "text" || el.type === "number" || el.type === "search" || el.type === "url")
                ? "fill"
              : el.tag === "input" && el.type === "file"
                ? "file"
                : "click";

  if (el.disabled) {
    // 禁用的按钮不是「点了没反应」，是**本来就不让点**。把页面自己给出的理由抄下来
    // （N120 特意写了可见的 `.action-hint` 解释按钮为什么灰着），
    // 否则报告里只剩「disabled」三个字，看的人不知道这是设计还是 bug。
    const why = await page
      .evaluate((sel) => {
        const n = document.querySelector(sel);
        if (!n) return "";
        const out = [];
        const desc = n.getAttribute("aria-describedby");
        if (desc) {
          for (const id of desc.split(/\s+/)) {
            const h = document.getElementById(id);
            if (h?.textContent?.trim()) out.push(h.textContent.trim());
          }
        }
        if (n.getAttribute("title")) out.push(n.getAttribute("title"));
        const sec = n.closest("section");
        if (sec) {
          for (const h of sec.querySelectorAll(".action-hint")) {
            if (h.textContent.trim()) out.push(h.textContent.trim());
          }
        }
        return out.join(" / ").replace(/\s+/g, " ").slice(0, 140);
      }, el.sel)
      .catch(() => "");
    return { kind, note: `disabled（未点击）${why ? `：${why}` : ""}`, skipped: true };
  }

  switch (kind) {
    case "checkbox":
    case "radio": {
      await target.click({ timeout: 3000 });
      await page.waitForTimeout(250);
      return { kind, note: `点击后 checked=${await page.locator(el.sel).first().isChecked().catch(() => "?")}` };
    }
    case "fill": {
      const value =
        el.type === "number"
          ? SAMPLE_NUM
          : el.tag === "textarea"
            ? `${SAMPLE_TEXT}\n第二行`
            : el.id === "packId"
              ? "interaction-test-pack"
              : SAMPLE_TEXT;
      await target.click({ timeout: 3000 }).catch(() => {});
      await target.fill(value, { timeout: 3000 });
      await page.waitForTimeout(200);
      return { kind, note: `填入「${value.replace(/\n/g, "⏎")}」` };
    }
    case "select": {
      // ⚠️ 不能写死「切到 index 1」。
      // 实测 2026-11-25：pack-editor 步骤的「类型」下拉，第 1 项与第 2 项的 value
      // 是同一个（不同文案、同语义），`selectOption({index:1})` 之后值没变 ⇒
      // 判成「点了没反应」。真正的「模拟真人」是**挑一个与当前不同的值**。
      const loc = page.locator(el.sel).first();
      const cur = await loc.inputValue().catch(() => null);
      const opts = await loc
        .locator("option")
        .evaluateAll((ns) => ns.map((n) => ({ v: n.value, t: n.textContent.trim(), disabled: n.disabled })));
      const pick = opts.find((o) => o.v !== cur && !o.disabled);
      if (!pick) return { kind, note: `共 ${opts.length} 个选项，但没有一个与当前值（${cur}）不同` };
      await loc.selectOption(pick.v, { timeout: 3000 });
      await page.waitForTimeout(200);
      return { kind, note: `从「${cur}」切到「${pick.t}」` };
    }
    case "file": {
      const tmp = "/tmp/interaction-test-import.json";
      writeFileSync(tmp, JSON.stringify({ metadata: { pack_id: "interaction-test-pack" }, workflow: { steps: [] } }, null, 1));
      await page.locator(el.sel).first().setInputFiles(tmp, { timeout: 3000 });
      await page.waitForTimeout(400);
      return { kind, note: "选择了一个临时 JSON 文件" };
    }
    default: {
      await target.click({ timeout: 3000 });
      await page.waitForTimeout(500);
      return { kind, note: "" };
    }
  }
}

/**
 * 关页面，但**不许它无限等**。
 *
 * 只加了一个上限，不是特效药。诚实的记录：那 2 分钟的 30s×4 是
 * `selfChanged` 的 `locator.evaluate()` 在等一个**已经被导航换掉**的元素，
 * 不是 `close()` 的锅（隔离实测 `close()` 只要 31ms，第一次修错了对象）。
 * 保留它是因为清理路径里既有自己开的页、也有外站新开的页，
 * 任何一页卡住都会把整轮时间拖长，而这里没有理由等。
 *
 * 超时后 `close()` 仍在后台继续，页面不会泄漏（下一条的清理还会再兜一次）。
 */
const closeQuietly = async (p) => {
  await Promise.race([p.close().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
};

/* ───────── 跑一个状态里的所有元素 ───────── */
async function runState(pageKey, state) {
  const probe = await openState(pageKey, state);
  const els = await enumerate(probe.page, state.name);
  await shot(probe.page, state.name.replace(/[\/+]/g, "-"));
  // 状态是否真的到达：必须在 close 之前判（关掉的 page 上查不到元素）
  await probe.page.close();
  console.log(
    `\n[state] ${state.name}${state.seed ? `（seed=${state.seed}）` : ""} → ${els.length} 个元素${probe.ready ? "" : "（状态未达成）"}`,
  );
  if (!probe.ready) {
    rec(pageKey, state.name, "(状态切换)", state.expect, "该状态应能到达", "触发后目标元素仍未出现", "warn");
    return;
  }
  if (INVENTORY_ONLY) return;

  for (const el of els) {
    const t0 = Date.now();
    const opened = await openState(pageKey, state);
    const page = opened.page;
    // 分段计时：只有总耗时才看不出「31s 花在哪」——本轮就撞到过
    // `backBtn` 报 31s，而隔离环境里它只要 280ms（click 92 / snapshot 4 / close 31）。
    const tOpen = Date.now() - t0;
    let tAct = 0;
    let verdict = "ok";
    let actual = "";
    // 这一轮的状态没到 ⇒ 不是元素的责任（多半是上一个元素真的改了数据，
    // 而 reseed 之后某些初始化是异步的）。单独记一类，别混进 gap。
    if (!opened.ready) {
      await closeQuietly(page);
      const label = el.id || el.testid || el.label || el.text || el.sel;
      rec(pageKey, state.name, label, `${el.tag}${el.type ? `[${el.type}]` : ""}`, "有可观察副作用", `本轮状态未达成（${state.expect}），未点击`, "warn");
      console.log(`  ! ${label} — 本轮状态未达成，跳过 [${Date.now() - t0}ms]`);
      continue;
    }
    let before = null;
    let alreadyActive = false;
    let tSnap = 0;
    try {
      before = await snap(page);
      // 点击前就已在目标态（已选中的 radio / 已勾上的 checkbox / 已选中的卡片）：
      // 这时候「点了没变化」是**设计如此**，不是缺陷。
      // 实测 2026-11-25：`popup/已选Pack` 里点那张已选中的卡片被判 gap，
      // 而它唯一能做的就是「保持选中」—— 把它当 bug 会把人送去改一个没坏的东西。
      alreadyActive = await page
        .locator(el.sel)
        .first()
        .evaluate((n) => {
          if (n.matches('input[type="radio"], input[type="checkbox"]')) return !!n.checked;
          return !!n.querySelector('input[type="radio"]:checked, input[type="checkbox"]:checked');
        })
        .catch(() => false);
      const pagesBefore = context.pages().length;
      const fcBefore = page.__fcCount;
      const acted = await actOn(page, el);
      tAct = Date.now() - t0;
      // 点击**成功**之后页面被关掉（`backBtn` 走 chrome.tabs.remove 自我关闭），
      // 后面的等待/采样必然抛 Target closed。此前它落进 catch，
      // 被记成「动作抛错：page.waitForTimeout …」（实测 7 条 backBtn 从 ok 掉成 warn）。
      // 这是**观测**失败，不是动作失败 —— 两个 try 分开才对得上。
      let after;
      let pageClosedAfterClick = false;
      try {
        await page.waitForTimeout(150);
        after = await snap(page);
      } catch (e) {
        if (!/Target page|has been closed|Target closed/i.test(String(e))) throw e;
        pageClosedAfterClick = true;
        after = before;
      }
      tSnap = Date.now() - t0;
      const changed = diffSnap(before, after);
      // 页面已经关掉时，后面每一条 `page.evaluate` 都会再抛一次 —— 全部兜住。
      // 用 `|| []` / 0 而不是跳过整段：摘要仍然要写出来，只是内容为空。
      const dialogs = pageClosedAfterClick
        ? []
        : await page.evaluate(() => window.__dialogs || []).catch(() => []);
      const openedTabs = context.pages().length - pagesBefore;
      const openedChooser = page.__fcCount - fcBefore;
      // 元素自身的状态变化（勾选 / 输入）也算副作用，且比整页摘要更直接
      // ⚠️ 这里**不能**用 `page.locator(el.sel).first().evaluate(...)`。
      //  locator 会**等到元素出现**，默认超时 30s —— 而「点了会导航」的按钮
      //  （`backBtn` 走 `chrome.tabs.update` 换掉整个文档）在新页面上根本没有原名元素，
      //  于是每条都白等 30s。实测 2026-11-25：4 个 `backBtn` 吃掉全量 11 分钟里的 2 分钟，
      //  分段计时显示 `收尾=30037ms`，一度以为是 `page.close()` 的锅（它其实只要 31ms）。
      //  改成 `page.evaluate` + `querySelector`：**查到就查，查不到立刻返回 gone**。
      const selfNow = pageClosedAfterClick
        ? "gone"
        : await page
            .evaluate((sel) => {
              const n = document.querySelector(sel);
              if (!n) return "gone";
              return n.type === "checkbox" || n.type === "radio"
                ? String(!!n.checked)
                : String(n.value ?? "");
            }, el.sel)
            .catch(() => "gone");
      const selfPrev = el.checked !== null ? String(el.checked) : String(el.value ?? "");
      // 元素随导航消失不是「没变化」，是「页面整个换了」—— 也算有反应，别记成 gap
      const selfChanged = selfNow === "gone" ? false : selfNow !== selfPrev;
      const selfGone = selfNow === "gone";

      // 「有意义的快照字段变了」——消息/URL/DOM 计数另有专门的表达方式，
      // 混进 `变化：` 里会把「只跳了个转」说成「页面变了」。
      const meaningful = changed.filter(
        (k) => !["msgSeq", "msgLast", "mut", "mutWhat", "mutErr", "url", "req"].includes(k),
      );
      const mutDelta = (after.mut ?? 0) - (before.mut ?? 0);
      const hasSignal =
        meaningful.length > 0 ||
        changed.includes("msgSeq") ||
        selfChanged ||
        selfGone ||
        changed.includes("req") ||
        openedTabs > 0 ||
        openedChooser > 0;

      if (pageClosedAfterClick) {
        // 有明确副作用：关掉了自己所在的页面/标签。对 `backBtn` 这类
        // 「返回」按钮，这正是它的正常行为 —— 记 ok，并写清「不再追」。
        verdict = "ok";
        actual = `${acted.note} · 点击后页面/标签被关闭（动作生效；本探针到此为止）`;
      } else if (acted.skipped) {
        verdict = "warn";
        actual = acted.note;
      } else if (hasSignal) {
        verdict = "ok";
        const parts = [];
        if (meaningful.length) parts.push(`变化：${meaningful.map((k) => SNAP_LABEL[k] || k).join("/")}`);
        // 消息单独说：它是「按钮确实让扩展做了一件事」的直接证据，
        // 也是 refresh 这类**幂等**动作唯一能观察到的副作用。
        if (changed.includes("msgSeq")) {
          const from = before.msgLast || "（无）";
          const to = after.msgLast || "（无）";
          parts.push(`发消息 ${before.msgSeq}→${after.msgSeq}${to !== from ? `（${to}）` : ""}`);
        }
        // 请求是「让后端重算一遍」这类幂等动作**唯一**能被观察到的副作用，
        // 单独说清，别混进「页面文字变了」里。
        if (changed.includes("req")) {
          parts.push(`发出 ${before.req}→${after.req} 个网络请求`);
        }
        if (selfChanged) parts.push("自身状态已变");
        if (selfGone && changed.includes("url")) parts.push("原元素随跳转消失");
        if (openedTabs > 0) parts.push(`新开 ${openedTabs} 个标签页`);
        if (openedChooser > 0) parts.push("弹出文件选择器并选入文件");
        if (!parts.length && changed.includes("url")) parts.push("只发生跳转");
        // 副作用天生难观察的元素：把「为什么只有这一个信号」说清楚，
        // 别让读的人以为探针漏了界面反馈（见 OPAQUE_EFFECT_NOTE 的说明）。
        //
        // ⚠️ 这里**自己**拼元素名，不能复用下面的 `label`：那个 `const` 在这一段
        // 之后才声明，提前访问是 TDZ ReferenceError。它被外侧 catch 接住后写成
        // 「动作抛错：ReferenceError: Cannot access 'label' before initialization」，
        // 把 363 个元素一次全判成 gap —— 实测 2026-11-27 就这么发生过，整轮作废。
        // 宁可重复一行，也不跨作用域借变量。
        const opaqueKey = el.id || el.testid || el.label || el.text || el.sel;
        if (OPAQUE_EFFECT_NOTE[opaqueKey]) parts.push(OPAQUE_EFFECT_NOTE[opaqueKey]);
        actual = `${acted.note} · ${parts.join(" + ")}`;
        if (meaningful.length === 0 && changed.includes("url") && !selfChanged && !changed.includes("msgSeq")) {
          verdict = "warn";
          actual += "（只发生跳转）";
        }
      } else if (dialogs.length) {
        verdict = "warn";
        actual = `${acted.note} · 只弹了 ${dialogs.at(-1).kind}：「${dialogs.at(-1).msg.slice(0, 60)}」`;
      } else if (mutDelta > 0) {
        // DOM 动了但快照里没有一个字段变：多半是加/去 CSS 类、改 aria 属性这类
        // **结构层**响应。它有反应，只是没反映到文字/状态/存储上 —— 值得人看一眼。
        verdict = "warn";
        actual = `${acted.note} · 只有 DOM 结构变更（${mutDelta} 处：${after.mutWhat || "?"}），文字/状态/存储都没变`;
      } else if (alreadyActive) {
        verdict = "warn";
        actual = `${acted.note} · 点击前就已是目标态，这一下是幂等的（没有可变化的东西）`;
      } else {
        // ⚠️ 这里**不能**叫 gap。
        // 五条通道（DOM 变更 / 快照字段 / 后台消息 / 网络请求 / 弹窗与标签页）全静默，
        // 只说明**没有可观察信号**，既证明不了它在工作，也证明不了它坏了。
        // （典型：直接读 storage 再重绘的按钮，数据没变时重绘结果完全相同。）
        // 压成 gap 就是把「不知道」说成「坏了」，与「读不到 ≠ 盘上为空」是同一类错误。
        //
        // 前提是这五条**真的都在工作**：DOM 变更那条曾经一直是死的（观察目标在
        // init script 里还是 null），于是「五条全静默」实际只有四条在测。
        // 现在每个状态都跑一次阳性对照，通道坏了会在 openState 里当场记下来。
        verdict = "blind";
        actual = `${acted.note} · DOM/快照/消息/请求/弹窗/标签页全无变化 —— 无信号，判不了`;
      }
    } catch (err) {
      const msg = String(err).split("\n")[0].slice(0, 160);
      if (el.inClosedDetails) {
        // 结构上「要先展开才能点」。这是设计，不是坏 —— 归 warn 并说清，
        // 别让它冒充 gap（gap 的定义是「有明确的负面证据」）。
        verdict = "warn";
        actual = `在默认收起的 <details> 里，展开后才可点（${msg}）`;
      } else {
        verdict = /closed|Target page/i.test(msg) ? "warn" : "gap";
        actual = `动作抛错：${msg}`;
      }
    } finally {
      await closeQuietly(page);
      // 点「打开风格编辑器 / 打开 Pack 编辑器 / 打开平台」会 chrome.tabs.create 新标签，
      // 不清理就会越积越多（实测：settings 页跑到 7 分钟还没完，全是游离页在抢资源）。
      // ⚠️ 必须放过常驻的 seeder —— 它也是 context.pages() 里的一员，
      // 按索引 slice(1) 清理会把它当游离页关掉，之后每次 reseed 都报 Target closed。
      for (const extra of context.pages()) {
        if (extra === seeder || extra === page || extra.isClosed()) continue;
        await closeQuietly(extra);
      }
    }

    const label = el.id || el.testid || el.label || el.text || el.sel;
    const ms = Date.now() - t0;
    const mark = verdict === "ok" ? "✓" : verdict === "warn" ? "!" : verdict === "blind" ? "?" : "✗";
    console.log(`  ${mark} ${label} — ${actual.slice(0, 90)} [${ms}ms]`);
    if (ms > 5000) {
      // 超过 5s 就把钱花在哪说清楚，否则「某个元素慢」永远只是一句抱怨
      console.log(
        `     ⏱ 开页=${tOpen}ms 动作=${tAct ? tAct - tOpen : "?"}ms 快照=${tSnap ? tSnap - tAct : "?"}ms 收尾=${tSnap ? ms - tSnap : "?"}ms`,
      );
    }
    rec(pageKey, state.name, label, `${el.tag}${el.type ? `[${el.type}]` : ""}`, "有可观察副作用", actual, verdict);
  }
}

/* ───────── 主流程 ───────── */
const pageKeys = ONLY_PAGE ? [ONLY_PAGE] : Object.keys(STATES);
for (const key of pageKeys) {
  for (const state of STATES[key]) await runState(key, state);
}

/**
 * 明确「测不到」的地方 —— 报告里必须写出来，否则「没找到问题」会被读成「没有问题」。
 */
const BOUNDARIES = [
  {
    area: "popup / 产出面板的**内容真实性**",
    why:
      "面板本身已覆盖（`popup/有产出`，回执由 `__stubExecute` 短路，渲染走生产分支）。" +
      "但产出文字是桩造的，不是真的 AI 回包。",
    detail:
      "本测试能验「渲染顺序 / 折叠态 / 中文名 / 复制与导出按钮的可用性 / 400×600 下的排版」，" +
      "验不了「真回包的字段集与 manifest 一致」「产出文字确实是模型输出」。后者要有真实登录态，属 e2e。",
  },
  {
    area: "所有 true 破坏性动作的**后果**",
    why: "清空历史 / 清理重复允许真的执行（那才是它的真实行为），但跑完立刻 reseed 复位。",
    detail: "因此这里验证的是「点了会不会真的删」，不验证「删完 storage 是否长期一致」（那属 SW 单测与 e2e）。",
  },
  {
    area: "输入框的**校验**与提交结果",
    why: "只填一段固定样本，不针对每个字段设计非法值。",
    detail: "字段级校验属单测；这里只回答「这个框能不能输入、输完页面有没有反应」。",
  },
];

/* ───────── 跨轮基线对比 ─────────
 *
 * 门禁要回答的不是「这轮绿不绿」，而是「**跟上一轮比，有没有变差**」。
 * 只看绝对结论的话，`blind` 会永远 blind（比如 `refreshBtn` 本来就是幂等），
 * 而真出问题时也只多一条看不出来的 blind —— 没人会去逐条比对两份 224 行的 JSON。
 *
 * 判据只用两件事：**元素键**（state + 元素名）与**四态等级**。
 * 等级序 ok < warn < blind < gap：
 * - `warn` 是「有反应但值得看一眼」，`blind` 是「根本没信号」—— 后者更该被看见；
 * - `gap` 只留给明确负面证据，最重。
 *
 * ⚠️ 元素键用的是「元素名」（id / data-testid / label / 文本 / 选择器 依次取第一个）。
 * 所以**改了选择器路径或改了文案都会显示成「消失 + 新增」** —— 这不是 bug，
 * 而是「需要人看一眼」的诚实表达：结构变了就该有人确认，不该静默算作历史记录。
 * 确认无误后 `--update-baseline` 收编。
 */
const BASELINE_PATH = `${OUT_DIR}baseline.json`;
const UPDATE_BASELINE = ARGS.includes("--update-baseline");
const GATE_MODE = ARGS.includes("--gate");
let baseline = null;
try {
  baseline = JSON.parse(readFileSync(BASELINE_PATH, "utf-8"));
  // 基线里如果残留 `state === "-"` 的下载事件记录，两边口径就不一致：
  // 本条跑完只记 N 条、基线里留着 M 条 ⇒ 会被判成「消失 M-N 项」。
  // 事件本来就不该进基线（条数取决于这轮点了几个导出），读进来先剔掉。
  if (Array.isArray(baseline?.items)) baseline.items = baseline.items.filter((r) => r.state !== "-");
} catch {
  baseline = null; // 首轮没有基线不算错，但门禁会因此拦下（见 gateViolations）
}
// 单页跑（--page=X）时只比这一页的状态：否则其余 12 个状态全会显示成「消失」
const runStates = new Set(Object.keys(inventory));
// `state === "-"` 的是**事件**（下载触发），不是页面元素：每次导出都记一条，
// 条数随本轮点了几个导出而变，放进基线只会制造「新增 10 · 消失 0」这种噪音
const curItems = results
  .filter((r) => r.state !== "-")
  .map((r) => ({ state: r.state, el: r.el, verdict: r.verdict }));
const baselineDiff = diffBaseline(baseline, curItems, runStates);
const { added = [], gone = [], worse = [], better = [] } = baselineDiff || {};

if (baseline) {
  console.log(
    `\n[diff] 对比基线 ${baseline.at || "（无时间戳）"}：新增 ${added.length} · 消失 ${gone.length} · 变差 ${worse.length} · 变好 ${better.length}`,
  );
  for (const r of worse) console.log(`   ↓ ${r.state} :: ${r.el} — ${r.was} → ${r.verdict}`);
  for (const r of better) console.log(`   ↑ ${r.state} :: ${r.el} — ${r.was} → ${r.verdict}`);
  for (const r of gone) console.log(`   − ${r.state} :: ${r.el}（基线有，这轮没测到）`);
  for (const r of added) console.log(`   + ${r.state} :: ${r.el} — ${r.verdict}`);
} else {
  console.log("\n[diff] 没有基线（首轮）。确认这轮结论后可 `--update-baseline` 收编。");
}

if (UPDATE_BASELINE) {
  // 审批痕迹：`--gate` 判「有没有变差」，但变差**也可以被收编** ——
  // 跑一次 `--update-baseline` 就把更差的现状变成「新的正常」。
  // 没痕迹的话，下一个人打开 baseline.json 只看到一堆 blind，
  // 既不知道谁接受的、也不知道为什么。所以放宽必须带理由（见 interaction-baseline.mjs）。
  const whoami = (() => {
    try {
      return execFileSync("git", ["config", "user.name"], { encoding: "utf-8" }).trim();
    } catch {
      return null;
    }
  })();
  const gitHead = (() => {
    try {
      return execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf-8" }).trim();
    } catch {
      return null;
    }
  })();

  const plan = planBaselineUpdate({
    current: curItems,
    previous: baseline,
    diff: baselineDiff,
    request: {
      reason: argValue("reason"),
      by: argValue("by") || whoami || "unknown",
      gitHead,
      pageArg: ONLY_PAGE,
      runStates,
    },
  });

  if (!plan.ok) {
    // 不许「先收编再补理由」：拒绝时**一个字节都不写**，否则闸口形同虚设
    console.log(`\n[baseline] 拒绝收编：${plan.error}`);
    await context.close();
    process.exit(1);
  }

  writeFileSync(BASELINE_PATH, JSON.stringify(plan.baseline, null, 1));
  console.log(`\n[baseline] 已收编：${BASELINE_PATH}（${plan.baseline.items.length} 条元素记录）`);
  for (const line of describeBaselineMeta(plan.baseline.meta)) console.log(line);
}

const totalEls = Object.values(inventory).reduce((n, v) => n + v.length, 0);
const uniqSels = new Set(Object.values(inventory).flat().map((e) => e.sel));

const byVerdict = results.reduce((acc, r) => {
  acc[r.verdict] = (acc[r.verdict] || 0) + 1;
  return acc;
}, {});

writeFileSync(
  `${OUT_DIR}inventory.json`,
  JSON.stringify(
    { at: new Date().toISOString(), states: Object.keys(inventory).length, totalElements: totalEls, uniqueSelectors: uniqSels.size, inventory },
    null,
    1,
  ),
);
// `--inventory` 不写 result.json。
// 否则「只枚举」这一跑会把上一轮真跑出来的 result.json 覆盖成 `results: []` ——
// 一次只读操作顺手毁掉唯一的证据文件，而且没人会立刻发现（它照样生成成功）。
if (!INVENTORY_ONLY) {
  /*
   * 序号（`sourceDigest`）—— 台账 N198「什么时候跑」的机制化部分。
   *
   * `baseline.json` 里的 `meta.git_head` 看着像现成的印章，但它必然误报：走查通常在
   * **提交之前**跑（先验再提交），于是它记的是上一个 commit，而被测的是尚未提交的源码
   * （2026-11-26 当场发生过：`meta.git_head = 4757f5c`，实际测的是它之后的改动）。
   *
   * 所以印章盖在源码内容上，见 interaction-stamp.mjs 的模块注释。
   * 每次运行都写（不只 `--update-baseline` 时写）：判断「这笔源码被覆盖过没有」
   * 要用**最后一次运行**，而不是最后一次收编。
   */
  writeFileSync(
    `${OUT_DIR}result.json`,
    JSON.stringify(
      {
        at: new Date().toISOString(),
        pageArg: ONLY_PAGE,
        sourceDigest: {
          ...computeSourceDigest(new URL("../../", import.meta.url).pathname),
          at: new Date().toISOString(),
        },
        totalElements: totalEls,
        uniqueSelectors: uniqSels.size,
        byVerdict,
        consoleErrors,
        // 分栏存放，不合并：合并会让「预期 190 / 真 0」和「预期 0 / 真 190」
        // 变成同一个数字，下一个读证据的人无从分辨。
        consoleErrorsExpected: expectedConsoleErrors,
        mutChannel: { probeFailures: mutChannelBroken, expectedConsoleFailuresDeclared: EXPECTED_RESOURCE_FAILURES.length },
        outboundAttempts,
        boundaries: BOUNDARIES,
        baselineDiff,
        results,
      },
      null,
      1,
    ),
  );
}

console.log(`\n[summary] 状态 ${Object.keys(inventory).length} 个 · 元素条目 ${totalEls} 个（唯一选择器 ${uniqSels.size}）`);
console.log(
  `[summary] ok=${byVerdict.ok || 0} warn=${byVerdict.warn || 0} blind=${byVerdict.blind || 0} gap=${byVerdict.gap || 0}`,
);
if (consoleErrors.length) {
  console.log(`[summary] 页面 JS 报错 ${consoleErrors.length} 条`);
  // 带上资源 URL：404/500 的 text 是通用话术，不带 URL 就分不清是哪条路径
  for (const e of consoleErrors.slice(0, 6)) {
    console.log(`   · ${e.url}: ${e.error}${e.resource ? ` ← ${e.resource}` : ""}`);
  }
}
// 预期内的失败要**看得见但从计数里分开**：既不让它冒充页面缺陷，
// 也不把「我们自己造了 190 条 404」这件事藏起来。
if (expectedConsoleErrors.length) {
  const byWhy = new Map();
  for (const e of expectedConsoleErrors) byWhy.set(e.why, (byWhy.get(e.why) || 0) + 1);
  console.log(`[summary] 预期内失败 ${expectedConsoleErrors.length} 条（不计入上面的报错）`);
  for (const [why, n] of byWhy) console.log(`   · ${n} 条 ← ${why}`);
}

/*
 * DOM 变更通道的阳性对照结果。
 *
 * 通道坏了 ≠ 页面有问题，但**两者都会让报告变成全绿**，所以必须硬失败：
 * 一条空转的观察通道会把「五条通道全静默」悄悄降级成「四条」，而结论照旧写
 * 「无信号，判不了」—— 没人会发现少测了一条。退出码 2 的约定与
 * `ax-tree-audit.mjs` 的阳性对照一致：**探针坏了不算通过**。
 */
if (mutChannelBroken.length) {
  console.log(`\n[mut] FAIL：${mutChannelBroken.length} 个状态的 DOM 变更通道没通过阳性对照`);
  for (const line of mutChannelBroken.slice(0, 6)) console.log(`   · ${line}`);
  console.log("[mut] 这不是页面结论 —— 是探针自己坏了，先修通道再看结果");
  process.exitCode = 2;
}
console.log(`[out] ${OUT_DIR}inventory.json${INVENTORY_ONLY ? "（--inventory：未写 result.json）" : " / result.json"}`);

if (GATE_MODE) {
  // 审批痕迹要和结论一起出现：写进 JSON 但没人看，等于没写。
  // 这里回答的是「这些 blind 是谁在什么时候、因为什么接受的」。
  for (const line of describeBaselineMeta(baseline?.meta)) console.log(line);
  // 门禁只判「相对基线有没有变差」，不判绝对结论（理由见 interaction-baseline.mjs）
  const violations = gateViolations(baselineDiff);
  if (violations.length) {
    console.log(`\n[gate] FAIL：${violations.join(" · ")} —— 逐条判读后再 --update-baseline`);
    await context.close();
    process.exit(1);
  }
  console.log("\n[gate] PASS：与基线相比没有变差");
}

await context.close();
