/**
 * Prompt Pack - Settings Script
 * 设置页面逻辑，使用 chrome.storage.sync API
 *
 * 平台清单与数值区间来自 `settings-shared.js`（与 Service Worker 同一份源文件）。
 * 这里不再自己写一份「9 个平台」——那份旧清单漏了 deepseek，导致设置里
 * 根本没有 DeepSeek 开关（N92）。
 */

import {
  DEFAULT_PLATFORM_FLAGS,
  EXECUTION_LIMITS,
  PLATFORM_TOGGLES,
  clampInt,
  validateExecutionInput,
} from "./settings-shared.js";

// 默认设置（新装或配置损坏时的兜底）
const DEFAULT_SETTINGS = {
  platforms: { ...DEFAULT_PLATFORM_FLAGS },
  execution: {
    timeout: 60,
    retries: 3,
    retryDelay: 1000
  }
};

const FIELD_IDS = { timeout: 'timeout', retries: 'retries', retryDelay: 'retry-delay' };

/** 平台 checkbox 的 DOM 元素（id 约定：`platform-<platformId>`）。 */
const platformInput = (id) => document.getElementById(`platform-${id}`);

/**
 * 按统一源清单的 settings 视图显示平台开关。
 *
 * 删除一个源只从清单移除、保留档案；因此这里隐藏的是**用户视图**，
 * 不是删 `PLATFORM_TOGGLES`，也不是删设置值 —— 重新新增同一源时，
 * 原来的 enabled 状态要能原样回来。后台回执不可用时保持首屏静态结构，
 * 不让门禁用的离线页面突然变空。
 */
async function applySourceVisibility() {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'SOURCE_LIST' });
    const visibleIds = res?.result?.views?.settings;
    if (!res?.success || !Array.isArray(visibleIds)) return;
    const visible = new Set(visibleIds.map((s) => s.id));
    for (const { id } of PLATFORM_TOGGLES) {
      const row = platformInput(id)?.closest('.setting-item');
      if (row) row.hidden = !visible.has(id);
    }
  } catch (error) {
    console.warn('读取源清单可见性失败，保留默认平台开关:', error);
  }
}

// ─────────────────────────────────────────────────────────────────────
// I-04：未保存改动提示
//
// 这一页真正落盘只发生在 `#save-btn` → saveSettings()。此前切换开关后直接
// 关页的人会以为已经生效 —— 不是数据丢失（底部有「保存设置」按钮），而是
// 状态不可见。这里给一个轻量提示：任何会影响保存结果的操作都标脏，直到
// 「保存成功」或「重新加载」才清除。校验失败 / 保存失败时保持脏 —— 改动
// 还在表单里，提示不能消失，否则等于告诉用户「没事了」。
// ─────────────────────────────────────────────────────────────────────

/** 当前是否有未保存改动（供测试与后续 beforeunload 之类的钩子读）。 */
let settingsDirty = false;

function setSettingsDirty(dirty) {
  settingsDirty = dirty;
  const hint = document.getElementById('dirty-hint');
  if (hint) hint.hidden = !dirty;
}

/**
 * 加载设置
 */
