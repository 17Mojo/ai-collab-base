/**
 * Prompt Pack - 执行历史
 *
 * ## 为什么要有这个文件
 *
 * 2026-11-24 的 Pack 链路验收（见
 * `collaboration/results/real-machine-runs/PACK-CHAIN-ACCEPTANCE-2026-11-24.md` §9）
 * 留了一条真实功能缺口：**多次执行的产出不留档**。
 *
 * popup 里 `lastOutputs` 只有一份，第二次执行就覆盖第一次（这是对的 ——
 * 走查 T9 专门断言「不残留上一轮字段」，否则旧产出会冒充本轮）。
 * 但用户跑了三次、想把三次的产出都留住，只能每次都手动点「导出」；
 * 中间漏一次，那次执行就等于没发生过。
 *
 * ## 为什么记账点在后台，不在 popup
 *
 * 1. popup 一关就没了。`lastOutputs` 活在 popup 页面的内存里，
 *    用户点开 popup 跑一次、关掉、两小时后再看 —— 已经拿不到了。
 * 2. **执行**这个动作的唯一入口是后台的 `EXECUTE_PACK` 分支。
 *    只有在那里能同时拿到 `packId` / `input` / `result` 三样东西，
 *    popup 拿到的是被裁剪过的回执（它的判据是「怎么显示」，不是「发生过什么」）。
 *
 * ## 三条设计底线
 *
 * 1. **失败也记。** 只记成功的话，历史面板会显示「从没失败过」——
 *    而排查问题时最需要恰恰是失败那一条（错误信息 + 是哪一步炸的）。
 *    「只记好事」的账本比没有账本更误导。
 * 2. **有上限，且上限可验证。** `chrome.storage.local` 有配额；
 *    无限追加迟早撑爆。上限 20 条、单条 32KB ⇒ 最坏 640KB 封顶。
 *    淘汰必须能被测出来（「存进去了」不等于「老的被丢掉了」）。
 * 3. **不自动清。** 清历史是不可撤销的，交给用户两次点击（同 N131 的清理入口）。
 *
 * @file
 */

/** storage.local 里的键名（与 `packs` 平级，互不干扰）。 */
export const RUN_HISTORY_KEY = "runHistory";

/** 最多保留多少条执行记录。 */
export const MAX_RUN_HISTORY = 20;

/**
 * 单条记录的大小硬上限（字节，UTF-8）。
 *
 * 这一刀只在**单条**荒唐地大时才落（整页 DOM 回执、几十万字的一次性输出）。
 * 普通的「产出有点长」由下面的总量预算管，不靠这条。
 *
 * 255KB 的由来：`chrome.storage.local` 单条 item 没有单独限制，但一次
 * `set` 的总量要走序列化；单条留 256KB 能给「一次超长 AI 回复」完整留档，
 * 又不至于让一条记录独占预算的八分之一以上。
 */
export const MAX_RUN_RECORD_BYTES = 256 * 1024;

/**
 * 整个历史的总量预算（字节，UTF-8）。
 *
 * ## 为什么从「单条 32KB」改成「总量 2MB」（2026-11-24 同日返工）
 *
 * 第一版是「每条 32KB 硬截断」。问题在**判据的对象选错了**：
 *
 *   - 它按「单条」量，而约束其实是**总量**（`chrome.storage.local` 默认配额 10MB）。
 *     20 条 × 32KB = 640KB，离配额还有十几倍余量 —— 也就是说绝大多数情况下
 *     这个上限**根本没在保护任何东西**，它只是在**丢数据**。
 *   - 更糟的是丢法：一次超长回复（比如 60KB 的正文）会被整条扔掉产出，
 *     而历史里另外 19 条可能各只有 1KB。用户最想看的那一条，恰好是唯一被砍的。
 *
 * ⇒ 现在：单条留 256KB 硬上限（只为挡荒唐值），**总量**用 2MB 预算，
 *   超预算时**从最老的开始**把产出换成摘要，**最新那条永远优先保留完整**。
 *   这才是「归档」该有的语义：刚跑完的那次最有用，越老越可以只剩元信息。
 *
 * 2MB 的由来：留 8MB 给 Pack 自身与其它键（配额 10MB），而 2MB 足够装下
 * 「最近的几次完整产出 + 更早的元信息」这种真实使用形态。
 */
