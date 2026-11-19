/**
 * 定位实采工件目录 `collaboration/results/real-machine-runs/evidence/`。
 *
 * ## 为什么不能写死相对路径
 *
 * 那些「拿真机工件反验选择器」的测试（`deepseek-clicksend.test.mjs`、
 * `send-control.test.mjs`）如果写成
 *
 *     new URL("../../collaboration/results/.../evidence/x.json", import.meta.url)
 *
 * 在**原位**跑是对的，但在 `mutation-check.mjs` 的临时副本里就错位了：
 * 变异器把 `tests/` 与 `src/` 复制到 `chrome-extension/.mutation-tmp/` 下再跑，
 * 于是 `../../collaboration` 解析成 `chrome-extension/collaboration` —— 不存在。
 *
 * ## 为什么这件事要紧（不是洁癖）
 *
 * 读不到文件 ⇒ 测试抛 ENOENT ⇒ 那条用例变红 ⇒ 变异器认为「变异被杀死」。
 * 但它是**因为找不到文件**才红的，跟被测逻辑毫无关系 —— 这是**假杀**。
 * 假杀比没门禁更糟：它给出「守护有效」的绿色结论，而实际什么都没验到。
 * 2026-11-19 N65 就踩了：N64 那条「工件反验」变异锚当时是假杀的。
 *
 * ## 解法
 *
 * 从本文件所在目录向上找，直到找到**含 evidence 目录**的那一层。
 * 原位时命中 `<repo>/collaboration/...`，临时副本里向上多走一层同样命中。
 * 找不到就抛错——**绝不回退成空路径**：宁可让测试红，也不要静默读不到。
 */

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REL = join("collaboration", "results", "real-machine-runs", "evidence");
const HERE = dirname(fileURLToPath(import.meta.url));
const MAX_UP = 8;

/**
 * @returns {string} evidence 目录的绝对路径
 */
export function evidenceDir() {
  let dir = HERE;
  for (let i = 0; i < MAX_UP; i += 1) {
    const candidate = join(dir, REL);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(`找不到 ${REL}（已从 ${HERE} 向上查找 ${MAX_UP} 层）`);
}

/**
 * @param {string} name - 工件文件名
 * @returns {string} 工件绝对路径
 */
export function evidencePath(name) {
  return join(evidenceDir(), name);
}
