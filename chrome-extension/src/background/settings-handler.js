/**
 * Settings Handler
 * Service Worker 中的设置处理模块
 *
 * 平台清单与数值上下限来自 `public/settings-shared.js`（与设置页同一份源文件，
 * 构建期被 Vite 内联进 Service Worker）。此前这里自己写死 3 个平台、设置页写死 9 个，
 * 两份对不上，于是「设置里没有 deepseek 开关」（N92）。
 */

import {
  DEFAULT_PLATFORM_FLAGS,
  EXECUTION_LIMITS,
  clampInt,
  isPlatformEnabled as isPlatformEnabledIn,
  normalizePlatformId,
} from "../../public/settings-shared.js";

// 当前设置缓存
let currentSettings = null;

/**
 * 默认设置
 */
const DEFAULT_SETTINGS = {
  platforms: { ...DEFAULT_PLATFORM_FLAGS },
  execution: {
    timeout: 60,
    retries: 3,
    retryDelay: 1000
  }
};

/**
 * 把任意来源的设置对象归一成「字段齐全 + 数值合法」的形状。
 *
 * 为什么在**读入**时就夹一次：设置页已经校验过，但 storage.sync 可能被旧版本、
 * 被另一个客户端、或被人手工改过；消费方（executor）不该再去猜 999 秒是不是笔误。
 *
 * @param {Object|null|undefined} raw
 * @returns {Object}
 */
function normalizeSettings(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  const platforms = { ...DEFAULT_PLATFORM_FLAGS, ...(source.platforms || {}) };
  const exec = source.execution || {};
  return {
    platforms,
    execution: {
      timeout: clampInt(exec.timeout, EXECUTION_LIMITS.timeout, 60),
      retries: clampInt(exec.retries, EXECUTION_LIMITS.retries, 3),
      retryDelay: clampInt(exec.retryDelay, EXECUTION_LIMITS.retryDelay, 1000),
    },
  };
}

/** 把执行参数应用到 PackExecutor（唯一消费点）。 */
function applyExecutionSettings(settings) {
  if (!globalThis.packExecutor) return;
  globalThis.packExecutor.options.maxRetries = settings.execution.retries;
  globalThis.packExecutor.options.retryDelay = settings.execution.retryDelay;
  globalThis.packExecutor.options.timeout = settings.execution.timeout * 1000;
}

/**
 * 初始化设置
 */
async function initializeSettings() {
  try {
    const result = await chrome.storage.sync.get('promptPackSettings');
    currentSettings = normalizeSettings(result.promptPackSettings);
    console.log('[Prompt Pack] Settings initialized:', currentSettings);
  } catch (error) {
    console.error('[Prompt Pack] Settings init failed:', error);
    currentSettings = normalizeSettings(null);
  }
  applyExecutionSettings(currentSettings);
}

/**
 * 获取当前设置
 * @returns {Object}
 */
function getSettings() {
  return currentSettings || DEFAULT_SETTINGS;
}

/**
 * 更新设置
 * @param {Object} newSettings
 */
async function updateSettings(newSettings) {
  currentSettings = normalizeSettings(newSettings);
  console.log('[Prompt Pack] Settings updated:', currentSettings);
  applyExecutionSettings(currentSettings);
}

/**
 * 检查平台是否启用。
 *
 * 接受平台 id（`yuanbao`）或域名（`yuanbao.tencent.com`）——归一见
 * `settings-shared.js` 的 `normalizePlatformId`。未知平台放行（fail-open）。
 *
 * @param {string} platformIdOrHost
 * @returns {boolean}
 */
function isPlatformEnabled(platformIdOrHost) {
  const settings = getSettings();
  return isPlatformEnabledIn(settings?.platforms, platformIdOrHost);
}

/**
 * 处理设置更新消息
 * @param {Object} message
 */
function handleSettingsMessage(message) {
  if (message.type === 'SETTINGS_UPDATED') {
    updateSettings(message.settings);
  } else if (message.type === 'GET_SETTINGS') {
    return getSettings();
  }
}

// 导出
globalThis.settingsHandler = {
  initialize: initializeSettings,
  get: getSettings,
  update: updateSettings,
  normalize: normalizeSettings,
  isPlatformEnabled: isPlatformEnabled,
  normalizePlatformId: normalizePlatformId,
  handleMessage: handleSettingsMessage
};
