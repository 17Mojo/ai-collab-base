/**
 * 范例二「已接线」状态的双向绊线（台账 N36，2026-11-22 改为 wired 口径）
 *
 * 这份测试原来的名字是「未接线绊线」：它守的是「代码在、入口无」的诚实标记。
 * 2026-11-22 用户授权接线后，判据翻转——四路入口必须同时存在：
 *   service-worker 分支 / popup UI / 生产目标白名单 / 文档口径。
 * 任何一面被拆掉，这里都红。红的含义是「半接线」，不是误报。
 *
 * 历史保留：文件名不改，是为了让 N36 的旧证据链仍可追溯到同一处守护；
 * 测试内容已从「必须带 @unwired」整体替换为「必须真接线且不许再自称未接线」。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

import { MULTI_PLATFORM_TARGETS } from "../src/background/multi-platform-targets.js";
import { ACTIVE_PLATFORM_IDS } from "./real-machine/platform-freeze.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = resolve(HERE, "..");
const REPO_ROOT = resolve(EXT_ROOT, "..");

const read = (rel) => readFileSync(join(EXT_ROOT, rel), "utf8");
const readRepo = (rel) => readFileSync(join(REPO_ROOT, rel), "utf8");

const FROZEN_IDS = ["stepfun", "kimi", "longcat", "qianwen"];

test("service-worker 必须接上 EXECUTE_MULTI_PLATFORM 并调用执行器", () => {
  const sw = read("src/background/service-worker.js");
  assert.match(sw, /import MultiPlatformExecutor from "\.\/multi-platform-executor\.js";/);
  assert.match(sw, /case "EXECUTE_MULTI_PLATFORM":/);
  assert.match(sw, /multiPlatformExecutor\.executeFullWorkflow\(/);
  assert.match(sw, /resolvePlatformAdapters\(adapters\)/);
});

test("popup 必须有多平台勾选 UI 并发送 EXECUTE_MULTI_PLATFORM", () => {
  const html = read("public/popup.html");
  const js = read("public/popup.js");

  for (const id of [
    "multi-platform-panel",
    "multi-platform-options",
    "multi-platform-topic",
    "execute-multi-platform-btn",
    "multi-platform-result",
  ]) {
    assert.ok(
      html.includes(`data-testid="${id}"`),
      `popup.html 缺少多平台 UI 锚点 ${id}`,
    );
  }
  assert.match(js, /const MULTI_PLATFORM_UI_TARGETS = (?:Object\.freeze\()?\[/);
  assert.match(js, /type: "EXECUTE_MULTI_PLATFORM",/);

  const start = js.indexOf("const MULTI_PLATFORM_UI_TARGETS = [");
  const arrayStart = js.indexOf("[", start);
  const block = js.slice(arrayStart, js.indexOf("]", arrayStart));
  const uiIds = [...block.matchAll(/id: '([^']+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(
    uiIds,
    [...ACTIVE_PLATFORM_IDS].sort(),
    "popup 勾选集必须等于真机活跃白名单",
  );
});

test("生产目标白名单必须与真机活跃站一致", () => {
  const ids = MULTI_PLATFORM_TARGETS.map((t) => t.id).sort();
  assert.deepEqual(ids, [...ACTIVE_PLATFORM_IDS].sort());
  for (const frozen of FROZEN_IDS) {
    assert.ok(
      !ids.includes(frozen),
      `冻结站 ${frozen} 不能出现在多平台生产目标里`,
    );
  }
});

test("实现文件不再带 @unwired 标记", () => {
  const impl = read("src/background/multi-platform-executor.js");
  assert.doesNotMatch(
    impl,
    /^\s*\*\s*@unwired\b/m,
    "已接线却还留着「未接线」标记，读者会被反向误导",
  );
});

test("文档范例二必须写成已接线且不能再声称无法点按", () => {
  const doc = readRepo("docs/APPLICATION-EXAMPLES.md");
  const start = doc.indexOf("## 范例二");
  assert.notEqual(start, -1, "文档里找不到「## 范例二」节");
  const next = doc.indexOf("\n## 范例三", start);
  const section = doc.slice(start, next === -1 ? doc.length : next);

  assert.ok(section.includes("N36"), "必须保留台账编号供追溯");
  assert.ok(section.includes("2026-11-22"), "必须写明接线日期");
  for (const stale of ["未接线", "无法点按触发", "规划态"]) {
    assert.ok(
      !section.includes(stale),
      `范例二仍写着「${stale}」，与已接线现状冲突`,
    );
  }
});

test("构建产物必须包含多平台执行器（构建后）", (t) => {
  const swPath = join(EXT_ROOT, "dist", "service-worker.js");
  if (!existsSync(swPath)) {
    t.skip("dist 未构建，不做产物探测");
    return;
  }
  const built = readFileSync(swPath, "utf8");
  assert.ok(
    built.includes("executeFullWorkflow") || built.includes("MultiPlatformExecutor"),
    "service-worker 产物没有多平台执行器：入口可能没进构建",
  );
});
