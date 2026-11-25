/**
 * 交互测试的**跨轮基线对比**判据。
 *
 * ## 为什么单独抽出来
 *
 * 这段逻辑决定「要不要拦一次发布」。埋在 1100 行的浏览器脚本里，它的每一分支都只能
 * 靠真跑一轮 11 分钟来验；抽出来之后跑单测 50ms，能覆盖「新增 / 消失 / 变差 / 变好 /
 * 单页作用域 / 无基线」六种情形。
 *
 * ## 判据只有两件事
 *
 * **元素键**（`state｜元素名`）与**四态等级**：
 *
 * | 等级 | 含义 | 排序 |
 * |---|---|---|
 * | `ok` | 有预期中的可观察副作用 | 0 |
 * | `warn` | 有反应但值得人看一眼（幂等、禁用、只改了样式） | 1 |
 * | `blind` | **没有任何可观察信号**（既证明不了工作，也证明不了坏） | 2 |
 * | `gap` | **有明确的负面证据**（抛错、该出现的没出现） | 3 |
 *
 * `blind` 排在 `warn` 之后是刻意的：「有反应但可疑」比「完全没有信号」信息量大。
 *
 * ## ⚠️ 元素键的已知代价
 *
 * 元素名取 `id → data-testid → label → 文本 → 选择器` 的第一个。所以：
 * - 改了选择器路径、改了文案、改了按钮 id ⇒ 会显示成「消失 + 新增」；
 * - 这不是 bug，而是「需要人看一眼」的诚实表达：结构变了就该有人确认，
 *   不该静默算作历史记录。
 *
 * 确认无误后跑 `--update-baseline` 收编。
 */

/** 四态等级：越大越该被看见。 */
export const VERDICT_RANK = { ok: 0, warn: 1, blind: 2, gap: 3 };

/**
 * 元素键：状态 + 元素名。
 * @param {{state: string, el: string}} r
 */
export const itemKey = (r) => `${r.state}｜${r.el}`;

/**
 * 与基线比对。
 *
 * @param {{at?: string, items: Array<{state: string, el: string, verdict: string}>} | null} baseline
 * @param {Array<{state: string, el: string, verdict: string}>} current 本轮结果
 * @param {Set<string>} runStates 本轮实际跑过的状态 —— 单页跑时只比这一页，
 *   否则其余状态会全部显示成「消失」（一次单页跑就把基线读成 1/4）
 * @returns {null | {
 *   baseline_at: string|null, compared_states: string[],
 *   added: Array<object>, gone: Array<object>,
 *   worse: Array<object>, better: Array<object>,
 *   added_not_ok: Array<object>,
 * }}
 *   没有基线时返回 `null` —— **不返回「全绿」**：没基线不等于没变差。
 *   空 `items` 也算没有基线：一份零条记录的基线证明不了任何东西，
 *   拿它放行等于「默认没变差」。
 */
export function diffBaseline(baseline, current, runStates) {
  if (!baseline || !Array.isArray(baseline.items) || baseline.items.length === 0) return null;

  const prevItems = baseline.items.filter((r) => runStates.has(r.state));
  const prevMap = new Map(prevItems.map((r) => [itemKey(r), r.verdict]));
  const curItems = current.map((r) => ({ state: r.state, el: r.el, verdict: r.verdict }));
  const curMap = new Map(curItems.map((r) => [itemKey(r), r.verdict]));

  const added = curItems.filter((r) => !prevMap.has(itemKey(r)));
  const gone = prevItems.filter((r) => !curMap.has(itemKey(r)));

  const worse = [];
  const better = [];
  for (const r of curItems) {
    const was = prevMap.get(itemKey(r));
    if (was === undefined) continue;
    const from = VERDICT_RANK[was];
    const to = VERDICT_RANK[r.verdict];
    // 未知等级（拼错 / 旧版多一态）既不吞掉也不硬判：按「变了」处理，让它被人看见
    if (from === undefined || to === undefined) {
      (to === undefined ? worse : better).push({ ...r, was });
      continue;
    }
    if (to > from) worse.push({ ...r, was });
    else if (to < from) better.push({ ...r, was });
  }

  return {
    baseline_at: baseline.at || null,
    compared_states: [...runStates],
    added,
    gone,
    worse,
    better,
    // 新增元素里非 ok 的：新功能一上来就没信号 / 就坏，必须人判读
    added_not_ok: added.filter((r) => r.verdict !== "ok"),
  };
}

