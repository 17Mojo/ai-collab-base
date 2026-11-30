/**
 * `pruneDist` 的行为守护（N257）。
 *
 * ## 为什么这个测试非写不可
 *
 * 抽模块的当天就踩了一次：把 `distDir` 从模块常量改成参数后，递归调用传的是
 * **子目录**，`relative()` 基准跟着下移，`icons/icon16.png` 被算成 `icon16.png`
 * ⇒ 在 `keep` 里找不到 ⇒ **3 个图标被当垃圾删掉**，日志还理直气壮地打印
 * 「已清理 3 个过时产物」。构建没报错、测试没红、只有在 Chrome 里加载扩展的人
 * 才会发现图标没了。
 *
 * 所以第 1 条就是「子目录里的文件必须按含目录的路径比对」。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const { pruneDist } = await import("../dist-prune.cjs");

/** 读同目录附近的源码（结构断言用）。 */
const readSource = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

/** 建一个用完就丢的 dist 目录。 */
function sandbox() {
  return mkdtempSync(join(tmpdir(), "dist-prune-"));
}

/** 在 root 下按相对路径建文件（自动建父目录）。 */
function touch(root, rel) {
  const parts = rel.split("/");
  const dir = join(root, ...parts.slice(0, -1));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(root, rel), "x");
}

function freshLog() {
  return { removed: [], failed: [] };
}

test("★ 子目录里的保留文件不许删（抽模块时踩的基准漂移）", () => {
  const root = sandbox();
  touch(root, "icons/icon16.png");
  touch(root, "icons/icon128.png");
  touch(root, "popup.js");
  const keep = new Set(["popup.js", "icons/icon16.png", "icons/icon128.png"]);

  const log = freshLog();
  pruneDist(root, keep, log);

  assert.deepEqual(log.removed, [], "全部都在 keep 里，一个都不该删");
  assert.deepEqual(
    readdirSync(join(root, "icons")).sort(),
    ["icon128.png", "icon16.png"],
    "★ 图标必须还在 —— 按含目录的路径比对，不是按文件名",
  );
  assert.ok(existsSync(join(root, "popup.js")));
  rmSync(root, { recursive: true, force: true });
});

test("过时文件被删、名字记进 removed", () => {
  const root = sandbox();
  touch(root, "popup.js");
  touch(root, "zz-stale.js");

  const log = freshLog();
  pruneDist(root, new Set(["popup.js"]), log);

  assert.deepEqual(log.removed, ["zz-stale.js"], "删了就得报出名字 —— 否则没人知道 dist 少了东西");
  assert.deepEqual(readdirSync(root), ["popup.js"]);
  rmSync(root, { recursive: true, force: true });
});

test("删空的子目录一并移除；非空的留着且不算失败", () => {
  const root = sandbox();
  touch(root, "gone/a.js");
  touch(root, "icons/icon16.png");

  const log = freshLog();
  pruneDist(root, new Set(["icons/icon16.png"]), log);

  assert.equal(existsSync(join(root, "gone")), false, "清空后的壳目录要移除");
  assert.ok(existsSync(join(root, "icons")), "非空目录必须留着");
  assert.deepEqual(log.failed, [], "ENOTEMPTY 是正常情况，不该记成失败");
  rmSync(root, { recursive: true, force: true });
});

test("空目录 + 空 keep：不抛错，全部清掉", () => {
  const root = sandbox();
  const log = freshLog();
  pruneDist(root, new Set(), log);
  assert.deepEqual(log.removed, []);
  assert.deepEqual(log.failed, []);
  rmSync(root, { recursive: true, force: true });
});

test("★ 结构断言：不许退回整目录 rmSync —— 那是配额被吃光的原因", () => {
  const src = readSource("../dist-prune.cjs");
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.ok(
    !/rmSync\s*\(/.test(code),
    "dist-prune 里出现 rmSync = 回到「整目录删」的老路（N257），" +
      "沙箱每 turn 只有 50 次删除，build 会把配额吃光并让所有 gate 一起崩",
  );
  assert.ok(code.includes("unlinkSync"), "逐文件删要用 unlinkSync");
});
