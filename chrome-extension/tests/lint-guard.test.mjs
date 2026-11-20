/**
 * ESLint 门禁自身的守护（N52 ①）
 *
 * ## 它守什么
 *
 * 一个 lint 门禁最常见的死法是**慢慢变成摆设**：
 *   - 规则被关掉（`no-undef: "off"`）
 *   - 目录被加进 `ignores`（`src/`、`tests/` 都不 lint 了）
 *   - `rules` 整段被删
 *   - `npm test` 不再包含 lint
 *
 * 这些改动**全都不会让任何单测变红** —— 因为单测不跑 eslint。
 * ⇒ 必须有一条**专门盯 eslint 配置本身**的守护。
 *
 * ## 为什么这次特别值得做
 *
 * 2026-11-20 引入 eslint 时，第一版配置在 ESM 文件里用了 `require("globals")`
 * ⇒ 静默走了 fallback（空对象）⇒ **1712 个假阳性**淹没真信号。
 * 如果没有「配置能真的认出全局变量」这条检查，就得手工试错才知道。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/**
 * 配置文件名可能是 `eslint.config.js` 或 `eslint.config.mjs`。
 *
 * ## 为什么用 .mjs
 *
 * 本仓的 `package.json` **没有** `"type": "module"` ⇒ `.js` 文件按 CommonJS 解析。
 * 而 flat config 里用了 ESM 语法（`import globals from "globals"`）⇒ Node 会告警
 * `MODULE_TYPELESS_PACKAGE_JSON` 并**重新按 ES module 解析**（有性能开销）。
 * ⇒ 直接用 `.mjs` 消掉这个告警。
 *
 * ⚠️ 不加 `"type": "module"` 是有意的：那是**全局**影响，
 * 而 `tests/_archive/*.js` 里有 `require(...)`（那些是死代码，但仍然存在）。
 * 为了消一条告警去改全局语义不值得。
 */
const CONFIG_CANDIDATES = ["eslint.config.mjs", "eslint.config.js"];
const CONFIG =
  CONFIG_CANDIDATES.map((f) => join(ROOT, f)).find((p) => existsSync(p)) ?? join(ROOT, CONFIG_CANDIDATES[0]);

function readConfig() {
  return readFileSync(CONFIG, "utf8");
}

// ─────────────────────────────────────────────────────────────────────
// 1 · 配置必须存在且真的生效
// ─────────────────────────────────────────────────────────────────────

test("eslint 配置文件必须存在", () => {
  assert.ok(existsSync(CONFIG), "缺 eslint.config.js ⇒ lint 根本跑不起来");
});

