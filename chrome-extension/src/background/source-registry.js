/**
 * 服务源注册表（2026-12-01）：把「登录辅助」从硬编码两站升级成可管理的源清单。
 *
 * ## 三层数据，刻意分开
 *
 * | 层 | 内容 | 生命周期 |
 * |---|---|---|
 * | **清单** `list` | 当前可见的源 id（可空） | 用户增删 |
 * | **档案** `entries` | 所有曾用过的源，含已删除的 | 永不删（除非显式清库） |
 * | **运行时状态** | 本次探测的即时结论 | 内存，不落盘 |
 *
 * 为什么要档案层：用户裁定「删除只从清单移除；再次新增时可用缓存承接登录状态判断」。
 * 如果删除时把整条记录抹掉，重新新增就无从承接 —— 只能当新源走一遍网页登录。
 * 所以 `deleteSource()` 只打 `removedAt` 标记，档案留在原处。
 *
 * ## 两个状态不是一回事
 *
 * - `loginCompletedAt`：**人点「完成」确认**的时间戳（用户裁定 1）。UI 不探测、不推断。
 * - `cache`：**站点 cookie/session 是否有效**的判定（用户裁定 2），扩展只显示。
 *   判不了就写 `unknown` 并带原因 —— 不把「探测失败」伪装成「未登录」。
 *
 * ## 为什么是纯函数 + storage 注入
 *
 * 这一层承载「删除能不能恢复」「缓存能不能承接」这类不可逆语义，必须能单测。
 * `chrome.storage` 只在 service-worker 里注入，纯函数不碰全局。
 */

import { MULTI_PLATFORM_TARGETS } from "./multi-platform-targets.js";
import {
  SOURCE_CATALOG,
  SOURCE_ROLE,
  canCoCreateRole,
  canLoginRole,
  findSourceSpec,
} from "../../public/source-catalog.js";

/** storage key。改名等于弃用全部档案，不许随便动。 */
export const REGISTRY_KEY = "sourceRegistry";

/** 当前 schema 版本。v2 加入 role/enabled/active 三视图，并把目录扩到九站。 */
export const REGISTRY_VERSION = 2;

/** 缓存三态。与 UI 徽标不是一一对应 —— UI 还要叠加 loginCompletedAt。 */
export const CACHE_STATE = Object.freeze({
  VALID: "valid",
  INVALID: "invalid",
  UNKNOWN: "unknown",
});

/** 历史内置两源。保留导出给旧证据链；新清单本体来自 SOURCE_CATALOG。 */
export const BUILTIN_SOURCES = Object.freeze(
  SOURCE_CATALOG.filter((s) => s.builtin),
);

/** 治理白名单里真正允许自动共创的 id（来自生产白名单镜像，不另抄）。 */
export function coCreateActiveIds() {
  return MULTI_PLATFORM_TARGETS.map((t) => t.id);
}

/**
 * 治理是否放行这个源自动共创。
 *
 * 必须同时匹配 id 与主 host：新增 `https://yuanbao.evil.example/` 得到的 id
 * 也是 `src-yuanbao`，但绝不能因为字符串像就混进白名单。
 */
function isGovernanceActive(entry) {
  return MULTI_PLATFORM_TARGETS.some(
    (t) => t.id === entry.id && t.hostnames.includes(entry.host),
  );
}

/** 新源 id 的后缀：只用 host 的字母数字，避免把点/横线带进 data-* 属性。 */
function idFromHost(host) {
  const core = host.replace(/^www\./, "").split(".")[0].replace(/[^a-z0-9]/gi, "") || "source";
  return `src-${core.toLowerCase()}`;
}

/** 取 URL 的 host；取不到返回空串（不抛）。 */
export function hostOfUrl(url) {
  try {
    const u = new URL(String(url || ""));
    if (!/^https?:$/.test(u.protocol)) return "";
    return u.hostname.toLowerCase();
  } catch {
    return "";
  }
}

