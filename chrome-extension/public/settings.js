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
  } catch (error) {
    console.error('加载设置失败:', error);
    updateStatus('加载失败，使用默认设置', 'error');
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

    // 通知 Service Worker 立即生效（否则要等下一次 SW 唤醒才读到新值）
    chrome.runtime.sendMessage({ type: 'SETTINGS_UPDATED', settings }).catch(() => {});
  } catch (error) {
    console.error('保存设置失败:', error);
    updateStatus('❌ 保存失败：' + error.message, 'error');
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

function init() {
  loadSettings();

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

  const packEditorBtn = document.getElementById('openPackEditorBtn');
  if (packEditorBtn) {
    packEditorBtn.addEventListener('click', () => {
      chrome.tabs.create({ url: chrome.runtime.getURL('pack-editor.html') });
    });
  }

  const styleEditorBtn = document.getElementById('openStyleEditorBtn');
  if (styleEditorBtn) {
    styleEditorBtn.addEventListener('click', () => {
      chrome.tabs.create({ url: chrome.runtime.getURL('style-editor.html') });
    });
  }

  for (const id of Object.values(FIELD_IDS)) {
    const el = document.getElementById(id);
    if (el) el.addEventListener('blur', clampOnBlur);
  }
}

// module 脚本是 deferred 的：此时 DOM 已解析完，但 DOMContentLoaded 可能还没派发
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
