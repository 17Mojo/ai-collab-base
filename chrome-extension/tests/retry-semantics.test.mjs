/**
 * 超时不许重发 —— 台账 N21 的根治守护
 *
 * ## 缺陷长什么样
 *
 * `_executeStep` 的 catch 里原本是一段**不看错误语义**的重试：
 * 失败了就再跑一遍这一步。对 AI 步骤来说「再跑一遍」= 把同一句提示词
 * **再发一次**。
 *
 * 而 `Response timeout` 的语义是「**已经发出去了**，只是没等到回复」。
 * 于是重试把它放大成：会话里多一条**重复提问**、AI 再答一遍、烧双倍额度。
 * 用户看到的是「AI 怎么回了我两遍」。
 *
 * 证据长这样（2026-11-11 chatglm，RMR-2026-11-11-03）：
 *   step_2 用了 170.7s ≈ 60 + 60 + 50.7
 *   step_7 用了 151.3s ≈ 60 + 60 + 31.3
 *   errors 却是空的 ⇒ 中途至少重发过一次，只是重发后碰巧等到了回复。
 * 也就是说：**它一直没报错，所以一直没人发现**。
 *
 * ## 这份测试钉什么
 *
 * 三条，缺一条修法就是假的：
 *   1. 超时后 `SEND_TO_AI` **只出现一次**，后面跟的是 `WAIT_FOR_RESPONSE`；
 *   2. 续等必须带上**发送前**的 `baselineCount`（不带就是重新数，
 *      而重新数会让 `countGrew` 恒 false —— 白等满一个超时窗口）；
 *   3. 别的失败（输入框没找到之类）**照样重试** —— 别为了修超时把重试一起废了。
 *
 * 另外钉一条边界：广播投递（不知道目标标签页）时宁可失败也不重发，
 * 因为重发是**确定的**副作用，等不到只是慢。
 *
 * 用法：node --test tests/retry-semantics.test.mjs（run-tests.mjs 会自动收）
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  FAILURE_STRATEGY,
  SEND_NOT_SUBMITTED_CODE,
  SEND_OUTCOME,
  classifySendOutcome,
  failureStrategy,
  resolveBaselineContent,
  resolveInitialCount,
} from "../src/utils/retry-policy.js";
import {
  ECHO_CONTENT,
  loadServiceWorker,
} from "./helpers/service-worker-harness.mjs";

/**
 * 只跑一个 AI 步骤的 Pack。
 *
 * `retries: 1` 而不是默认 3：每条断言都要等一次 retryDelay（1 秒），
 * 3 次就是 3 秒，而这里要验的是**重试干了什么**，不是重试了几次。
 */
const AI_PACK = {
  metadata: { pack_id: "retry-semantics", pack_name: "超时语义分流" },
  workflow: {
    steps: [
      {
        id: "step_ai",
        type: "ai",
        prompt_template: "你好",
        retries: 1,
      },
    ],
  },
};

/** 内容脚本报超时时会回的信封（见 content-script.js 的 failureEnvelope） */
const TIMEOUT_ENVELOPE = {
  success: false,
  error: "Response timeout",
  code: "RESPONSE_TIMEOUT",
  baselineCount: 4,
};

/** 虚拟列表站点：信封上还带「发送前最新正文」 */
const BASELINE_CONTENT = "上一轮 AI 的回答正文，发送前它已经是最新一条。";
const TIMEOUT_ENVELOPE_WITH_CONTENT = {
  ...TIMEOUT_ENVELOPE,
  baselineContent: BASELINE_CONTENT,
};

const kindsOf = (tabMessages) => tabMessages.map((m) => m.msg.type);

// ─────────────────────────────────────────────────────────────────────
// 一、分流规则本身（纯函数，不起浏览器环境）
// ─────────────────────────────────────────────────────────────────────

test("错误码是 RESPONSE_TIMEOUT ⇒ 只能续等，不能重发", () => {
  const error = new Error("标签页 42 没能完成这次发送：Response timeout。");
  error.code = "RESPONSE_TIMEOUT";
  assert.equal(failureStrategy(error), FAILURE_STRATEGY.RESUME_WAIT);
});

test("老路径没有错误码时，按整串文案兜底认超时", () => {
  // adapter-utils.js 的超时是 `label ? `${label}: Response timeout` : "Response timeout"`
  assert.equal(
    failureStrategy(new Error("千问: Response timeout")),
    FAILURE_STRATEGY.RESUME_WAIT,
  );
  assert.equal(
    failureStrategy(new Error("Response timeout")),
    FAILURE_STRATEGY.RESUME_WAIT,
  );
});

