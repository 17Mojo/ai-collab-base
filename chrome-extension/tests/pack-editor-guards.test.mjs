/**
 * Pack 编辑器两条「只验到一半」的路径：**确认之后**与**非法值**。
 *
 * ## 为什么单独一个文件
 *
 * 此前这两块各有一个覆盖，但都停在半路：
 *
 * 1. **删除**：真机走查的 `confirm/alert/prompt` 被接管、默认 cancel，
 *    所以只证明了「点删除 → 弹确认框」。`confirm` 之后到底删没删、
 *    删的是不是这个 id、失败怎么报 —— 一条都没验。而 N201（删除按钮根本没绑事件）
 *    恰恰是这种「只验到弹窗之前」的盲区里活了很久的。
 * 2. **校验**：`validatePack()` 有 7 条规则，`walkthrough-ui-acceptance.mjs`
 *    只粗检了 `errFields >= 2`。也就是说把「只能包含小写字母」整条规则删掉，
 *    门禁照样绿 —— 只要还剩两条规则在报错。
 *
 * 这里不碰真浏览器：`deletePack()` 走的是 `chrome.runtime.sendMessage`，
 * harness 里这一层本来就是假的。于是「确认后真的发了删除、发的是哪一条、
 * 成功/失败各说了什么」全都能在不删任何真实数据的前提下验完。
 *
 * ## 一条记在案的现状（不是本文件要求的正确行为）
 *
 * `deletePack()` 成功后依次写了三个状态：`删除成功!` → （`closeEditor()`）`就绪`
 * → （`loadPacks()`）`加载中...` → `已加载 N 个 Pack`。前三个都在同一个 tick 里
 * 被后面的覆盖，浏览器一次都没画出来 ⇒ **「删除成功!」是死写入**。
 * `savePack()` 里的 `保存成功!` 同理。用户实际能看见的证据是「列表里少了一个 /
 * 多了这一个」——不是没有反馈，而是那条专门写的反馈从没到过屏幕。
 * 台账记 N203（P3），本文件用 `doesNotMatch` 把现状钉住，免得以后有人
 * 以为那句话在工作。
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { loadPackEditor } from "./helpers/pack-editor-harness.mjs";

/** 一个普通自定义 Pack，`steps: []` 便于触发「至少需要添加一个步骤」 */
const PACKS_PLAIN = {
  packs: [
    {
      metadata: { pack_id: "p1", pack_name: "示例 Pack", description: "用于测试" },
      workflow: { steps: [] },
    },
  ],
};

/**
 * 一个**能通过校验**的 Pack：id 合法、名称非空、恰好一个带 id 的步骤。
 *
 * 保存路径必须先过 `validatePack()` 才谈得上成功提示，所以「验保存成功之后
 * 发生了什么」必须从合法状态出发。用 `PACKS_PLAIN`（`steps: []`）去点保存，
 * 拦下来的是「至少需要添加一个步骤」，与 N203 无关 —— 第一版就是这样，
 * 报错文本还写着「最终状态里必须有成功提示，实际是验证失败」，一看就知道是
 * fixture 摆错了。
 */
const PACKS_VALID = {
  packs: [
    {
      metadata: { pack_id: "p3", pack_name: "能保存的 Pack", description: "用于测试" },
      workflow: { steps: [{ id: "s1", name: "分析", type: "analysis", branches: [], config: {} }] },
    },
  ],
};

/**
 * 一个「有分支但分支配不全」的 Pack：目标步骤空着、正则模式空着。
 *
 * 为什么用 fixture 而不是去点「加步骤 / 加分支」的 UI：本文件验的是**校验规则**，
 * 不是步骤编辑器本身。能直接摆出非法状态，就别顺手把另一个交互也拖进断言里
 * —— 那样失败时说不清是校验坏了还是加步骤坏了。
 */