export const MAX_RUN_TOTAL_BYTES = 2 * 1024 * 1024;


/**
 * UTF-8 字节长度（`String.length` 是 UTF-16 码元数，中文会算少一半）。
 *
 * @param {string} text
 * @returns {number}
 */
function byteLength(text) {
  try {
    return new TextEncoder().encode(String(text)).length;
  } catch {
    // TextEncoder 不存在时（不该发生）退回码元数：偏小但有界，不会抛
    return String(text).length;
  }
}

/**
 * 生成 run_id：`run-<UTC 紧凑时间>-<4 位随机>`。
 *
 * 为什么不用 `crypto.randomUUID()`：它在 SW 与 Node 里都有，
 * 但 8-4-4-4-12 的长度塞进设置页的一行列表太长，读起来全是噪声。
 * 这里要的是「能在列表里区分两条」而不是全局唯一。
 *
 * @param {string} iso - 起始时间（ISO 8601）
 * @returns {string}
 */
function makeRunId(iso) {
  const d = iso ? new Date(iso) : new Date();
  const valid = !Number.isNaN(d.getTime());
  const t = valid ? d : new Date();
  const pad = (n, w = 2) => String(n).padStart(w, "0");
  const stamp =
    `${t.getUTCFullYear()}${pad(t.getUTCMonth() + 1)}${pad(t.getUTCDate())}` +
    `T${pad(t.getUTCHours())}${pad(t.getUTCMinutes())}${pad(t.getUTCSeconds())}Z`;
  const suffix = Math.floor(Math.random() * 0xffff)
    .toString(16)
    .padStart(4, "0");
  return `run-${stamp}-${suffix}`;
}

/**
 * 造一条执行记录。
 *
 * 字段是**刻意扁平**的：设置页要把它们直接铺成一行文字
 * （「知识问答 · 成功 · 3 步 · 1.2s · 11-24 17:15」），嵌太深就得为渲染再写一层解包。
 *
 * @param {object} payload
 * @param {string} [payload.runId] - 不传则自动生成（测试里传固定值）
 * @param {string} payload.packId - 哪个 Pack
 * @param {string} [payload.packName] - Pack 显示名（取不到就留空，列表回退到 id）
 * @param {'success'|'failed'} [payload.status] - 非 "failed" 一律归为 success
 * @param {string} [payload.startedAt] - 开始时间（ISO）；缺省用 finishedAt
 * @param {string} [payload.finishedAt] - 结束时间（ISO）；缺省用当前时间
 * @param {number|null} [payload.stepCount] - 实际跑了几步（失败的 Pack 只跑到出错那一步）
 * @param {number|null} [payload.stepsPlanned] - Pack 一共有几步
 * @param {object|null} [payload.outputs] - 产出字段（即 result.output）
 * @param {string} [payload.error] - 失败原因（成功时为空串）
 * @returns {object} 记录
 */
export function buildRunRecord({
  runId,
  packId,
  packName = "",
  status = "success",
  startedAt,
  finishedAt,
  stepCount = null,
  stepsPlanned = null,
  outputs = null,
  error = "",
} = {}) {
  const end = finishedAt || new Date().toISOString();
  const start = startedAt || end;
  const startMs = new Date(start).getTime();
  const endMs = new Date(end).getTime();
  const duration = Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs
    ? endMs - startMs
    : null;

  return {
    run_id: runId || makeRunId(start),
    pack_id: packId || "",
    pack_name: packName || "",
    // 只认 "failed"，其余（含 undefined / "running" / 拼错的值）都算成功：
    // 执行器已经把失败**收进结果**里了（status: "failed"），
    // 这里再宽松也不会有「失败被记成成功」—— 调用方传的就是那个 status。
    status: status === "failed" ? "failed" : "success",
    started_at: start,
    finished_at: end,
    duration_ms: duration,
    step_count: Number.isInteger(stepCount) ? stepCount : null,
    // ★ 为什么要两个步数字段（2026-11-24 补）：
    //
    // `step_count` 在**成功**时等于 Pack 的总步数，在**失败**时等于「跑到出错那一步为止」。
    // 同一个字段两种含义，用户就分辨不出「Pack 只有 3 步」和「8 步里停在第 3 步」——
    // 而这两件事的下一步动作完全相反（前者是配置问题，后者是站点问题）。
    // ⇒ 记下总步数，让渲染层能写成「3/8 步」。成功时两个值相等，不额外吵人。
    steps_planned: Number.isInteger(stepsPlanned) ? stepsPlanned : null,
    error: error || "",
    outputs: outputs && typeof outputs === "object" ? outputs : null,
    outputs_truncated: false,
    outputs_bytes: 0,
  };
}

