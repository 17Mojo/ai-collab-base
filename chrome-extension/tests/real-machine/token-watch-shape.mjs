/**
 * 跨站「掉登录形态」分析器（台账 N71 的最后一问）
 *
 * ## 它回答什么
 *
 * N71 已经把「什么时候掉」「谁写的」坐实了：
 *   - 不是定时事件（离线巡检 55 轮里，变化与 profile 的 acquire/stolen 事件对齐）；
 *   - 写入者是站点自己的响应（`creation_utc` 与 token 的 `iat` 相差 < 1s）。
 *
 * 剩下**只有一问**：**跨站是不是同一种形态？**
 *
 * ## 为什么用离线元数据回答，而不是再去登一次
 *
 * 打开页面这个动作本身就会让站点重签 token（2026-11-20 的决定性证据：
 * `iat` 与 `creation_utc` 相差 973ms）⇒ 为了观测而登一次 = 制造一次掉登录。
 * 而 `token-watch-offline.jsonl` 已在零干扰前提下连续采了 55 轮，够用了。
 *
 * ## 判据（来自 token-watch-offline.mjs 的定义）
 *
 * - `appeared` / `vanished`：这条 cookie 在库里出现/消失；
 * - `rewritten`：`creation_utc` 变了 ⇒ 被重新写入；
 * - `reissued`：`expires_utc` 变了 ⇒ 换了一张新票。
 *
 * ## 为什么分成三类而不是「一致/不一致」
 *
 * 第一版按「所有 host 形态必须完全相同」判，得到「不一致」——**尺子用错了**。
 * 形态是**单条 cookie 的属性**，不是站点的属性：一条没有 `expires` 的长期 cookie
 * 被重写时，本来就不会有 `expires_utc` 变化。所以按 cookie 分三类：
 *
 * - **A 成对重签**：`rewritten` + `reissued` —— 换了一张新票（认证票券的典型形态）；
 * - **B 只重写**：只有 `rewritten` —— 被重新写入但过期时间没动（BDUSS 这类长期票）；
 * - **C 只出现/消失**：没有 `rewritten` —— 会话 cookie（`persistent:false`）或首次登录。
 *
 * 「跨站是否同一形态」于是有可判定的含义：**A 类是否覆盖多个站点**，
 * 以及 B/C 的差异能否由 cookie 自身属性解释。
 *
 * 用法：
 *   node tests/real-machine/token-watch-shape.mjs [--json]
 */

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
export const DEFAULT_EVIDENCE = `${REPO_ROOT}collaboration/results/real-machine-runs/evidence/token-watch-offline.jsonl`;

/**
 * 读 JSONL 轮次记录。
 * @param {string} [file]
 * @returns {Array<object>}
 */