const PACKS_BRANCHY = {
  packs: [
    {
      metadata: { pack_id: "p2", pack_name: "带分支的 Pack" },
      workflow: {
        steps: [
          {
            id: "s1",
            name: "分析",
            type: "analysis",
            branches: [
              { condition_type: "regex_match", target_step: "", regex_config: { pattern: "" } },
            ],
          },
        ],
      },
    },
  ],
};

/**
 * 打开编辑器里的某个 Pack（按列表里 `.edit-btn` 的序号）。
 * @param {any} ed harness 返回值
 * @param {number} [index]
 */
async function openEdit(ed, index = 0) {
  await ed.clickSel(".pack-card .edit-btn", index);
}

/**
 * 提交保存表单。
 *
 * 用 `dispatchEvent('submit')` 而不是点 `#saveBtn`：jsdom 对 `<button type="submit">`
 * 触发表单提交的支持是**部分**的（它实现了 requestSubmit，但 button 点击的
 * 隐式提交路径依赖版本），点按钮可能什么都不发生，然后测试会因为「没报错」
 * 而绿。直接派发 submit 事件，验的是 `savePack` 本身。
 * @param {any} ed
 */
async function submitSave(ed) {
  const form = ed.document.getElementById("packForm");
  form.dispatchEvent(new ed.window.Event("submit", { bubbles: true, cancelable: true }));
  await new Promise((r) => setTimeout(r, 80));
}

/**
 * 统计某类消息发了几次。
 * @param {{type?: string}[]} sent
 * @param {string} type
 */
function countSent(sent, type) {
  return sent.filter((m) => m && m.type === type).length;
}

// ─────────────────────────────────────────────────────────────────────
// 一、删除：`confirm` 之后到底发生了什么
// ─────────────────────────────────────────────────────────────────────

test("删除：确认框里必须点名是哪个 Pack —— 「确定要删除吗」问不出对象", async () => {
  const ed = await loadPackEditor({ confirmAnswer: false, sendMessage: async () => PACKS_PLAIN });
  await openEdit(ed);
  await ed.click("deleteBtn");

  assert.equal(ed.confirmCalls.length, 1, `应当只问一次，实际问了 ${ed.confirmCalls.length} 次`);
  assert.match(
    ed.confirmCalls[0],
    /p1/,
    `确认框要报出 pack_id，实际「${ed.confirmCalls[0]}」—— 用户凭什么确认删的是这个`,
  );
});

test("★ 删除：confirm 返回 false ⇒ 一条 DELETE_PACK 都不许发", async () => {
  const ed = await loadPackEditor({
    confirmAnswer: false,
    sendMessage: async (msg) => (msg.type === "GET_ALL_PACKS" ? PACKS_PLAIN : { success: true }),
  });
  await openEdit(ed);
  await ed.click("deleteBtn");

  assert.equal(
    countSent(ed.sent, "DELETE_PACK"),
    0,
    `用户点了「取消」却仍然发了删除，sent=${JSON.stringify(ed.sent)}`,
  );
  // 取消之后不该有任何「删除中/删除成功/删除失败」之类的残影
  assert.doesNotMatch(
    ed.statusText(),
    /删除/,
    `取消后状态条不该提到删除，实际「${ed.statusText()}」`,
  );
});

test("★ 删除：confirm 返回 true ⇒ 真的发 DELETE_PACK，且 id 是当前编辑的那一个", async () => {
  const ed = await loadPackEditor({
    confirmAnswer: true,
    sendMessage: async (msg) => (msg.type === "GET_ALL_PACKS" ? PACKS_PLAIN : { success: true }),
  });
  await openEdit(ed);
  await ed.click("deleteBtn");

  const deletes = ed.sent.filter((m) => m && m.type === "DELETE_PACK");
  assert.equal(deletes.length, 1, `应当恰好发一次 DELETE_PACK，实际 ${deletes.length} 次`);
  assert.equal(
    deletes[0].packId,
    "p1",
    `删的 id 错了（实际 ${deletes[0].packId}）—— 这个参数错了会删掉别人的 Pack`,
  );
});

