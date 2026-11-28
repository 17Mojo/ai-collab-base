/**
 * 设置页与 Service Worker 共用的常量与纯函数（台账 N92 / N95）
 *
 * ## 为什么这个文件在 `public/`
 *
 * 设置页（`public/settings.js`）是**直接复制**到 dist 的普通页面脚本，不参与
 * Vite 打包；Service Worker 走 Vite 打包。两边都要「平台清单」和「数值上下限」，
 * 而此前是各写一份：
 *
 *   - `public/settings.js` 里 9 个平台（没有 deepseek）
 *   - `src/background/settings-handler.js` 里 3 个平台（当时是 claude/chatgpt/gemini；
 *     这是 2026-11 的历史事故叙述，Gemini 源已于 2026-11-28 按用户要求下线）
 *
 * 两份清单对不上，于是「设置里根本没有 deepseek 这个开关」——用户想关也关不掉。
 * 放在 `public/` 的理由：页面需要它作为**运行时文件**存在（构建时按 STATIC_FILES
 * 复制到 dist），Service Worker 则在构建期 `import` 同一份，被内联进产物。
 * 一份源文件，两个消费者。`tests/settings-shared.test.mjs` 钉住这条不变量。
 *
 * @file
 */

/** 执行参数的合法区间（唯一事实源）。 */
export const EXECUTION_LIMITS = Object.freeze({
  timeout: Object.freeze({ min: 10, max: 300, label: "执行超时", unit: "秒" }),
  retries: Object.freeze({ min: 0, max: 10, label: "重试次数", unit: "次" }),
  retryDelay: Object.freeze({ min: 100, max: 5000, label: "重试延迟", unit: "毫秒" }),
});

/**
 * 设置页可开关的平台（顺序即页面顺序）。
 *
 * `id` 也是 `settings.platforms` 的键；`label` 只用于展示。
 * 注意：这里含冷冻站（kimi/longcat 等）——它们仍出现在设置里，
 * 冻结由 `platform-freeze.mjs` 在真机侧守，不在设置层假装不存在。
 */
export const PLATFORM_TOGGLES = Object.freeze([
  Object.freeze({ id: "claude", label: "Claude.ai" }),
  Object.freeze({ id: "chatgpt", label: "ChatGPT" }),
  Object.freeze({ id: "duck", label: "Duck.ai" }),
  Object.freeze({ id: "kimi", label: "Kimi (月之暗面)" }),
  Object.freeze({ id: "qianwen", label: "千问 (阿里云)" }),
  Object.freeze({ id: "chatglm", label: "ChatGLM (智谱AI)" }),
  Object.freeze({ id: "longcat", label: "LongCat AI" }),
  Object.freeze({ id: "yuanbao", label: "腾讯元宝" }),
  Object.freeze({ id: "yiyan", label: "文心一言" }),
  Object.freeze({ id: "deepseek", label: "DeepSeek" }),
]);

/** 全开时的默认值（新装/配置损坏时的兜底）。 */
export const DEFAULT_PLATFORM_FLAGS = Object.freeze(
  Object.fromEntries(PLATFORM_TOGGLES.map((p) => [p.id, true])),
);

/** 常见域名 → 平台 id。用于把 hostname 归一到设置键。 */
const HOSTNAME_ALIASES = Object.freeze({
  "claude.ai": "claude",
  "chatgpt.com": "chatgpt",
  "chat.openai.com": "chatgpt",
  "duck.ai": "duck",
  "kimi.moonshot.cn": "kimi",
  "kimi.com": "kimi",
  "www.kimi.com": "kimi",
  "qianwen.aliyun.com": "qianwen",
  "tongyi.aliyun.com": "qianwen",
  "qianwen.com": "qianwen",
  "www.qianwen.com": "qianwen",
  "chatglm.cn": "chatglm",
  "longcat.ai": "longcat",
  "longcat.chat": "longcat",
  "yuanbao.tencent.com": "yuanbao",
  "yiyan.baidu.com": "yiyan",
  "wenxin.baidu.com": "yiyan",
  "chat.deepseek.com": "deepseek",
});

