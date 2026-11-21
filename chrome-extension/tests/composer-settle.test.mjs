/**
 * 「等输入框内容变化」判据（2026-11-21 为 stepfun 加）
 *
 * ## 它挡的是什么
 *
 * 站点清空输入框是**异步**的 ⇒ 点击刚返回时输入框里**还是原文**
 * （实测 `afterClick: valLen=112`）⇒ 3 秒后才空（消息**确实发出去了**）。
 *
 * ⇒ 而超时那一刻读到的若是**点击瞬间的旧值**，就会被误判成
 *   「**输入框里仍留着原文 —— 没有发出去**」⇒ **判错了**。
 *
 * ⇒ 正确做法：**先等输入框真的变了**，再进等待期：
 * - 变了 ⇒ 消息发出去了 ⇒ 继续等回复
 * - 一直没变 ⇒ 消息真的没发出去 ⇒ 立刻报错（不白等 180 秒）
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../src/content/content-script.js", import.meta.url));

test("★ 必须有「等输入框内容变化」这一步（不能直接进等待期）", () => {
  const src = readFileSync(SRC, "utf-8");
  assert.ok(
    /waitComposerSettled/.test(src),
    "必须有 waitComposerSettled —— 否则超时那一刻读到的可能是**点击瞬间的旧值**",
  );
  // 顺序：settle 判据必须在 handleWaitForResponse **之前**
  const settleIdx = src.indexOf("waitComposerSettled(composerBaseline");
  const waitIdx = src.indexOf("handleWaitForResponse(timeout");
  assert.ok(settleIdx > 0 && waitIdx > 0, "两处都要在");
  assert.ok(
    settleIdx < waitIdx,
    "★ settle 判据必须在等待回复**之前** —— 否则读到的是旧值",
  );
});

test("★ 「输入框一直没变」**不能**判成「没发出去」", () => {
  const src = readFileSync(SRC, "utf-8");
  // ⚠️ 2026-11-21 实测（qianwen 虚拟列表站）：那类站点**发送后输入框仍然留着内容**
  //   ⇒ 「一直没变」有两种可能：① 真没发出去 ② 站点压根不清空
  //   ⇒ **不可分辨** ⇒ **不下结论**
  assert.ok(
    !/SEND_NOT_SUBMITTED_CODE/.test(src),
    "★ 不许再用「输入框没变」当「没发出去」的证据 —— 虚拟列表站发送后也不清空",
  );
  assert.ok(
    /waitComposerSettled\(composerBaseline, COMPOSER_SETTLE_MS\)/.test(src),
    "必须保留 settle 观察（它是**正向**证据：变空 ⇒ 发出去了）",
  );
});

test("★ settle 观察**不许阻塞**等待期（jsdom 用例 10 秒超时）", () => {
  const src = readFileSync(SRC, "utf-8");
  // 必须**不 await** 它的结果才进等待期
  assert.ok(
    /composerSettledPromise\s*=\s*waitComposerSettled/.test(src),
    "settle 观察必须以 Promise 形式**并行**跑 ⇒ 不挡路",
  );
  const assignIdx = src.indexOf("composerSettledPromise = waitComposerSettled");
  const waitIdx = src.indexOf("handleWaitForResponse(timeout");
  assert.ok(assignIdx > 0 && waitIdx > 0, "两处都要在");
  assert.ok(assignIdx < waitIdx, "settle 的**赋值**在等待之前");
  // ★ 关键：等待前**不能**有 `await composerSettledPromise`
  const between = src.slice(assignIdx, waitIdx);
  assert.ok(
    !/await\s+composerSettledPromise/.test(between),
    "★ 等待期之前不许 await settle ⇒ 否则白等 2 秒（jsdom 用例会超时）",
  );
});

test("★ 读不到输入框时**不下结论**（不判成「没发出去」）", () => {
  const src = readFileSync(SRC, "utf-8");
  assert.ok(
    /text === null[\s\S]{0,80}changed: true/.test(src),
    "读不到输入框 ⇒ 当作「已改变」⇒ 继续等（而不是判成没发出去）",
  );
});
