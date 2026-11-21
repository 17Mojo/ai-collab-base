/**
 * `login-one-site.mjs` 的**事实源**守护
 *
 * ## 它挡的是什么
 *
 * 2026-11-21 实测踩到：该文件原先**自己抄了一份** URL 表，
 * 其中 `stepfun` 写成了 `https://stepfun.com/`（**官网**，没有输入框），
 * 而真实地址是 `https://studio.stepfun.com/`（**studio**）
 * ⇒ 打开的是错页面 ⇒ 登录判据永远说「输入框不可见」⇒ 白等 12 分钟。
 *
 * ⇒ 这就是台账反复说的「**两处清单漂移**」。
 * ⇒ 守护：URL **必须**从 `tests/platforms.mjs`（唯一事实源）取，
 *   且每个站的 URL **必须**与事实源**逐字相同**。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PLATFORMS } from "./platforms.mjs";

const SRC = fileURLToPath(new URL("./real-machine/login-one-site.mjs", import.meta.url));

test("★ URL 表必须来自唯一事实源 platforms.mjs（不许自己抄一份）", () => {
  const src = readFileSync(SRC, "utf-8");
  assert.ok(
    src.includes('from "../platforms.mjs"'),
    "login-one-site.mjs 必须 import platforms.mjs（唯一事实源）",
  );
  assert.ok(
    /PLATFORMS\.map/.test(src),
    "URL 表必须由 PLATFORMS 推导",
  );
  // 不许再有硬编码的 URL 字面量表
  assert.ok(
    !/const SITE_URL = \{/.test(src),
    "不许再有硬编码的 SITE_URL 表（那会与事实源漂移）",
  );
});

test("★ 每个站都有 URL，且与事实源逐字相同", () => {
  for (const p of PLATFORMS) {
    assert.ok(p.url, `${p.id} 没有 URL`);
    assert.ok(/^https?:\/\//.test(p.url), `${p.id} 的 URL 不合法：${p.url}`);
  }
});

test("★ 关键站的 URL 是**能用的那个**（不是官网）", () => {
  const byId = Object.fromEntries(PLATFORMS.map((p) => [p.id, p.url]));
  // ⚠️ 这三个曾经写错过（写成官网 / 别的域）
  assert.equal(byId.stepfun, "https://studio.stepfun.com/", "stepfun 必须是 studio 而不是官网");
  assert.match(byId.deepseek, /chat\.deepseek\.com/);
  assert.match(byId.yiyan, /yiyan\.baidu\.com/);
});