async function loadSettings() {
  try {
    const result = await chrome.storage.sync.get('promptPackSettings');
    const settings = result.promptPackSettings || DEFAULT_SETTINGS;
    const platforms = settings.platforms || {};

    // 平台设置：未登记的键按「开」处理，与后台的 fail-open 一致
    for (const { id } of PLATFORM_TOGGLES) {
      const el = platformInput(id);
      if (el) el.checked = platforms[id] !== false;
    }

    // 执行设置：读入时就夹到合法区间——历史脏数据（例如 N95 期间存下的 999）
    // 不该继续显示在界面上，否则用户会以为它仍然合法。但「悄悄改小」同样不行，
    // 所以夹过的值要留一条说明，让它跟着「设置已加载」一起出现。
    const exec = settings.execution || {};
    const showExecution = (elementId, limit, fallback, key) => {
      const stored = exec[key];
      const value = clampInt(stored, limit, fallback);
      document.getElementById(elementId).value = value;
      const hadValue = stored !== undefined && stored !== null && String(stored).trim() !== '';
      if (hadValue && String(stored).trim() !== String(value)) {
        noteAdjustment(
          elementId,
          `${limit.label}原值 ${String(stored).trim()} 超出允许区间，已修正为 ${value} ${limit.unit}（允许 ${limit.min}–${limit.max}）`,
        );
      }
    };
    showExecution(FIELD_IDS.timeout, EXECUTION_LIMITS.timeout, 60, 'timeout');
    showExecution(FIELD_IDS.retries, EXECUTION_LIMITS.retries, 3, 'retries');
    showExecution(FIELD_IDS.retryDelay, EXECUTION_LIMITS.retryDelay, 1000, 'retryDelay');

    const notes = [...pendingAdjustments.values()];
    updateStatus(
      notes.length ? `设置已加载（${notes.join('；')}）` : '设置已加载',
      notes.length ? 'error' : 'info',
    );
    // 刚从 storage 读回来，界面与磁盘一致——这是干净态
    setSettingsDirty(false);
  } catch (error) {
    console.error('加载设置失败:', error);
    updateStatus('加载失败，使用默认设置', 'error');
    // 加载失败用的是默认值，用户还没动过，同样是干净态
    setSettingsDirty(false);
  }
}

/**
 * 保存设置
 */
async function saveSettings() {
  const raw = {
    timeout: document.getElementById(FIELD_IDS.timeout).value,
    retries: document.getElementById(FIELD_IDS.retries).value,
    retryDelay: document.getElementById(FIELD_IDS.retryDelay).value,
  };

  // N95：`<input type=number max=300>` 只影响步进与 :invalid，**不拦提交**。
  // 超范围一律不保存，并说清允许区间——静默夹值会让用户以为「999 存进去了」。
  const check = validateExecutionInput(raw);
  if (!check.ok) {
    updateStatus(
      `未保存：${check.errors.map((e) => e.message).join('；')}${describeAdjustments(takeAdjustments())}`,
      'error',
    );
    // 没存成：表单里的改动还在，脏提示必须保留（否则用户以为已落盘）
    setSettingsDirty(true);
    const el = document.getElementById(FIELD_IDS[check.errors[0].field]);
    if (el) el.focus();
    return;
  }

  const settings = { platforms: {}, execution: { ...check.values } };
  for (const { id } of PLATFORM_TOGGLES) {
    const el = platformInput(id);
    settings.platforms[id] = el ? el.checked : true;
  }

  try {
    await chrome.storage.sync.set({ promptPackSettings: settings });
    updateStatus(`✅ 设置已保存${describeAdjustments(takeAdjustments())}`, 'info');
    // 真正落盘了，界面与磁盘重新一致
    setSettingsDirty(false);

    // 通知 Service Worker 立即生效（否则要等下一次 SW 唤醒才读到新值）
    chrome.runtime.sendMessage({ type: 'SETTINGS_UPDATED', settings }).catch(() => {});
  } catch (error) {
    console.error('保存设置失败:', error);
    updateStatus('❌ 保存失败：' + error.message, 'error');
    // 写入失败：改动还在表单里，不能假装已经保存
    setSettingsDirty(true);
  }
}

/**
 * 本次会话里被纠偏过的字段说明（按字段去重，后写覆盖先写）。
 *
 * 只把提示打在 blur 上是留不住的：点「保存」会紧接着写一条「设置已保存」，
 * 把「你填的 999 被改成 300」盖掉——用户最终还是不知道数字被动过。
 * 所以纠偏文案要攒起来，跟着保存结果一起说。
 *
 * 用 Map 而不是数组：同一字段可能被纠偏两次（读入时一次、blur 时一次），
 * 两句话意思重复，拼在一起像在结巴。留最后一句就够。
 * @type {Map<string, string>}
 */
