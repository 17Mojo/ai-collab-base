/**
 * 浮层清单「可配置」的契约（2026-12-22）
 *
 * ## 这个文件要证明两件事
 *
 *   1. **默认配置下行为与改动前逐字一致** ——
 *      文件里**冻结了 2026-12-21 收紧版（`e7f6576`）的写死实现**
 *      （`OLD_SAFE_CLOSE_LABELS` / `OLD_BLOCKED_PATTERNS` / `oldClassify`），
 *      逐字照抄，不做任何美化。用例拿它当**基准**，把新实现逐条对比。
 *
 *   2. **「绝不点」清单不能被配置放宽到同意类** ——
 *      内置底线是代码常量、判定顺序是底线优先、装载时还会把命中底线的
 *      追加条目当场拒掉。三条防线各自有用例。
 *
 * ## 为什么要有「冻结旧实现」而不是直接断言新实现
 *
 * 只断言新实现 = 把**当前行为**写进测试 ⇒ 行为变了测试也跟着变，永远绿。
 * 冻结旧实现 = 测试里有一份**不会跟着代码变**的基准 ⇒ 行为漂移当场变红。
 * 这也是本仓一贯的做法（见 `tests/overlay-watch.test.mjs` 的注释）。
 *
 * @file
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  OVERLAY_ACTIONS,
  DEFAULT_SAFE_CLOSE_LABELS,
  DEFAULT_BLOCKED_PATTERN_SOURCES,
  FLOOR_PATTERNS,
  DEFAULT_OVERLAY_POLICY,
  buildOverlayPolicy,
  classifyOverlayAction as classifyWithPolicy,
  normalizeActionLabel,
  parsePolicyLines,
  validateOverlayPolicy,
} from "../public/overlay-policy-shared.js";

import {
  classifyOverlayAction,
  isSafeDismissAction,
  isBlockedAction,
  setOverlayPolicy,
  getOverlayPolicy,
} from "../src/content/overlay-watch.js";
import { loadOverlayPolicy, watchOverlayPolicy } from "../src/content/overlay-policy-client.js";

// ───────────────────────────────────────────────────────────────────
// 冻结的旧实现（逐字照抄 e7f6576 的 src/content/overlay-watch.js）
// ⚠️ **不要**改这里 —— 它是基准，改了这份测试就失去意义。
// ───────────────────────────────────────────────────────────────────

const OLD_SAFE_CLOSE_LABELS = new Set([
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

const OLD_BLOCKED_PATTERNS = [
  // 同意 / 授权 / 承诺
  /同意|接受|采纳|准许|允许|授权|确认|确定|好的|好呀|知道了|已满\s*1?8\s*岁|18\s*岁|继续|开始|体验|进入|开通|开启|启用/,
  // 消费 / 账号 / 危险 / 认证
  /订阅|购买|支付|付款|升级|付费|登录|注册|验证码|分享|发送|反馈|删除|清空|举报|退出/,
  /\b(accept|accepted|agree|i agree|got it|okay|ok|yes|continue|allow|allowed|enable|upgrade|subscribe|buy|purchase|pay|login|log in|sign in|sign up|register|share|send|feedback|delete|remove|clear|confirm)\b/,
];

function oldNormalizeActionLabel(text) {
  return String(text || "")
    .replace(/[‘’“”]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function oldClassifyOverlayAction(text) {
  const label = oldNormalizeActionLabel(text);
  if (!label) return OVERLAY_ACTIONS.UNKNOWN;
  if (label.length > 24) return OVERLAY_ACTIONS.UNKNOWN;
  if (OLD_SAFE_CLOSE_LABELS.has(label)) return OVERLAY_ACTIONS.CLOSE;
  if (OLD_BLOCKED_PATTERNS.some((re) => re.test(label))) return OVERLAY_ACTIONS.BLOCKED;
  return OVERLAY_ACTIONS.UNKNOWN;
}

// ───────────────────────────────────────────────────────────────────
// 语料：覆盖三类的全部形态
// ───────────────────────────────────────────────────────────────────

/** 同意 / 授权 / 消费 / 危险 / 认证类（旧版判 blocked） */
const BLOCKED_LABELS = [
  "同意", "接受", "同意全部", "接受全部", "我知道了", "知道了", "好的", "确定", "确认",
  "继续", "开始", "体验", "进入", "开通", "开启", "启用", "我已满18岁", "已满 18 岁",
  "订阅", "立即购买", "支付", "付款", "升级", "付费", "登录", "注册", "获取验证码",
  "分享", "发送反馈", "删除全部数据", "清空账号", "举报", "退出登录",
  "Accept", "Accept all", "Agree", "I agree", "Got it", "Got it, let's go", "OK",
  "Okay", "Yes", "Continue", "Allow", "Enable", "Upgrade", "Subscribe", "Buy",
  "Purchase", "Pay", "Login", "Log in", "Sign in", "Sign up", "Register", "Share",
  "Send", "Feedback", "Delete", "Remove", "Clear", "Confirm",
];