/**
 * 把超限的记录压到上限以内。
 *
 * ## 为什么截 `outputs` 而不是丢整条记录
 *
 * 元信息（哪个 Pack、什么时候、成没成、多久、几步）便宜且常用；
 * 产出文本贵且偶尔才回看。丢了整条等于「这次执行从未发生过」——
 * 那比「产出没存下」更糟：用户会以为扩展漏记了。
 * 所以顺序是：先扔产出（留摘要说明扔了多少字节），实在还超再截错误文本。
 *
 * @param {object} record - buildRunRecord 的产物
 * @param {number} [maxBytes] - 上限
 * @returns {{record: object, truncated: boolean, bytes: number}} 压缩后的记录与原大小
 */
export function capRecordSize(record, maxBytes = MAX_RUN_RECORD_BYTES) {
  const raw = JSON.stringify(record);
  const size = byteLength(raw);
  if (size <= maxBytes) return { record, truncated: false, bytes: size };

  // 第一刀：扔掉产出，换成一句能读的说明
  const slim = {
    ...record,
    outputs: null,
    outputs_truncated: true,
    outputs_bytes: record.outputs == null ? 0 : byteLength(JSON.stringify(record.outputs)),
  };

  // 第二刀：错误文本也可能是几 MB 的整页 DOM（某些平台的报错回执就是这样）
  if (byteLength(JSON.stringify(slim)) > maxBytes) {
    slim.error = String(slim.error || "").slice(0, 2000);
  }

  return { record: slim, truncated: true, bytes: size };
}

/**
 * 整个历史序列化后的总字节数。
 *
 * 为什么不用「各条 byteLength 相加」的近似：真实约束是 `chrome.storage.local`
 * 要序列化**整个数组**，而数组本身有括号与逗号。差几十字节不影响判断，
 * 但既然要断言「≤ 预算」，就按真实形态量。
 *
 * @param {object[]} history
 * @returns {number}
 */
export function historyBytes(history) {
  if (!Array.isArray(history) || history.length === 0) return byteLength("[]");
  return byteLength(JSON.stringify(history));
}

/**
 * 总预算超了就从**最老的**开始把产出换成摘要。
 *
 * ## 三条顺序规则
 *
 * 1. **从末尾往前**（末尾 = 最老）。刚跑完那次最有用，越老越可以只剩元信息。
 * 2. **`history[0]` 最后才动**。只有在「其它所有条都瘦完了还不够」时才会轮到它 ——
 *    在本仓的常量下（20 条 × 单条 ≤ 256KB = 5MB vs 预算 2MB）实际不会发生，
 *    但把它写成显式顺序而不是「碰巧不会」，以后再调常量也不会悄悄改变语义。
 * 3. **已经瘦过的不重复计数**（`outputs == null` 就跳过），否则 `outputs_bytes`
 *    会被写成 0，把「原来多大」这条唯一的证据弄丢。
 *
 * @param {object[]} history - 新的在前
 * @param {number} [budget] - 总字节预算
 * @returns {{history: object[], slimmed: string[], bytes: number}} slimmed 是被瘦身的 run_id（顺序=被瘦身顺序）
 */
