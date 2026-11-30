/**
 * `dist/` 的精确清理 —— 只删「这一轮没产出」的文件。
 *
 * ## 为什么从 `build.js` 里抽出来
 *
 * `build.js` 是**顶层直接执行**的脚本（import 就会真的构建一遍），所以里面那个
 * `pruneDist` 函数的正确性**没法被测试**，只能靠人手注入假产物去试一次。
 * 抽成模块之后才有 `dist-prune.test.mjs` —— 和当年 `fs-remove-tree.mjs`
 * 从 `mutation-check.mjs` 里抽出来是同一个理由。
 *
 * ## 为什么是「精确清理」而不是整目录清空
 *
 * 沙箱的 safe-delete 守卫有配额，超了直接抛错并结束进程。实测栈（N256）：
 * ```
 * [safe-delete][SAFE_DELETE_BULK_CONFIRM_REQUIRED]
 * {"count":51,"threshold":50,"scope":"turn","targetCount":1,
 *  "targets":[".../ui-interaction-full/shots"]}
 * ```
 * 而同一条命令的前缀 `node build.js` 当时正在做两处整目录 `rmSync`。
 *
 * ## ⚠️ 但「是 build 把配额吃掉的」**没有证实**（2026-11-30 复核）
 *
 * 复跑实验：用旧版 build.js 完整构建一次，紧接着在同一 turn 里逐文件删 20 个
 * ⇒ **全部成功，没有报错**。所以「dist 25 + .vite-tmp 25 = 正好 50、余量 0」
 * 只是我当初对着 `count:51` 反推出来的**假设**，不是观测。
 *
 * ⇒ 能确认的只有一件事：**配额的当前状态在脚本里不可预测**。
 *   它取决于这个 turn 之前发生过什么，而脚本不知道也不需要知道。
 *   所以「我这个脚本需要删 N 个文件」这种前提本身就不该存在 ——
 *   能不删就不删，要清场就 `rename`（移动不计数）。
 *
 * ## 为什么两个 catch 都不许空着
 *
 * 实测 `rmdirSync` 被沙箱 broker 拒绝时抛的是**普通 `Error`、没有 `code`**
 * （`[safe-delete] broker denied delete: path=…`）。`catch {}` 会把它咽掉，
 * 于是 dist 里留一堆空壳而构建日志一片绿 —— 「看起来成功」比响亮失败更糟。
 * 所以：`ENOTEMPTY` 视为正常（里面还有要保留的文件），其余一律记账。
 *
 * @module dist-prune
 */

const { readdirSync, rmdirSync, unlinkSync } = require("node:fs");
const { resolve, relative, sep } = require("node:path");

/**
 * 清掉 `distDir` 里不在 `keep` 中的文件，并移除随之变空的目录。
 *
 * **永不抛错**：失败项记进 `log.failed`，由调用方决定怎么说。
 *
 * ## `root` 为什么必须单独传（2026-11-30 抽模块时踩的）
 *
 * 在 `build.js` 里这段代码曾用模块常量 `distDir` 算相对路径。抽出来之后
 * `distDir` 变成**参数**，而递归调用传的是子目录 ⇒ `relative()` 的基准跟着下移，
 * `icons/icon16.png` 算成 `icon16.png`，在 `keep` 里找不到 ⇒ **3 个图标被当垃圾删掉**。
 * 构建日志还理直气壮地打印「已清理 3 个过时产物：icon128.png, icon16.png, icon48.png」。
 *
 * ⇒ 基准目录在递归中必须不变，所以单独一个 `root` 参数，只有最外层默认等于 `distDir`。
 *
 * @param {string} dir 当前遍历到的目录（绝对路径）
 * @param {Set<string>} keep 本轮产出的相对路径集合（**正斜杠**，与 `produced` 一致）
 * @param {{removed: string[], failed: string[]}} log 记账（调用方传入，函数内累加）
 * @param {string} [root] 相对路径的基准（产物根目录）；递归时原样传下去
 */
function pruneDist(dir, keep, log, root = dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name);
    const rel = relative(root, full).split(sep).join("/");

    if (entry.isDirectory()) {
      pruneDist(full, keep, log, root);
      try {
        rmdirSync(full);
      } catch (err) {
        // ENOTEMPTY = 里面还有要保留的文件，正常。其余（含 broker 拒绝）必须说出来。
        if (!err || err.code !== "ENOTEMPTY") {
          log.failed.push(`目录 ${rel} 未清理：${(err && err.message) || err}`);
        }
      }
      continue;
    }

    if (keep.has(rel)) continue;
    try {
      unlinkSync(full);
      log.removed.push(rel);
    } catch (err) {
      log.failed.push(`文件 ${rel} 未清理：${(err && err.message) || err}`);
    }
  }
}

module.exports = { pruneDist };