test("★ 删除成功之后：退回列表，且列表里真的没有它了", async () => {
  let listCalls = 0;
  const ed = await loadPackEditor({
    confirmAnswer: true,
    sendMessage: async (msg) => {
      if (msg.type === "GET_ALL_PACKS") {
        listCalls += 1;
        // 第一次给一条，删完再拉就该是空的 —— 这模拟的是**后端真的删掉了**
        return listCalls === 1 ? PACKS_PLAIN : { packs: [] };
      }
      if (msg.type === "DELETE_PACK") return { success: true };
      return {};
    },
  });
  await openEdit(ed);
  assert.equal(ed.document.querySelectorAll(".pack-card").length, 1, "前置条件：列表里先得有 1 条");

  await ed.click("deleteBtn");

  assert.equal(listCalls, 2, `删完必须重新拉一次列表，实际拉了 ${listCalls} 次`);
  assert.equal(
    ed.document.getElementById("editorSection").classList.contains("visible"),
    false,
    "删完还停在编辑器里 —— 那个 Pack 已经不存在了，页面在编辑一个不存在的东西",
  );
  assert.equal(
    ed.document.querySelectorAll(".pack-card").length,
    0,
    "列表里还有卡片 —— 要么没重绘，要么重绘用的还是旧缓存",
  );
  assert.match(ed.statusText(), /已加载 0 个 Pack/, `状态条没反映新数量，实际「${ed.statusText()}」`);
});

test("★★ N203 已修：`删除成功!` 与「已加载 N 个」合成一句，能真的留下来", async () => {
  /*
   * 这条原来钉的是**现状**（`doesNotMatch`）：「删除成功!」是死写入 —— 它被
   * `closeEditor()` 的「就绪」与 `loadPacks()` 的「加载中.../已加载 N 个」
   * 在同一轮里盖掉，浏览器一次都没画。
   *
   * 现在钉的是**正确行为**，判据也从「不存在」改成「最终文本里两个事实都在」。
   *
   * 为什么「检查最终文本」等价于「它真的画到了屏幕上」：屏幕上留下的就是
   * **最后一次写入**。所以只要最终文本是这句成功提示，就说明它之后没有任何写入
   * 覆盖它 —— 而这正是原来缺少的那个必要条件。
   */
  let listCalls = 0;
  const ed = await loadPackEditor({
    confirmAnswer: true,
    sendMessage: async (msg) => {
      if (msg.type === "GET_ALL_PACKS") {
        listCalls += 1;
        return listCalls === 1 ? PACKS_PLAIN : { packs: [] };
      }
      return { success: true };
    },
  });
  // 先得有卡片才点得开编辑器：初始态 currentEditingPack 为 null，直接点删除会走守卫分支
  await openEdit(ed);
  await ed.click("deleteBtn");

  const status = ed.statusText();
  assert.match(status, /删除成功/, `最终状态里必须有成功提示，实际是「${status}」`);
  assert.match(
    status,
    /已加载 \d+ 个 Pack/,
    `成功提示不该把「它进列表了吗」这个信息盖掉，实际是「${status}」`,
  );
  assert.ok(
    status.indexOf("删除成功") < status.indexOf("已加载"),
    `顺序应是「先结果、后数量」，实际是「${status}」`,
  );
});

test("★★ N203 已修：`保存成功!` 同样能留下来（与删除是同一条路径，但值得各钉一条）", async () => {
  // 为什么两条都测：save 与 delete 是两个独立的调用点，改一处、漏一处太容易了。
  // 只测一条时，另一条退回死写入不会有任何信号。
  const ed = await loadPackEditor({
    sendMessage: async (msg) => {
      if (msg.type === "GET_ALL_PACKS") return PACKS_VALID;
      return { success: true };
    },
  });
  await openEdit(ed);
  // 编辑已有 Pack 时 packId 被锁，表单本来就是合法的 —— 直接提交即可
  await submitSave(ed);

  const status = ed.statusText();
  assert.match(status, /保存成功/, `最终状态里必须有成功提示，实际是「${status}」`);
  assert.match(status, /已加载 \d+ 个 Pack/, `实际是「${status}」`);
});

