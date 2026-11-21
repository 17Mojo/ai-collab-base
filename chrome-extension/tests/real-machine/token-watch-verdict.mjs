/**
 * **「cookie 变化是否由开 profile 触发」的判定器**
 *
 * ## 它回答 N71 的哪个问题
 *
 * N71 剩下的唯一一件事是「**数据积累到坐实为止**」，判据原文：
 *
 * > 若变化总与某个「开 profile」事件对齐 ⇒ 坐实「**打开页面即触发**」；
 * > 若变化**与任何事件都不对齐**（半夜没人开 profile 也在变）⇒ 坐实「**服务端自行失效**」。
 *
 * ⇒ 本模块把这条判据**自动化**：读观测 jsonl ⇒ 逐条变化做时间对齐 ⇒ 出结论。
 *
 * ## ⚠️ 「开 profile」**不等于**「打开页面」（2026-11-21 第七/八轮校正）
 *
 * 本模块对齐的是 `acquire` 事件 = **进程拿到 profile 锁**的时刻。
 * 页面加载是它的**下游**，而且不保证紧随：
 * `browser-attach` 接的是**已经开着**的浏览器，页面可能在 acquire 之前很久就加载完了。
 *
 * ⇒ 下文所有「打开页面即触发」都应读作「**开 profile 即触发**」；
 *    要谈「页面加载后多久」，需要页面时刻的证据——**本模块没有这个证据**。
 *
 * 实测对照（同一条 cookie `studio.stepfun.com:Oasis-Token`）：
 * - 第八轮受控实验：页面加载后 **10 秒内**换掉（日志里 `[open+10s]` 指纹就变了）
 * - round 16 被动观测：写入的 `phaseS = 1` ⇒ 只比 **acquire** 晚 1 秒
 *
 * ⇒ 两件事同时成立只能说明：**acquire 晚于页面加载**。
 *    所以 `phaseS` 不能拿来回答「开页后多久换票」——它答的是「acquire 后多久」。
 *
 * ## 为什么要两个判据（而不是只看"对齐率"）
 *
 * ⚠️ **只看"对齐率"会漏掉一种情形**：如果**所有**变化都是
 *   「登录时重新签发」（人主动操作），那对齐率 100% ⇒ 但**没有一条**是
 *   「被动掉登录」⇒ **对 N71 的问题零证据量**。
 *
 * ⇒ 所以必须**两个判据都成立**：
 *   ① **对齐判据**：每条变化都能落到某个 profile 事件窗口里（且时差在合理范围内）
 *   ② **阴性对照判据**：存在一段**长时段、无人干预**的窗口 ⇒ 凭据纹丝不动
 *      —— 这一条**排除**「服务端自行失效」（否则那段窗口里也该变）
 *
 * ⇒ **只有两条都成立**才能坐实「打开页面即触发」；
 *   **只有 ② 成立**（对齐率低 + 无人干预时也在变）⇒ 坐实「服务端自行失效」。
 *
 * ## 为什么要把 `rewritten` 与 `reissued` 分开
 *
 * ⚠️ `reissued` = **重新签发**（换了一张新票）⇒ 通常来自**人主动登录**
 *   ⇒ 它证明的是「**登录动作**会改 cookie」，**不是**「打开页面会改 cookie」
 * ⇒ ⇒ 统计对齐率时**必须分开算**，否则会把「人登录」误当成「打开页面触发」。
 */


/** 时差窗口（秒）：变化时刻落在事件前后这个范围内 ⇒ 算「对齐」。 */
import { readFileSync } from "node:fs";

export const ALIGN_WINDOW_S = 120;

/**
 * 「事件可以比写入晚多少秒」的容差（**因果方向修正在 2026-11-21**）。
 *
 * ## 为什么必须有这个容差，而且必须**很小**
 *
 * cookie 的 `creation_utc` 是**服务端**写的，而 `acquire` 事件的 `at` 是**本机**写的
 * ⇒ 两边时钟有偏差，允许事件**晚于**写入一点点。
 *
 * ## 为什么不能沿用 `ALIGN_WINDOW_S`（120s）的双向窗口
 *
 * ⚠️ ★★★ **2026-11-21 实测踩到**：chatglm 的两个 token 在 `07:10:28.668Z` 被重写，
 * 而最近的事件 `probe-guest` 是 `07:11:08.033Z` —— **晚 39.4 秒**。
 * 旧的双向判据 `|gap| <= 120` 把这条**当成「对齐」**，于是判定器输出
 * `TRIGGERED_BY_PROFILE_OPEN`（坐实「打开页面即触发」）。
 *
 * ⇒ ⇒ **但因果上讲不通**：一个**在写入之后 39 秒才开始**的探针，
 *   **不可能**是这次写入的原因。旧判据等于**把结果当原因**。
 *
 * ⇒ ⇒ 判据必须是**单向**的：`event.at` 必须 **≤** `write.at`（允许 10s 时钟误差）。
 *   事件在写入之后 ⇒ **不算对齐**（记为 `afterWrite`，单独暴露，不悄悄丢掉）。
 *
 * ⚠️ 为什么是 10 秒：实测本机与站点服务端的时钟差在**秒级**（同一批数据里
 * `deltaMs` 最小的是 509ms）；10s 足以吸收时钟抖动，又远小于
 * 39.4s 那种「明显在后」的量级 ⇒ **不会把倒置的因果关系放回来**。
 */