test("文案里只是**提到**超时，不算超时（不许用子串包含误判）", () => {
  // 兜底写成 includes("Response timeout") 的话，下面这句会被判成超时 ⇒
  // 一个「输入框没找到」的失败不去重试，反而傻等一整个窗口。
  assert.equal(
    failureStrategy(new Error("Response timeout 之后我换了选择器，仍找不到输入框")),
    FAILURE_STRATEGY.RETRY,
  );
  assert.equal(
    failureStrategy(new Error("Chat input not found")),
    FAILURE_STRATEGY.RETRY,
  );
});

test("续等要用发送前的基准条数，不许重新数", () => {
  // 页面判完成是 currentCount > initialCount。
  // 回复若在「超时」与「续等开始」之间落地，重新数会把它算进基准 ⇒
  // countGrew 恒 false ⇒ 白等满一个超时窗口。
  assert.equal(resolveInitialCount(9, 4), 4, "给了基准就必须用基准");
  assert.equal(resolveInitialCount(9, undefined), 9, "没给基准只能就地数");
  assert.equal(resolveInitialCount(9, null), 9);
  assert.equal(resolveInitialCount(9, -1), 9, "负数不是合法条数");
  assert.equal(resolveInitialCount(9, 4.5), 9, "小数不是合法条数");
  assert.equal(resolveInitialCount(9, 0), 0, "0 是合法基准（空会话）");
});

test("续等的内容基准只认字符串，缺失/null 就关掉内容通道（不就地猜一个基准）", () => {
  // 计数没有基准只能就地数；正文恰好相反——续等开始时回复可能已落地，
  // 就地取会把「新回答」当成基准 ⇒ contentGrew 恒 false，等于亲手关掉
  // 刚修好的通道。所以「不知道」必须如实回 null。
  assert.equal(resolveBaselineContent("旧回答"), "旧回答", "字符串基准原样沿用");
  assert.equal(resolveBaselineContent(""), "", "空串是合法基准（发送前是空会话）");
  for (const missing of [undefined, null, 4, {}, false]) {
    assert.equal(
      resolveBaselineContent(missing),
      null,
      `baselineContent=${String(missing)} 不许当成基准`,
    );
  }
});

// ─────────────────────────────────────────────────────────────────────
// 二、执行器真的这么做（起生产 service-worker）
// ─────────────────────────────────────────────────────────────────────

test("超时后 SEND_TO_AI 只发一次，随后是带 baselineCount 的续等", async () => {
  const { send, tabMessages } = await loadServiceWorker([AI_PACK], {
    tabsSendMessageResponse: (tabId, msg) => {
      if (msg.type === "SEND_TO_AI") return TIMEOUT_ENVELOPE;
      if (msg.type === "WAIT_FOR_RESPONSE") {
        return { success: true, result: { content: ECHO_CONTENT } };
      }
      return undefined;
    },
  });

  const response = await send({
    type: "EXECUTE_PACK",
    packId: "retry-semantics",
    input: {},
    tabId: 42,
  });

  const kinds = kindsOf(tabMessages);
  assert.deepEqual(
    kinds,
    ["SEND_TO_AI", "WAIT_FOR_RESPONSE"],
    `超时后只许续等，不许重发。实际发出的消息：${JSON.stringify(kinds)}`,
  );
  assert.equal(
    kinds.filter((k) => k === "SEND_TO_AI").length,
    1,
    "同一句提示词只许发一次——多发一次就是会话里多一条重复提问",
  );

  const resume = tabMessages.find((m) => m.msg.type === "WAIT_FOR_RESPONSE");
  assert.equal(
    resume.msg.baselineCount,
    4,
    "续等必须带回发送前的基准条数，否则页面会重新数 ⇒ countGrew 恒 false",
  );
  assert.equal(
    resume.tabId,
    42,
    "续等要回到**同一个**标签页——换一个页面等于换了一个会话",
  );

  assert.equal(
    response?.success,
    true,
    `续等拿到回复时 Pack 必须成功，实际：${JSON.stringify(response?.error || response)}`,
  );
});

