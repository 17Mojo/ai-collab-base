import { test } from "node:test";
import assert from "node:assert/strict";

import { loadPackEditor } from "./helpers/pack-editor-harness.mjs";

// ─────────────────────────────────────────────────────────────────────
// 「刷新」按钮的失败反馈（2026-11-25 UI 走查发现）
//
// 改前：
//
//   refreshBtn.addEventListener('click', async () => {
//     updateStatus('刷新中...');
//     await chrome.runtime.sendMessage({ type: 'REFRESH_PACKS' });
//     await loadPacks();
//   });
//
// 后台 REFRESH_PACKS 有两条失败路：回 `{success:false, error}`、或自己抛错让
// sendMessage reject。**两条都不看** ⇒ 状态条永远停在「刷新中...」，
// 用户点第二次也不知道发生了什么。
//
// 同一件事在设置页（`settings.js` 的检查重复入口）是看回执的 —— 两处不一致，
// 所以这不是"设计如此"，是漏了一处。
// ─────────────────────────────────────────────────────────────────────

const PACKS = {
  packs: [
    {
      metadata: { pack_id: "p1", pack_name: "示例 Pack", pack_desc: "用于测试" },
      workflow: { steps: [] },
    },
  ],
};

test("刷新失败（后台回 success:false）必须写在状态条上，并带上原因", async () => {
  const ed = await loadPackEditor({
    sendMessage: async (msg) => {
      if (msg.type === "GET_ALL_PACKS") return PACKS;
      if (msg.type === "REFRESH_PACKS") return { success: false, error: "存储读不出来" };
      return {};
    },
  });
  await ed.click("refreshBtn");

  const status = ed.statusText();
  assert.match(status, /刷新失败/, `状态条没报失败，实际是「${status}」`);
  assert.match(status, /存储读不出来/, "失败原因丢了 —— 用户只知道失败，不知道败在哪");
  assert.doesNotMatch(status, /刷新中/, "状态条卡在「刷新中...」—— 这正是改前的症状");
});

test("刷新抛错（sendMessage reject）同样要有可见反馈", async () => {
  const ed = await loadPackEditor({
    sendMessage: async (msg) => {
      if (msg.type === "GET_ALL_PACKS") return PACKS;
      if (msg.type === "REFRESH_PACKS") throw new Error("后台已卸载");
      return {};
    },
  });
  await ed.click("refreshBtn");

  const status = ed.statusText();
  assert.match(status, /刷新失败/, `状态条没报失败，实际是「${status}」`);
  assert.match(status, /后台已卸载/);
});

test("刷新成功仍要落回「已加载 N 个 Pack」（别把所有路径都说成失败）", async () => {
  // 补偿断言：上面两条都要求出现「刷新失败」，最省事的"修法"是把状态条写死成
  // 失败 —— 那会让成功路径永远报错。这条钉住成功路径。
  const ed = await loadPackEditor({
    sendMessage: async (msg) => {
      if (msg.type === "GET_ALL_PACKS") return PACKS;
      if (msg.type === "REFRESH_PACKS") return { success: true, packs: PACKS.packs };
      return {};
    },
  });
  await ed.click("refreshBtn");

  const status = ed.statusText();
  assert.match(status, /已加载 1 个 Pack/, `成功路径没恢复，实际是「${status}」`);
  assert.doesNotMatch(status, /刷新失败/);
});

test("刷新确实发出了 REFRESH_PACKS（别把按钮改成空转）", async () => {
  const ed = await loadPackEditor({
    sendMessage: async (msg) => {
      if (msg.type === "GET_ALL_PACKS") return PACKS;
      if (msg.type === "REFRESH_PACKS") return { success: true };
      return {};
    },
  });
  await ed.click("refreshBtn");
  assert.ok(
    ed.sent.some((m) => m.type === "REFRESH_PACKS"),
    `点击后没有发 REFRESH_PACKS，实际发出：${ed.sent.map((m) => m.type).join(",")}`,
  );
});