export const ALIGN_PRE_TOLERANCE_S = 10;

/**
 * 「登录那一刻」的时间上限（秒）：会话开始后这么久**之内**发生的写入，
 * 有可能就是**登录动作本身**造成的。
 *
 * ## 它解决什么问题
 *
 * `browser-attach` 这个 purpose 是「分不清」的（登录 / 跑批 / 探针都记成它）。
 * 但**发生位置**能帮忙分：登录的产物总在**会话开头**，
 * 而「打开页面即触发」的换票可能发生在会话**中途**。
 *
 * ⚠️ 实测样例：chatglm 的 token 写在会话的**第 192 秒**（会话共 197 秒）
 *   ⇒ 已经开了 3 分钟，**不可能是扫码登录那一刻**。
 *
 * ## 这个门槛的局限（必须如实说）
 *
 * 60 秒只是一个**宽松的**「登录窗口」估计：真人扫码 + 跳转 + 落 cookie 通常在 1 分钟内；
 * 但它**不能证明**「60 秒后发生的事一定与登录无关」——
 * 比如某个站点登录后延迟很久才下发 token。
 * ⇒ 所以本门槛只用来**放宽**判定，不放宽的那部分仍记为「不确定」。
 */
export const LOGIN_PHASE_MAX_S = 60;

/**
 * 阴性对照窗口（小时）：连续这么久「无人干预」且凭据不变 ⇒ 排除「服务端自行失效」。
 *
 * ⚠️ 为什么是 **1.5 小时**而不是 2：
 *   实测轮次间隔是 0.97–1.99 小时（每小时一轮）⇒ 2 小时门槛会**恰好漏掉**
 *   1.99h 那个窗口（差 4 分钟）⇒ 明明有阴性对照却判"证据不足"。
 * ⇒ 1.5h 既能吃到实测窗口，又不至于短到没意义。
 *
 * ⚠️ **这个门槛的大小直接决定结论的强度**：
 *   它只能排除「**该时长内**的服务端自行失效」⇒ 结论里必须**如实写明窗口多长**。
 */
export const QUIET_WINDOW_H = 1.5;

/**
 * 解析观测 jsonl。
 *
 * @param {string} path
 * @returns {Array<object>}
 */
export function readObservationRounds(path) {
  const rounds = [];
  let raw = "";
  try {
    raw = readFileSync(path, "utf-8");
  } catch {
    return [];
  }
  for (const line of raw.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      rounds.push(JSON.parse(t));
    } catch {
      // 坏行跳过（观测进程被 SIGTERM 时最后一行可能不完整）
    }
  }
  return rounds;
}

/**
 * 解析 ISO 时间。
 * @param {string} s
 * @returns {number|null} epoch ms
 */
function ts(s) {
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) ? t : null;
}

/**
 * 从候选事件里挑出**可能是这次写入的原因**的那一个。
 *
 * ## 三种情形必须分开（2026-11-21 加）
 *
 * 设 `gap = (写入时刻 - 事件时刻) / 1000`（**正 = 事件在前**）：
 *
 * | gap 区间 | 含义 | 判定 |
 * |---|---|---|
 * | `[-ALIGN_PRE_TOLERANCE_S, ALIGN_WINDOW_S]` | 事件在写入前（容差内） | **aligned**（可能是因） |
 * | `< -ALIGN_PRE_TOLERANCE_S` | 事件**在写入之后** | **after**（★ **不可能是因** —— 结果当原因） |
 * | `> ALIGN_WINDOW_S` | 事件太早 | **too-early**（时间对不上） |
 *
 * ⚠️ `after` 这一档**必须单独暴露**，不能并进 unaligned 了事：
 *   它的含义是「**我们确实到场了，但来得比变化晚**」——
 *   这和「我们压根没到场」是两件不同的事，混在一起会让人误以为
 *   「只要把采样加频就能对齐」，而真正的问题是**判据方向错了**。
 *
 * @param {Array<object>} cands
 * @param {number|null} writeAt
 * @returns {{best: object|null, bestGap: number|null, kind: "aligned"|"after"|"too-early"|"none"}}
 */
