/**
 * 交互探针的两条观测通道：**预期失败声明** 与 **DOM 变更通道的活性**。
 *
 * ## 为什么这两件事要一起测
 *
 * 它们各自都曾经「看起来在工作、实际上没在检查」，是本仓反复出现的同一族毛病
 * （N222 的 `outline-offset` 假变化、N223 的控件误报、N226 的 blind）：
 *
 * - **预期失败声明**：白名单写对了但匹配的是 `m.text()`，而 URL 只在
 *   `m.location()` 里 ⇒ 一条也滤不掉，190 条噪音照旧冒充「页面 JS 报错」。
 *   更隐蔽的是它**不报错**：声明表还在、条数还是 0 条被滤掉，
 *   没人会注意到这份声明从未生效。
 * - **DOM 变更通道**：观察目标写成 `document.documentElement`，
 *   而 `addInitScript` 执行时它还是 null ⇒ 抛异常 ⇒ `__mut = -1`；
 *   而 `-1` 与 `-1` 的差分等于「没变化」⇒ 通道从诞生起就是死的，
 *   报告却一直绿。
 *
 * 所以这里既测纯函数（能跑），也用源码护栏钉住**接线方式**（真的接上了）。
 * 只测纯函数不够：`expectedFailure` 全绿而探针里压根没调用它，照样空转。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  EXPECTED_RESOURCE_FAILURES,
  MIN_WHY_LENGTH,
  auditDeclarations,
  expectedFailure,
} from "./real-machine/expected-console-failures.mjs";

const PROBE = fileURLToPath(new URL("./real-machine/walkthrough-interaction-full.mjs", import.meta.url));
const SRC = readFileSync(PROBE, "utf8");

/** 实测拿到的真实一对（2026-11-27，本机起 404 服务后由 Playwright 打出）。 */
const REAL_TEXT = "Failed to load resource: the server responded with a status of 404 (Not Found)";
/**
 * 页面**真的**会请求的路径（`public/advanced-cards.js:259-260`）。
 *
 * 第一版这里写的是 `/api/notebooklm/status` —— 那是 `src/background/` 里桥接器
 * 用的地址，页面根本不请求它，于是声明表里有一条、实际一条也没滤掉。
 * 这条注释就是那个教训：**路径必须去盘上核对，别凭记忆**。
 */
const REAL_URL = "http://127.0.0.1:18080/api/orchestration/status";

test("预期失败声明：实测的 404 那一条必须被认出来", () => {
  for (const p of ["/api/orchestration/status", "/api/hooks/status"]) {
    const hit = expectedFailure(`http://127.0.0.1:18080${p}`, REAL_TEXT);
    assert.ok(hit, `${p} 的 404 没被认出来 ⇒ 192 条噪音会照旧冒充页面报错`);
    assert.ok(hit.why.length >= MIN_WHY_LENGTH, "命中后必须带回理由，否则报告里只有数字没有归因");
  }
});

test("预期失败声明：背景桥接器用的 /api/notebooklm/status 不算页面预期失败", () => {
  // 这条是反向护栏：把背景脚本的地址写进页面的白名单，等于给一条**没人验过**
  // 的路径开后门。页面不请求它，声明了也只会让表看起来更全。
  assert.equal(expectedFailure("http://127.0.0.1:18080/api/notebooklm/status/abc", REAL_TEXT), null);
});

test("预期失败声明：★ 用 m.text() 去当 URL 匹配必须**不**命中（这是当初会踩的坑）", () => {
  // text() 里没有 URL。把 text 同时当成 url 传进去 —— 如果实现改成只测一个参数
  // 或者去 text 里 find 路径，这条就会意外命中，把整个白名单变成「全都放行」。
  const hit = expectedFailure(REAL_TEXT, REAL_TEXT);
  assert.equal(hit, null, "URL 位置传错也必须不命中：宁可漏滤（噪音可见），不可误滤（真报错被吞）");
});

test("预期失败声明：同一个地址但**不是**资源加载失败 ⇒ 不许放走", () => {
  const hit = expectedFailure(REAL_URL, "TypeError: Cannot read properties of null (reading 'ok')");
  assert.equal(hit, null, "同一个 URL 上抛的 JS 异常是真报错，被白名单吞掉就再也看不见了");
});

test("预期失败声明：同一个地址从 404 变成 500 ⇒ 不许放走", () => {
  const hit = expectedFailure(
    REAL_URL,
    "Failed to load resource: the server responded with a status of 500 (Internal Server Error)",
  );
  assert.equal(hit, null, "状态码变了就是新情况，得浮到 consoleErrors 里让人判读");
});

test("预期失败声明：文本像 404 但路径不是那条没实现的 ⇒ 不许放走", () => {
  assert.equal(expectedFailure("chrome-extension://abc/style-editor.js", REAL_TEXT), null);
  assert.equal(expectedFailure("http://127.0.0.1:18080/api/soul/styles", REAL_TEXT), null);
});

test("预期失败声明：空/异常入参不崩，且不命中", () => {
  for (const [a, b] of [
    ["", ""],
    [undefined, REAL_TEXT],
    [REAL_URL, null],
  ]) {
    assert.equal(expectedFailure(a, b), null);
  }
});

test("预期失败声明：表本身健康 —— 每条都要有理由（写不出理由就不是「预期」）", () => {
  assert.deepEqual(auditDeclarations(), []);
  assert.ok(EXPECTED_RESOURCE_FAILURES.length > 0, "空表等于没声明，那 404 会全部算成页面报错");
});

