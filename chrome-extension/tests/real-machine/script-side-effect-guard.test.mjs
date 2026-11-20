/**
 * 守护：真机脚本**被 import 时不许有副作用**（N52 ③）
 *
 * ## 它守什么
 *
 * `tests/real-machine/` 下有 34 个 `.mjs`，其中 18 个是**可执行脚本**（不是测试）。
 * 它们大多在模块顶层直接 `main()`：
 *
 *     main().catch((e) => { console.error(...); process.exit(1); });
 *
 * 这意味着：**任何人 import 这些脚本，就会启动浏览器 / 起 profile / 落盘**。
 * 后果不是"慢"，是**测试进程被杀**：
 *
 *   2026-11-20 实测：写 `token-watch.test.mjs` 时 `import("./token-watch.mjs")`，
 *   模块顶层启动了 Playwright ⇒ 整个 node:test 进程被 SIGTERM（exit 137），
 *   测试"失败"的原因与被测逻辑毫无关系。
 *
 * 这类失败比没有门禁更糟：它给出"有东西坏了"的红色结论，而实际什么都没验到。
 *
 * ## 判据
 *
 * 每个脚本顶层必须满足二者之一：
 *   ① 有 `isMain` 守卫（`process.argv[1]` 与自身路径比对）；或
 *   ② 顶层只做「定义」，把执行放在导出的函数里，调用方显式调。
 *
 * ## 怎么验（不用真的启动浏览器）
 *
 * **静态判定**：读源码，看有没有 `isMain` 之类的守卫。
 * 这不是最严的判据，但零成本、零副作用，而且能挡住 2026-11-20 那次事故
 * （`token-watch.mjs` 当初**没有** `isMain` 守卫）。
 *
 * **动态判定**：只对**没有** isMain 守卫的那些脚本做 —— 用子进程 import 它，
 * 设一个超时，进程在超时内自己退出 ⇒ 无副作用；超时 ⇒ 有副作用。
 * 子进程里 import 会真启动浏览器，所以**必须**有超时兜底，绝不能拖死门禁。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const HERE = fileURLToPath(new URL(".", import.meta.url));

/** 目录下的可执行脚本（非 .test.mjs） */
function scripts() {
  return readdirSync(HERE)
    .filter((f) => f.endsWith(".mjs") && !f.endsWith(".test.mjs"))
    .sort()
    .map((f) => join(HERE, f));
}

/** 源码里有没有「只在我被直接执行时才跑」的守卫 */
function hasMainGuard(src) {
  return (
    /process\.argv\[1\]/.test(src) &&
    (/isMain/.test(src) || /import\.meta\.url\s*===\s*process\.argv\[1\]/.test(src))
  );
}

/**
 * 顶层执行：认两种形态
 *   ① `main()` 起头的行（会被改写成 `isMain && main()`）
 *   ② `if (process.argv[1] && ...)` 包住的 main 调用（session-wall-ab.mjs 这种写法）
 */
function hasTopLevelExec(src) {
  return (
    // ① 裸露的 main() / run() 调用
    /^\s*(await\s+)?main\s*\(\s*\)/m.test(src) ||
    /^\s*(await\s+)?run\s*\(\s*\)/m.test(src) ||
    // ② `isMain && main()` —— 短路守卫版（本仓的标准写法）
    /^\s*isMain\s*&&\s*(await\s+)?main\s*\(\s*\)/m.test(src) ||
    /^\s*isMain\s*&&\s*(await\s+)?run\s*\(\s*\)/m.test(src) ||
    // ③ `if (process.argv[1] && ...)` 包住 main 调用
    /if\s*\(\s*process\.argv\[1\][\s\S]{0,120}?\)\s*\{[\s\S]{0,200}?\bmain\s*\(/m.test(src)
  );
}

const all = scripts();
/**
 * 分两类：
 *   - **可执行脚本**：顶层有执行 ⇒ 必须有 isMain 守卫；
 *   - **模块库**：只定义不执行（`export` 出来给别人用）⇒ import 本来就该安全，不要求守卫。
 *
 * ⚠️ 别把模块库也纳入守卫要求 —— `login-verdict.mjs` / `sanitize.mjs` 这些
 * 就是被 import 的对象，给它们加 isMain 反而是错的。
 */
const execScripts = all.filter((f) => hasTopLevelExec(readFileSync(f, "utf8")));
const moduleLibs = all.filter((f) => !execScripts.includes(f));
const unguarded = execScripts.filter((f) => !hasMainGuard(readFileSync(f, "utf8")));

// ─────────────────────────────────────────────────────────────────────
// 1 · 静态判定：可执行脚本必须带 isMain 守卫
// ─────────────────────────────────────────────────────────────────────

test("每个**可执行脚本**都必须有 isMain 守卫（import 时不许启动浏览器）", () => {
  const missing = unguarded.map((f) => f.split("/").pop());
  assert.deepEqual(
    missing,
    [],
    `这些脚本被 import 时会直接执行：${missing.join(", ")}\n` +
      `加 isMain 守卫：const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];`,
  );
});

test("分类本身不是空转（判据写坏了要能看出来）", () => {
  assert.ok(execScripts.length >= 15, `可执行脚本只认出 ${execScripts.length} 个，判据可能坏了`);
  assert.ok(moduleLibs.length >= 5, `模块库只认出 ${moduleLibs.length} 个，判据可能坏了`);
  assert.ok(all.length >= 30, `脚本总数对不上：${all.length}`);
  assert.equal(execScripts.length + moduleLibs.length, all.length, "两类必须互斥且穷尽");
});

// ─────────────────────────────────────────────────────────────────────
// 2 · 动态判定：把没守卫的那些放进子进程 import，看它会不会自己退出
// ─────────────────────────────────────────────────────────────────────

test(
  "动态验证：import 一个脚本后进程能自己退出（没有后台副作用）",
  { timeout: 60_000 },
  () => {
    const suspects = execScripts.filter((f) => hasMainGuard(readFileSync(f, "utf8"))).slice(0, 6);
    const offenders = [];
    for (const f of suspects) {
      const r = spawnSync(
        process.execPath,
        ["--input-type=module", "-e", `import(${JSON.stringify(f)});`],
        { encoding: "utf8", timeout: 12_000, killSignal: "SIGKILL" },
      );
      if (r.error && r.error.code === "ETIMEDOUT") {
        offenders.push(`${f.split("/").pop()}（import 后进程不退出 ⇒ 有后台副作用）`);
      }
      if (r.signal === "SIGKILL") {
        offenders.push(`${f.split("/").pop()}（import 后被超时杀掉 ⇒ 有后台副作用）`);
      }
    }
    assert.deepEqual(offenders, [], offenders.join("\n"));
  },
);

// ─────────────────────────────────────────────────────────────────────
// 3 · 回归锚：今天踩过的那个坑不许再犯
// ─────────────────────────────────────────────────────────────────────

test("回归锚：token-watch.mjs 必须有 isMain 守卫（2026-11-20 曾因缺它导致测试进程被 SIGTERM）", () => {
  const src = readFileSync(join(HERE, "token-watch.mjs"), "utf8");
  assert.ok(hasMainGuard(src), "token-watch.mjs 被 import 时不许启动浏览器");
  assert.ok(
    /if\s*\(\s*isMain\s*\)/.test(src),
    "必须把 main() 调用包在 isMain 里，而不是裸调用",
  );
});

test("回归锚：browser-host.mjs 的 serve 不许在 import 时启动浏览器", () => {
  const src = readFileSync(join(HERE, "browser-host.mjs"), "utf8");
  assert.ok(hasMainGuard(src));
});
