import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync, chmodSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { removeTree } from "./fs-remove-tree.mjs";

/**
 * `removeTree` 的**行为**守护。
 *
 * 这些测试能存在，是因为实现已经从 `mutation-check.mjs` 里抽出来了 ——
 * 那个脚本结尾是 `process.exit(main())`，一 import 就会把 214 条变异锚全跑一遍。
 *
 * ## 要守住的两件事
 *
 * ① **删干净**（正常路径）：嵌套目录 + 多文件，`removed` 数对得上、目录真的消失。
 * ② **删不干净时必须说**：这是 2026-11-21 实测踩到的真缺陷 ——
 *    旧实现两个 `catch {}` 空吞，跑完 `EXIT=0`、`214/214` 全杀，
 *    而 `.mutation-tmp/` 里**还剩 238 个文件**。
 *    ⇒ 一次「看起来成功」的清理，比一次响亮的失败更危险。
 */

/** 建一棵小树：`root/a.txt`、`root/sub/b.txt`、`root/sub/deep/c.txt`。 */
function makeTree() {
  const root = mkdtempSync(join(tmpdir(), "removetree-"));
  mkdirSync(join(root, "sub", "deep"), { recursive: true });
  writeFileSync(join(root, "a.txt"), "a");
  writeFileSync(join(root, "sub", "b.txt"), "b");
  writeFileSync(join(root, "sub", "deep", "c.txt"), "c");
  return root;
}

test("★★ 正常树：删干净且数得对（3 个文件）", () => {
  const root = makeTree();

  const res = removeTree(root);

  assert.equal(res.failed, 0, `不该有失败，样本：${res.failures.join("；")}`);
  assert.equal(res.removed, 3, "三个文件都要真的删掉（数错了就说明遍历漏了层）");
  assert.equal(existsSync(root), false, "根目录也必须被删掉，不能只删文件留空壳");
});

test("★ 目录本来就不存在：算成功，不抛", () => {
  const res = removeTree(join(tmpdir(), "removetree-does-not-exist-" + Date.now()));
  assert.equal(res.failed, 0);
  assert.equal(res.removed, 0);
});

test("★★★ 删不掉时必须报数（不许像旧实现那样静默吞掉）", (t) => {
  // root 无视目录权限 ⇒ 这个测试造不出「删不掉」。
  if (typeof process.getuid === "function" && process.getuid() === 0) {
    t.skip("以 root 运行时目录权限不生效，造不出 unlink 失败");
    return;
  }

  const root = makeTree();
  const locked = join(root, "sub");

  // 去掉 `sub` 的写权限 ⇒ unlink **直接挂在 sub 下的条目**会 EACCES
  // （删除权限在父目录上，不在文件上）。
  chmodSync(locked, 0o500);

  try {
    const res = removeTree(root);

    assert.ok(
      res.failed > 0,
      "文件删不掉就必须计入 failed —— 这就是 238 个文件被说成「已清理」的那条路",
    );
    // 能删掉的是 2 个：根下的 a.txt，以及 sub/deep/c.txt
    //（`deep` 自己还有写权限，所以 c.txt 删得掉）；
    // 「删不掉」有 2 条：sub/b.txt（父目录不可写），和 sub/deep ——
    // 从 sub 里摘掉这个条目同样要 sub 可写 ⇒ 也是 EACCES，不是 ENOTEMPTY。
    assert.equal(res.removed, 2, "能删的照删：数是「真的删掉了几个」，不是「尝试了几个」");
    assert.ok(res.failures.length > 0, "失败必须留样本，不然只看到一个数字没法定位");
    assert.match(res.failures[0], /EACCES|EPERM/, "样本里要带 errno，别只写「失败了」");
    // ★ 这条才是「静默吞掉」的真正守卫：两个数必须对得上。
    //   旧实现把计数写在两处（删文件 / 删目录），改坏一处另一处还能兜住
    //   ⇒ 数字小报，却依然「看起来正常」。收敛成 noteFailure 后才守得住。
    assert.equal(
      res.failed,
      res.failures.length,
      "每一个记下来的失败都必须被计数（数字小报 = 清理会说「差不多干净了」）",
    );
    assert.equal(existsSync(root), true, "没删干净时目录应该还在（而不是被谎报删掉）");
  } finally {
    // 复原权限再清干净，免得把这棵残树留给后面的测试/工作区。
    chmodSync(locked, 0o700);
    const cleanup = removeTree(root);
    assert.equal(cleanup.failed, 0, `测试自己收尾也要清干净，样本：${cleanup.failures.join("；")}`);
  }
});

test("★★ 多棵树共用一个累加器（调用方一次看总数）", () => {
  const a = makeTree();
  const b = makeTree();
  const acc = { removed: 0, failed: 0, failures: [] };

  removeTree(a, acc);
  removeTree(b, acc);

  assert.equal(acc.failed, 0);
  assert.equal(acc.removed, 6, "两棵树各 3 个文件，累加器要能跨树累计");
  assert.equal(existsSync(a), false);
  assert.equal(existsSync(b), false);
});
