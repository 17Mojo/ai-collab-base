/**
 * 「发送动作到底动了没有」当场判定（台账 N248）+ 守卫异常可观测（N249）
 *
 * ## 这两条为什么放在一起
 *
 * 它们守的是同一件事：**一条已经拿到手的确定事实，有没有被搬到回执里**。
 *
 *   - N248：`clickSendCore` 如实返回了「没点按钮、也没派发 Enter」，
 *     生产链把返回值丢了 ⇒ 要白等 180 秒超时，再把「当场确定没发出去」
 *     推成 `unknown` ⇒ 归 RESPONSE_TIMEOUT ⇒ 续等 ⇒ 再等一轮。
 *   - N249：`createOverlayGuard` 的 `catch {}` 吞掉了检测异常（吞掉是对的，
 *     守卫不能把等待流程弄崩），但**吞掉不等于没发生** —— 守卫全程瞎的时候，
 *     回执里一个字都没有，排查只会看到 Response timeout。
 *
 * 与 N244（`inputCleared` 只设不搬）是同一种浪费：事实在手上，回执里没有。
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
  SEND_NOT_SUBMITTED_CODE,
  SEND_OUTCOME,
  failureStrategy,
  sendReceiptError,
} from "../src/utils/retry-policy.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = resolve(HERE, "..");

// ── N248：发送回执的当场判定 ─────────────────────────────────────────

test("composer-empty（输入框里没有我们的文字）⇒ 当场判定没发出去", () => {
  const error = sendReceiptError({
    path: "enter",
    reason: "composer-empty",
    clicked: false,
    enterDispatched: false,
  });

  assert.ok(error, "必须返回错误 —— 这一下什么都没发生");
  assert.equal(error.code, SEND_NOT_SUBMITTED_CODE);
  assert.equal(error.sendOutcome, SEND_OUTCOME.NOT_SUBMITTED);
  assert.equal(error.sendReason, "composer-empty");
  assert.match(error.message, /没有发出去/, "文案要说清「没发出去」，不能又变成超时");
});

test("no-button 且 Enter 也没派发出去 ⇒ 同样当场判定", () => {
  const error = sendReceiptError({
    path: "enter",
    reason: "no-button",
    clicked: false,
    enterDispatched: false,
  });
  assert.ok(error);
  assert.equal(error.sendReason, "no-button");
});

test("★ 派发过任何动作就不判 —— 那一下可能真的发出去了", () => {
  // 按钮点了
  assert.equal(
    sendReceiptError({ reason: "button-clicked", clicked: true, enterDispatched: false }),
    null,
  );
  // 按钮禁用 ⇒ 回退派发 Enter（这条路**可能**是有效的，不许判失败）
  assert.equal(
    sendReceiptError({ reason: "button-disabled", clicked: false, enterDispatched: true }),
    null,
  );
  // 没按钮 ⇒ 派发 Enter
  assert.equal(
    sendReceiptError({ reason: "no-button", clicked: false, enterDispatched: true }),
    null,
  );
});

test("拿不到回执（老调用方 / 空值）⇒ 不判，退回原来的等待判据", () => {
  // 这条护栏不能省：所有老调用点都可能不传值，若把 undefined 判成「没发出去」，
  // 等于给整个发送链路加了一个假失败。
  for (const v of [null, undefined, {}, 0, "x"]) {
    assert.equal(sendReceiptError(v), null, `${JSON.stringify(v)} 不该被判成没发出去`);
  }
});

test("这个错误必须**不重试** —— 重跑一次还是同样的注入结果", () => {
  const error = sendReceiptError({
    reason: "composer-empty",
    clicked: false,
    enterDispatched: false,
  });
  assert.equal(
    failureStrategy(error),
    FAILURE_STRATEGY.FAIL,
    "SEND_NOT_SUBMITTED 必须走 FAIL；走 RETRY 会把同一句话再塞进输入框",
  );
});

test("接线：content-script 必须在点击之后、进等待之前就判", () => {
  const src = readFileSync(resolve(EXT_ROOT, "src/content/content-script.js"), "utf8");

  assert.match(src, /const sendResult = await handleClickSend\(\);/, "必须接住发送回执");
  assert.match(src, /sendReceiptError\(sendResult\)/, "必须判一次");

  const clickIdx = src.indexOf("const sendResult = await handleClickSend();");
  const checkIdx = src.indexOf("sendReceiptError(sendResult)");
  const waitIdx = src.indexOf("handleWaitForResponse(timeout");
  assert.ok(clickIdx > 0 && checkIdx > 0 && waitIdx > 0, "三处都要在");
  assert.ok(checkIdx > clickIdx, "必须在点击之后判");
  assert.ok(
    checkIdx < waitIdx,
    "★ 必须在进等待期**之前**判 —— 否则又变成「用 180 秒超时去发现当场就知道的事」",
  );
});

// ── N249：守卫异常要能从回执里看见 ──────────────────────────────────

test("守卫吞掉的异常要计数，并且**不打断**等待流程", async () => {
  const { createOverlayGuard } = await import("../src/content/overlay-watch.js");

  // 一个「一查就抛」的 document —— 模拟检测阶段出异常
  const boomDoc = {
    defaultView: { getComputedStyle: () => ({}) },
    querySelectorAll() {
      throw new Error("detached node");
    },
  };

  const guard = createOverlayGuard({
    target: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 10, height: 10 }) },
    doc: boomDoc,
    intervalMs: 5,
  });

  // 等几次 tick 落地
  await new Promise((r) => setTimeout(r, 40));
  guard.stop();

  assert.ok(guard.checks > 0, "守卫必须仍在跑（吞掉异常 ≠ 停摆）");
  assert.ok(guard.errors > 0, "异常必须被计数 —— 否则「守卫全程瞎」无法从回执看出");
  assert.match(String(guard.lastError), /detached node/);
});

test("正常页面 ⇒ errors 为 0（这条数为 0 时不应污染回执）", async () => {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM(
    `<body><textarea id="c"></textarea></body>`,
    { pretendToBeVisual: true },
  );
  const { createOverlayGuard } = await import("../src/content/overlay-watch.js");
  const target = dom.window.document.getElementById("c");

  const guard = createOverlayGuard({
    target,
    doc: dom.window.document,
    intervalMs: 5,
  });
  await new Promise((r) => setTimeout(r, 30));
  guard.stop();

  assert.ok(guard.checks > 0);
  assert.equal(guard.errors, 0, "健康页面不该产生错误计数");
});
