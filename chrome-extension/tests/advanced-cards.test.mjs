/**
 * 高级能力状态卡（Phase3）的行为护栏 —— 台账 N219 的 §断言落地。
 *
 * ## 这一组用例真正在防什么
 *
 * N219 的原话是「naive 实现必然伪造绿灯」：三张卡的真值都在浏览器之外，最容易
 * 写出的实现是**前端常量 + 请求失败也算成功**。这种卡片比没有卡片更坏 ——
 * 没有卡片你会去查，有绿灯你不会查。
 *
 * 所以这里的第一条不是「正向渲染对不对」，而是
 * **「后端不可达时，三张卡一张都不许是绿」**（负向用例与正向成对，N219 硬要求）。
 * 正向那几条只负责证明「不好使的时候」与「好使的时候」被区分开了 ——
 * 如果两态渲染一样，负向用例反而是假绿。
 *
 * ## 为什么不回读剪贴板
 *
 * manifest 没有 `clipboardRead`。这里断言的是 **clipboard.writeText 的入参**
 * 与 **页面明文显示的命令** 是同一个串，再断言 toast 里带这个串 ——
 * 也就是 N220 的「同源证据」：不扩权限，但能排除「复制了别的东西」。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

import { JSDOM, VirtualConsole } from "jsdom";
import { API_STUB_BASE } from "./real-machine/style-api-stub.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = resolve(HERE, "..");
const PUBLIC = join(EXT_ROOT, "public");

const CARDS_SRC = readFileSync(join(PUBLIC, "advanced-cards.js"), "utf-8");
const BACKEND_CONFIG_SRC = readFileSync(join(PUBLIC, "backend-config.js"), "utf-8");
const SETTINGS_HTML = readFileSync(join(PUBLIC, "settings.html"), "utf-8");

/** 与 `python3 -m ai_collab.cli orchestration status` 实测输出同形（2026-11-27）。 */
const ORCH_OK = {
  ok: true,
  state: "detected",
  source: "ai_collab.orchestration.OrchestrationConfig#detect_providers",
  workspace: "/Users/raymondna/Documents/AI-collab/ai-collab-base",
  binding_status: "active",
  startup_mode: "multi_agent",
  roles: [
    { role_id: "AGENT_EXEC", display_name: "执行", provider: "codearts_agent", availability: "unavailable", probed: true, active: true },
    { role_id: "AGENT_KB", display_name: "知识", provider: "builtin", availability: "connected", probed: true, active: true },
    // 第三项刻意造「没探测」：它必须显示「—」，不能显示「不可用」（见下条用例）
    { role_id: "AGENT_PLAN", display_name: "规划", provider: "", availability: "", probed: false, active: false },
  ],
  error: "",
};

/** 与 `ai_collab.codex_integration.CodexIntegration#hooks_status` 同形。 */
const HOOKS_OK = {
  ok: true,
  state: "detected",
  source: "ai_collab.codex_integration.CodexIntegration#hooks_status",
  workspace: "/Users/raymondna/Documents/AI-collab/ai-collab-base",
  settings_file: "/Users/raymondna/.claude/settings.json",
  installed: true,
  hooks: [
    { name: "Stop", enabled: true },
    { name: "PreCompact", enabled: false },
    { name: "SessionStart", enabled: true },
    { name: "PreToolUse", enabled: true },
  ],
  error: "",
};

const PATHS = {
  orch: "/api/orchestration/status",
  hooks: "/api/hooks/status",
};

/**
 * 在 jsdom 里把生产版 `public/advanced-cards.js` 跑在 `public/settings.html` 上。
 *
 * `routes` 是**可变**的：测「刷新时后端挂了」必须能在两次请求之间改结果，
 * 而那种路径恰恰是最容易残留旧绿的（N219 明确点出的失败形态）。
 *
 * @param {object} [opts]
 * @param {object} [opts.routes] 路径 → `{body}` / `{status}` / `'throw'` / `'pending'`
 */