export function enforceBudget(history, budget = MAX_RUN_TOTAL_BYTES) {
  const list = Array.isArray(history) ? history.slice() : [];
  const lim = Number.isFinite(budget) && budget > 0 ? budget : MAX_RUN_TOTAL_BYTES;
  let total = historyBytes(list);
  if (total <= lim) return { history: list, slimmed: [], bytes: total };

  const slimmed = [];
  const order = [];
  for (let i = list.length - 1; i >= 1; i -= 1) order.push(i);
  order.push(0); // 最新那条最后才动

  for (const i of order) {
    if (total <= lim) break;
    const rec = list[i];
    if (!rec || rec.outputs == null) continue;
    const saved = byteLength(JSON.stringify(rec.outputs));
    list[i] = {
      ...rec,
      outputs: null,
      outputs_truncated: true,
      outputs_bytes: saved,
    };
    slimmed.push(rec.run_id);
    total = historyBytes(list);
  }

  return { history: list, slimmed, bytes: total };
}

/**
 * 把新记录放到最前面，并按上限淘汰最老的。
 *
 * 顺序是**新的在前**（`history[0]` 是最近一次）：设置页从上往下读，
 * 用户想看的永远是「刚才那次」，不该让他滚到底。
 *
 * @param {object[]} history - 现有记录（可能来自旧版本，形状不保证）
 * @param {object} record - 新记录
 * @param {number} [limit] - 上限
 * @returns {{history: object[], dropped: object[]}} 新列表与被淘汰的记录
 */
export function appendRunRecord(history, record, limit = MAX_RUN_HISTORY) {
  const safeLimit = Number.isInteger(limit) && limit > 0 ? limit : MAX_RUN_HISTORY;
  // 上一版可能留下形状不对的条目（没有 run_id）——它们既不能导出也不可点，
  // 留着只会让「第 N 条」对不上号，直接在这里滤掉
  const list = Array.isArray(history) ? history.filter((r) => r && r.run_id) : [];
  const next = [record, ...list];
  const dropped = next.splice(safeLimit);
  return { history: next, dropped };
}

/**
 * 从 storage 读历史（读不到 / 形状不对一律当空）。
 *
 * @returns {Promise<object[]>}
 */
export async function readRunHistory() {
  const result = await chrome.storage.local.get(RUN_HISTORY_KEY);
  const list = result?.[RUN_HISTORY_KEY];
  return Array.isArray(list) ? list.filter((r) => r && r.run_id) : [];
}

/**
 * 记一次执行（读 → 造 → 压 → 追加 → 写）。
 *
 * @param {object} payload - 同 buildRunRecord
 * @returns {Promise<{record: object|null, kept: number, dropped: object[], truncated: boolean, error: string}>}
 *   `error` 非空表示**记账失败**（storage 写不进去），但调用方不该因此改变
 *   对本次执行的判断 —— 执行成功就是成功，记不下来是另一件事。
 */
export async function recordRun(payload) {
  try {
    const record = buildRunRecord(payload);
    const capped = capRecordSize(record);
    const history = await readRunHistory();
    const { history: appended, dropped } = appendRunRecord(history, capped.record);
    // 单条硬上限只管「荒唐值」；总量靠预算，顺序是「越老越先瘦」
    const budgeted = enforceBudget(appended);
    await chrome.storage.local.set({ [RUN_HISTORY_KEY]: budgeted.history });
    return {
      record: budgeted.history[0] || null,
      kept: budgeted.history.length,
      dropped,
      truncated: capped.truncated,
      slimmed: budgeted.slimmed,
      bytes: budgeted.bytes,
      error: "",
    };
  } catch (error) {
    return {
      record: null,
      kept: 0,
      dropped: [],
      truncated: false,
      slimmed: [],
      bytes: 0,
      error: error.message,
    };
  }
}

/**
 * 清空历史。
 *
 * 不自动清的理由同 N131：删数据即使删的是自己的旧记录，也不该静默发生。
 *
 * @returns {Promise<{cleared: number}>} 清掉了几条
 */
export async function clearRunHistory() {
  const history = await readRunHistory();
  await chrome.storage.local.set({ [RUN_HISTORY_KEY]: [] });
  return { cleared: history.length };
}
