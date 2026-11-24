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
// 1.5 · deepseek：读数**分不清登录与游客** ⇒ 不判（N152，推翻 N148 的结论一档）
//
// ## 这段为什么改过两次
//
// 2026-11-24 上午（N148）：真机看到 `credentialLive.present = []` 而流程跑成功了，
// 于是认定「真凭据在 localStorage 的 userToken / settingsJwt」⇒ 判据改成
// 「cookie 空 + localStorage 有 ⇒ PRESENT」。
//
// 2026-11-24 晚（N152）：补冷启动自检时顺手做了一个对照 —— **全新临时 profile**
// （干净、无任何凭据）首访 deepseek：
//
//   | 观测 | 游客（干净 profile） | 登录态（真机 profile） |
//   |---|---|---|
//   | URL | `/sign_in` | `/` |
//   | cookie 库 `ds_session_id` | 有，加密 83 B | 有，加密 83 B |
//   | `userToken` | 有，30 字符 | 有，92 字符 |
//   | `settingsJwt` | 有，30 字符 | 有，419 字符 |
//
// ⇒ **游客态也有这些键**。判据只看「键在不在」⇒ 它对 deepseek 恒为 PRESENT，
//   分不清登录与游客。N148 的方向（不要误判 absent）是对的，
//   但落点错了：正确答案不是 PRESENT（那是假阳性），而是 **UNKNOWN**（不判）。
//
// 代价不对称：`waitUseful: false` 会让真跑在「页面判未登录」时提前收工、
// 并说「继续等没用，查服务端会话」⇒ 把人引向错的方向：
// 真正该做的是去扫码。而 UNKNOWN 只是「不下断言 + 继续等」，最坏是等满时限。
// ─────────────────────────────────────────────────────────────────────

test("★ deepseek：读数分不清登录与游客 ⇒ 不判 PRESENT（曾误判，N152 纠正）", () => {
  const d = credentialDisposition({
    platform: "deepseek",
    present: [],
    storagePresent: ["userToken", "settingsJwt"],
    chatglmToken: null,
    // 真机 profile 的静态指纹：ds_session_id 在库里（1 条、HttpOnly）
    staticFp: { total: 66, byName: { ds_session_id: { count: 1, httpOnlyCount: 1 } } },
  });
  assert.equal(
    d.disposition,
    CREDENTIAL_DISPOSITION.UNKNOWN,
    "游客态也有同样的键 ⇒ 不能判「凭据在」，否则真掉线时不会让人去扫码",
  );
  assert.equal(d.waitUseful, true, "不下断言时继续等，别提前收工");
  assert.match(d.headline, /分不清/);
  assert.match(d.why, /localStorage/, "要说清 localStorage 那边也分不清");
  assert.ok(
    !/不该喊人扫码/.test(d.why + d.headline),
    "不许套用 PRESENT 的处置措辞 —— 那句话会让流程停止等人",
  );
  assert.ok(
    (d.nextActions || []).some((a) => /页面判据/.test(a)),
    "必须把读者指向唯一还有区分力的那把尺子（页面判据）",
  );
});

test("★ deepseek：**游客形状与登录形状输出完全一样** —— 这就是「无区分力」的定义", () => {
  const guestShaped = credentialDisposition({
    platform: "deepseek",
    present: [],
    storagePresent: ["userToken", "settingsJwt"],
    chatglmToken: null,
    staticFp: { total: 64, byName: { ds_session_id: { count: 1, httpOnlyCount: 1 } } },
  });
  const loggedInShaped = credentialDisposition({
    platform: "deepseek",
    present: [],
    storagePresent: ["userToken", "settingsJwt"],
    chatglmToken: null,
    staticFp: { total: 66, byName: { ds_session_id: { count: 1, httpOnlyCount: 1 } } },
  });
  assert.equal(guestShaped.disposition, loggedInShaped.disposition);
  assert.equal(guestShaped.waitUseful, loggedInShaped.waitUseful);
  assert.equal(
    guestShaped.headline,
    loggedInShaped.headline,
    "一把分不清两者的尺子，输出必须一样 —— 不一样才是可疑的",
  );
});