export function readRounds(file = DEFAULT_EVIDENCE) {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf-8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

/**
 * 按**单条 cookie**汇总形态并分类。
 * @param {Array<object>} rounds
 */
export function classifyCookies(rounds) {
  /** @type {Map<string, {host: string, name: string, kinds: Record<string, number>, rounds: Set<number>, persistent: boolean|null}>} */
  const cookies = new Map();
  for (const round of rounds) {
    for (const change of round.changes || []) {
      const key = `${change.host}/${change.name}`;
      if (!cookies.has(key)) {
        cookies.set(key, {
          host: change.host,
          name: change.name,
          kinds: { appeared: 0, rewritten: 0, reissued: 0, vanished: 0 },
          rounds: new Set(),
          persistent: null,
        });
      }
      const entry = cookies.get(key);
      entry.kinds[change.kind] = (entry.kinds[change.kind] || 0) + 1;
      entry.rounds.add(round.round);
      const snapshot = (round.items || []).find(
        (item) => item.host === change.host && item.name === change.name,
      );
      if (snapshot) entry.persistent = snapshot.persistent !== false;
    }
  }

  return [...cookies.values()].map((entry) => {
    const { rewritten, reissued } = entry.kinds;
    let shape = "C 只出现/消失";
    if (rewritten > 0 && reissued > 0) shape = "A 成对重签";
    else if (rewritten > 0) shape = "B 只重写";
    return {
      host: entry.host,
      name: entry.name,
      kinds: entry.kinds,
      changedRounds: entry.rounds.size,
      persistent: entry.persistent,
      shape,
    };
  });
}

/**
 * 同一轮里有哪些 host 一起变（跨站同时性的直接证据）。
 *
 * ## 为什么不只看「变了几个 host」
 *
 * 观测范围本身会变。`token-watch-offline.jsonl` 前 11 轮只盯 1–2 个 host
 * （`chatglm.cn`，第 11 轮加上 `.www.kimi.com`），第 12 轮起才扩到 8 个 ——
 * 于是第 12 轮那 8 条 `appeared` 是**观测范围扩大**造成的，不是 8 个站点一起登录。
 * 只看 host 数会把这件事读反，所以每一轮都带上：
 *
 * - `rewrittenHosts` / `reissuedHosts`：真正的写入（站点行为）；
 * - `appearedHosts`：出现，可能是首次登录，也可能是**刚被纳入观测**；
 * - `scopeJump`：本轮被观测的 host 数比上轮多出 3 个以上 ⇒ 本轮 `appeared` 不可信。
 *
 * @param {Array<object>} rounds
 */
export function simultaneousRounds(rounds) {
  const out = [];
  let prevWatched = null;
  for (const round of rounds) {
    const watched = new Set((round.items || []).map((i) => i.host));
    const changes = round.changes || [];
    const pick = (kind) => [...new Set(changes.filter((c) => c.kind === kind).map((c) => c.host))];
    const touched = [...new Set(changes.map((c) => c.host))];

    if (touched.length >= 2) {
      out.push({
        round: round.round,
        at: round.at,
        hosts: touched,
        watchedHosts: watched.size,
        rewrittenHosts: pick("rewritten"),
        reissuedHosts: pick("reissued"),
        appearedHosts: pick("appeared"),
        // 上轮观测了 N 个 host、本轮 N+3 以上 ⇒ 新出现的 cookie 很可能是「刚被看见」
        scopeJump: prevWatched !== null && watched.size > prevWatched + 2,
      });
    }
    prevWatched = watched.size;
  }
  return out;
}

/**
 * 「同一瞬间批量重写」：同一轮里多条 `rewritten` 的落点时间戳**完全相同**且跨 ≥2 个 host。
 *
 * 为什么这是一个独立信号：各站分别 Set-Cookie 时，写入时刻不可能精确到毫秒相同；
 * 多条 cookie 被盖上同一个毫秒时间戳，说明写入动作来自**站点之下的一层**
 * （cookie 库被整体重建 / 进程接管时被重插），而不是各站各自的响应头。
 *
 * ## 但「同一瞬间」只证明「同一写入者」，不证明「是哪种写入者」
 *
 * 所以每个批次额外报两个**可判定的**字段，而不是替读者下结论：
 *
 * - `reissuedSameRound`：这一批 cookie 里，有没有谁在同一轮拿到了新 `expires_utc`。
 *   有 ⇒ 这一批混进了站点级重签（换票）；没有（`cleanReissue: true`）⇒ 纯重写，不是换票。
 * - `acquires`：同轮 `correlated[].candidates` 里 `deltaMs ≤ 2000` 的进程事件。
 *   它们把「谁在写」钉到具体 pid / 事件类型上（`acquire` = 有人接管 profile）。
 *
 * 2026-11-21T08:24:39.835Z 的实例：7 条 cookie、5 个域名、同一毫秒、无一重签，
 * 且夹在两次 `browser-attach` acquire 之间（08:24:39.202 pid 42249 /
 * 08:24:40.344 pid 42334）。同轮 stepfun 的重签落在 08:36–08:37 的另一批
 * attach 上 ⇒ 一轮里有两个独立触发源，不是一个。
 *
 * @param {Array<object>} rounds
 */
export function bulkRewriteRounds(rounds) {
  const out = [];
  for (const round of rounds) {
    /** @type {Map<string, Map<string, object>>} */
    const groups = new Map();
    for (const change of round.changes || []) {
      if (change.kind !== "rewritten" || !change.to) continue;
      if (!groups.has(change.to)) groups.set(change.to, new Map());
      groups.get(change.to).set(`${change.host}/${change.name}`, change);
    }
    const reissued = new Set(
      (round.changes || [])
        .filter((c) => c.kind === "reissued")
        .map((c) => `${c.host}/${c.name}`),
    );
    for (const [instant, members] of groups) {
      const hosts = [...new Set([...members.values()].map((c) => c.host))];
      if (hosts.length < 2) continue;
      const reissuedSameRound = [...members.keys()].filter((k) => reissued.has(k));

      /** @type {Map<string, object>} 同一事件可能被多条 cookie 引用，按 pid+at 去重 */
      const acquires = new Map();
      for (const corr of round.correlated || []) {
        if (!members.has(`${corr.host}/${corr.name}`)) continue;
        for (const cand of corr.candidates || []) {
          if (cand.deltaMs > 2000) continue;
          acquires.set(`${cand.event}@${cand.at}#${cand.pid}`, cand);
        }
      }

      out.push({
        round: round.round,
        at: round.at,
        instant,
        hosts,
        cookies: [...members.keys()],
        count: members.size,
        reissuedSameRound,
        cleanReissue: reissuedSameRound.length === 0,
        acquires: [...acquires.values()].sort((a, b) => (a.at < b.at ? -1 : 1)),
      });
    }
  }
  return out;
}

/**
 * 汇总分析。
 * @param {Array<object>} [rounds]
 */
export function analyze(rounds = readRounds()) {
  const cookies = classifyCookies(rounds);
  const byShape = {
    A: cookies.filter((c) => c.shape.startsWith("A")),
    B: cookies.filter((c) => c.shape.startsWith("B")),
    C: cookies.filter((c) => c.shape.startsWith("C")),
  };
  const hostsOf = (list) => [...new Set(list.map((c) => c.host))];
  const simultaneous = simultaneousRounds(rounds);

  return {
    rounds: rounds.length,
    from: rounds[0]?.at ?? null,
    to: rounds[rounds.length - 1]?.at ?? null,
    cookies,
    byShape,
    aHosts: hostsOf(byShape.A),
    bHosts: hostsOf(byShape.B),
    cHosts: hostsOf(byShape.C),
    simultaneous,
    bulk: bulkRewriteRounds(rounds),
    // 「跨站同一形态」的可判定含义：A 类（成对重签）覆盖 ≥2 个站点
    sameShapeAcrossSites: hostsOf(byShape.A).length >= 2,
  };
}

const isMain = process.argv[1] && process.argv[1].endsWith("token-watch-shape.mjs");
if (isMain) {
  const r = analyze();
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(r, null, 2));
  } else {
    console.log(`轮次 ${r.rounds}（${r.from} → ${r.to}）\n`);
    console.log(
      "cookie".padEnd(40) + "形态".padEnd(16) + "appear/rewrite/reissue/vanish  persistent",
    );
    for (const c of r.cookies) {
      const k = c.kinds;
      console.log(
        `${c.host}/${c.name}`.padEnd(38) +
          c.shape.padEnd(14) +
          `${k.appeared}/${k.rewritten}/${k.reissued}/${k.vanished}`.padEnd(26) +
          String(c.persistent),
      );
    }
    console.log(`\nA 成对重签：${r.aHosts.length} 个站点 —— ${r.aHosts.join("、") || "（无）"}`);
    console.log(`B 只重写：${r.bHosts.join("、") || "（无）"}`);
    console.log(`C 只出现/消失：${r.cHosts.join("、") || "（无）"}`);
    console.log(`\n同一轮里两个以上 host 一起变：${r.simultaneous.length} 次`);
    for (const s of r.simultaneous) {
      const tag = s.scopeJump ? "  ⚠ 观测范围扩大，appeared 不可信" : "";
      console.log(`  round ${s.round} ${s.at}${tag}`);
      console.log(`    观测 ${s.watchedHosts} 个 host，本轮变动 ${s.hosts.length} 个`);
      if (s.rewrittenHosts.length) console.log(`    重写：${s.rewrittenHosts.join("、")}`);
      if (s.reissuedHosts.length) console.log(`    换票：${s.reissuedHosts.join("、")}`);
      if (s.appearedHosts.length) console.log(`    出现：${s.appearedHosts.join("、")}`);
    }
    console.log(`\n同一瞬间批量重写（同一毫秒、跨 ≥2 host）：${r.bulk.length} 批`);
    for (const b of r.bulk) {
      console.log(`  round ${b.round} ${b.instant} —— ${b.count} 条 / ${b.hosts.length} 个 host`);
      console.log(`    cookie：${b.cookies.join("、")}`);
      console.log(
        b.cleanReissue
          ? "    换票：无 —— 这一批只是重写，没有一条拿到新 expires_utc"
          : `    换票：${b.reissuedSameRound.join("、")} 同轮拿到新 expires_utc`,
      );
      for (const a of b.acquires) {
        console.log(
          `    邻近事件：${a.event} @ ${a.at}（Δ${a.deltaMs}ms, pid ${a.pid}, ${a.purpose}）`,
        );
      }
    }

    const cleanBatches = r.bulk.filter((b) => b.cleanReissue).length;
    console.log(
      `\n结论：认证票券形态跨站${r.sameShapeAcrossSites ? "一致" : "不一致"}（A 类覆盖 ${r.aHosts.length} 个站点）`,
    );
    if (r.bulk.length > 0) {
      console.log(
        `      触发源分两层：站点级重签（A 类，换票）+ 站点之下层的批量重写` +
          `（${r.bulk.length} 批，其中 ${cleanBatches} 批确认「只重写、不换票」）。`,
      );
    }
  }
}
