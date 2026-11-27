/**
 * N212：后端支持 7 种产物，UI 就必须能选中 7 种。
 *
 * 2026-11-26 全量实测发现：后端 `valid_types` 有 7 种，popup 却只有 3 个
 * checkbox，`getSelectedStudioTypes()` 也只读那 3 个 —— infographic / mindmap /
 * flashcards / briefing 全链路不可达，用户根本选不中。
 *
 * 这组用例从真实 popup DOM 出发，勾中每一个 checkbox 后看发出的消息，
 * 保证「UI 可达」这件事不靠人肉记得补。
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { loadPopup } from "./helpers/popup-harness.mjs";

const ALL_TYPES = [
  "audio", "video", "slides",
  "infographic", "mindmap", "flashcards", "briefing",
];

const NOTEBOOK_URL = "https://notebook.google.com/notebook/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

async function generateWith(types) {
  const sent = [];
  const dom = await loadPopup(
    [],
    async (msg) => {
      sent.push(msg);
      return { success: true, artifacts: [] };
    },
    { tabUrl: NOTEBOOK_URL },
  );
  for (const type of types) {
    const cb = dom.window.document.getElementById(`studio-${type}`);
    assert.ok(cb, `#studio-${type} 不存在`);
    cb.click();
  }
  dom.window.document.getElementById("generate-studio-btn").click();
  await new Promise((r) => setTimeout(r, 0));
  return sent.filter((m) => m?.type === "GENERATE_STUDIO_ARTIFACTS");
}

test("N212-A：7 种类型逐个都能从 popup 选中并发出", async () => {
  for (const type of ALL_TYPES) {
    const calls = await generateWith([type]);
    assert.equal(calls.length, 1, `${type} 勾选后没发消息`);
    assert.deepEqual([...calls[0].contentTypes], [type], `${type} 发出的类型不对`);
  }
});

test("N212-B：全勾时 7 种一次性进入同一条消息", async () => {
  const sent = [];
  const dom = await loadPopup(
    [],
    async (msg) => {
      sent.push(msg);
      return { success: true, artifacts: [] };
    },
    { tabUrl: NOTEBOOK_URL },
  );
  const doc = dom.window.document;
  for (const type of ALL_TYPES) doc.getElementById(`studio-${type}`).click();
  assert.equal(doc.getElementById("generate-studio-btn").disabled, false);
  doc.getElementById("generate-studio-btn").click();
  await new Promise((r) => setTimeout(r, 0));
  const calls = sent.filter((m) => m?.type === "GENERATE_STUDIO_ARTIFACTS");
  assert.equal(calls.length, 1);
  assert.deepEqual([...calls[0].contentTypes], ALL_TYPES);
});

test("N212-C：新增 4 个 checkbox 漏接 change 事件时按钮仍会禁用 —— 反向对照", async () => {
  // 只勾新增的 briefing，按钮必须可用。这一条专门挡「HTML 加了、JS 没接监听」
  // 的半截改动（那样用户勾了按钮还灰着，看起来像功能坏了）。
  const sent = [];
  const dom = await loadPopup(
    [],
    async (msg) => {
      sent.push(msg);
      return { success: true, artifacts: [] };
    },
    { tabUrl: NOTEBOOK_URL },
  );
  const doc = dom.window.document;
  const cb = doc.getElementById("studio-briefing");
  cb.checked = true;
  cb.dispatchEvent(new dom.window.Event("change"));
  assert.equal(doc.getElementById("generate-studio-btn").disabled, false);
});
