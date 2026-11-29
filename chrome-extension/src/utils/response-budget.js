/**
 * 「这次等回复最多等多久」的解析规则（台账 N254）
 *
 * ## 为什么单独成模块
 *
 * 这条规则此前散在 content-script 的两个 case 里，各写一遍
 * `message.config?.timeout ?? PLATFORM_RESPONSE_TIMEOUT[id]`，而**设置页的
 * 「执行超时」根本没进入这条链**：`applyExecutionSettings()` 把值写进
 * `packExecutor.options.timeout`，然后没有任何人读它 —— 那个控件是死的。
 *
 * 接线的时候发现规则本身也需要想清楚：三个来源分量不同。
 *
 * | 来源 | 谁写的 | 规则 |
 * |---|---|---|
 * | `perStep`（`config.timeout`） | Pack 步骤级显式声明 | **直接采用**，不被底线压 |
 * | `settings`（设置页全局值） | 用户粗调 | `max(它, 站点底线)` |
 * | 都没有 | —— | 站点底线（再没有就 60s） |
 *
 * ## 为什么 steps 与 settings 待遇不同
 *
 * 站点底线（`PLATFORM_RESPONSE_TIMEOUT`，多为 180s）是**真机证据**换来的：
 * chatglm 单步 170.7s、stepfun 恒在 60.369s 挂掉。它的职责是挡住
 * 「没人指定 ⇒ 静默落到 60s」这条历史坑。
 *
 * 但步骤级 `perStep` 是作者显式写的：他可能知道这一步只要 20 秒，也可能在做
 * 限时实验。拿底线覆盖它，等于把「显式声明」降级成「建议」。⇒ 显式优先。
 *
 * ## 为什么设置值只调大不调小（调小要留痕）
 *
 * 设置页默认 60s，而底线 180s。若让 60s 直接覆盖，当年那批「等不够」的故障
 * 会原样回来。所以调小会被挡住 —— 但**不许静默**：返回值里带 `clampedFrom`，
 * 调用方据此在回执与日志里说出来。
 *
 * @param {object} p
 * @param {*} [p.perStep]   Pack 步骤级显式超时（毫秒）
 * @param {*} [p.settings]  设置页的全局超时（毫秒）
 * @param {*} [p.siteFloor] 站点例外表的值；没有就传 undefined
 * @param {number} [p.fallback] 什么都没有时的兜底（默认 60000）
 * @returns {{ms: number, clampedFrom: number|null, source: 'step'|'settings'|'platform'}}
 */
export function resolveResponseBudget({ perStep, settings, siteFloor, fallback } = {}) {
  const num = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
  const floor = num(siteFloor) ?? num(fallback) ?? DEFAULT_RESPONSE_TIMEOUT_MS;

  // ① 步骤级显式声明：唯一能绕过站点底线的来源。
  const step = num(perStep);
  if (step !== null) return { ms: step, clampedFrom: null, source: "step" };

  // ② 设置页全局值：调大生效，调小被底线挡住（但如实回报被挡了多少）。
  const fromSettings = num(settings);
  if (fromSettings === null) return { ms: floor, clampedFrom: null, source: "platform" };
  if (fromSettings < floor) return { ms: floor, clampedFrom: fromSettings, source: "platform" };
  return { ms: fromSettings, clampedFrom: null, source: "settings" };
}

/**
 * 站点例外表**没收录**时的兜底上限。
 *
 * 这个数原本是 `handleSendToAI(prompt, timeout = 60000)` 的默认参数 —— 一个藏在
 * 参数列表里的魔法值：表里没有的站会**静默**变成 60 秒，不报错也不告警
 * （stepfun 就是这么在 60.369s 上挂了很多轮才被查出来的）。
 * 现在它显式出现在这里，解析函数是唯一入口。
 */
export const DEFAULT_RESPONSE_TIMEOUT_MS = 60000;
