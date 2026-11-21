/**
 * **cookie 库被谁重写了** —— 事后取证（N71 ⑥）
 *
 * ## 它回答台账里的哪一条
 *
 * N71 的审计结论第 3、4 条：
 *
 * > **cookie 是罐级被重写，不是各自过期。**
 * > `Default/Cookies` 的 `creation_utc` 显示 chatglm.cn(22:49:12-13)、
 * > .baidu.com(22:49:17)、.www.kimi.com(22:49:22)、chat.deepseek.com(22:49:26)
 * > 在**同一瞬间**重建；`.baidu.com` 的 `BDUSS`（一年期持久 cookie）**直接消失**。
 *
 * > **chatglm 的游客态会同名覆盖真凭据。**
 * > 只读解码 `chatglm_token`/`chatglm_refresh_token`：两张都是 `is_guest:true`，
 * > `iat=22:49:13`。
 *
 * 而「**待取证的一环**」是：
 *
 * > 21:50 前后**谁**重写了 cookie 库。
 *
 * ## 为什么现在能回答了
 *
 * 因为 N71① 落地后：**所有**打开这份 profile 的脚本都必须走
 * `launchGuardedContext` ⇒ 每次都会在
 * `.ai-collab-profile-events.jsonl` 留下一行
 * （`at` / `pid` / `purpose` / 事件类型）。
 *
 * ⇒ 把**事件日志的时间线**与**cookie 库的 `creation_utc`**对齐，
 *   就能回答「谁在 cookie 被重建的那一刻前后开过这份 profile」。
 *
 * ## 口径（重要）
 *
 * - **能说**：「cookie 库在这些时刻被重建；这些时刻前后有这些进程开过 profile」
 * - **不能直接说**：「就是 X 干的」——
 *   因为 `creation_utc` 是**写入时刻**，而事件日志记的是**打开时刻**，
 *   两者**不是同一个动作**（cookie 可能在浏览器关闭时才 flush）。
 *
 * ⇒ 所以本工具给的是**候选**（按时间距离排序）+ **明确的不确定性说明**，
 *   不是断言。台账 N71 的教训正是「先把事实摆出来，别急着定案」。
 *
 * ## 用法
 *
 * ```js
 * import { attributeCookieRewrite } from "./cookie-rewrite-attribution.mjs";
 * const rep = attributeCookieRewrite(profilePath);
 * console.log(JSON.stringify(rep, null, 2));
 * ```
 */

import { readCookieFingerprint } from "./credential-fingerprint.mjs";
import { readProfileEvents } from "./profile-lock.mjs";

/**
 * `creation_utc` 到底是**站点写入**还是**后来整罐入库**。
 *
 * ## 为什么必须分开（2026-11-21 实测，见台账 N71 第五轮）
 *
 * chatglm_token 的 `iat`（站点签发）= 07:10:28Z，
 * 而 cookie 库的 `creation_utc` = 08:24:39.835Z ⇒ **相差 74 分钟**。
 * 同一批里 52 条 cookie（跨 14 个域）的 `creation_utc` 都落在
 * 08:24:39.83x 这**一毫秒内**（微秒略有差异 ⇒ 同一个事务里逐行取时钟）。
 *
 * ⇒ 那就是**一次整罐写入**：值还是 07:10 签发的旧值，行却是 08:24 建的。
 * ⇒ 若把 `creation_utc` 一律当「站点写入时刻」，就会把一个
 *   **批次入库**误读成「站点在 08:24 换了一次票」。
 *
 * ## 判据
 *
 * | Δ = creation − issuance | 结论 | 含义 |
 * |---|---|---|
 * | 缺失任一侧 | `unknown` | 不猜 |
 * | \|Δ\| ≤ 站点容差（秒级） | `site-write` | 站点签发并写下，同一动作 |
 * | Δ ≥ 入库下限（分钟级） | `re-import` | **行晚于值** ⇒ 整罐入库/回灌 |
 * | Δ ≤ −入库下限 | `clock-skew` | 行早于签发 ⇒ 时钟或数据有问题 |
 * | 其余 | `inconclusive` | 时间差不足以判定 |
 *
 * ⚠️ 「秒级」这个容差不是拍的：2026-11-20 实测站点签发→写入差 **973 毫秒**。
 *    取 5 秒留了 5 倍余量，同时远小于「分钟级」的入库下限。
 *
 * @param {{issuedAt?:string|number|null, createdAt?:string|number|null,
 *          siteToleranceS?:number, reimportFloorS?:number}} p
 * @returns {{provenance:string, deltaS:number|null, why:string}}
 */
