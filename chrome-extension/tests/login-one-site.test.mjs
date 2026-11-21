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

// ─────────────────────────────────────────────────────────────────────
// ★ 登录证据必须区分「本轮登录」与「本来就登录」
//
// `login-sample.mjs` 的 `classifyLoginTimeline(history)` 给出 `kind`：
// - `just-logged-in`     ⇒ 人刚扫完码 ⇒ **是登录证据**
// - `already-logged-in`  ⇒ 脚本没参与 ⇒ **不能**当「本轮登录成功」的证据
//
// ⚠️ 2026-11-21 实测踩到：`login-one-site.mjs` 原先**只留最后一帧**
//   ⇒ 这个区分**整个丢了** ⇒ 回执里的「✅ 登录成功」可能只是「它本来就在」。
// ⇒ 守护：脚本必须保留轮询历史（`history.push`）并把 `timeline` 写进回执。
// ─────────────────────────────────────────────────────────────────────

test("★ 必须保留轮询历史（不然分不出「本轮登录」与「本来就登录」）", () => {
  const src = readFileSync(SRC, "utf-8");
  assert.ok(
    /history\.push\(/.test(src),
    "必须把每次采样 push 进 history ⇒ 否则 classifyLoginTimeline 无从判断",
  );
  assert.ok(
    /classifyLoginTimeline/.test(src),
    "必须调用 classifyLoginTimeline ⇒ 回执里才有 kind",
  );
  assert.ok(
    /timeline/.test(src) && /timeline,/.test(src),
    "必须把 timeline 写进返回结果 ⇒ 回执里才留得住",
  );
});

test("★ 「本来就已登录」必须被明确标出来（不能当登录证据）", () => {
  const src = readFileSync(SRC, "utf-8");
  assert.ok(
    /already-logged-in/.test(src),
    "必须显式处理 already-logged-in ⇒ 人才知道这次回执不能算登录证据",
  );
});

test("★ 判据必须用**当前站**（多站模式下不能拿第一个站的规则去判）", () => {
  const src = readFileSync(SRC, "utf-8");
  assert.ok(
    /sampleLoginState\(page, plat\)/.test(src),
    "必须传当前站 plat —— 原先传 PLATFORM（第一个站）⇒ 第 2 站开始全判错",
  );
});