/**
 * 校验新增源的 URL。
 *
 * 只允许 http(s) + 合法 hostname：拒绝 `chrome://`、`javascript:`、IP 字面量
 * （IP 会让出网闸的域名正则失手，N261 那种洞），以及没有 host 的字符串。
 */
export function parseSourceUrl(input) {
  const raw = String(input || "").trim();
  if (!raw) return { ok: false, error: "URL 不能为空" };
  let u;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, error: "URL 格式不对（要带 https://）" };
  }
  if (!/^https?:$/.test(u.protocol)) return { ok: false, error: "只支持 http/https" };
  if (!u.hostname || /^\d+\.\d+\.\d+\.\d+$/.test(u.hostname) || u.hostname === "localhost") {
    return { ok: false, error: "请用域名，不用 IP 或 localhost" };
  }
  // 剥掉 www.：否则同一个站写成带/不带 www 会生成两份档案，缓存承接失效
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  return {
    ok: true,
    url: `${u.protocol}//${host}${u.port ? `:${u.port}` : ""}/`,
    host,
    name: host.split(".")[0],
  };
}

function blankCache() {
  return { state: CACHE_STATE.UNKNOWN, checkedAt: null, signal: "never-checked", evidence: "还没测试过" };
}

function entryFromSpec(spec, now) {
  return {
    id: spec.id,
    name: spec.name,
    host: spec.host,
    url: spec.url,
    builtin: !!spec.builtin,
    /** 角色决定这个源能出现在哪些视图；人工登录不会改写它。 */
    role: spec.role || SOURCE_ROLE.LOGIN_ONLY,
    /** 人是否在设置里启用。真正的值来自 settings.platforms，这里是缺省。 */
    enabled: spec.enabled !== false,
    createdAt: now,
    removedAt: null,
    /** 人点「完成」的时间；null = 人还没确认过这一轮登录。 */
    loginCompletedAt: null,
    cache: blankCache(),
    /** 测试按钮的最近一次判据（只报告，不决定保存）。 */
    lastTest: null,
  };
}

/** 一份全新注册表：统一目录里的九站全部在清单里。 */
export function createRegistry(now = new Date().toISOString()) {
  const entries = {};
  for (const spec of SOURCE_CATALOG) entries[spec.id] = entryFromSpec(spec, now);
  return {
    version: REGISTRY_VERSION,
    list: SOURCE_CATALOG.map((s) => s.id),
    entries,
  };
}

/**
 * 读入并做最小自愈：缺字段补默认值。
 *
 * 不「顺手修正」用户数据 —— 只补缺字段，未知 id 从 list 里剔除但**不删档案**
 * （档案是恢复的依据，宁可多留）。
 */
export function normalizeRegistry(raw, now = new Date().toISOString()) {
  const base = createRegistry(now);
  if (!raw || typeof raw !== "object") return base;
  const entries = { ...base.entries, ...(raw.entries && typeof raw.entries === "object" ? raw.entries : {}) };
  const normalized = {};
  for (const [id, e] of Object.entries(entries)) {
    if (!e || typeof e !== "object" || !e.host) continue;
    const spec = findSourceSpec(id);
    normalized[id] = {
      ...entryFromSpec({
        id,
        name: e.name || id,
        host: e.host,
        url: e.url || `https://${e.host}/`,
        builtin: e.builtin ?? !!spec?.builtin,
        role: e.role || spec?.role || SOURCE_ROLE.LOGIN_ONLY,
        enabled: e.enabled !== false,
      }, now),
      ...e,
      id,
      role: e.role || spec?.role || SOURCE_ROLE.LOGIN_ONLY,
      cache: { ...blankCache(), ...(e.cache || {}) },
      // 档案创建时间不该被后来的 normalize 覆盖
      createdAt: e.createdAt || now,
    };
  }
  const list = Array.isArray(raw.list)
    ? raw.list.filter((id) => typeof id === "string" && normalized[id])
    : [...base.list];
  // v1 的 list 只装着登录辅助两源。统一目录后，尚未删除的目录源都要进清单；
  // 已删除源靠 removedAt 挡住，绝不能借迁移复活。
  for (const spec of SOURCE_CATALOG) {
    const entry = normalized[spec.id];
    if (entry && !entry.removedAt && !list.includes(spec.id)) list.push(spec.id);
  }
  return { version: REGISTRY_VERSION, list: [...new Set(list)], entries: normalized };
}

