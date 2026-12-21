/**
 * 设置页 · 浮层自动点击清单（2026-12-22）
 *
 * ## 这一节管什么
 *
 * 扩展遇到挡住输入框的浮层时，会按三类处置按钮：
 *
 *   - **可点** —— 明确无害的关闭 / 推迟 / 拒绝偏好（×、关闭、Not now、
 *     拒绝全部、仅必要、请勿使用、跳过引导…）；
 *   - **绝不点** —— 同意 / 接受 / 知道了 / 确认 / 继续 / 开启，以及订阅、
 *     支付、登录、分享、删除、发送反馈…（命中就停下回报「需要人工处理」）；
 *   - **看不懂** —— 一律不点，停下回报。
 *
 * 此前这三类的判据是**写死在代码里**的 ⇒ 每遇到一个新站点的浮层措辞
 * 就要改代码、发版、等用户升级。现在前两类变成这里的配置项。
 *
 * ## 用户能改什么、不能改什么
 *
 * - 能**追加**「可点」文案（解决新站点的无害措辞）；
 * - 能**追加**「绝不点」文案 / 正则（只能加严）；
 * - **不能删改内置清单**，也**不能**把同意类加进可点清单 ——
 *   内置的「绝不点」底线是代码常量，判定时**先于**可点清单生效，
 *   追加「同意」这类文案会被当场拒绝并在这里回报。
 *
 * @file
 */

import {
  OVERLAY_POLICY_STORAGE_KEY,
  DEFAULT_SAFE_CLOSE_LABELS,
  DEFAULT_BLOCKED_PATTERN_SOURCES,
  parsePolicyLines,
  formatPolicyLines,
  validateOverlayPolicy,
} from "./overlay-policy-shared.js";

const AREA = () => chrome?.storage?.sync ?? null;

/**
 * 把一段状态写到设置页的状态行。
 *
 * 语气走 theme.css 的 `.status.success` / `.status.warn`（与设置页其它状态行
 * 同一套色），所以这里切 class，不自己造颜色。
 *
 * @param {string} text
 * @param {"info"|"success"|"warn"} [tone="info"]
 */
function setStatus(text, tone = "info") {
  const el = document.getElementById("overlay-policy-status");
  if (!el) return;
  el.textContent = text;
  el.classList.remove("success", "warn");
  if (tone === "success") el.classList.add("success");
  if (tone === "warn") el.classList.add("warn");
}

/** 读一次已保存的配置并回填到输入框。 */
async function load() {
  const area = AREA();
  const safeEl = document.getElementById("overlay-safe-labels");
  const neverEl = document.getElementById("overlay-never-labels");
  const patternEl = document.getElementById("overlay-never-patterns");
  const builtinSafe = document.getElementById("overlay-builtin-safe");
  const builtinNever = document.getElementById("overlay-builtin-blocked");

  if (builtinSafe) builtinSafe.textContent = DEFAULT_SAFE_CLOSE_LABELS.join("、");
  if (builtinNever) builtinNever.textContent = DEFAULT_BLOCKED_PATTERN_SOURCES.join("\n");

  if (!area) {
    setStatus("读不到扩展存储（不在扩展页？）", "warn");
    return;
  }
  try {
    const result = await area.get(OVERLAY_POLICY_STORAGE_KEY);
    const raw = result?.[OVERLAY_POLICY_STORAGE_KEY] || {};
    if (safeEl) safeEl.value = formatPolicyLines(raw.safeCloseLabels || []);
    if (neverEl) neverEl.value = formatPolicyLines(raw.neverClickLabels || []);
    if (patternEl) patternEl.value = formatPolicyLines(raw.neverClickPatterns || []);
    setStatus("已读取当前配置");
  } catch (error) {
    setStatus(`读取失败：${error?.message || error}`, "warn");
  }
}

/** 保存配置。 */
async function save() {
  const area = AREA();
  if (!area) {
    setStatus("写不进扩展存储（不在扩展页？）", "warn");
    return;
  }
  const raw = {
    safeCloseLabels: parsePolicyLines(document.getElementById("overlay-safe-labels")?.value),
    neverClickLabels: parsePolicyLines(document.getElementById("overlay-never-labels")?.value),
    neverClickPatterns: parsePolicyLines(document.getElementById("overlay-never-patterns")?.value),
  };
  const { ok, errors } = validateOverlayPolicy(raw);
  if (!ok) {
    // 有被拒的条目 ⇒ **不保存**，并说清楚哪条没生效、为什么。
    setStatus(errors.map((e) => e.message).join("；"), "warn");
    return;
  }
  try {
    await area.set({ [OVERLAY_POLICY_STORAGE_KEY]: raw });
    setStatus("已保存。已打开的页面会在下次执行时用上新清单（不必刷新页面）", "success");
  } catch (error) {
    setStatus(`保存失败：${error?.message || error}`, "warn");
  }
}

/** 清掉配置 ⇒ 回到内置默认清单。 */
async function reset() {
  const area = AREA();
  if (!area) {
    setStatus("写不进扩展存储（不在扩展页？）", "warn");
    return;
  }
  try {
    await area.remove(OVERLAY_POLICY_STORAGE_KEY);
    await load();
    setStatus("已清除自定义，回到内置默认清单", "success");
  } catch (error) {
    setStatus(`清除失败：${error?.message || error}`, "warn");
  }
}

if (typeof document !== "undefined") {
  const start = () => {
    document.getElementById("overlay-policy-save")?.addEventListener("click", save);
    document.getElementById("overlay-policy-reset")?.addEventListener("click", reset);
    load();
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
}
