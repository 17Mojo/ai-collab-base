/**
 * 浮层策略的装载与热更新（内容脚本侧）
 *
 * ## 为什么单独一个文件
 *
 * `overlay-watch.js` 里的判定是**同步**的（浮层检测在发送路径上，不能等 IO），
 * 所以它只认「当前生效的策略」这份内存里的缓存。装载策略要碰 `chrome.storage`，
 * 是异步的 —— 两者分开，`overlay-watch.js` 保持**纯逻辑**（可在 jsdom 里测）。
 *
 * ## 存在哪
 *
 * `chrome.storage.sync` 的**顶层独立键** `overlayPolicy`（与 `promptPackSettings`
 * 平级）。刻意不塞进 `promptPackSettings`：设置页的主保存流程会把那个对象
 * **整个覆写**（只带 platforms/execution），塞进去会被顺手抹掉。
 *
 * ## 没配置怎么办
 *
 * 用**内置默认清单** —— 它与 2026-12-21 收紧版写死的那两份逐字一致
 * ⇒ 没配置时行为与改动前完全相同。
 *
 * @file
 */

import {
  OVERLAY_POLICY_STORAGE_KEY,
  DEFAULT_OVERLAY_POLICY,
  buildOverlayPolicy,
} from "../../public/overlay-policy-shared.js";
import { setOverlayPolicy, getOverlayPolicy } from "./overlay-watch.js";

/**
 * 拿到 `chrome.storage.sync` 区域；拿不到（测试环境 / 非扩展上下文）返回 null。
 *
 * @returns {object|null}
 */
function syncArea() {
  const api = typeof chrome !== "undefined" ? chrome : null;
  return api?.storage?.sync ?? null;
}

/**
 * 读一次配置并装上。
 *
 * - 没有配置 ⇒ 装回**默认清单**（等价于「没配置过」）。
 * - 读失败 ⇒ **保持现状**（默认清单），并打一行调试日志。
 *
 * @param {object|null} [area] - `chrome.storage.sync` 区域（默认取全局）
 * @returns {Promise<object>} 生效中的策略
 */
export async function loadOverlayPolicy(area = syncArea()) {
  if (!area || typeof area.get !== "function") return getOverlayPolicy();
  try {
    const result = await area.get(OVERLAY_POLICY_STORAGE_KEY);
    const raw = result?.[OVERLAY_POLICY_STORAGE_KEY];
    // 没配置（或配置被删了）⇒ 默认清单
    return setOverlayPolicy(raw ? buildOverlayPolicy(raw) : DEFAULT_OVERLAY_POLICY);
  } catch (error) {
    // 读失败**绝不能**让整个执行挂掉 ⇒ 保持默认清单继续跑
    console.debug("[prompt-pack] 读浮层策略失败，沿用默认清单：", error?.message || error);
    return getOverlayPolicy();
  }
}

/**
 * 订阅配置变化 —— 用户在设置页改完，**不用刷新页面**就生效。
 *
 * @param {object|null} [area] - `chrome.storage.sync` 区域（默认取全局）
 * @returns {(() => void)|null} 取消订阅的函数（订阅不了时返回 null）
 */
export function watchOverlayPolicy(area = syncArea()) {
  const onChanged = area?.onChanged;
  if (!onChanged || typeof onChanged.addListener !== "function") return null;
  const listener = (changes, areaName) => {
    if (areaName && areaName !== "sync") return;
    if (!changes || !(OVERLAY_POLICY_STORAGE_KEY in changes)) return;
    const raw = changes[OVERLAY_POLICY_STORAGE_KEY]?.newValue;
    // 配置被删 ⇒ newValue 为 undefined ⇒ buildOverlayPolicy 给出默认清单
    setOverlayPolicy(buildOverlayPolicy(raw));
    console.debug("[prompt-pack] 浮层策略已热更新");
  };
  onChanged.addListener(listener);
  return () => onChanged.removeListener?.(listener);
}
