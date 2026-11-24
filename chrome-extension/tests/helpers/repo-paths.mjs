/**
 * 定位**仓库根**下的 `packs/` 目录 —— 从本文件所在目录向上找。
 *
 * ## 为什么不能写死 `../../packs`
 *
 * 原位时 `tests/x.test.mjs` 的 `../../packs` 正好是 `<repo>/packs`。
 * 但在 `mutation-check.mjs` 的临时副本里就错位了：
 *
 * ```
 * 原位        chrome-extension/tests/x.test.mjs   → ../..  = <repo>              ✓
 * 副本        chrome-extension/.mutation-tmp/tests/x.test.mjs → ../.. = chrome-extension/  ✗
 * ```
 *
 * ⇒ `chrome-extension/packs` 不存在 ⇒ 测试抛 ENOENT ⇒ 用例变红
 * ⇒ 变异器认为「变异被杀死」⇒ **假杀**。
 *
 * 这不是假设：`pack-step-types.test.mjs` 与 `extension-wiring.test.mjs`
 * 的两条用例就因为这个原因在副本里恒红，而它们对应的两条变异锚
 * 被记成「杀死」，实际上什么也没验到（2026-11-24 N158 实测）。
 *
 * ## 为什么不用 `EXT_ROOT`（chrome-extension 根）
 *
 * `extension-wiring.test.mjs` 里已经写明了理由：变异检查会在**副本**里改
 * `src/`、`packs/`，用 `EXT_ROOT`（真实工作区）定位会读到**原文件**，
 * 于是副本里的改动对这条用例无效 ⇒ 那条变异永远杀不死。
 * 向上查找正好两边都对：副本里先命中副本自己的 `packs/`（已复制的），
 * 原位时命中真仓库根。
 *
 * ## 找不到就抛错
 *
 * 绝不回退成空路径、也绝不 `skip`：宁可让测试红，也不要静默读不到 ——
 * 静默降级会把「没验到」伪装成「验过了」。
 */

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** 用来判断「这一层是仓库根」的标志文件：存在即认为 packs/ 在此。 */
const MARKER = join("packs", "examples", "external-user-smoke.json");
const HERE = dirname(fileURLToPath(import.meta.url));
const MAX_UP = 8;

/**
 * @returns {string} `packs/` 目录的绝对路径
 */
export function packsDir() {
  let dir = HERE;
  for (let i = 0; i < MAX_UP; i += 1) {
    if (existsSync(join(dir, MARKER))) return join(dir, "packs");
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error(
    `找不到 packs/examples/external-user-smoke.json（已从 ${HERE} 向上查找 ${MAX_UP} 层）。\n` +
      "如果这个文件被改名/移动了，本 helper 的 MARKER 也要跟着改 —— " +
      "否则所有「用真 Pack 跑生产执行器」的用例会一起变成假杀。",
  );
}
