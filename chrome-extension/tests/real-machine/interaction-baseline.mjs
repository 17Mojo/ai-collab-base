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