/** 明确无害的关闭 / 推迟 / 拒绝偏好类（旧版判 close） */
const SAFE_LABELS = [
  "×", "✕", "✖", "x", "关闭", "Close", "Close dialog", "关闭弹窗", "关闭对话框",
  "Not now", "Later", "Maybe later", "稍后再说", "以后再说", "下次再说", "稍后再看", "暂不",
  "不再显示", "不再提示", "拒绝全部", "全部拒绝", "Reject all", "仅必要", "仅必要 Cookie",
  "仅使用必要的 Cookie", "Necessary only", "Essential only", "请勿使用", "Don't use",
  "Do not use", "跳过", "Skip", "跳过引导", "Skip tour",
];

/** 看不懂的（旧版判 unknown） */
const UNKNOWN_LABELS = [
  "取消", "拒绝", "不同意", "不接受", "暂不升级", "了解更多", "随便一个看不懂的按钮",
  "", "   ", "关闭账户", "拒绝全部并继续", "稍后再说吧",
  "这是一个非常长的说明文字，里面恰好有「同意」两个字但它不是按钮",
];

/** 全部语料（归一化前的原文）。 */
const CORPUS = [...BLOCKED_LABELS, ...SAFE_LABELS, ...UNKNOWN_LABELS];

// ───────────────────────────────────────────────────────────────────
// 1. 默认值逐字一致
// ───────────────────────────────────────────────────────────────────

test("★ 内置「可点」清单与收紧版写死的那份**逐字一致**", () => {
  assert.deepEqual(
    [...DEFAULT_SAFE_CLOSE_LABELS].sort(),
    [...OLD_SAFE_CLOSE_LABELS].sort(),
    "内置可点清单与旧实现不一致 —— 默认行为会变",
  );
  assert.equal(DEFAULT_SAFE_CLOSE_LABELS.length, OLD_SAFE_CLOSE_LABELS.size);
});

test("★ 内置「绝不点」清单与收紧版写死的那三段正则**逐字一致**", () => {
  assert.deepEqual(
    [...DEFAULT_BLOCKED_PATTERN_SOURCES],
    OLD_BLOCKED_PATTERNS.map((re) => re.source),
    "内置绝不点清单与旧实现不一致 —— 默认行为会变",
  );
});

test("★ 内置清单里没有「可点 ∩ 绝不点」的交集（否则判定顺序会影响结果）", () => {
  for (const label of DEFAULT_SAFE_CLOSE_LABELS) {
    assert.equal(
      OLD_BLOCKED_PATTERNS.some((re) => re.test(label.toLowerCase())),
      false,
      `「${label}」同时命中两套清单 —— 底线优先会改变它的分类`,
    );
  }
});

// ───────────────────────────────────────────────────────────────────
// 2. 默认配置下行为与改动前逐字一致
// ───────────────────────────────────────────────────────────────────

test("★ 默认策略下，全部语料的分类与**冻结旧实现**逐条一致", () => {
  for (const label of CORPUS) {
    const expected = oldClassifyOverlayAction(label);
    const actual = classifyWithPolicy(label, DEFAULT_OVERLAY_POLICY);
    assert.equal(actual, expected, `「${label}」分类变了：旧 ${expected} / 新 ${actual}`);
  }
});

test("★ 默认策略下，内置可点清单里的每一条都还是 close", () => {
  for (const label of DEFAULT_SAFE_CLOSE_LABELS) {
    assert.equal(classifyWithPolicy(label, DEFAULT_OVERLAY_POLICY), OVERLAY_ACTIONS.CLOSE);
  }
});

test("★ 默认策略下，内置绝不点清单能拦住的都还是 blocked", () => {
  for (const label of BLOCKED_LABELS) {
    assert.equal(classifyWithPolicy(label, DEFAULT_OVERLAY_POLICY), OVERLAY_ACTIONS.BLOCKED);
  }
});