/**
 * 门禁判据：只判「相对基线有没有变差」，**不判绝对结论**。
 *
 * 为什么不判绝对：绝对结论里必然有 `blind`（幂等按钮就长这样）。把它当红会让门禁
 * 永远是红的，然后所有人学会忽略它 —— 那比没有门禁更糟。
 *
 * @param {ReturnType<typeof diffBaseline>} diff
 * @returns {string[]} 违规说明；空数组 = 通过
 */
export function gateViolations(diff) {
  if (!diff) return ["没有基线可比（先跑一轮 --update-baseline）"];
  const out = [];
  if (diff.worse.length) out.push(`${diff.worse.length} 项变差`);
  // 「消失」也要拦，但要给出最可能的原因：选择器/文案改名比真删控件常见得多
  if (diff.gone.length) out.push(`${diff.gone.length} 项从基线里消失（选择器或文案改了？）`);
  if (diff.added_not_ok.length) out.push(`${diff.added_not_ok.length} 个新增元素一上来就不是 ok`);
  return out;
}

/* ───────── 收编审批痕迹 ─────────
 *
 * ## 要解决的问题
 *
 * `--gate` 判「有没有变差」，但**变差也可以被收编**：跑一次 `--update-baseline`
 * 就把新的（更差的）现状变成「新的正常」。没有痕迹的话，下一个人打开
 * `baseline.json` 只能看到一堆 `blind`，既不知道是谁接受的，也不知道为什么。
 *
 * 这类「放宽」在仓库里已有对应纪律（G7 write-gate / 「放宽判定必须同 commit 附带理由」），
 * 这里照同一条：**把更差的现状写成新基线，必须留下理由与执行人**。
 *
 * ## 规则（不是「建议」，是硬约束）
 *
 * 下列任一情况出现时，收编**必须**带 `--reason`（≥ {@link MIN_REASON_LENGTH} 字）：
 *
 * - `worse`：有元素等级下降 —— 把回退当新常态，最需要解释；
 * - `added_not_ok`：新控件一上来就不是 ok —— 可能是新功能的已知缺陷被「顺手」接受；
 * - `gone`：有元素从基线消失 —— 可能只是改了选择器，也可能是控件被删/漏渲染。
 *
 * 只是把全 ok 的现状同步进去（没有上述三种情况）时不强制理由：
 * 那种收编没有放宽任何东西，逼人写「无变化」只会训练出敷衍的两字占位。
 */

/** 理由的最短长度。太短的理由等于没写（"fix" / "ok" / "更新" 都过不了）。 */
export const MIN_REASON_LENGTH = 8;

/** 基线里保留多少条收编历史。留太多没人看，留太少查不到上一任。 */
export const BASELINE_HISTORY_LIMIT = 20;

/**
 * 本次收编会不会「放宽」什么。
 * @param {ReturnType<typeof diffBaseline>} diff
 * @returns {string[]} 需要理由的原因（空数组 = 纯同步，不需要理由）
 */
export function relaxationReasons(diff) {
  if (!diff) return [];
  const out = [];
  if (diff.worse.length) out.push(`${diff.worse.length} 项变差`);
  if (diff.added_not_ok.length) out.push(`${diff.added_not_ok.length} 个新增元素非 ok`);
  if (diff.gone.length) out.push(`${diff.gone.length} 项从基线消失`);
  return out;
}

/**
 * 生成待写入的基线对象。**不改磁盘**，只做判定 + 组装（好测）。
 *
 * @param {object} args
 * @param {Array<{state: string, el: string, verdict: string}>} args.current 本轮结果（已剔除事件型记录）
 * @param {{at?: string, items?: Array<object>, meta?: object} | null} args.previous 旧基线
 * @param {ReturnType<typeof diffBaseline>} args.diff
 * @param {{reason?: string, by?: string, gitHead?: string|null, pageArg?: string|null, runStates: Set<string>}} args.request
 * @returns {{ok: true, baseline: object, needsReason: string[]} | {ok: false, error: string, needsReason: string[]}}
 */
