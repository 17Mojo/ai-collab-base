/**
 * H-06（2026-11-29）：pack-editor 必须把 GET_ALL_PACKS 回执里的
 * duplicates / unrecognized 说出来，不能静默吞掉。
 *
 * 后台 GET_ALL_PACKS 明确回 duplicates（storage 里被折叠的同 id 重复），
 * 并给缺 metadata.pack_id 的旧格式残留打 unrecognized:true。popup 早已把
 * 两者都展示出来（去重折叠提示 + 旧格式警告行），但 pack-editor 的 loadPacks
 * 只取 response.packs，把两条信号全丢了——用户以为数据一直干净。
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { loadPackEditor } from "./helpers/pack-editor-harness.mjs";

/** 一个正常的 Pack + 一个旧格式残留（缺 metadata.pack_id） */
const REPLY = {
  type: "GET_ALL_PACKS",
  payload: {
    packs: [
      {
        metadata: { pack_id: "ok1", pack_name: "正常 Pack", description: "d" },
        workflow: { steps: [{ id: "s1", type: "local" }] },
      },
      {
        // 旧格式：顶层 pack_id，缺 metadata.pack_id ⇒ 后台会打 unrecognized:true
        pack_id: "legacy1",
        unrecognized: true,
        workflow: { steps: [] },
      },
    ],
    duplicates: ["ok1", "ok1"],
  },
};

function makeSendMessage(reply) {
  return async (msg) => {
    if (msg.type === "GET_ALL_PACKS") return { packs: reply.payload.packs, duplicates: reply.payload.duplicates };
    // 其他消息给一个无害的默认回执
    return { success: true, packs: reply.payload.packs };
  };
}

test("H-06-a duplicates 折叠数量写进状态栏", async () => {
  const h = await loadPackEditor({ sendMessage: makeSendMessage(REPLY) });
  const status = h.statusText();
  assert.match(status, /已加载 2 个 Pack/, `状态栏应报数量，实际：${status}`);
  assert.match(status, /2 条同 id 重复已折叠/, `状态栏应报折叠数量，实际：${status}`);
  assert.match(status, /ok1/, `状态栏应点名重复的 id，实际：${status}`);
});

test("H-06-b 旧格式残留卡片带 pack-unrecognized 类 + 可见警告", async () => {
  const h = await loadPackEditor({ sendMessage: makeSendMessage(REPLY) });
  const doc = h.document;
  const unrecognizedCard = doc.querySelector(".pack-card.pack-unrecognized");
  assert.ok(unrecognizedCard, "旧格式 Pack 必须有 pack-unrecognized 卡片");
  assert.equal(unrecognizedCard.dataset.unrecognized, "true");
  const warn = unrecognizedCard.querySelector(".pack-warn");
  assert.ok(warn, "旧格式 Pack 必须有可见警告行");
  assert.match(warn.textContent, /无法识别/);
  // 标题要兜底成「旧格式 Pack（…）」，不能是空/undefined
  const title = unrecognizedCard.querySelector("h2");
  assert.match(title.textContent, /旧格式 Pack/);
});

test("H-06-c 正常 Pack 不被误标成 unrecognized", async () => {
  const h = await loadPackEditor({ sendMessage: makeSendMessage(REPLY) });
  const doc = h.document;
  const cards = doc.querySelectorAll(".pack-card");
  assert.equal(cards.length, 2);
  // 只有一张带 pack-unrecognized
  assert.equal(doc.querySelectorAll(".pack-card.pack-unrecognized").length, 1);
  const okCard = [...cards].find((c) => c.dataset.packId === "ok1");
  assert.ok(okCard);
  assert.equal(okCard.querySelector(".pack-warn"), null, "正常 Pack 不该有警告行");
});

test("H-06-d 无 duplicates 时不出现折叠提示", async () => {
  const noDup = {
    type: "GET_ALL_PACKS",
    payload: {
      packs: [{ metadata: { pack_id: "solo", pack_name: "唯一" }, workflow: { steps: [] } }],
      duplicates: [],
    },
  };
  const h = await loadPackEditor({ sendMessage: makeSendMessage(noDup) });
  const status = h.statusText();
  assert.doesNotMatch(status, /重复已折叠/, `无重复时不该有折叠提示，实际：${status}`);
});
