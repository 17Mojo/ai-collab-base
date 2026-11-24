/**
 * 变异门禁的**判据**：一份测试文件在「未变异」时是什么颜色，以及变异后的代码还能不能解析。
 *
 * ## 为什么单独成模块
 *
 * 这两件事原来写在 `mutation-check.mjs` 的 `main()` 里。脚本末尾是
 * `process.exit(main())`，测试一旦 `import` 它就会**把 260 条变异全跑一遍** ——
 * 所以「判据」必须与「执行」分开，才可能被单测咬住（N151 的规矩：一份实现，两处调用）。
 *
 * ## 它要解决什么
 *
 * 只跑「变异后」一次时，四种完全不同的状态被挤进同一句「存活 / 杀死」：
 *
 * | 现象 | 过去被记成 | 真相 |
 * |---|---|---|
 * | 守护**本来就红** | 「杀死」 | **假杀死**（N156）—— 与变异无关 |
 * | 文件**加载不起来** | 「存活」 | 一条断言都没跑（N155） |
 * | `expectTest` **名字漂移** | 「存活」 | 锚永远不会命中 |
 * | 真跑了、真没红 | 「存活」 | 这才是「守护有洞」 |
 *
 * ⚠️ 四种里只有最后一种是「守护有洞」。前两种方向还是**反的**：
 * 假存活会让人去查；**假杀死让人放心**。
 */

import { spawnSync } from "node:child_process";
import { basename } from "node:path";

/** 基线判定结果。`OK` 是唯一「这条锚有资格谈杀没杀死」的状态。 */
export const BASELINE_VERDICT = {
  OK: "ok",
  LOAD_FAILURE: "load-failure",
  ALREADY_RED: "already-red",
  NAME_DRIFT: "name-drift",
};

/**
 * 这份测试文件是不是**根本没跑起来**。
 *
 * `node --test` 在模块加载失败时，TAP 里那一行 `not ok 1 - …` 后面跟的是
 * **文件路径**，不是测试名。所以判据是「失败项里出现这个文件的 basename」。
 *
 * ⚠️ 这里刻意**不**用 `/\.(mjs|cjs|js)$/` 这种按扩展名判的做法：一条名叫
 * 「xxx.js 必须存在」的用例会让整个文件的锚全部变成「无效」—— **假无效**，
 * 方向同样是错的（它会让真问题再也报不出来，因为门禁先把锚判死了）。
 * 用 basename 严格更强：只有真的点名这个文件才算。
 *
 * @param {{passed?: string[], failed?: string[]}} base
 * @param {string} testFile 锚里写的相对路径，如 `real-machine/foo.test.mjs`
 */
export function loadFailureOf(base, testFile) {
  const failed = base?.failed || [];
  const passed = base?.passed || [];
  const file = basename(String(testFile || ""));
  if (file && failed.some((n) => n.includes(file))) return true;
  // 一条 ok / not ok 都没有：模块顶层就抛了（常见于 import 不存在的文件）
  return passed.length === 0 && failed.length === 0;
}

/**
 * 判定一个锚在**动手变异之前**是否就已经失效。
 *
 * 顺序有意义：加载失败必须最先判 —— 文件没跑起来时 `failed` 里是路径，
 * 拿它去比 `expectTest` 只会得到一堆无意义的结论。
 *
 * @param {{passed?: string[], failed?: string[]}} base 干净沙箱里的基线结果
 * @param {{expectTest: string, testFile: string, name?: string}} anchor
 * @returns {{kind: string, reason: string}} `kind === "ok"` 时 `reason` 为空串
 */
export function classifyBaseline(base, anchor) {
  const passed = base?.passed || [];
  const failed = base?.failed || [];
  const testFile = anchor?.testFile || "";
  const expectTest = anchor?.expectTest || "";

  if (loadFailureOf(base, testFile)) {
    return {
      kind: BASELINE_VERDICT.LOAD_FAILURE,
      reason:
        `（该锚无效）${testFile} 在**干净沙箱**里就跑不起来 —— ` +
        "不是守护有洞，是它依赖运行位置/仓外文件（N155）",
    };
  }
  if (failed.some((n) => n.includes(expectTest))) {
    return {
      kind: BASELINE_VERDICT.ALREADY_RED,
      reason:
        `（该锚无效）「${expectTest}」**未变异时就已经是红的** —— ` +
        "它会把任何变异都报成「杀死」，而它什么也没证明（N156）",
    };
  }
  if (!passed.some((n) => n.includes(expectTest))) {
    return {
      kind: BASELINE_VERDICT.NAME_DRIFT,
      reason:
        `（该锚无效）${testFile} 里**找不到**名字含「${expectTest}」的通过测试 —— ` +
        "锚点漂移或笔误，这条锚永远不会命中",
    };
  }
  return { kind: BASELINE_VERDICT.OK, reason: "" };
}

/**
 * 变异后的代码**还能不能解析**。
 *
 * 为什么必须查这一步：锚的 `find` 只截住半个语句块时，替换后文件会变成语法错误
 * ⇒ 整份测试**加载失败** ⇒ 一条断言都没跑。这种状态会被记成「存活」（更糟时
 * 记成「杀死」），而它既不是守护有洞，也不是守护有效。
 *
 * ⚠️ 不能用 `node --check <file>` 直接判：Node 22 遇到含 `export` 的文件会
 * **静默按 CJS 跳过检查并退出 0**（实测 `export const a = {;` ⇒ exit 0）。
 * 那是个「假通过」，和本模块要防的是同一种病。所以按内容分流：
 *   · 有顶层 import/export ⇒ `--input-type=module --check`，源码走 stdin
 *   · 否则                 ⇒ `--check <file>`（CJS；它不接受 stdin 的 CJS 模式）
 *
 * `mutation-baseline.test.mjs` 里有一条 **canary** 盯着上面这个 Node 行为：
 * 哪天它不再静默放行，那条会红，提示可以简化这里的 ESM/CJS 分流。
 *
 * @param {string} targetAbs 变异文件路径（CJS 分支要读磁盘）
 * @param {string} source 变异后的源码
 * @returns {string} 空串 = 能解析；否则是一行错误摘要
 */
export function syntaxErrorOf(targetAbs, source) {
  const isModule = /^\s*(?:import|export)\b/m.test(source);
  const res = isModule
    ? // ESM：源码从 stdin 过一遍（targetAbs 此刻可能已被改名成 backup）
      spawnSync(process.execPath, ["--input-type=module", "--check"], {
        input: source,
        encoding: "utf-8",
      })
    : spawnSync(process.execPath, ["--check", targetAbs], { encoding: "utf-8" });
  if (res.status === 0) return "";
  const first = `${res.stderr || ""}`
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.startsWith("SyntaxError"));
  return first || "（无法解析，未给出 SyntaxError 行）";
}
