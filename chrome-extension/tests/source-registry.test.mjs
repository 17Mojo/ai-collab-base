/**
 * 源注册表测试（2026-12-01）：守用户裁定的六条语义。
 *
 * 这个模块承载不可逆操作（删除、重新登录、缓存承接），靠「看起来对」最危险 ——
 * 所以每条裁定都必须有一条真断言。
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  CACHE_STATE,
  REGISTRY_KEY,
  addSource,
  allKnownHosts,
  createRegistry,
  deleteSource,
  hostOfUrl,
  invalidateCache,
  listCoCreateViews,
  listLoginViews,
  listSources,
  listSourceViews,
  markLoginDone,
  normalizeRegistry,
  parseSourceUrl,
  projectSource,
  recordTest,
  setCacheState,
} from "../src/background/source-registry.js";
import { SOURCE_CATALOG, SOURCE_ROLE } from "../public/source-catalog.js";

const AT = "2026-12-01T00:00:00.000Z";

// ── URL 校验 ─────────────────────────────────────────────────────────

test("parseSourceUrl：合法的 https 域名归一到首页", () => {
  const p = parseSourceUrl("https://WWW.Example.com/some/path?x=1");
  assert.equal(p.ok, true);
  assert.equal(p.host, "example.com");
  assert.equal(p.url, "https://example.com/");
  assert.equal(p.name, "example");
});

test("★ 非 http(s) / IP / localhost 一律拒绝（出网闸按域名匹配，IP 会漏）", () => {
  for (const bad of ["", "not a url", "chrome://extensions", "javascript:alert(1)", "https://127.0.0.1:18080/", "http://localhost/"]) {
    assert.equal(parseSourceUrl(bad).ok, false, `${bad} 不该通过`);
  }
});

test("hostOfUrl 坏值返回空串，不抛", () => {
  assert.equal(hostOfUrl("https://duck.ai/x"), "duck.ai");
  assert.equal(hostOfUrl(null), "");
  assert.equal(hostOfUrl("file:///etc/passwd"), "");
});

// ── 初始状态 ─────────────────────────────────────────────────────────

test("初始清单是统一目录的九源，缓存状态是 unknown（不是 false）", () => {
  const r = createRegistry(AT);
  assert.deepEqual(r.list, SOURCE_CATALOG.map((s) => s.id));
  for (const e of listSources(r)) {
    assert.equal(e.loginCompletedAt, null);
    assert.equal(e.cache.state, CACHE_STATE.UNKNOWN);
    assert.match(e.cache.evidence, /还没测试过/);
    assert.ok(e.role, "每个源都必须有角色");
  }
});

test("★ 清单可以为空（用户裁定 6，统一目录后要删满九站）", () => {
  let r = createRegistry(AT);
  for (const spec of SOURCE_CATALOG) r = deleteSource(r, spec.id, AT);
  assert.deepEqual(r.list, []);
  assert.equal(Object.keys(r.entries).length, SOURCE_CATALOG.length, "档案必须还在");
});

// ── 统一视图：一份清单，三种筛选 ────────────────────────────────────

test("★ 三视图来自同一清单；登录完成 ≠ 自动进入共创", () => {
  const r = createRegistry(AT);
  const all = listSourceViews(r);
  const login = listLoginViews(r);
  const coCreate = listCoCreateViews(r);

  assert.equal(all.length, 9);
  assert.equal(login.length, 9, "九站都可承担登录辅助视图");
  assert.deepEqual(coCreate.map((s) => s.id).sort(), ["chatglm", "deepseek", "yiyan", "yuanbao"]);

  const done = markLoginDone(r, "duck", AT);
  assert.ok(!listCoCreateViews(done).some((s) => s.id === "duck"), "人点完成不能把 duck 变成共创目标");
});

test("★ 共创还要叠加 enabled 与 active；删除源直接退出共创视图", () => {
  let r = createRegistry(AT);
  const off = { yuanbao: false };
  assert.ok(!listCoCreateViews(r, { flags: off }).some((s) => s.id === "yuanbao"));

  r = deleteSource(r, "chatglm", AT);
  const ids = listCoCreateViews(r).map((s) => s.id);
  assert.ok(!ids.includes("chatglm"), "删除后不该靠档案继续参与共创");
});

test("★ 任意新增源默认仅登录；相似 host 不能混进治理白名单", () => {
  const r0 = createRegistry(AT);
  const out = addSource(r0, "https://chat.example.org/", AT);
  const view = projectSource(out.registry.entries[out.id]);
  assert.equal(view.role, SOURCE_ROLE.LOGIN_ONLY);
  assert.equal(view.active, false);
  assert.equal(view.canCoCreate, false);
  assert.equal(view.canLogin, true);

  const spoof = addSource(r0, "https://yuanbao.evil.example/", AT);
  const spoofView = projectSource(spoof.registry.entries[spoof.id]);
  assert.equal(spoofView.active, false, "域名像 yuanbao 也不许进共创白名单");
});

// ── 裁定 1：登录完成由人确认 ─────────────────────────────────────────

test("★ markLoginDone 只写时间戳，不改缓存判定", () => {
  const r0 = createRegistry(AT);
  const before = r0.entries.duck.cache;
  const r1 = markLoginDone(r0, "duck", "2026-12-01T01:02:03.000Z");
  assert.equal(r1.entries.duck.loginCompletedAt, "2026-12-01T01:02:03.000Z");
  assert.deepEqual(r1.entries.duck.cache, before, "人确认登录 ≠ 缓存有效，两个状态不能互相写");
});

test("已删除的源不能被标登录完成（档案保留但不在清单里）", () => {
  const r0 = deleteSource(createRegistry(AT), "duck", AT);
  const r1 = markLoginDone(r0, "duck", "2026-12-01T02:00:00.000Z");
  assert.equal(r1.entries.duck.loginCompletedAt, null);
});

// ── 裁定 2：缓存判定带原因 ───────────────────────────────────────────

test("setCacheState 三态都接受，且必带证据", () => {
  let r = createRegistry(AT);
  for (const state of [CACHE_STATE.VALID, CACHE_STATE.INVALID, CACHE_STATE.UNKNOWN]) {
    r = setCacheState(r, "duck", { state, signal: "probe", evidence: `因为 ${state}`, at: AT });
    assert.equal(r.entries.duck.cache.state, state);
    assert.equal(r.entries.duck.cache.evidence, `因为 ${state}`);
  }
});

test("未知缓存状态直接抛（不许把「探测失败」写成第四种形态）", () => {
  assert.throws(() => setCacheState(createRegistry(AT), "duck", { state: "maybe" }), /未知缓存状态/);
});

// ── 裁定 3：删除只移清单，缓存可承接 ─────────────────────────────────

test("★ 删除只打 removedAt，缓存与登录时间戳都留着", () => {
  let r = createRegistry(AT);
  r = markLoginDone(r, "gemini", "2026-12-01T01:00:00.000Z");
  r = setCacheState(r, "gemini", { state: CACHE_STATE.VALID, signal: "logout-affordance", evidence: "有退出登录入口", at: AT });
  const before = r.entries.gemini;

  r = deleteSource(r, "gemini", "2026-12-01T02:00:00.000Z");
  assert.ok(!r.list.includes("gemini"), "清单里没了");
  assert.equal(r.entries.gemini.removedAt, "2026-12-01T02:00:00.000Z");
  assert.equal(r.entries.gemini.cache.state, before.cache.state, "缓存还在，才能承接");
  assert.equal(r.entries.gemini.loginCompletedAt, before.loginCompletedAt, "登录确认还在");
});

test("★ 重新新增已删除的源 ⇒ 承接缓存，restored=true（裁定 3 + 6）", () => {
  let r = createRegistry(AT);
  r = markLoginDone(r, "gemini", "2026-12-01T01:00:00.000Z");
  r = setCacheState(r, "gemini", { state: CACHE_STATE.VALID, signal: "composer", evidence: "输入框可见", at: AT });
  r = deleteSource(r, "gemini", AT);

  const out = addSource(r, "https://gemini.google.com/", "2026-12-01T03:00:00.000Z");
  assert.equal(out.error, undefined);
  assert.equal(out.restored, true);
  assert.equal(out.id, "gemini");
  assert.ok(out.registry.list.includes("gemini"));
  assert.equal(out.registry.entries.gemini.removedAt, null);
  assert.equal(out.registry.entries.gemini.cache.state, CACHE_STATE.VALID, "缓存被承接");
  assert.equal(out.registry.entries.gemini.loginCompletedAt, "2026-12-01T01:00:00.000Z", "登录确认被承接");
});

test("重新新增承接后仍可判为不可用 ⇒ 调用方据此走网页登录", () => {
  let r = createRegistry(AT);
  r = setCacheState(r, "duck", { state: CACHE_STATE.VALID, signal: "composer", evidence: "输入框可见", at: AT });
  r = deleteSource(r, "duck", AT);
  const out = addSource(r, "https://duck.ai/", AT);

  // 承接了旧状态，但重新探测判失败 ⇒ 状态被改写成 invalid
  const next = setCacheState(out.registry, out.id, {
    state: CACHE_STATE.INVALID,
    signal: "login-wall",
    evidence: "页面出现登录墙",
    at: AT,
  });
  assert.equal(next.entries.duck.cache.state, CACHE_STATE.INVALID);
});

// ── 裁定 4：重新登录先失效 ───────────────────────────────────────────

test("★ invalidateCache 标 invalid，但不假称删掉了站点 cookie", () => {
  let r = createRegistry(AT);
  r = setCacheState(r, "duck", { state: CACHE_STATE.VALID, signal: "composer", evidence: "输入框可见", at: AT });
  const next = invalidateCache(r, "duck", "2026-12-01T04:00:00.000Z");
  assert.equal(next.entries.duck.cache.state, CACHE_STATE.INVALID);
  assert.match(next.entries.duck.cache.evidence, /站点会话可能仍在/, "不许谎称已经退出站点");
});

// ── 裁定 5：任意 URL 新增 + 测试只报告 ───────────────────────────────

test("★ 任意合法 URL 可新增；重复源被拒；新源默认未登录未知缓存", () => {
  const r0 = createRegistry(AT);
  const out = addSource(r0, "https://chat.example.org/", AT);
  assert.equal(out.error, undefined);
  assert.equal(out.restored, false);
  assert.equal(out.id, "src-chat");
  assert.ok(out.registry.list.includes("src-chat"));
  const e = out.registry.entries["src-chat"];
  assert.equal(e.builtin, false);
  assert.equal(e.role, SOURCE_ROLE.LOGIN_ONLY);
  assert.equal(e.loginCompletedAt, null);
  assert.equal(e.cache.state, CACHE_STATE.UNKNOWN);

  const dup = addSource(out.registry, "https://chat.example.org/other", AT);
  assert.match(dup.error, /已经在清单里/);
});

test("recordTest 只写报告，不自动保存/不自动改缓存状态", () => {
  const r0 = createRegistry(AT);
  const next = recordTest(r0, "duck", { ok: false, reason: "DNS 不通" }, AT);
  assert.equal(next.entries.duck.lastTest.ok, false);
  assert.equal(next.entries.duck.cache.state, r0.entries.duck.cache.state, "测试失败不该替用户改状态");
});

// ── 出网闸联动（N261 防重演） ────────────────────────────────────────

test("★ allKnownHosts 含已删除的源（出网闸必须按档案扩表）", () => {
  let r = createRegistry(AT);
  const out = addSource(r, "https://new.example.net/", AT);
  r = out.registry;
  r = deleteSource(r, out.id, AT);
  const hosts = allKnownHosts(r);
  assert.ok(hosts.includes("new.example.net"), "档案里的 host 不能因为删除就从出网闸消失");
  assert.ok(hosts.includes("duck.ai"));
  assert.ok(hosts.includes("gemini.google.com"));
});

// ── 存储自愈 ─────────────────────────────────────────────────────────

test("normalizeRegistry 补缺字段，未知 id 从清单剔除但档案不删", () => {
  const raw = {
    list: ["duck", "nonexistent"],
    entries: {
      duck: { host: "duck.ai", name: "Duck" },
      // 档案里有一条不在清单里的源（删除过的）—— 必须保留
      orphan: { host: "orphan.example", name: "Orphan", removedAt: AT },
    },
  };
  const r = normalizeRegistry(raw, AT);
  assert.ok(!r.list.includes("nonexistent"), "list 里指向不存在档案的 id 被剔除");
  for (const spec of SOURCE_CATALOG) {
    assert.ok(r.list.includes(spec.id), `统一目录源 ${spec.id} 应在迁移后补齐`);
  }
  assert.equal(r.entries.duck.cache.state, CACHE_STATE.UNKNOWN);
  assert.ok(r.entries.orphan, "档案保留 —— 那是恢复的依据");
  assert.equal(r.entries.gemini.host, "gemini.google.com", "内置源档案补回");
});

test("REGISTRY_KEY 是持久化契约，不许改名", () => {
  assert.equal(REGISTRY_KEY, "sourceRegistry");
});
