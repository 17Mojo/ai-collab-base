/**
 * 跨站掉登录形态分类器（台账 N71 的分析口径）
 *
 * 这份测试只钉**分类逻辑**，不碰真实证据文件 —— 真实 jsonl 每小时都在长，
 * 用它的具体数字做断言等于每天都假红。真实数据的结果写在
 * `collaboration/results/real-machine-runs/TOKEN-WATCH-SHAPE-2026-11-23.md`，
 * 可以用 `node tests/real-machine/token-watch-shape.mjs` 随时复现。
 *
 * 为什么需要这条分类口径：第一版按「host 形态必须完全相同」判，得到
 * 「跨站不一致」——**尺子用错了**。形态是单条 cookie 的属性：一条没有
 * `expires` 的长期 cookie 被重写时本来就不会有 `expires_utc` 变化。
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { analyze, classifyCookies, simultaneousRounds, bulkRewriteRounds } from "./real-machine/token-watch-shape.mjs";

/** 造一条轮次记录。 */
function round(n, at, changes) {
  return {
    round: n,
    at,
    items: changes.map((c) => ({ host: c.host, name: c.name, persistent: c.persistent !== false })),
    changes,
  };
}

const ch = (host, name, kind, persistent = true) => ({ host, name, kind, persistent });

test("A 类是「重写 + 重签」，B 类只有重写，C 类只有出现/消失", () => {
  const rounds = [
    round(1, "2026-01-01T00:00:00Z", [
      ch("a.com", "token", "rewritten"),
      ch("a.com", "token", "reissued"),
      ch("b.com", "BDUSS", "rewritten"),
      ch("c.com", "sess", "appeared", false),
    ]),
  ];
  const cookies = classifyCookies(rounds);
  const by = Object.fromEntries(cookies.map((c) => [`${c.host}/${c.name}`, c.shape]));

  assert.match(by["a.com/token"], /^A/, "rewritten + reissued ⇒ A 成对重签");
  assert.match(by["b.com/BDUSS"], /^B/, "只有 rewritten ⇒ B 只重写");
  assert.match(by["c.com/sess"], /^C/, "只有 appeared ⇒ C 只出现/消失");
});

test("同一 cookie 跨轮累计：先重写后重签也算 A 类", () => {
  const rounds = [
    round(1, "t1", [ch("a.com", "token", "rewritten")]),
    round(2, "t2", [ch("a.com", "token", "reissued")]),
  ];
  const [cookie] = classifyCookies(rounds);
  assert.match(cookie.shape, /^A/, "跨轮累计到 rewritten+reissued 即为 A");
  assert.equal(cookie.changedRounds, 2);
});

test("只有单站成对重签时，不下「跨站一致」的结论", () => {
  const rounds = [round(1, "t1", [ch("only.com", "token", "rewritten"), ch("only.com", "token", "reissued")])];
  const r = analyze(rounds);
  assert.equal(r.aHosts.length, 1);
  assert.equal(r.sameShapeAcrossSites, false, "只有一个站点时谈不上「跨站一致」");
});

test("两个以上站点都成对重签 ⇒ 跨站一致", () => {
  const rounds = [
    round(1, "t1", [
      ch("x.com", "token", "rewritten"),
      ch("x.com", "token", "reissued"),
      ch("y.com", "Oasis-Token", "rewritten"),
      ch("y.com", "Oasis-Token", "reissued"),
    ]),
  ];
  const r = analyze(rounds);
  assert.deepEqual(r.aHosts.sort(), ["x.com", "y.com"]);
  assert.equal(r.sameShapeAcrossSites, true);
});

test("同一轮里多个 host 一起变要被单独拎出来（跨站同时性的直接证据）", () => {
  const rounds = [
    round(1, "t1", [ch("a.com", "token", "rewritten")]),
    round(2, "t2", [ch("a.com", "token", "rewritten"), ch("b.com", "token", "rewritten")]),
  ];
  const hits = simultaneousRounds(rounds);
  assert.equal(hits.length, 1, "只有 round 2 是多站同轮");
  assert.equal(hits[0].round, 2);
  assert.deepEqual(hits[0].hosts.sort(), ["a.com", "b.com"]);
});

test("观测范围突然扩大时标 scopeJump，避免把「刚被看见」读成「刚登录」", () => {
  // 前两轮只盯 1 个 host，第三轮扩到 6 个 ⇒ 那一轮的 appeared 全是观测范围扩大
  const narrow = (n, at) => round(n, at, [ch("a.com", "t", "rewritten")]);
  const rounds = [
    narrow(1, "t1"),
    narrow(2, "t2"),
    round(3, "t3", [
      ch("b.com", "BDUSS", "appeared"),
      ch("c.com", "BDUSS", "appeared"),
      ch("d.com", "BDUSS", "appeared"),
      ch("e.com", "BDUSS", "appeared"),
      ch("f.com", "BDUSS", "appeared"),
      ch("a.com", "t", "rewritten"),
    ]),
  ];
  const hits = simultaneousRounds(rounds);
  const last = hits.find((h) => h.round === 3);
  assert.ok(last, "第三轮多站变动要被拎出");
  assert.equal(last.scopeJump, true, "host 数 1→6 属于观测范围扩大");
  assert.equal(last.appearedHosts.length, 5);
  assert.deepEqual(last.rewrittenHosts, ["a.com"]);
});

