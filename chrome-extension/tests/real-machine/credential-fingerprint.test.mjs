import { test } from "node:test";
import assert from "node:assert/strict";
import { credentialFingerprint, decodeJwtPayload } from "./credential-fingerprint.mjs";

test("credentialFingerprint 结构完整（含按域统计与整罐重写判据）", () => {
  const fp = credentialFingerprint();
  if (!fp.ok) { assert.match(fp.reason, /读不到|解析/); return; } // 没 profile 时也要能跑
  assert.ok(typeof fp.total === "number");
  assert.ok(fp.byHost && typeof fp.byHost === "object");
  assert.ok(fp.byName && typeof fp.byName === "object");
  assert.equal(typeof fp.bulkRewriteSuspected, "boolean");
  assert.ok("credCreatedSpanMs" in fp);
});

test("★ 指纹绝不含 value（硬红线）", () => {
  const fp = credentialFingerprint();
  if (!fp.ok) return;
  const s = JSON.stringify(fp);
  // 不该出现任何 cookie 的值形态（长 base64 / JWT）
  assert.ok(!/eyJ[A-Za-z0-9_-]{10,}/.test(s), "指纹里不该有 JWT");
  assert.ok(!/"value"\s*:/.test(s), "指纹里不该有 value 字段");
});

test("decodeJwtPayload 能解出 is_guest", () => {
  const payload = { is_guest: true, type: "access", iat: 1763610000 };
  const b64 = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const jwt = `h.${b64}.s`;
  const p = decodeJwtPayload(jwt);
  assert.equal(p.is_guest, true);
  assert.equal(p.type, "access");
});

test("decodeJwtPayload 对垃圾输入返回 null（不抛）", () => {
  assert.equal(decodeJwtPayload("not-a-jwt"), null);
  assert.equal(decodeJwtPayload(""), null);
  assert.equal(decodeJwtPayload(null), null);
});
