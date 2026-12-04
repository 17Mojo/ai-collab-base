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
import { readFileSync } from "node:fs";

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

// ─────────────────────────────────────────────────────────────────────
// N202：一排灰框必须有解释
// ─────────────────────────────────────────────────────────────────────

/**
 * 预设态下 6 个字段 + 保存按钮全是灰的。修之前页面上能提供的线索只有右上角
 * 徽章「预设」和标题「查看风格」—— 一模一样的灰，也可以解读成「页面坏了」
 * 或「我权限不够」。
 *
 * 这一组钉三件事，缺一件修法就是假的：
 *   1. 预设态**必须**有那条解释；
 *   2. 自定义态 / 新建态**必须没有**（常驻提示在不该出现的时候出现，会被读成
 *      「这个风格也是只读的」）；
 *   3. 解释里要说清**怎么办**（另存一份），而不只是「不能改」——
 *      「不能改」是事实，「怎么才能改」才是用户要的。
 */
test("★★ N202：预设只读态必须有一句解释 —— 一排灰框不等于「这是预设」", async () => {
  const p = await loadStyleEditor();
  await p.click(PRESET);

  const note = p.document.getElementById("presetNote");
  assert.ok(note, "页面上必须有 #presetNote（解释条）");
  assert.equal(note.hidden, false, `预设态下解释条必须显示出来。实际 hidden=${note.hidden}`);

  const text = note.textContent.trim();
  assert.ok(text.length >= 10, `解释条不能是空的占位。实际「${text}」`);
  // 要说清「为什么灰」——只说「不能改」等于什么都没解释
  assert.match(text, /只读|不可编辑/, `要说明这是只读状态。实际「${text}」`);
  // 要说清「怎么才能改」——这是用户真正的下一个动作
  assert.match(
    text,
    /另存|新建|创建/,
    `要说清想改该怎么办（另存/新建一份）。只说「不能改」，用户仍然只能离开。实际「${text}」`,
  );
  assert.equal(
    note.getAttribute("role"),
    "note",
    "读屏软件要把它当说明念，而不是当正文淹没在表单里",
  );
});

test("★★ N202：自定义态不该出现那条解释 —— 常驻提示在不该出现时会变成误导", async () => {
  const p = await loadStyleEditor();
  await p.click(CUSTOM);

  const note = p.document.getElementById("presetNote");
  assert.ok(note, "节点要在（只是藏起来）");
  assert.equal(
    note.hidden,
    true,
    `自定义风格是可编辑的，这里挂着「只读」提示会让人以为自己不能改。实际 hidden=${note.hidden}`,
  );
});

