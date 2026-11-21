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
import { fpOf, digestCredentials, judgeAnchor } from "./real-machine/token-anchor-experiment.mjs";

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
  assert.equal(j.verdict, "anchor-open", "20s > 15s 尾窗 ⇒ 不算尾段");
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