test("★ deepseek：连 localStorage 都空时也仍是 UNKNOWN（不是 absent）", () => {
  const d = credentialDisposition({
    platform: "deepseek",
    present: [],
    storagePresent: [],
    chatglmToken: null,
    staticFp: { total: 66, byName: {} },
  });
  assert.equal(
    d.disposition,
    CREDENTIAL_DISPOSITION.UNKNOWN,
    "尺子无效时不能改口说「从来没有登录过」",
  );
  assert.equal(d.waitUseful, true);
});

test("★ PLATFORM_INDISTINCTIVE 点名的键必须真是该平台登记的键（否则文案在描述不存在的东西）", async () => {
  const { PLATFORM_INDISTINCTIVE, PLATFORM_CREDENTIALS, PLATFORM_STORAGE_CREDENTIALS } =
    await import("./login-credential-verdict.mjs");
  for (const [platform, ind] of Object.entries(PLATFORM_INDISTINCTIVE)) {
    const cookies = PLATFORM_CREDENTIALS[platform] || [];
    const storage = PLATFORM_STORAGE_CREDENTIALS[platform] || [];
    for (const n of ind.cookie) {
      assert.ok(
        cookies.includes(n),
        `${platform} 的 cookie 名 \`${n}\` 没在 PLATFORM_CREDENTIALS 里登记 —— ` +
          `表里说它「分不清」，可判据根本不读它`,
      );
    }
    for (const n of ind.storage) {
      assert.ok(
        storage.includes(n),
        `${platform} 的 localStorage 键 \`${n}\` 没在 PLATFORM_STORAGE_CREDENTIALS 里登记`,
      );
    }
    assert.ok(ind.evidence && ind.evidence.length > 20, "每条都必须带实测证据，否则无从复核");
  }
});