test("scopeJump 为 false 时，多站重写是可信的站点级同时性", () => {
  const wide = (n, at) => round(n, at, [ch("a.com", "t", "rewritten"), ch("b.com", "t", "rewritten")]);
  const rounds = [wide(1, "t1"), wide(2, "t2")];
  const hits = simultaneousRounds(rounds);
  assert.equal(hits.length, 2);
  for (const h of hits) assert.equal(h.scopeJump, false);
});

test("会话 cookie（persistent:false）被标出来，避免混进「掉登录」的解释", () => {
  const rounds = [round(1, "t1", [ch("d.com", "ds_session_id", "appeared", false)])];
  const [cookie] = classifyCookies(rounds);
  assert.equal(cookie.persistent, false);
  assert.match(cookie.shape, /^C/);
});

// ── 同一瞬间批量重写：证明「写入者在站点之下那一层」 ────────────────────────

const rw = (host, name, to) => ({ host, name, kind: "rewritten", to });

test("同一毫秒跨 host 的重写被拎成一批；毫秒不同就不算同一批", () => {
  const rounds = [
    round(1, "t1", [
      rw("a.com", "t", "2026-01-01T00:00:00.000Z"),
      rw("b.com", "t", "2026-01-01T00:00:00.000Z"),
      rw("c.com", "t", "2026-01-01T00:00:00.001Z"), // 差 1ms，不同批
      rw("d.com", "t", "2026-01-01T00:00:05.000Z"),
    ]),
  ];
  const batches = bulkRewriteRounds(rounds);
  assert.equal(batches.length, 1, "只有 a/b 落在同一毫秒");
  assert.deepEqual(batches[0].hosts.sort(), ["a.com", "b.com"]);
  assert.equal(batches[0].count, 2);
});

test("单站多条 cookie 同毫秒不算跨站批次（≥2 host 才算）", () => {
  const rounds = [
    round(1, "t1", [
      rw("a.com", "token", "2026-01-01T00:00:00.000Z"),
      rw("a.com", "user", "2026-01-01T00:00:00.000Z"),
    ]),
  ];
  assert.equal(bulkRewriteRounds(rounds).length, 0, "同一 host 两条 ≠ 跨 host");
});

test("cleanReissue：批次内无人换票为 true，混进重签则为 false", () => {
  const pure = [
    round(1, "t1", [
      rw("a.com", "t", "2026-01-01T00:00:00.000Z"),
      rw("b.com", "t", "2026-01-01T00:00:00.000Z"),
    ]),
  ];
  assert.equal(bulkRewriteRounds(pure)[0].cleanReissue, true);
  assert.deepEqual(bulkRewriteRounds(pure)[0].reissuedSameRound, []);

  const mixed = [
    round(1, "t1", [
      rw("a.com", "t", "2026-01-01T00:00:00.000Z"),
      rw("b.com", "t", "2026-01-01T00:00:00.000Z"),
      { host: "b.com", name: "t", kind: "reissued", to: "2027-01-01T00:00:00.000Z" },
    ]),
  ];
  const batch = bulkRewriteRounds(mixed)[0];
  assert.equal(batch.cleanReissue, false, "b.com/t 同轮换了票，这批不是纯重写");
  assert.deepEqual(batch.reissuedSameRound, ["b.com/t"]);
});

test("acquires 只收批次成员的邻近事件，且 Δ ≤ 2000ms", () => {
  const changes = [
    rw("a.com", "t", "2026-01-01T00:00:00.000Z"),
    rw("b.com", "t", "2026-01-01T00:00:00.000Z"),
  ];
  const rounds = [
    {
      round: 1,
      at: "t1",
      items: changes.map((c) => ({ host: c.host, name: c.name, persistent: true })),
      changes,
      correlated: [
        {
          ...changes[0],
          candidates: [
            { at: "2026-01-01T00:00:00.500Z", deltaMs: 500, event: "acquire", pid: 111, purpose: "browser-attach" },
            { at: "2026-01-01T00:01:00.000Z", deltaMs: 60000, event: "acquire", pid: 222, purpose: "太远" },
          ],
        },
        {
          // 不是批次成员，事件不该被算进来
          host: "z.com",
          name: "t",
          kind: "rewritten",
          to: "2026-01-01T00:00:00.000Z",
          candidates: [
            { at: "2026-01-01T00:00:00.500Z", deltaMs: 500, event: "acquire", pid: 333, purpose: "非成员" },
          ],
        },
      ],
    },
  ];
  const [batch] = bulkRewriteRounds(rounds);
  assert.equal(batch.acquires.length, 1, "超时的与非成员的事件都被排除");
  assert.equal(batch.acquires[0].pid, 111);
});
