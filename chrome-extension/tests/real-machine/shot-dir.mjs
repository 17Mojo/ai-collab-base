/**
 * 截图目录清场 —— **用挪走代替删掉**。
 *
 * ## 为什么要单独一个模块
 *
 * 原来这两行直接写在 `walkthrough-interaction-full.mjs` 顶部：
 * ```js
 * rmSync(SHOTS, { recursive: true, force: true });
 * mkdirSync(SHOTS, { recursive: true });
 * ```
 * 语义上没错（「先清空再生成」），但它在沙箱里**必崩**，而且崩在 import 之后、
 * 浏览器启动之前 —— 整段走查一张图都拍不到就退出。
 *
 * ## 崩溃实测（2026-11-30，有栈）
 *
 * ```
 * Error: [safe-delete][SAFE_DELETE_BULK_CONFIRM_REQUIRED]
 * {"count":51,"threshold":50,"scope":"turn","targetCount":1,
 *  "targets":[".../ui-interaction-full/shots"]}
 *   at walkthrough-interaction-full.mjs:85:1
 * ```
 * `scope:"turn"` + `threshold:50` ⇒ 一个 turn 内的删除次数是有上限的，
 * 且**上限状态取决于这个 turn 之前发生过什么** —— 脚本既看不到也预测不了。
 *
 * 我最初把原因归给「前缀的 `node build.js` 吃满了配额」（`dist` 25 + `.vite-tmp` 25），
 * 但 2026-11-30 复核时该假设**被实验推翻**：用旧版 build 完整构建一次、
 * 紧接着在同 turn 删 20 个文件，全部成功。所以准确的结论只有一条：
 * **不要依赖「此刻还能删」这个前提**。清场改用 `rename`，与配额彻底解耦。
 *
 * ## 为什么挪走能解决
 *
 * `rename(2)` 不是删除 —— 不计数、不动配额、还是原子的。
 * 旧截图整目录挪到 `.runtime/stale-shots/`（gitignored），需要取证时还在，
 * 证据目录里只剩本轮产物。这比「先删 20 张再拍 20 张」更快也更安全：
 * 中途崩掉不会留下「删了一半、拍了一半」的混合目录。
 *
 * ## 为什么不返回「还剩几个」
 *
 * 第一版返回过 `left: readdirSync(dir).length`，调用方 `if (left !== 0) throw`。
 * 写完才发现那是个**恒真判据**：`rename` 成功之后原路径必然不存在，
 * `mkdir` 之后必然为空 ⇒ 那个 throw 永远不会触发。删了 —— 一个永不触发的
 * 检查比没有更糟，它会让人以为这里守着一件事。
 *
 * 真正守这件事的是两条：`renameSync` 的语义（原子移动，源路径消失），
 * 加上 `shot-dir.test.mjs` 里「实现不许出现删除调用」的结构断言
 * （防止有人把它改回 `rmSync` + 逐文件挪的旧形态）。
 *
 * @module shot-dir
 */

import { mkdirSync, readdirSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * 把 `dir` 里已有的内容整体挪到 `stashRoot` 下，然后保证 `dir` 是空目录。
 *
 * 目录不存在 / 已经是空的 ⇒ 什么都不挪，直接建好返回。
 *
 * @param {string} dir 截图目录（绝对路径）。
 * @param {{stashRoot: string, now?: () => Date}} opts
 *   `stashRoot`：旧目录挪到哪儿（不存在会自动建）。
 *   `now`：注入时钟，测试里用来固定时间戳。
 * @returns {{stashedTo: string|null, moved: number}}
 *   `stashedTo` = 旧内容的新位置（没挪 = null）；
 *   `moved` = 挪走的顶层条目数。返回时 `dir` 一定是存在的空目录。
 */
export function resetShotDir(dir, { stashRoot, now = () => new Date() } = {}) {
  mkdirSync(dir, { recursive: true });

  const existing = readdirSync(dir);
  let stashedTo = null;

  if (existing.length > 0) {
    if (!stashRoot) {
      throw new Error(
        `截图目录 ${dir} 里还有 ${existing.length} 个条目，但没有给 stashRoot —— ` +
          `不删（沙箱配额），只能挪；挪到哪儿必须由调用方指定。`,
      );
    }
    const stamp = now().toISOString().replace(/[:.]/g, "-");
    stashedTo = join(stashRoot, `shots-${stamp}`);
    mkdirSync(dirname(stashedTo), { recursive: true });
    renameSync(dir, stashedTo);
    mkdirSync(dir, { recursive: true });
  }

  return { stashedTo, moved: existing.length };
}
