/**
 * 超时错误 → 重试策略的契约（台账 N247）
 *
 * ## 这份测试守的是什么
 *
 * `failureStrategy` 对**新路径**（content-script 的判据通道）判断正确，
 * 但它靠的是 `buildTimeoutError` 里那一行：
 *
 *     error.code = verdict.code || RESPONSE_TIMEOUT_CODE;
 *
 * 也就是说「未知结果不许重发」这条安全语义，**整条都押在一个 `||` 上**。
 * 而 `retry-policy.js` 里那条看起来像第二道防线的文案兜底 `LEGACY_TIMEOUT_RE`
 * 是**锚尾**正则（`/(?:^|: )Response timeout$/`），新路径的消息一律长成
 * `Response timeout（…）`，后面还可能拼上平台限定语 —— **永远不会命中它**。
 *
 * 结论：看起来两道防线，实际只有一道，而且没人知道。
 *
 * ## 为什么不改写文案兜底去「真正兜住」
 *
 * 让 `LEGACY_TIMEOUT_RE` 也匹配 `Response timeout（…）` 是可行的，但那会把
 * **老路径的收窄策略作废**：当年收窄成锚尾正是为了不让一句
 * 「Response timeout 后我改了选择器」被误判成超时（见 retry-policy.js 文件头）。
 * 放宽这条正则等于用「一个模糊兜底」换「两个精确判据」，方向是错的。
 *
 * 正确的做法是**承认只有一道防线，并把它钉住**：新路径必须自带 code。
 *
 * ## 为什么这份测试直接 import 生产函数
 *
 * 第一版这里是**复刻**了一遍 content-script 的构造（`new Error(...)` + 两行赋值）。
 * 变异验证当场露馅：把生产里那个 `|| RESPONSE_TIMEOUT_CODE` 删掉，
 * 复刻出来的用例**照样全绿** —— 它验的是复刻品。这与 N245/H-19 的
 * 「影子实现」是同一种病，只是长在测试里。
 *
 * ⇒ 构造已收进 `retry-policy.buildTimeoutError`，生产与测试调同一份。
 *   第 1 条再加一条静态断言，禁止 content-script 把这个构造重新抄回去。
 *
 * @file
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

import {
  FAILURE_STRATEGY,
  RESPONSE_TIMEOUT_CODE,
  buildTimeoutError,
  classifySendOutcome,
  failureStrategy,
} from "../src/utils/retry-policy.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = resolve(HERE, "..");

test("content-script 必须调用共享构造函数，不许自己再拼一个", () => {
  const src = readFileSync(resolve(EXT_ROOT, "src/content/content-script.js"), "utf8");

  assert.match(
    src,
    /buildTimeoutError\(verdict,\s*unverifiedHint\)/,
    "content-script 不再调用 buildTimeoutError —— 超时错误必须由生产与测试共用同一份构造",
  );

  // 反向：如果又出现「手拼 message + 单独赋 code」，说明构造被抄回去了。
  assert.doesNotMatch(
    src,
    /error\.code\s*=\s*verdict\.code/,
    "content-script 又开始自己给 error.code 赋值了 —— 请改回 buildTimeoutError，\n" +
      "否则测试验的是复刻品，不是生产（N247 的原始故障形态）",
  );
});

test("buildTimeoutError 必须给 unknown 兜上 RESPONSE_TIMEOUT 码", () => {
  const verdict = classifySendOutcome({ initialCount: 2, currentCount: 2, composerText: "" });
  assert.equal(verdict.code, null, "前提：classifySendOutcome 对 unknown 返回 null");

  const error = buildTimeoutError(verdict);
  assert.equal(
    error.code,
    RESPONSE_TIMEOUT_CODE,
    "unknown 的 code 没被兜成 RESPONSE_TIMEOUT ⇒ 会落到 RETRY ⇒ 重复提问",
  );
  assert.equal(error.sendOutcome, "unknown", "sendOutcome 必须随信封带出去");
});

test("四种发送结论各自的分流必须是这三种，且只可能是这三种", () => {
  const cases = [
    {
      name: "submitted（有新消息，只是没等到成品）",
      params: { initialCount: 1, currentCount: 2, composerText: "" },
      expect: FAILURE_STRATEGY.RESUME_WAIT,
    },
    {
      name: "not-submitted（没新消息 + 输入框原文还在）",
      params: { initialCount: 2, currentCount: 2, composerText: "原文还在" },
      expect: FAILURE_STRATEGY.FAIL,
    },
    {
      name: "unknown（输入框已清空，看不见新消息）",
      params: { initialCount: 2, currentCount: 2, composerText: "" },
      expect: FAILURE_STRATEGY.RESUME_WAIT,
    },
    {
      name: "unknown（读不到输入框）",
      params: { initialCount: 2, currentCount: 2, composerText: null },
      expect: FAILURE_STRATEGY.RESUME_WAIT,
    },
    {
      name: "site-stuck（站点自己说还在准备）",
      params: {
        initialCount: 2,
        currentCount: 2,
        composerText: "",
        generationStuck: { text: "正在准备资源" },
      },
      expect: FAILURE_STRATEGY.FAIL,
    },
  ];

  for (const c of cases) {
    const verdict = classifySendOutcome(c.params);
    const got = failureStrategy(buildTimeoutError(verdict));
    assert.equal(got, c.expect, `${c.name} 应走 ${c.expect}，实际走了 ${got}`);
  }
});

test("unknown 绝不允许重发 —— 宁可续等，也不能把同一句提示词再发一次", () => {
  // 单独一条，因为它是最贵的错误：重发的后果是会话里留重复提问 + 烧双倍额度，
  // 而且用户看到的只是「回答好像出现了两次」，根本联想不到是我们重发了。
  for (const composerText of ["", null]) {
    const verdict = classifySendOutcome({ initialCount: 3, currentCount: 3, composerText });
    const strategy = failureStrategy(buildTimeoutError(verdict));
    assert.notEqual(
      strategy,
      FAILURE_STRATEGY.RETRY,
      `unknown 结果走了 RETRY（composerText=${JSON.stringify(composerText)}）`,
    );
  }
});

test("匿名构造（漏掉 code 兜底）的 unknown 会退化成 RETRY —— 说明那个 || 不可省", () => {
  // 不是在描述期望行为，而是留一份「反面样本」：一旦有人手拼错误又忘了兜底，
  // 后果就是这里这个 RETRY。第 2 条测试守的是正确形状，这条守的是「错的样子长什么样」。
  const verdict = classifySendOutcome({ initialCount: 2, currentCount: 2, composerText: "" });
  const bare = new Error(`Response timeout（${verdict.why}）`);
  bare.code = verdict.code; // null —— 模拟漏掉那一行

  assert.equal(bare.code, null);
  assert.equal(failureStrategy(bare), FAILURE_STRATEGY.RETRY);
});

test("文案兜底只覆盖老路径（锚尾），新格式一律不命中", () => {
  // 老路径：adapter-utils 的 waitForResponseGeneric 抛 `label: Response timeout`
  const legacy = new Error("duck.ai: Response timeout");
  assert.equal(failureStrategy(legacy), FAILURE_STRATEGY.RESUME_WAIT);

  // 新格式：括号后缀 ⇒ 不命中锚尾正则。这条钉住的是「别再指望它兜新路径」。
  const newShape = new Error("Response timeout（消息数停在 2，输入框已清空，不猜）");
  assert.equal(
    failureStrategy(newShape),
    FAILURE_STRATEGY.RETRY,
    "锚尾兜底开始匹配新格式了 —— 请确认这是有意的（会推翻当年的收窄理由）",
  );

  // 拼了平台限定语的双重不命中（H-09 之后 duck 的文案就长这样）
  const withHint = new Error(
    "Response timeout（消息数停在 2，不猜）；该平台回复侧容器尚未真机取证，取回内容可能不完整",
  );
  assert.equal(failureStrategy(withHint), FAILURE_STRATEGY.RETRY);
});
