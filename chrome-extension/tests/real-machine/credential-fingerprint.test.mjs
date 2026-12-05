import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { credentialFingerprint, decodeJwtPayload } from "./credential-fingerprint.mjs";
import { makeCookieProfile } from "./fixtures/profile-with-cookies.mjs";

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

// ─────────────────────────────────────────────────────────────────────
// ★ HttpOnly 必须被采出来（N148）
//
// `document.cookie` 读不到 HttpOnly 的 cookie。指纹若不带这个字段，
// 回执里的 `credentialLive.present: []` 就只能被读成「凭据不在」——
// 而实测 BDUSS / hy_token / Oasis-Token / ds_session_id 都是 HttpOnly
// ⇒ yiyan / stepfun / deepseek 的「空」是结构性的，不是「没有」。
// ─────────────────────────────────────────────────────────────────────

test("★ 指纹必须带 httpOnly 标记（合成阳性对照，不赌本机登录过哪一站）", () => {
  const profile = makeCookieProfile([
    { host: ".baidu.com", name: "BDUSS", httpOnly: true },
    { host: ".tencent.com", name: "hy_token", httpOnly: false },
  ]);
  try {
    const fp = credentialFingerprint(profile);
    assert.equal(fp.ok, true, fp.reason || "合成 profile 读失败");
    const entries = Object.entries(fp.byName);
    assert.ok(entries.length > 0, "合成凭据一条都没读到 ⇒ 这条守护变成空转");
    for (const [name, agg] of entries) {
      assert.equal(
        typeof agg.httpOnlyCount,
        "number",
        `${name} 缺 httpOnlyCount —— 页面读不到它的时候没人说得清`,
      );
      assert.ok(agg.httpOnlyCount <= agg.count, `${name}: httpOnlyCount 不该超过 count`);
    }
    assert.equal(fp.byName.BDUSS.httpOnlyCount, 1, "BDUSS 的 HttpOnly 列漏读了");
    assert.equal(fp.byName.hy_token.httpOnlyCount, 0, "非 HttpOnly 被误记成盲区");
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});

test("真实 profile 的 HttpOnly 统计（只在确实读到关键凭据时判）", (t) => {
  const fp = credentialFingerprint();
  if (!fp.ok) return t.skip("当前 profile 读不到 cookie 库；阳性对照已由合成 profile 覆盖");
  const entries = Object.entries(fp.byName);
  if (entries.length === 0) {
    return t.skip("当前 profile 无关键凭据；阳性对照已由合成 profile 覆盖");
  }
  for (const [name, agg] of entries) {
    assert.equal(typeof agg.httpOnlyCount, "number", `${name} 缺 httpOnlyCount`);
    assert.ok(agg.httpOnlyCount <= agg.count, `${name}: httpOnlyCount 不该超过 count`);
  }
});