const pendingAdjustments = new Map();

function noteAdjustment(field, note) {
  pendingAdjustments.set(field, note);
}

function takeAdjustments() {
  const notes = [...pendingAdjustments.values()];
  pendingAdjustments.clear();
  return notes;
}

function describeAdjustments(notes) {
  return notes.length ? `（${notes.join('；')}）` : '';
}

/**
 * 更新状态显示
 *
 * 错误**不自动消失**：一条 3 秒就蒸发的「未保存」等于没提示，用户只会以为存上了。
 * @param {string} message
 * @param {'info'|'error'} [type]
 */
function updateStatus(message, type = 'info') {
  const statusEl = document.getElementById('status');
  if (!statusEl) return;
  statusEl.textContent = message;
  statusEl.className = `status ${type}`;
}

/** 离开输入框时先夹到合法区间（纠偏），仍不合法则在保存时拦。 */
function clampOnBlur(event) {
  const map = {
    [FIELD_IDS.timeout]: [EXECUTION_LIMITS.timeout, 60],
    [FIELD_IDS.retries]: [EXECUTION_LIMITS.retries, 3],
    [FIELD_IDS.retryDelay]: [EXECUTION_LIMITS.retryDelay, 1000],
  };
  const entry = map[event.target.id];
  if (!entry) return;
  const [limit, fallback] = entry;
  const before = String(event.target.value).trim();
  const after = String(clampInt(before, limit, fallback));
  event.target.value = after;
  // 静默改数字比不改更糟：用户以为自己填的 999 被接受了
  if (before !== after) {
    noteAdjustment(
      event.target.id,
      `${limit.label}已调整为 ${after} ${limit.unit}（允许 ${limit.min}–${limit.max}）`,
    );
    updateStatus(`${limit.label}已调整为 ${after} ${limit.unit}（允许 ${limit.min}–${limit.max}）`, 'error');
    // 值被改过（哪怕是我们夹的），未保存这件事就要让用户看见
    setSettingsDirty(true);
  }
}

/**
 * 初始化
 */
// ─────────────────────────────────────────────────────────────────────
// 数据维护：重复 Pack 的显式清理（N124）
//
// 写路径（导入 / 保存 / 删除）已经会顺手折叠同 id 重复条目，所以大多数用户
// 不会看到这里有什么可清。但那只覆盖「恰好又写过一次」的人；只读不写的人，
// storage 里的重复会一直留着。
//
// 设计上的三条底线：
//   1. **不自动删**。即使删的是重复项，删数据也不该静默发生。
//   2. **要两次点击**。第一下只是「进入确认态」，第二下才真的删；中间可以取消。
//   3. **删之前说清楚删几条、保留哪一份**（第一份 —— 与执行器 find 第一个命中一致，
//      所以清理前后「点运行跑的是哪一个」不变）。
// ─────────────────────────────────────────────────────────────────────

/** 待清理的重复条数；0 表示还没进入确认态。 */
let pendingCleanup = 0;
/** 最近一次检查发现的重复条数（确认态要用它，不能靠 DOM 上的 dataset 转手） */
let lastDuplicateTotal = 0;

function setDuplicateStatus(text) {
  const el = document.getElementById('duplicate-status');
  if (el) el.textContent = text;
}

function setCleanupArmed(armed, total = 0) {
  const btn = document.getElementById('cleanup-duplicates-btn');
  const cancel = document.getElementById('cancel-cleanup-btn');
  const actions = document.getElementById('duplicate-actions');
  pendingCleanup = armed ? total : 0;
  if (btn) {
    btn.textContent = armed ? `确认清理 ${total} 条` : '清理重复条目';
    // 确认态是**破坏性**操作，用 .btn-danger（危险描边 + 7.52:1 文字色）。
    // 不这么做的话「确认清理 1 条」与「取消」长得一模一样 —— 用户点错那一下
    // 是删数据，视觉上该有区别。
    btn.classList.toggle('btn-danger', armed);
  }
  if (cancel) cancel.hidden = !armed;
  if (actions && armed) actions.hidden = false;
}