test("★ N202：新建态同样不显示，且从预设切到新建时会收起来", async () => {
  const p = await loadStyleEditor();
  await p.click(PRESET);
  assert.equal(p.document.getElementById("presetNote").hidden, false, "前置条件：先让它是显示的");

  await p.click("#createBtn");
  assert.equal(p.title(), "创建新风格");
  assert.equal(
    p.document.getElementById("presetNote").hidden,
    true,
    "新建态是可编辑的 —— 上一个状态留下的提示必须收起，否则它就成了常驻噪音",
  );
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

test("后端连不上 ⇒ 空态说清「没启动」并给出可复制的启动命令（P2-3）", async () => {
  const p = await loadStyleEditor({ fetchFails: true });
  const grid = p.document.getElementById("stylesGrid");

  // 旧文案「无法连接后端服务」只说清了症状，没说清是什么、怎么办。
  assert.match(grid.textContent, /后端没有启动/, `实际「${grid.textContent.trim()}」`);

  const cmd = p.document.getElementById("backendCmd");
  assert.ok(cmd, "没启动时必须把启动命令直接摆出来，而不是让用户去翻文档");
  // 端口从唯一配置派生，测试不再抄字面量。
  const cfg = readFileSync(new URL("../public/backend-config.js", import.meta.url), "utf8");
  const port = /const\s+BASE_URL\s*=\s*["'][^"']+:(\d+)["']/.exec(cfg)?.[1];
  assert.ok(port, "backend-config.js 里找不到端口");
  assert.match(cmd.textContent, new RegExp(`uvicorn app\\.main:app --port ${port}`), `实际「${cmd.textContent}」`);
  assert.match(cmd.textContent, /local-backend/, "命令里要含 cd 到后端的路径，否则照抄跑不起来");

  assert.ok(p.document.getElementById("copyBackendCmdBtn"), "要给复制按钮：命令有 70 多个字符，手抄必错");
  assert.ok(p.document.getElementById("retryBackendBtn"), "要给重试：用户起完服务不该刷新整页");

  // 失败也要留痕：只给用户一句「没启动」而后台一行日志都没有，排障时无从下手
  assert.ok(
    p.logs.some((l) => /Failed to load styles/.test(l.msg)),
    `应当有一条 console.error 记录，实际 ${JSON.stringify(p.logs)}`,
  );
});

test("★ P2-3：点「↻ 重试」过后端恢复 ⇒ 空态消失、卡片出现", async () => {
  const p = await loadStyleEditor({ fetchFails: true });
  assert.ok(p.document.getElementById("backendDown"), "前提：先处于失败态");

  p.setOffline(false); // 用户去把后端起起来了
  await p.click("#retryBackendBtn");

  assert.equal(p.document.getElementById("backendDown"), null, "恢复后空态必须消失，否则用户会以为还挂着");
  assert.equal(p.document.querySelectorAll(".style-card").length, 2, "应当渲染出 fixture 里那两张卡");
});

test("★ P2-4：保存失败按「未启动」分类，不把 Failed to fetch 原样丢给用户", async () => {
  const p = await loadStyleEditor();
  await p.click("#createBtn");
  p.type("#styleName", "offline-style");

  p.setOffline(true); // 保存那一刻后端挂了
  const form = p.document.getElementById("styleForm");
  form.dispatchEvent(new p.window.Event("submit", { bubbles: true, cancelable: true }));
  await p.settle();

  const text = p.toastText();
  assert.match(text, /保存失败（未启动）/, `实际「${text}」`);
  assert.doesNotMatch(text, /^Failed to fetch$/, "裸异常文案不是给用户看的东西");
});

test("★ P2-4：4xx 归「校验」，不许说成「未启动」（否则用户会去重启一个在跑的服务）", async () => {
  const p = await loadStyleEditor();
  await p.click(CUSTOM);
  // 后端在跑，但拒绝了这次写入：422 + detail
  p.window.fetch = async () => ({ ok: false, status: 422, json: async () => ({ detail: "name 已存在" }) });

  const form = p.document.getElementById("styleForm");
  form.dispatchEvent(new p.window.Event("submit", { bubbles: true, cancelable: true }));
  await p.settle();

  const text = p.toastText();
  assert.match(text, /保存失败（校验）/, `实际「${text}」`);
  assert.match(text, /name 已存在/, "后端的 detail 要透出来，否则用户不知道改哪里");
  assert.doesNotMatch(text, /未启动/, "4xx 不是没启动");
});

test("★ P2-3：4xx/5xx 不给启动命令 —— 服务在跑，让用户再 uvicorn 一遍是误导", async () => {
  const p = await loadStyleEditor({ fetchFails: true }); // 先进失败态拿到「重试」
  p.window.fetch = async () => ({ ok: false, status: 500, json: async () => ({ detail: "boom" }) });
  await p.click("#retryBackendBtn");

  const title = p.document.getElementById("backendDownTitle");
  assert.ok(title, "500 也要显示空态，不能静默留白");
  assert.equal(title.textContent, "后端暂时不可用");
  assert.equal(p.document.getElementById("backendCmd"), null, "500 时不该出现启动命令");
  assert.ok(p.document.getElementById("retryBackendBtn"), "仍然要能重试");
});
