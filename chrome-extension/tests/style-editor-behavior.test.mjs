/**
 * style-editor 的**交互逻辑**单测（jsdom，秒级）。
 *
 * ## 这一页此前只有两头：静态扫描 + 11 分钟的浏览器全量
 *
 * 中间那层「几秒钟验一条分支」是空的，代价在 2026-11-25 连着付了两次：
 * N199（点「+ 创建新风格」会静默清空未保存内容）与 `alreadySame`
 * （重复点同一张卡会重填表单）。两条都是**纯逻辑**问题 —— 逻辑问题靠 11 分钟的
 * 真机测试去发现，等于把「能不能查出来」交给运气。
 *
 * ## 每条用例都在守一个具体的坑，不是凑覆盖率
 *
 * | 用例 | 守的是 |
 * |---|---|
 * | 空表单重复点新建 → 提示「已在新建表单中」 | alreadyNew 分支真的走到了 |
 * | ★ 有内容重复点新建 + 取消 → 一字不丢 | N199：clearForm 静默丢弃 |
 * | 有内容 + 确认 → 清空并说清 | 丢弃是用户同意过的，不能连提示都没有 |
 * | ★ 重复点同一张卡 → 不重填 | alreadySame：populateForm 冲掉未保存改动 |
 * | ★ 预设态 6 字段 + 保存全锁、删除隐藏 | 整段 `if (style.is_preset)` |
 * | 保存自定义 → PUT body 是用户输入 | 表单读的是 DOM 还是内部状态 |
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { loadStyleEditor } from "./helpers/style-editor-harness.mjs";

const PRESET = '.style-card[data-name="concise"] .style-card-open';
const CUSTOM = '.style-card[data-name="warm"] .style-card-open';

const FIELDS = ["#styleName", "#displayName", "#stylePrefix", "#styleSuffix", "#styleTone", "#styleKeywords"];

test("首屏：预设卡与自定义卡都渲染出来（harness 基线）", async () => {
  const p = await loadStyleEditor();
  assert.equal(p.document.querySelectorAll(".style-card").length, 2);
  assert.ok(p.document.querySelector('.style-card.preset[data-name="concise"]'), "预设卡要带 .preset");
  assert.ok(p.document.querySelector('.style-card[data-name="warm"]'));
});

test("新建态：删除按钮隐藏、标题「创建新风格」、字段可用", async () => {
  const p = await loadStyleEditor();
  await p.click("#createBtn");
  assert.equal(p.title(), "创建新风格");
  assert.equal(p.deleteVisible(), false, "新建态不该显示删除按钮");
  for (const f of FIELDS) assert.equal(p.fieldDisabled(f), false, `${f} 在新建态应可编辑`);
});

test("首次进新建**不**提示 —— 面板展开本身就是明显变化，再加一句话是噪音", async () => {
  const p = await loadStyleEditor();
  await p.click("#createBtn");
  assert.equal(p.toastText(), "", `实际提示「${p.toastText()}」`);
  assert.equal(p.confirmCalls.length, 0, "空表单首次进入不该问「要丢内容吗」");
});

test("空表单重复点「+ 创建新风格」→ 说清「已在新建表单中」", async () => {
  const p = await loadStyleEditor();
  await p.click("#createBtn");
  await p.click("#createBtn"); // 第二次
  assert.match(p.toastText(), /已在新建表单中/);
  assert.equal(p.confirmCalls.length, 0, "没内容可丢，不该弹确认");
});

test("★ N199：有内容时重复点新建，取消 ⇒ 内容一字不丢", async () => {
  const p = await loadStyleEditor({ confirmAnswer: false });
  await p.click("#createBtn");
  p.type("#styleName", "我的草稿");
  p.type("#styleTone", "克制一点");

  await p.click("#createBtn"); // 第二次，应当先问

  assert.equal(p.confirmCalls.length, 1, `应当问一次，实际 ${p.confirmCalls.length} 次`);
  assert.match(p.confirmCalls[0], /未保存/);
  assert.equal(p.fieldValue("#styleName"), "我的草稿", "取消后内容必须还在");
  assert.equal(p.fieldValue("#styleTone"), "克制一点");
  assert.match(p.toastText(), /已在新建表单中|^$/, "取消不该说「已清空」");
});

test("★ N199：取消之后 formDirty 仍是真 —— 再点一次还要问", async () => {
  const p = await loadStyleEditor({ confirmAnswer: false });
  await p.click("#createBtn");
  p.type("#styleName", "草稿");
  await p.click("#createBtn"); // 第一次问，取消
  await p.click("#createBtn"); // 再点，仍该问
  assert.equal(
    p.confirmCalls.length,
    2,
    "取消时若顺手清了 formDirty，第二次就会静默把内容冲掉 —— 那正是 N199 的形态",
  );
});

test("有内容 + 确认丢弃 ⇒ 清空，并明说「已清空未保存的内容」", async () => {
  const p = await loadStyleEditor({ confirmAnswer: true });
  await p.click("#createBtn");
  p.type("#styleName", "要丢掉的草稿");

  await p.click("#createBtn");

  assert.equal(p.confirmCalls.length, 1);
  assert.equal(p.fieldValue("#styleName"), "", "确认后应当清空");
  assert.match(p.toastText(), /已清空未保存的内容/, `实际「${p.toastText()}」`);
});

test("编辑自定义风格：删除按钮可见、标题「编辑风格」、字段被真实数据填充", async () => {
  const p = await loadStyleEditor();
  await p.click(CUSTOM);
  assert.equal(p.title(), "编辑风格");
  assert.equal(p.deleteVisible(), true, "自定义风格可删，按钮要露出来");
  assert.equal(p.fieldValue("#styleName"), "warm", "表单要被真实数据填充，不是空白");
  assert.equal(p.fieldValue("#displayName"), "温和");
  for (const f of FIELDS) assert.equal(p.fieldDisabled(f), false);
});

test("★ 预设风格：6 字段 + 保存全 disabled、删除隐藏、标题「查看风格」", async () => {
  const p = await loadStyleEditor();
  await p.click(PRESET);

  assert.equal(p.title(), "查看风格", "预设是只读的，标题不能说「编辑」");
  assert.equal(p.deleteVisible(), false, "预设不可删");
  for (const f of FIELDS) {
    assert.equal(p.fieldDisabled(f), true, `${f} 在预设态必须锁上（否则用户改了也存不进去）`);
  }
  assert.equal(p.fieldDisabled("#saveBtn"), true, "预设态保存必须禁用");
  // 但值要看得见：只读不等于空白
  assert.equal(p.fieldValue("#styleName"), "concise");
});

test("★ alreadySame：重复点同一张卡只提示，不重填 —— 未保存的改动不许被冲掉", async () => {
  const p = await loadStyleEditor();
  await p.click(CUSTOM);
  p.type("#styleName", "我改过的名字");
  p.type("#styleTone", "我改过的基调");

  await p.click(CUSTOM); // 再点同一张卡

  assert.equal(p.fieldValue("#styleName"), "我改过的名字", "重填会把用户没保存的改动冲掉");
  assert.equal(p.fieldValue("#styleTone"), "我改过的基调");
  assert.match(p.toastText(), /正在编辑：温和/, `实际「${p.toastText()}」`);
});

test("重复点预设卡 ⇒ 说「正在查看」而不是「正在编辑」", async () => {
  const p = await loadStyleEditor();
  await p.click(PRESET);
  await p.click(PRESET);
  assert.match(p.toastText(), /正在查看：简洁/, `只读的东西别叫「编辑」，实际「${p.toastText()}」`);
});

test("保存自定义 ⇒ PUT 的 body 是用户输入的值（读的是 DOM，不是内部状态）", async () => {
  const p = await loadStyleEditor();
  await p.click(CUSTOM);
  p.type("#styleName", "warm");
  p.type("#displayName", "更温和");
  p.type("#styleTone", "先共情");
  p.type("#styleKeywords", "共情, 建议 ,");

  const form = p.document.getElementById("styleForm");
  form.dispatchEvent(new p.window.Event("submit", { bubbles: true, cancelable: true }));
  await new Promise((r) => setTimeout(r, 80));

  const put = p.requests.find((r) => r.method === "PUT");
  assert.ok(put, `应当发出 PUT，实际 ${JSON.stringify(p.requests.map((r) => r.method))}`);
  assert.match(put.url, /\/api\/soul\/styles\/warm$/);
  assert.equal(put.body.display_name, "更温和");
  assert.deepEqual(put.body.keywords, ["共情", "建议"], "关键词要 trim 且丢掉空项");
});

test("后端连不上 ⇒ 明说「无法连接后端服务」，不静默留白", async () => {
  const p = await loadStyleEditor({ fetchFails: true });
  const grid = p.document.getElementById("stylesGrid");
  assert.match(grid.textContent, /无法连接后端服务/, `实际「${grid.textContent.trim()}」`);
  // 失败也要留痕：只给用户一句「无法连接」而后台一行日志都没有，排障时无从下手
  assert.ok(
    p.logs.some((l) => /Failed to load styles/.test(l.msg)),
    `应当有一条 console.error 记录，实际 ${JSON.stringify(p.logs)}`,
  );
});