async function loadCards({ routes = {} } = {}) {
  const logs = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (e) => logs.push(String(e?.message || e)));
  virtualConsole.on("error", (...a) => logs.push(a.map(String).join(" ")));

  // 外链脚本在 jsdom 里不会去取（没有 resources loader），这里显式剥掉，
  // 免得「没跑起来」被误读成「跑了但什么都不做」。
  const html = SETTINGS_HTML.replace(/<script[^>]*src=[^>]*><\/script>/g, "");

  const dom = new JSDOM(html, {
    url: "chrome-extension://fake/settings.html",
    runScripts: "dangerously",
    virtualConsole,
  });
  const { window } = dom;

  /** @type {Array<{url: string, method: string}>} */
  const requests = [];
  /** @type {string[]} */
  const clipboard = [];
  let table = { ...routes };

  window.fetch = async (url, init = {}) => {
    const path = String(url).replace(API_STUB_BASE, "");
    requests.push({ url: String(url), method: (init.method || "GET").toUpperCase() });
    const route = table[path] ?? "throw";

    if (route === "throw") throw new TypeError("Failed to fetch");
    if (route === "pending") return new Promise(() => {});
    if (typeof route.status === "number") {
      return { ok: false, status: route.status, json: async () => ({ detail: "boom" }) };
    }
    return { ok: true, status: 200, json: async () => route.body };
  };

  Object.defineProperty(window.navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (t) => {
        clipboard.push(String(t));
      },
    },
  });

  // settings.html 先加载 backend-config.js 再加载 advanced-cards.js；
  // harness 必须同序，否则 ADV_API_BASE 读到 undefined。
  for (const code of [BACKEND_CONFIG_SRC, CARDS_SRC]) {
    const scriptEl = window.document.createElement("script");
    scriptEl.textContent = code;
    window.document.body.appendChild(scriptEl);
  }

  const $ = (sel) => window.document.querySelector(sel);
  const settle = async (ms = 30) => new Promise((r) => setTimeout(r, ms));
  await settle();

  return {
    window,
    document: window.document,
    logs,
    requests,
    clipboard,
    $,
    settle,
    setRoutes: (next) => {
      table = { ...next };
    },
    click: async (sel) => {
      const el = $(sel);
      assert.ok(el, `页面上没有 ${sel}`);
      el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      await settle();
    },
    state: (sel) => {
      const el = $(sel);
      return { state: el?.dataset.state ?? null, text: (el?.textContent || "").trim() };
    },
    status: () => ($("#status")?.textContent || "").trim(),
    text: (sel) => ($(sel)?.textContent || "").trim(),
    hidden: (sel) => !!$(sel)?.hidden,
  };
}

const OK_ROUTES = {
  [PATHS.orch]: { body: ORCH_OK },
  [PATHS.hooks]: { body: HOOKS_OK },
};

/* ───────────────────────── 负向：不许假绿 ───────────────────────── */

test("后端不可达 ⇒ 三张卡全是 unknown，没有任何一张是 detected", async () => {
  const page = await loadCards({ routes: {} });

  for (const sel of ['[data-testid="adv-orch-state"]', '[data-testid="adv-hooks-state"]', '[data-testid="adv-research-state"]']) {
    const { state, text } = page.state(sel);
    assert.equal(state, "unknown", `${sel} 在后端不可达时必须是 unknown，实际 ${state}`);
    // 文案层面也挡一道：写「已就绪」「正常」都算假绿，哪怕 data-state 蒙对了
    assert.doesNotMatch(text, /已检测|已就绪|正常|已安装/, `${sel} 文案不得暗示就绪，实际「${text}」`);
  }
});