/** 当前清单（按 list 顺序），带档案字段。 */
export function listSources(reg) {
  const r = normalizeRegistry(reg);
  return r.list.map((id) => r.entries[id]);
}

/**
 * 把档案投影成「人能看懂的三视图字段」。
 *
 * `active` 只由治理白名单决定；`enabled` 只由设置里的平台开关决定；
 * `loginCompletedAt` 只由人点完成决定。三者互不推导 —— 这是用户此前
 * 反复强调的边界，不能因为统一视图就糊成一团。
 */
export function projectSource(entry, { flags = {} } = {}) {
  const role = entry.role || SOURCE_ROLE.LOGIN_ONLY;
  const enabled = flags && typeof flags === "object"
    ? flags[entry.id] !== false
    : entry.enabled !== false;
  const active = isGovernanceActive(entry);
  return {
    id: entry.id,
    name: entry.name,
    host: entry.host,
    url: entry.url,
    builtin: !!entry.builtin,
    role,
    enabled,
    active,
    canLogin: canLoginRole(role),
    canCoCreate: canCoCreateRole(role) && enabled && active,
    loginCompletedAt: entry.loginCompletedAt,
    cache: entry.cache,
    lastTest: entry.lastTest,
  };
}

/** 全部清单源的视图（设置页与人操作的服务源管理器共用）。 */
export function listSourceViews(reg, options = {}) {
  return listSources(reg).map((entry) => projectSource(entry, options));
}

/** 登录辅助视图：角色含登录的源，含已加入的共创站。 */
export function listLoginViews(reg, options = {}) {
  return listSourceViews(reg, options).filter((s) => s.canLogin);
}

/**
 * 多平台共创视图：角色含共创 AND 人启用 AND 治理放行。
 * 删除的源已经不在 list 里，这里自然取不到 —— 不需要第二套删除语义。
 */
export function listCoCreateViews(reg, options = {}) {
  return listSourceViews(reg, options).filter((s) => s.canCoCreate);
}

/** 档案里所有 host（含已删除）—— 出网闸要用它动态扩表，见 N261。 */
export function allKnownHosts(reg) {
  const r = normalizeRegistry(reg);
  return [...new Set(Object.values(r.entries).map((e) => e.host).filter(Boolean))];
}

/**
 * 人点「完成」：只写时间戳，不改 cache。
 *
 * 这一条是用户裁定 1 的直接落地 —— UI 不探测「人有没有登录」，人说了算。
 */
export function markLoginDone(reg, id, at = new Date().toISOString()) {
  const r = normalizeRegistry(reg);
  const e = r.entries[id];
  if (!e || e.removedAt) return r;
  return { ...r, entries: { ...r.entries, [id]: { ...e, loginCompletedAt: at } } };
}

/**
 * 写缓存判定。只允许三态之一；`evidence` 必带，禁止「红叉但没有原因」。
 */
export function setCacheState(reg, id, { state, signal = "", evidence = "", at = new Date().toISOString() } = {}) {
  const r = normalizeRegistry(reg);
  const e = r.entries[id];
  if (!e) return r;
  if (!Object.values(CACHE_STATE).includes(state)) {
    throw new Error(`未知缓存状态：${state}`);
  }
  const cache = {
    state,
    signal: signal || "unspecified",
    evidence: evidence || "（无原因）",
    checkedAt: at,
  };
  return { ...r, entries: { ...r.entries, [id]: { ...e, cache } } };
}

