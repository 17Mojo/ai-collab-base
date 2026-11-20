/**
 * 凭据指纹的契约测试。
 * 关键约定（每一条都是踩过的坑）：
 *   1. **绝不读 cookie 的 value** —— 只读 name / domain / 创建时刻 / 是否持久 / 到期时刻。
 *   2. 读不出来时不能抛 —— profile 不存在、文件被锁，都必须优雅降级。
 *   3. 指纹行必须能一眼看出「关键凭据在不在」。
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  KEY_COOKIES,
  credentialFingerprintLine,
  decodeJwtPayload,
  readCookieFingerprint,
} from "./credential-fingerprint.mjs";

test("profile 不存在时优雅降级，不抛", () => {
  const r = readCookieFingerprint("/tmp/definitely-not-a-profile-xyz");
  assert.equal(r.ok, false);
  assert.ok(typeof r.reason === "string" && r.reason.length > 0);
});

test("指纹行在读不到时也要给出可读文本，不能崩", () => {
  const line = credentialFingerprintLine("/tmp/definitely-not-a-profile-xyz");
  assert.ok(line.includes("凭据指纹"));
  assert.ok(line.includes("失败"));
});

test("KEY_COOKIES 覆盖今天实际掉过的那几张", () => {
  // 2026-11-19 掉登录的三站凭据都在这张表里
  for (const n of ["BDUSS", "chatglm_token", "chatglm_refresh_token", "Oasis-Token", "hy_token"]) {
    assert.ok(KEY_COOKIES.includes(n), `${n} 必须在点名表里`);
  }
});

test("JWT payload 只解 base64，坏 token 返回 null 而不是抛", () => {
  assert.equal(decodeJwtPayload("not-a-jwt"), null);
  assert.equal(decodeJwtPayload(""), null);
  const good = Buffer.from(JSON.stringify({ is_guest: true, type: "access" })).toString("base64url");
  const p = decodeJwtPayload(`aaa.${good}.bbb`);
  assert.equal(p.is_guest, true);
  assert.equal(p.type, "access");
});

test("真机上跑一次：指纹能读到，且不含任何 cookie value", () => {
  const fp = readCookieFingerprint();
  if (!fp.ok) {
    // 没 profile 的机器上这条只能验证"不抛"
    assert.ok(fp.reason);
    return;
  }
  assert.ok(fp.total > 0, "金档里应该有 cookie");
  assert.equal(fp.cookies.length, fp.total);
  for (const c of fp.cookies) {
    // 每条记录只允许这六个字段 —— 出现 value 就说明读多了
    assert.deepEqual(
      Object.keys(c).sort(),
      ["createdAt", "encryptedLen", "expiresAt", "host", "name", "persistent"].sort(),
    );
  }
});
