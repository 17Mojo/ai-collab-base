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

test("★ chatglm：键名两边都有，但 is_guest 能区分 ⇒ 不许判成 indistinctive", () => {
  // chatglm 游客态也种 chatglm_token（键名一样），区分力在 payload 的 is_guest
  const guest = {
    cookieRows: { rows: [{ name: "chatglm_token", httpOnly: false, encryptedLen: 120 }] },
    localStorage: {},
    chatglmToken: { present: true, isGuest: true },
  };
  const real = {
    cookieRows: { rows: [{ name: "chatglm_token", httpOnly: false, encryptedLen: 120 }] },
    localStorage: {},
    chatglmToken: { present: true, isGuest: false },
  };
  const rows = diff(guest, real, "chatglm");
  const tok = rows.find((r) => r.name === "chatglmToken.isGuest");
  assert.ok(tok, "有 chatglmToken 就必须多对照一行 payload 事实 —— 否则会漏掉唯一的区分点");
  assert.equal(tok.distinctive, true, "is_guest=true vs false 是能区分登录与游客的");
  assert.match(tok.guest, /isGuest=true/);
  assert.match(tok.real, /isGuest=false/);
});

test("★ 没有 chatglmToken 的平台不许多出 payload 行（别造不存在的对照项）", () => {
  const rows = diff(guestAllSame, realAllSame, "deepseek");
  assert.equal(
    rows.some((r) => r.kind === "token payload"),
    false,
    "deepseek 没有 chatglm_token ⇒ 不该有 payload 对照行",
  );
});

// ─────────────────────────────────────────────────────────────────────
// 结论怎么读：`distinctive:false` 有两种成因，不能混（N153 的一部分）
// ─────────────────────────────────────────────────────────────────────

test("★ 两边都有且形状相同 ⇒ indistinctive（这才是「尺子不行」）", async () => {
  const { verdictOfRows } = await import("./probe-credential-distinctiveness.mjs");
  const rows = diff(guestAllSame, realAllSame, "deepseek");
  assert.match(verdictOfRows(rows), /^indistinctive/);
});

test("★ 两边**都没有** ⇒ inconclusive，不判「尺子无效」（否则没登录过的站会被误登记）", async () => {
  const { verdictOfRows } = await import("./probe-credential-distinctiveness.mjs");
  const empty = { cookieRows: { rows: [] }, localStorage: {} };
  const rows = diff(empty, empty, "deepseek");
  const v = verdictOfRows(rows);
  assert.match(v, /^inconclusive/, "两边都 absent 说明没证据，不是「不可区分」");
  assert.match(v, /登没登录/, "要给出可执行的下一步：先确认登录态");
});

test("★ 一边有一边没有 ⇒ distinctive（判据站得住）", async () => {
  const { verdictOfRows } = await import("./probe-credential-distinctiveness.mjs");
  const empty = { cookieRows: { rows: [] }, localStorage: {} };
  const rows = diff(empty, realAllSame, "deepseek");
  assert.match(verdictOfRows(rows), /^distinctive/);
});

test("★ 一项没登记 ⇒ 空表要单独说（不能从空表读出任何结论）", async () => {
  const { verdictOfRows } = await import("./probe-credential-distinctiveness.mjs");
  assert.match(verdictOfRows([]), /^no-credentials-registered/);
});

// ─────────────────────────────────────────────────────────────────────
// 宿主作用域：同名 cookie 在不同宿主上是**不同的东西**（N149 在探针里复发）
// ─────────────────────────────────────────────────────────────────────

test("★ BDUSS 同名 3 条：只算该站收得到的，且要聚合（取第一条会说错可见性）", () => {
  const guest = { cookieRows: { rows: [] } };
  const real = {
    cookieRows: {
      rows: [
        { host: ".apollo.auto", name: "BDUSS", httpOnly: false, encryptedLen: 243 },
        { host: ".baidu.com", name: "BDUSS", httpOnly: true, encryptedLen: 243 },
        { host: ".yoojia.com", name: "BDUSS", httpOnly: true, encryptedLen: 243 },
      ],
    },
  };
  const hosts = ["yiyan.baidu.com", "wenxin.baidu.com"];
  const bd = diff(guest, real, "yiyan", hosts).find((r) => r.name === "BDUSS");

  assert.match(bd.real, /n=1\/3/, "只有 .baidu.com 那条会发给 yiyan —— 另两条属于别的站");
  assert.match(bd.real, /httpOnly=1\/1/, "剩下那条是 HttpOnly ⇒ 页面读不到");
  assert.doesNotMatch(
    bd.real,
    /httpOnly=0/,
    "取第一条（.apollo.auto，非 HttpOnly）会让人以为「页面读得到」—— 这是实测踩到的误导",
  );
  // 「数错条数」也要挡住
  assert.doesNotMatch(bd.real, /n=3/, "把别站的同名 cookie 算进来 = 数量失真");
});

test("★ 别站宿主的 cookie 不算（.tencent.com 的 hy_token 不会发给 yiyan）", () => {
  const guest = { cookieRows: { rows: [] } };
  const real = {
    cookieRows: {
      rows: [{ host: ".tencent.com", name: "hy_token", httpOnly: true, encryptedLen: 643 }],
    },
  };
  // yiyan 的清单里只有 BDUSS；这里单独造一个含 hy_token 的平台名来验过滤
  const rows = diff(guest, real, "yuanbao", ["yuanbao.tencent.com"]);
  const hy = rows.find((r) => r.name === "hy_token");
  assert.ok(hy, "yuanbao 的清单里有 hy_token");
  assert.match(hy.real, /n=1/, "yuanbao.tencent.com 是 .tencent.com 的子域 ⇒ 收得到");
  const rowsYiyan = diff(guest, real, "yuanbao", ["yiyan.baidu.com"]);
  const hyY = rowsYiyan.find((r) => r.name === "hy_token");
  assert.equal(hyY.real, "absent", "站在 yiyan 的域名下看，这条不可达");
});