test("失败态必须给出原因，不能只留一个「未知」徽标（N219：可点开看原因）", async () => {
  const page = await loadCards({ routes: {} });

  const orchNote = page.text('[data-testid="adv-orch-note"]');
  const hooksNote = page.text('[data-testid="adv-hooks-note"]');
  assert.match(orchNote, /取不到状态/, "协作卡失败时要说清取不到");
  assert.match(hooksNote, /取不到状态/, "Hook 卡失败时同样要给原因，否则用户分不清没起后端还是读不到文件");
  assert.equal(page.hidden('[data-testid="adv-orch-note"]'), false);
  assert.equal(page.hidden('[data-testid="adv-hooks-note"]'), false);
});

test("HTTP 500 也是 unknown，且原因里带状态码（不得当成「服务在跑就算好」）", async () => {
  const page = await loadCards({
    routes: {
      [PATHS.orch]: { status: 500 },
      [PATHS.hooks]: { status: 503 },
    },
  });

  assert.equal(page.state('[data-testid="adv-orch-state"]').state, "unknown");
  assert.equal(page.state('[data-testid="adv-hooks-state"]').state, "unknown");
  assert.match(page.text('[data-testid="adv-orch-note"]'), /HTTP 500/);
  assert.match(page.text('[data-testid="adv-hooks-note"]'), /HTTP 503/);
});

test("超时被识别为「取数超时（>3s）」，而不是笼统的「后端不可达」", async () => {
  const page = await loadCards({
    routes: {
      [PATHS.orch]: "timeout",
      [PATHS.hooks]: "timeout",
    },
  });

  // 造 AbortError：生产代码按 message 里的 abort 判定，不按 error.name（各家文案不同）
  page.window.fetch = async () => {
    const err = new Error("The operation was aborted");
    err.name = "AbortError";
    throw err;
  };
  await page.click('[data-testid="adv-refresh"]');

  assert.match(page.text('[data-testid="adv-orch-note"]'), /取数超时（>3s）/);
  assert.equal(page.state('[data-testid="adv-orch-state"]').state, "unknown");
});

test("先成功后失败 ⇒ 必须变 unknown 且清空 role 列表，不许残留上一次的绿", async () => {
  const page = await loadCards({ routes: OK_ROUTES });
  assert.equal(page.state('[data-testid="adv-orch-state"]').state, "detected");
  assert.equal(page.$('[data-testid="adv-orch-roles"]').children.length, 3);

  page.setRoutes({});
  await page.click('[data-testid="adv-refresh"]');

  assert.equal(page.state('[data-testid="adv-orch-state"]').state, "unknown");
  assert.equal(page.state('[data-testid="adv-hooks-state"]').state, "unknown");
  assert.equal(page.$('[data-testid="adv-orch-roles"]').children.length, 0, "失败后不许留着上一次的角色列表");
  assert.equal(page.hidden('[data-testid="adv-orch-roles"]'), true);
  assert.equal(page.hidden('[data-testid="adv-hooks-list"]'), true);
});

/* ───────────────────────── 正向：字段逐项对齐 ───────────────────────── */

test("协作卡：绑定状态 / 启动模式 / 角色逐字段等于后端响应", async () => {
  const page = await loadCards({ routes: OK_ROUTES });

  assert.deepEqual(page.state('[data-testid="adv-orch-state"]'), { state: "detected", text: "已检测" });
  assert.equal(page.text('[data-testid="adv-orch-binding"]'), ORCH_OK.binding_status);
  assert.equal(page.text('[data-testid="adv-orch-mode"]'), ORCH_OK.startup_mode);
  assert.equal(page.hidden('[data-testid="adv-orch-fields"]'), false);

  const lis = [...page.$('[data-testid="adv-orch-roles"]').children];
  assert.equal(lis.length, ORCH_OK.roles.length);
  assert.deepEqual(lis.map((li) => li.dataset.role), ORCH_OK.roles.map((r) => r.role_id));
  assert.deepEqual(lis.map((li) => li.dataset.availability), ["unavailable", "connected", ""]);
});

