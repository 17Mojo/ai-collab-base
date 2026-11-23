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
function init() {
  loadSettings();

  document.getElementById('save-btn').addEventListener('click', saveSettings);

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
