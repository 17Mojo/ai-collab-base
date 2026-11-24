/**
 * `probe-credential-distinctiveness.mjs` 的对照逻辑（N152）
 *
 * ## 为什么一个"探针"也要有测试
 *
 * 这个探针的产出是一句结论：**「这站的凭据读数可不可区分」**。
 * 而它自己若写漏了一项（比如只比 cookie 不比 localStorage、或把"长度不同"
 * 当成"可区分"），结论就会**反向**误导人 —— 把一把分不清的尺子说成能分辨。
 *
 * ⇒ 对照逻辑必须是纯函数、必须能单测。页面采样部分（真浏览器）没法在这测，
 *   那部分的边界写在探针头注释里。
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { diff } from "./probe-credential-distinctiveness.mjs";

const guestAllSame = {
  cookieRows: { rows: [{ name: "ds_session_id", httpOnly: true, encryptedLen: 83 }] },
  localStorage: { userToken: { len: 30 }, settingsJwt: { len: 30 } },
};
const realAllSame = {
  cookieRows: { rows: [{ name: "ds_session_id", httpOnly: true, encryptedLen: 83 }] },
  localStorage: { userToken: { len: 92 }, settingsJwt: { len: 419 } },
};

test("★ 键在不在两边一样 ⇒ distinctive 全为 false（长度不同不算可区分）", () => {
  const rows = diff(guestAllSame, realAllSame, "deepseek");
  assert.equal(rows.length, 3, "deepseek 登记了 1 个 cookie + 2 个 localStorage 键");
  for (const r of rows) {
    assert.equal(
      r.distinctive,
      false,
      `${r.kind}.${r.name} 被判成可区分 —— 但判据只看「在不在」，长度差（30 vs 92/419）不能当证据`,
    );
  }
  // 长度差仍要如实留在描述里，供人复核
  const ut = rows.find((r) => r.name === "userToken");
  assert.match(ut.guest, /len=30/);
  assert.match(ut.real, /len=92/);
});

test("★ 一边有一边没有 ⇒ distinctive 为真（这才叫可区分）", () => {
  const guestMissing = {
    cookieRows: { rows: [] },
    localStorage: { userToken: { len: 30 } },
  };
  const rows = diff(guestMissing, realAllSame, "deepseek");
  const cookie = rows.find((r) => r.kind === "cookie(库)");
  assert.equal(cookie.distinctive, true, "游客没有 ds_session_id ⇒ 这一项真能区分");
  assert.equal(cookie.guest, "absent");
  const jwt = rows.find((r) => r.name === "settingsJwt");
  assert.equal(jwt.distinctive, true, "游客没有 settingsJwt ⇒ 能区分");
});

test("★ 加密长度不同也算可区分（同一把键，值不同形态不同）", () => {
  const guestShort = {
    cookieRows: { rows: [{ name: "ds_session_id", httpOnly: true, encryptedLen: 64 }] },
    localStorage: { userToken: { len: 30 }, settingsJwt: { len: 30 } },
  };
  const rows = diff(guestShort, realAllSame, "deepseek");
  const cookie = rows.find((r) => r.kind === "cookie(库)");
  assert.equal(
    cookie.distinctive,
    true,
    "加密值长度不同说明两边不是同一份东西 —— 这种差异正是要报出来的",
  );
});

test("★ 没登记凭据名的平台 ⇒ 空表（不许凭空造对照项）", () => {
  const rows = diff(guestAllSame, realAllSame, "chatglm");
  // chatglm 有 cookie 名单，所以不是空表；换一个完全没登记的
  assert.ok(rows.length > 0, "chatglm 有 cookie 名单");
  const none = diff(guestAllSame, realAllSame, "__no_such_platform__");
  assert.deepEqual(none, [], "没登记就没对照项 —— 结论不能从空表里读出来");
});
