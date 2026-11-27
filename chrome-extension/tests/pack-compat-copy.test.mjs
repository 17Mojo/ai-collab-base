/**
 * 复制「兼容性检查命令」的三方证据与负向用例（台账 N220）。
 *
 * ## N220 的原话与它拦的是什么
 *
 * 最省事、也最能骗人的断言写法是：
 *
 * ```js
 * await btn.click();
 * assert.ok(!error);          // 空串、写错对象、根本没写 —— 一律通过
 * ```
 *
 * 因为扩展页**读不回**剪贴板（没有 `clipboardRead`，也不许为了断言去加），
 * 一旦用「点了没抛异常」收口，用户粘贴到终端是空串这件事永远不会被发现。
 *
 * 所以这里验的是三件事，且互相独立：
 *
 * 1. **入参**：`writeText` 收到的字符串 === 页面常显的命令（不是「调用过」）；
 * 2. **同源**：页面常显 === toast 里带的那一串（两处由同一变量渲染，
 *    所以能排除「复制了别的东西」）；
 * 3. **负向**：目标版本为空时**一次都不许写**，而且页面上不许留一条
 *    `--target ` 结尾的坏命令让人手抄。
 *
 * ## 为什么用 harness 的剪贴板桩而不是 jsdom 默认行为
 *
 * jsdom 没有 `navigator.clipboard` ⇒ 不桩的话生产代码永远走 catch 分支，
 * 「复制成功」这条路径在单测里**根本到不了**。这跟 N220 描述的病是同一个：
 * 测了一条代码里不存在的路径，还把它当成了主路径。
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { loadPackEditor } from "./helpers/pack-editor-harness.mjs";

/** 命令的规范形状（N220 verify_hint 原文给的正则） */
const CMD_SHAPE = /^python3 -m ai_collab\.cli pack check-compat --source \S+ --target \S+$/;

/** 带版本的 Pack：source 必须取自它，而不是默认 1.0.0 */
const PACKS_WITH_VERSION = {
  packs: [
    {
      metadata: { pack_id: "p-ver", pack_name: "带版本的 Pack", description: "用于兼容性命令", version: "2.3.4" },
      workflow: { steps: [{ id: "s1", name: "分析", type: "analysis", branches: [], config: {} }] },
    },
  ],
};

/**
 * 装载页面并打开第 0 个 Pack。
 *
 * @param {object} [opts]
 * @param {"ok"|"fail"|"missing"} [opts.clipboard]
 */
async function openEditor({ clipboard = "ok" } = {}) {
  const ed = await loadPackEditor({
    clipboard,
    sendMessage: async (msg) => (msg.type === "GET_ALL_PACKS" ? PACKS_WITH_VERSION : { success: true }),
  });
  await ed.clickSel(".pack-card .edit-btn", 0);
  return ed;
}

/**
 * 填目标版本（生产代码读 `input.value`，不监听 input 事件，直接赋值即可）。
 *
 * @param {any} ed
 * @param {string} value
 */
function fillTarget(ed, value) {
  ed.document.getElementById("compatTarget").value = value;
}

const cmdBox = (ed) => ed.document.getElementById("compatCmdText");

/* ───────────────────────── 负向：不许复制空串 ───────────────────────── */

test("目标版本为空 ⇒ 一次都不写剪贴板，也不在页面上留坏命令", async () => {
  const ed = await openEditor();
  fillTarget(ed, "   "); // 只有空格，trim 后为空
  await ed.click("copyCompatCmdBtn");

  assert.equal(ed.clipboardWrites.length, 0, "目标版本为空时不许写剪贴板（空串也算写）");
  assert.match(ed.statusText(), /请先填写目标版本/, `状态栏要说清原因，实际「${ed.statusText()}」`);
  assert.equal(cmdBox(ed).hidden, true, "没有有效命令时命令区必须收起");
  assert.equal(cmdBox(ed).textContent.trim(), "", "不许把 `--target ` 结尾的坏命令摊在页面上");
});

test("空目标报错后焦点落到目标版本输入框（错误要指得到地方）", async () => {
  const ed = await openEditor();
  fillTarget(ed, "");
  await ed.click("copyCompatCmdBtn");

  assert.equal(ed.document.activeElement?.id, "compatTarget");
});

