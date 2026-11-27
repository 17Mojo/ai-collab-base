/**
 * 风格清单与默认值的**跨文件对账**（P2-1 / P2-2）。
 *
 * ## 为什么需要这一层
 *
 * popup 的风格下拉里写死了一份内置清单（后端没起时也得有东西可选），
 * 而后端的真值在 `local-backend/app/db/style_db.py` 的 `PRESET_STYLES`。
 * 同一个事实存了两份，就一定会漂 —— 典型走法：
 *
 * 1. 后端改名 / 加一项，前端不知道 ⇒ 下拉里少一项，或者选了之后后端
 *    查不到这个 profile，静默回落到默认风格 ⇒ **用户选了 A，得到 B**；
 * 2. 前端改了默认值，executor 的兜底还是 `dongyuhui` ⇒ 下拉显示「刀姐」、
 *    实际用的是「董宇辉」。
 *
 * 两种都不会报错，只会让回执对不上。所以这里把三处对起来：
 *
 * - `popup.js` 的 `PRESET_SOUL_PROFILES` ⇄ `style_db.py` 的 `PRESET_STYLES`
 * - `popup.js` 的 `DEFAULT_SOUL_PROFILE` ⇄ `multi-platform-executor.js` 的兜底
 * - `popup.js` 的 `DEFAULT_SOUL_PROFILE` ⇄ `service-worker.js` 的兜底
 *
 * ## 只读源码，不 import
 *
 * `popup.js` 是经典脚本（`document.getElementById` 直接跑），
 * `style_db.py` 是 Python —— 两边都没法在这个测试里 import，
 * 所以按源码文本解析。解析失败就 fail，不静默返回空集
 * （空集对比空集会「通过」，那是假绿）。
 *
 * @file
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";

const HERE = dirname(fileURLToPath(import.meta.url));
const EXT = resolve(HERE, "..");
const REPO = resolve(EXT, "..");

const popupSrc = readFileSync(join(EXT, "public", "popup.js"), "utf-8");
const styleDbSrc = readFileSync(join(REPO, "local-backend", "app", "db", "style_db.py"), "utf-8");
const executorSrc = readFileSync(join(EXT, "src", "background", "multi-platform-executor.js"), "utf-8");
const workerSrc = readFileSync(join(EXT, "src", "background", "service-worker.js"), "utf-8");

/** 从 popup.js 抽出内置风格：[{id, name}] */
function readPresetSoulProfiles() {
  const block = popupSrc.match(/const PRESET_SOUL_PROFILES = Object\.freeze\(\[([\s\S]*?)\]\);/);
  assert.ok(block, "popup.js 里找不到 PRESET_SOUL_PROFILES —— 解析规则要跟着代码改，别静默跳过");
  const items = [...block[1].matchAll(/\{\s*id:\s*['"]([^'"]+)['"]\s*,\s*name:\s*['"]([^'"]+)['"]\s*\}/g)];
  assert.ok(items.length > 0, "PRESET_SOUL_PROFILES 解析出 0 项");
  return items.map((m) => ({ id: m[1], name: m[2] }));
}

/** 从 style_db.py 抽出 PRESET_STYLES：id → display_name */
function readBackendPresets() {
  const block = styleDbSrc.match(/PRESET_STYLES = \{([\s\S]*?)\n\}/);
  assert.ok(block, "style_db.py 里找不到 PRESET_STYLES");
  const out = new Map();
  for (const m of block[1].matchAll(/^\s{4}"([a-z0-9_]+)":\s*\{([\s\S]*?)^\s{4}\}/gm)) {
    const id = m[1];
    const display = m[2].match(/"display_name":\s*"([^"]+)"/);
    assert.ok(display, `${id} 没有 display_name`);
    out.set(id, display[1]);
  }
  assert.ok(out.size > 0, "PRESET_STYLES 解析出 0 项");
  return out;
}

function readDefaultSoulProfile() {
  const m = popupSrc.match(/const DEFAULT_SOUL_PROFILE = ['"]([^'"]+)['"]/);
  assert.ok(m, "popup.js 里找不到 DEFAULT_SOUL_PROFILE");
  return m[1];
}

test("前端内置风格与后端 PRESET_STYLES 是同一批 id（双向，防少项也防多项）", () => {
  const front = readPresetSoulProfiles().map((p) => p.id);
  const back = [...readBackendPresets().keys()];

  assert.deepEqual(
    [...front].sort(),
    [...back].sort(),
    `前端 ${JSON.stringify(front)} vs 后端 ${JSON.stringify(back)}`,
  );
});

test("前端展示名与后端 display_name 一致（改名只改一边 ⇒ 用户看到的和用的是两回事）", () => {
  const back = readBackendPresets();
  for (const { id, name } of readPresetSoulProfiles()) {
    assert.equal(name, back.get(id), `${id} 的展示名对不上`);
  }
});

test("前端不允许重复 id（重复会让下拉出现两个同名项、选中值却不同）", () => {
  const ids = readPresetSoulProfiles().map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length, `重复：${JSON.stringify(ids)}`);
});

test("默认风格必须是内置项之一（否则首屏就选中一个后端可能不存在的 profile）", () => {
  const ids = readPresetSoulProfiles().map((p) => p.id);
  assert.ok(ids.includes(readDefaultSoulProfile()), `默认值不在 ${JSON.stringify(ids)} 里`);
});

test("默认风格与 executor 的兜底值一致（不一致时下拉显示 A、实际用 B）", () => {
  const m = executorSrc.match(/config\.soulProfile \|\| ["']([^"']+)["']/);
  assert.ok(m, "executor 里的 soulProfile 兜底写法变了，测试要跟着改");
  assert.equal(readDefaultSoulProfile(), m[1], "popup 默认值与 executor 兜底不一致");
});

test("默认风格与 service-worker 的兜底值一致（消息没带 soulProfile 时用的是它）", () => {
  const m = workerSrc.match(/soulProfile:\s*message\.soulProfile \|\| ["']([^"']+)["']/);
  assert.ok(m, "service-worker 里的 soulProfile 兜底写法变了，测试要跟着改");
  assert.equal(readDefaultSoulProfile(), m[1], "popup 默认值与 service-worker 兜底不一致");
});

test("★ P2-2：popup 不再把 soulProfile 写死成字面量", () => {
  assert.doesNotMatch(
    popupSrc,
    /soulProfile:\s*['"]dongyuhui['"]/,
    "消息里又出现了硬编码的风格值 —— P2-2 就是修这个",
  );
  assert.match(
    popupSrc,
    /soulProfile:\s*currentSoulProfile\(\)/,
    "执行消息必须用当前选中值",
  );
});
