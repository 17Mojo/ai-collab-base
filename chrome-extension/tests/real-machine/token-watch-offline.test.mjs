/**
 * **零干扰**的 token 观测器
 *
 * ## 它守什么
 *
 * 2026-11-20 的决定性证据：
 *
 * ```
 * chatglm_token 的 iat（**站点签发** token 的时刻）= 2026-11-20T10:15:46.000Z
 * cookie 库的 creation_utc（**写入** cookie 的时刻）= 2026-11-20T10:15:46.973Z
 * ⇒ 相差 973 毫秒
 * ```
 *
 * ⇒ **打开页面这个动作本身**就会让站点重新签发并写下游客版 token。
 * ⇒ 用「打开浏览器读 token」来观测 = **观测行为改变了被观测的状态**
 * ⇒ 观测到的「变成游客版」可能**正是观测自己造成的** ⇒ **结论不可信**。
 *
 * ⇒ 本模块只读 cookie 库的**元数据**（不开浏览器、不解密、不写）。
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  diffCookieMeta,
  correlateWithEvents,
  PHASE_FROM,
  TO_END_FROM,
} from "./token-watch-offline.mjs";

const item = (over = {}) => ({
  host: "chatglm.cn",
  name: "chatglm_token",
  createdAt: "2026-11-20T10:15:46.973Z",
  expiresAt: "2026-12-20T10:15:46.000Z",
  persistent: true,
  encLen: 467,
  ...over,
});

// ─────────────────────────────────────────────────────────────────────
// 1 · 变化检测
// ─────────────────────────────────────────────────────────────────────

test("★ creation_utc 变了 ⇒ 「被重新写入」", () => {
  const ch = diffCookieMeta(
    [item()],
    [item({ createdAt: "2026-11-21T03:00:00.000Z" })],
  );
  const rw = ch.find((c) => c.kind === "rewritten");
  assert.ok(rw, "必须识别出 rewritten");
  assert.match(rw.detail, /重新写入/);
});

test("★ expires_utc 变了 ⇒ 「被重新签发」（换了一张新票）", () => {
  const ch = diffCookieMeta(
    [item()],
    [item({ expiresAt: "2026-12-21T03:00:00.000Z" })],
  );
  const ri = ch.find((c) => c.kind === "reissued");
  assert.ok(ri, "必须识别出 reissued");
  assert.match(ri.detail, /重新签发/);
});

test("没变 ⇒ 没有变化", () => {
  assert.deepEqual(diffCookieMeta([item()], [item()]), []);
});

test("新出现的 cookie ⇒ appeared", () => {
  const ch = diffCookieMeta([], [item()]);
  assert.equal(ch[0].kind, "appeared");
});

test("消失的 cookie ⇒ vanished（被删或被登出清掉）", () => {
  const ch = diffCookieMeta([item()], []);
  assert.equal(ch[0].kind, "vanished");
  assert.match(ch[0].detail, /不见了/);
});

// ─────────────────────────────────────────────────────────────────────
// 2 · 与事件日志对齐
// ─────────────────────────────────────────────────────────────────────

test("★ cookie 被重写时，能找到时间窗内开过 profile 的进程", () => {
  const changes = diffCookieMeta(
    [item()],
    [item({ createdAt: "2026-11-21T03:00:00.000Z" })],
  );
  const events = [
    { at: "2026-11-21T03:00:05.000Z", pid: 1234, purpose: "sendbtn-discover", event: "acquire" },
  ];
  const c = correlateWithEvents(changes, events);
  assert.equal(c[0].candidates.length, 1);
  assert.equal(c[0].candidates[0].pid, 1234);
  assert.equal(c[0].candidates[0].purpose, "sendbtn-discover");
});

test("时间窗外的进程不算候选（不许硬凑）", () => {
  const changes = diffCookieMeta(
    [item()],
    [item({ createdAt: "2026-11-21T03:00:00.000Z" })],
  );
  const events = [
    { at: "2026-11-21T09:00:00.000Z", pid: 1234, purpose: "later", event: "acquire" },
  ];
  const c = correlateWithEvents(changes, events);
  assert.equal(c[0].candidates.length, 0);
});

test("没有 events 也不会崩", () => {
  const changes = diffCookieMeta([item()], [item({ createdAt: "x" })]);
  assert.doesNotThrow(() => correlateWithEvents(changes, []));
  assert.doesNotThrow(() => correlateWithEvents(changes, null));
});

// ─────────────────────────────────────────────────────────────────────
// 3 · 守护：观测器不许开浏览器
// ─────────────────────────────────────────────────────────────────────

test("★ 观测器**不许**打开浏览器（观测不得改变被观测的状态）", async () => {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const src = readFileSync(
    fileURLToPath(new URL("./token-watch-offline.mjs", import.meta.url)),
    "utf8",
  );
  // 注释里提到不算 —— 只看代码
  const code = src
    .split("\n")
    .filter((ln) => !/^\s*(\/\/|\*|\/\*)/.test(ln))
    .join("\n");
  assert.ok(
    !/launchPersistentContext|connectOverCDP|\.newPage\s*\(|\.goto\s*\(/.test(code),
    "离线观测器不得打开浏览器 —— 那会触发站点重签，污染观测",
  );
  assert.ok(!/from "playwright"/.test(code), "离线观测器不应依赖 playwright");
});

// ─────────────────────────────────────────────────────────────────────
// 4 · 跨进程对比（2026-11-20 实测踩到）
//
// 观测器是**跨进程**跑的（automation 每次起一个新进程）⇒
// 若把「上一次」只放在内存里，**每次都是首轮** ⇒ **永远检测不到变化**。
// ⇒ 「上一次」必须从**磁盘**读。
// ─────────────────────────────────────────────────────────────────────

test("★ readLastSample 从磁盘读上一次采样（跨进程）", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { readLastSample, countSamples } = await import("./token-watch-offline.mjs");

  const dir = mkdtempSync(join(tmpdir(), "tw-"));
  const f = join(dir, "s.jsonl");
  // 空文件
  assert.equal(readLastSample(f), null);
  assert.equal(countSamples(f), 0);

  // 写两轮
  writeFileSync(
    f,
    JSON.stringify({ round: 1, items: [{ host: "h", name: "n", createdAt: "t1" }] }) + "\n" +
      JSON.stringify({ round: 2, items: [{ host: "h", name: "n", createdAt: "t2" }] }) + "\n",
  );
  const last = readLastSample(f);
  assert.equal(last.length, 1);
  assert.equal(last[0].createdAt, "t2", "必须读到**最后一轮**");
  assert.equal(countSamples(f), 2);
});

test("★ 半行（崩溃时）不破坏读取（取到最后一个完整行）", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { readLastSample } = await import("./token-watch-offline.mjs");

  const dir = mkdtempSync(join(tmpdir(), "tw-"));
  const f = join(dir, "s.jsonl");
  writeFileSync(
    f,
    JSON.stringify({ round: 1, items: [{ createdAt: "t1" }] }) + "\n" + '{"round":2,"ite',
  );
  const last = readLastSample(f);
  assert.equal(last[0].createdAt, "t1", "应当取到最后一个**完整**行");
});

// ─────────────────────────────────────────────────────────────────────
// 5 · 跨天要能续上（2026-11-21 实测踩到）
//
// ⚠️ 原实现按 **UTC 日期**命名文件（`token-watch-offline-<UTC日期>.jsonl`）
//   ⇒ 本地 11-21 凌晨仍写进「11-20」那个文件；**一旦跨过 UTC 午夜**
//   就换成新文件 ⇒ 新文件里没有上次的采样 ⇒ 第一轮必然「无变化」
//   ⇒ **漏掉那一段的变化**。
//
// ⇒ 固定用一个文件（`token-watch-offline.jsonl`），跨天也续得上。
//   历史按 `at` 字段自带日期，查询时自己按天筛。
// ─────────────────────────────────────────────────────────────────────

test("★ 观测文件是**固定名**（跨天不能换文件，否则对比断链）", async () => {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const src = readFileSync(
    fileURLToPath(new URL("./token-watch-offline.mjs", import.meta.url)),
    "utf8",
  );
  assert.ok(
    /token-watch-offline\.jsonl/.test(src),
    "必须用固定文件名 —— 按日期命名会在跨 UTC 午夜时断链",
  );
  assert.ok(
    !/token-watch-offline-\$\{[^}]*slice\(0,\s*10\)/.test(src),
    "不许再按日期拼文件名",
  );
});

// ─────────────────────────────────────────────────────────────────────
// X · 口径必须写进数据（2026-11-21 第七轮）
// ─────────────────────────────────────────────────────────────────────
//
// 报告里把 `phaseS` 写成「打开页面后 N 秒」，而它算的是「距 acquire」。
// 一个名字读错一次，就把「页面开了多久」说成了「站点多久换一次票」。
// ⇒ 让每条证据自带口径字段，读数据的人不用翻实现。

test("★★★ coverage 必须自带口径：`phaseS` 距 acquire、`toEndS` 距 release", () => {
  assert.equal(PHASE_FROM, "acquire", "phaseS 的起算点是 acquire，不是「页面打开」");
  assert.equal(TO_END_FROM, "release", "toEndS 的起算点是会话释放，不是「页面关闭」");

  const t0 = Date.parse("2026-11-21T10:00:00.000Z");
  const events = [
    { event: "acquire", pid: 11, purpose: "browser-attach", at: new Date(t0).toISOString() },
    { event: "release", pid: 11, at: new Date(t0 + 200_000).toISOString() },
  ];
  // cookie 在 acquire 后 100 秒被写入
  const out = correlateWithEvents(
    // ⚠️ 变化记录用的是 `to` 字段（写入时刻），不是 `at`
    [{ host: "chatglm.cn", name: "chatglm_token", kind: "rewritten", to: new Date(t0 + 100_000).toISOString() }],
    events,
  );
  const c = out[0].coverage;
  assert.equal(c.phaseS, 100);
  assert.equal(c.toEndS, 100);
  assert.equal(c.phaseFrom, "acquire", "证据里必须带这个字段，否则读者会自己猜");
  assert.equal(c.toEndFrom, "release");
});

// ─────────────────────────────────────────────────────────────────────
// 6 · localStorage 载体（2026-12-15 r376 补）
//
// ## 为什么必须有这一组
//
// 观测器盯了 200+ 轮 `items=0`。根因不是探测器坏了，而是**它只读 cookie** ——
// 而元宝 / deepseek / stepfun / kimi 的凭据**主载体根本不是 cookie**
// （磁盘实测：`chat.stepfun.com` 上只有 localStorage 键 `oasis-token`，
//   `www.kimi.com` 上只有 `refresh_token`，cookie 侧一条都没有）。
//
// ⇒ **尺子缺了一角**（只量 cookie），不是**被观测对象没动**。
// ⇒ 这一组测试守住「第二条载体线」不许再被摘掉。
// ─────────────────────────────────────────────────────────────────────

test("★★ localStorage 侧能检出 appeared / rewritten / vanished 三种变化", async () => {
  const { diffStorageMeta } = await import("./token-watch-offline.mjs");
  const before = [
    { origin: "https://chat.stepfun.com", name: "Oasis-Token", rawKey: "oasis-token", valueLen: 658 },
    { origin: "https://yuanbao.tencent.com", name: "yb_token", rawKey: "LOCAL_AUTH_INFO_KEY_yuanbao.tencent.com", valueLen: 37177 },
    // ⚠️ kimi 的 `refresh_token` **身份未证**（清单里的 `HMACCOUNT` 是 cookie，
    //   不是这个 localStorage 键）⇒ 这里用**未登记形态**的名字，
    //   免得测试样本把「推断」当成「事实」传下去。
    { origin: "https://www.kimi.com", name: "refresh_token", rawKey: "refresh_token", valueLen: 608 },
  ];
  const after = [
    // 值长度变了 ⇒ 载荷换了 ⇒ 重新签发
    { origin: "https://chat.stepfun.com", name: "Oasis-Token", rawKey: "oasis-token", valueLen: 700 },
    { origin: "https://www.kimi.com", name: "refresh_token", rawKey: "refresh_token", valueLen: 608 },
    // 新出现
    { origin: "https://chat.deepseek.com", name: "userToken", rawKey: "userToken", valueLen: 93 },
    // 元宝那条不见了
  ];
  const ch = diffStorageMeta(before, after);
  const kinds = ch.map((c) => `${c.kind}:${c.origin}`).sort();
  assert.deepEqual(kinds, [
    "appeared:https://chat.deepseek.com",
    "rewritten:https://chat.stepfun.com",
    "vanished:https://yuanbao.tencent.com",
  ]);
  const rw = ch.find((c) => c.kind === "rewritten");
  assert.equal(rw.carrier, "localStorage", "变化记录必须自带载体口径");
  assert.equal(rw.from, 658);
  assert.equal(rw.to, 700);
  assert.equal(rw.rawKey, "oasis-token", "必须留底磁盘上的原始键名");
});

test("★★ 凭据名归一化：磁盘键名与清单名大小写/下划线形态不同也要匹配上", async () => {
  const { normalizeCredName } = await import("./token-watch-offline.mjs");
  assert.equal(normalizeCredName("Oasis-Token"), normalizeCredName("oasis-token"));
  assert.equal(normalizeCredName("Oasis-Token"), "oasistoken");
  assert.equal(normalizeCredName("HMACCOUNT"), "hmaccount");
  assert.notEqual(normalizeCredName("HMACCOUNT"), normalizeCredName("refresh_token"),
    "kimi 的 refresh_token 与清单里的 HMACCOUNT **不是同一个归一化名**");
});

test("★★★ 无据的键名映射**不许**进观测表（别把推断写成事实）", async () => {
  // r376 初稿曾在 `STORAGE_RAW_TO_CANON` 里写 `["refresh_token", "HMACCOUNT"]`
  //   —— 那**没有证据**：`auth-surface-2026-11-19.json` 里 kimi 的 `HMACCOUNT(S)`
  //   是 **cookie**（会话型），kimi 的 lsKeys 里没有它。
  // ⇒ 「磁盘上有 `refresh_token`」是事实；「它就是 `HMACCOUNT`」是推断。
  // ⇒ 断言：观测器采到的 kimi 键，规范名**不能**是 `HMACCOUNT`。
  const { readStorageMetaFingerprint } = await import("./token-watch-offline.mjs");
  const profile = process.env.PROFILE ||
    `${process.env.HOME}/Library/Application Support/rm-qianwen-l2-profile`;
  const fp = readStorageMetaFingerprint(profile);
  if (!fp.ok) return; // 该机没这个 profile ⇒ 本条不适用，跳过
  const kimi = fp.items.filter((i) => i.origin.includes("kimi"));
  for (const k of kimi) {
    assert.notEqual(k.name, "HMACCOUNT",
      "kimi 的 localStorage `refresh_token` 身份未证 ⇒ 不许被标成清单里的 HMACCOUNT");
  }
});

test("★★★ localStorage 变化**不做事件时间窗对齐**（没有时间锚点 ⇒ 不硬凑）", async () => {
  const { correlateWithEvents } = await import("./token-watch-offline.mjs");
  const t0 = Date.parse("2026-11-21T10:00:00.000Z");
  const events = [
    { event: "acquire", pid: 11, purpose: "browser-attach", at: new Date(t0).toISOString() },
  ];
  // localStorage 侧的 `from`/`to` 是**值长度**，不是时间 ⇒ 不能当时间戳用
  const out = correlateWithEvents(
    [{ carrier: "localStorage", kind: "rewritten", origin: "https://chat.stepfun.com", name: "Oasis-Token", from: 658, to: 700 }],
    events,
  );
  assert.equal(out.length, 0,
    "localStorage 变化没有时间锚点 ⇒ 宁可不做归因，也不能把无关事件说成触发源");
});

test("★★★ 没有 localStorage 基线时**首轮不报假变化**（老格式历史文件必须返回 null）", async () => {
  const { readLastStorageSample } = await import("./token-watch-offline.mjs");
  const { writeFileSync, mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");

  const dir = mkdtempSync(join(tmpdir(), "tw-lsbase-"));
  const f = join(dir, "old.jsonl");
  // 老格式：375 行历史里**没有** storageItems 字段
  writeFileSync(
    f,
    JSON.stringify({ round: 1, items: [], changes: [], correlated: [], events: 395 }) + "\n" +
      JSON.stringify({ round: 2, items: [], changes: [], correlated: [], events: 395 }) + "\n",
  );
  assert.equal(readLastStorageSample(f), null,
    "老格式（无 storageItems）⇒ 没有基线 ⇒ 首轮只建基线、不报 appeared 假变化");

  // 新格式：storageItems 是空数组 ⇒ **有基线**（空的）
  const f2 = join(dir, "new.jsonl");
  writeFileSync(f2, JSON.stringify({ round: 1, items: [], storageItems: [], storageChanges: [] }) + "\n");
  assert.deepEqual(readLastStorageSample(f2), [],
    "storageItems: [] ⇒ 有基线（空）⇒ 可以做 diff");
});

test("★★ `--out=` 参数化：默认仍是固定名，裸文件名落到证据目录", async () => {
  const { resolveOutFile, DEFAULT_OUT_NAME } = await import("./token-watch-offline.mjs");
  assert.equal(DEFAULT_OUT_NAME, "token-watch-offline.jsonl",
    "默认名不许改 —— 改了 375 行历史就断了链");
  assert.ok(resolveOutFile(null).endsWith("/token-watch-offline.jsonl"));
  assert.ok(resolveOutFile("token-watch-offline-wd2.jsonl").endsWith("/token-watch-offline-wd2.jsonl"));
  assert.equal(resolveOutFile("/tmp/x.jsonl"), "/tmp/x.jsonl", "绝对路径原样使用");
});

test("★★★ 同名归一化后撞车的两条键**不许**被当成同一条来 diff", async () => {
  // 实测踩到：stepfun 的 `oasis-token`(658B) 与 `tokenExpireAt`(14B)
  //   **归一化后都映射到 `Oasis-Token`** ⇒ 若按规范名当 key，
  //   diff 会把 14 字节那条和 658 字节那条配成一对 ⇒ 报出
  //   `rewritten 14 → 658` 的**假变化**。
  const { diffStorageMeta } = await import("./token-watch-offline.mjs");
  const before = [
    { origin: "https://chat.stepfun.com", name: "Oasis-Token", rawKey: "oasis-token", valueLen: 658 },
    { origin: "https://chat.stepfun.com", name: "Oasis-Token", rawKey: "tokenExpireAt", valueLen: 14 },
  ];
  const after = [
    { origin: "https://chat.stepfun.com", name: "Oasis-Token", rawKey: "oasis-token", valueLen: 658 },
    { origin: "https://chat.stepfun.com", name: "Oasis-Token", rawKey: "tokenExpireAt", valueLen: 14 },
  ];
  const ch = diffStorageMeta(before, after);
  assert.deepEqual(ch, [], "两条键都没变 ⇒ 不该有任何变化点（规范名撞车会造成假 rewritten）");
});

test("★★★ 观测口径版本：口径变了 ⇒ 旧基线不可比（不许报假变化）", async () => {
  const { readLastCaliber, OBSERVATION_CALIBER } = await import("./token-watch-offline.mjs");
  const { writeFileSync, mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "tw-caliber-"));

  // 老格式（无 caliber 字段）⇒ 无口径信息
  const f1 = join(dir, "a.jsonl");
  writeFileSync(f1, JSON.stringify({ round: 1, items: [], storageItems: [] }) + "\n");
  assert.equal(readLastCaliber(f1), null);

  // 有口径字段 ⇒ 读得到
  const f2 = join(dir, "b.jsonl");
  writeFileSync(f2, JSON.stringify({ round: 1, caliber: "v1", items: [], storageItems: [] }) + "\n");
  assert.equal(readLastCaliber(f2), "v1");
  // ⚠️ **不许把具体版本号写死在测试里** —— 口径一改版本号就变，
  //   写死会让这条测试变成「改口径就得改测试」的负担 ⇒ 反而会漏掉真变更。
  //   这里只断言「版本号有值且是字符串」。
  assert.equal(typeof OBSERVATION_CALIBER, "string");
  assert.ok(OBSERVATION_CALIBER.length > 0, "口径版本号不能为空");
});
