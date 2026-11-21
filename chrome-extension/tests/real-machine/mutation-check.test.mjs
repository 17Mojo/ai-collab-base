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
