/**
 * 浮层动作策略 —— 设置页与内容脚本共用的**唯一事实源**
 *
 * ## 为什么这份清单要「可配置」
 *
 * 2026-12-21 收紧后，浮层按钮分三类：可点（关闭/推迟/拒绝偏好）、绝不点
 * （同意/授权/消费/危险）、看不懂（不点，回报「需要人工处理」）。
 * 前两类此前是**写死在 `src/content/overlay-watch.js` 里**的 ⇒ 每遇到一个新
 * 站点的浮层措辞就要改代码、发版、等用户升级。
 *
 * ⇒ 现在这两份清单搬到这里，成为**配置项**。
 *
 * ## 为什么放在 `public/`
 *
 * 与 `public/settings-shared.js` 同一个理由：设置页要把它当**运行时文件**
 * 加载（要显示内置默认值、要校验用户输入），内容脚本要在**构建期**把它内联
 * 进去（内容脚本不能 import `public/` 的运行时文件）。一份源文件、两个消费者。
 *
 * ## 不可放宽的不变量（★ 本文件最重要的一段）
 *
 * **「绝不点」清单不能被配置放宽到同意类。**
 *
 * 具体做法是三件事叠在一起：
 *
 *   1. 内置绝不点清单（`DEFAULT_BLOCKED_PATTERN_SOURCES`）是**代码常量**，
 *      任何配置都**删不掉**它 —— 配置只能**追加**，不能删改。
 *   2. 判定顺序是**绝不点优先**：内置底线 → 用户追加的绝不点 → 可点清单。
 *      ⇒ 用户把「同意」加进可点清单也没用，它在第 1 步就被拦下。
 *   3. 用户追加的可点文案在**装载时**就会被底线过滤一遍
 *      （命中底线的直接丢弃并回报），不给它进入运行时的机会。
 *
 * ⇒ 结论：**无论用户怎么配，默认与配置两种状态下都不可能点到同意类。**
 *
 * @file
 */

/**
 * 配置在 `chrome.storage.sync` 里的键名。
 *
 * 刻意**不**放进 `promptPackSettings`：设置页的主保存流程会把
 * `promptPackSettings` **整个覆写**（只带 platforms/execution 两个字段），
 * 放进去会被主保存流程顺手抹掉 ⇒ 改成平级的独立键，互不干扰。
 */
export const OVERLAY_POLICY_STORAGE_KEY = "overlayPolicy";

/** 浮层按钮的动作分类。 */
export const OVERLAY_ACTIONS = Object.freeze({
  /** 明确无害的关闭 / 推迟 / 拒绝偏好类 —— 可以自动点 */
  CLOSE: "close",
  /** 同意 / 授权 / 消费 / 危险 / 认证类 —— **绝不点** */
  BLOCKED: "blocked",
  /** 看不懂 —— 不点，停下来回报「需要人工处理」 */
  UNKNOWN: "unknown",
});

/**
 * 内置「可点」清单（**精确匹配**，不做子串匹配）。
 *
 * ⚠️ 精确匹配是刻意的：
 *   - 「关闭」若按子串匹配会命中「关闭账户」（不可逆）；
 *   - 「拒绝全部」若按子串匹配会命中「拒绝全部并继续」（含「继续」）。
 * ⇒ 子串匹配在这里只会带来误伤，一律用**整串**精确匹配。
 *
 * ⚠️ 本清单的值**逐字**等于 2026-12-21 收紧版（`e7f6576`）写死的那份，
 *   改动会被 `tests/overlay-policy-config.test.mjs` 的「冻结旧实现」对照
 *   用例当场抓住。
 */
export const DEFAULT_SAFE_CLOSE_LABELS = Object.freeze([
  // 关闭
  "×", "✕", "✖", "x", "关闭", "close", "close dialog", "关闭弹窗", "关闭对话框",
  // 推迟
  "not now", "later", "maybe later", "稍后再说", "以后再说", "下次再说", "稍后再看", "暂不",
  // 不再打扰（不是同意，只是别再弹）
  "不再显示", "不再提示",
  // 拒绝偏好（隐私 / 定位 / Cookie）
  "拒绝全部", "全部拒绝", "reject all", "仅必要", "仅必要 cookie", "仅使用必要的 cookie",
  "necessary only", "essential only", "请勿使用", "don't use", "do not use",
  // 退出引导（无副作用）
  "跳过", "skip", "跳过引导", "skip tour",
]);

