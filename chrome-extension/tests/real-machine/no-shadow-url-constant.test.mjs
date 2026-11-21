/**
 * 不许用 `URL` 作顶层常量名（会**遮蔽全局 `URL` 构造函数**）
 *
 * ## 它守什么
 *
 * 这个坑我**踩了两次**（2026-11-21）：
 * ① `tests/real-machine/conv-id-probe.mjs` —— `const URL = argOf("url", ...)`
 *    ⇒ 顶层 `new URL(...)` 抛 `ReferenceError: Cannot access 'URL' before initialization`
 * ② `tests/real-machine/login-one-site.mjs` —— 同样的写法，**同样的错**
 *
 * ⇒ 错法很自然（URL 就是最自然的变量名），但**后果是整个脚本起不来**，
 *   而且报错信息（`Cannot access 'URL' before initialization`）**不指向真正的原因**。
 *
 * ⇒ 用一条静态守护把这类写法挡住。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

test("★ 顶层常量不许叫 `URL`（会遮蔽全局 URL 构造函数）", () => {
  const dir = fileURLToPath(new URL(".", import.meta.url));
  const offenders = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".mjs"))) {
    const src = readFileSync(join(dir, f), "utf8");
    // 顶层 `const URL =` / `let URL =` / `var URL =`
    if (/^\s*(const|let|var)\s+URL\s*=/m.test(src)) {
      offenders.push(f);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `这些文件用 URL 作顶层常量名 ⇒ 会遮蔽全局 URL 构造函数 ⇒ 顶层 new URL(...) 直接抛\n` +
      `ReferenceError: Cannot access 'URL' before initialization（2026-11-21 踩了两次）`,
  );
});