/**
 * 把「平台 id」或「域名」归一到设置键。
 *
 * 旧实现是 `id.replace('.','').replace('com','').replace('google','')` ——
 * 对 `chatglm.cn` 会得到 `chatglmcn`，对任何未列举的域名都会静默错位。
 * 现在改成显式别名表 + 首段兜底，未知值原样返回（由调用方决定放行/拒绝）。
 *
 * @param {*} value
 * @returns {string}
 */
export function normalizePlatformId(value) {
  const raw = String(value || "")
    .trim()
    .toLowerCase();
  if (!raw) return "";
  if (HOSTNAME_ALIASES[raw]) return HOSTNAME_ALIASES[raw];
  if (PLATFORM_TOGGLES.some((p) => p.id === raw)) return raw;
  // 形如 https://yuanbao.tencent.com/chat/... 的整 URL 也能认
  const host = raw.replace(/^https?:\/\//, "").split("/")[0];
  if (HOSTNAME_ALIASES[host]) return HOSTNAME_ALIASES[host];
  const first = host.split(".")[0];
  return PLATFORM_TOGGLES.some((p) => p.id === first) ? first : raw;
}

/**
 * 平台是否启用。
 *
 * **未知平台一律放行**（fail-open）：设置表里没有这条键，说明它从未被用户
 * 「明确关掉」。缺配置就静默禁用会让升级过的老用户突然少一半平台——
 * 那是比「开关不生效」更坏的失败方式。
 *
 * @param {Record<string, boolean>|null|undefined} flags
 * @param {*} value 平台 id 或域名
 * @returns {boolean}
 */
export function isPlatformEnabled(flags, value) {
  const id = normalizePlatformId(value);
  if (!id) return true;
  const table = flags && typeof flags === "object" ? flags : {};
  if (!(id in table)) return true;
  return table[id] !== false;
}

/**
 * 把一组平台 id 拆成「启用」与「被设置停用」两堆（保留原顺序）。
 * @param {Record<string, boolean>|null|undefined} flags
 * @param {string[]} ids
 * @returns {{enabled: string[], disabled: string[]}}
 */
export function partitionByEnabled(flags, ids) {
  const enabled = [];
  const disabled = [];
  for (const id of ids || []) {
    (isPlatformEnabled(flags, id) ? enabled : disabled).push(id);
  }
  return { enabled, disabled };
}

/**
 * 把任意输入夹到合法区间并取整；无法解析时返回 fallback。
 *
 * 空串要单独判：`Number("") === 0`，若直接走数值路径，用户清空「重试次数」
 * 会得到 0 次（= 不重试），而不是回落到默认值。这与 `validateExecutionInput`
 * 里「空串按没填处理，不算 0」的口径必须一致。
 *
 * @param {*} raw
 * @param {{min: number, max: number}} limit
 * @param {number} fallback
 * @returns {number}
 */
export function clampInt(raw, limit, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  const rounded = Math.round(n);
  return Math.min(limit.max, Math.max(limit.min, rounded));
}

/**
 * 校验设置页提交的执行参数。
 *
 * 返回 `{ ok, values, errors }`：`ok=false` 时**不应保存**，`errors` 是
 * 给用户看的逐字段说明（`{field, message}`）。空串按「没填」处理，不算 0。
 *
 * @param {{timeout?: *, retries?: *, retryDelay?: *}} raw
 * @returns {{ok: boolean, values: {timeout: number, retries: number, retryDelay: number}, errors: Array<{field: string, message: string}>}}
 */
export function validateExecutionInput(raw) {
  const input = raw || {};
  const errors = [];
  const values = {};
  const fallback = { timeout: 60, retries: 3, retryDelay: 1000 };

  for (const field of Object.keys(EXECUTION_LIMITS)) {
    const limit = EXECUTION_LIMITS[field];
    const value = input[field];
    if (value === undefined || value === null || String(value).trim() === "") {
      errors.push({ field, message: `${limit.label}不能为空` });
      values[field] = fallback[field];
      continue;
    }
    const n = Number(value);
    if (!Number.isFinite(n)) {
      errors.push({ field, message: `${limit.label}必须是数字` });
      values[field] = fallback[field];
      continue;
    }
    if (n < limit.min || n > limit.max) {
      errors.push({ field, message: `${limit.label}需在 ${limit.min}–${limit.max} ${limit.unit} 之间` });
    }
    values[field] = Math.round(n);
  }

  return { ok: errors.length === 0, values, errors };
}
