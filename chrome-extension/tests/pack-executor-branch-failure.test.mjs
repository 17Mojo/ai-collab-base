/**
 * H-02（2026-11-29）：Pack 分支路径里，失败的步骤不能被回成「成功」。
 *
 * 修复前：顺序路径失败即 throw（正确落 FAILED），但只要 workflow 里有任一
 * step 带 branches 非空 ⇒ 走 _executeWorkflowWithBranching，那里的失败若没有
 * on_error 接管就静默推进，最后落到 COMPLETED —— 界面显示「执行成功」，
 * 实际步骤早失败了。
 *
 * 这份测试用「必填字段缺失」制造**确定性失败**（不碰 chrome、不靠超时），
 * 断言带分支的 workflow 仍落 FAILED 且失败原因留档。
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import PackExecutor from "../src/background/pack-executor.js";

function makeExecutorWith(pack) {
  const executor = new PackExecutor();
  executor.packs.set(pack.id, pack);
  return executor;
}

test("H-02-a 分支路径：步骤失败且无 on_error 接管 ⇒ 落 FAILED，不回 COMPLETED", async () => {
  const pack = {
    id: "branch-fail-no-handler",
    workflow: {
      steps: [
        {
          id: "step1",
          type: "local",
          name: "缺输入的步骤",
          branches: [{ field: "x", op: "exists", target_step: "end" }], // 触发分支路径
          config: { required_fields: ["mustProvide"] },
        },
        {
          id: "step2",
          type: "local",
          name: "不该被执行的后续步骤",
        },
      ],
    },
  };
  const executor = makeExecutorWith(pack);
  const result = await executor.execute(pack.id, {}); // 故意不传 mustProvide

  assert.equal(result.status, "failed", "失败必须落 FAILED，不能回 COMPLETED");
  assert.ok(result.errors.length > 0, "失败原因必须留档");
  assert.match(result.errors[0].message, /step1 failed/);
  const step1 = result.steps.find((s) => s.id === "step1");
  assert.equal(step1.success, false);
  assert.match(step1.error, /缺少必填输入/);
  // 后续步骤不该在失败后被静默执行
  assert.equal(
    result.steps.some((s) => s.id === "step2"),
    false,
    "失败后不该继续执行后续步骤",
  );
});

test("H-02-b 分支路径：有 on_error 接管时仍走错误分支（不被误伤）", async () => {
  const pack = {
    id: "branch-fail-with-handler",
    workflow: {
      steps: [
        {
          id: "step1",
          type: "local",
          branches: [{ field: "x", op: "exists", target_step: "end" }],
          config: { required_fields: ["mustProvide"] },
          on_error: "recover",
        },
        {
          id: "recover",
          type: "local",
          name: "错误恢复步骤",
          config: { template: "recovered" },
        },
      ],
    },
  };
  const executor = makeExecutorWith(pack);
  const result = await executor.execute(pack.id, {});

  // 有 on_error 接管 ⇒ 不 throw，走恢复步骤，整链可落 COMPLETED。
  // 这是合法语义，H-02 的修复不能误伤它。
  const step1 = result.steps.find((s) => s.id === "step1");
  assert.equal(step1.success, false, "step1 本身仍是失败的");
  assert.ok(
    result.steps.some((s) => s.id === "recover"),
    "on_error 指定的恢复步骤必须被执行",
  );
});