/** 把后台给的 duplicates（被折叠掉的 id 列表）渲染成可读状态。 */
function renderDuplicateState(duplicates) {
  const counts = new Map();
  for (const id of duplicates || []) counts.set(id, (counts.get(id) || 0) + 1);
  const actions = document.getElementById('duplicate-actions');

  if (counts.size === 0) {
    lastDuplicateTotal = 0;
    setCleanupArmed(false);
    if (actions) actions.hidden = true;
    setDuplicateStatus('未发现重复 Pack（同一个 pack_id 只保留一份）。');
    return;
  }

  const total = (duplicates || []).length;
  lastDuplicateTotal = total;
  // `×N` 是这个 id 在 storage 里的**总份数**（重复数 + 保留的那一份），
  // 与实际看到的现象对齐；括号里再说要删几条。
  const detail = [...counts.entries()]
    .map(([id, dupCount]) => `${id} ×${dupCount + 1}`)
    .join('、');
  setCleanupArmed(false);
  if (actions) actions.hidden = false;
  setDuplicateStatus(
    `发现 ${total} 条重复（${detail}）：清理会保留每个 Pack 的第一份，删除多余的 ${total} 条。`,
  );
}

/** 从后台读一次重复情况（REFRESH_PACKS 已带 duplicates）。 */
async function refreshDuplicateState() {
  try {
    const resp = await chrome.runtime.sendMessage({ type: 'REFRESH_PACKS' });
    renderDuplicateState(resp?.duplicates || []);
  } catch (error) {
    console.warn('检查重复 Pack 失败:', error);
    setDuplicateStatus('无法检查重复 Pack（后台没有响应）。');
  }
}

/** 第一下：进入确认态。 */
function armCleanup() {
  const total = lastDuplicateTotal;
  setCleanupArmed(true, total);
  setDuplicateStatus(
    `确认后会删除多余的 ${total} 条，保留每个 Pack 的第一份。` +
      '这一步不可撤销 —— 已导出的备份不受影响。',
  );
  document.getElementById('cleanup-duplicates-btn')?.focus();
}