test("预期失败声明：理由过短会被体检抓出来（防「测试」这种两字占位）", () => {
  const bad = [{ re: /x/, text: /y/, why: "测试" }];
  const issues = auditDeclarations(bad);
  assert.equal(issues.length, 1);
  assert.match(issues[0], /why/);
});

/* ───────── DOM 变更通道：源码护栏 ───────── */

test("★ DOM 变更通道：观察目标必须是 document，不许是 document.documentElement", () => {
  // 这条是整件事的核心。addInitScript 执行时 documentElement 还是 null，
  // observe(null) 抛 TypeError ⇒ __mut = -1 ⇒ 与 0 不可区分 ⇒ 通道静默死亡。
  assert.doesNotMatch(
    SRC,
    /observe\(\s*document\.documentElement/,
    "observe(document.documentElement) 在 init script 里必抛 TypeError（实测 2026-11-27）",
  );
  assert.match(SRC, /observe\(\s*document\s*,/, "必须 observe(document)：它在任何时刻都是 Node");
});

test("DOM 变更通道：失败要留下原因，不能只写一个 -1", () => {
  assert.match(SRC, /__mutErr/, "不带原因的话，报告里只有「DOM 变更 = -1」，没人知道是哪一步坏的");
});

test("★ DOM 变更通道：每个状态都要跑阳性对照（不是只跑一次）", () => {
  // 通道是 per-document：addInitScript 每个新文档跑一遍。
  // 「第一个页面能记账」推不出「四个页面都能」，只验一次等于给另外三个页面免检。
  assert.match(SRC, /async function probeMutationChannel/, "缺阳性对照函数");
  assert.match(
    SRC,
    /async function openState[\s\S]{0,1200}?probeMutationChannel\(page\)/,
    "openState 里必须调用阳性对照 —— 那是唯一「每开一个状态」都经过的地方",
  );
});

test("DOM 变更通道：阳性对照注入后必须等一拍再读（回调是微任务）", () => {
  assert.match(
    SRC,
    /setAttribute\("data-mut-probe"[\s\S]{0,400}?await new Promise/,
    "MutationObserver 回调是微任务，不等一拍读到的是还没涨的旧值 —— 等于没测",
  );
  assert.match(
    SRC,
    /removeAttribute\("data-mut-probe"\)/,
    "只加不删会污染后续快照（属性会留在 DOM 上）",
  );
});

test("DOM 变更通道：阳性对照失败必须硬失败（exit 2），不许只是打印一句", () => {
  assert.match(
    SRC,
    /mutChannelBroken\.length[\s\S]{0,400}?process\.exitCode\s*=\s*2/,
    "通道坏了和页面通过长得一样（都全绿），只有退出码能分开 —— 与 ax-tree-audit 的约定一致",
  );
});

test("DOM 变更通道：变更目标必须是「上次读取以来」的窗口，不能只增不减", () => {
  // 通道死着的时候没人发现这个设计问题：那个字段从来没被读到过。
  // 通道一活，页面解析本身就产生 7~8 条变更，满 8 条就 break ⇒
  // 之后无论点哪个按钮，报告里显示的都是解析期的目标，看不出这个动作动了什么。
  assert.match(
    SRC,
    /mutWhat:\s*\(\(\)\s*=>\s*\{[\s\S]{0,220}?window\.__mutWhat = \[\];/,
    "mutWhat 读一次就要清空，否则窗口会被 goto 阶段的变更占满",
  );
});

test("预期失败声明：必须真的接在 console 采集里，且分栏存放", () => {
  assert.match(SRC, /expectedFailure\(locUrl, text\)/, "声明了不调用 = 白名单从未生效");
  assert.match(SRC, /consoleErrorsExpected/, "预期失败要单独落进 result.json，不能与真报错合成一个数");
  assert.match(
    SRC,
    /m\.location\(\)/,
    "URL 只在 location() 里（text() 没有），必须从那里取",
  );
});

test("★ 未命中的报错必须带上资源 URL（否则「哪条路径 404」只能靠猜）", () => {
  // 实测 2026-11-27：192 条 404 的 text 一字不差、全无 URL，于是「到底是哪条路径」
  // 只能凭印象猜 —— 第一版就猜错了（写成 notebooklm）。这个字段就是让下一轮
  // 直接读出真答案，而不是再猜一次。
  assert.match(
    SRC,
    /entry\.resource = locUrl/,
    "未命中的资源失败必须记下 locUrl，否则排查退化成猜",
  );
});

/* ───────── 熔断：探针自己抛错时不许伪装成产品结论 ───────── */

test("★ 连续 20 条相同 gap ⇒ 必须熔断（探针坏了，不是 20 个按钮一起坏）", () => {
  // 实测事故：一行 TDZ 访问让 363 个元素全被判 gap，16 分钟后才在汇总里发现。
  // 当时若有人只看数字，会把「363 条 gap」读成产品大面积损坏。
  //
  // 阈值本身也是判据：写成 2000 的话，熔断等于不存在 —— 那时整轮又白跑了。
  // 所以不钉死 20，而是钉「必须小到能在长跑里救回时间」。
  const m = SRC.match(/ABORT_AFTER_REPEAT\s*=\s*(\d+)/);
  assert.ok(m, "缺熔断阈值");
  const threshold = Number(m[1]);
  assert.ok(
    threshold > 0 && threshold <= 50,
    `熔断阈值 ${threshold} 太大：全量一轮 16 分钟、20 状态 388 元素，等到那时才发现等于没熔断`,
  );
  assert.match(
    SRC,
    /actual === repeatFingerprint[\s\S]{0,600}?process\.exit\(2\)/,
    "熔断必须**中断**这次长跑（exit 2），不能只是设个退出码继续跑完",
  );
});