test("「没探测」显示「—」，不显示「不可用」——两件事不能混", async () => {
  const page = await loadCards({ routes: OK_ROUTES });
  const lis = [...page.$('[data-testid="adv-orch-roles"]').children];

  const notProbed = lis.find((li) => li.dataset.role === "AGENT_PLAN");
  const flag = notProbed.querySelector(".adv-flag");
  assert.equal(flag.dataset.value, "not-probed");
  // 未激活的会带「（未激活）」后缀，但**不能用「不可用」代替「没探测」**
  assert.match(flag.textContent.trim(), /^—/);
  assert.doesNotMatch(flag.textContent, /不可用/, "「没探测」被写成「不可用」会让人去修一个没坏的东西");
});

test("激活但探针报不可用 ⇒ 卡上要解释原因，不能让人以为通道故障", async () => {
  const page = await loadCards({ routes: OK_ROUTES });

  assert.equal(page.hidden('[data-testid="adv-orch-note"]'), false);
  assert.match(page.text('[data-testid="adv-orch-note"]'), /AGENT_EXEC/);
  assert.match(page.text('[data-testid="adv-orch-note"]'), /不等于通道故障/);
  // 反向：这条说明不该出现在 AGENT_KB（它是 connected）
  assert.doesNotMatch(page.text('[data-testid="adv-orch-note"]'), /AGENT_KB/);
});

test("全部角色正常 ⇒ 说明区保持隐藏（不是每条都挂一行字）", async () => {
  const healthy = {
    ...ORCH_OK,
    roles: ORCH_OK.roles.map((r) => (r.probed ? { ...r, availability: "connected" } : r)),
  };
  const page = await loadCards({
    routes: { [PATHS.orch]: { body: healthy }, [PATHS.hooks]: { body: HOOKS_OK } },
  });

  assert.equal(page.state('[data-testid="adv-orch-state"]').state, "detected");
  assert.equal(page.hidden('[data-testid="adv-orch-note"]'), true, "没有绑定冲突时不该有说明文字");
  assert.equal(page.text('[data-testid="adv-orch-note"]'), "");
});

test("Hook 卡：已安装 + 逐项 ON/OFF + 设置文件路径可见", async () => {
  const page = await loadCards({ routes: OK_ROUTES });

  const badge = page.state('[data-testid="adv-hooks-state"]');
  assert.equal(badge.state, "detected");
  assert.equal(badge.text, "已安装 · 3/4 开", "「已安装」与「四项全开」是两件事，数量必须写出来");

  assert.equal(page.hidden('[data-testid="adv-hooks-path"]'), false);
  assert.match(page.text('[data-testid="adv-hooks-path"]'), /\.claude\/settings\.json/);

  const lis = [...page.$('[data-testid="adv-hooks-list"]').children];
  assert.deepEqual(lis.map((li) => li.dataset.hook), ["Stop", "PreCompact", "SessionStart", "PreToolUse"]);
  assert.deepEqual(lis.map((li) => li.querySelector(".adv-flag").textContent.trim()), ["ON", "OFF", "ON", "ON"]);
  assert.equal(page.hidden('[data-testid="adv-hooks-list"]'), false);
});

test("Hook 未安装 ⇒ 徽标写「未安装」，不能因为拿到响应就显示「已安装」", async () => {
  const page = await loadCards({
    routes: {
      [PATHS.orch]: { body: ORCH_OK },
      [PATHS.hooks]: { body: { ...HOOKS_OK, installed: false, hooks: [{ name: "Stop", enabled: false }] } },
    },
  });

  assert.equal(page.state('[data-testid="adv-hooks-state"]').text, "未安装");
});

/* ───────────────────────── 只读 + 命令 ───────────────────────── */

test("研究卡永远是 unknown：取数成功也不许把它改绿", async () => {
  const page = await loadCards({ routes: OK_ROUTES });
  assert.deepEqual(page.state('[data-testid="adv-research-state"]'), { state: "unknown", text: "未检测" });

  await page.click('[data-testid="adv-refresh"]');
  assert.equal(page.state('[data-testid="adv-research-state"]').state, "unknown");
});

