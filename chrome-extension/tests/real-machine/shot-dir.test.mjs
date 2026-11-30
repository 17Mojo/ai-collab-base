/**
 * `resetShotDir` 的行为守护（N256）。
 *
 * ## 为什么这几条值得单独写
 *
 * 它守的是一条**在真机上会崩、在真机上才看得出来**的路径：截图清场。
 * 单测能覆盖的是它的判据，覆盖不到沙箱配额本身 —— 但配额那部分已经由
 * 实测栈钉在 `shot-dir.mjs` 的注释里，这里守的是「别再退回删除」。
 *
 * 三条不变量：
 *   1. 挪完之后目录必须是空的（否则证据目录会混两轮截图）；
 *   2. 全程**不出现删除调用**（`rmSync` / `unlinkSync` / `rmdirSync`）——
 *      一旦有人「优化」成 rm，沙箱里就会 100% 崩，而本地跑不出来；
 *   3. 没给 `stashRoot` 时必须**抛错**，不能默默把旧图删了。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resetShotDir } from "./shot-dir.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));

/** 建一个用完就丢的根目录。 */
function sandbox() {
  return mkdtempSync(join(tmpdir(), "shot-dir-"));
}

test("空目录 / 不存在的目录：直接建好，不挪任何东西", () => {
  const root = sandbox();
  const shots = join(root, "shots");
  const stash = join(root, "stale");

  const res = resetShotDir(shots, { stashRoot: stash });

  assert.equal(res.stashedTo, null, "没有旧内容就不该产生 stash 目录");
  assert.equal(res.moved, 0);
  assert.deepEqual(readdirSync(shots), [], "目标目录必须存在且为空");
  rmSync(root, { recursive: true, force: true });
});

test("★ 有旧截图：整目录挪走，原目录必须空，旧图文件数一致", () => {
  const root = sandbox();
  const shots = join(root, "shots");
  mkdirSync(shots, { recursive: true });
  for (const n of ["01-a.png", "02-b.png", "03-c.png"]) {
    writeFileSync(join(shots, n), "png");
  }
  const stash = join(root, "stale");

  const res = resetShotDir(shots, { stashRoot: stash });

  assert.equal(res.moved, 3);
  assert.deepEqual(readdirSync(shots), [], "★ 原目录必须空 —— 留一张就是把旧图带进本轮证据目录");
  assert.ok(res.stashedTo, "必须给出旧内容的新位置");
  assert.deepEqual(
    readdirSync(res.stashedTo).sort(),
    ["01-a.png", "02-b.png", "03-c.png"],
    "旧图要一张不少地留在 stash 里 —— 挪不是删",
  );

  // stash 目录本身要跟着调用方的 stashRoot 走，不能飘到别处。
  assert.ok(res.stashedTo.startsWith(stash), `stash 应落在 ${stash} 下，实际 ${res.stashedTo}`);
  rmSync(root, { recursive: true, force: true });
});

test("连续两轮：第二轮也能把上一轮的挪走（时间戳不撞车）", () => {
  const root = sandbox();
  const shots = join(root, "shots");
  const stash = join(root, "stale");
  mkdirSync(shots, { recursive: true });
  writeFileSync(join(shots, "01-a.png"), "png");

  const first = resetShotDir(shots, { stashRoot: stash, now: () => new Date("2026-11-30T00:00:00Z") });
  writeFileSync(join(shots, "01-a.png"), "png");
  const second = resetShotDir(shots, { stashRoot: stash, now: () => new Date("2026-11-30T00:00:01Z") });

  assert.ok(first.stashedTo);
  assert.ok(second.stashedTo);
  assert.notEqual(first.stashedTo, second.stashedTo, "两轮必须落在不同目录，否则 rename 会失败");
  assert.deepEqual(readdirSync(shots), [], "第二轮也必须把目录清空");
  assert.equal(readdirSync(stash).length, 2, "两轮的旧图都该留得住");
  rmSync(root, { recursive: true, force: true });
});

test("没给 stashRoot 而有旧内容：必须抛错，不许默默删掉", () => {
  const root = sandbox();
  const shots = join(root, "shots");
  mkdirSync(shots, { recursive: true });
  writeFileSync(join(shots, "01-a.png"), "png");

  assert.throws(
    () => resetShotDir(shots, {}),
    /stashRoot/,
    "没有 stashRoot 就删掉旧图 = 静默破坏证据，必须响",
  );
  assert.deepEqual(readdirSync(shots), ["01-a.png"], "抛错之前不许动过任何东西");
  rmSync(root, { recursive: true, force: true });
});

test("★ 结构断言：实现里不许出现删除调用（rmSync / unlinkSync / rmdirSync）", () => {
  const src = readFileSync(join(HERE, "shot-dir.mjs"), "utf8");
  // 去掉注释再判，否则本文件头部解释「原来是 rmSync」会把断言呛死。
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

  for (const banned of ["rmSync", "unlinkSync", "rmdirSync", "rm("]) {
    assert.ok(
      !code.includes(banned),
      `shot-dir.mjs 的实现里出现了 ${banned} —— 沙箱每 turn 只有 50 次删除，` +
        `build 已经吃掉全部配额，这里再删一次就必崩（实测栈见模块注释）。要用 rename。`,
    );
  }
  assert.ok(code.includes("renameSync"), "清场必须走 renameSync");
});

test("★ 接线断言：走查脚本必须用 resetShotDir，且不许自己 rmSync 截图目录", () => {
  const src = readFileSync(join(HERE, "walkthrough-interaction-full.mjs"), "utf8");
  assert.match(src, /resetShotDir\(SHOTS,/, "走查脚本必须调 resetShotDir(SHOTS, …)");

  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.ok(!/rmSync\(\s*SHOTS/.test(code), "不许再对 SHOTS 做 rmSync（那就是 N256 的原始形态）");
});