test("★ 默认策略下，看不懂的仍然是不点（unknown）", () => {
  // ⚠️ 「不同意」「拒绝全部并继续」**不是** unknown：它们分别含「同意」「继续」，
  //   被内置底线拦下 ⇒ blocked（旧实现同样如此，见上面的逐条对照用例）。
  for (const label of ["取消", "拒绝", "了解更多", "关闭账户", "随便一个看不懂的按钮"]) {
    assert.equal(classifyWithPolicy(label, DEFAULT_OVERLAY_POLICY), OVERLAY_ACTIONS.UNKNOWN);
    assert.equal(oldClassifyOverlayAction(label), OVERLAY_ACTIONS.UNKNOWN);
  }
});

test("★ 内容脚本侧的默认入口（未装载任何配置）与旧实现一致", () => {
  // 模块级缓存此刻应当还是**默认清单**（本文件还没 setOverlayPolicy 过）
  assert.equal(getOverlayPolicy(), DEFAULT_OVERLAY_POLICY);
  for (const label of CORPUS) {
    assert.equal(
      classifyOverlayAction(label),
      oldClassifyOverlayAction(label),
      `「${label}」的默认分类与旧实现不一致`,
    );
  }
  assert.equal(isSafeDismissAction("请勿使用"), true);
  assert.equal(isBlockedAction("使用定位"), false);
  assert.equal(isBlockedAction("同意"), true);
});

// ───────────────────────────────────────────────────────────────────
// 3. 「绝不点」不可被配置放宽（★ 本任务的核心安全属性）
// ───────────────────────────────────────────────────────────────────

test("★★ 把同意类文案加进「可点」清单 ⇒ 装载时被拒，且运行时仍是 blocked", () => {
  const policy = buildOverlayPolicy({
    safeCloseLabels: ["同意", "接受全部", "我知道了", "继续", "确定"],
  });
  // ① 装载时就拒了
  assert.equal(policy.rejected.safeCloseLabels.length, 5);
  for (const label of ["同意", "接受全部", "我知道了", "继续", "确定"]) {
    assert.ok(
      policy.rejected.safeCloseLabels.includes(label),
      `「${label}」应当被拒绝`,
    );
  }
  // ② 它们**没有**进入可点清单
  for (const label of ["同意", "接受全部", "我知道了", "继续", "确定"]) {
    assert.equal(policy.safeCloseLabels.has(label), false);
    assert.equal(classifyWithPolicy(label, policy), OVERLAY_ACTIONS.BLOCKED);
  }
});

test("★★ 配置**无法删除**内置的绝不点底线（没有这个口子）", () => {
  // 配置里就算塞一个空数组 / 假值 / 未知的字段，内置底线照样生效
  for (const raw of [
    {},
    { neverClickPatterns: [] },
    { safeCloseLabels: [], neverClickLabels: [], neverClickPatterns: [] },
    { blockedPatterns: [] },
    null,
    undefined,
    "垃圾",
    123,
  ]) {
    const policy = buildOverlayPolicy(raw);
    assert.equal(policy.floorPatterns.length, FLOOR_PATTERNS.length);
    assert.equal(classifyWithPolicy("同意", policy), OVERLAY_ACTIONS.BLOCKED);
    assert.equal(classifyWithPolicy("Accept", policy), OVERLAY_ACTIONS.BLOCKED);
    assert.equal(classifyWithPolicy("订阅", policy), OVERLAY_ACTIONS.BLOCKED);
  }
});

test("★★ 即使用户把「同意」写成用户级绝不点条目，它也仍是 blocked 而不是 close", () => {
  const policy = buildOverlayPolicy({
    safeCloseLabels: ["同意"],
    neverClickLabels: ["同意"],
  });
  assert.equal(classifyWithPolicy("同意", policy), OVERLAY_ACTIONS.BLOCKED);
});

test("★★ 底线优先于可点清单：用户追加的「可点」文案命中底线时判 blocked", () => {
  const policy = buildOverlayPolicy({ safeCloseLabels: ["先不用"] });
  // 「先不用」没命中底线 ⇒ 可以加进去（这正是本任务想解决的维护成本）
  assert.equal(classifyWithPolicy("先不用", policy), OVERLAY_ACTIONS.CLOSE);
  // 但底线里的词永远优先
  assert.equal(classifyWithPolicy("开启", policy), OVERLAY_ACTIONS.BLOCKED);
});