export function writeProvenance(p = {}) {
  const { siteToleranceS = 5, reimportFloorS = 60 } = p;
  const a = p.issuedAt == null ? NaN : new Date(p.issuedAt).getTime();
  const b = p.createdAt == null ? NaN : new Date(p.createdAt).getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b)) {
    return {
      provenance: "unknown",
      deltaS: null,
      why: "缺 `iat` 或 `creation_utc` ⇒ 不猜（缺一侧就判不了「谁先谁后」）",
    };
  }
  const deltaS = Math.round((b - a) / 1000);
  if (Math.abs(deltaS) <= siteToleranceS) {
    return {
      provenance: "site-write",
      deltaS,
      why: `行与签发相差 ${deltaS}s（≤${siteToleranceS}s）⇒ 站点签发并写下，是同一个动作`,
    };
  }
  if (deltaS >= reimportFloorS) {
    return {
      provenance: "re-import",
      deltaS,
      why:
        `行比签发晚 **${deltaS}s**（≥${reimportFloorS}s）⇒ ` +
        "**值早于行** ⇒ 不是站点写入，是整罐入库/回灌（`creation_utc` 在本条上**不能**当写入时刻）",
    };
  }
  if (deltaS <= -reimportFloorS) {
    return {
      provenance: "clock-skew",
      deltaS,
      why: `行比签发早 ${-deltaS}s ⇒ 物理上不可能（除非时钟/数据被改过）⇒ 该行不可用于定时刻`,
    };
  }
  return {
    provenance: "inconclusive",
    deltaS,
    why: `${deltaS}s 落在「站点容差」与「入库下限」之间 ⇒ 时间差不足以判定来源`,
  };
}

/**
 * 把「cookie 被重建的时刻」与「谁开过 profile」对齐。
 *
 * @param {string} profilePath
 * @param {object} [opts]
 * @param {number} [opts.windowMs=120000] - 认为「相关」的时间窗（毫秒）
 * @param {Record<string,string>} [opts.issuances] - `"host|name" → iat(ISO)`
 *   ⇒ 有它才能区分「站点写入」与「整罐入库」（见 `writeProvenance`）
 * @returns {object}
 */
