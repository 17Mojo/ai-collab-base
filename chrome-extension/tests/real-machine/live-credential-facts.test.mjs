/**
 * 读凭据的**实现只有一份**（N151）
 *
 * ## 它守什么
 *
 * 2026-11-24 之前这段逻辑有两份：
 *   · `l2-platform-auto.mjs` 里的 `readLiveCredentialFacts`
 *   · `login-sample.mjs` 自己抄的一份 `document.cookie` 读法
 *
 * 而 `login-sample.mjs` 的头注释自己就写着「必须一处实现 —— 两处各写一份，迟早会漂移」。
 * **它已经漂了**，代价很具体：
 *
 * | 修好的东西 | l2 驱动 | 采样器 |
 * |---|---|---|
 * | N148 localStorage 侧（deepseek 凭据不在 cookie） | ✅ | ❌ 没读 ⇒ 判 absent |
 * | N150 读失败 ⇒ UNKNOWN | ✅ | ❌ 错误没传 ⇒ 当成读到 0 |
 *
 * ⇒ 采样工件（`login-sample` 的产出）照旧把「看不见」记成「不在」，
 *   而修好的那份只覆盖了真跑链路。**同一件事两个实现，修一半等于没修。**
 *
 * ## 边界（别高估这条守护）
 *
 * 它是静态断言：保证「不再出现第二份实现」与「接线字段都在」，
 * **不保证**读法本身算得对 —— 那由 `login-credential-verdict.test.mjs` 的单测
 * 与真机工件来保。`sampleLoginState` 需要真 page，本仓没有它的行为测试。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (f) => readFileSync(new URL(f, import.meta.url), "utf8");

const CALLERS = ["l2-platform-auto.mjs", "login-sample.mjs"];

test("★ 读凭据不许有第二份实现（两个调用方都必须 import 同一个函数）", () => {
  for (const f of CALLERS) {
    const src = read(`./${f}`);
    assert.match(
      src,
      /import\s*\{[^}]*readLiveCredentialFacts[^}]*\}\s*from\s*"\.\/live-credential-facts\.mjs"/,
      `${f} 必须 import 共享实现 —— 自己抄一份就会再次漂移（N148/N150 都因此漏在采样器之外）`,
    );
    assert.ok(
      !/document\.cookie\.split/.test(src),
      `${f} 里出现了自己的 document.cookie 读法 ⇒ 又抄了一份`,
    );
  }
});

test("★ 共享实现本身要读 cookie 与 localStorage（否则抽出来也没用）", () => {
  const src = read("./live-credential-facts.mjs");
  assert.match(src, /document\.cookie\.split/, "必须读页面 cookie");
  assert.match(src, /Object\.keys\(window\.localStorage/, "必须读 localStorage 键名（N148）");
  assert.ok(
    !/localStorage\.getItem\(/.test(src),
    "不许读 localStorage 的**值**（只采键名）",
  );
  assert.match(src, /return \{ error: `读活凭据失败/, "读失败要返回 error，不许静默变空（N150）");
});

test("★ 采样器必须把 localStorage 侧与读错误一起递给判据", () => {
  const src = read("./login-sample.mjs");
  assert.match(src, /storagePresent:\s*live\.storagePresent/, "必须递 storagePresent");
  assert.match(src, /liveError:\s*live\.error/, "必须递 liveError");
  assert.match(src, /staticError/, "必须递 staticError（不读库时要出声）");
  // 默认不给 staticFp 时必须给出理由，否则「没读」会被当成「库里没有」
  assert.match(
    src,
    /本采样器未读 cookie 库/,
    "不给 staticFp 时必须有明确的 staticError 文案",
  );
});
