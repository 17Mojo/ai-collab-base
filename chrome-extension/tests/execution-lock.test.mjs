/**
 * 并发执行锁（2026-12-19 第六条阻塞缺陷）。
 *
 * 修复前：PackExecutor 只有一个执行槽 `currentExecution`，但 `execute()` 不做
 * 占用检查。第二个请求进来会直接覆盖 `currentExecution` / `status`，两个执行
 * 互相干扰（关弹窗后重开、直接发 EXECUTE_PACK 都能触发）。
 *
 * 本轮最小口径：
 * 1. 同一时间只允许一个执行；第二个请求明确被拒绝，提示「已有执行在进行」并
 *    说明可以等它结束或先取消（取消通道复用已有 runId 取消）；
 * 2. 不排队、不并行；第一个执行完全不受影响；
 * 3. 锁在 `PackExecutor.execute()` 强制，后台层把拒绝原样回给调用方且不写入
 *    执行历史；
 * 4. 成功 / 失败 / 取消 / 异常路径都会在 finally 释放执行槽，之后可再次执行；
 * 5. runId 不匹配的取消请求不会误取消当前执行。
 *
 * 用法：node --test tests/execution-lock.test.mjs
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import PackExecutor from "../src/background/pack-executor.js";
import { EXECUTION_IN_PROGRESS_CODE } from "../src/utils/retry-policy.js";
import { ECHO_CONTENT, loadServiceWorker } from "./helpers/service-worker-harness.mjs";

function localPack(packId = "lock-pack") {
  return {
    metadata: { pack_id: packId, pack_name: "并发锁自检" },
    workflow: {
      steps: [{ id: "s1", name: "步骤一", type: "local", output_field: "out" }],
    },
  };
}

test("★★ 并发第二个执行被明确拒绝，第一个不受影响；成功后锁释放可再次执行", async () => {
  const executor = new PackExecutor({ maxRetries: 0 });
  executor.loadPack(localPack());

  let releaseFirst;
  let startedResolve;
  const started = new Promise((resolve) => {
    startedResolve = resolve;
  });
  executor._executeLocalStep = async () => {
    startedResolve();
    await new Promise((resolve) => {
      releaseFirst = resolve;
    });
    return "first-output";
  };

  const firstPromise = executor.execute("lock-pack", {}, { runId: "run_A" });
  await started;
  assert.equal(executor.currentExecution?.id, "run_A", "第一个执行应占用执行槽");

  // runId 不匹配不能误取消当前执行（锁仍在第一个执行手里）
  const mismatch = executor.cancel("run_B");
  assert.equal(mismatch.cancelled, false);
  assert.equal(mismatch.reason, "run-mismatch");
  assert.equal(executor.currentExecution?.id, "run_A", "误取消不能改变当前执行");

  await assert.rejects(
    () => executor.execute("lock-pack", {}, { runId: "run_B" }),
    (err) => {
      assert.equal(err.code, EXECUTION_IN_PROGRESS_CODE);
      assert.match(String(err.message), /已有执行在进行/);
      assert.match(String(err.message), /取消/, "提示要说明可以先取消");
      assert.match(String(err.message), /等待|结束/, "提示要说明可以等它结束");
      assert.equal(err.activeExecutionId, "run_A");
      assert.equal(err.activePackId, "lock-pack");
      return true;
    },
  );
  assert.equal(executor.currentExecution?.id, "run_A", "被拒绝的第二个请求不能覆盖执行槽");
  assert.equal(executor.executionHistory.length, 0, "被拒绝的请求不写入执行历史");

  releaseFirst();
  const first = await firstPromise;
  assert.equal(first.status, "completed", `第一个执行应成功：${JSON.stringify(first.errors)}`);
  assert.equal(first.output.out, "first-output");
  assert.equal(executor.currentExecution, null, "成功后锁必须释放");
  assert.equal(executor.status, "idle");
  assert.equal(executor.executionHistory.length, 1);

  executor._executeLocalStep = async () => "second-output";
  const second = await executor.execute("lock-pack", {}, { runId: "run_C" });
  assert.equal(second.status, "completed", "锁释放后应可再次执行");
  assert.equal(second.output.out, "second-output");
  assert.equal(executor.executionHistory.length, 2);
});

test("★ 执行失败后锁释放，可以再次执行", async () => {
  const executor = new PackExecutor({ maxRetries: 0 });
  executor.loadPack(localPack("lock-fail"));
  executor._executeLocalStep = async () => {
    throw new Error("step boom");
  };

  const failed = await executor.execute("lock-fail", {}, { runId: "run_fail_1" });
  assert.equal(failed.status, "failed");
  assert.equal(executor.currentExecution, null, "失败路径必须释放锁");
  assert.equal(executor.status, "idle");

  executor._executeLocalStep = async () => "recovered";
  const ok = await executor.execute("lock-fail", {}, { runId: "run_fail_2" });
  assert.equal(ok.status, "completed", `失败后再次执行应成功：${JSON.stringify(ok.errors)}`);
  assert.equal(ok.output.out, "recovered");
});

test("★ 执行器内部抛异常（非步骤失败）也不会把锁留死", async () => {
  const executor = new PackExecutor({ maxRetries: 0 });
  executor.loadPack(localPack("lock-crash"));
  executor._executeStep = async () => {
    throw new Error("unexpected executor crash");
  };

  const crashed = await executor.execute("lock-crash", {}, { runId: "run_crash_1" });
  assert.equal(crashed.status, "failed");
  assert.match(crashed.errors?.[0]?.message || "", /unexpected executor crash/);
  assert.equal(executor.currentExecution, null, "异常路径必须释放锁");
  assert.equal(executor.status, "idle");

  delete executor._executeStep; // 恢复原型上的正常实现
  const ok = await executor.execute("lock-crash", {}, { runId: "run_crash_2" });
  assert.equal(ok.status, "completed", "异常路径结束后应可再次执行");
});

test("★ 取消路径结束后锁释放，可以再次执行", async () => {
  const executor = new PackExecutor({ maxRetries: 0 });
  executor.loadPack(localPack("lock-cancel"));
  executor._executeLocalStep = async (_step, execution) => {
    executor.cancel(execution.id);
    return "late";
  };

  const cancelled = await executor.execute("lock-cancel", {}, { runId: "run_cancel_1" });
  assert.equal(cancelled.status, "failed");
  assert.match(cancelled.errors?.[0]?.message || "", /取消/);
  assert.equal(cancelled.steps?.[0]?.code, "EXECUTION_CANCELLED");
  assert.equal(executor.currentExecution, null, "取消路径必须释放锁");
  assert.equal(executor.status, "idle");

  executor._executeLocalStep = async () => "after-cancel";
  const ok = await executor.execute("lock-cancel", {}, { runId: "run_cancel_2" });
  assert.equal(ok.status, "completed", "取消后再次执行应成功");
  assert.equal(ok.output.out, "after-cancel");
});

test("★★ service-worker：后台并发 EXECUTE_PACK 被拒绝且提示正确，第一个成功、结束后可再执行", async () => {
  const AI_PACK = {
    metadata: { pack_id: "lock-sw", pack_name: "并发锁后台" },
    workflow: {
      steps: [
        {
          id: "step_ai",
          name: "AI 步骤",
          type: "ai",
          output_field: "reply",
          prompt_template: "你好",
          retries: 0,
          retry: false,
        },
      ],
    },
  };

  let releaseFirst;
  let startedResolve;
  const started = new Promise((resolve) => {
    startedResolve = resolve;
  });
  let blockNext = true;

  const { send, tabMessages } = await loadServiceWorker([AI_PACK], {
    tabsSendMessageResponse: (_tabId, msg) => {
      if (msg.type === "SEND_TO_AI") {
        startedResolve?.();
        if (blockNext) {
          blockNext = false;
          return new Promise((resolve) => {
            releaseFirst = resolve;
          });
        }
        return { success: true, result: { content: ECHO_CONTENT } };
      }
      return { success: true };
    },
  });

  const firstPromise = send({
    type: "EXECUTE_PACK",
    packId: "lock-sw",
    input: {},
    tabId: 7,
    runId: "run_sw_A",
  });
  await started;

  const second = await send({
    type: "EXECUTE_PACK",
    packId: "lock-sw",
    input: {},
    tabId: 7,
    runId: "run_sw_B",
  });
  assert.equal(second.success, false, "后台必须拒绝第二个并发执行");
  assert.equal(second.code, EXECUTION_IN_PROGRESS_CODE);
  assert.match(second.error || "", /已有执行在进行/);
  assert.match(second.error || "", /取消/, "要告诉用户可以取消");
  assert.match(second.error || "", /等待|结束/, "要告诉用户可以等它结束");
  assert.equal(second.activeExecutionId, "run_sw_A");
  assert.equal(
    tabMessages.filter((m) => m.msg?.type === "SEND_TO_AI").length,
    1,
    "被拒绝的第二个执行不得发送任何消息",
  );

  const wrongCancel = await send({ type: "CANCEL_PACK", runId: "run_sw_B" });
  assert.equal(wrongCancel.success, false, "runId 不匹配的取消应被拒绝");
  assert.match(wrongCancel.error || "", /不匹配/);
  assert.equal(
    tabMessages.filter((m) => m.msg?.type === "SEND_TO_AI").length,
    1,
    "runId 不匹配的取消不能影响第一个执行",
  );

  releaseFirst({ success: true, result: { content: ECHO_CONTENT } });
  const first = await firstPromise;
  assert.equal(first.success, true, `第一个执行应成功：${JSON.stringify(first)}`);
  assert.equal(first.result?.status, "completed");

  const third = await send({
    type: "EXECUTE_PACK",
    packId: "lock-sw",
    input: {},
    tabId: 7,
    runId: "run_sw_C",
  });
  assert.equal(third.success, true, `第一个结束后应可再次执行：${JSON.stringify(third)}`);
  assert.equal(
    tabMessages.filter((m) => m.msg?.type === "SEND_TO_AI").length,
    2,
    "第三次执行应正常发送一条消息",
  );
});

test("★ service-worker：并发被拒绝后，当前执行仍可用正确 runId 取消", async () => {
  const AI_PACK = {
    metadata: { pack_id: "lock-sw-cancel", pack_name: "并发拒绝后取消" },
    workflow: {
      steps: [
        {
          id: "step_ai",
          type: "ai",
          prompt_template: "你好",
          retries: 0,
          retry: false,
        },
      ],
    },
  };
  let releaseSend;
  let startedResolve;
  const started = new Promise((resolve) => {
    startedResolve = resolve;
  });
  const { send } = await loadServiceWorker([AI_PACK], {
    tabsSendMessageResponse: (_tabId, msg) => {
      if (msg.type === "SEND_TO_AI") {
        startedResolve?.();
        return new Promise((resolve) => {
          releaseSend = resolve;
        });
      }
      if (msg.type === "CANCEL_ACTIVE_WAIT") {
        releaseSend?.({
          success: false,
          code: "EXECUTION_CANCELLED",
          error: "已取消执行（用户取消）",
        });
        return { success: true, cancelledWaits: 1 };
      }
      return { success: true, result: { content: ECHO_CONTENT } };
    },
  });

  const firstPromise = send({
    type: "EXECUTE_PACK",
    packId: "lock-sw-cancel",
    input: {},
    tabId: 9,
    runId: "run_sw_cancel_A",
  });
  await started;

  const rejected = await send({
    type: "EXECUTE_PACK",
    packId: "lock-sw-cancel",
    input: {},
    tabId: 9,
    runId: "run_sw_cancel_B",
  });
  assert.equal(rejected.success, false);
  assert.equal(rejected.code, EXECUTION_IN_PROGRESS_CODE);

  const cancel = await send({ type: "CANCEL_PACK", runId: "run_sw_cancel_A" });
  assert.equal(cancel.success, true, `当前执行应仍可取消：${JSON.stringify(cancel)}`);
  assert.equal(cancel.cancelled, true);

  const first = await firstPromise;
  assert.equal(first.success, false, "取消后第一次执行应判失败");
  assert.match(first.error || "", /取消/);
});

// ─────────────────────────────────────────────────────────────────────
// 六、三条低风险锁路径（2026-12-19 第七条缺陷顺带补齐：只补测试，不改锁实现）
// ─────────────────────────────────────────────────────────────────────

test("★★ 记账（保存历史）自身抛错时锁仍释放，后续执行不被永久拒绝", async () => {
  const executor = new PackExecutor({ maxRetries: 0 });
  executor.loadPack(localPack("lock-history-boom"));
  executor._executeLocalStep = async () => "history-ok";

  const originalHistory = executor.executionHistory;
  executor.executionHistory = {
    length: 0,
    push() {
      throw new Error("history boom");
    },
    shift() {
      return undefined;
    },
  };

  await assert.rejects(
    () => executor.execute("lock-history-boom", {}, { runId: "run_history_boom" }),
    /history boom/,
    "记账异常会向外冒泡，但释放锁不能因此被跳过",
  );
  assert.equal(
    executor.currentExecution,
    null,
    "记账抛错时 finally 里的内层 finally 必须照样清空执行槽",
  );
  assert.equal(executor.status, "idle", "记账抛错也要回到 idle");

  executor.executionHistory = originalHistory;
  const ok = await executor.execute("lock-history-boom", {}, { runId: "run_history_ok" });
  assert.equal(ok.status, "completed", `记账恢复后应可再次执行：${JSON.stringify(ok.errors)}`);
  assert.equal(ok.output.out, "history-ok");
});

test("★ 释放锁带 currentExecution === execution 守卫：不误清不是自己的槽位", async () => {
  const executor = new PackExecutor({ maxRetries: 0 });
  executor.loadPack(localPack("lock-guard"));
  const sentinel = { id: "run_other", packId: "other-pack" };
  executor._executeLocalStep = async () => {
    // 模拟执行期间槽位被别的执行占用（例如外部误写/未来队列化）
    executor.currentExecution = sentinel;
    return "guard-output";
  };

  const result = await executor.execute("lock-guard", {}, { runId: "run_guard" });
  assert.equal(result.status, "completed");
  assert.equal(result.output.out, "guard-output");
  assert.equal(
    executor.currentExecution,
    sentinel,
    "守卫判 false 时绝不能把别人的槽位清成 null",
  );
  assert.notEqual(
    executor.status,
    "idle",
    "槽位仍被占用时不能把执行器状态改回 idle",
  );
});

test("★★ service-worker：被并发拒绝的请求不写入 runHistory（只有真正跑的那一次落账）", async () => {
  const AI_PACK = {
    metadata: { pack_id: "lock-sw-history", pack_name: "并发拒绝不落账" },
    workflow: {
      steps: [
        {
          id: "step_ai",
          type: "ai",
          prompt_template: "你好",
          retries: 0,
          retry: false,
        },
      ],
    },
  };

  let releaseFirst;
  let startedResolve;
  const started = new Promise((resolve) => {
    startedResolve = resolve;
  });
  let blockNext = true;

  const { send, store } = await loadServiceWorker([AI_PACK], {
    tabsSendMessageResponse: (_tabId, msg) => {
      if (msg.type === "SEND_TO_AI") {
        startedResolve?.();
        if (blockNext) {
          blockNext = false;
          return new Promise((resolve) => {
            releaseFirst = resolve;
          });
        }
        return { success: true, result: { content: ECHO_CONTENT } };
      }
      return { success: true };
    },
  });

  const firstPromise = send({
    type: "EXECUTE_PACK",
    packId: "lock-sw-history",
    input: {},
    tabId: 12,
    runId: "run_hist_A",
  });
  await started;

  const rejected = await send({
    type: "EXECUTE_PACK",
    packId: "lock-sw-history",
    input: {},
    tabId: 12,
    runId: "run_hist_B",
  });
  assert.equal(rejected.success, false);
  assert.equal(rejected.code, EXECUTION_IN_PROGRESS_CODE);
  assert.ok(
    !Array.isArray(store.runHistory) || store.runHistory.length === 0,
    `被并发拒绝的请求不应写入 runHistory，实际：${JSON.stringify(store.runHistory)}`,
  );

  releaseFirst({ success: true, result: { content: ECHO_CONTENT } });
  const first = await firstPromise;
  assert.equal(first.success, true, `第一个执行应成功：${JSON.stringify(first)}`);

  const history = store.runHistory;
  assert.ok(Array.isArray(history), "真正跑完的那一次应写入 runHistory");
  assert.equal(history.length, 1, "只有真正执行的那一次落账（被拒绝的不能占一条）");
  assert.equal(history[0].pack_id, "lock-sw-history");
  assert.equal(history[0].status, "success");
});
