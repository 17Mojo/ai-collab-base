/**
 * 冻结闸门的**位置**守护（N74）
 *
 * ## 它守什么
 *
 * 2026-11-20 给 20 个真机脚本补冻结闸门时，把闸门插在了
 * `const args = parseArgs(...)` **之前** —— 而闸门要读 `args.platform`。
 *
 * 这在 JS 里是 **TDZ 错误**（`ReferenceError: Cannot access 'args' before initialization`），
 * 脚本**一启动就崩**。
 *
 * ## 为什么它能藏着这么久
 *
 * 因为**没有单独跑过这些脚本**。闸门在 main 里、而 main 只在被调用时执行 ——
 * 静态检查（`node --check`）看不出运行时顺序错误，单元测试也不碰这些脚本。
 *
 * 真正暴露它的是 N53 要跑 `snapshot-capture.mjs --url=…` 时，
 * 那个脚本**第一次被单独执行** ⇒ 立刻崩。
 *
 * ## 本文件守什么
 *
 * 1. 任何用 `args.xxx` 的闸门调用，其 `args` 的声明必须**在它之前**（同作用域）；
 * 2. 闸门调用必须**在启动浏览器之前**（`launchPersistentContext` / `chromium.launch`）；
 * 3. 用模块级常量（`IDS` / `SITE` / `PLATFORM`）的闸门不受此限（它们在模块顶层求值）。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));

function scripts() {
  return readdirSync(HERE)
    .filter((f) => f.endsWith(".mjs") && !f.endsWith(".test.mjs"))
    .sort()
    .map((f) => join(HERE, f));
}

const all = scripts();

/** 找出脚本里所有 `guardPlatforms({...})` 调用的位置与参数 */
function gateCalls(src) {
  const out = [];
  const re = /guardPlatforms\(\s*\{([\s\S]*?)\}\s*\)/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    out.push({
      index: m.index,
      line: src.slice(0, m.index).split("\n").length,
      args: m[1],
    });
  }
  return out;
}

/** 脚本里 `const args = ` / `let args = ` 的所有出现位置 */
function argsDecls(src) {
  const out = [];
  const re = /^[ \t]*(?:const|let)\s+args\s*=/gm;
  let m;
  while ((m = re.exec(src)) !== null) {
    out.push({ index: m.index, line: src.slice(0, m.index).split("\n").length });
  }
  return out;
}

/** 浏览器启动的位置 */
function launchPositions(src) {
  const out = [];
  const re = /launchPersistentContext|chromium\s*\.\s*launch\s*\(|connectOverCDP/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    out.push({ index: m.index, line: src.slice(0, m.index).split("\n").length });
  }
  return out;
}

/**
 * 找出每个顶层函数的体范围 [起, 止)。
 *
 * ## 为什么需要它
 *
 * 闸门与浏览器启动**通常都在 main() 里**，所以按**文件行号**比较是错的 ——
 * `main` 的**定义**在文件前面，它**体内部**的闸门当然在启动之前，
 * 但行号会显示闸门行号 < 启动行号吗？不一定：闸门在 main 体开头，
 * 启动在 main 体中间，两者行号确实是闸门 < 启动 —— 看起来对。
 *
 * 可一旦某个脚本把启动写在 main **之前**（模块顶层），行号就会骗人。
 * ⇒ 必须按**函数体内的偏移**比。
 *
 * @returns {Array<{name: string, start: number, end: number}>}
 */
function topLevelFunctions(src) {
  const out = [];
  const re = /^(?:async\s+)?function\s+([A-Za-z0-9_$]+)\s*\([^)]*\)\s*\{/gm;
  let m;
  while ((m = re.exec(src)) !== null) {
    // 花括号配平找函数体结束
    let depth = 0;
    let i = m.index + m[0].length - 1;
    let end = src.length;
    for (; i < src.length; i++) {
      if (src[i] === "{") depth++;
      else if (src[i] === "}") {
        depth--;
        if (depth === 0) { end = i + 1; break; }
      }
    }
    out.push({ name: m[1], start: m.index, end });
  }
  return out;
}

/** 位置落在哪个函数体里（顶层代码返回 null） */
function enclosingFunction(funcs, index) {
  for (const f of funcs) {
    if (index >= f.start && index <= f.end) return f;
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────────
// 1 · TDZ：闸门用 args 时，args 必须先声明
// ─────────────────────────────────────────────────────────────────────

test("闸门用 args.* 时，args 的声明必须在它之前（同作用域）", () => {
  const problems = [];
  for (const f of all) {
    const src = readFileSync(f, "utf8");
    const calls = gateCalls(src);
    if (!calls.length) continue;
    const decls = argsDecls(src);

    for (const c of calls) {
      if (!/\bargs\s*[.?]/.test(c.args)) continue; // 不用 args 的闸门不受此限
      if (!decls.length) {
        problems.push(`${f}: 闸门用了 args.* 但脚本里没有 args 声明`);
        continue;
      }
      // 闸门之前必须至少有一个 args 声明
      const before = decls.filter((d) => d.index < c.index);
      if (!before.length) {
        problems.push(
          `${f}:${c.line} 闸门用了 args.* 但 args 在第 ${decls[0].line} 行才声明` +
            ` ⇒ 运行时 TDZ 错误（ReferenceError: Cannot access 'args' before initialization）`,
        );
      }
    }
  }
  assert.deepEqual(problems, [], problems.join("\n"));
});

// ─────────────────────────────────────────────────────────────────────
// 2 · 闸门必须在启动浏览器之前
// ─────────────────────────────────────────────────────────────────────

test("闸门调用必须在启动浏览器之前（按函数体内偏移比，不按文件行号）", () => {
  const problems = [];
  for (const f of all) {
    const src = readFileSync(f, "utf8");
    const calls = gateCalls(src);
    if (!calls.length) continue;
    const launches = launchPositions(src);
    if (!launches.length) continue;
    const funcs = topLevelFunctions(src);

    for (const c of calls) {
      const cFn = enclosingFunction(funcs, c.index);
      for (const l of launches) {
        const lFn = enclosingFunction(funcs, l.index);
        // 只在**同一个函数体**内比较（闸门在 main、启动在别的函数 ⇒ 各管各的）
        if (cFn && lFn && cFn.name !== lFn.name) continue;
        // 同函数体内：闸门必须在启动之前
        if (cFn && lFn && cFn.name === lFn.name && l.index < c.index) {
          problems.push(
            `${f}:${c.line} 闸门在 ${cFn.name}() 里，但浏览器启动（第 ${l.line} 行）更早` +
              ` ⇒ 冻结站的页面已经打开了，闸门再抛错也晚了`,
          );
          break;
        }
        // 闸门在顶层、启动在函数里 ⇒ 顶层代码先执行 ⇒ 也是晚的
        if (!cFn && lFn) {
          problems.push(
            `${f}:${c.line} 闸门在**顶层**代码里，而浏览器启动在 ${lFn.name}() 里` +
              ` ⇒ 顶层先执行，闸门必然晚于启动`,
          );
          break;
        }
      }
    }
  }
  assert.deepEqual(problems, [], problems.join("\n"));
});

// ─────────────────────────────────────────────────────────────────────
// 3 · 盘点不是空转
// ─────────────────────────────────────────────────────────────────────

test("盘点本身不是空转（判据写坏了要能看出来）", () => {
  let gated = 0;
  for (const f of all) {
    if (gateCalls(readFileSync(f, "utf8")).length) gated += 1;
  }
  assert.ok(gated >= 20, `只认出 ${gated} 个带闸门的脚本，判据可能坏了`);
});
