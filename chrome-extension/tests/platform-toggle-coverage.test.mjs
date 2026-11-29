/**
 * 设置开关的「覆盖契约」（台账 N246）
 *
 * ## 这份测试守的是什么
 *
 * 设置页有 9 个平台开关，而「多平台共创」的自动目标白名单只有 4 个
 * （`multi-platform-targets.js` 的 `MULTI_PLATFORM_TARGETS`，与 popup 的
 * `MULTI_PLATFORM_UI_TARGETS`、真机侧 `ACTIVE_PLATFORM_IDS` 三边对账）。
 *
 * 开关只在**自动目标**这条链上有消费方：`executeAll` 用 `partitionByEnabled`
 * 把停用站从目标里剔掉。于是：
 *
 *   - 目标 ⊆ 开关   ⇒ 每个能自动发出去的站，用户都能拦；
 *   - 开关 ⊄ 目标   ⇒ 那些开关**对任何行为都没有影响**（关了也不会怎样）。
 *
 * 此前**没有任何测试守右边这条**。今天它成立纯属巧合：4 个目标恰好都有开关。
 * 一旦白名单扩到一个没有开关的站（stepfun 就是现成的候选——它在
 * `src/platforms/` 里有 adapter、在 service-worker 里注册、只是不在目标白名单），
 * `isPlatformEnabled` 的 fail-open（表里没这条键 ⇒ 放行）会**静默**让用户
 * 无法停用该站，而且没有任何测试会红。
 *
 * 这正是台账 N92 的老病根（「开关写进 storage，没有任何消费方」）换了个位置
 * 复发：这次是「目标进了白名单，没有任何开关」。
 *
 * ## 为什么差集要显式登记
 *
 * 「开关比目标多」本身不是缺陷——那些键会真的落盘，等白名单扩过来就生效。
 * 但**多出来的是哪几个**必须白纸黑字写下来：新增/删除时作者得停下来想一想
 * 「我加的这个开关现在有用吗」。不登记的后果是这份差集随时间漂移，
 * 而漂移方向恰好是「越来越多装饰性开关」，没人会注意到。
 *
 * @file
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

import {
  DEFAULT_PLATFORM_FLAGS,
  PLATFORM_TOGGLES,
  partitionByEnabled,
} from "../public/settings-shared.js";
import { MULTI_PLATFORM_TARGETS } from "../src/background/multi-platform-targets.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = resolve(HERE, "..");

const TOGGLE_IDS = PLATFORM_TOGGLES.map((p) => p.id);
const TARGET_IDS = MULTI_PLATFORM_TARGETS.map((t) => t.id);

/**
 * 有设置开关、但**当前不参与**「多平台共创」自动目标的平台。
 *
 * 它们不是「没用」，是「还没轮到」：自动目标白名单受真机活跃站约束
 * （`tests/real-machine/platform-freeze.mjs` 的 `ACTIVE_PLATFORM_IDS`），
 * 冻结站不进执行器。开关仍然保存，等白名单扩过来即刻生效。
 *
 * ⚠️ 改动这个名单 = 宣称「下面这些站现在/不再参与自动目标」，请在提交信息里说明原因。
 */
const TOGGLES_WITHOUT_AUTO_TARGET = Object.freeze([
  "duck",
  "gemini",
  "kimi",
  "longcat",
  "qianwen",
]);

test("每个多平台自动目标都必须有设置开关", () => {
  const missing = TARGET_IDS.filter((id) => !TOGGLE_IDS.includes(id));
  assert.deepEqual(
    missing,
    [],
    `这些站已是自动目标却没有开关，用户无法停用（fail-open 会静默放行）：${missing.join(", ")}`,
  );
});

test("开关集合与自动目标集合的差集必须显式登记", () => {
  const inert = TOGGLE_IDS.filter((id) => !TARGET_IDS.includes(id)).sort();
  assert.deepEqual(
    inert,
    [...TOGGLES_WITHOUT_AUTO_TARGET].sort(),
    "有开关但不在自动目标里的站变了 —— 请同步 TOGGLES_WITHOUT_AUTO_TARGET 并说明原因",
  );
});

test("新增开关必须同时进默认值表（否则后台 fail-open 与设置页显示会不一致）", () => {
  for (const id of TOGGLE_IDS) {
    assert.equal(DEFAULT_PLATFORM_FLAGS[id], true, `${id} 缺少默认值`);
  }
  assert.equal(
    Object.keys(DEFAULT_PLATFORM_FLAGS).length,
    TOGGLE_IDS.length,
    "默认值表与开关表的键数不一致",
  );
});

test("每个自动目标在设置页 HTML 里都有可点的 checkbox", () => {
  const html = readFileSync(resolve(EXT_ROOT, "public/settings.html"), "utf8");
  for (const id of TARGET_IDS) {
    assert.ok(
      html.includes(`id="platform-${id}"`),
      `settings.html 缺少 id="platform-${id}" —— 目标是它，页面上却没有开关`,
    );
  }
});

test("把全部目标关掉 ⇒ 四个站都被 partitionByEnabled 剔到 disabled", () => {
  const allOff = Object.fromEntries(TARGET_IDS.map((id) => [id, false]));
  const { enabled, disabled } = partitionByEnabled(allOff, TARGET_IDS);
  assert.deepEqual(enabled, [], "全关之后不应还有站留在 enabled");
  assert.deepEqual(disabled, TARGET_IDS, "四个目标都应进 disabled");
});

test("只关一个站 ⇒ 只剔除这一个，其余原样保留顺序", () => {
  for (const id of TARGET_IDS) {
    const flags = { [id]: false };
    const got = partitionByEnabled(flags, TARGET_IDS);
    assert.deepEqual(got.disabled, [id], `只关 ${id} 时不该连带影响别的站`);
    assert.deepEqual(
      got.enabled,
      TARGET_IDS.filter((x) => x !== id),
      `关掉 ${id} 后其余站必须保持原顺序`,
    );
  }
});
