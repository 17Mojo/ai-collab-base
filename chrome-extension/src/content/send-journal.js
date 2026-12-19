/**
 * 发送日志（send journal）：把「这一步已经发过」的状态与页面生命周期解耦。
 *
 * ## 为什么需要它（2026-12-18 能力边界实测阻塞缺陷）
 *
 * 匿名 Duck.ai 实测：Pack 执行到等待回复时刷新页面，
 *   1. 旧内容脚本随页面卸载，`tabs.sendMessage` 以「message channel closed」
 *      拒绝；
 *   2. 执行器把它当普通错误重试 ⇒ 在刷新后的页面里**把同一句提示词再发一遍**；
 *   3. 刷新后的会话里已有第一条提问（无回复的孤儿），于是同一提示词出现 2 条，
 *      扩展最终仍报成功。
 *
 * 修法分两层：
 *   - 后台（pack-executor）：识别导航打断错误 ⇒ 直接失败、不重试；
 *   - 内容脚本（本模块）：按 `sendId`（executionId + stepId）把发送状态写进
 *     `sessionStorage`（同标签页刷新后仍在）⇒ 页面刷新后即使再次收到同一步的
 *     SEND_TO_AI，也认出「已经发过」并拒绝重发。
 *
 * 为什么不放内存：内容脚本的内存随页面卸载归零；sessionStorage 是浏览器里
 * 少数**跨页面重载、同标签页有效、无需扩展权限**的存储。
 *
 * 本模块保持纯函数（存储由调用方注入），便于在 node:test 里直接验证。
 */

/** sessionStorage 键名。带版本号，字段变更时升级而不是猜测旧值。 */
export const SEND_JOURNAL_KEY = "promptPack.sendJournal.v1";

/** 发送日志状态。 */
export const SEND_JOURNAL_STATES = Object.freeze({
  /** 已接收发送请求、尚未点发送（这里被刷新 ⇒ 消息没发出去，允许重试） */
  PREPARING: "preparing",
  /** 已经执行发送动作（点击/Enter 已派发）—— 这里之后禁止重发 */
  ISSUED: "issued",
  /** 已取回回复 */
  DONE: "done",
});

/**
 * 提示词的稳定指纹：长度 + FNV-1a 32 位哈希。
 *
 * 只为认出「同一步的提示词是否变化」，不承担安全用途。
 *
 * @param {string} prompt
 * @returns {string}
 */
export function promptFingerprint(prompt) {
  const text = String(prompt ?? "").replace(/\s+/g, " ").trim();
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${text.length}:${(hash >>> 0).toString(16)}`;
}

/**
 * 读取发送日志。存储不可用/内容损坏时返回 `null`，不抛。
 *
 * @param {Storage|null|undefined} storage
 * @returns {object|null}
 */
export function readSendJournal(storage) {
  try {
    const raw = storage?.getItem?.(SEND_JOURNAL_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.sendId !== "string" || !parsed.sendId) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * 写入发送日志。
 *
 * @param {Storage|null|undefined} storage
 * @param {object} record
 * @returns {boolean} 是否写成功
 */
export function writeSendJournal(storage, record) {
  try {
    if (!storage?.setItem) return false;
    storage.setItem(SEND_JOURNAL_KEY, JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

/**
 * 清掉发送日志（只在确定消息没发出去时使用）。
 *
 * @param {Storage|null|undefined} storage
 */
export function clearSendJournal(storage) {
  try {
    storage?.removeItem?.(SEND_JOURNAL_KEY);
  } catch {
    // 存储不可用不影响主流程
  }
}

/**
 * 同一 `sendId` 是否已经进入「已发送」或「已完成」状态。
 *
 * @param {object|null} record
 * @param {string} sendId
 * @returns {boolean}
 */
export function isSendAlreadyIssued(record, sendId) {
  if (!record || !sendId || record.sendId !== sendId) return false;
  return (
    record.state === SEND_JOURNAL_STATES.ISSUED ||
    record.state === SEND_JOURNAL_STATES.DONE
  );
}