function pickCausalEvent(cands, writeAt) {
  if (writeAt == null) return { best: null, bestGap: null, kind: "none" };
  let aligned = null;
  let alignedGap = null;
  let after = null;
  let afterGap = null;
  let tooEarly = null;
  let tooEarlyGap = null;
  for (const ev of cands) {
    const evAt = ts(ev.at);
    if (evAt == null) continue;
    const gap = (writeAt - evAt) / 1000;
    if (gap < -ALIGN_PRE_TOLERANCE_S) {
      if (after === null || Math.abs(gap) < Math.abs(afterGap)) {
        after = ev;
        afterGap = gap;
      }
    } else if (gap <= ALIGN_WINDOW_S) {
      if (aligned === null || Math.abs(gap) < Math.abs(alignedGap)) {
        aligned = ev;
        alignedGap = gap;
      }
    } else if (tooEarly === null || gap < tooEarlyGap) {
      tooEarly = ev;
      tooEarlyGap = gap;
    }
  }
  if (aligned !== null) return { best: aligned, bestGap: alignedGap, kind: "aligned" };
  if (after !== null) return { best: after, bestGap: afterGap, kind: "after" };
  if (tooEarly !== null) return { best: tooEarly, bestGap: tooEarlyGap, kind: "too-early" };
  return { best: null, bestGap: null, kind: "none" };
}

/**
 * 同一会话内、时间相隔不超过这么久的被动变化 ⇒ 算**同一个事件**。
 *
 * ## 为什么需要「簇」而不是「同一秒」
 *
 * 一次换票往往连着写几条 cookie（chatglm 是同一秒两条，stepfun 是 27 秒内三条）。
 * 若按「写入时刻」去重，stepfun 那三条会被数成 **3 个独立样本**
 * ⇒ 门槛被悄悄绕过 ⇒ 又是**虚增证据量**。
 *
 * ⚠️ 复用 `ALIGN_WINDOW_S` 的值不是偷懒：这两个窗口回答的是同一类问题 ——
 *   「多久之内的两件事还应该被看成同一件事」。
 */
export const CLUSTER_WINDOW_S = ALIGN_WINDOW_S;

/**
 * 把被动变化聚成「事件簇」（同一会话 + 时间相近 ⇒ 同一簇）。
 *
 * @param {Array<{writtenAt: string, sessionPid: number|null}>} list
 * @returns {Array<{sessionPid: number|null, from: string, to: string, items: Array}>}
 */
export function clusterEvents(list = []) {
  const sorted = [...list].sort((a, b) => (ts(a.writtenAt) ?? 0) - (ts(b.writtenAt) ?? 0));
  /**
   * 分组键：
   * - 有会话 ⇒ 按**会话 pid**（同一会话内的连续写入是同一件事）
   * - 没有会话 ⇒ 退回按**写入时刻**（那就只有「完全同一秒」才算同一件事）
   *
   * ⚠️ 不能让「都是 null」的条目彼此聚成一簇 ——
   *   那等于把**不相干**的几次变化凭「都没有会话信息」凑成 1 个事件。
   */
  const groupKey = (p) =>
    p.sessionPid != null ? `s:${p.sessionPid}` : `t:${p.writtenAt}`;
  const clusters = [];
  for (const p of sorted) {
    const t = ts(p.writtenAt);
    const last = clusters[clusters.length - 1];
    const sameGroup = last && last.groupKey === groupKey(p);
    const closeEnough =
      last && t != null && last.toT != null && (t - last.toT) / 1000 <= CLUSTER_WINDOW_S;
    if (last && sameGroup && closeEnough) {
      last.items.push(p);
      last.to = p.writtenAt;
      last.toT = t;
    } else {
      clusters.push({
        groupKey: groupKey(p),
        sessionPid: p.sessionPid ?? null,
        from: p.writtenAt,
        fromT: t,
        to: p.writtenAt,
        toT: t,
        items: [p],
      });
    }
  }
  return clusters;
}

/**
 * 判断「换票的**锚点**在哪一头」：会话**开头**（打开页面 N 分钟后定时刷新）
 * 还是会话**结尾**（关闭前的收尾动作触发）。
 *
 * ## 为什么必须分开这两种
 *
 * 它们的**动作含义完全相反**：
 * - 锚在**开头** ⇒ 掉登录是「页面开着」的时候发生的 ⇒ 该延长会话 / 改采样
 * - 锚在**结尾** ⇒ 掉登录是「**关掉的那一刻**」发生的 ⇒ 该查关闭流程（flush / unload 钩子）
 *
 * ## 判据
 *
 * 只看**深入会话**（`phaseS > LOGIN_PHASE_MAX_S`）那些写入 ——
 * 会话开头的写入本就 `toEndS ≈ 会话长度`，放进来会把结论带偏。
 *
 * - `toEnd` 的离散度（max-min）**明显小于** `phase` 的离散度 ⇒ 锚在**结尾**
 * - 反之 ⇒ 锚在**开头**
 * - 样本 < 2 或两者都散 ⇒ `inconclusive`
 *
 * ⚠️ 这里的「离散度」用的是**极差**（max-min）而不是标准差：
 *   样本只有几条，标准差在小样本上没有意义，极差至少**能被逐条核对**。
 *
 * @param {Array<{phaseS:number|null, toEndS:number|null}>} list
 * @returns {{anchor:"session-tail"|"open-time"|"inconclusive", n:number,
 *   phaseSpread:number|null, toEndSpread:number|null, rows:Array}}
 */
