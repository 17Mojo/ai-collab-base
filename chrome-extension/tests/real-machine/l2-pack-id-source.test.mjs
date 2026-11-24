/**
 * 静态守卫：真机驱动「执行哪个 Pack」只能有一个事实源
 *
 * ## 为什么这条要有测试（2026-11-24 真机实测）
 *
 * `l2-platform-auto.mjs` 曾经把 `PACK_ID` 写死成 `xiaohongshu-knowledge-creator`，
 * 而 `PACK_PATH` 只负责「导入哪个文件」和「按谁的步骤算 expectedSends」。
 * 于是：
 *
 *   PACK_PATH=…/external-user-smoke.json
 *   ⇒ 导入冒烟 Pack、执行小红书 Pack（8 步 7 次真实发送）
 *   ⇒ 回执里 `matchesExpected: false`（分母按 1 步算）
 *
 * 一个配置口误，被读成「页面重复发送」—— 这是本项目最怕的假警报形态
 * （发送次数是红线指标）。而且它是**静默**的：日志里「导入结果」与
 * 「触发 Pack」各说各的，不并排看根本发现不了。
 *
 * ⇒ 判据：这个文件里不许再出现「把字面量直接赋给 PACK_ID」的写法。
 *   必须有 `const PACK_ID = PACK_ID_SOURCE.id`，且来源是 PACK_PATH 的
 *   `metadata.pack_id`。
 *
 * 用法：node --test tests/real-machine/l2-pack-id-source.test.mjs
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DRIVER = join(HERE, "l2-platform-auto.mjs");
const src = readFileSync(DRIVER, "utf-8");

test("★ PACK_ID 不许写死：必须由 PACK_PATH 的 metadata.pack_id 派生", () => {
  const hardcoded = /const PACK_ID\s*=\s*["'`]/.exec(src);
  assert.equal(
    hardcoded,
    null,
    "出现了 `const PACK_ID = \"...\"` —— 那会让 PACK_PATH 只影响导入与 expectedSends，" +
      "而执行的是另一个 Pack（2026-11-24 实测踩过：导入冒烟、执行小红书）",
  );

  assert.match(
    src,
    /const PACK_ID\s*=\s*PACK_ID_SOURCE\.id;/,
    "PACK_ID 必须来自 PACK_ID_SOURCE.id（单一事实源）",
  );
});

test("PACK_ID_SOURCE 必须真的读 PACK_PATH 里的 metadata.pack_id", () => {
  // 只断开「写死」还不够：一个 `PACK_ID_SOURCE = { id: "..." }` 的字面量
  // 同样会让两个来源重新分叉。所以要钉住它读的是哪个字段。
  assert.match(
    src,
    /readFileSync\(PACK_PATH[^)]*\)[\s\S]{0,80}metadata\??\.pack_id/,
    "PACK_ID_SOURCE 要从 PACK_PATH 的内容里读 metadata.pack_id",
  );
});

test("回执里要能看出 id 是从哪来的（出问题时不用猜）", () => {
  assert.match(
    src,
    /packIdSource:\s*PACK_ID_SOURCE/,
    "回执必须带上 packIdSource —— 只写 packId 的话，" +
      "「按哪个文件算的 expectedSends」这件事事后无从复核",
  );
});