export function planBaselineUpdate({ current, previous, diff, request }) {
  const needsReason = relaxationReasons(diff);
  const reason = String(request.reason ?? "").trim();

  if (needsReason.length && reason.length < MIN_REASON_LENGTH) {
    return {
      ok: false,
      needsReason,
      error:
        `本次收编会放宽现状（${needsReason.join(" · ")}），必须带 --reason="<至少 ${MIN_REASON_LENGTH} 字>"。\n` +
        `  理由会被写进 baseline.json 的 meta，供下一个人判断这些降级为什么可以接受。`,
    };
  }

  // 只替换本次跑过的状态，其余沿用旧基线 —— 否则单页跑一次就把基线清成 1/4
  const keptPrev = (previous?.items || []).filter((r) => !request.runStates.has(r.state));
  const items = [...keptPrev, ...current];

  // 本轮接受的「非 ok」全量快照：这是「谁在什么时候接受了这些」的答案
  const acceptedNonOk = current
    .filter((r) => r.verdict !== "ok")
    .map((r) => ({ state: r.state, el: r.el, verdict: r.verdict }))
    .sort((a, b) => `${a.state}${a.el}`.localeCompare(`${b.state}${b.el}`));

  const entry = {
    at: new Date().toISOString(),
    by: request.by || "unknown",
    git_head: request.gitHead || null,
    pageArg: request.pageArg || null,
    states: [...request.runStates].sort(),
    reason: reason || "（同步：本轮无变差、无新增非 ok、无消失）",
    // 便于事后追「这次收编把什么变小了」
    diff: {
      added: diff?.added.length ?? 0,
      gone: diff?.gone.length ?? 0,
      worse: diff?.worse.length ?? 0,
      better: diff?.better.length ?? 0,
    },
    non_ok_total: acceptedNonOk.length,
  };

  const prevHistory = Array.isArray(previous?.meta?.history) ? previous.meta.history : [];
  const history = [entry, ...prevHistory].slice(0, BASELINE_HISTORY_LIMIT);

  return {
    ok: true,
    needsReason,
    baseline: {
      at: entry.at,
      pageArg: entry.pageArg,
      items,
      meta: {
        // 顶层只留最近一次，避免读的人要翻数组才知道「当前这次是谁收的」。
        // at 必须在这里也留一份：describeBaselineMeta 只拿得到 meta，
        // 少了它就会打印「收编于 ?」—— 一个说不出时间的审批记录等于没有记录。
        at: entry.at,
        by: entry.by,
        reason: entry.reason,
        git_head: entry.git_head,
        accepted_non_ok: acceptedNonOk,
        history,
      },
    },
  };
}

/**
 * 把 meta 讲成人话，供 `--gate` / 收编后打印。
 *
 * 为什么要打印：审批痕迹写进 JSON 但没人看，等于没写。门禁每次跑都把它说一遍，
 * 才是「这些 blind 是被谁接受的」真正有答案的地方。
 *
 * @param {{by?: string, reason?: string, git_head?: string|null, accepted_non_ok?: Array<object>, history?: Array<object>} | null|undefined} meta
 * @param {{historyLimit?: number}} [opts]
 * @returns {string[]}
 */
export function describeBaselineMeta(meta, opts = {}) {
  if (!meta || typeof meta !== "object" || !meta.by) {
    return ["[baseline] ⚠️ 这份基线没有审批记录（旧格式）—— 无法回答「这些 non-ok 是被谁接受的」，建议收编一次补齐。"];
  }
  const out = [];
  out.push(`[baseline] 收编于 ${meta.at || "?"} by ${meta.by}${meta.git_head ? `（${meta.git_head}）` : ""}`);
  out.push(`[baseline] 理由：${meta.reason || "（未填写）"}`);

  const nonOk = Array.isArray(meta.accepted_non_ok) ? meta.accepted_non_ok : [];
  if (nonOk.length) {
    const byVerdict = {};
    for (const r of nonOk) byVerdict[r.verdict] = (byVerdict[r.verdict] || 0) + 1;
    const parts = Object.entries(byVerdict)
      .map(([v, n]) => `${v} ${n}`)
      .join(" · ");
    out.push(`[baseline] 本轮接受的非 ok：${nonOk.length} 条（${parts}）`);
    for (const r of nonOk.slice(0, 5)) out.push(`   · ${r.state} :: ${r.el} — ${r.verdict}`);
    if (nonOk.length > 5) out.push(`   · …另有 ${nonOk.length - 5} 条，见 baseline.json 的 meta.accepted_non_ok`);
  } else {
    out.push("[baseline] 本轮接受的非 ok：0 条");
  }

  const history = Array.isArray(meta.history) ? meta.history : [];
  const limit = opts.historyLimit ?? 3;
  if (history.length > 1) {
    out.push(`[baseline] 上手记录（最近 ${Math.min(limit, history.length - 1)} 条，共 ${history.length} 条）：`);
    for (const h of history.slice(1, 1 + limit)) {
      const d = h.diff || {};
      out.push(
        `   ${h.at} ${h.by}${h.git_head ? `@${h.git_head}` : ""} — 新增${d.added ?? "?"}/消失${d.gone ?? "?"}/变差${d.worse ?? "?"}：${h.reason || "（未填）"}`,
      );
    }
  }
  return out;
}
