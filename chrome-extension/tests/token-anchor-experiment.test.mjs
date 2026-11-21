/**
 * `token-anchor-experiment.mjs` 的纯函数守护（不碰浏览器）
 *
 * ## 为什么这些判据值得测
 *
 * 本实验的全部价值在于「**结论不被测量方式污染**」：
 * - 若指纹不区分「变了」与「没变」⇒ 判定器会拿抖动当换票
 * - 若用「距打开」做分界 ⇒ 换个 `--minutes` 就换个结论（那是参数的产物）
 * - 若把「什么也没变」当成「锚在别处」⇒ 把阴性结果当证据
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  fpOf,
  digestCredentials,
  judgeAnchor,
  jwtPayloadOf,
  guestFlagsOf,
  profileKindOf,
  isSafeProbeUrl,
  attributeWriter,
  pathOnly,
  cookieNameOf,
  cookieNamesFromCdpHeaders,
} from "./real-machine/token-anchor-experiment.mjs";

const jwt = (payload) =>
  `x.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.y`;

test("★ 指纹相同 ⇒ 值没变；指纹不同 ⇒ 值变了", () => {
  assert.equal(fpOf("abc").h, fpOf("abc").h);
  assert.notEqual(fpOf("abc").h, fpOf("abd").h);
  assert.equal(fpOf("abc").h.length, 8, "只留 8 位，够区分又不至于被反推");
  assert.equal(fpOf("abc").n, 3, "长度单独记（换了票通常长度也变）");
});

test("★ `digestCredentials` 只留关键凭据，且**不落原始值**", () => {
  const out = digestCredentials([
    { name: "chatglm_token", domain: "chatglm.cn", expires: 1_800_000_000, value: "SECRET-1" },
    { name: "some_tracker", domain: "cdn.example", expires: 0, value: "x" },
    { name: "BDUSS", domain: ".baidu.com", expires: 0, value: "SECRET-2" },
  ]);
  const names = out.map((x) => x.name).sort();
  assert.deepEqual(names, ["BDUSS", "chatglm_token"], "次要 cookie 不进证据");
  assert.ok(!JSON.stringify(out).includes("SECRET"), "原始值绝不出现在输出里");
  const bduss = out.find((x) => x.name === "BDUSS");
  assert.equal(bduss.expiresAt, null, "session cookie ⇒ expiresAt=null（不是 1970 年）");
});

test("★★ 值变了 ⇒ 记一条 `value-changed`，并带 toEnd", () => {
  const s = [
    { tag: "a", atMs: 100_000, items: [{ host: "h", name: "tok", fp: "aaaaaaaa", len: 10 }] },
    { tag: "b", atMs: 200_000, items: [{ host: "h", name: "tok", fp: "bbbbbbbb", len: 12 }] },
  ];
  const j = judgeAnchor(s, 300_000, 15);
  assert.equal(j.changes.length, 1);
  assert.equal(j.changes[0].kind, "value-changed");
  assert.equal(j.changes[0].toEndS, 100, "距关闭 100 秒");
  assert.equal(j.changes[0].lenFrom, 10);
  assert.equal(j.changes[0].lenTo, 12);
});

test("★★ 新出现 ⇒ 记一条 `appeared`，toEnd 同样按「距关闭」算", () => {
  // 登录发生在采样途中 ⇒ 前一次还没有这个 cookie。
  // 分支不同、但**分界规则必须一样**，否则两类的 toEnd 不可比。
  const s = [
    { tag: "a", atMs: 0, items: [] },
    { tag: "b", atMs: 180_000, items: [{ host: "h", name: "BDUSS", fp: "bbbbbbbb", len: 12 }] },
  ];
  const j = judgeAnchor(s, 200_000, 15);
  assert.equal(j.changes.length, 1);
  assert.equal(j.changes[0].kind, "appeared");
  assert.equal(j.changes[0].toEndS, 20, "距关闭 20 秒（不是「距打开」180 秒）");
  // ★ 开页时还没有这个 cookie ⇒ 这是**首次签发**，不是「换掉已有的票」
  assert.equal(j.changes[0].bootstrap, true);
  assert.equal(j.verdict, "bootstrap-only");
});

test("★★★ 只有首次签发 ⇒ `bootstrap-only`，**不许**当成 `anchor-open`", () => {
  // 空白 profile 第一次开页必然「出现」凭据 —— 那是「开页」这件事造成的，
  // 不是「打开后按时间换票」。混进来就会得出一个假的 anchor-open。
  const s = [
    { tag: "open+0", atMs: 0, items: [] },
    { tag: "open+20s", atMs: 20_000, items: [{ host: "h", name: "tok", fp: "aaaaaaaa", len: 10 }] },
    { tag: "pre-close", atMs: 360_000, items: [{ host: "h", name: "tok", fp: "aaaaaaaa", len: 10 }] },
  ];
  const j = judgeAnchor(s, 362_000, 15);
  assert.equal(j.verdict, "bootstrap-only");
  assert.equal(j.changes.length, 1);
  assert.match(j.why, /零信息量/, "必须明说「对本条零信息量」");
});

test("★★ 开页时就有的凭据再变 ⇒ **不算** bootstrap（那是真换票）", () => {
  const s = [
    { tag: "open+0", atMs: 0, items: [{ host: "h", name: "tok", fp: "aaaaaaaa", len: 10 }] },
    { tag: "open+200s", atMs: 200_000, items: [{ host: "h", name: "tok", fp: "bbbbbbbb", len: 10 }] },
  ];
  const j = judgeAnchor(s, 300_000, 15);
  assert.ok(!j.changes[0].bootstrap);
  assert.equal(j.verdict, "anchor-open");
});

test("★★★ 只在尾段变 ⇒ 判 `anchor-tail`", () => {
  const s = [
    { tag: "a", atMs: 0, items: [{ host: "h", name: "tok", fp: "aaaaaaaa", len: 10 }] },
    { tag: "b", atMs: 100_000, items: [{ host: "h", name: "tok", fp: "aaaaaaaa", len: 10 }] },
    // 关闭前 6 秒才变
    { tag: "c", atMs: 194_000, items: [{ host: "h", name: "tok", fp: "cccccccc", len: 10 }] },
  ];
  const j = judgeAnchor(s, 200_000, 15);
  assert.equal(j.verdict, "anchor-tail", j.why);
  assert.equal(j.changes[0].toEndS, 6);
});

test("★★★ 会话中期变（距关闭很远）⇒ 判 `anchor-open`", () => {
  const s = [
    { tag: "a", atMs: 0, items: [{ host: "h", name: "tok", fp: "aaaaaaaa", len: 10 }] },
    { tag: "b", atMs: 180_000, items: [{ host: "h", name: "tok", fp: "bbbbbbbb", len: 10 }] },
    { tag: "c", atMs: 600_000, items: [{ host: "h", name: "tok", fp: "bbbbbbbb", len: 10 }] },
  ];
  const j = judgeAnchor(s, 620_000, 15);
  assert.equal(j.verdict, "anchor-open", j.why);
});

test("★★ 两头都有 ⇒ `mixed`（不许硬选一头）", () => {
  const s = [
    { tag: "a", atMs: 0, items: [{ host: "h", name: "tok", fp: "aaaaaaaa", len: 10 }] },
    { tag: "b", atMs: 180_000, items: [{ host: "h", name: "tok", fp: "bbbbbbbb", len: 10 }] },
    { tag: "c", atMs: 594_000, items: [{ host: "h", name: "tok", fp: "cccccccc", len: 10 }] },
  ];
  const j = judgeAnchor(s, 600_000, 15);
  assert.equal(j.verdict, "mixed", j.why);
  assert.equal(j.changes.length, 2);
});

test("★★★ 什么也没变 ⇒ `no-change`，且**明说零信息量**", () => {
  const s = [
    { tag: "a", atMs: 0, items: [{ host: "h", name: "tok", fp: "aaaaaaaa", len: 10 }] },
    { tag: "b", atMs: 600_000, items: [{ host: "h", name: "tok", fp: "aaaaaaaa", len: 10 }] },
  ];
  const j = judgeAnchor(s, 620_000, 15);
  assert.equal(j.verdict, "no-change");
  assert.match(j.why, /零信息量/, "阴性结果必须如实说成阴性，不能当成证据");
});

test("★★ 判定用「距关闭」做分界 —— 换 `minutes` 不换结论", () => {
  // 同一场变化，只是「关闭得更晚」⇒ toEnd 变大 ⇒ 结论从 tail 变成 open
  // 这说明：**分界必须锚在关闭**，否则结论会随实验参数漂移。
  const mk = (close) => [
    { tag: "a", atMs: 0, items: [{ host: "h", name: "tok", fp: "aaaaaaaa", len: 10 }] },
    { tag: "b", atMs: 180_000, items: [{ host: "h", name: "tok", fp: "bbbbbbbb", len: 10 }] },
  ];
  assert.equal(judgeAnchor(mk(190_000), 190_000, 15).verdict, "anchor-tail");
  assert.equal(judgeAnchor(mk(600_000), 600_000, 15).verdict, "anchor-open");
});

test("★★ 每条变化都带采样标签（回答「变化落在动作前还是动作后」）", () => {
  // 「动作触发」这个假设只能靠「变化发生在动作之后」来验，
  // ⇒ 变化记录里必须有 tag；没有 tag 就只能看 toEnd，看不出它跟动作的先后。
  const s = [
    { tag: "open+0", atMs: 0, items: [{ host: "h", name: "tok", fp: "aaaaaaaa", len: 10 }] },
    { tag: "open+90s", atMs: 90_000, items: [{ host: "h", name: "tok", fp: "bbbbbbbb", len: 10 }] },
  ];
  const j = judgeAnchor(s, 200_000, 15);
  assert.equal(j.changes[0].tag, "open+90s");
});

// ── 「本场是登录态还是游客态」必须进证据 ──────────────────────────
//
// 第五、六轮都是 no-change，但两场都在**真登录态**下。
// 不记状态 ⇒ `no-change` 会被误读成「换票不需要触发」，
// 而真实解释可能是「游客票才被周期续期，登录票不会」。

test("★★ `guestFlagsOf` 输出三态，且**绝不**落 token 值", () => {
  const cookies = [
    { domain: "chatglm.cn", name: "chatglm_token", value: jwt({ is_guest: true, iat: 1 }) },
    { domain: "a.com", name: "BDUSS", value: jwt({ is_guest: false }) },
    { domain: "b.com", name: "Oasis-Token", value: jwt({ sub: "u" }) },
    { domain: "c.com", name: "hy_token", value: "not-a-jwt" },
  ];
  const f = guestFlagsOf(cookies);
  assert.equal(f["chatglm.cn|chatglm_token"], true, "is_guest:true ⇒ 游客票");
  assert.equal(f["a.com|BDUSS"], false, "is_guest:false ⇒ 真登录票");
  assert.ok(!("b.com|Oasis-Token" in f), "没有 is_guest 字段 ⇒ 干脆不记，不猜成 false");
  assert.ok(!("c.com|hy_token" in f), "不是 JWT ⇒ 不记");
  assert.ok(!JSON.stringify(f).includes("eyJ"), "输出里绝不能出现 token 片段");
});

test("★★★ 有任一条明确「非游客」就判登录态（不许被别的游客票带偏）", () => {
  // 真实会话里常见：某个域是游客、另一个域是真登录。
  // 若按「有 true 就算游客」判，会把一个登录会话说成游客 ⇒ 结论方向反。
  assert.equal(profileKindOf({ "a|X": true, "b|Y": false }), "logged-in");
  assert.equal(profileKindOf({ "a|X": true, "b|Y": true }), "guest");
  assert.equal(profileKindOf({}), "unknown");
  assert.equal(profileKindOf({ "a|X": null }), "unknown", "只有 null ⇒ 不知道，别猜");
});

test("★ 坏 JWT 不抛（payload 解析失败返回 null）", () => {
  assert.equal(jwtPayloadOf("not-a-jwt"), null);
  assert.equal(jwtPayloadOf("x.%%%.y"), null);
  assert.deepEqual(jwtPayloadOf(jwt({ a: 1 })), { a: 1 });
});

// ── API 探针的同源门槛 ────────────────────────────────────────────
//
// 探针带 `credentials: "include"` 发出去。若允许任意 URL，一次复制粘贴错
// 就能把**已登录的 cookie 送到别的域** —— 那不是实验失误，是凭据外泄。

test("★★★ 探针只放行同源绝对路径（挡外部域与协议相对）", () => {
  assert.equal(isSafeProbeUrl("/api/x"), true);
  assert.equal(isSafeProbeUrl("/api/step.openapi.devcenter.AIStudio/ListStudioWorkspaces"), true);

  assert.equal(isSafeProbeUrl("//evil.com/x"), false, "协议相对 ⇒ 会被解析成外部域名");
  assert.equal(isSafeProbeUrl("https://evil.com/x"), false, "绝对 URL ⇒ 拒");
  assert.equal(isSafeProbeUrl("http://evil.com/x"), false);
  assert.equal(isSafeProbeUrl("api/x"), false, "相对路径 ⇒ 拒（解析结果不可控）");
  assert.equal(isSafeProbeUrl(""), false);
  assert.equal(isSafeProbeUrl(null), false);
});

// ─────────────────────────────────────────────────────────────────────
// 「谁写的这张票」（2026-11-21 晚）
//
// 第八轮只证明了「换票**不是**我们那次 API 调用触发的」；
// 「**哪一类**调用触发」还是空的。凭据被改写只有三条路：
//   ① 某响应的 `Set-Cookie`（可指名）② `document.cookie` ③ 浏览器内部（都只能 unknown）。
// ⇒ 这三个测试守住：能指名的指名、**指不了的必须说不知道**。
// ─────────────────────────────────────────────────────────────────────

test("★★★ 区间内只有一个带 Set-Cookie 的响应 ⇒ 指名到它", () => {
  const { changes, summary } = attributeWriter(
    [{ name: "Oasis-Token", atMs: 20_000, sinceMs: 10_000 }],
    [
      // 区间外的响应：哪怕名字对得上，也不算
      { atMs: 5_000, path: "/too-early", status: 200, names: ["Oasis-Token"] },
      { atMs: 25_000, path: "/too-late", status: 200, names: ["Oasis-Token"] },
      // 区间内、但写的是别的 cookie
      { atMs: 15_000, path: "/other-cookie", status: 200, names: ["_ga"] },
      // ★ 真正的写入者
      { atMs: 12_000, path: "/api/auth/refresh", status: 200, names: ["Oasis-Token"] },
    ],
  );

  assert.equal(summary.known, 1);
  assert.equal(summary.ambiguous, 0);
  assert.equal(summary.unknown, 0);
  assert.equal(changes[0].writer.path, "/api/auth/refresh");
  assert.equal(changes[0].writer.status, 200);
  assert.deepEqual(summary.byPath, [{ path: "/api/auth/refresh", count: 1 }]);
});

test("★★★ 归因用**采样边界**，不是「前后几秒」", () => {
  // 变化发生在 20s 这一帧，上一帧是 10s ⇒ 窗口 [10s, 20s]。
  // 一个 9.5s 的写入**紧邻**这次采样，但落在上一帧的窗口里 ⇒ 必须不算。
  const { summary } = attributeWriter(
    [{ name: "t", atMs: 20_000, sinceMs: 10_000 }],
    [{ atMs: 9_500, path: "/prev-window", status: 200, names: ["t"] }],
  );
  assert.equal(summary.known, 0, "紧邻 ≠ 同一区间（第八轮 rel=-20s 的教训）");
  assert.equal(summary.unknown, 1);
});

test("★★ 归不到 ⇒ 如实 unknown，**不许**猜一个最近的", () => {
  const { changes, summary } = attributeWriter(
    [{ name: "Oasis-Token", atMs: 20_000, sinceMs: 10_000 }],
    [{ atMs: 19_000, path: "/api/x", status: 200, names: ["unrelated"] }],
  );
  assert.equal(summary.unknown, 1);
  assert.equal(changes[0].writer, null, "归因结果必须是 null，而不是「最近的那个响应」");
});

test("★★ 同一区间里多个响应都带这个 cookie ⇒ 存疑，不硬指", () => {
  const { changes, summary } = attributeWriter(
    [{ name: "t", atMs: 20_000, sinceMs: 10_000 }],
    [
      { atMs: 11_000, path: "/a", status: 200, names: ["t"] },
      { atMs: 12_000, path: "/b", status: 401, names: ["t"] },
    ],
  );
  assert.equal(summary.ambiguous, 1);
  assert.equal(summary.known, 0);
  assert.equal(changes[0].writer.ambiguous.length, 2);
  assert.deepEqual(summary.byPath, [], "存疑的不能进「指名统计」");
});

test("★★★ 同一接口在同一区间被调多次 ⇒ 仍算指名（次数记下来）", () => {
  // 2026-11-21 实测：`PassportService/RefreshToken` 在一次采样窗口内调了 2 次，
  // 两次都带 Oasis-Token。若把「2 个候选」一律判成存疑，就永远指不了名 ——
  // 而那两次指向的是**同一个答案**。
  const { changes, summary } = attributeWriter(
    [{ name: "Oasis-Token", atMs: 20_000, sinceMs: 10_000 }],
    [
      { atMs: 10_100, path: "/passport/RefreshToken", status: 200, names: ["Oasis-Token"] },
      { atMs: 10_400, path: "/passport/RefreshToken", status: 200, names: ["Oasis-Token"] },
    ],
  );
  assert.equal(summary.known, 1, "同一个接口调两次 ≠ 两个候选");
  assert.equal(summary.ambiguous, 0);
  assert.equal(changes[0].writer.path, "/passport/RefreshToken");
  assert.equal(changes[0].writer.times, 2, "次数必须记下来，别把「调了两次」说成「一次」");
});

test("★★ 一条变化都没有时不炸（空数组也是合法输入）", () => {
  const { changes, summary } = attributeWriter([], []);
  assert.deepEqual(changes, []);
  assert.deepEqual(summary, { known: 0, ambiguous: 0, unknown: 0, byPath: [] });
});

test("★★★ 网络记录只留 pathname：query 与 hash 不进证据文件", () => {
  assert.equal(pathOnly("https://chatglm.cn/api/x?token=SECRET&uid=42#frag"), "/api/x");
  assert.equal(pathOnly("https://chatglm.cn"), "/", "没有路径时给 /");
  assert.equal(pathOnly("not a url"), "(invalid)", "解析不了要能兜住，不能抛");
  assert.equal(
    pathOnly("https://chatglm.cn/a?token=SECRET").includes("SECRET"),
    false,
    "凭据类参数绝不能写进证据",
  );
});

test("★★ 从 Set-Cookie 里只取名字（值是凭据，不取）", () => {
  assert.equal(cookieNameOf("Oasis-Token=abc.def.ghi; Path=/; HttpOnly"), "Oasis-Token");
  assert.equal(cookieNameOf("  chatglm_token = x  "), "chatglm_token");
  assert.equal(cookieNameOf("garbage"), null);
  assert.equal(cookieNameOf(""), null);
  assert.equal(cookieNameOf(null), null);
});

// ─────────────────────────────────────────────────────────────────────
// CDP 原始头（2026-11-21 实测：**这是唯一能看见 `Set-Cookie` 的通道**）
//
// 同一场 60 秒会话，三条通道的数字：page 0 / context 0 / **CDP 39**。
// 原因：Chrome 把 `Set-Cookie` 从 `responseReceived` 挪到了
// `responseReceivedExtraInfo`，而 Playwright 的 `response.headersArray()`
// 只读前者的那份 ⇒ 页面级永远看不到。
// ⇒ 这一层解析要是写错，整条归因链就静默空了。
// ─────────────────────────────────────────────────────────────────────

test("★★★ CDP 头里一个 Set-Cookie 可能含多条（换行分隔），必须全部取出", () => {
  const names = cookieNamesFromCdpHeaders({
    "Set-Cookie": "INGRESSCOOKIE=abc; Path=/; HttpOnly\nOasis-Token=xyz; Path=/; HttpOnly",
    "Content-Type": "application/json",
  });
  assert.deepEqual(names, ["INGRESSCOOKIE", "Oasis-Token"], "换行分隔的多值要拆开，只取第一条会漏票");
});

test("★★ CDP 头大小写不敏感，且去重", () => {
  const names = cookieNamesFromCdpHeaders({
    "set-cookie": "a=1\nA=2",
    "SET-COOKIE": "a=3",
  });
  assert.deepEqual(names, ["a", "A"], "同名同大小写的只留一次；大小写不同的名字是不同 cookie");
});

test("★ 没有 Set-Cookie 的头 ⇒ 空数组（不是 [undefined]）", () => {
  assert.deepEqual(cookieNamesFromCdpHeaders({ "Content-Type": "text/html" }), []);
  assert.deepEqual(cookieNamesFromCdpHeaders(undefined), []);
  assert.deepEqual(cookieNamesFromCdpHeaders({}), []);
});