test("★ 没登记 storage 凭据的平台：storagePresent 说了也不算（不许凭空造判据）", () => {
  const d = credentialDisposition({
    platform: "yiyan",
    present: [],
    storagePresent: ["userToken"],
    chatglmToken: null,
    staticFp: { total: 3, byName: {} },
  });
  assert.equal(d.disposition, CREDENTIAL_DISPOSITION.ABSENT, "yiyan 没登记 storage 凭据 ⇒ 不受影响");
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
    // ── 豁免：变异工具（2026-11-24，N155）──────────────────────────
    //
    // `mutation-check.mjs` 的用途就是「把清单改坏，看守护红不红」——
    // 它的 `find:` / `replace:` **必然**引用清单里的名字（那正是它要改的东西）。
    // 不豁免的话，加一条「把 yb_token 加回 cookie 清单」的锚就会让这条守卫误报。
    //
    // ⚠️ 但豁免不能变成漏洞：**名字只许出现在 find:/replace: 锚里**。
    //   若哪天有人在 mutation-check 里写一份名单拿去做运行时逻辑，那条补偿会红。
    if (f === "mutation-check.mjs") {
      const stray = src
        .split("\n")
        .filter((ln) => NAMES.some((n) => ln.includes(`"${n}"`) || ln.includes(`'${n}'`)))
        .filter((ln) => !/^\s*(find|replace):/.test(ln));
      assert.deepEqual(
        stray,
        [],
        "mutation-check.mjs 里的凭据名只许出现在 `find:` / `replace:` 锚里 —— " +
          `出现在别处就是又抄了一份名单：\n  ${stray.join("\n  ")}`,
      );
      continue;
    }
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

// ─────────────────────────────────────────────────────────────────────
// ★ localStorage 侧的清单同样不许凭空写（N148）
//
// cookie 侧已有「名字必须在真机工件里出现过」的守护；localStorage 侧也要有，
// 否则 `PLATFORM_STORAGE_CREDENTIALS` 会变成一份「我记得是这几个键」的猜测 ——
// 而它一旦猜错，判据就会**在两个方向上都错**：
//   · 键名写错 ⇒ 明明有 token 却判 absent ⇒ 白等人扫码
//   · 多写一个通用键名（如 `theme`）⇒ 任何页面都能命中 ⇒ 永远判「凭据在」⇒ 永远不等人
// ─────────────────────────────────────────────────────────────────────

test("★ localStorage 凭据名都必须在**真机实证工件**里出现过（防猜）", async () => {
  const { readFileSync, readdirSync, existsSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const { join } = await import("node:path");
  const { ALL_STORAGE_CREDENTIALS } = await import("./login-credential-verdict.mjs");

  const dir = fileURLToPath(
    new URL("../../../collaboration/results/real-machine-runs/evidence/", import.meta.url),
  );
  assert.ok(existsSync(dir), `找不到实证工件目录 ${dir}`);

  const known = new Set();
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) {
    const raw = readFileSync(join(dir, f), "utf-8");
    for (const m of raw.matchAll(/"([A-Za-z0-9_\-@/.]+)"/g)) known.add(m[1]);
  }

  const missing = ALL_STORAGE_CREDENTIALS.filter((n) => !known.has(n));
  assert.deepEqual(
    missing,
    [],
    `这些 localStorage 键名在任何实证工件里都查不到：${missing.join(", ")}\n` +
      `⇒ 凭据清单已经变成猜测。跑一次\n` +
      `  SITES=<platform> OUT=... node tests/real-machine/auth-surface-probe.mjs\n` +
      `把键名采下来、工件进仓，再更新清单。`,
  );
});

// ─────────────────────────────────────────────────────────────────────
// ★ 接线：localStorage 的读数必须真的**传进**判据（N148）
//
// 判据本身有单测，但单测证明不了「调用方有没有把 storagePresent 递进去」——
// 这正是「函数对了、接线忘了」那一类（同族：N130 属性对渲染错、N133 组内不一致）。
// ─────────────────────────────────────────────────────────────────────

test("★ l2 驱动必须把 storagePresent 递给判据（否则新分支永远走不到）", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(
    new URL("./l2-platform-auto.mjs", import.meta.url),
    "utf8",
  );
  assert.match(
    src,
    /storagePresent:\s*live\?\.storagePresent/,
    "credFacts 里必须带 storagePresent —— 少了它，判据的 localStorage 分支是死代码",
  );
  // ★ 采样实现搬进共享模块后（N151），这里守的东西也要跟着换位子。
  //   原来守「驱动里必须 import 清单 + 必须采 localStorage 键名」——
  //   搬走之后那两条恒红，而**恒红的断言和没有断言一样**（会被人顺手删掉）。
  //   所以改成守「驱动没有绕开共享实现自己去采」：
  //     · 必须 import 那一份实现（否则回到两份实现的漂移状态）
  //     · 不许在驱动里出现 localStorage 采集（出现即第二份）
  //   「共享实现真的去采 cookie 与 localStorage 键名」这一条
  //   由 live-credential-facts.test.mjs 守 —— 同一件事只在**实现所在地**守一次。
  assert.match(
    src,
    /import\s*\{[^}]*readLiveCredentialFacts[^}]*\}\s*from\s*"\.\/live-credential-facts\.mjs"/,
    "必须 import 共享实现 —— 驱动自己采一份就是 N151「修一半」的复发",
  );
  assert.ok(
    !/Object\.keys\(window\.localStorage/.test(src),
    "驱动里不许再出现 localStorage 采集 —— 那是共享实现的职责，出现即第二份实现",
  );
  // 红线：只采键名，不读值
  assert.ok(
    !/localStorage\.getItem\(/.test(src),
    "不许读 localStorage 的**值**（与 auth-surface-probe 同一红线：只采键名）",
  );
  // ★ 读失败也要递上去（N150）—— 丢错误等于把「读不到」当成「读到 0」
  assert.match(
    src,
    /liveError:\s*live\?\.error/,
    "credFacts 必须带 liveError —— 否则判据只能看到空数组，分不清「不在」与「读不到」",
  );
  assert.match(
    src,
    /staticError:\s*staticFp\.ok \? null/,
    "credFacts 必须带 staticError —— cookie 库读失败不能被当成「库里没有」",
  );
});

// ─────────────────────────────────────────────────────────────────────
// ★ HttpOnly 盲区必须说出来（N148 后半）
//
// `document.cookie` **读不到** HttpOnly 的 cookie。实测（cookie 库直读 is_httponly）：
//   BDUSS(baidu) / hy_token(.tencent) / Oasis-Token / ds_session_id ⇒ HttpOnly
//   chatglm_token / chatglm_refresh_token / hy_user              ⇒ 不是
//
// ⇒ yiyan / stepfun / deepseek 的 `credentialLive.present: []` 是**结构性的**。
//   回执里若只有 `[]`，读者只能猜「不在」还是「看不见」——这两件事处置相反。
// ─────────────────────────────────────────────────────────────────────

test("★ HttpOnly 的凭据：present 空也判「凭据在」，并点名它是 HttpOnly", () => {
  const d = credentialDisposition({
    platform: "yiyan",
    present: [],
    chatglmToken: null,
    // 聚合形状（L2 回执用的就是这种）
    staticFp: { total: 20, byName: { BDUSS: { count: 3, httpOnlyCount: 2 } } },
  });
  assert.equal(d.disposition, CREDENTIAL_DISPOSITION.PRESENT);
  assert.deepEqual(
    d.detail.liveBlindNames,
    ["BDUSS"],
    "必须点名「BDUSS 是 HttpOnly，页面读不到」—— 否则 present:[] 会被读成「不在」",
  );
});

test("★ 两种指纹形状都要认（数组形状同样能判出 HttpOnly）", () => {
  const d = credentialDisposition({
    platform: "yiyan",
    present: [],
    chatglmToken: null,
    // 原始形状（readCookieFingerprint 返回的）
    staticFp: {
      total: 20,
      byName: { BDUSS: [{ host: ".baidu.com", httpOnly: true }] },
    },
  });
  assert.equal(d.disposition, CREDENTIAL_DISPOSITION.PRESENT);
  assert.deepEqual(d.detail.liveBlindNames, ["BDUSS"]);
});

test("★ 不是 HttpOnly 的凭据不许被误报成「看不见」", () => {
  const d = credentialDisposition({
    platform: "chatglm",
    present: ["chatglm_token"],
    chatglmToken: { present: true, isGuest: false, hasGuestField: true },
    staticFp: { total: 20, byName: { chatglm_token: { count: 1, httpOnlyCount: 0 } } },
  });
  assert.deepEqual(
    d.detail.liveBlindNames,
    [],
    "chatglm_token 不是 HttpOnly（实测）⇒ 报成盲区会让人以为页面读不到它，那会误导排查",
  );
});

// ─────────────────────────────────────────────────────────────────────
// ★ 凭据名必须**真的能被这一站看见**（宿主作用域，N149）
//
// 清单里混进别的站的凭据名，后果是**假阳性**：
// `staticHas` 会因为**别的站登录着**而变真 ⇒ 判「凭据在」⇒ `waitUseful: false`
// ⇒ 不喊人扫码 ⇒ 实际已掉线却一直等到超时。
//
// 2026-11-24 实测（cookie 库直读）：
//   `hy_token` 只在 `.tencent.com`（元宝的），却写在 **yiyan** 的清单里；
//   `ds_session_id` 只在 `chat.deepseek.com`（deepseek 的），却写在 **kimi** 的清单里。
//
// 判据：cookie 的宿主（去掉前导点）必须是平台 hostname 的**同域后缀**，
// 否则浏览器压根不会把它发给该站 —— 那就不可能是这站的登录凭据。
// ─────────────────────────────────────────────────────────────────────

test("★ 每个凭据名都得能被对应平台**看到**（宿主作用域，挡住跨站污染）", async (t) => {
  const { readCookieFingerprint } = await import("./credential-fingerprint.mjs");
  const { PLATFORM_CREDENTIALS } = await import("./login-credential-verdict.mjs");
  const { PLATFORMS } = await import("../platforms.mjs");

  const fp = readCookieFingerprint();
  // ⚠️ 没 profile 就**显式 skip**，不要静默 return ——
  //   静默通过会让「这条守护不存在」看起来像「这条守护绿了」（N145 同款）。
  if (!fp.ok) return t.skip("没有本机 Chrome profile ⇒ 采不到 cookie 宿主，无法判作用域");

  const hostsOf = (id) => PLATFORMS.find((p) => p.id === id)?.hostnames || [];
  // cookie 宿主 `.baidu.com` 会发给 `yiyan.baidu.com`；`.tencent.com` 不会
  const reachable = (cookieHost, platformHost) => {
    const c = cookieHost.replace(/^\./, "");
    return platformHost === c || platformHost.endsWith("." + c);
  };

  const bad = [];
  for (const [pid, names] of Object.entries(PLATFORM_CREDENTIALS)) {
    const hs = hostsOf(pid);
    for (const n of names) {
      const on = (fp.cookies || []).filter((c) => c.name === n);
      if (!on.length) continue; // 未观测到 ⇒ 判不了（是否还算有效见台账）
      if (!on.some((c) => hs.some((h) => reachable(c.host, h)))) {
        bad.push(
          `${pid}: ${n}（只在 ${[...new Set(on.map((c) => c.host))].join(",")}，到不了 ${hs.join("/")}）`,
        );
      }
    }
  }
  assert.deepEqual(
    bad,
    [],
    `这些凭据名**不可能**是那一站的：浏览器不会把别站的 cookie 发给它 ⇒\n` +
      `判据会因为「别的站登录着」而误判「凭据在」⇒ 不喊人扫码 ⇒ 干等到超时。\n` +
      bad.join("\n"),
  );
});

// ─────────────────────────────────────────────────────────────────────
// 1.9 · 读失败 ≠ 读到 0（N150）
//
// 同一把尺子的第三种错法，也是最笨的一种：两路读数有一路**报错**时，
// 调用方把错误丢掉、把空数组递下来 ⇒ 判据看到的全是「空」⇒ 判 `[absent]
// 没有登录凭据 —— 需要人扫码` ⇒ **把人叫去扫一个可能根本不需要扫的码**。
//
// ABSENT 是一句**肯定**断言（「不在」），要两路都健康才配说；
// 任一路读失败 ⇒ 只能说 UNKNOWN：继续等，但不下断言、不喊人。
// ─────────────────────────────────────────────────────────────────────

test("★ 两路读数都失败 ⇒ UNKNOWN（不许判 absent 喊人去扫码）", () => {
  const d = credentialDisposition({
    platform: "yiyan",
    present: [],
    staticFp: null,
    liveError: "读活凭据失败：Target page closed",
    staticError: "读不到 …/Cookies: EACCES",
  });
  assert.equal(d.disposition, CREDENTIAL_DISPOSITION.UNKNOWN);
  assert.equal(d.waitUseful, true, "不知道就别提前结束 —— 交给截止时间");
  assert.match(d.headline, /不猜/);
  assert.match(d.why, /没有\*\*正面证据\*\*|正面证据/);
  // ⚠️ 别断言「why 里不出现『需要人扫码』」—— 它正是在**否认**这句话，
  //   子串一定命中。要断言的是「不许把 absent 的措辞当真」+「动作里明说别去扫」。
  assert.ok(!/该等人扫码|需要人登录/.test(d.why), "读失败不许套用 absent 的处置措辞");
  assert.ok(
    d.nextActions.some((a) => /不要.*扫码/.test(a)),
    "必须明说「不要据此让人去扫码」—— 否则读的人只会看到「等」",
  );
  assert.equal(d.detail.readErrors.length, 2);
});

test("★ 只有一路失败、另一路说「没有」⇒ 仍是 UNKNOWN（半个证据不足以断言「不在」）", () => {
  const d = credentialDisposition({
    platform: "yiyan",
    present: [],
    staticFp: { total: 20, byName: {} }, // 库里确实没有
    liveError: "读活凭据失败：Target page closed",
    staticError: null,
  });
  assert.equal(
    d.disposition,
    CREDENTIAL_DISPOSITION.UNKNOWN,
    "页面那路没读到 ⇒ 不能说「两路都说没有」",
  );
  assert.ok(!/该等人扫码|需要人登录/.test(d.why));
  assert.ok(d.nextActions.some((a) => /不要.*扫码/.test(a)));
});

test("★ 两路都健康且都说没有 ⇒ 才是 absent（别把这条也一起放宽了）", () => {
  const d = credentialDisposition({
    platform: "yiyan",
    present: [],
    staticFp: { total: 20, byName: {} },
    liveError: null,
    staticError: null,
  });
  assert.equal(d.disposition, CREDENTIAL_DISPOSITION.ABSENT, "两路都读到了 ⇒ 有资格说「不在」");
  assert.equal(d.waitUseful, true);
});

test("★ 一路失败但另一路**有**凭据 ⇒ 仍按凭据在处置（失败不掩盖已有证据）", () => {
  const d = credentialDisposition({
    platform: "yiyan",
    present: [],
    staticFp: { total: 20, byName: { BDUSS: { count: 1, httpOnlyCount: 1 } } },
    liveError: "读活凭据失败：Target page closed",
    staticError: null,
  });
  assert.equal(d.disposition, CREDENTIAL_DISPOSITION.PRESENT);
  assert.equal(d.waitUseful, false);
});

// ─────────────────────────────────────────────────────────────────────
// 1.6 · 凭据名必须放在**它真实的载体**里（N154）
//
// `7fd423c`（N71④）建 `PLATFORM_CREDENTIALS` 时，把 yuanbao 的
// `yb_token` / `yb_user_id` 当成 **cookie 名**抄了进去 —— 而 2026-11-19 的审计原文
// 写的是「yuanbao | **localStorage** yb_token / yb_user_id」。
//
// ⇒ 后果是**静默失效**：`staticHas` 查的是 cookie 库，那里永远没有这两个名字，
//   于是它们既不起作用、也不报错，躺了三天，直到 2026-11-24 的对照探针才照出来
//   （游客 localStorage 无、登录态 `yb_token` 600 字符 / `yb_user_id` 32 字符）。
//
// ⇒ 这两条测试守的不是"名字对不对"，而是**名字有没有放错载体**：
//   放错 = 不生效且不报错，是这套清单里最安静的一种错。
// ─────────────────────────────────────────────────────────────────────

test("★ yb_token / yb_user_id 不许回到 cookie 清单（它们不是 cookie）", async () => {
  const { PLATFORM_CREDENTIALS } = await import("./login-credential-verdict.mjs");
  const cookies = PLATFORM_CREDENTIALS.yuanbao || [];
  for (const n of ["yb_token", "yb_user_id"]) {
    assert.ok(
      !cookies.includes(n),
      `\`${n}\` 又出现在 yuanbao 的 **cookie** 清单里 —— 它不是 cookie，` +
        `放这里等于永不生效也不报错（N154）`,
    );
  }
});

test("★ yb_token / yb_user_id 必须留在 localStorage 清单（否则真凭据没人看）", async () => {
  const { PLATFORM_STORAGE_CREDENTIALS, ALL_STORAGE_CREDENTIALS } = await import(
    "./login-credential-verdict.mjs"
  );
  const storage = PLATFORM_STORAGE_CREDENTIALS.yuanbao || [];
  for (const n of ["yb_token", "yb_user_id"]) {
    assert.ok(storage.includes(n), `${n} 不在 yuanbao 的 localStorage 清单里`);
    assert.ok(ALL_STORAGE_CREDENTIALS.includes(n), `${n} 没进并集 ⇒ 采样器不会采它`);
  }
});

test("★ yuanbao：cookie 空但 localStorage 有 yb_token ⇒ PRESENT（这才是搬家的目的）", () => {
  const d = credentialDisposition({
    platform: "yuanbao",
    present: [],
    storagePresent: ["yb_token", "yb_user_id"],
    chatglmToken: null,
    staticFp: { total: 70, byName: {} },
  });
  assert.equal(
    d.disposition,
    CREDENTIAL_DISPOSITION.PRESENT,
    "键在不在对 yuanbao 有区分力（游客没有）⇒ 判「在」成立",
  );
  assert.equal(d.waitUseful, false, "凭据在 ⇒ 别喊人扫码");
  assert.deepEqual(d.detail.storagePresent, ["yb_token", "yb_user_id"]);
});
