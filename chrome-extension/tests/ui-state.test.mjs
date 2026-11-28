/**
 * 状态契约层的判据测试（首个样板：平台就绪态）。
 *
 * ## 这套测试守的是什么
 *
 * 平台就绪态原来被 6 个载体持有（Map / dataset / 文案 / 勾选 / 按钮 / CSS），
 * 其中「检测中」**根本不在枚举里**：初始写 `dataset.state='unknown'` 配
 * `textContent='检测中…'`。于是智能体读 dataset 和读文案得到两个答案，
 * 用户也看不出正在探测。
 *
 * 契约层的目标不是「重写状态机」，而是让**表达**单一化。所以这里既测纯函数
 * （投影规则逐字兼容旧逻辑），也用源码护栏钉住接线方式（DOM 只作投影、不
 * 再手写矛盾的初值、不给智能体留写入口）。
 *
 * ⚠️ 变异验证是必须的：否则「加了一层」可能只是多一个没人读的模块 ——
 * 与本仓 N222/N223/N227/N230 那一族「报告说通过、实际没在检查」同型。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const UIState = require("../public/ui-state.js");

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const POPUP = readFileSync(`${ROOT}public/popup.js`, "utf8");
const HTML = readFileSync(`${ROOT}public/popup.html`, "utf8");

/* ───────── 投影规则：必须与旧 platformStateKeyOf 逐字兼容 ───────── */

test("四态投影与旧规则一致：登录 / 未登录 / 未打开 / 未知", () => {
  assert.equal(UIState.projectPlatformState({ opened: true, loggedIn: true }), "logged-in");
  assert.equal(UIState.projectPlatformState({ opened: true, loggedIn: false }), "login-needed");
  assert.equal(UIState.projectPlatformState({ opened: false, loggedIn: null }), "closed");
  assert.equal(UIState.projectPlatformState({ opened: true, loggedIn: null }), "unknown");
});

test("★ 空回执必须是 detecting —— 旧代码把它压成 closed，再靠文案冒充第五态", () => {
  // 这是本契约修复的核心 bug：旧 `platformStateKeyOf(null)` 返回 closed，
  // 而渲染时写 '检测中…'。dataset 与文案从此是两个真相源。
  for (const st of [null, undefined]) {
    assert.equal(UIState.projectPlatformState(st), "detecting");
  }
  assert.equal(UIState.PLATFORM_STATE_TEXT.detecting, "检测中…", "文案不能改：用户与新测试都认这句");
});

test("detecting 是真枚举，且不与 closed / unknown 同值", () => {
  const values = Object.values(UIState.PlatformState);
  assert.equal(new Set(values).size, values.length, "五态必须互不相同");
  assert.equal(values.length, 5);
});

test("未知态保留 signal 作为机器可读的细原因，不是一句含糊的「未知」", () => {
  const reason = UIState.platformReason(
    { opened: true, loggedIn: null, signal: "probe-failed" },
    "unknown",
  );
  assert.match(reason, /probe-failed/);
});

/* ───────── DOM 只是投影 ───────── */

test("renderPlatformBadge 一次写全 state / 文案 / title（三处同源）", () => {
  const badge = {
    dataset: {},
    textContent: "",
    title: "",
    removeAttribute(k) { delete this[k]; },
  };
  const state = UIState.renderPlatformBadge(badge, {
    opened: true,
    loggedIn: false,
    signal: "dom-match",
    evidence: "看到登录按钮",
  });
  assert.equal(state, "login-needed");
  assert.equal(badge.dataset.state, "login-needed");
  assert.equal(badge.textContent, "未登录");
  assert.match(badge.title, /dom-match/);
  assert.match(badge.title, /看到登录按钮/);
});

test("没有 evidence 时不残留上一次的 title（避免陈旧理由误导）", () => {
  const badge = {
    dataset: {},
    textContent: "",
    title: "旧的理由",
    removeAttribute(k) { delete this[k]; },
  };
  UIState.renderPlatformBadge(badge, { opened: true, loggedIn: false });
  assert.equal(badge.title, undefined);
});