/**
 * 删除：只从清单移除，档案打 `removedAt` 标记。
 *
 * 用户裁定 3：再次新增时要用缓存承接登录判断。所以这里**绝不**清 `cache`
 * 与 `loginCompletedAt` —— 那正是要承接的东西。
 */
export function deleteSource(reg, id, at = new Date().toISOString()) {
  const r = normalizeRegistry(reg);
  const e = r.entries[id];
  if (!e || e.removedAt) return r;
  return {
    ...r,
    list: r.list.filter((x) => x !== id),
    entries: { ...r.entries, [id]: { ...e, removedAt: at } },
  };
}

/**
 * 重新登录：先把缓存标成失效（用户裁定 4「先强制失效当前会话」）。
 *
 * 注意边界：扩展**没有** `cookies` 权限，这里失效的是扩展自己的判定，
 * 不是删除站点真实 cookie。是否打开登录页由调用方按实测结果决定。
 */
export function invalidateCache(reg, id, at = new Date().toISOString()) {
  const r = normalizeRegistry(reg);
  const e = r.entries[id];
  if (!e) return r;
  return {
    ...r,
    entries: {
      ...r.entries,
      [id]: {
        ...e,
        cache: { state: CACHE_STATE.INVALID, signal: "locally-invalidated", evidence: "扩展主动失效，站点会话可能仍在", checkedAt: at },
      },
    },
  };
}

/**
 * 新增源。命中档案（同 host、已删除）⇒ **承接**原档案的登录/缓存字段；
 * 否则新建条目。
 *
 * @returns {{registry: object, id: string, restored: boolean, error?: string}}
 */
export function addSource(reg, input, now = new Date().toISOString()) {
  const parsed = parseSourceUrl(input);
  if (!parsed.ok) return { registry: normalizeRegistry(reg), id: null, restored: false, error: parsed.error };

  const r = normalizeRegistry(reg);
  // 先按 host 找档案（删除过的源按 host 承接），再按 id 防重复
  const archived = Object.values(r.entries).find((e) => e.host === parsed.host);
  const id = archived ? archived.id : idFromHost(parsed.host);

  if (r.list.includes(id)) {
    return { registry: r, id, restored: false, error: "这个源已经在清单里" };
  }

  if (archived) {
    return {
      registry: {
        ...r,
        list: [...r.list, id],
        entries: {
          ...r.entries,
          [id]: {
            ...archived,
            url: parsed.url,
            name: archived.name || parsed.name,
            removedAt: null,
          },
        },
      },
      id,
      restored: true,
    };
  }

  // 新增源默认只做登录管理。要进共创必须有人显式改 role 且治理白名单放行，
  // 不能因为「能打开 URL」就自动变成一次发 N 家的目标。
  const spec = { id, name: parsed.name, host: parsed.host, url: parsed.url, builtin: false, role: SOURCE_ROLE.LOGIN_ONLY };
  return {
    registry: { ...r, list: [...r.list, id], entries: { ...r.entries, [id]: entryFromSpec(spec, now) } },
    id,
    restored: false,
  };
}

/** 写测试按钮的报告（只报告，不决定保存）。 */
export function recordTest(reg, id, report, at = new Date().toISOString()) {
  const r = normalizeRegistry(reg);
  const e = r.entries[id];
  if (!e) return r;
  return {
    ...r,
    entries: { ...r.entries, [id]: { ...e, lastTest: { ...report, at } } },
  };
}

/* ── storage 适配（唯一碰 chrome 的地方） ───────────────────────────── */

export async function loadRegistry(storage = globalThis.chrome?.storage?.local) {
  if (!storage) throw new Error("没有 chrome.storage.local");
  const got = await storage.get(REGISTRY_KEY);
  return normalizeRegistry(got?.[REGISTRY_KEY]);
}

export async function saveRegistry(reg, storage = globalThis.chrome?.storage?.local) {
  if (!storage) throw new Error("没有 chrome.storage.local");
  await storage.set({ [REGISTRY_KEY]: normalizeRegistry(reg) });
  return reg;
}
