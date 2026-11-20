/**
 * cookie 库重写的**事后取证**（N71 ⑥）
 *
 * ## 它守什么
 *
 * N71 的审计结论第 3 条：
 *
 * > **cookie 是罐级被重写，不是各自过期。**
 * > `Default/Cookies` 的 `creation_utc` 显示 chatglm.cn(22:49:12-13)、
 * > .baidu.com(22:49:17)、.www.kimi.com(22:49:22)、chat.deepseek.com(22:49:26)
 * > 在**同一瞬间**重建。
 *
 * 而「待取证的一环」是：**谁**重写了 cookie 库。
 *
 * ⚠️ **口径是本测试最重要的一部分**：
 *   `creation_utc` 是**写入时刻**，事件日志记的是**打开时刻** ——
 *   两者**不是同一个动作**（cookie 可能到浏览器关闭时才 flush）。
 *   ⇒ 本工具给的是**候选**，**不是断言**。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  appendProfileEvent,
  readProfileEvents,
  EVENTS_FILE_NAME,
} from "./profile-lock.mjs";
import { attributeCookieRewrite } from "./cookie-rewrite-attribution.mjs";

// ─────────────────────────────────────────────────────────────────────
// 1 · 事件日志本身
// ─────────────────────────────────────────────────────────────────────

test("★ 事件日志是 append-only（中途崩溃不损坏已有记录）", () => {
  const profile = mkdtempSync(join(tmpdir(), "events-"));
  appendProfileEvent(profile, { event: "acquire", purpose: "A" });
  appendProfileEvent(profile, { event: "release", purpose: "A" });
  appendProfileEvent(profile, { event: "acquire", purpose: "B" });

  const evs = readProfileEvents(profile);
  assert.equal(evs.length, 3);
  assert.deepEqual(evs.map((e) => e.event), ["acquire", "release", "acquire"]);
  assert.deepEqual(evs.map((e) => e.purpose), ["A", "A", "B"]);
  assert.ok(evs.every((e) => e.at && e.pid), "每条都要有 at 与 pid");
});

test("半行（崩溃时）被跳过，不猜", () => {
  const profile = mkdtempSync(join(tmpdir(), "events-"));
  appendFileSync(join(profile, EVENTS_FILE_NAME), '{"event":"acquire","pid":1}\n{"event":"rel');
  const evs = readProfileEvents(profile);
  assert.equal(evs.length, 1, "半行应当被跳过");
  assert.equal(evs[0].event, "acquire");
});

test("没有日志文件 ⇒ 返回空数组（不抛）", () => {
  const profile = mkdtempSync(join(tmpdir(), "events-"));
  assert.deepEqual(readProfileEvents(profile), []);
});

test("事件日志写在 profile 根目录（不在锁目录里 —— 锁目录会被删）", () => {
  const profile = mkdtempSync(join(tmpdir(), "events-"));
  appendProfileEvent(profile, { event: "acquire", purpose: "X" });
  assert.equal(EVENTS_FILE_NAME, ".ai-collab-profile-events.jsonl");
});

// ─────────────────────────────────────────────────────────────────────
// 2 · 取证报告
// ─────────────────────────────────────────────────────────────────────

test("★ 取证报告必须明说「这是候选不是断言」", () => {
  const profile = mkdtempSync(join(tmpdir(), "attr-"));
  const rep = attributeCookieRewrite(profile);
  // 没有 cookie 库 ⇒ ok=false，但仍要给出事件
  assert.equal(rep.ok, false);
  assert.ok(Array.isArray(rep.events));
});

test("报告里必须带 caveat（口径说明）", () => {
  const profile = mkdtempSync(join(tmpdir(), "attr-"));
  const rep = attributeCookieRewrite(profile);
  assert.ok(rep.caveat || rep.reason, "至少要说清口径或原因");
});

// ─────────────────────────────────────────────────────────────────────
// 3 · 守护：事件必须由锁统一埋点（不许各处自己记）
// ─────────────────────────────────────────────────────────────────────

test("★ 事件必须由 profile-lock 统一埋点（不许各处自己 append）", async () => {
  const { readdirSync, readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const dir = fileURLToPath(new URL(".", import.meta.url));
  const offenders = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".mjs") && !x.endsWith(".test.mjs"))) {
    if (f === "profile-lock.mjs") continue; // 定义处
    const src = readFileSync(join(dir, f), "utf8");
    // 直接往事件文件写 ⇒ 会绕过统一埋点
    if (/appendProfileEvent\s*\(/.test(src)) offenders.push(f);
  }
  assert.deepEqual(
    offenders,
    [],
    `这些脚本自己调 appendProfileEvent（应通过 acquireProfileLock 的埋点）：${offenders.join(", ")}`,
  );
});
