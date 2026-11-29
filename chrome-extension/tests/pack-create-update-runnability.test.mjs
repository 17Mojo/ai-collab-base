/**
 * H-04（2026-11-29）：CREATE/UPDATE_PACK 写入前必须挡住跑不起来的 Pack。
 *
 * 修复前：两个 handler 只查 pack_id 存在性，workflow.steps 缺失、步骤缺
 * id/type 的 Pack 也能写进去，界面报「保存成功」，点运行才炸。IMPORT 早在
 * service-worker.js:599 用 packRunnabilityError 挡住了同类，CREATE/UPDATE 漏了。
 *
 * 这份测试走生产 SW（service-worker-harness）的真实消息通道：
 * 坏 Pack 回 success:false 且不落盘；好 Pack 正常保存；UPDATE 同样挡。
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { loadServiceWorker } from "./helpers/service-worker-harness.mjs";

const GOOD_PACK = {
  metadata: { pack_id: "good", pack_name: "能跑的 Pack" },
  workflow: { steps: [{ id: "s1", name: "步骤一", type: "local", config: {} }] },
};

test("H-04-a CREATE：缺 workflow.steps 的 Pack 被拒且不落盘", async () => {
  const sw = await loadServiceWorker([]);
  const bad = { metadata: { pack_id: "bad", pack_name: "坏 Pack" }, workflow: {} };
  const reply = await sw.send({ type: "CREATE_PACK", packData: bad });
  assert.equal(reply.success, false, "跑不起来的 Pack 必须被拒");
  assert.match(reply.error, /未保存/);
  assert.match(reply.error, /workflow.steps/);
  assert.equal(sw.store.packs.some((p) => p.metadata?.pack_id === "bad"), false, "坏 Pack 不能落盘");
});

test("H-04-b CREATE：步骤缺 type 的 Pack 被拒", async () => {
  const sw = await loadServiceWorker([]);
  const bad = {
    metadata: { pack_id: "bad2" },
    workflow: { steps: [{ id: "s1", name: "缺 type" }] },
  };
  const reply = await sw.send({ type: "CREATE_PACK", packData: bad });
  assert.equal(reply.success, false);
  assert.match(reply.error, /缺少 id \/ type|type/);
  assert.equal(sw.store.packs.length, 0);
});

test("H-04-c CREATE：合法 Pack 正常保存（不误拒）", async () => {
  const sw = await loadServiceWorker([]);
  const reply = await sw.send({ type: "CREATE_PACK", packData: GOOD_PACK });
  assert.deepEqual(reply, { success: true, packId: "good" });
  assert.equal(sw.store.packs.length, 1);
  assert.equal(sw.store.packs[0].metadata.pack_id, "good");
});

test("H-04-d UPDATE：坏 Pack 被拒，原有 Pack 不被覆盖", async () => {
  const sw = await loadServiceWorker([GOOD_PACK]);
  const bad = { metadata: { pack_id: "good", pack_name: "被改坏" }, workflow: { steps: [] } };
  const reply = await sw.send({
    type: "UPDATE_PACK",
    packId: "good",
    packData: bad,
  });
  assert.equal(reply.success, false);
  assert.match(reply.error, /未保存/);
  // 原有好 Pack 必须原样保留
  const kept = sw.store.packs.find((p) => p.metadata?.pack_id === "good");
  assert.equal(kept.metadata.pack_name, "能跑的 Pack", "坏更新不能覆盖原有 Pack");
});
