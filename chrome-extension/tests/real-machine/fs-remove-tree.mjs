/**
 * 逐文件删目录树 —— **不用递归 rm**，且**把删不掉的东西数出来**。
 *
 * ## 为什么要单独一个模块
 *
 * 它原先只是 `mutation-check.mjs` 里的一个内部函数，于是「清理到底干不干净」
 * 这件事**没法被测试**：那个脚本结尾是 `process.exit(main())`，一 import 就会
 * 把 214 条变异锚全跑一遍。抽出来之后才写得出行为测试
 * （`tests/real-machine/remove-tree-guard.test.mjs`）。
 *
 * ## 为什么要「数出来」而不是「删干净就完事」
 *
 * 2026-11-21 实测：全量变异检查 `EXIT=0`、`214/214 被杀死`，
 * 但 `.mutation-tmp/` 里**还剩 238 个文件**。原因不是删除逻辑写错，
 * 而是**删除失败被静默吞掉了**（旧实现两个 `catch {}` 都是空的）。
 *
 * ⇒ 一次「看起来成功」的清理比一次响亮的失败更危险：
 *   下一轮 setup 会在残料上覆盖拷贝，而人以为「临时目录已经清空」。
 *
 * ⇒ 所以本模块**永不抛错**，只返回 `{removed, failed, failures}`；
 *   **调用方必须检查 `failed`**，否则等于把问题又吞回去一次。
 *
 * ## 为什么不整目录递归删
 *
 * 一轮跑完临时副本有 300+ 文件，整目录递归删会被 WorkBuddy 沙箱的
 * `SAFE_DELETE_BULK_CONFIRM_REQUIRED` **直接拒绝并结束进程** ⇒ 整轮跑不起来。
 * 逐文件删至少不会把进程带走（能删多少删多少，剩余记账）。
 *
 * ## ⚠️ 但逐文件删**并不能删干净**（2026-11-21 实测被自己的错误日志纠正）
 *
 * 沙箱守卫的原话：
 * ```
 * [safe-delete][SAFE_DELETE_BULK_CONFIRM_REQUIRED]
 * {"count":50,"threshold":50,"scope":"turn","targetCount":1}
 * ```
 * `scope:"turn"` ⇒ 阈值是**按轮次累计**的，不是「单次删除的批量」。
 * 所以同一轮里第 51 个删除开始就一律被拒（即使 `targetCount:1`）。
 *
 * ⇒ **结论必须修正**：不存在「把大批量拆成小批量就能绕过」这回事；
 *   一轮跑完留下 200+ 个残料是**预期行为**，不是 bug。
 *   本模块的职责因此是「**如实报数**」，而不是「保证清空」。
 *   真清空只能换一轮来做（或由人批准一次提权）。
 *
 * ⇒ 也**不要**为此关掉 `CODEBUDDY_SAFE_DELETE_ENABLED`：那关掉的是整个守卫。
 *
 * @module fs-remove-tree
 */

import { readdirSync, rmdirSync, rmSync } from "node:fs";
import { join } from "node:path";

/** `failures` 里最多留几条样本——够定位就行，别把整棵树都打印出来。 */
const FAILURE_SAMPLE_LIMIT = 5;

/**
 * 记一次「没删掉」。
 *
 * ## 为什么收敛成一个函数
 *
 * 它原先在两处各写一遍（删文件失败、删目录失败），于是
 * 「计数」和「留样本」有两条独立路径 —— 改坏一处，另一处还能兜住，
 * 变异检查的锚就**杀不死**（实测：只改其中一处的计数，测试照样绿）。
 *
 * 收敛成一个入口之后，「失败必被计数」只有一处可改，锚才有唯一落点。
 *
 * @param {{removed: number, failed: number, failures: string[]}} out
 * @param {string} filePath 失败的路径（文件或目录）。
 * @param {unknown} err 原始错误（只取 `code`，不打整段栈）。
 */
function noteFailure(out, filePath, err) {
  out.failed += 1;
  if (out.failures.length < FAILURE_SAMPLE_LIMIT) {
    out.failures.push(`${filePath}: ${err && err.code ? err.code : String(err)}`);
  }
}

/**
 * 逐文件删除整棵树。
 *
 * **永不抛错**：删不掉的进 `failures`，由调用方决定怎么说。
 *
 * @param {string} dir 要删的根目录（不存在也算成功）。
 * @param {{removed?: number, failed?: number, failures?: string[]}} [acc]
 *   累加器；测试里用它可以一次删多棵树再统一看总数。
 * @returns {{removed: number, failed: number, failures: string[]}}
 *   `removed` = 真的删掉的文件数；`failed` = 没删掉的文件数；
 *   `failures` = 失败样本（最多 5 条，`路径: 原因`）。
 */
export function removeTree(dir, acc) {
  const out = acc ?? { removed: 0, failed: 0, failures: [] };
  if (!out.failures) out.failures = [];
  if (out.removed === undefined) out.removed = 0;
  if (out.failed === undefined) out.failed = 0;

  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    // 目录不存在 ⇒ 没有可删的，算成功。
    return out;
  }

  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      removeTree(full, out);
      continue;
    }
    try {
      rmSync(full, { force: true });
      out.removed += 1;
    } catch (err) {
      noteFailure(out, full, err);
    }
  }

  try {
    rmdirSync(dir);
  } catch (err) {
    // 目录还在 ⇒ 底下一定有没删掉的文件（已计入 failed）；
    // 若一个文件都没失败却删不掉目录，说明 dir 本身不是空/无权限，也算失败。
    if (out.failed === 0) noteFailure(out, dir, err);
  }

  return out;
}