test("初始渲染走契约，不许再手写矛盾的 dataset + 文案", () => {
  assert.match(POPUP, /UIState\.renderPlatformBadge\(badge, null\)/);
  assert.doesNotMatch(
    POPUP,
    /badge\.dataset\.state\s*=\s*'unknown'\s*;\s*badge\.textContent\s*=\s*'检测中/,
    "dataset=unknown 配文案=检测中正是被修掉的那个双真相源",
  );
});

test("★ 探测回执落地后不许停在 detecting（空回执曾让徽标永远转圈）", () => {
  const fn = POPUP.slice(
    POPUP.indexOf("function applyPlatformStates"),
    POPUP.indexOf("window.__ppState"),
  );
  assert.match(
    fn,
    /renderPlatformBadge\(badge,\s*probeSt\)/,
    "不能把 Map.get 的 undefined 原样交给投影 —— 回执已到，undefined 必须被显式处理",
  );
  assert.match(
    fn,
    /st === undefined\s*\?\s*\{[^}]*opened:\s*false,\s*loggedIn:\s*null[^}]*\}/,
    "Map 里没记录要显式投影成「未打开」，不是「尚未探测」",
  );
});

/* ───────── AX：只读结构化快照 ───────── */

test("snapshot 给出稳定字段 state/reason/signal/selected，不再靠中文文案反推", () => {
  const states = new Map([
    ["yuanbao", { opened: true, loggedIn: true, signal: "dom-match" }],
    ["chatglm", { opened: true, loggedIn: null, signal: "probe-failed" }],
  ]);
  const root = {
    querySelector(sel) {
      if (sel.includes("yuanbao")) return { checked: true };
      if (sel.includes("chatglm")) return { checked: false };
      return null;
    },
  };
  const snap = UIState.snapshot(states, root);
  assert.equal(snap.platforms.length, 2);
  assert.equal(snap.platforms[0].state, "logged-in");
  assert.equal(snap.platforms[0].selected, true);
  assert.equal(snap.platforms[1].state, "unknown");
  assert.equal(snap.platforms[1].signal, "probe-failed");
  assert.equal(snap.platforms[1].selected, false, "未知态不该被默认勾选");
});

test("快照是只读投影：改它不会改回真相源", () => {
  const states = new Map([["yuanbao", { opened: true, loggedIn: true }]]);
  const a = UIState.snapshot(states);
  a.platforms[0].state = "closed";
  a.platforms[0].selected = true;
  const b = UIState.snapshot(states);
  assert.equal(b.platforms[0].state, "logged-in");
  assert.equal(b.platforms[0].selected, null, "没有 root 时 selected 必须是 null，不是猜 true");
});