test("虚拟列表站点超时：续等消息必须把发送前的内容基准一并带回页面", async () => {
  // content-script 在发送前记了 baselineContent，失败信封把它交给后台；
  // 后台续等时若丢掉，页面就只剩「计数不涨」这条恒 false 的路 ⇒ 又白等 180s。
  const { send, tabMessages } = await loadServiceWorker([AI_PACK], {
    tabsSendMessageResponse: (tabId, msg) => {
      if (msg.type === "SEND_TO_AI") return TIMEOUT_ENVELOPE_WITH_CONTENT;
      if (msg.type === "WAIT_FOR_RESPONSE") {
        return { success: true, result: { content: ECHO_CONTENT } };
      }
      return undefined;
    },
  });

  const response = await send({
    type: "EXECUTE_PACK",
    packId: "retry-semantics",
    input: {},
    tabId: 42,
  });

  const resume = tabMessages.find((m) => m.msg.type === "WAIT_FOR_RESPONSE");
  assert.ok(resume, "超时后必须走续等");
  assert.equal(
    resume.msg.baselineContent,
    BASELINE_CONTENT,
    "内容基准必须原样回到页面，后台不许吞掉也不许就地编一个",
  );
  assert.equal(
    response?.success,
    true,
    `续等拿到回复时 Pack 必须成功，实际：${JSON.stringify(response?.error || response)}`,
  );
});

test("信封里没有内容基准：续等不许凭空编一个字符串", async () => {
  const { send, tabMessages } = await loadServiceWorker([AI_PACK], {
    tabsSendMessageResponse: (tabId, msg) => {
      if (msg.type === "SEND_TO_AI") return TIMEOUT_ENVELOPE;
      if (msg.type === "WAIT_FOR_RESPONSE") {
        return { success: true, result: { content: ECHO_CONTENT } };
      }
      return undefined;
    },
  });

  await send({
    type: "EXECUTE_PACK",
    packId: "retry-semantics",
    input: {},
    tabId: 42,
  });

  const resume = tabMessages.find((m) => m.msg.type === "WAIT_FOR_RESPONSE");
  assert.equal(
    typeof resume?.msg.baselineContent,
    "undefined",
    "老路径/白名单外的平台没有内容基准，续等就该明确不带，而不是塞个空串放宽判据",
  );
});

test("非超时的失败照样重试（别为了修超时把重试一起废了）", async () => {
  let attempts = 0;
  const { send, tabMessages } = await loadServiceWorker([AI_PACK], {
    tabsSendMessageResponse: (tabId, msg) => {
      if (msg.type !== "SEND_TO_AI") return undefined;
      attempts += 1;
      // 第一次说「没找到输入框」（没送出去，重试是安全的），第二次成功
      if (attempts === 1) {
        return { success: false, error: "Chat input not found" };
      }
      return { success: true, result: { content: ECHO_CONTENT } };
    },
  });

  const response = await send({
    type: "EXECUTE_PACK",
    packId: "retry-semantics",
    input: {},
    tabId: 42,
  });

  assert.equal(attempts, 2, "输入框没找到属于「没送出去」，必须重试");
  assert.deepEqual(
    kindsOf(tabMessages),
    ["SEND_TO_AI", "SEND_TO_AI"],
    "重试就是把这一步再跑一遍（对没送出去的失败这是对的）",
  );
  assert.equal(
    response?.success,
    true,
    `第二次成功时 Pack 必须成功，实际：${JSON.stringify(response?.error || response)}`,
  );
});

test("广播投递遇到超时：宁可失败也不重发", async () => {
  // 没有 tabId ⇒ 走 chrome.runtime.sendMessage 广播。
  // 这时后台不知道该让哪一个页面续等；重发是**确定的**副作用，
  // 等不到只是慢 ⇒ 选失败。
  const { send, runtimeMessages } = await loadServiceWorker([AI_PACK], {
    runtimeSendMessageResponse: TIMEOUT_ENVELOPE,
  });

  const response = await send({
    type: "EXECUTE_PACK",
    packId: "retry-semantics",
    input: {},
  });

  const broadcasts = runtimeMessages.filter((m) => m.type === "SEND_TO_AI");
  assert.equal(
    broadcasts.length,
    1,
    `广播超时后不许再发一遍，实际发了 ${broadcasts.length} 次——每多一次就是多一条重复提问`,
  );
  assert.equal(
    response?.success,
    false,
    "广播投递超时无法续等，必须如实失败，不能假装成功",
  );
  assert.match(
    response?.error || "",
    /不重发|重复提问/,
    "失败信息里要说清「为什么不重发」，否则用户只看到一句莫名的失败",
  );
});

// ─────────────────────────────────────────────────────────────────────
// N70（2026-11-19）：三种失败此前全叫 Response timeout
// ─────────────────────────────────────────────────────────────────────