export function anchoringOf(list = []) {
  const deep = list.filter((x) => x.phaseS != null && x.phaseS > LOGIN_PHASE_MAX_S);
  if (deep.length < 2) {
    return { anchor: "inconclusive", n: deep.length, phaseSpread: null, toEndSpread: null, rows: deep };
  }
  const phases = deep.map((x) => x.phaseS);
  const tails = deep.map((x) => x.toEndS ?? 0);
  const spread = (a) => Math.max(...a) - Math.min(...a);
  const median = (a) => {
    const b = [...a].sort((x, y) => x - y);
    const m = Math.floor(b.length / 2);
    return b.length % 2 ? b[m] : Math.round((b[m - 1] + b[m]) / 2);
  };
  const phaseSpread = spread(phases);
  const toEndSpread = spread(tails);
  /**
   * 判定规则（按优先级）：
   * 1. 某一头**极差 ≤ 10 秒** ⇒ 那一头就是锚（极紧，单条离群也压不住）
   * 2. 一头**明显更紧**（极差差 2 倍以上）⇒ 那一头是锚
   * 3. 否则 `inconclusive` —— **宁可说不清，也不要把离群点当模式**
   *
   * ⚠️ 极差对**单个离群值**极度敏感（实测：5 条里 4 条 toEnd 在 5–9s，
   *   第 5 条 35s ⇒ 极差 30s，被判「分不清」）。
   *   这不是缺陷，是刻意的保守：样本只有 5 条时，**一条离群就足以推翻「紧」**。
   *   ⇒ 报告里同时给出 `toEndMedian` 与 `within10s`，让人自己看形状。
   */
  const anchor =
    toEndSpread <= 10
      ? "session-tail"
      : phaseSpread <= 10
        ? "open-time"
        : toEndSpread * 2 < phaseSpread
          ? "session-tail"
          : phaseSpread * 2 < toEndSpread
            ? "open-time"
            : "inconclusive";
  return {
    anchor,
    n: deep.length,
    phaseSpread,
    toEndSpread,
    phaseMedian: median(phases),
    toEndMedian: median(tails),
    within10s: tails.filter((t) => t <= 10).length,
    rows: deep,
  };
}

/**
 * 判定「cookie 变化是否由开 profile 触发」。
 *
 * @param {Array<object>} rounds - `readObservationRounds` 的结果
 * @returns {{
 *   verdict: "TRIGGERED_BY_PROFILE_OPEN"|"DIRECTIONAL_EVIDENCE"|"SERVICE_SIDE_EXPIRY"|"INSUFFICIENT_DATA",
 *   headline: string,
 *   rewritten: {total: number, aligned: number, unaligned: Array},
 *   reissued: {total: number, aligned: number, unaligned: Array},
 *   quietWindows: Array<{from: string, to: string, hours: number, changed: boolean, changedItems: Array}>,
 *   gaps: Array,
 *   passive: Array,   // 「被动变化」（只是开了 profile、没人登录）
 *   active: Array     // 「人工干预」（人主动登录 / 清 cookie）
 * }}
 */
