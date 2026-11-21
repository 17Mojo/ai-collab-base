/**
 * 登录等待期的**凭据判据**（N71 ④）
 *
 * ## 它守什么
 *
 * 2026-11-20 13:30 实测：chatglm 凭据明明在（`chatglm_token` ×1，持久，
 * 到期 2026-12-20），页面却判游客态 ⇒ 脚本**干等 15 分钟等人扫码**。
 *
 * 而动态层读出来 `is_guest: true` ⇒ token 已被**同名覆盖成游客版**
 * ⇒ **人扫码也换不回 cookie 里那一份** ⇒ 那 15 分钟是白等的。
 *
 * ⇒ 判据必须能区分「不在」与「在但是游客版」——
 *   这两件事在回执里长得几乎一样，但**处置完全相反**：
 *   - 「不在」⇒ 人扫一下码就好 ⇒ **等**
 *   - 「在但是游客版」⇒ 人扫了码，cookie 里**还是那个游客版** ⇒ **白等**
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  CREDENTIAL_DISPOSITION,
  credentialDisposition,
  verdictOfCredentialFacts,
} from "./login-credential-verdict.mjs";

// ─────────────────────────────────────────────────────────────────────
// 1 · 三种处置
// ─────────────────────────────────────────────────────────────────────

test("★ 凭据在但 is_guest=true ⇒ 游客版 ⇒ 等人没用", () => {
  const d = credentialDisposition({
    platform: "chatglm",
    present: ["chatglm_token"],
    chatglmToken: { present: true, isGuest: true, hasGuestField: true },
    staticFp: { total: 20, byName: { chatglm_token: { count: 1 } } },
  });
  assert.equal(d.disposition, CREDENTIAL_DISPOSITION.GUEST_COVERED);
  assert.equal(d.waitUseful, false, "游客版 ⇒ 等人扫码没有用");
  assert.match(d.headline, /游客版/);
  assert.ok(d.nextActions.length >= 2, "必须给出可执行的下一步");
});

test("★ 凭据在但是真凭据 ⇒ 不该喊人（页面不认是别的问题）", () => {
  const d = credentialDisposition({
    platform: "chatglm",
    present: ["chatglm_token"],
    chatglmToken: { present: true, isGuest: false, hasGuestField: true },
    staticFp: { total: 20, byName: { chatglm_token: { count: 1 } } },
  });
  assert.equal(d.disposition, CREDENTIAL_DISPOSITION.PRESENT);
  assert.equal(d.waitUseful, false, "凭据在且是真凭据 ⇒ 等人扫码没有意义");
  assert.match(d.why, /服务端会话|不一致/);
});

test("★ 凭据不在 ⇒ 该等人扫码", () => {
  const d = credentialDisposition({
    platform: "yiyan",
    present: [],
    chatglmToken: null,
    staticFp: { total: 3, byName: {} },
  });
  assert.equal(d.disposition, CREDENTIAL_DISPOSITION.ABSENT);
  assert.equal(d.waitUseful, true, "凭据不在 ⇒ 该等");
});

// ─────────────────────────────────────────────────────────────────────
// 2 · 边界：不可分辨的不要猜
// ─────────────────────────────────────────────────────────────────────

test("★ is_guest 拿不到（null）⇒ 不当游客版，也不当真凭据", () => {
  // chatglm_token 在，但没有 is_guest 字段（可能不是 JWT）
  const d = credentialDisposition({
    platform: "chatglm",
    present: ["chatglm_token"],
    chatglmToken: { present: true, isGuest: null, hasGuestField: false },
    staticFp: { total: 20, byName: { chatglm_token: { count: 1 } } },
  });
  // 有凭据在 ⇒ 不是 absent；不是 true ⇒ 不是 guest-covered
  assert.equal(d.disposition, CREDENTIAL_DISPOSITION.PRESENT);
  assert.notEqual(d.disposition, CREDENTIAL_DISPOSITION.GUEST_COVERED);
});

test("静态指纹说「有」、页面说「没有」⇒ 仍是 present（不许因为页面没读到就当不在）", () => {
  const d = credentialDisposition({
    platform: "chatglm",
    present: [], // 页面上读不到（可能 HttpOnly）
    chatglmToken: null,
    staticFp: { total: 20, byName: { chatglm_token: { count: 1 } } },
  });
  assert.equal(d.disposition, CREDENTIAL_DISPOSITION.PRESENT);
  assert.equal(d.waitUseful, false);
});

test("静态指纹说「有」但页面说 is_guest=true ⇒ 仍按游客版（动态事实优先）", () => {
  const d = credentialDisposition({
    platform: "chatglm",
    present: ["chatglm_token"],
    chatglmToken: { present: true, isGuest: true, hasGuestField: true },
    staticFp: { total: 20, byName: { chatglm_token: { count: 1 } } },
  });
  assert.equal(d.disposition, CREDENTIAL_DISPOSITION.GUEST_COVERED);
});

// ─────────────────────────────────────────────────────────────────────
// 3 · 摘要与结构
// ─────────────────────────────────────────────────────────────────────

test("summary 一行能直接进日志", () => {
  const v = verdictOfCredentialFacts({
    platform: "chatglm",
    present: ["chatglm_token"],
    chatglmToken: { present: true, isGuest: true, hasGuestField: true },
  });
  assert.match(v.summary, /凭据判据\[guest-covered\]/);
  assert.ok(v.summary.length < 120, "摘要要短（进日志/回执）");
});

test("处置里必须带 detail（回执要能回查）", () => {
  const d = credentialDisposition({
    platform: "chatglm",
    present: ["chatglm_token"],
    chatglmToken: { present: true, isGuest: true, hasGuestField: true },
    staticFp: { total: 20, byHost: { "chatglm.cn": 4 } },
  });
  assert.equal(d.detail.guestCovered, true);
  assert.deepEqual(d.detail.presentNames, ["chatglm_token"]);
  assert.equal(d.detail.staticTotal, 20);
});

test("未知平台（没登记凭据名）也不许崩", () => {
  const d = credentialDisposition({ platform: "unknown-site", present: [] });
  assert.ok(d.disposition);
  assert.equal(typeof d.waitUseful, "boolean");
});

// ─────────────────────────────────────────────────────────────────────
// 4 · 名单不许漂移
//
// 2026-11-20 实测：`l2-platform-auto.mjs` 里自己抄了一份凭据名单，
// 与 `PLATFORM_CREDENTIALS` **对不上**（少 4 个）⇒ 两处清单漂移
// ⇒ 「某站凭据在不在」判错 ⇒ **登录判据跟着错**。
//
// ⇒ 凭据名单**只此一份**，别处 import；守护钉住这一点。
// ─────────────────────────────────────────────────────────────────────

test("★ 凭据名单只有一份（PLATFORM_CREDENTIALS 与 ALL_CREDENTIALS 必须一致）", async () => {
  const { ALL_CREDENTIALS, PLATFORM_CREDENTIALS } = await import(
    "./login-credential-verdict.mjs"
  );
  const flat = [...new Set(Object.values(PLATFORM_CREDENTIALS).flat())].sort();
  assert.deepEqual(
    [...ALL_CREDENTIALS].sort(),
    flat,
    "ALL_CREDENTIALS 必须等于 PLATFORM_CREDENTIALS 的去重并集",
  );
});

test("★ 任何脚本都不许自己抄一份凭据名单（只能 import）", async () => {
  const { readdirSync, readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const dir = fileURLToPath(new URL(".", import.meta.url));

  // 名单里的**具体** cookie 名（避免误伤普通字符串）
  const NAMES = ["BDUSS", "hy_token", "Oasis-Token", "yb_token", "ds_session_id"];
  const offenders = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".mjs") && !x.endsWith(".test.mjs"))) {
    if (f === "login-credential-verdict.mjs") continue; // 定义处
    // ⚠️ **只看代码，不看注释** —— 注释里提到凭据名是正常的
    //   （解释「为什么这个站要这些凭据」），那不是「抄了一份清单」。
    const src = readFileSync(join(dir, f), "utf8")
      .split("\n")
      .filter((ln) => !/^\s*(\/\/|\*|\/\*)/.test(ln))
      .join("\n");
    // 出现多个具体凭据名 ⇒ 大概率是抄了一份清单
    const hit = NAMES.filter((n) => src.includes(`"${n}"`) || src.includes(`'${n}'`));
    if (hit.length >= 3) offenders.push(`${f}（含 ${hit.join(",")}）`);
  }
  assert.deepEqual(
    offenders,
    [],
    `这些脚本自己抄了凭据名单（会与 PLATFORM_CREDENTIALS 漂移）：${offenders.join("; ")}\n` +
      `改法：从 login-credential-verdict.mjs import ALL_CREDENTIALS`,
  );
});

// ─────────────────────────────────────────────────────────────────────
// ★ 凭据清单不许漂移（2026-11-21 加）
//
// ## 它挡的是什么
//
// 站点会**改 cookie 名**。实测：kimi 的凭据样 cookie 已从 `ds_session_id`
// 变成 `HMACCOUNT`（实证见 `auth-surface-2026-11-19.json` 的
// `raw.cookieNames`：`HMACCOUNT(S)`；(S) = 会话型）。
//
// ⇒ 清单没跟上 ⇒ 「凭据在不在」判错 ⇒ 驱动报
//   「凭据判据[absent]：没有登录凭据 —— 需要人扫码」
//   ⇒ **kimi 明明已登录，却被判成没登录** ⇒ 等人扫码白等。
//
// ⇒ 守护：清单里每个名字都必须**在某份实证工件里出现过**
//   （工件记录的是真机 cookie 名，不是我们抄的清单）
//   ⇒ 清单与现实漂移 ⇒ 这条守护变红 ⇒ 有人去核。
// ─────────────────────────────────────────────────────────────────────

test("★ 凭据清单里的每个名字都必须在**真机实证工件**里出现过（防漂移）", async () => {
  const { readFileSync, readdirSync, existsSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const { join } = await import("node:path");
  const { PLATFORM_CREDENTIALS } = await import("./login-credential-verdict.mjs");

  // 实证工件目录：记录了**真机上的** cookie 名（不是我��抄的清单）
  const dir = fileURLToPath(
    new URL("../../../collaboration/results/real-machine-runs/evidence/", import.meta.url),
  );
  assert.ok(existsSync(dir), `找不到实证工件目录 ${dir}`);

  // ⚠️ 扫**所有**工件，不只一份 ——
  //   一份工件未必覆盖全部站（2026-11-21 实测：`auth-surface-2026-11-19.json`
  //   里有 deepseek / kimi，没有 yiyan / stepfun ⇒ 用单份工件判会误报）。
  const known = new Set();
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) {
    const raw = readFileSync(join(dir, f), "utf-8");
    for (const m of raw.matchAll(/"([A-Za-z0-9_\-]+)\(S\)"/g)) known.add(m[1]);
    for (const m of raw.matchAll(/"([A-Za-z0-9_\-]+)"/g)) known.add(m[1]);
  }

  const missing = [];
  for (const [platform, names] of Object.entries(PLATFORM_CREDENTIALS)) {
    for (const n of names) {
      if (!known.has(n)) missing.push(`${platform}: ${n}`);
    }
  }
  assert.deepEqual(
    missing,
    [],
    `这些凭据名在实证工件（auth-surface-2026-11-19.json）里查不到\n` +
      `⇒ 清单可能已漂移（站点改 cookie 名了）⇒ 「凭据在不在」会判错 ⇒ 等扫码白等\n` +
      `⇒ 去真机核一次并更新清单（工件也要更新）`,
  );
});
