import { test } from "node:test";
import assert from "node:assert/strict";


// ─────────────────────────────────────────────────────────────────────
// 锚的字段完整性（2026-11-21 实测踩到）
//
// 改锚时把多行 `why:` 合并，**连带删掉了下一条锚的 `target` 行**
// ⇒ 全量变异跑到那条时 `m.target` 为 undefined
// ⇒ `m.target.startsWith(...)` 抛 TypeError
// ⇒ **整个检查器崩** ⇒ 后面所有锚都没跑 ⇒ 门禁**静默失效**。
//
// ⇒ 必须有守护：每条锚的必填字段都在。
// ─────────────────────────────────────────────────────────────────────

test("★ 每条变异锚的必填字段都在（缺一条会让整个检查器崩）", async () => {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const src = readFileSync(
    fileURLToPath(new URL("./mutation-check.mjs", import.meta.url)),
    "utf8",
  );

  // 逐行扫：遇到 `name:` 就是一条锚的开始，往后收集**直到下一个 name:**
  // 的字段（内层对象不算 —— 它们缩进更深）。
  const REQUIRED = ["name:", "why:", "target:", "find:", "replace:", "testFile:", "expectTest:"];
  const lines = src.split("\n");
  const bad = [];
  let cur = null;
  const flush = () => {
    if (!cur) return;
    const missing = REQUIRED.filter((k) => !cur.fields.has(k));
    if (missing.length) bad.push(`${cur.name}（缺 ${missing.join(", ")}）`);
    cur = null;
  };
  for (const ln of lines) {
    const nm = ln.match(/^    name: "([^"]+)"/);
    if (nm) {
      flush();
      cur = { name: nm[1], fields: new Set(["name:"]) };
      continue;
    }
    if (!cur) continue;
    // 只收**与 name 同缩进**的字段（4 空格）
    const f = ln.match(/^    ([a-zA-Z]+):/);
    if (f) cur.fields.add(f[1] + ":");
  }
  flush();
  assert.deepEqual(
    bad,
    [],
    `这些变异锚缺字段（缺 target 会让整个检查器崩，后面所有锚都不跑 ⇒ 门禁静默失效）：\n${bad.join("\n")}`,
  );
});

// ─────────────────────────────────────────────────────────────────────
// 清理阶段不许把「绿的结论」变成红的退出码（2026-11-21 实测踩到）
//
// 一轮跑完后 `.mutation-tmp` 里有 **336 个文件**；原先 teardown 用
// 整目录递归删 ⇒ 撞沙箱的 `SAFE_DELETE_BULK_CONFIRM_REQUIRED`(>50)
// ⇒ **在 `finally` 里抛出** ⇒ 214/214 跑完、只存活 1 条，退出码却仍是 **1** ⇒ **门禁假红**。
//
// ⇒ 守护两条：① 不许对 TMP_ROOT 用递归 rm；② 清理失败必须被 catch 住（只警告）。
//
// ⚠️ 本测试第一版**自己绊倒了自己**：扫描正则匹配到了源码里那句**说明性注释**
//    （注释里写了旧写法长什么样）⇒ 一条代码都没问题的文件被判违规。
//    ⇒ 修法：**只扫代码行**（先剥注释），并保留「真代码里出现仍要抓到」的反例。
// ─────────────────────────────────────────────────────────────────────

const RECURSIVE_RM_RX = /rmSync\(\s*TMP_ROOT\s*,\s*\{\s*recursive/;

/** 剥掉 JS 注释（保留 `://` 里的斜杠，免得把 URL 当注释起点）。 */
function stripJsComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

test("★★★ 清理临时目录必须逐文件删，且失败不许掩盖结论", async () => {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const src = readFileSync(
    fileURLToPath(new URL("./mutation-check.mjs", import.meta.url)),
    "utf-8",
  );
  const code = stripJsComments(src);

  // ★ 反例 1：真代码里出现仍然要抓到（否则剥注释就等于把门关死）
  assert.match(
    "  rmSync(TMP_ROOT, { recursive: true, force: true });",
    RECURSIVE_RM_RX,
    "这条正则必须还能认出真代码里的写法",
  );
  // ★ 反例 2：说明性注释不算违规
  assert.doesNotMatch(
    stripJsComments("    // 原先写的是 rmSync(TMP_ROOT, {recursive:true})"),
    RECURSIVE_RM_RX,
    "注释里写了旧写法不该被判违规（第一版就是在这里绊倒的）",
  );

  assert.doesNotMatch(
    code,
    RECURSIVE_RM_RX,
    "不许对 TMP_ROOT 用递归 rmSync：文件数一多就会撞沙箱批量守卫",
  );

  const hits = [...code.matchAll(/removeTree\(TMP_ROOT\)/g)].map((m) => m.index);
  assert.ok(hits.length >= 2, `setup 与 teardown 都要逐文件删（实测只找到 ${hits.length} 处）`);

  // ⚠️ 2026-11-21 晚：原先只要求「有个 catch」。实测证明**不够**——
  // 空的 `catch {}` 一样能让它「不抛、也不说」，于是跑完 `EXIT=0` 却留 238 个文件。
  // ⇒ 现在要求的是：**看 failed 计数并打出来**。
  assert.match(
    code,
    /preClean\.failed > 0/,
    "setup 要检查上一轮残料（删不掉必须说出来，否则会在残料上覆盖拷贝）",
  );
  assert.match(
    code,
    /postClean\.failed > 0/,
    "teardown 要检查 failed（不抛 ≠ 干净：空 catch 会把 238 个文件的残留说成「清完了」）",
  );
  assert.match(
    code,
    /清理 \$\{TMP_ROOT\} 未完成/,
    "清理没干完必须打在控制台上，且明确「不改结论」—— 既不假红、也不谎报干净",
  );
});