/**
 * 内置「**绝不自动点**」清单（正则源码）。
 *
 * ⚠️ 这张表是「**宁可漏点、不可误点**」：宁可让执行停下来回报
 *   「需要人工处理」，也不能替用户同意条款、授权位置、订阅付费，
 *   更不能替用户删数据、退登录、点验证码。
 *
 * ⚠️ 它同时是**不可放宽的底线**（见文件头「不可放宽的不变量」）：
 *   配置只能追加，不能删改本表。
 *
 * ⚠️ 本表的**正则源码**逐字等于 `e7f6576` 写死的那三段正则的 `.source`。
 */
export const DEFAULT_BLOCKED_PATTERN_SOURCES = Object.freeze([
  // 同意 / 授权 / 承诺
  "同意|接受|采纳|准许|允许|授权|确认|确定|好的|好呀|知道了|已满\\s*1?8\\s*岁|18\\s*岁|继续|开始|体验|进入|开通|开启|启用",
  // 消费 / 账号 / 危险 / 认证
  "订阅|购买|支付|付款|升级|付费|登录|注册|验证码|分享|发送|反馈|删除|清空|举报|退出",
  "\\b(accept|accepted|agree|i agree|got it|okay|ok|yes|continue|allow|allowed|enable|upgrade|subscribe|buy|purchase|pay|login|log in|sign in|sign up|register|share|send|feedback|delete|remove|clear|confirm)\\b",
]);

/** 按钮文案超过这个长度就当说明文字，不当按钮。 */
const MAX_LABEL_LENGTH = 24;

/**
 * 归一化按钮文案：统一引号/空白、大小写。
 *
 * @param {string} text
 * @returns {string}
 */