/** 第二下：真的删。 */
async function runCleanup() {
  const btn = document.getElementById('cleanup-duplicates-btn');
  const total = pendingCleanup;
  if (btn) btn.disabled = true;
  try {
    const resp = await chrome.runtime.sendMessage({ type: 'CLEANUP_DUPLICATE_PACKS' });
    if (!resp?.success) {
      setDuplicateStatus('清理失败：' + (resp?.error || '未知错误'));
      setCleanupArmed(false);
      return;
    }
    if (!resp.removedCount) {
      // 后台说没有可清的（可能另一端刚清过）——别报成功，直接刷新真实状态
      await refreshDuplicateState();
      return;
    }
    const detail = (resp.removed || []).map((r) => `${r.pack_id} 删 ${r.count} 条`).join('、');
    setCleanupArmed(false);
    const actions = document.getElementById('duplicate-actions');
    if (actions) actions.hidden = true;
    setDuplicateStatus(
      `已清理 ${resp.removedCount} 条重复（${detail}），当前共 ${resp.total} 个 Pack。`,
    );
  } catch (error) {
    setDuplicateStatus('清理失败：' + error.message);
    setCleanupArmed(false);
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ─────────────────────────────────────────────────────────────────────
// 执行历史
//
// ## 它解决的到底是什么
//
// popup 的产出面板只保留**最后一次**的产出（这是对的：旧产出冒充本轮更糟）。
// 但「留住三次执行的产出」这个需求此前只能靠「每次跑完立刻点导出」——
// 中间漏一次，那次执行就等于没发生过，而用户也不会立刻发现。
//
// 后台现在每次 EXECUTE_PACK 都会记一条（含失败）。这一页负责：
//   1. 列出来（哪个 Pack、成没成、什么时候、几步、多久）
//   2. 逐条导出成与 popup 同形状的 JSON（顶层是产出字段 + `_meta`）
//   3. 一次性清空（两次点击确认，同 N131）
//
// ## 为什么这里的导出逻辑不是「抄 popup 那份」
//
// `public/popup.js` 是**普通脚本**（`<script src>`，测试直接 `dom.window.eval` 它），
// 里面不能写 `import`。抽出共享模块就得先把它改成模块脚本 —— 那会动到
// `tests/extension-wiring.test.mjs` 里 40 条用例的加载方式，而它们守的是
// Pack 链路的接线，不值得为省 15 行去改。
//
// ⇒ 保留一份小复制，但**形状是同一个契约**：顶层产出字段 + `_meta`
//   （`schema_version` / `source` / `pack_id` / `pack_name` / `executed_at` /
//   `step_count`）。弹窗那份由 extension-wiring 的「导出 JSON 必须带 _meta」
//   守，这份由 run-history 的用例守 —— 两边都对着同一组字段名断言。
// ─────────────────────────────────────────────────────────────────────

/** 后台的历史上限（与 run-history.js 的 MAX_RUN_HISTORY 对齐，仅用于文案）。 */
const RUN_HISTORY_LIMIT = 20;

/** 最近一次读到的历史（导出时要按 run_id 找到那一条，不能靠 DOM 上的索引）。 */
let runHistory = [];
/** 待清空的条数；0 表示还没进入确认态。 */
let pendingClearHistory = 0;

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
 * 耗时的人类写法。
 *
 * 不给「0.00 秒」这种读数：一次执行 30 毫秒和 80 毫秒对用户没有区别，
 * 而「820 毫秒」和「1.2 秒」有。
 * @param {number|null} ms
 * @returns {string}
 */
export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)} 毫秒`;
  return `${(ms / 1000).toFixed(1)} 秒`;
}

/** 列表里用的短时间：`11-24 17:15`（本地时区）。 */
export function formatRunTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '时间未知';
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 一行的副标题：`成功 · 11-24 17:15 · 3 步 · 1.2 秒`
 *
 * 失败行额外带上错误原文的**开头**（不截成省略号就丢信息，太长则把整行挤没）。
 * @param {object} record
 * @returns {string}
 */
export function describeRun(record) {
  const failed = record?.status === 'failed';
  const parts = [failed ? '失败' : '成功', formatRunTime(record?.started_at)];
  // 步数：只在「跑了几步」与「一共几步」不一致时才写成 `3/8 步`。
  //
  // 为什么必须区分（2026-11-24）：失败的 Pack 里 `step_count` 是「跑到出错那一步为止」，
  // 用户看到「失败 · 3 步」分不清是「这个 Pack 只有 3 步」还是「8 步里停在第 3 步」——
  // 前者该去改 Pack，后者该去看站点。写 `3/8 步` 一句话就把这两种情况分开了。
  // 成功时两个值相等，写成 `8/8 步` 只是噪音，所以那种情况仍按老格式显示一个数。
  if (Number.isInteger(record?.step_count)) {
    const ran = record.step_count;
    const planned = record?.steps_planned;
    parts.push(
      Number.isInteger(planned) && planned !== ran ? `${ran}/${planned} 步` : `${ran} 步`,
    );
  }
  parts.push(formatDuration(record?.duration_ms));
  if (record?.outputs_truncated) parts.push('产出过大未存');
  if (failed) {
    const msg = String(record?.error || '').trim();
    if (msg) parts.push(msg.length > 40 ? `${msg.slice(0, 40)}…` : msg);
  }
  return parts.join(' · ');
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
    // 与弹窗那份的差别只有这三条：历史条目自己知道自己是怎么结束的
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


function setHistoryStatus(text) {
  const el = document.getElementById('run-history-status');
  if (el) el.textContent = text;
}

/** 清空按钮的两态（照 N131 的模式：确认态用 .btn-danger，可取消）。 */
function setClearHistoryArmed(armed, total = 0) {
  const btn = document.getElementById('clear-history-btn');
  const cancel = document.getElementById('cancel-clear-history-btn');
  const actions = document.getElementById('run-history-actions');
  pendingClearHistory = armed ? total : 0;
  if (btn) {
    btn.textContent = armed ? `确认清空 ${total} 条` : '清空执行历史';
    btn.classList.toggle('btn-danger', armed);
  }
  if (cancel) cancel.hidden = !armed;
  if (actions) actions.hidden = false;
}

/** 逐条导出。 */
function exportRun(runId) {
  const record = runHistory.find((r) => r.run_id === runId);
  if (!record) {
    setHistoryStatus('导出失败：这条记录已经不在历史里了，请刷新。');
    return;
  }
  const json = JSON.stringify(buildRunExport(record), null, 2);
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = historyFileName(record);
  a.click();
  URL.revokeObjectURL(url);
  setHistoryStatus(`已导出 ${a.download}`);
}

/**
 * 一次性导出全部。
 *
 * 为什么不自动「打包下载 N 个文件」：浏览器的下载策略会弹 N 次确认
 * （或者被静默拦截），用户拿到的是一堆文件而不是一次操作的结果。
 * 打包成一个 JSON 更可预期，而且顺序就是列表顺序（新的在前）。
 */
function exportAllRuns() {
  if (!runHistory.length) {
    setHistoryStatus('还没有执行记录可导出。');
    return;
  }
  const bundle = buildHistoryBundle(runHistory);
  const json = JSON.stringify(bundle, null, 2);
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = historyBundleFileName(runHistory);
  a.click();
  URL.revokeObjectURL(url);
  const note = bundle.summary.truncated_count
    ? `（其中 ${bundle.summary.truncated_count} 条产出未存，文件里已标注）`
    : '';
  setHistoryStatus(`已导出全部 ${bundle.summary.count} 条${note}`);
}

/**
 * 渲染历史列表。
 *
 * 全部走 `createElement` + `textContent`：Pack 名与错误原文都是外部内容，
 * 走 innerHTML 就是给设置页开注入面（同 N122 的判据）。
 *
 * @param {object[]} history
 */
function renderRunHistory(history) {
  runHistory = Array.isArray(history) ? history : [];
  const list = document.getElementById('run-history-list');
  const actions = document.getElementById('run-history-actions');
  if (!list) return;

  list.textContent = '';
  if (runHistory.length === 0) {
    setClearHistoryArmed(false);
    if (actions) actions.hidden = true;
    setHistoryStatus('还没有执行记录。在扩展弹窗里运行一个 Pack，这里就会出现一条。');
    return;
  }

  for (const record of runHistory) {
    const li = document.createElement('li');
    li.className = 'run-history-item';
    li.dataset.testid = 'run-history-item';
    li.dataset.runId = record.run_id;

    const text = document.createElement('div');
    text.className = 'run-history-text';

    const title = document.createElement('span');
    title.className = 'run-history-title';
    title.dataset.testid = 'run-history-title';
    // 名字可能为空（Pack 已被删除 / 导入时没带 pack_name）⇒ 回退到 id，
    // 绝不能出现一行只有时间的记录
    title.textContent = record.pack_name || record.pack_id || '(未知 Pack)';

    const meta = document.createElement('span');
    meta.className = `run-history-meta${record.status === 'failed' ? ' is-failed' : ''}`;
    meta.dataset.testid = 'run-history-meta';
    meta.textContent = describeRun(record);

    text.append(title, meta);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-inline';
    btn.dataset.exportRun = record.run_id;
    btn.dataset.testid = 'export-run';
    // 单看「导出」两个字，屏幕阅读器读到的是 20 个一模一样的按钮 ——
    // 无障碍名必须能区分是哪一条
    btn.textContent = '导出';
    btn.setAttribute('aria-label', `导出 ${title.textContent} ${formatRunTime(record.started_at)} 的产出`);

    li.append(text, btn);
    list.appendChild(li);
  }

  setClearHistoryArmed(false);
  if (actions) actions.hidden = false;
  const limitNote = runHistory.length >= RUN_HISTORY_LIMIT
    ? `（最多保留 ${RUN_HISTORY_LIMIT} 条，更早的已被新的挤掉）`
    : '';
  setHistoryStatus(`共 ${runHistory.length} 条执行记录${limitNote}。`);
}

/** 从后台读历史并渲染。 */
async function refreshRunHistory() {
  try {
    const resp = await chrome.runtime.sendMessage({ type: 'GET_RUN_HISTORY' });
    if (!resp?.success) {
      setHistoryStatus('读取执行历史失败：' + (resp?.error || '后台没有响应'));
      return;
    }
    renderRunHistory(resp.history);
  } catch (error) {
    setHistoryStatus('读取执行历史失败：' + error.message);
  }
}

/** 第一下：进入确认态。 */
function armClearHistory() {
  const total = runHistory.length;
  if (!total) return;
  setClearHistoryArmed(true, total);
  setHistoryStatus(`确认后会删除全部 ${total} 条执行记录。这一步不可撤销 —— 已导出的文件不受影响。`);
  document.getElementById('clear-history-btn')?.focus();
}

/** 第二下：真的清。 */
async function runClearHistory() {
  const btn = document.getElementById('clear-history-btn');
  if (btn) btn.disabled = true;
  try {
    const resp = await chrome.runtime.sendMessage({ type: 'CLEAR_RUN_HISTORY' });
    if (!resp?.success) {
      setHistoryStatus('清空失败：' + (resp?.error || '未知错误'));
      setClearHistoryArmed(false);
      return;
    }
    await refreshRunHistory();
    setHistoryStatus(`已清空 ${resp.cleared} 条执行记录。`);
  } catch (error) {
    setHistoryStatus('清空失败：' + error.message);
    setClearHistoryArmed(false);
  } finally {
    if (btn) btn.disabled = false;
  }
}

function initRunHistory() {
  const list = document.getElementById('run-history-list');
  if (!list) return;

  // 事件委托：行是动态生成的，逐行绑监听会在每次刷新后泄漏一批
  list.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-export-run]');
    if (btn) exportRun(btn.dataset.exportRun);
  });

  const clearBtn = document.getElementById('clear-history-btn');
  const exportAllBtn = document.getElementById('export-all-history-btn');
  if (exportAllBtn) exportAllBtn.addEventListener('click', exportAllRuns);
  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      if (pendingClearHistory > 0) runClearHistory();
      else armClearHistory();
    });
    document.getElementById('cancel-clear-history-btn')?.addEventListener('click', () => {
      setClearHistoryArmed(false);
      clearBtn.focus();
      refreshRunHistory();
    });
  }

  refreshRunHistory();
}

function init() {
  loadSettings();
  applySourceVisibility();
  // 服务源管理器可能在另一个页面增删源。回来时设置页要跟着改，
  // 不能靠「重新打开设置页」这种用户不知道的潜规则。
  chrome.storage?.onChanged?.addListener?.((changes, area) => {
    if (area === 'local' && changes.sourceRegistry) applySourceVisibility();
  });

  document.getElementById('save-btn').addEventListener('click', saveSettings);

  // 数据维护：一个按钮承担两态（清理 → 确认清理），配一个取消。
  const cleanupBtn = document.getElementById('cleanup-duplicates-btn');
  if (cleanupBtn) {
    cleanupBtn.addEventListener('click', () => {
      if (pendingCleanup > 0) runCleanup();
      else armCleanup();
    });
    document.getElementById('cancel-cleanup-btn')?.addEventListener('click', () => {
      const actions = document.getElementById('duplicate-actions');
      if (actions) actions.hidden = false;
      setCleanupArmed(false);
      cleanupBtn.focus();
      refreshDuplicateState();
    });
  }
  refreshDuplicateState();
  initRunHistory();

  // P0-2 / P0-3：两个编辑器入口统一走 PageNav。
  //  - 带 `?from=settings`，编辑器才知道「返回」该回这里，而不是永远猜设置页；
  //  - 走 openOrFocus：已有编辑器 tab 就聚焦，不再点一次多一个
  //    （多出来的那份会和已有 tab 抢同一份表单状态）。
  // page-nav.js 是经典脚本，在 settings.html 里排在 module 之前，此时已挂到 window。
  const packEditorBtn = document.getElementById('openPackEditorBtn');
  if (packEditorBtn) {
    packEditorBtn.addEventListener('click', () => {
      openEditor('pack-editor.html');
    });
  }

  // P1-1：导入直达。`?action=import` 让编辑器一打开就把导入区展开、焦点落到
  // 「导入 Pack」，用户不用先进列表页再找按钮。
  //
  // 为什么入口放在设置页而不是 popup 头部：320px 弹窗里已经有「⚙ 设置」和
  // 「📦 管理 Pack」两个按钮，再加一个「导入」会和 P0-5 刚拆完的文案又一次撞名
  // （用户看见两个「导入」仍然不知道该点哪个）。设置页有横向空间，放得下
  // 「打开 / 导入」两个独立动作。
  const importPackBtn = document.getElementById('importPackBtn');
  if (importPackBtn) {
    importPackBtn.addEventListener('click', () => {
      openEditor('pack-editor.html?action=import');
    });
  }

  const styleEditorBtn = document.getElementById('openStyleEditorBtn');
  if (styleEditorBtn) {
    styleEditorBtn.addEventListener('click', () => {
      openEditor('style-editor.html');
    });
  }

  /**
   * 打开编辑器；PageNav 缺失时降级为直接新建（老内核 / 测试环境）。
   *
   * 路径上可能已经自带查询串（如 `pack-editor.html?action=import`），
   * 所以拼接时按是否已有 `?` 选分隔符 —— 直接写 `?from=settings` 会拼成
   * `...?action=import?from=settings`，`from` 就落进上一个参数的值里了。
   *
   * @param {string} path 编辑器页面文件名，可带查询串
   */
  function openEditor(path) {
    const url = `${path}${path.includes('?') ? '&' : '?'}from=settings`;
    const nav = globalThis.PageNav;
    if (nav?.openOrFocus) {
      nav.openOrFocus(url).catch((error) => {
        console.error('打开编辑器失败:', error);
      });
      return;
    }
    chrome.tabs.create({ url: chrome.runtime.getURL(url) });
  }

  // I-04：平台开关 / 执行参数一旦被真人改动就标脏，直到保存成功。
  // 用 change（不是 click）——键盘空格切换 checkbox 也会触发；参数用 input，
  // 边打字边提示，不等 blur。
  for (const { id } of PLATFORM_TOGGLES) {
    const el = platformInput(id);
    if (el) el.addEventListener('change', () => setSettingsDirty(true));
  }
  for (const id of Object.values(FIELD_IDS)) {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('input', () => setSettingsDirty(true));
      el.addEventListener('blur', clampOnBlur);
    }
  }

  // P0-3：把自己所在的 tab 登记进 PageNav 的登记表。
  // 设置页是 `openOptionsPage()` 打开的，调用方拿不到它的 tabId；
  // 编辑器点「返回设置」时要能找回这一个，只能由设置页自己报。
  globalThis.PageNav?.registerSelf?.();
}

// module 脚本是 deferred 的：此时 DOM 已解析完，但 DOMContentLoaded 可能还没派发
//
// `typeof document` 的守卫是给**测试**留的：历史记录的几个纯函数
// （`describeRun` / `buildRunExport` / `historyFileName`）要在 Node 里直接 import
// 断言，而 Node 没有 document。不守卫的话 import 那一刻就抛，测不到任何东西。
if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
}
