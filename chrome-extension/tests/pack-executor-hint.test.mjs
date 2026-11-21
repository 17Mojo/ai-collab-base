/**
 * `assertAIStepSucceeded` 的**措辞**守护
 *
 * ## 它挡的是什么
 *
 * ⚠️ 2026-11-21 实测（stepfun）：内容脚本的 `response.error` 已经带着
 *   **它自己的**完整解释：
 *   「**站点生成卡住**（站点显示「正在准备资源」）——消息**已经发出去了**……」
 *   而 `hint` 又按**同一个错误码**给了一段几乎一样的解释
 *   ⇒ ⇒ 拼起来是**同一句话说两遍**。
 *
 * ⇒ 而且默认兜底那句「如果那个网站要求先登录，请先在页面上登录再重试」
 *   在这个场景里**完全错误**（我们**已登录**，消息**也已发出**）
 *   ⇒ 还会诱发**无效副作用**（让人反复重登）。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../src/background/pack-executor.js", import.meta.url));

test("★ 「站点生成卡住」必须有**专属提示**（不许落进「请先登录」兜底）", () => {
  const src = readFileSync(SRC, "utf-8");
  assert.ok(
    /SITE_GENERATION_STUCK:/.test(src),
    "HINT_BY_CODE 里必须有 SITE_GENERATION_STUCK",
  );
  const i = src.indexOf("SITE_GENERATION_STUCK:");
  // ★ 只取**这一条条目本身**（到下一个 `};` 为止）⇒ 别把后面的注释扫进来
  //   （注释里提到「请先登录」是**在解释历史**，不是在提示）
  const end = src.indexOf("};", i);
  const block = src.slice(i, end);
  assert.ok(
    !/请先在页面上登录/.test(block),
    "★ 专属提示里**不许**出现「请先登录」—— 我们已登录，消息也已发出",
  );
  assert.ok(
    /别重发/.test(block),
    "必须说清「别重发」（重发无效，还烧额度）",
  );
});

test("★ 同一件事**不许说两遍**（hint 已被 error 覆盖时不重复拼）", () => {
  const src = readFileSync(SRC, "utf-8");
  assert.ok(
    /hintAlreadyInError/.test(src),
    "必须有「hint 已经在 error 里」的判据",
  );
  assert.ok(
    /hintAlreadyInError\s*\?/.test(src),
    "必须用条件分支决定拼不拼 hint",
  );
});

test("★ 判据要用**结论标记**而不是整串比较（文案会变）", () => {
  const src = readFileSync(SRC, "utf-8");
  assert.ok(
    /includes\("\*\*站点生成卡住\*\*"\)/.test(src),
    "★ 必须匹配**结论标记**「**站点生成卡住**」⇒ 文案改字不影响",
  );
});
