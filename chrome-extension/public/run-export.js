/**
 * 导出 JSON 的**唯一**形状与文件名规则（设置页 + Service Worker 共用）
 *
 * ## 为什么这个文件存在
 *
 * 2026-12-22 之前，「导出上次结果」只有两个入口：
 *   - 弹窗里的「导出 JSON」（`public/popup.js`，经典脚本，无法 import）
 *   - 设置页「执行历史」的逐条 / 全部导出（`public/settings.js`，ESM）
 *
 * 外部试用者的反馈是「导出入口要赶在关弹窗前点，弹窗一关就得去设置页的
 * 执行历史里找」。要补一个「弹窗关掉之后也能导出」的入口（扩展图标右键菜单），
 * 就需要第三份消费者 —— 而**第三份形状**意味着三种文件可能对不上。
 *
 * ⇒ 把「产出字段在顶层 + `_meta` 放元信息」这份契约抽到这里，
 *   设置页与 Service Worker 引用同一份源文件（同 `settings-shared.js` 的做法：
 *   放在 `public/`，页面运行时 import、Service Worker 构建期 import）。
 *
 * ## 与弹窗那份的关系
 *
 * 弹窗那份**仍然自己拼 `_meta`**（`public/popup.js` 是经典脚本，改成 ESM 会动到
 * `tests/extension-wiring.test.mjs` 里 40 条用例的加载方式）。两边的字段名是
 * **同一个契约**：顶层永远是「产出字段 → 文本」的平表，元信息永远在 `_meta`
 * （产出字段恰好叫 `_meta` 时退让到 `__meta__`）。
 * 本模块这一份比弹窗那份多几个字段（`run_id` / `status` / `error` /
 * `duration_ms` / `steps_planned` / `outputs_truncated`）—— 历史条目自己知道
 * 怎么结束的，这些信息值得带上，而多带字段不会打断既有读法。
 *
 * @file
 */

/** 把 ISO 时间变成 `20261124-1715`（文件名用，本地时区，与 popup 同一规则）。 */
export function stampForFilename(iso) {
  const d = iso ? new Date(iso) : new Date();
  const safe = Number.isNaN(d.getTime()) ? new Date() : d;
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${safe.getFullYear()}${pad(safe.getMonth() + 1)}${pad(safe.getDate())}` +
    `-${pad(safe.getHours())}${pad(safe.getMinutes())}`
  );
}

/**
 * 一条历史记录的导出内容 —— 与 popup「导出产出」同形状。
 *
 * 顶层保持「字段 → 文本」的平表（既有读法不破），元信息放在 `_meta`；
 * 产出字段里恰好有 `_meta` 时退让到 `__meta__`（同一个约定）。
 *
 * 产出为 null（被尺寸上限截掉）时**仍然导出**一个只有 `_meta` 的文件：
 * 「这次跑过、失败了、原因是 X」这件事本身就值得留，比什么都没有强。
 *
 * @param {object} record
 * @returns {object} 可直接 JSON.stringify 的对象
 */
export function buildRunExport(record) {
  const outputs = record?.outputs && typeof record.outputs === 'object' ? record.outputs : {};
  const meta = {
    schema_version: 1,
    source: 'prompt-pack-extension',
    pack_id: record?.pack_id || '',
    pack_name: record?.pack_name || '',
    executed_at: record?.started_at || '',
    finished_at: record?.finished_at || '',
    step_count: Number.isInteger(record?.step_count) ? record.step_count : null,
    // 导出里也带上总步数：拿到 JSON 的人比看面板的人更需要「3/8」这个信息
    // ——他要靠它判断这次是「Pack 只有 3 步」还是「8 步停在第 3 步」。
    steps_planned: Number.isInteger(record?.steps_planned) ? record.steps_planned : null,
    // 与弹窗那份的差别只有这几条：历史条目自己知道自己是怎么结束的
    run_id: record?.run_id || '',
    status: record?.status === 'failed' ? 'failed' : 'success',
    error: record?.error || '',
    duration_ms: Number.isFinite(record?.duration_ms) ? record.duration_ms : null,
    outputs_truncated: record?.outputs_truncated === true,
    exported_at: new Date().toISOString(),
  };
  const metaKey = Object.prototype.hasOwnProperty.call(outputs, '_meta') ? '__meta__' : '_meta';
  return { ...outputs, [metaKey]: meta };
}

/** 导出文件名（与 popup 同一规则，下载目录里一眼能对上）。 */
export function historyFileName(record) {
  const safeId = String(record?.pack_id || 'pack').replace(/[^\w.-]+/g, '-');
  return `pack-output-${safeId}-${stampForFilename(record?.started_at)}.json`;
}

/**
 * 一次性导出**全部**历史的打包内容。
 *
 * ## 为什么不是「每条形如单条导出，只是塞进一个数组」
 *
 * 正是这样 —— `runs` 里每一条都是 `buildRunExport()` 的产物，和单条导出
 * **逐字段同形状**（产出在顶层 + `_meta`）。这样读者只需要会解析一种文件格式：
 * 拿到的单个文件能读，拿到的打包文件里每一项也能用同一段代码读。
 * 换成 `{ meta, outputs }` 那种「更规整」的嵌套，等于逼外部脚本写两条解析路径。
 *
 * ## `summary` 是给「不想读 20 条」的人准备的
 *
 * 尤其是 `truncated_count`：产出被瘦身（太老或太大）的条数。不写出来的话，
 * 用户拿到一个 20 条的包、打开发现有几条产出是空的，只会以为「扩展记丢了」。
 *
 * @param {object[]} history - 新的在前
 * @returns {object}
 */
export function buildHistoryBundle(history) {
  const list = Array.isArray(history) ? history : [];
  return {
    schema_version: 1,
    source: 'prompt-pack-extension',
    exported_at: new Date().toISOString(),
    summary: {
      count: list.length,
      // 「产出没了」的条数。单条导出里每条的 _meta 也有这个标记，
      // 但打包时先在头上说一遍 —— 免得打开文件才发现
      truncated_count: list.filter((r) => r?.outputs_truncated === true).length,
      failed_count: list.filter((r) => r?.status === 'failed').length,
      newest_at: list[0]?.started_at || '',
      oldest_at: list[list.length - 1]?.started_at || '',
    },
    runs: list.map((r) => buildRunExport(r)),
  };
}

/** 打包文件名：`pack-history-<条数>runs-<yyyymmdd-hhmm>.json`。 */
export function historyBundleFileName(history) {
  const n = Array.isArray(history) ? history.length : 0;
  return `pack-history-${n}runs-${stampForFilename(new Date().toISOString())}.json`;
}