test("先报错再补全 ⇒ 状态翻成成功，命令出现（错误态不许粘住）", async () => {
  const ed = await openEditor();
  fillTarget(ed, "");
  await ed.click("copyCompatCmdBtn");
  assert.match(ed.statusText(), /请先填写目标版本/);

  fillTarget(ed, "2.0.0");
  await ed.click("copyCompatCmdBtn");

  assert.match(ed.statusText(), /已复制兼容性检查命令/);
  assert.equal(cmdBox(ed).hidden, false);
  assert.equal(ed.clipboardWrites.length, 1, "只有补全后的那一次写入");
});

/* ───────────────────────── 正向：三方同源 ───────────────────────── */

test("命令入参 = 页面常显 = toast 里的串，且形状符合 N220 给的正则", async () => {
  const ed = await openEditor();
  fillTarget(ed, "2.0.0");
  await ed.click("copyCompatCmdBtn");

  const expected = "python3 -m ai_collab.cli pack check-compat --source 2.3.4 --target 2.0.0";
  assert.equal(ed.clipboardWrites.length, 1);
  assert.equal(ed.clipboardWrites[0], expected, "写进剪贴板的必须是这条命令本身");
  assert.equal(cmdBox(ed).textContent.trim(), expected, "页面常显要与写入同源");
  assert.ok(ed.statusText().includes(expected), `toast 要带完整命令串，实际「${ed.statusText()}」`);
  assert.match(ed.clipboardWrites[0], CMD_SHAPE);
});

test("source 取自当前 Pack 的 metadata.version，不是默认 1.0.0", async () => {
  const ed = await openEditor();
  fillTarget(ed, "3.0.0");
  await ed.click("copyCompatCmdBtn");

  assert.match(ed.clipboardWrites[0], /--source 2\.3\.4/);
  assert.doesNotMatch(ed.clipboardWrites[0], /--source 1\.0\.0/);
});

test("目标版本前后空格不会带进命令（否则 CLI 拿到带空格的参数）", async () => {
  const ed = await openEditor();
  fillTarget(ed, "  2.0.0  ");
  await ed.click("copyCompatCmdBtn");

  assert.match(ed.clipboardWrites[0], /--target 2\.0\.0$/);
  assert.doesNotMatch(ed.clipboardWrites[0], /--target\s{2,}/);
});

/* ───────────────────────── 复制失败：不报成功，命令留给人抄 ───────────────────────── */

test("剪贴板写入被拒 ⇒ 明说失败 + 命令仍可见可抄，不许报成功", async () => {
  const ed = await openEditor({ clipboard: "fail" });
  fillTarget(ed, "2.0.0");
  await ed.click("copyCompatCmdBtn");

  assert.equal(ed.clipboardWrites.length, 0);
  assert.match(ed.statusText(), /复制失败/, `实际「${ed.statusText()}」`);
  assert.doesNotMatch(ed.statusText(), /已复制/);
  // 命令要留在页面上 —— 这正是「回读不了」时用户唯一的兜底
  assert.equal(cmdBox(ed).hidden, false);
  assert.match(cmdBox(ed).textContent.trim(), CMD_SHAPE);
  assert.ok(ed.statusText().includes(cmdBox(ed).textContent.trim()), "失败文案里也要带命令，方便直接看");
});

test("根本没有 navigator.clipboard（非安全上下文）⇒ 同一条失败路径，不崩不假报", async () => {
  const ed = await openEditor({ clipboard: "missing" });
  fillTarget(ed, "2.0.0");
  await ed.click("copyCompatCmdBtn");

  assert.match(ed.statusText(), /复制失败/);
  assert.doesNotMatch(ed.statusText(), /已复制/);
  assert.equal(cmdBox(ed).hidden, false, "命令仍要显示");
});

test("失败后剪贴板恢复正常 ⇒ 再点一次能成功（不把失败缓存下来）", async () => {
  const ed = await openEditor({ clipboard: "fail" });
  fillTarget(ed, "2.0.0");
  await ed.click("copyCompatCmdBtn");
  assert.match(ed.statusText(), /复制失败/);

  ed.setClipboard("ok");
  await ed.click("copyCompatCmdBtn");

  assert.equal(ed.clipboardWrites.length, 1);
  assert.match(ed.statusText(), /已复制兼容性检查命令/);
});
