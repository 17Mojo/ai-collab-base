/**
 * reply-probe.mjs 的 TARGETS 表守护（2026-12-02）
 *
 * ## 为什么需要这个测试
 *
 * `reply-probe.mjs` 的整张表是「平台 → 怎么找到它」的映射：源 id、标签页 URL
 * 模式、回执文件名、对应台账条目。这四样里任何一样写错，探针都**不会报错**，
 * 只会给出一个看起来正常的失败：
 *
 *   - `sourceId` 写错 → registry 查不到 → 报「没有『完成』回执」→ 你以为是没登录
 *   - `tabUrlPattern` 和 catalog 的 host 漂移 → `chrome.tabs.query` 查不到 →
 *     报「没有标签页，先打开并登录」→ 你跑去重开标签页，白折腾
 *   - `outFile` 重名 → 两个平台的回执互相覆盖，而后一个还带着前一个的字段
 *   - `gapId` 不存在 → 回执里的 `gap` 字段指向一个台账里没有的编号
 *
 * 这四种都属于「探针自己在骗人」，比探针跑不动更坏：跑不动你知道要修，
 * 跑出来一个合理的错误你会去修错的东西。
 *
 * ## 这里守什么
 *
 *   1. 每个 target 的 sourceId 必须真实存在于 `SOURCE_CATALOG`；
 *   2. tabUrlPattern 必须真的覆盖该源在 catalog 里声明的 host；
 *   3. outFile 唯一、是 .json、且只写平铺文件名（不许 `../` 逃出 evidence 目录）；
 *   4. gapId 必须能在 `known_gaps.json` 里找到；
 *   5. `parsePlatformArg` 缺省 duck、认 gemini、遇到未知值**抛错而不是静默回落**。
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { SOURCE_CATALOG } from "../public/source-catalog.js";
import { REPLY_TARGETS, parsePlatformArg, ProbeRefused } from "./real-machine/reply-probe.mjs";

const KNOWN_GAPS = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../known_gaps.json", import.meta.url)), "utf8"),
);
const GAP_IDS = new Set(KNOWN_GAPS.gaps.map((g) => g.id));
const CATALOG_BY_ID = new Map(SOURCE_CATALOG.map((s) => [s.id, s]));

test("每个可探平台的 sourceId 都真实存在于源目录", () => {
  for (const [key, target] of Object.entries(REPLY_TARGETS)) {
    assert.ok(
      CATALOG_BY_ID.has(target.sourceId),
      `目标 ${key} 的 sourceId=${target.sourceId} 在 SOURCE_CATALOG 里找不到 —— registry 永远查不到它，探针会误报「没有完成回执」`,
    );
  }
});

test("标签页 URL 模式必须真的覆盖该源声明的 host", () => {
  for (const [key, target] of Object.entries(REPLY_TARGETS)) {
    const spec = CATALOG_BY_ID.get(target.sourceId);
    const hosts = spec.hosts?.length ? spec.hosts : [spec.host];
    for (const host of hosts) {
      assert.ok(
        target.tabUrlPattern.includes(host),
        `目标 ${key} 的 tabUrlPattern=${target.tabUrlPattern} 不覆盖源目录里的 host=${host} —— chrome.tabs.query 会查不到标签页，探针会误报「先打开并登录」`,
      );
    }
    assert.match(target.tabUrlPattern, /^https:\/\//, `目标 ${key} 的模式必须带协议头`);
    assert.ok(target.tabUrlPattern.includes("*"), `目标 ${key} 的模式应留通配，否则子路径匹配不到`);
  }
});

test("回执文件名唯一、是 json、且不逃出 evidence 目录", () => {
  const seen = new Set();
  for (const [key, target] of Object.entries(REPLY_TARGETS)) {
    assert.match(target.outFile, /^[A-Za-z0-9._-]+\.json$/, `目标 ${key} 的 outFile 必须是平铺的 .json 文件名`);
    assert.ok(!target.outFile.includes(".."), `目标 ${key} 的 outFile 不许用 .. 逃出 evidence 目录`);
    assert.ok(!seen.has(target.outFile), `outFile 重名：${target.outFile} —— 两个平台的回执会互相覆盖`);
    seen.add(target.outFile);
  }
});

test("每个可探平台都挂着一条真实存在的台账条目", () => {
  for (const [key, target] of Object.entries(REPLY_TARGETS)) {
    assert.ok(
      GAP_IDS.has(target.gapId),
      `目标 ${key} 的 gapId=${target.gapId} 在 known_gaps.json 里不存在 —— 回执会指向一个查无此条的编号`,
    );
  }
});

test("--platform 缺省 duck，认得 gemini，未知值抛错而不是静默回落", () => {
  assert.equal(parsePlatformArg([]), "duck");
  assert.equal(parsePlatformArg(["--platform=gemini"]), "gemini");
  assert.equal(parsePlatformArg(["--platform=duck"]), "duck");

  // 伪造一个「看起来对」的平台名：静默回落会让探针去发 duck，
  // 而调用者以为自己在验别的站 —— 这是最坏的形态。
  assert.throws(
    () => parsePlatformArg(["--platform=chatgpt"]),
    /未知平台 chatgpt/,
    "未知平台必须抛错；静默回落会让调用者验错站点",
  );
  assert.throws(() => parsePlatformArg(["--platform="]), /未知平台/);
});

test("闸门拒绝走 ProbeRefused（退出码 1），不与「探针故障」（2）混在一起", () => {
  // 实测事故：第一版把闸门失败直接 throw Error，于是「gemini 还没登录」被报成
  // `[探针故障] exit=2`，与「浏览器起不来」同一个码 —— 读日志的人会去修错的东西。
  assert.throws(
    () => parsePlatformArg(["--platform=chatgpt"]),
    (e) => e instanceof ProbeRefused,
    "闸门拒绝必须是 ProbeRefused，否则 CLI 会把它当故障报 exit 2",
  );
});

test("N231 与 N232 都在表里，且各有自己的回执文件", () => {
  assert.deepEqual(Object.keys(REPLY_TARGETS).sort(), ["duck", "gemini"]);
  assert.equal(REPLY_TARGETS.duck.gapId, "N231");
  assert.equal(REPLY_TARGETS.gemini.gapId, "N232");
  assert.notEqual(REPLY_TARGETS.duck.outFile, REPLY_TARGETS.gemini.outFile);
});
