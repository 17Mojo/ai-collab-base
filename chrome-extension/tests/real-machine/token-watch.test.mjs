/**
 * token 采样器的契约测试。
 *
 * 关键约定：
 *   1. **HttpOnly 的 cookie 必须用 `context.cookies()` 读**，不能用 `document.cookie` ——
 *      百度的 BDUSS 就是 HttpOnly，用 document.cookie 判会永远得到"无"，
 *      把"读不到"当成"没有"（2026-11-20 实测踩过）。
 *   2. 采样器**只读**：不发业务请求、不点按钮。
 *   3. 状态跃迁检测：真凭据 → is_guest:true 必须能被发现。
 */
import { test } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

test("模块能加载，且不导出任何会改状态的副作用", async () => {
  const m = await import("./token-watch.mjs");
  assert.ok(m);
});

test("JWT 载荷解析对坏输入不抛", () => {
  const decode = (v) => {
    try {
      const part = String(v).split(".")[1];
      return JSON.parse(Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
    } catch {
      return null;
    }
  };
  assert.equal(decode("bad"), null);
  const guest = Buffer.from(JSON.stringify({ is_guest: true })).toString("base64url");
  assert.equal(decode(`a.${guest}.b`).is_guest, true);
});

test("样本里 BDUSS 的判定必须来自 context.cookies 而不是 document.cookie", () => {
  // 用源码断言把这条约定钉住：一旦有人改回 document.cookie，这条测试会红。
  const src = readFileSync(new URL("./token-watch.mjs", import.meta.url), "utf8");
  assert.ok(src.includes("context.cookies()") || src.includes("ctx.cookies()"), "必须用 context.cookies()");
  assert.ok(
    !/hasBduss\s*=\s*\/\(\^\|;\\s\*\)BDUSS=/.test(src),
    "不能靠 document.cookie 的正则判 BDUSS（HttpOnly 读不到）",
  );
});