// 失败有两种形态，`: 回执里 success:false` 和 `: 请求本身抛异常`。只验一种等于只验一半
// —— 这条路径上已经有先例（`pack-editor-refresh-feedback.test.mjs` 就是「两条都不看」）。

test("删除失败（回执 success:false）⇒ 状态条带上后端给的原因", async () => {
  const ed = await loadPackEditor({
    confirmAnswer: true,
    sendMessage: async (msg) => {
      if (msg.type === "GET_ALL_PACKS") return PACKS_PLAIN;
      if (msg.type === "DELETE_PACK") return { success: false, error: "文件被占用" };
      return {};
    },
  });
  await openEdit(ed);
  await ed.click("deleteBtn");

  const status = ed.statusText();
  assert.match(status, /删除失败/, `没报失败，实际「${status}」`);
  assert.match(status, /文件被占用/, "失败原因丢了 —— 用户只知道失败，不知道败在哪");
});

test("★ 删除失败（后台抛异常）⇒ 状态条带上异常消息，并在后台留痕", async () => {
  const ed = await loadPackEditor({
    confirmAnswer: true,
    sendMessage: async (msg) => {
      if (msg.type === "GET_ALL_PACKS") return PACKS_PLAIN;
      if (msg.type === "DELETE_PACK") throw new Error("后台已卸载");
      return {};
    },
  });
  await openEdit(ed);
  await ed.click("deleteBtn");

  const status = ed.statusText();
  assert.match(status, /删除失败/, `没报失败，实际「${status}」`);
  assert.match(status, /后台已卸载/, "异常消息丢了");
  // 抛异常这一支才需要留痕：回执里的 error 用户看得见，异常对象不会
  assert.ok(
    ed.logs.some((l) => /Delete pack error/.test(l.msg)),
    `后台要留痕，实际 logs=${JSON.stringify(ed.logs)}`,
  );
});

test("删除的两处入口等价：列表卡片上的删除按钮走同一条 deletePack", async () => {
  const ed = await loadPackEditor({
    confirmAnswer: true,
    sendMessage: async (msg) => {
      if (msg.type === "GET_ALL_PACKS") return PACKS_PLAIN;
      return { success: true };
    },
  });
  // 列表里那个 `.delete-btn` 是 renderPack() 动态建的，没有 id；
  // 它和编辑器里的 `#deleteBtn` 是**两份绑定**，只测一处等于只测一半。
  await ed.clickSel(".pack-card .delete-btn");

  const deletes = ed.sent.filter((m) => m && m.type === "DELETE_PACK");
  assert.equal(deletes.length, 1, `列表卡片上的删除按钮没发出 DELETE_PACK（N201 的同款风险）`);
  assert.equal(deletes[0].packId, "p1", `删的 id 错了，实际 ${deletes[0].packId}`);
});

test("N201 的守卫：编辑态没有任何 Pack 时点删除 ⇒ 明说，而不是静默", async () => {
  const ed = await loadPackEditor({
    confirmAnswer: true,
    sendMessage: async (msg) => (msg.type === "GET_ALL_PACKS" ? PACKS_PLAIN : { success: true }),
  });
  // 初始态：编辑区还没打开，currentEditingPack === null，但 #deleteBtn 在 DOM 里。
  // 显示逻辑（`pack ? inline-block : none`）不该是唯一守卫。
  await ed.click("deleteBtn");

  assert.match(
    ed.statusText(),
    /没有正在编辑的 Pack/,
    `拿不到 id 时应当明说，实际「${ed.statusText()}」`,
  );
  assert.equal(
    countSent(ed.sent, "DELETE_PACK"),
    0,
    "没拿到 id 就不该发删除请求（发了也会带 undefined 出去）",
  );
  assert.equal(ed.confirmCalls.length, 0, "连 id 都没有，不该先弹一个确认框问用户");
});

