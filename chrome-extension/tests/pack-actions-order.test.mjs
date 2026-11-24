/**
 * N163①：Pack 卡片里「操作按钮」的 DOM 顺序 —— 「编辑」必须是**最后一个**。
 *
 * ## 为什么这条要靠 DOM 顺序守，而不是靠 CSS
 *
 * 卡片是 `[勾选框][信息 flex:1][操作列]`。操作列宽度自适应，所以它的**右端**贴着
 * 卡片右边界是稳的，**左端**会随按钮数量漂移：
 *
 * - 只有「编辑」：宽 60 ⇒ 「编辑」左边缘在卡片右侧 60px 处
 * - 「编辑 + 删除」：宽 128 ⇒ 「编辑」左边缘在 128px 处
 *
 * ⇒ 同一个功能的两个按钮左右错开 68px。修法只有一条：让「编辑」永远站在最右边
 * （先 append 删除、再 append 编辑），这样它的位置就与「删除在不在」无关了。
 *
 * ## 这组断言守什么
 *
 * 1. 自定义包：`.pack-actions` 的子元素是 `[删除, 编辑]` 这个**顺序**；
 * 2. 默认包：只有「编辑」，且它仍然是最后一个子元素；
 * 3. 所有卡片一律「最后一个子元素是 .edit-btn」—— 这条是上面两条的合取，
 *    也是「编辑贴右」的结构前提；改顺序时它会最先红。
 *
 * 第 3 条不是冗余：离开这条，第 1、2 条可以同时成立，而**新加一种卡片形态**
 * （比如以后有只读卡只放「查看」）会悄悄打破对齐而没人报。
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { loadPackEditor } from "./helpers/pack-editor-harness.mjs";

const PACKS = [
  {
    isDefault: true,
    metadata: { pack_id: "default-one", pack_name: "知识问答", description: "默认包" },
  },
  {
    isDefault: false,
    metadata: { pack_id: "custom-one", pack_name: "自定义包", description: "可编辑可删除" },
  },
];

async function loaded() {
  return loadPackEditor({
    sendMessage: async (msg) => (msg.type === "GET_ALL_PACKS" ? { packs: PACKS } : { success: true }),
  });
}

const classesOf = (el) => [...el.children].map((c) => c.className);

test("自定义包的操作按钮顺序是「删除 → 编辑」（编辑贴右的前提）", async () => {
  const { document } = await loaded();
  const card = document.querySelector('[data-pack-id="custom-one"]');
  assert.ok(card, "没找到自定义包的卡片");
  assert.deepEqual(
    classesOf(card.querySelector(".pack-actions")),
    ["delete-btn", "edit-btn"],
    "顺序反了就等于把「编辑」推离右边界 —— 那正是 N163① 要修的那个 68px 错位",
  );
});

test("默认包只有「编辑」，且它最后", async () => {
  const { document } = await loaded();
  const card = document.querySelector('[data-pack-id="default-one"]');
  assert.ok(card, "没找到默认包的卡片");
  const actions = card.querySelector(".pack-actions");
  assert.deepEqual(
    classesOf(actions),
    ["edit-btn"],
    "默认包不该有「删除」—— 想让它有，那是另一个方案（置灰占位），得单独决策",
  );
  assert.equal(
    actions.lastElementChild.className,
    "edit-btn",
    "「编辑」必须在最后；否则它与两按钮卡的「编辑」不在同一列",
  );
});

test("所有卡片的最后一个按钮都是「编辑」（对齐的结构前提）", async () => {
  const { document } = await loaded();
  const cards = [...document.querySelectorAll(".pack-card")];
  assert.equal(cards.length, 2, "样本没渲染出来，下面的断言就是空转");
  for (const card of cards) {
    const actions = card.querySelector(".pack-actions");
    assert.equal(
      actions.lastElementChild.className,
      "edit-btn",
      `卡片 ${card.dataset.packId} 的最后一个按钮不是「编辑」⇒ 它的「编辑」会与别人错开`,
    );
  }
});
