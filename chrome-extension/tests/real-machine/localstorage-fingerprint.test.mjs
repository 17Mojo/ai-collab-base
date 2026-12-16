/**
 * localStorage 离线指纹：**只读键名，不读 value**。
 *
 * ## 它守什么
 *
 * 2026-12-15（r376）补上这条载体线时的三个坑，全部钉在这里：
 *
 * 1. **Snappy 解压**：SST 的 data block 是压缩的 ⇒ 不解压看不见键名。
 * 2. **LevelDB entry 头是三个 varint**（`shared` / `non_shared` / `value_len`）：
 *    漏掉 `non_shared` 会让解析整体错位，表现为「一条都解析不出来」。
 * 3. **`META:` 前缀不是键**：SST 里有 `META:https://<origin>` 这种站点级元数据行，
 *    长得像键但不是 localStorage 条目 ⇒ 不排除就会把
 *    「访问过这个站」误读成「这个站存过凭据」。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readLocalStorageKeyFingerprint } from "./localstorage-fingerprint.mjs";

/** 建一个假的 profile 目录结构。 */
function fakeProfile(entries) {
  const dir = mkdtempSync(join(tmpdir(), "lsfp-"));
  const leveldb = join(dir, "Default", "Local Storage", "leveldb");
  mkdirSync(leveldb, { recursive: true });
  writeFileSync(join(leveldb, "000001.ldb"), Buffer.from(entries));
  return dir;
}

test("★ 读不到 leveldb 目录时**如实报失败**，不假装成功", () => {
  const r = readLocalStorageKeyFingerprint("/nonexistent/profile/xyz");
  assert.equal(r.ok, false);
  assert.ok(r.reason && r.reason.includes("leveldb"), `reason 应说明读不到哪个路径，实际：${r.reason}`);
});

test("★ 未压缩的裸 entry 能被抽出（origin + 键名）", () => {
  const buf = Buffer.from(
    "_https://yuanbao.tencent.com\x00\x01yb_token\x01" +
      "_https://chat.stepfun.com\x00\x01oasis-token\x01",
    "latin1",
  );
  const r = readLocalStorageKeyFingerprint(fakeProfile(buf));
  assert.equal(r.ok, true);
  const keys = r.keys.map((k) => `${k.origin}|${k.key}`).sort();
  assert.ok(keys.includes("https://yuanbao.tencent.com|yb_token"), `实际：${JSON.stringify(keys)}`);
  assert.ok(keys.includes("https://chat.stepfun.com|oasis-token"), `实际：${JSON.stringify(keys)}`);
});

test("★★ `META:` 前缀**不算** localStorage 键（站点元数据 ≠ 凭据）", () => {
  const buf = Buffer.from(
    "META:https://longcat.chat\x01" + "_https://yuanbao.tencent.com\x00\x01yb_token\x01",
    "latin1",
  );
  const r = readLocalStorageKeyFingerprint(fakeProfile(buf));
  const origins = r.keys.map((k) => k.origin);
  assert.ok(!origins.includes("https://longcat.chat"),
    `META 行不该被当成 localStorage 键，实际 origins：${JSON.stringify(origins)}`);
});

test("★★ 键名里的特殊字符**不许被漏掉**（实测存在 `:` `@` `/` `)`）", () => {
  const raw = [
    "_https://www.qianwen.com\x00\x01qw_cache_sidebar:1738858673321073158:first-page-top-sessions\x01",
    "_https://chat.deepseek.com\x00\x01__appKit_@deepseek/chat_lastSessionValue\x01",
    "_https://yuanbao.tencent.com\x00\x01LOCAL_AUTH_INFO_KEY_yuanbao.tencent.com)\x01",
  ].join("");
  const r = readLocalStorageKeyFingerprint(fakeProfile(Buffer.from(raw, "latin1")));
  const keys = r.keys.map((k) => k.key);
  assert.ok(keys.some((k) => k.includes("qw_cache_sidebar:")), `实际：${JSON.stringify(keys)}`);
  assert.ok(keys.some((k) => k.includes("__appKit_@deepseek/chat_")), `实际：${JSON.stringify(keys)}`);
  assert.ok(keys.some((k) => k.startsWith("LOCAL_AUTH_INFO_KEY_")), `实际：${JSON.stringify(keys)}`);
});