// ─────────────────────────────────────────────────────────────────────
// 二、字段校验：非法值不许静默提交
// ─────────────────────────────────────────────────────────────────────

test("★ 校验：全空提交 ⇒ 三条错误都报出来，且一条 CREATE_PACK 都不发", async () => {
  const ed = await loadPackEditor({
    sendMessage: async (msg) => (msg.type === "GET_ALL_PACKS" ? { packs: [] } : { success: true }),
  });
  await ed.click("newPackBtn");
  // 新建态默认带 1 个步骤 ⇒「至少需要添加一个步骤」不会触发。
  // 先把那个步骤删掉，才凑得齐三条：ID 空 / 名称空 / 无步骤。
  const removeBtn = ed.document.querySelector("[data-delete-step]");
  assert.ok(removeBtn, "没找到「删除步骤」按钮（[data-delete-step]）—— 步骤编辑器结构变了");
  removeBtn.dispatchEvent(new ed.window.MouseEvent("click", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 80));
  await submitSave(ed);

  const status = ed.statusText();
  assert.match(status, /验证失败/, `没报验证失败，实际「${status}」`);
  assert.match(status, /Pack ID 不能为空/, `没报 ID 为空，实际「${status}」`);
  assert.match(status, /Pack 名称不能为空/, `没报名称为空，实际「${status}」`);
  // 第三条也要真的断言：注释里说「凑齐三条」，只验两条就是自己骗自己
  assert.match(
    status,
    /至少需要添加一个步骤/,
    `没报「至少需要添加一个步骤」，实际「${status}」—— 零步骤的 Pack 存下去执行时什么都不做，` +
      "而它会显示为「保存成功」",
  );
  assert.equal(
    countSent(ed.sent, "CREATE_PACK"),
    0,
    `校验没过却仍然提交了，sent=${JSON.stringify(ed.sent)}`,
  );
  assert.ok(
    ed.document.getElementById("packId").classList.contains("error"),
    "非法字段没有标红 —— 用户要从一坨文字里自己找是哪个框",
  );
});

test("★ 校验：Pack ID 有大小写/空格/下划线 ⇒ 报「只能包含小写字母、数字和连字符」", async () => {
  const ed = await loadPackEditor({
    sendMessage: async (msg) => (msg.type === "GET_ALL_PACKS" ? { packs: [] } : { success: true }),
  });
  await ed.click("newPackBtn");
  ed.document.getElementById("packId").value = "My Pack_01";
  ed.document.getElementById("packName").value = "合法名称";
  await submitSave(ed);

  const status = ed.statusText();
  assert.match(
    status,
    /只能包含小写字母、数字和连字符/,
    `大写字母溜过去了，实际「${status}」—— 这条规则是文件名的唯一防线`,
  );
  assert.equal(countSent(ed.sent, "CREATE_PACK"), 0, "非法 ID 不该提交（后端拿它当文件名）");
});

test("校验：ID 合法时不再标红 —— 不许残留上一次的红框", async () => {
  const ed = await loadPackEditor({
    sendMessage: async (msg) => (msg.type === "GET_ALL_PACKS" ? { packs: [] } : { success: true }),
  });
  await ed.click("newPackBtn");

  const packId = ed.document.getElementById("packId");
  packId.value = "非法 ID";
  await submitSave(ed);
  assert.ok(packId.classList.contains("error"), "前置条件：先得真的标红一次");

  packId.value = "legal-id-01";
  await submitSave(ed);
  assert.equal(
    packId.classList.contains("error"),
    false,
    "改成合法值后红框还在 —— 用户会以为还没改好",
  );
});