test("N70：有新消息 ⇒ 慢，不是没发出去（续等，不许重发）", () => {
  const v = classifySendOutcome({ initialCount: 2, currentCount: 3, composerText: "" });
  assert.equal(v.outcome, SEND_OUTCOME.SUBMITTED);
  assert.equal(v.code, null, "这条路要保持 code 为空，由调用方落到 RESPONSE_TIMEOUT");
});

test("N70：没新消息 + 输入框原文还在 ⇒ 没发出去（stepfun 游客态就是这个形状）", () => {
  // 现场：L2-stepfun-auto-2026-11-19.n68.png —— 注入的文字一直留在输入框里，
  // 点了发送没有任何反应，4 分钟后报 Response timeout，归因被带到「链路超时」。
  const v = classifySendOutcome({
    initialCount: 0,
    currentCount: 0,
    composerText: "AI 智能体（Agent）到底是什么",
  });
  assert.equal(v.outcome, SEND_OUTCOME.NOT_SUBMITTED);
  assert.equal(v.code, SEND_NOT_SUBMITTED_CODE);
  assert.match(v.why, /没有发出去/);
});

test("N70：没新消息但输入框已清空 ⇒ **不下结论**（可能只是慢，也可能选择器看不见）", () => {
  // 第一版这里判成「messageList 瞎了」并快速失败，当场上了一个测试红：
  // `WAIT_FOR_RESPONSE 再超时` 期望的仍是 RESPONSE_TIMEOUT。
  // 想清楚后确认不是测试过时，是判据错了：很多站点在回复落地前，
  // 用户那条气泡并不在 messageList 里 ⇒ 「正在慢慢答」与「选择器瞎了」此刻同形。
  // 判成后者会快速失败一个本来会成功的步骤，比白等几分钟严重得多。
  const v = classifySendOutcome({ initialCount: 0, currentCount: 0, composerText: "" });
  assert.equal(v.outcome, SEND_OUTCOME.UNKNOWN);
  assert.equal(v.code, null, "不下结论时不许给专属错误码，否则会被当成不可重试");
  assert.match(v.why, /不猜/);
});

test("N70：读不到输入框 ⇒ 不猜（证明不足时退回老结论）", () => {
  for (const composerText of [null, undefined]) {
    const v = classifySendOutcome({ initialCount: 0, currentCount: 0, composerText });
    assert.equal(v.outcome, SEND_OUTCOME.UNKNOWN);
    assert.equal(v.code, null, "猜「没发出去」会把归因错得更远");
  }
});

test("N70：SEND_NOT_SUBMITTED 不可重试 —— 重发治不好「没登录」", () => {
  const notSubmitted = new Error("x");
  notSubmitted.code = SEND_NOT_SUBMITTED_CODE;
  assert.equal(failureStrategy(notSubmitted), FAILURE_STRATEGY.FAIL);

  // 边界：真正的超时仍然续等，别被这次改动带跑
  const timeout = new Error("Response timeout");
  timeout.code = "RESPONSE_TIMEOUT";
  assert.equal(failureStrategy(timeout), FAILURE_STRATEGY.RESUME_WAIT);
});

test("N70 接线：超时分支真的走三分类，并把结果带出回执", () => {
  const src = readFileSync(
    new URL("../src/content/content-script.js", import.meta.url),
    "utf-8",
  );
  assert.match(src, /classifySendOutcome\(\{/, "超时分支必须调用三分类");
  // N247：错误构造收进 retry-policy.buildTimeoutError（生产与测试共用一份），
  // 所以 sendOutcome 的赋值落点也搬到了那里。这里两头都钉：
  // content-script 必须用共享构造，共享构造必须把判定结果挂到错误上。
  assert.match(src, /buildTimeoutError\(verdict,/, "超时分支必须用共享构造");
  const policy = readFileSync(
    new URL("../src/utils/retry-policy.js", import.meta.url),
    "utf-8",
  );
  assert.match(policy, /error\.sendOutcome = verdict\.outcome/, "判定结果要挂到错误上");
  assert.match(src, /sendOutcome: error\?\.sendOutcome \|\| null/, "失败信封要把它转出去");

  const exec = readFileSync(
    new URL("../src/background/pack-executor.js", import.meta.url),
    "utf-8",
  );
  assert.match(exec, /if \(response\.sendOutcome\) error\.sendOutcome = response\.sendOutcome/);
  assert.match(exec, /HINT_BY_CODE/, "处置提示必须按码分流，不能三种原因共用一句话");
});