test("★ popup 暴露 __ppState 且入口真只读（不是没 setter 就算只读）", () => {
  // 2026-11-28 真机探针抓到的缺口：普通赋值没有 setter，但真 Chrome 里
  // `window.__ppState = ...` 一句就能覆盖，智能体随后读到假快照。
  // 所以必须用 defineProperty 把入口本身钉死，不能只靠「没 setter」。
  assert.match(POPUP, /Object\.defineProperty\(\s*window\s*,\s*['"]__ppState['"]/);
  assert.match(POPUP, /value:\s*\(\)\s*=>\s*UIState\.snapshot\(platformStates, document\)/);
  assert.match(POPUP, /writable:\s*false/);
  assert.match(POPUP, /configurable:\s*false/);
  // 定义只能有一处：两处就意味着有两个「契约」，智能体不知道读哪个。
  assert.equal(
    (POPUP.match(/Object\.defineProperty\(\s*window\s*,\s*['"]__ppState['"]/g) || []).length,
    1,
    "只应有一个定义入口；两处会变成两个真相源",
  );
  // 只匹配行首的赋值语句：注释里也会引用旧写法 `window.__ppState = ...`，
  // 直接全文搜会自匹配（与之前模板字符串里反引号那次同型）。
  assert.doesNotMatch(
    POPUP,
    /^\s*window\.__ppState\s*=/m,
    "不许退回普通赋值 —— 那在真浏览器里可覆盖，不是只读",
  );
});

/* ───────── 源码护栏：防止旧逻辑被写回去 ───────── */

test("popup 不再持有本地的枚举副本与判定函数（单一真相源）", () => {
  assert.doesNotMatch(POPUP, /function platformStateKeyOf/);
  assert.doesNotMatch(POPUP, /const PLATFORM_STATE_TEXT\s*=/);
  assert.match(POPUP, /const PlatformState\s*=\s*UIState\.PlatformState/);
});

test("按钮门控与默认勾选规则逐字未改（这次不动决策逻辑）", () => {
  assert.match(POPUP, /btn\.hidden\s*=\s*key === PlatformState\.LOGGED_IN/);
  assert.match(POPUP, /btn\.textContent\s*=\s*key === PlatformState\.CLOSED \? '打开' : '去登录'/);
  assert.match(POPUP, /cb\.checked\s*=\s*key === PlatformState\.LOGGED_IN/);
});

test("契约脚本必须在 popup.js 之前加载（否则 UIState 未定义）", () => {
  // 只数 `<script src>` 标签 —— HTML 注释里也提到 popup.js，直接 indexOf
  // 会拿到注释的位置（第一版测试就是这么误红的）。
  const scripts = [...HTML.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
  const at = scripts.indexOf("ui-state.js");
  const popupAt = scripts.indexOf("popup.js");
  assert.ok(at >= 0, "契约脚本没被加载");
  assert.ok(popupAt >= 0, "popup.js 没被加载");
  assert.ok(at < popupAt, "加载顺序反了会直接 ReferenceError");
});

test("UX：五态都有 CSS，不再有「语义不同却长得一样」", () => {
  for (const s of ["logged-in", "login-needed", "detecting", "closed", "unknown"]) {
    assert.match(HTML, new RegExp(`\\[data-state="${s}"\\]`), `缺 ${s} 的视觉规则`);
  }
});

/* ───────── AX 契约的门禁入口：只读承诺必须可重复验证 ───────── */

test("★ 只读契约有可重复入口（不能靠人记得手动跑探针）", () => {
  const pkg = JSON.parse(readFileSync(`${ROOT}package.json`, "utf8"));
  // 叫 audit:* 而不是 gate:*：gate:* 按 gate-chain.test.mjs 的硬契约必须进 test:all，
  // 而这个探针要起真浏览器、职责与 interaction 门禁重叠，不该拖慢每次本地快链。
  // 名字要能说明它跑不跑（N121 的教训）。
  const entry = pkg.scripts?.["audit:ui-state"];
  assert.ok(entry, "缺 audit:ui-state —— __ppState 只读契约会退化成一次性取证");
  assert.match(entry, /ui-state-snapshot-probe\.mjs/);
  assert.match(entry, /--gate/, "必须走 --gate，否则每次跑都弄脏 evidence/ 取证文件");
  assert.ok(!pkg.scripts?.["gate:ui-state"], "不许叫 gate:* —— 那必须进 test:all");
});

test("探针真有 --gate 分流（防止入口写了 flag、脚本却不认）", () => {
  const probe = readFileSync(`${ROOT}tests/real-machine/ui-state-snapshot-probe.mjs`, "utf8");
  assert.match(probe, /GATE_MODE\s*=\s*process\.argv\.includes\(['"]--gate['"]\)/);
  assert.match(probe, /GATE_MODE\s*\?/, "取证路径与门禁路径必须分流");
  assert.match(probe, /\.runtime\/ui-state-snapshot-gate-/, "门禁证据必须落 gitignored 的 .runtime/");
});