test("点刷新时先锁按钮再取数；两卡进 loading，取完解锁", async () => {
  const page = await loadCards({ routes: { [PATHS.orch]: "pending", [PATHS.hooks]: "pending" } });

  const btn = page.$('[data-testid="adv-refresh"]');
  btn.dispatchEvent(new page.window.MouseEvent("click", { bubbles: true }));
  // 不 await：此刻 fetch 还挂着，正好看「进行中」的样子
  assert.equal(btn.disabled, true, "取数期间按钮要禁用，防止连点堆请求");

  await page.settle();
  assert.equal(page.state('[data-testid="adv-orch-state"]').state, "loading");
  assert.equal(page.state('[data-testid="adv-hooks-state"]').state, "loading");
  assert.match(page.state('[data-testid="adv-orch-state"]').text, /检测中/);
});

test("复制：剪贴板入参 = 卡上明文显示的命令 = toast 里带的串（三处同源）", async () => {
  const page = await loadCards({ routes: OK_ROUTES });

  const cases = [
    ['[data-testid="adv-copy-orch"]', '[data-testid="adv-orch-cmd"]', "python3 -m ai_collab.cli orchestration status"],
    ['[data-testid="adv-copy-research"]', '[data-testid="adv-research-cmd"]', "nlm login --check"],
    ['[data-testid="adv-copy-hooks"]', '[data-testid="adv-hooks-cmd"]', "python3 -m ai_collab.cli codex hooks --action status"],
  ];

  for (const [btn, slot, expected] of cases) {
    assert.equal(page.text(slot), expected, `${slot} 必须明文显示可执行命令，不能只藏在剪贴板里`);
    await page.click(btn);
    assert.equal(page.clipboard.at(-1), expected, `${btn} 复制的内容必须等于卡上显示的那串`);
    assert.match(page.status(), new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "toast 要带完整命令串（N220 的同源证据）");
  }
  assert.equal(page.clipboard.length, 3);
});

test("剪贴板写入失败 ⇒ 明说失败并给出可手抄的命令，不许报成功", async () => {
  const page = await loadCards({ routes: OK_ROUTES });
  Object.defineProperty(page.window.navigator, "clipboard", {
    configurable: true,
    value: { writeText: async () => { throw new Error("denied"); } },
  });

  await page.click('[data-testid="adv-copy-orch"]');
  assert.match(page.status(), /复制失败/);
  assert.match(page.status(), /python3 -m ai_collab\.cli orchestration status/, "复制失败时要把命令摊出来让人手抄");
});

/* ───────────────────────── 源码级硬约束 ───────────────────────── */