export function judgeObservation(rounds) {
  // ── ① 逐条变化做时间对齐 ──────────────────────────────────────
  const rewritten = { total: 0, aligned: 0, unaligned: [] };
  const reissued = { total: 0, aligned: 0, unaligned: [] };
  const gaps = [];

  for (const r of rounds) {
    for (const c of r?.correlated || []) {
      const kind = c.kind === "reissued" ? "reissued" : "rewritten";
      const bucket = kind === "reissued" ? reissued : rewritten;
      bucket.total += 1;
      // ⚠️ ★★ `reissued` 的 `to` 是**新的有效期**，不是「写入时刻」（2026-11-21 修）
      //   ⇒ 拿它去做时间对齐是在算一个**根本不存在**的时刻
      //   ⇒ 之前 CLI 打出「reissued 0/8 对齐（人主动登录造成）」——
      //     这句解释是**错的**：不是「人登录所以对不上」，而是**这个字段不该被对齐**。
      //   ⇒ 跳过对齐，标记 `notApplicable`，让报告如实说「不适用」。
      if (kind === "reissued") {
        (bucket.notApplicable ||= []).push({ host: c.host, name: c.name, expires: c.to });
        continue;
      }
      const writeAt = ts(c.to);
      // ★★★ ① 先看**区间覆盖**（2026-11-21 加）：写入落在某个已关闭会话内 ⇒ 最硬的证据。
      //   ⚠️ 为什么它要排在「近邻事件」前面：长会话里的写入，
      //   `acquire` 可能早于写入好几分钟 ⇒ 近邻窗口根本看不到它（实测 192.5s）。
      const inside = c.coverage && c.coverage.fromAt ? c.coverage : null;
      const { best, bestGap, kind: pointKind } = pickCausalEvent(
        c.candidates || [],
        writeAt,
      );
      const alignKind = inside ? "inside-session" : pointKind;
      if (alignKind === "inside-session") {
        bucket.aligned += 1;
        gaps.push(ts(inside.fromAt) == null ? 0 : (writeAt - ts(inside.fromAt)) / 1000);
      } else if (alignKind === "aligned") {
        bucket.aligned += 1;
        gaps.push(bestGap);
      } else {
        bucket.unaligned.push({
          host: c.host,
          name: c.name,
          kind,
          writtenAt: c.to,
          // ★ 新增：为什么判不上（inside-session/aligned/after/too-early/none）
          alignKind,
          nearestEvent: best ? { at: best.at, event: best.event, gapS: bestGap } : null,
          // 只有「未关闭会话」覆盖它 ⇒ 不算证据，但这个数说明数据质量有问题
          pseudoCoverage: c.pseudoCoverage || 0,
        });
      }
    }
  }

  // ── ② 阴性对照：找「无人干预却没变化」的长时段 ──────────────────
  const quietWindows = [];
  const sorted = [...rounds].sort((a, b) => (ts(a.at) ?? 0) - (ts(b.at) ?? 0));
  for (let i = 0; i + 1 < sorted.length; i += 1) {
    const from = sorted[i];
    const to = sorted[i + 1];
    const t1 = ts(from.at);
    const t2 = ts(to.at);
    if (t1 == null || t2 == null) continue;
    const hours = (t2 - t1) / 3_600_000;
    if (hours < QUIET_WINDOW_H) continue;
    // 这段窗口里，两个快照的关键凭据 createdAt 变了没有？
    const keyOf = (it) => `${it.host}::${it.name}`;
    const a = new Map((from.items || []).map((i) => [keyOf(i), i.createdAt]));
    const changedItems = [];
    for (const it of to.items || []) {
      const prev = a.get(keyOf(it));
      if (prev !== undefined && prev !== it.createdAt) {
        changedItems.push(`${keyOf(it)}: ${prev} → ${it.createdAt}`);
      }
    }
    quietWindows.push({
      from: from.at,
      to: to.at,
      hours: Number(hours.toFixed(2)),
      changed: changedItems.length > 0,
      changedItems,
    });
  }

  // ── ③ ★ 人工干预识别（2026-11-21 加）─────────────────────────────
  //
  // ⚠️ 为什么必须做这一步（**否则会得出过强的结论**）：
  //
  //   实测数据里 14 条 rewritten 变化里，**有 13 条是「人主动登录/清 cookie」**
  //   造成的（今天为了查 stepfun 的 404，我清了 4 个站的 cookie 又重登）
  //   ⇒ ⇒ 它们证明的是「**登录动作**会改 cookie」
  //   ⇒ ⇒ **对「被动掉登录」这个问题零证据量**
  //
  //   而「打开页面即触发」要证明的是「**只是打开页面**（不登录）也会改 cookie」
  //   ⇒ ⇒ 必须把「**被动**变化」（没有人登录、只是开了 profile）单独挑出来
  //
  // ⇒ 判据：变化时刻附近**有没有「登录类」事件**（purpose 含 login/auth）
  //   - 有 ⇒ **人工干预**（登录动作）⇒ 不算被动证据
  //   - 没有 ⇒ **被动变化**（只是开了 profile）⇒ ★ 这才是 N71 要的证据
  const passive = [];
  const active = [];
  // ⚠️ 「分不清是人工登录还是只是开了 profile」的变化
  //   （历史数据的 purpose 全是 `browser-attach`）⇒ **不算被动证据**
  const ambiguousRecs = [];
  for (const r of rounds) {
    for (const c of r?.correlated || []) {
      if (c.kind === "reissued") continue; // 重新签发 = 登录的产物，单独看
      const writeAt = ts(c.to);
      // ★ 复用同一个方向判据（2026-11-21）：**在写入之后的事件不能当因**
      const { best: near, bestGap, kind: pointKind } = pickCausalEvent(
        c.candidates || [],
        writeAt,
      );
      const inside = c.coverage && c.coverage.fromAt ? c.coverage : null;
      const alignKind = inside ? "inside-session" : pointKind;
      // ★ 区间覆盖时，purpose 取**那个会话**的（比「最近的瞬间事件」更贴近现场）
      const purpose = String(inside?.purpose || near?.purpose || near?.event || "");
      // ★ 「人工干预」的识别（2026-11-21）
      //   - `human-login`        ⇒ login-one-site.mjs（人扫码登录）
      //   - `clear-site-cookies` ⇒ clear-site-cookies.mjs（人清 cookie）
      //   - `l2-platform-auto`   ⇒ 跑批（**不是**人工干预 ⇒ 算被动）
      //   - `probe-*`            ⇒ 探针（**不是**人工干预 ⇒ 算被动）
      const isLoginish = /human-login|clear-site-cookies|login|auth|扫码|qr/i.test(purpose);
      // ⚠️ ★★ **`browser-attach` 是「分不清」的**（2026-11-21）
      //
      //   在 2026-11-21 17:50 之前，`attachOrLaunch` 把**所有**走它的进程
      //   （人工登录 / 跑批 / 探针）都记成 `browser-attach`
      //   ⇒ ⇒ 历史数据里**分不出**「人工登录」与「只是开了 profile」
      //   ⇒ ⇒ 这些变化**不能**算「被动」的证据（它们可能全是人登录）
      //   ⇒ ⇒ 判定必须**保守**：把它们归为「**不确定**」⇒ 证据不足。
      //
      // ★★★ 2026-11-21 补一条**下位判据**：`browser-attach` 里，
      //   如果写入发生在会话的**第 60 秒之后**（`LOGIN_PHASE_MAX_S`），
      //   那就**不可能是扫码登录那一刻** ⇒ 可以从「不确定」升级为「被动」。
      //   实测样例：chatglm 的写入在会话第 192 秒 / 会话共 197 秒。
      const browserAttach = /browser-attach/.test(purpose) && !isLoginish;
      const deepInSession = inside !== null && (inside.phaseS ?? 0) > LOGIN_PHASE_MAX_S;
      const ambiguous = browserAttach && !deepInSession;
      const rec = {
        host: c.host,
        name: c.name,
        writtenAt: c.to,
        nearestPurpose: purpose,
        nearestEvent: near?.at,
        gapS: bestGap,
        // ★ 为什么这条进不了「被动」：inside-session / aligned / after / too-early / none
        alignKind,
        // ★ 写入发生在会话内第几秒（区分「登录那一刻」与「会话中途」）
        phaseS: inside?.phaseS ?? null,
        sessionS: inside?.sessionS ?? null,
        toEndS: inside?.toEndS ?? null,
        // ★ 哪个会话干的 —— 用来把「同一次换票」的多条 cookie 归成一群
        sessionPid: inside?.pid ?? null,
      };
      rec.ambiguous = ambiguous;
      if (isLoginish) active.push(rec);
      else if (ambiguous) ambiguousRecs.push(rec);
      // ⚠️ ★★★ 只有 **inside-session** 或 **aligned** 才能进 passive（2026-11-21）
      //   `after`（事件在写入之后）⇒ **因果倒置，不能算被动证据**
      else if (alignKind === "inside-session" || alignKind === "aligned") passive.push(rec);
      else {
        rec.ambiguous = true; // 时间对不上的也算「不确定」，不丢弃
        ambiguousRecs.push(rec);
      }
    }
  }

  // ── ④ 出结论 ──────────────────────────────────────────────────
  // ⚠️ 「被动掉登录」的证据 = **rewritten 且对齐**。
  //   `reissued`（人主动登录）**不算**被动掉登录的证据。
  const rewrittenAligned = rewritten.aligned;
  const quietUnchanged = quietWindows.filter((w) => !w.changed);
  const longestQuiet = quietUnchanged.reduce((m, w) => Math.max(m, w.hours), 0);

  // ── ③.5 ★ 相位分布（2026-11-21 加）────────────────────────────
  //
  // ⚠️ 这一栏是**给读的人看证据长什么样的**：
  //   「会话开头写」与「会话中途写」是两类完全不同的现象，
  //   但旧的报告只给一个总数 ⇒ 看不出这个区别。
  //
  //   实测：13 条「不确定」全部 phaseS ≤ 2（会话第 1–2 秒 ⇒ 登录那一刻），
  //        而唯一的被动事件 phaseS = 192（会话共 198 秒 ⇒ 中途）。
  const phaseBuckets = { nearStart: 0, deep: 0, unknown: 0 };
  for (const r of [...passive, ...active, ...ambiguousRecs]) {
    if (r.phaseS == null) phaseBuckets.unknown += 1;
    else if (r.phaseS <= LOGIN_PHASE_MAX_S) phaseBuckets.nearStart += 1;
    else phaseBuckets.deep += 1;
  }

  // ── ③.6 ★ 锚点分析（2026-11-21 加）────────────────────────────
  //
  // ⚠️ 这一栏是把两种**动作含义相反**的解释分开：
  //   锚在开头 = 页面开着的时候掉的 ⇒ 查采样/会话时长
  //   锚在结尾 = 关掉那一刻掉的 ⇒ 查关闭流程
  const anchoring = anchoringOf([...passive, ...active, ...ambiguousRecs]);

  // ── ④ ★ 被动证据的**样本量**（2026-11-21 加）────────────────────
  //
  // ⚠️ 为什么不能数 `passive.length`：
  //   同一个**事件**往往一次改写**多条** cookie（chatglm 的
  //   `chatglm_token` + `chatglm_refresh_token` 是**同一秒**写进去的）
  //   ⇒ 数条数会把「1 次事件」数成「2 条样本」⇒ **虚增证据量**。
  //
  // ⇒ 按**写入时刻**去重，得到「被动**事件**数」。
  //
  // ★★★ 但不能只按「同一秒」去重（2026-11-21 再修）：
  //   实测 stepfun 的 3 条 cookie 写在**同一个会话内**、跨度 **27 秒**
  //   （08:36:43 / 08:37:09 / 08:37:10）—— 那是**一次换票**，
  //   按时刻去重会数成 **3 个独立样本** ⇒ 又一次虚增证据量。
  // ⇒ 正确做法：按「**会话 + 时间窗**」聚类，一个簇算 1 个事件。
  const passiveEvents = clusterEvents(passive);
  /**
   * 判「坐实」所需的**被动事件**下限。
   *
   * ⚠️ 为什么不是 1（旧值是 `passive.length >= 1`，2026-11-21 改）：
   *   1 次偶发事件就能拿到「**坐实**」这个词，而 N71 要的是一个**可复现的机制**。
   *   单次事件分不清「站点换票」「某个第三方请求」「我们的探针」——
   *   而这三种的可能性在 1 个样本上完全无法区分。
   * ⇒ **3 次不同时刻的被动事件**才算「机制可复现」。
   *   1–2 次 ⇒ 只给「方向明确」(`DIRECTIONAL_EVIDENCE`)，**不给「坐实」**。
   */
  const ENOUGH_PASSIVE_EVENTS = 3;
  const enough = passiveEvents.length >= ENOUGH_PASSIVE_EVENTS;
  const directional = passiveEvents.length > 0 && !enough;
  const ambiguousNote = ambiguousRecs.length
    ? `（另有 ${ambiguousRecs.length} 条变化**不计入被动证据**：` +
      `其中 ${ambiguousRecs.filter((a) => a.alignKind === "after").length} 条是` +
      `**事件发生在写入之后**（因果倒置，不能当因）、` +
      `${ambiguousRecs.filter((a) => /browser-attach/.test(a.nearestPurpose)).length} 条 purpose 是` +
      ` \`browser-attach\`（分不清人工登录与开 profile））`
    : "";

  if (rewritten.total > 0 && rewrittenAligned === rewritten.total && quietUnchanged.length > 0) {
    return {
      verdict: enough
        ? "TRIGGERED_BY_PROFILE_OPEN"
        : directional
          ? "DIRECTIONAL_EVIDENCE"
          : "INSUFFICIENT_DATA",
      headline: enough
        ? `坐实「**打开页面即触发**」：` +
          `${passiveEvents.length} 个**被动事件簇**（只是开了 profile、**没有人登录**）` +
          `全部对齐到 profile 事件（-${ALIGN_PRE_TOLERANCE_S}s ~ +${ALIGN_WINDOW_S}s 内、**事件在前**），` +
          `且有 ${longestQuiet.toFixed(1)} 小时**无人干预**窗口里凭据纹丝不动` +
          `⇒ 排除「该时长内的**服务端自行失效**」。` +
          ambiguousNote
        : directional
          ? `**方向明确但样本不足**：只有 ${passiveEvents.length} 个**被动事件簇**` +
            `（需要 ≥${ENOUGH_PASSIVE_EVENTS} 个**不同会话/不同时刻**的事件簇才算「坐实」），` +
            `且有 ${longestQuiet.toFixed(1)} 小时**无人干预**窗口里凭据纹丝不动。` +
            `⇒ 证据**指向**「打开页面即触发」，但**不足以坐实**` +
            `（1–2 次事件分不清「站点换票 / 第三方请求 / 我们的探针」）。` +
            ambiguousNote
          : `**证据不足（被动变化 0 个）**：` +
            `${rewritten.total} 条 rewritten 变化虽然**全部**对齐到 profile 事件，` +
            `但它们**全部**是「人主动登录/清 cookie」造成的（${active.length} 条）` +
            `⇒ ⇒ 证明的是「**登录动作**会改 cookie」，` +
            `**不是**「只是打开页面就会改 cookie」⇒ 对 N71 的问题**零证据量**。` +
            `⇒ 需要**无人干预**时发生的被动变化才能定案。` +
            ambiguousNote,
      rewritten,
      reissued,
      quietWindows,
      gaps,
      passive,
      passiveEvents,
      phaseBuckets,
      anchoring,
      active,
      ambiguous: ambiguousRecs,
    };
  }

  if (rewritten.total > 0 && rewrittenAligned === 0 && quietWindows.some((w) => w.changed)) {
    return {
      verdict: "SERVICE_SIDE_EXPIRY",
      headline:
        `坐实「**服务端自行失效**」：` +
        `${rewritten.total} 条 rewritten 变化**没有一条**对齐到 profile 事件，` +
        `而且在**无人干预**的窗口里也变了。`,
      rewritten,
      reissued,
      quietWindows,
      gaps,
      passive,
      passiveEvents,
      phaseBuckets,
      anchoring,
      active,
      ambiguous: ambiguousRecs,
    };
  }

  // ★ 未对齐的 5 条里有几条是「事件在写入之后」—— 这个数最有诊断价值
  const afterWrite = rewritten.unaligned.filter((u) => u.alignKind === "after");
  return {
    verdict: "INSUFFICIENT_DATA",
    headline:
      `**证据不足**：` +
      `rewritten ${rewritten.aligned}/${rewritten.total} 对齐；` +
      `无人干预且未变化的窗口：${quietUnchanged.length} 个` +
      `（最长 ${longestQuiet.toFixed(1)} 小时）` +
      `⇒ 两个判据**没有同时成立** ⇒ 不下结论。` +
      (afterWrite.length
        ? `（其中 ${afterWrite.length} 条未对齐的原因是**事件发生在写入之后**` +
          `—— 我们到场了，但**来得比变化晚** ⇒ 这些事件不能当因）`
        : "") +
      (passiveEvents.length
        ? `｜被动事件簇 ${passiveEvents.length} 个（需 ≥${ENOUGH_PASSIVE_EVENTS} 个才坐实）`
        : "") +
      `｜相位分布：会话开头(≤${LOGIN_PHASE_MAX_S}s) ${phaseBuckets.nearStart} 条` +
      `（多半是登录那一刻）、**会话中途** ${phaseBuckets.deep} 条、相位未知 ${phaseBuckets.unknown} 条`,
    rewritten,
    reissued,
    quietWindows,
    gaps,
    passive,
    passiveEvents,
    phaseBuckets,
    anchoring,
    active,
    ambiguous: ambiguousRecs,
  };
}