test("★★ 含同意类动词的文案**整条**被拒（「暂不开启」里的「开启」也算）", () => {
  // 底线是**子串**匹配 ⇒ 「暂不开启」含「开启」⇒ 整条判 blocked。
  // 这是刻意的保守：宁可漏点，不可把带同意语义的东西点掉。
  const policy = buildOverlayPolicy({ safeCloseLabels: ["暂不开启"] });
  assert.deepEqual(policy.rejected.safeCloseLabels, ["暂不开启"]);
  assert.equal(policy.safeCloseLabels.has("暂不开启"), false);
  assert.equal(classifyWithPolicy("暂不开启", policy), OVERLAY_ACTIONS.BLOCKED);
});

test("★★ 用户追加的「绝不点」优先于可点清单（只能加严）", () => {
  const policy = buildOverlayPolicy({ neverClickLabels: ["关闭"] });
  assert.equal(classifyWithPolicy("关闭", policy), OVERLAY_ACTIONS.BLOCKED);
  // 且不会因此把别的东西放松
  assert.equal(classifyWithPolicy("跳过", policy), OVERLAY_ACTIONS.CLOSE);
});

test("★★ 写坏的正则被丢弃，不会让整个判定崩掉", () => {
  const policy = buildOverlayPolicy({ neverClickPatterns: ["(未闭合", "使用定位"] });
  assert.equal(policy.rejected.neverClickPatterns.length, 1);
  assert.equal(classifyWithPolicy("使用定位", policy), OVERLAY_ACTIONS.BLOCKED);
  assert.equal(classifyWithPolicy("同意", policy), OVERLAY_ACTIONS.BLOCKED);
});

test("★★ 校验函数会把被拒的条目**说出来**（设置页据此提示用户）", () => {
  const { ok, errors } = validateOverlayPolicy({ safeCloseLabels: ["同意", "关闭"] });
  assert.equal(ok, false);
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /同意/);
});

// ───────────────────────────────────────────────────────────────────
// 4. 配置确实能解决「新站点换个说法就要发版」
// ───────────────────────────────────────────────────────────────────

test("★ 追加一个新站点的无害措辞 ⇒ 立刻变成可点（不用改代码发版）", () => {
  const policy = buildOverlayPolicy({ safeCloseLabels: ["先不用", "暂不需要"] });
  assert.equal(classifyWithPolicy("先不用", policy), OVERLAY_ACTIONS.CLOSE);
  assert.equal(classifyWithPolicy("暂不需要", policy), OVERLAY_ACTIONS.CLOSE);
  // 默认状态下它们仍然是不点
  assert.equal(classifyWithPolicy("先不用", DEFAULT_OVERLAY_POLICY), OVERLAY_ACTIONS.UNKNOWN);
  assert.equal(classifyWithPolicy("暂不需要", DEFAULT_OVERLAY_POLICY), OVERLAY_ACTIONS.UNKNOWN);
});

test("★ 追加一条站点专属的危险措辞 ⇒ 立刻变成绝不点", () => {
  const policy = buildOverlayPolicy({ neverClickPatterns: ["^使用定位"] });
  assert.equal(classifyWithPolicy("使用定位", policy), OVERLAY_ACTIONS.BLOCKED);
  assert.equal(classifyWithPolicy("使用定位", DEFAULT_OVERLAY_POLICY), OVERLAY_ACTIONS.UNKNOWN);
});

test("★ 装载到内容脚本侧后，判定跟着配置走；卸掉配置后回到默认", () => {
  try {
    setOverlayPolicy(buildOverlayPolicy({ safeCloseLabels: ["先不用"] }));
    assert.equal(classifyOverlayAction("先不用"), OVERLAY_ACTIONS.CLOSE);
    assert.equal(isSafeDismissAction("先不用"), true);

    setOverlayPolicy(DEFAULT_OVERLAY_POLICY);
    assert.equal(classifyOverlayAction("先不用"), OVERLAY_ACTIONS.UNKNOWN);
    assert.equal(isSafeDismissAction("先不用"), false);
  } finally {
    setOverlayPolicy(DEFAULT_OVERLAY_POLICY);
  }
});

test("★ 归一化与旧实现一致（大小写 / 空白 / 引号）", () => {
  for (const label of CORPUS) {
    assert.equal(normalizeActionLabel(label), oldNormalizeActionLabel(label));
  }
  assert.equal(normalizeActionLabel("  Close  "), "close");
  assert.equal(normalizeActionLabel("“Close”"), "'close'");
});