export function normalizeActionLabel(text) {
  return String(text || "")
    .replace(/[‘’“”]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * 把任意输入整理成「去空、去重、保持顺序」的字符串数组。
 *
 * @param {*} raw
 * @returns {string[]}
 */
function toStringList(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const value = item.trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

/**
 * 内置底线（编译好的正则）。**不可被配置删改。**
 *
 * @type {RegExp[]}
 */
export const FLOOR_PATTERNS = Object.freeze(
  DEFAULT_BLOCKED_PATTERN_SOURCES.map((source) => Object.freeze(new RegExp(source))),
);

/**
 * 造一份策略。
 *
 * ## 三段结构
 *
 *   - `floorPatterns`     内置底线（代码常量，配置动不了）
 *   - `neverClickLabels`  用户追加的「绝不点」**精确文案**
 *   - `neverClickPatterns`用户追加的「绝不点」**正则源码**
 *   - `safeCloseLabels`   可点清单 = 内置 ∪ 用户追加
 *
 * ## 用户追加的可点文案会被底线过滤
 *
 * 追加「同意」「接受全部」这类文案 ⇒ **当场丢弃**并记进 `rejected`，
 * 设置页据此告诉用户「这 N 条没生效，因为它们属于同意类」。
 *
 * @param {object|null|undefined} raw - 用户配置（来自 chrome.storage.sync）
 * @returns {{
 *   floorPatterns: RegExp[],
 *   neverClickLabels: Set<string>,
 *   neverClickPatterns: RegExp[],
 *   safeCloseLabels: Set<string>,
 *   rejected: {safeCloseLabels: string[], neverClickPatterns: string[]}
 * }}
 */
export function buildOverlayPolicy(raw) {
  const source = raw && typeof raw === "object" ? raw : {};

  // ── 可点清单 = 内置 ∪ 用户追加（追加项要过底线）─────────────────────
  const safeCloseLabels = new Set(DEFAULT_SAFE_CLOSE_LABELS.map((label) => label.toLowerCase()));
  const rejectedSafeCloseLabels = [];
  for (const rawLabel of toStringList(source.safeCloseLabels)) {
    const label = normalizeActionLabel(rawLabel);
    if (!label) continue;
    if (FLOOR_PATTERNS.some((re) => re.test(label))) {
      rejectedSafeCloseLabels.push(rawLabel);
      continue;
    }
    safeCloseLabels.add(label);
  }

  // ── 用户追加的「绝不点」：精确文案 + 正则 ────────────────────────────
  const neverClickLabels = new Set();
  for (const rawLabel of toStringList(source.neverClickLabels)) {
    const label = normalizeActionLabel(rawLabel);
    if (label) neverClickLabels.add(label);
  }

  const neverClickPatterns = [];
  const rejectedNeverClickPatterns = [];
  for (const patternSource of toStringList(source.neverClickPatterns)) {
    try {
      neverClickPatterns.push(new RegExp(patternSource));
    } catch {
      // 正则写坏了 ⇒ 丢弃并回报，绝不让一条坏正则进来把整个判定搞崩
      rejectedNeverClickPatterns.push(patternSource);
    }
  }

  return {
    floorPatterns: [...FLOOR_PATTERNS],
    neverClickLabels,
    neverClickPatterns,
    safeCloseLabels,
    rejected: {
      safeCloseLabels: rejectedSafeCloseLabels,
      neverClickPatterns: rejectedNeverClickPatterns,
    },
  };
}

/** 默认策略（没有任何配置时的样子）。 */
export const DEFAULT_OVERLAY_POLICY = Object.freeze(buildOverlayPolicy(null));

/**
 * 判定一个按钮文案属于哪一类动作。
 *
 * ## 判定顺序（★ 顺序就是安全属性）
 *
 *   1. 文字太长 ⇒ unknown（说明文字，不是按钮）
 *   2. **内置底线命中 ⇒ blocked** —— 配置改不动它
 *   3. 用户追加的「绝不点」命中 ⇒ blocked
 *   4. 可点清单命中 ⇒ close
 *   5. 其余 ⇒ unknown
 *
 * ⚠️ 底线排在可点清单**前面**是关键：否则用户把「同意」加进可点清单
 *   就能点掉同意类 —— 那正是本文件要防的事。
 *
 * @param {string} text - 按钮文案（可见文字或 aria-label）
 * @param {object} [policy] - 策略对象（默认用内置默认策略）
 * @returns {"close"|"blocked"|"unknown"}
 */
export function classifyOverlayAction(text, policy = DEFAULT_OVERLAY_POLICY) {
  const label = normalizeActionLabel(text);
  if (!label) return OVERLAY_ACTIONS.UNKNOWN;
  if (label.length > MAX_LABEL_LENGTH) return OVERLAY_ACTIONS.UNKNOWN;

  // ① 内置底线（不可放宽）
  if (policy.floorPatterns.some((re) => re.test(label))) return OVERLAY_ACTIONS.BLOCKED;
  // ② 用户追加的「绝不点」（比可点清单优先 —— 加严方向）
  if (policy.neverClickLabels.has(label)) return OVERLAY_ACTIONS.BLOCKED;
  if (policy.neverClickPatterns.some((re) => re.test(label))) return OVERLAY_ACTIONS.BLOCKED;
  // ③ 可点清单
  if (policy.safeCloseLabels.has(label)) return OVERLAY_ACTIONS.CLOSE;
  return OVERLAY_ACTIONS.UNKNOWN;
}

/**
 * 把设置页的多行文本框内容解析成配置数组。
 *
 * 一行一条；`#` 开头是注释；空行忽略。
 *
 * @param {string} text
 * @returns {string[]}
 */
export function parsePolicyLines(text) {
  return String(text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
}

/**
 * 把配置数组渲染回多行文本（设置页回填用）。
 *
 * @param {string[]} list
 * @returns {string}
 */
export function formatPolicyLines(list) {
  return (list || []).join("\n");
}

/**
 * 校验一份用户配置能不能用，并把「被底线拒绝的条目」报出来。
 *
 * @param {object} raw
 * @returns {{ok: boolean, policy: object, errors: Array<{field: string, message: string}>}}
 */
export function validateOverlayPolicy(raw) {
  const errors = [];
  const source = raw && typeof raw === "object" ? raw : {};
  for (const field of ["safeCloseLabels", "neverClickLabels", "neverClickPatterns"]) {
    if (source[field] !== undefined && !Array.isArray(source[field])) {
      errors.push({ field, message: `${field} 必须是数组` });
    }
  }
  const policy = buildOverlayPolicy(source);
  for (const label of policy.rejected.safeCloseLabels) {
    errors.push({
      field: "safeCloseLabels",
      message: `「${label}」属于同意/授权类，不能加进可点清单（已被忽略）`,
    });
  }
  for (const pattern of policy.rejected.neverClickPatterns) {
    errors.push({ field: "neverClickPatterns", message: `正则「${pattern}」写坏了，已忽略` });
  }
  return { ok: errors.length === 0, policy, errors };
}
