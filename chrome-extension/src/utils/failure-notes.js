/**
 * 把诊断证据翻成人话，附到失败文案的末尾。
 *
 * ## 为什么需要它（2026-11-30 盘出来的断点）
 *
 * 这个仓库有一堆「只写不读」的诊断字段，来路各不相同：
 *
 * | 字段 | 谁写的 | 谁读 |
 * |---|---|---|
 * | `error.inputCleared` | content-script 的 doSend（N244 搬进回执） | **没人** |
 * | `error.overlayGuardErrors` | overlay-watch（N249 搬进回执） | **没人** |
 * | `stepResult.diag` / `.serverError` / `.overlay` / `.output_oversize` | 执行器 | **没人** |
 * | `stepResult.retryAttempts` | 执行器（N255） | **没人** |
 *
 * 而真正会到达人眼的结构只有两处：
 *
 * 1. `execution.errors[0].message` —— 经 `recordRun()` 写进
 *    `chrome.storage.local["runHistory"]`，设置页「执行历史」直接显示；
 * 2. `execution.output`（产出正文）。
 *
 * ⇒ 所以「把证据搬到下一个内存对象」不等于「让人看得见」。N244 当年就是搬到
 *   `error` 上就结案了，而那个 error 在 catch 结束后就被丢掉。
 *
 * 本模块只做一件事：把这些字段拼成一句人话，交给调用方塞进 `stepResult.error`。
 * **它不新增字段** —— 再加一个没人读的键，只是把同一个坑挖深一格。
 *
 * ## 为什么不做成「自动收集 error 上的所有键」
 *
 * 反射式收集会把 `code` / `sendOutcome` 这类**给机器分流用**的字段也印给人看，
 * 那既没用又会随实现漂移。这里逐个显式列，改一个就要改一行，看得见。
 *
 * @module failure-notes
 */

/** 分隔符：一句话内部的并列项。 */
const SEP = "；";

/**
 * 生成失败附注。
 *
 * @param {object|null|undefined} error 失败对象（`_executeStep` 抓到的那个）
 * @param {{retryAttempts?: number, resumeAttempts?: number}} [extra]
 * @returns {string} 形如 `（A；B）`；没有任何可说的就返回空串
 */
export function failureNotes(error, { retryAttempts, resumeAttempts } = {}) {
  const notes = [];
  const e = error && typeof error === "object" ? error : {};

  // 「输入框后来确实被清空了」——站点自己的动作，比我们任何推断都硬。
  // 这条最容易被误读成「没发出去」，所以措辞里直接给出结论方向。
  if (e.inputCleared === true) {
    notes.push("输入框后来确实被清空 —— 消息很可能已经发出，只是没等到回复");
  }

  // 「等待期的遮挡检测自己炸了几次」——有次数就说明「没遮罩」这个结论不可信。
  if (Number.isInteger(e.overlayGuardErrors) && e.overlayGuardErrors > 0) {
    notes.push(
      `等待期遮挡检测自身报错 ${e.overlayGuardErrors} 次，本次「页面没有遮罩」的结论不可信`,
    );
  }

  // 续等次数：续等只是接着等同一个回复，**没有重发** —— 必须与「重试」分开说，
  // 否则「只发了 1 次、续等 2 次」会被写成「共尝试 2 次」。
  if (Number.isInteger(resumeAttempts) && resumeAttempts > 0) {
    notes.push(`已续等 ${resumeAttempts} 次（未重发提示词）`);
  }

  // 重试次数：1 次 = 没重试，不必吵。
  if (Number.isInteger(retryAttempts) && retryAttempts > 1) {
    notes.push(`共尝试 ${retryAttempts} 次`);
  }

  return notes.length === 0 ? "" : `（${notes.join(SEP)}）`;
}

/**
 * 把附注拼到文案末尾（幂等：已经拼过就不再拼）。
 *
 * 幂等很重要：`_executeStep` 可能在重试循环里多次改写 `stepResult.error`，
 * 万一将来有人把调用点挪进循环，重复拼会把文案糊成一团。
 *
 * @param {string} message 原始文案
 * @param {string} notes `failureNotes()` 的结果
 * @returns {string}
 */
export function withFailureNotes(message, notes) {
  const text = typeof message === "string" ? message : String(message ?? "");
  if (!notes) return text;
  if (text.includes(notes)) return text;
  return `${text}${notes}`;
}
