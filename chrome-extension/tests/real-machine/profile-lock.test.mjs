/**
 * 共享 profile 的单实例锁（N71 ①）
 *
 * ## 它守什么
 *
 * N71 的审计结论：
 *
 * > **cookie 是罐级被重写，不是各自过期。**
 * > `Default/Cookies` 的 `creation_utc` 显示 chatglm.cn(22:49:12-13)、
 * > .baidu.com(22:49:17)、.www.kimi.com(22:49:22)、chat.deepseek.com(22:49:26)
 * > 在**同一瞬间**重建；`.baidu.com` 的 `BDUSS`（一年期持久 cookie）**直接消失**。
 *
 * > 两个实例同时 `launchPersistentContext` 同一目录，**两个都能起来**
 * > （ProcessSingleton 未拦住）。
 *
 * ⇒ 两个实例同时开同一 profile ⇒ 各自写 `Default/Cookies` ⇒
 * **后写的覆盖先写的** ⇒ 登录态被无声抹掉。
 *
 * 2026-11-20 当天又复现：起常驻实例时 exitCode=21（profile 被占用），
 * lsof 查出 PID 30929 这个孤儿进程还占着 profile（152 个 fd）。
 * 现场证据 `evidence/profile-orphan-2026-11-20.json`。
 *
 * ## 守的三条
 *
 * 1. **互斥**：同一 profile 同时只能有一个实例；
 * 2. **能说清谁占着**（不只是「被占用」）；
 * 3. **陈旧锁能接管**（进程被强杀 ⇒ 锁会留下 ⇒ 不能把 profile 永久卡住）。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  acquireProfileLock,
  isPidAlive,
  LOCK_DIR_NAME,
  STALE_MS,
  readProfileEvents,
} from "./profile-lock.mjs";

function makeProfile() {
  const root = mkdtempSync(join(tmpdir(), "profile-lock-"));
  // profile 需要有 Default/ 才像真的（锁本身不检查，但保持一致）
  writeFileSync(join(root, "placeholder"), "x");
  return root;
}

// ─────────────────────────────────────────────────────────────────────
// 1 · 互斥
// ─────────────────────────────────────────────────────────────────────

test("★ 同一 profile 只能有一个实例持锁", () => {
  const profile = makeProfile();
  const a = acquireProfileLock(profile, { purpose: "A" });
  assert.equal(a.acquired, true);

  const b = acquireProfileLock(profile, { purpose: "B" });
  assert.equal(b.acquired, false, "第二个实例必须拿不到锁");

  a.release();
  // 释放后应当能拿到
  const c = acquireProfileLock(profile, { purpose: "C" });
  assert.equal(c.acquired, true, "释放后应当能重新拿到锁");
  c.release();
});

test("★ 拿不到锁时要说清「谁占着」（不只是「被占用」）", () => {
  const profile = makeProfile();
  const a = acquireProfileLock(profile, { purpose: "L2-longcat" });
  const b = acquireProfileLock(profile, { purpose: "probe" });

  assert.equal(b.acquired, false);
  assert.match(String(b.holder), /L2-longcat/, "必须报出持有者的用途");
  assert.match(String(b.holder), /pid/);
  assert.ok(b.reason && b.reason.length > 0, "必须给出原因");

  a.release();
});

test("20 个并发抢锁 ⇒ 恰好 1 个拿到", () => {
  const profile = makeProfile();
  const results = [];
  for (let i = 0; i < 20; i++) {
    results.push(acquireProfileLock(profile, { purpose: `p${i}` }));
  }
  const got = results.filter((r) => r.acquired);
  assert.equal(got.length, 1, `应当恰好 1 个拿到锁，实际 ${got.length} 个`);
  got[0].release();
});

// ─────────────────────────────────────────────────────────────────────
// 2 · 陈旧锁可接管
// ─────────────────────────────────────────────────────────────────────

test("★ 持有进程已不存在 ⇒ 锁是陈旧的 ⇒ 可以接管（并留痕）", () => {
  const profile = makeProfile();
  // 造一个「持有者 pid 不存在」的锁
  const lockDir = join(profile, LOCK_DIR_NAME);
  mkdirSync(lockDir, { recursive: true });
  writeFileSync(
    join(lockDir, "owner.json"),
    JSON.stringify({ pid: 999999999, purpose: "dead-one", at: new Date().toISOString() }),
  );

  const res = acquireProfileLock(profile, { purpose: "new-one", force: true });
  assert.equal(res.acquired, true, "陈旧锁必须能接管");
  assert.equal(res.stolen, true);
  assert.ok(res.reason, "接管必须说明原因");

  // 留痕：stolen.json 记着上一任
  const stolen = JSON.parse(readFileSync(join(profile, LOCK_DIR_NAME, "stolen.json"), "utf8"));
  assert.equal(stolen.previous.pid, 999999999);
  assert.equal(stolen.by.purpose, "new-one");
  assert.ok(stolen.why, "留痕要写明为什么接管");

  res.release();
});

test("★ 陈旧锁**默认自动接管**，但必须留痕（不静默抢）", () => {
  // 2026-11-20 调整：原设计是「陈旧锁也要 force 才接管」——
  // 实测发现这几乎等于「锁经常把 workflow 挡住」（进程被 SIGKILL 后锁必然留下，
  // 每个后续实例都得手动加 PROFILE_LOCK_FORCE=1）。
  //
  // ⇒ 改成：持有进程确实已死 ⇒ **自动接管，但大声留痕**。
  //   「持有进程还活着」才是真并发 ⇒ 那必须挡。
  const profile = makeProfile();
  const lockDir = join(profile, LOCK_DIR_NAME);
  mkdirSync(lockDir, { recursive: true });
  writeFileSync(
    join(lockDir, "owner.json"),
    JSON.stringify({ pid: 999999999, purpose: "dead-one", at: new Date().toISOString() }),
  );

  const res = acquireProfileLock(profile, { purpose: "new-one" });
  assert.equal(res.acquired, true, "陈旧锁应当自动接管");
  assert.equal(res.stolen, true);
  assert.ok(res.reason, "接管必须说明原因");
  // 留痕文件必须在
  assert.ok(
    existsSync(join(profile, LOCK_DIR_NAME, "stolen.json")),
    "接管必须留痕（stolen.json）—— 否则「悄悄抢了锁」没人知道",
  );
  res.release();
});

test("★ 持有进程**还活着** ⇒ 拒绝接管（那才是真并发）", () => {
  const profile = makeProfile();
  const lockDir = join(profile, LOCK_DIR_NAME);
  mkdirSync(lockDir, { recursive: true });
  // 用**自己的 pid**（进程确实活着）⇒ 必须是真并发
  writeFileSync(
    join(lockDir, "owner.json"),
    JSON.stringify({ pid: process.pid, purpose: "alive-one", at: new Date().toISOString() }),
  );

  const res = acquireProfileLock(profile, { purpose: "new-one" });
  assert.equal(res.acquired, false, "活进程持锁时必须拒绝（哪怕 force 也不该无声抢）");
  assert.match(String(res.reason), /活跃进程/);
});

test("持有者信息缺失（owner.json 损坏）⇒ 也当陈旧处理，不让锁永久卡住", () => {
  const profile = makeProfile();
  const lockDir = join(profile, LOCK_DIR_NAME);
  mkdirSync(lockDir, { recursive: true });
  writeFileSync(join(lockDir, "owner.json"), "{ 这不是合法 JSON");

  const res = acquireProfileLock(profile, { purpose: "new-one" });
  assert.equal(res.acquired, true, "写坏的 owner.json 不该把 profile 永久卡住");
  res.release();
});

test("心跳超时也算陈旧（进程还在但卡死了）", () => {
  const profile = makeProfile();
  const lockDir = join(profile, LOCK_DIR_NAME);
  mkdirSync(lockDir, { recursive: true });
  const old = new Date(Date.now() - STALE_MS - 60_000).toISOString();
  writeFileSync(
    join(lockDir, "owner.json"),
    JSON.stringify({ pid: process.pid, purpose: "stuck", at: old }),
  );

  const res = acquireProfileLock(profile, { purpose: "new-one", force: true });
  assert.equal(res.acquired, true, "心跳超时应当可接管");
  assert.equal(res.stolen, true);
  res.release();
});

// ─────────────────────────────────────────────────────────────────────
// 3 · pid 存活性判定
// ─────────────────────────────────────────────────────────────────────

test("isPidAlive：自己的 pid 活着", () => {
  assert.equal(isPidAlive(process.pid), true);
});

test("isPidAlive：不存在的 pid 是死的", () => {
  assert.equal(isPidAlive(999999999), false);
});

test("isPidAlive：非法输入按死的处理", () => {
  assert.equal(isPidAlive(0), false);
  assert.equal(isPidAlive(-1), false);
  assert.equal(isPidAlive(NaN), false);
});

// ─────────────────────────────────────────────────────────────────────
// 4 · 锁目录的位置与形态
// ─────────────────────────────────────────────────────────────────────

test("锁放在 profile 里（不是全局临时目录）", () => {
  const profile = makeProfile();
  const res = acquireProfileLock(profile, { purpose: "x" });
  assert.equal(res.lockDir, join(profile, LOCK_DIR_NAME));
  assert.ok(existsSync(res.lockDir));
  res.release();
});

test("release 之后锁目录消失", () => {
  const profile = makeProfile();
  const res = acquireProfileLock(profile, { purpose: "x" });
  assert.ok(existsSync(res.lockDir));
  res.release();
  assert.equal(existsSync(res.lockDir), false);
});

test("release 幂等（调两次不会报错）", () => {
  const profile = makeProfile();
  const res = acquireProfileLock(profile, { purpose: "x" });
  res.release();
  res.release(); // 不该抛
});

// ─────────────────────────────────────────────────────────────────────
// 5 · 所有开浏览器的脚本必须走带锁入口（防回归）
//
// N71 的教训：问题存在了很久才被发现，因为它**不会报错** ——
// 两个实例都能起来，只是 cookie 被悄悄抹掉。
//
// ⇒ 必须有一条**静态**守护：任何 `chromium.launchPersistentContext(...)`
//   的直接调用都不许出现（只能通过 launchGuardedContext）。
// ─────────────────────────────────────────────────────────────────────

test("★ 任何脚本都不得直接调 chromium.launchPersistentContext（必须走带锁入口）", () => {
  const dir = fileURLToPath(new URL(".", import.meta.url));
  const offenders = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".mjs") && !x.endsWith(".test.mjs"))) {
    const src = readFileSync(join(dir, f), "utf8");
    // 例外：
    // - profile-lock.mjs 自己就是那个包装层
    // - browser-attach.mjs 自己取锁（它是「自己开浏览器」的入口，
    //   锁就加在它的 launch 分支里 —— 换成 launchGuardedContext 反而绕）
    // - browser-host.mjs 是**常驻实例的启动器**：它本来就该独占这份 profile，
    //   它启动成功后常驻，后续脚本都**接它**（connectOverCDP）而不是各开各的
    if (["profile-lock.mjs", "browser-attach.mjs", "browser-host.mjs"].includes(f)) continue;
    if (/chromium\s*\.\s*launchPersistentContext\s*\(/.test(src)) {
      offenders.push(f);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `这些脚本直接开了浏览器（会绕过单实例锁 ⇒ 互相抹 cookie）：${offenders.join(", ")}\n` +
      `改法：用 launchGuardedContext(chromium, PROFILE, launchOptions, { purpose }) 代替`,
  );
});

test("★ browser-attach 的 launch 分支必须取锁（它是「自己开浏览器」的入口）", () => {
  const src = readFileSync(
    fileURLToPath(new URL("./browser-attach.mjs", import.meta.url)),
    "utf8",
  );
  assert.ok(
    /acquireProfileLock/.test(src),
    "browser-attach 是「自己开浏览器」的入口 ⇒ 它必须取锁",
  );
  // 且锁必须在 launchPersistentContext **之前**取
  const lockAt = src.indexOf("acquireProfileLock");
  const launchAt = src.indexOf("launchPersistentContext");
  assert.ok(
    lockAt > 0 && launchAt > 0 && lockAt < launchAt,
    "必须**先取锁再开浏览器**（反了就白锁）",
  );
});

test("★ browser-host（常驻实例启动器）也必须取锁", () => {
  const src = readFileSync(
    fileURLToPath(new URL("./browser-host.mjs", import.meta.url)),
    "utf8",
  );
  assert.ok(
    /acquireProfileLock|launchGuardedContext/.test(src),
    "常驻实例也占着 profile ⇒ 它启动时也必须取锁",
  );
});

// ─────────────────────────────────────────────────────────────────────
// 5 · 事件日志的落点（N71 ⑥）
//
// 事件日志是「谁在什么时候动了这份 profile」的**唯一**证据来源。
// ⇒ 它**必须活过锁目录**（锁目录在释放时会被整个删掉）。
// ─────────────────────────────────────────────────────────────────────

test("★ 事件日志写在 profile 根目录，**不在**锁目录里（锁目录会被删）", () => {
  const profile = makeProfile();
  const res = acquireProfileLock(profile, { purpose: "evt" });
  // 锁目录里不该有 events 文件
  assert.equal(
    existsSync(join(res.lockDir, ".ai-collab-profile-events.jsonl")),
    false,
    "事件日志不能放在锁目录里（释放时锁目录会被整个删掉）",
  );
  // 释放后，事件日志必须还在
  res.release();
  const evs = readProfileEvents(profile);
  assert.ok(evs.length >= 2, "取锁与释放都要留下事件");
  assert.ok(
    evs.some((e) => e.event === "acquire") && evs.some((e) => e.event === "release"),
    "事件必须同时含 acquire 与 release",
  );
});

test("★ 被拒的事件也要记（谁被拒 + 当时占着谁 = 两个实例重叠的可读证据）", () => {
  const profile = makeProfile();
  const a = acquireProfileLock(profile, { purpose: "A" });
  const b = acquireProfileLock(profile, { purpose: "B" });
  assert.equal(b.acquired, false);
  a.release();

  const rejected = readProfileEvents(profile).filter((e) => e.event === "rejected");
  assert.ok(rejected.length >= 1, "被拒必须记一笔");
  assert.equal(rejected[0].purpose, "B");
  assert.equal(rejected[0].holderPid, process.pid, "要记下当时占着的是谁");
});

test("★ profile 目录还不存在 ⇒ 建出来并拿到锁，不许说成「并发冲突」", () => {
  // 反面教材（实测 2026-11-25）：`/tmp` 被系统清过之后，`gate:ax` / `gate:a11y`
  // 全都打印「拒绝并发开 … 持有者：null」。真实原因是 mkdirSync(lockDir) 的父目录
  // 不存在（ENOENT），而那句话会把人引向 `PROFILE_LOCK_FORCE=1` —— 真并发时强制
  // 接管会互抹 cookie，正是 N71 要防的。
  const root = mkdtempSync(join(tmpdir(), "profile-lock-"));
  const missing = join(root, "not-yet-created", "profile");

  const a = acquireProfileLock(missing, { purpose: "first-run" });
  assert.equal(a.acquired, true, `profile 不存在不是并发冲突，实际 reason：${a.reason}`);
  assert.equal(a.reason, null);
  assert.doesNotMatch(String(a.reason ?? ""), /创建锁目录失败/, "不许把 ENOENT 报成创建失败");
  a.release();

  // 建出来之后，互斥语义照旧
  const b = acquireProfileLock(missing, { purpose: "B" });
  assert.equal(b.acquired, true);
  const c = acquireProfileLock(missing, { purpose: "C" });
  assert.equal(c.acquired, false, "第二次必须拿不到 —— 预建目录不能顺手削弱互斥");
  b.release();
});