test("★ 校验：步骤没有 id ⇒ 点名是第几个步骤", async () => {
  const ed = await loadPackEditor({
    sendMessage: async (msg) => (msg.type === "GET_ALL_PACKS" ? { packs: [] } : { success: true }),
  });
  await ed.click("newPackBtn");
  ed.document.getElementById("packId").value = "valid-id";
  ed.document.getElementById("packName").value = "合法名称";
  // 把默认步骤的 id 抹掉：默认 steps 是内存对象，只能从 DOM 上的步骤 id 输入框改
  // （改完派发 change，走 `setupEventDelegation` 的委托更新 `currentSteps`）
  const stepIdInput = ed.document.querySelector('[data-step="0"][data-field="id"]');
  // 找不到就必须**当场失败**：写成「找不到就跳过」的软分支，等于结构一变这里就静默变绿
  // —— 那正是本仓反复吃亏的那种假绿（文件在、看着有守护、实际什么都没验）。
  assert.ok(stepIdInput, "没找到步骤 ID 输入框（[data-step=\"0\"][data-field=\"id\"]）—— 步骤编辑器结构变了，请修选择器");
  stepIdInput.value = "";
  stepIdInput.dispatchEvent(new ed.window.Event("change", { bubbles: true }));
  await new Promise((r) => setTimeout(r, 80));
  await submitSave(ed);

  const status = ed.statusText();
  assert.match(
    status,
    /步骤 1 ID 不能为空/,
    `步骤 id 为空却没报出来，实际「${status}」—— 空 id 的步骤在执行期没有身份，` +
      "分支跳转 / 错误处理都会指向一个不存在的目标",
  );
});

test("★ 校验：分支没指定目标步骤 ⇒ 必须报出来（分支点了不跳，等于静默跳过一步）", async () => {
  const ed = await loadPackEditor({
    sendMessage: async (msg) => (msg.type === "GET_ALL_PACKS" ? PACKS_BRANCHY : { success: true }),
  });
  await openEdit(ed);
  await submitSave(ed);

  const status = ed.statusText();
  assert.match(
    status,
    /需要指定目标步骤/,
    `目标步骤空着却放行了，实际「${status}」—— 执行时会走到不存在的步骤`,
  );
  assert.equal(countSent(ed.sent, "UPDATE_PACK"), 0, "非法分支不该提交");
});

test("★ 校验：regex 分支没写模式 ⇒ 必须报出来（空正则会匹配一切）", async () => {
  const ed = await loadPackEditor({
    sendMessage: async (msg) => (msg.type === "GET_ALL_PACKS" ? PACKS_BRANCHY : { success: true }),
  });
  await openEdit(ed);
  await submitSave(ed);

  assert.match(
    ed.statusText(),
    /需要输入正则模式/,
    `空正则被放行了，实际「${ed.statusText()}」—— new RegExp('') 永远为真，分支会全部命中`,
  );
});

test("校验通过 ⇒ 才发 CREATE_PACK，且 body 里是用户敲的值", async () => {
  const ed = await loadPackEditor({
    sendMessage: async (msg) => (msg.type === "GET_ALL_PACKS" ? { packs: [] } : { success: true }),
  });
  await ed.click("newPackBtn");
  ed.document.getElementById("packId").value = "  new-pack-01  ";
  ed.document.getElementById("packName").value = "  新 Pack  ";
  await submitSave(ed);

  const creates = ed.sent.filter((m) => m && m.type === "CREATE_PACK");
  assert.equal(creates.length, 1, `合法输入却没提交，status=「${ed.statusText()}」`);
  assert.equal(creates[0].packId, "new-pack-01", "packId 要 trim 过");
  assert.equal(creates[0].packData.metadata.pack_id, "new-pack-01", "body 里的 id 也要 trim 过");
  assert.equal(creates[0].packData.metadata.pack_name, "新 Pack", "名称要 trim 过");
});