test("★ 配置必须真的认出全局变量（第一版用 require 在 ESM 里静默失败了）", () => {
  const src = readConfig();
  assert.ok(
    /import\s+globals\s+from\s+["']globals["']/.test(src),
    "globals 必须是 **静态 import** —— 在 ESM 配置里用 require 会静默失败" +
      "（2026-11-20 实测：fallback 成空对象 ⇒ 1712 个假阳性淹没真信号）",
  );
  assert.ok(
    !/require\(\s*["']globals["']\s*\)/.test(src),
    "不要用 require 加载 globals —— ESM 配置文件里它不可用",
  );
});

test("★ eslint 报错了必须**以非零码退出**（否则 CI 不会拦住）", () => {
  // ⚠️ 2026-11-20 实测踩到的一个门禁弱点：
  //   `npm run lint 2>&1 | tail -1; echo $?` 拿到的是 **`tail` 的退出码**，
  //   不是 eslint 的 ⇒ **eslint 报了错，管道里看起来还是 0**。
  //
  //   ⇒ 门禁必须验证「eslint 自己」的非零退出码。
  //   这里用一个**故意有错**的临时文件来验证 eslint 确实会非零退出。
  const tmpFile = join(ROOT, "lint-guard-probe.mjs");
  try {
    writeFileSync(tmpFile, "const x = notDefinedAnywhere;\nexport default x;\n");
    let code = 0;
    try {
      execFileSync("npx", ["eslint", "lint-guard-probe.mjs"], {
        cwd: ROOT,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (e) {
      code = e.status ?? 1;
    }
    assert.notEqual(
      code,
      0,
      "eslint 对未定义变量必须非零退出 —— 否则「lint 门禁」在 CI 里是摆设",
    );
  } finally {
    try {
      rmSync(tmpFile, { force: true });
    } catch {}
  }
});

test("★ eslint 必须零错误（真信号为零）", () => {
  let out = "";
  let failed = false;
  try {
    out = execFileSync("npx", ["eslint", ".", "-f", "json"], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (e) {
    failed = true;
    out = e.stdout || "";
  }
  const problems = JSON.parse(out || "[]");
  const errors = problems.flatMap((f) =>
    (f.messages || [])
      .filter((m) => m.severity === 2)
      .map((m) => `${f.filePath.split("chrome-extension/").pop()}:${m.line} ${m.message}`),
  );
  assert.equal(
    errors.length,
    0,
    `eslint 报了 ${errors.length} 个错误：\n` + errors.slice(0, 10).join("\n"),
  );
  assert.ok(!failed || errors.length === 0, "eslint 以非零码退出");
});

// ─────────────────────────────────────────────────────────────────────
// 2 · 规则不许被悄悄关掉
// ─────────────────────────────────────────────────────────────────────

test("★ no-undef 与 no-unused-vars 必须都是 error（不能被关成 off/warn）", () => {
  const src = readConfig();
  for (const rule of ["no-undef", "no-unused-vars"]) {
    // 两种形态都算：字符串 "error" / 数组 ["error", {...}]
    const re = new RegExp(
      `["']${rule}["']\\s*:\\s*(?:["']error["']|\\[\\s*["']error["'])`,
    );
    assert.ok(re.test(src), `${rule} 必须是 "error" —— 关掉就等于门禁没了`);
    // 明确不许出现 off/warn
    const bad = new RegExp(`["']${rule}["']\\s*:\\s*["'](off|warn)["']`);
    assert.ok(!bad.test(src), `${rule} 被设成了 off/warn —— 门禁等于没了`);
  }
});

test("★ 根目录的 .js/.mjs 也必须被 lint（2026-11-20 实测踩到）", () => {
  const src = readConfig();
  // flat config **默认不匹配任何文件** ⇒ 根目录的文件曾完全不受规则约束
  // （实测：`const x = notDefinedAnywhere` 在根目录不报错）。
  assert.ok(
    /files:\s*\[\s*["']\*\.js["']\s*,\s*["']\*\.mjs["']/.test(src),
    "config 必须显式覆盖根目录的 *.js 与 *.mjs —— 否则它们完全不被 lint",
  );
});

test("★ src/ 与 tests/ 都不许被 ignores 掉", () => {
  const src = readConfig();
  const ignoresBlock = src.match(/ignores:\s*\[([\s\S]*?)\]/);
  assert.ok(ignoresBlock, "找不到 ignores 块");
  const ignores = ignoresBlock[1];
  for (const pat of ['"src/**"', '"tests/**"', '"src/**/*"', '"tests/**/*"']) {
    assert.ok(
      !ignores.includes(pat),
      `${pat} 被 ignore 了 ⇒ 那片代码不再被 lint（门禁变摆设）`,
    );
  }
});

test("_archive/ 可以不 lint（是归档的死代码），但必须写明原因", () => {
  const src = readConfig();
  if (src.includes("tests/_archive/**")) {
    assert.ok(
      /_archive[\s\S]{0,400}(归档|死代码|不许删)/.test(src),
      "ignore _archive 必须写明原因（否则后来人会以为它是被 lint 的）",
    );
  }
});

// ─────────────────────────────────────────────────────────────────────
// 3 · npm scripts 必须真的跑 lint
// ─────────────────────────────────────────────────────────────────────

test("★ package.json 必须有 lint 脚本，且 test:all 包含它", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.ok(pkg.scripts?.lint, "必须有 lint 脚本");
  assert.match(pkg.scripts.lint, /eslint/);
  assert.ok(
    pkg.scripts?.["test:all"]?.includes("lint"),
    "test:all 必须先跑 lint —— 否则「一键检查」会绕过它",
  );
});

test("★ eslint 与 eslint-plugin-jsdoc 必须在 devDependencies 里", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.ok(pkg.devDependencies?.eslint, "eslint 必须在 devDependencies（否则干净检出跑不了）");
  assert.ok(
    pkg.devDependencies?.["eslint-plugin-jsdoc"],
    "eslint-plugin-jsdoc 必须在 devDependencies",
  );
});