export function attributeCookieRewrite(profilePath, opts = {}) {
  const { windowMs = 120_000 } = opts;

  const fp = readCookieFingerprint(profilePath);
  if (!fp.ok) {
    return {
      ok: false,
      reason: fp.reason,
      events: readProfileEvents(profilePath),
    };
  }

  // ── cookie 库的「重建时刻」──
  //
  // ⚠️ 口径：`creation_utc` 是**这条 cookie 被写入的时刻**。
  //   它既可能是「新建」，也可能是「覆盖同名 cookie」（SQLite 里是 upsert）。
  //   ⇒ 我们只能看到**时刻**，看不到「谁写的」。
  const rebuilds = fp.cookies
    .map((c) => ({
      host: c.host,
      name: c.name,
      createdAt: c.createdAt,
      expiresAt: c.expiresAt,
      persistent: c.persistent,
    }))
    .filter((c) => c.createdAt)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  // 各域的创建时刻 ⇒ 找「同一瞬间重建」的那一批（N71 第 3 条的判据）
  const byHost = {};
  for (const c of rebuilds) {
    (byHost[c.host] ||= []).push(c.createdAt);
  }
  const hostFirst = Object.entries(byHost).map(([host, times]) => ({
    host,
    first: times.sort()[0],
    last: times.sort()[times.length - 1],
    count: times.length,
  }));
  const spanMs =
    hostFirst.length >= 2
      ? new Date(hostFirst[hostFirst.length - 1].last) - new Date(hostFirst[0].first)
      : null;

  // ── 事件日志 ──
  const events = readProfileEvents(profilePath);

  // ── 重建**簇**（cluster）──────────────────────────────────────────
  //
  // ⚠️ 为什么按「簇」而不是按「域」：
  //   N71 第 3 条的判据是「**同一瞬间**重建」。
  //   单看一个域 ⇒ 说不清是不是巧合；多个域**挤在几秒内** ⇒ 必然是同一个动作。
  //
  //   实测（2026-11-20）：`.hm.baidu.com` / `www.kimi.com` / `.baidu.com` /
  //   `.tencent.com` / `chatglm.cn` 五个域的 cookie 落在
  //   10:15:43.918 → 10:15:46.973 ⇒ **跨度 3.055 秒**。
  const CLUSTER_GAP_MS = 10_000;
  const clusters = [];
  for (const c of rebuilds) {
    const t = new Date(c.createdAt).getTime();
    const last = clusters[clusters.length - 1];
    if (last && t - new Date(last.lastAt).getTime() <= CLUSTER_GAP_MS) {
      last.items.push(c);
      last.lastAt = c.createdAt;
      last.hosts = [...new Set(last.hosts.concat(c.host))];
    } else {
      clusters.push({
        firstAt: c.createdAt,
        lastAt: c.createdAt,
        hosts: [c.host],
        items: [c],
      });
    }
  }
  for (const cl of clusters) {
    cl.spanMs = new Date(cl.lastAt) - new Date(cl.firstAt);
    cl.hostCount = cl.hosts.length;
    // 一个簇里**多个域** ⇒ 必然是同一个动作（各自过期不可能这么巧）
    cl.multiHost = cl.hostCount >= 2;
    cl.bulkRewriteSuspected = cl.multiHost && cl.spanMs < 60_000;
  }

  // ── 「站点写入」还是「整罐入库」──────────────────────────────────
  //
  // 只有调用方给了 `issuances`（凭据里 `iat`）才判；没有就整片 `unknown`，
  // **不假装**知道 —— 缺了签发时刻，`creation_utc` 就是孤证。
  const provenances = Object.entries(opts.issuances || {}).flatMap(([key, issuedAt]) => {
    const [host, name] = key.split("|");
    const c = fp.cookies.find((x) => x.host === host && x.name === name);
    if (!c || !c.createdAt) return [];
    return [{ host, name, issuedAt, createdAt: c.createdAt, ...writeProvenance({ issuedAt, createdAt: c.createdAt }) }];
  });

  // 簇里只要有一条「值早于行」⇒ 整簇不能再叫「站点重写」
  for (const cl of clusters) {
    const hit = provenances.filter(
      (p) => p.provenance === "re-import" && cl.items.some((i) => i.host === p.host && i.name === p.name),
    );
    cl.reimportEvidence = hit.map((p) => `${p.host}|${p.name} Δ${p.deltaS}s`);
    if (hit.length) cl.provenance = "re-import";
    else if (cl.bulkRewriteSuspected) cl.provenance = "unknown";
  }

  // ── 对齐 ──
  //
  // 每个「重建时刻」找时间窗内的**开 profile 事件**（acquire）
  const attributions = [];
  for (const host of hostFirst) {
    const t = new Date(host.last).getTime();
    const near = events
      .filter((e) => e.event === "acquire" || e.event === "stolen")
      .map((e) => ({
        ...e,
        deltaMs: Math.abs(new Date(e.at).getTime() - t),
      }))
      .filter((e) => e.deltaMs <= windowMs)
      .sort((a, b) => a.deltaMs - b.deltaMs);
    attributions.push({
      host: host.host,
      rebuiltAt: host.last,
      count: host.count,
      candidates: near.map((e) => ({
        at: e.at,
        deltaMs: e.deltaMs,
        pid: e.pid,
        purpose: e.purpose,
        event: e.event,
      })),
    });
  }

  // ── 整体时间线（人可读）──
  const timeline = [
    ...rebuilds.map((r) => ({
      at: r.createdAt,
      kind: "cookie-written",
      detail: `${r.host} ${r.name}${r.persistent ? "" : "（会话型）"}`,
    })),
    ...events.map((e) => ({
      at: e.at,
      kind: `profile-${e.event}`,
      detail: `pid ${e.pid}${e.purpose ? `（${e.purpose}）` : ""}${
        e.holderPid ? ` ← 占用者 pid ${e.holderPid}` : ""
      }`,
    })),
  ].sort((a, b) => String(a.at).localeCompare(String(b.at)));

  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    profile: profilePath,
    cookieTotal: fp.total,
    // ★ 重建簇（N71 第 3 条的判据：多域挤在几秒内 ⇒ 同一个动作）
    clusters,
    biggestCluster: clusters.length
      ? clusters.reduce((a, b) => (b.hostCount > a.hostCount ? b : a))
      : null,
    sessionCount: fp.cookies.filter((c) => !c.persistent).length,
    // 各域凭据的创建时刻（N71 第 3 条的判据）
    hostRebuilds: hostFirst,
    // 全部 cookie 的重建时刻跨度 ⇒ 「是否同一瞬间」
    rebuildSpanMs: spanMs,
    bulkRewriteSuspected: spanMs !== null && spanMs < 60_000,
    // ★ 「站点写入」vs「整罐入库」（需要调用方给 `issuances`，否则全 unknown）
    provenances,
    reimportSuspected: provenances.some((p) => p.provenance === "re-import"),
    // 候选（**不是断言**）
    attributions,
    // 可读时间线
    timeline,
    events: events.length,
    caveat:
      "★ 这是**候选**，不是断言：`creation_utc` 是**写入时刻**，事件日志记的是**打开时刻**，" +
      "两者不是同一个动作（cookie 可能到浏览器关闭时才 flush）。" +
      "⇒ 能说的是「cookie 在这些时刻被重建；这些时刻前后有这些进程开过 profile」；" +
      "不能直接说「就是 X 干的」。",
    // ★ 2026-11-20 实测得出的**更强**结论（见台账 N71⑥）：
    //
    //   chatglm_token 的 `iat`（**站点签发** token 的时刻）
    //   = 2026-11-20T10:15:46.000Z
    //   cookie 库的 `creation_utc`（**写入** cookie 的时刻）
    //   = 2026-11-20T10:15:46.973Z
    //   ⇒ 相差 **973 毫秒**
    //
    // ⇒ **cookie 不是被某个进程「重写」的，而是站点在响应页面加载时
    //   重新签发并写下的**（签发 → 写入，几乎同时）。
    //
    // ⇒ 所以「谁重写了 cookie 库」这个问法本身**不够准**：
    //   真正的问题是「**谁触发了那次页面加载**」——
    //   而**任何**打开该站的进程都可能触发它（包括人的浏览器）。
    //
    // ⚠️ 但「多域挤在几秒内」仍然是重要事实：它说明那次动作**同时**
    //   触发了多个域的 cookie 重建 ⇒ 不是各自过期，而是**同一次批量写入**
    //   （例如同一个浏览器进程一次性写回了所有域的 cookie）。
    note:
      "若某个 token 的 `iat`（站点签发时刻）与 cookie 的 `creation_utc`（写入时刻）" +
      "相差在**秒级** ⇒ 那是**站点重新签发并写下**的，不是外部进程改的。" +
      "⇒ 真正该问的是「**谁触发了那次页面加载**」。" +
      "⚠️ 反过来，`creation_utc` **明显晚于** `iat`（分钟级）⇒ 值早于行 ⇒ " +
      "那一行是**整罐入库/回灌**的产物，`creation_utc` 在它身上**不是**站点写入时刻" +
      "（2026-11-21 实测：chatglm_token `iat` 07:10:28Z vs `creation_utc` 08:24:39.835Z，差 74 分钟，" +
      "同批 52 条 cookie 跨 14 域落在同一毫秒内）。",
  };
}