test("只读：源码里没有任何 mutating 请求（POST/PUT/PATCH/DELETE）", async () => {
  assert.doesNotMatch(CARDS_SRC, /method\s*:\s*['"](POST|PUT|PATCH|DELETE)['"]/i);
  assert.doesNotMatch(CARDS_SRC, /\b(localStorage\s*\.\s*setItem|indexedDB)\b/);

  // 全文只允许一处 `fetch(`：都在 `fetchAdv` 里，且地址一律以 ADV_API_BASE 前缀。
  // 想新增第二个取数点，必须回来改这条 —— 这正是「只读且只读这两个端点」的守门方式。
  assert.equal((CARDS_SRC.match(/\bfetch\(/g) || []).length, 1);
  assert.match(CARDS_SRC, /fetch\(`\$\{ADV_API_BASE\}\$\{path\}`/);
  const called = [...CARDS_SRC.matchAll(/fetchAdv\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);
  assert.deepEqual(called.sort(), ["/api/hooks/status", "/api/orchestration/status"].sort());
});

test("超时上限是 3s，且不允许出现「没有超时」的裸 fetch", async () => {
  assert.match(CARDS_SRC, /AbortSignal\.timeout\(3000\)/);
  assert.doesNotMatch(CARDS_SRC, /fetch\([^)]*\)\s*;?\s*$/m, "容错：新增的 fetch 必须带 signal");
});

test("页面把三张卡都渲染出来，且脚本顺序在 settings.js 之前", async () => {
  for (const id of ["adv-orchestration", "adv-research", "adv-hooks"]) {
    assert.match(SETTINGS_HTML, new RegExp(`data-testid="${id}"`), `缺少卡片 ${id}`);
  }
  const cardsAt = SETTINGS_HTML.indexOf('src="advanced-cards.js"');
  const settingsAt = SETTINGS_HTML.indexOf('src="settings.js"');
  assert.ok(cardsAt > 0 && settingsAt > 0);
  assert.ok(cardsAt < settingsAt, "advanced-cards.js 必须在 settings.js 之前：它只碰自己的 DOM，先跑避免闪一下「检测中…」");
  // 页面里不许再写一份命令（单一来源）
  assert.doesNotMatch(SETTINGS_HTML, /python3 -m ai_collab\.cli/, "命令只在 advanced-cards.js 里定义一份，否则显示与复制会漂移");
});

/* ───────────────────────── 命令本身得能跑 ───────────────────────── */

/**
 * 卡片上的命令写错 = 用户白粘一次，而且他很可能以为是自己的环境问题。
 *
 * 这里做的是**跨文件对账**：把 `ADV_COMMANDS` 里出现的子命令/选项，回到
 * `ai_collab/cli/_cli_main.py` 的 argparse 定义里逐个找。不实际执行 —— 单元测试
 * 跑 python 会把「扩展的测试」绑到「python 环境」上，而真机走查那边本来就会
 * 真跑一遍并拿 CLI 文本当比对基线（STATUS-01/03）。
 */
test("复制命令在 CLI 里真实存在（跨文件对账，不靠人记）", async () => {
  const cliPath = join(EXT_ROOT, "..", "ai_collab", "cli", "_cli_main.py");
  const cliSrc = readFileSync(cliPath, "utf-8"); // 文件没了就抛 —— 不许静默跳过

  const orchCmd = /orchestration:\s*'([^']+)'/.exec(CARDS_SRC)?.[1] || "";
  const hooksCmd = /hooks:\s*'([^']+)'/.exec(CARDS_SRC)?.[1] || "";
  assert.ok(orchCmd && hooksCmd, "没解析到命令常量（改了写法就得同步改这条对账）");

  // ① `orchestration` 是顶层子命令，`status` 挂在它下面（argparse 的嵌套关系不是靠字符串包含就能验的）
  assert.match(cliSrc, /add_parser\("orchestration"/, "CLI 没有 orchestration 子命令");
  assert.match(cliSrc, /orchestration_sub\.add_parser\("status"/, "orchestration 下没有 status 子命令");

  // ② `codex` 的 positional choices 里必须有 hooks
  //    （`hooks` 不是独立的 add_parser，而是 codex 的一个 positional 取值）
  assert.match(cliSrc, /choices=\[[^\]]*"hooks"[^\]]*\]/, "codex 的 positional choices 里没有 hooks");

  // ③ `--action` 必须是 `--hook-action` 的显式别名（卡片刻意用了短的那个）
  assert.match(cliSrc, /"--hook-action",\s*\n\s*"--action"/, "--action 不再是合法别名，卡片命令会报 unrecognized arguments");
  assert.match(hooksCmd, /--action status$/, "hooks 命令要以 --action status 结尾");

  // ④ 三条都必须是只读语义：不许出现 install / uninstall / --force
  for (const cmd of Object.values({ orchCmd, hooksCmd })) {
    assert.doesNotMatch(cmd, /\b(install|uninstall|doctor)\b/, `命令不得带写操作：${cmd}`);
  }
});