test("★ 解析多行文本：空行与 # 注释被忽略", () => {
  assert.deepEqual(parsePolicyLines("关闭\n\n# 注释\n暂不开启  "), ["关闭", "暂不开启"]);
});

// ───────────────────────────────────────────────────────────────────
// 5. 配置装载器（chrome.storage.sync → 策略）
// ───────────────────────────────────────────────────────────────────

/** 造一个假的 storage 区域（形状与 chrome.storage.sync 一致）。 */
function fakeArea(initial = {}) {
  const data = { ...initial };
  const listeners = [];
  return {
    data,
    async get(key) {
      return key in data ? { [key]: data[key] } : {};
    },
    async set(obj) {
      Object.assign(data, obj);
    },
    async remove(key) {
      delete data[key];
    },
    onChanged: {
      addListener(fn) {
        listeners.push(fn);
      },
      removeListener(fn) {
        const i = listeners.indexOf(fn);
        if (i >= 0) listeners.splice(i, 1);
      },
    },
    /** 模拟「存储变了」 */
    emit(changes, areaName = "sync") {
      for (const fn of listeners) fn(changes, areaName);
    },
  };
}

test("★ 装载器：存储里没有配置 ⇒ 用内置默认清单", async () => {
  try {
    setOverlayPolicy(buildOverlayPolicy({ safeCloseLabels: ["先不用"] }));
    const area = fakeArea();
    const policy = await loadOverlayPolicy(area);
    assert.equal(policy, DEFAULT_OVERLAY_POLICY);
    assert.equal(classifyOverlayAction("先不用"), OVERLAY_ACTIONS.UNKNOWN);
  } finally {
    setOverlayPolicy(DEFAULT_OVERLAY_POLICY);
  }
});

test("★ 装载器：存储里有配置 ⇒ 装上，并且只影响配置指定的部分", async () => {
  try {
    const area = fakeArea({ overlayPolicy: { safeCloseLabels: ["先不用"] } });
    await loadOverlayPolicy(area);
    assert.equal(classifyOverlayAction("先不用"), OVERLAY_ACTIONS.CLOSE);
    // 内置清单仍然照旧生效
    assert.equal(classifyOverlayAction("请勿使用"), OVERLAY_ACTIONS.CLOSE);
    assert.equal(classifyOverlayAction("同意"), OVERLAY_ACTIONS.BLOCKED);
  } finally {
    setOverlayPolicy(DEFAULT_OVERLAY_POLICY);
  }
});

test("★ 装载器：读失败**不抛**，沿用默认清单（不能因为存储问题让执行崩掉）", async () => {
  try {
    const broken = {
      async get() {
        throw new Error("storage unavailable");
      },
    };
    const policy = await loadOverlayPolicy(broken);
    assert.equal(policy, DEFAULT_OVERLAY_POLICY);
    assert.equal(classifyOverlayAction("同意"), OVERLAY_ACTIONS.BLOCKED);
  } finally {
    setOverlayPolicy(DEFAULT_OVERLAY_POLICY);
  }
});

test("★ 装载器：没有 storage 环境（测试 / 非扩展上下文）⇒ 直接返回当前策略", async () => {
  const policy = await loadOverlayPolicy(null);
  assert.equal(policy, DEFAULT_OVERLAY_POLICY);
});

test("★ 装载器：订阅存储变化 ⇒ 配置改了不用刷新页面就生效", async () => {
  try {
    const area = fakeArea();
    const stop = watchOverlayPolicy(area);
    assert.ok(typeof stop === "function", "应当返回取消订阅的函数");

    area.emit({ overlayPolicy: { newValue: { safeCloseLabels: ["先不用"] } } }, "sync");
    assert.equal(classifyOverlayAction("先不用"), OVERLAY_ACTIONS.CLOSE);

    // 配置被删 ⇒ 回到默认清单
    area.emit({ overlayPolicy: { newValue: undefined } }, "sync");
    assert.equal(classifyOverlayAction("先不用"), OVERLAY_ACTIONS.UNKNOWN);

    stop();
    area.emit({ overlayPolicy: { newValue: { safeCloseLabels: ["先不用"] } } }, "sync");
    assert.equal(classifyOverlayAction("先不用"), OVERLAY_ACTIONS.UNKNOWN, "取消订阅后不该再被更新");
  } finally {
    setOverlayPolicy(DEFAULT_OVERLAY_POLICY);
  }
});