const isMain = process.argv[1] && process.argv[1].endsWith("token-watch-verdict.mjs");
if (isMain) {
  const path =
    process.argv[2] ||
    `${process.env.HOME}/Documents/AI-collab/ai-collab-base/collaboration/results/real-machine-runs/evidence/token-watch-offline.jsonl`;
  let rounds = readObservationRounds(path);
  // ★★★ 读时补算「会话区间覆盖」（2026-11-21）
  //
  // ⚠️ 为什么不直接把 `coverage` 写回 jsonl：
  //   那 15 轮是**区间模型存在之前**写的。证据文件记的是「当时看到了什么」，
  //   补算只是「现在怎么解读」⇒ 只在这里（读时）推导，**不回写证据**。
  const eventsPath =
    (process.argv.find((a) => a.startsWith("--events=")) || "").split("=")[1] ||
    `${process.env.HOME}/Library/Application Support/rm-qianwen-l2-profile/.ai-collab-profile-events.jsonl`;
  try {
    const { readProfileEvents } = await import("./profile-lock.mjs");
    const { attachSessionCoverage, buildSessions } = await import("./token-watch-offline.mjs");
    const events = readProfileEvents(
      eventsPath.replace("/.ai-collab-profile-events.jsonl", ""),
    );
    const sessions = buildSessions(events);
    rounds = attachSessionCoverage(rounds, events);
    const leaked = sessions.filter((x) => !x.closed).length;
    console.log(
      `事件日志：${events.length} 条 / 会话区间 ${sessions.length} 个` +
        (leaked ? `（⚠️ 其中 ${leaked} 个**从未 release** ⇒ 锁泄漏，不参与覆盖判定）` : ""),
    );
  } catch (err) {
    console.log(`⚠️ 读不到事件日志（跳过区间覆盖）：${err.message}`);
  }
  const j = judgeObservation(rounds);
  console.log(`观测轮数：${rounds.length}`);
  console.log(`\n★ 判定：${j.verdict}`);
  console.log(`  ${j.headline}\n`);
  console.log(
    `  rewritten：${j.rewritten.aligned}/${j.rewritten.total} 对齐` +
      (j.rewritten.unaligned.length
        ? `；未对齐：${j.rewritten.unaligned.map((u) => `${u.host}::${u.name}(${u.kind})`).join(", ")}`
        : ""),
  );
  console.log(
    `  reissued ：${j.reissued.total} 条（**不参与对齐** —— ` +
      `它的 \`to\` 是**新的有效期**，不是写入时刻；` +
      `重新签发通常来自人主动登录 ⇒ **不算**被动掉登录的证据）`,
  );
  console.log(`\n  无人干预窗口（凭据未变 = 排除「服务端自行失效」）：`);
  for (const w of j.quietWindows) {
    console.log(
      `    ${w.from.slice(0, 19)} → ${w.to.slice(0, 19)}（${w.hours}h）${w.changed ? "⚠️ 有变化" : "✔ 未变"}`,
    );
    if (w.changed) for (const c of w.changedItems) console.log(`        ${c}`);
  }
  const anc = j.anchoring || {};
  if (anc.n) {
    const label =
      anc.anchor === "session-tail"
        ? "★ **锚在会话结尾**（关闭前的收尾动作）"
        : anc.anchor === "open-time"
          ? "★ **锚在会话开头**（打开页面 N 分钟后定时刷新）"
          : "无法区分（样本不足或两头都散）";
    console.log(`\n  换票锚点：${label}`);
    console.log(
      `    深入会话的写入 ${anc.n} 条 ｜ phase 极差 ${anc.phaseSpread}s（中位 ${anc.phaseMedian}s）` +
        ` ｜ toEnd 极差 ${anc.toEndSpread}s（中位 ${anc.toEndMedian}s）` +
        ` ｜ 距结束 ≤10s 的有 ${anc.within10s}/${anc.n} 条`,
    );
    for (const r of anc.rows) {
      console.log(
        `    ${String(r.host).padEnd(22)} phase=${String(r.phaseS).padStart(4)}s  toEnd=${String(r.toEndS).padStart(3)}s`,
      );
    }
  }
  if (j.gaps.length) {
    const gs = [...j.gaps].sort((a, b) => a - b);
    console.log(
      `\n  对齐时差（秒）：min=${gs[0].toFixed(1)} 中位=${gs[Math.floor(gs.length / 2)].toFixed(1)} max=${gs[gs.length - 1].toFixed(1)}`,
    );
  }
}
