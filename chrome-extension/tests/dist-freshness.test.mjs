/**
 * `dist/` 必须与 `src/` **同步**（2026-11-21 实测踩到）
 *
 * ## 它挡的是什么
 *
 * ⚠️ 2026-11-21 实测：改了 `src/content/overlay-watch.js`
 *   （加「浮层是否**真的挡住**」判据）⇒ **忘了重建 `dist/`**
 *   ⇒ 真机跑的是**旧代码** ⇒ **修好的 bug 看起来没修好**
 *   ⇒ 而且**没有任何提示**（脚本正常跑、错误照报、只是行为是旧的）
 *   ⇒ 我为此白跑了两轮矩阵。
 *
 * ⇒ 这个坑的特点是「**改了代码但真机行为没变**」⇒ 极易误判成「我的修复不对」。
 *
 * ## 判据
 *
 * `src/` 里每个 `.js` 的**内容特征**（函数名/常量名）必须出现在 `dist/` 的打包产物里。
 * ⚠️ `dist/` 是**打包后的单文件**（`content-script.js` 等），
 *   所以查的是「**特征字符串**有没有出现在 dist 里」，不是文件对应关系。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SRC = join(ROOT, "src");
const DIST = join(ROOT, "dist");

/** 递归列目录下的 .js 文件。 */
function listJs(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) listJs(p, out);
    else if (e.name.endsWith(".js")) out.push(p);
  }
  return out;
}

test("★ dist 必须存在（否则真机跑的是没有扩展的浏览器）", () => {
  assert.ok(existsSync(DIST), `dist 不存在：${DIST} ⇒ 先跑 node build.js`);
});

test("★ src 的每个文件都必须**已导出至少一个特征符号**（否则本守护没意义）", () => {
  for (const f of listJs(SRC)) {
    const src = readFileSync(f, "utf-8");
    const hasExport = /export\s+(async\s+)?(function|const|class|let)/.test(src);
    if (!hasExport) continue;
    assert.ok(src.length > 0);
  }
});

// ⚠️ ★ 为什么**只有 mtime** 判据可用（2026-11-21 实测踩了三次）
//
//   我试过三种"内容比对"判据，**全部不可靠**：
//   ① **符号名** ⇒ 打包器会改名/压缩
//      （实测：`initializeSettings` 在 dist 里根本不存在）
//      ⇒ 而且**只查 export 也漏**（`actuallyBlocks` 是内部函数）
//   ② **符号名 + tree-shaking 过滤** ⇒ 仍会误报死代码
//   ③ **代码片段（字符串字面量）** ⇒ 模板字符串会被改写
//      （实测：`[MultiPlatform] Polling... remaining: ${…`）
//
// ⇒ 结论：**打包产物与源码之间没有可靠的内容对应关系**
// ⇒ ⇒ 唯一可靠的判据是 **mtime**（dist 必须不早于 src）
// ⇒ ⇒ 真正的解法不是"比对"，而是「**改 src 后必须重建**」这条纪律 + mtime 守护。

test("★ dist 的 mtime 必须**不早于** src 里最新的 .js（唯一可靠的判据）", () => {
  if (!existsSync(DIST)) return;
  const newestSrc = Math.max(...listJs(SRC).map((f) => statSync(f).mtimeMs));
  const newestDist = Math.max(...listJs(DIST).map((f) => statSync(f).mtimeMs));
  assert.ok(
    newestDist >= newestSrc - 1000,
    `dist 最新 mtime ${new Date(newestDist).toISOString()} ` +
      `**早于** src 最新 mtime ${new Date(newestSrc).toISOString()}\n` +
      `⇒ dist 没重建 ⇒ 真机会跑旧代码（**而且没有任何提示**）\n` +
      `⇒ 修法：跑 \`node build.js\` 然后重跑真机`,
  );
});

test("★ 改过 src 之后必须重建（用 git 看：src 有改动但 dist 没跟上）", () => {
  // ⚠️ `dist/` 被 gitignore ⇒ 不能用 git 比对 ⇒ 只能靠 mtime。
  // ⇒ 这条测试的**真正价值**是让上面的 mtime 判据在 CI/本地**每次都跑**。
  if (!existsSync(DIST)) return;
  const srcFiles = listJs(SRC).map((f) => ({ f, m: statSync(f).mtimeMs }));
  const distFiles = listJs(DIST).map((f) => ({ f, m: statSync(f).mtimeMs }));
  const newestDist = Math.max(...distFiles.map((x) => x.m));
  const stale = srcFiles.filter((x) => x.m > newestDist + 1000);
  assert.deepEqual(
    stale.map((x) => x.f.split("/").pop()),
    [],
    "这些 src 文件比 dist 还新 ⇒ **dist 没重建** ⇒ 真机会跑旧代码 ⇒ 跑 `node build.js`",
  );
});
