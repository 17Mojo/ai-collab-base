/**
 * popup 状态栏的**信号强度**门禁（N166）
 *
 * ## 这条测试守的是什么
 *
 * 不是「状态文字对不对」（那早就有测试），而是「**失败能不能被看见**」。
 *
 * 2026-11-25 以第一个使用者身份真机走查：填好主题点「运行 Pack」，3 秒后
 * 状态栏从「就绪」变成一段同色同字重的灰字。截图里两者长得一模一样 ——
 * 用户的第一反应是「是不是还没跑完」，而不是「它失败了」。
 *
 * 根因不在配色：`theme.css` 早就定义了 `.status.error / .success / .warn`，
 * `pack-editor.js` 也早就在用。**popup 那份 updateStatus 只写 textContent。**
 *
 * ## 为什么要有第三条（尺子自检）
 *
 * 「失败时加了 error 类」这条断言，用一个永远加类的实现也能通过。
 * 所以必须同时钉住「正常态不带语义类」—— 否则这条尺子只是恒真的摆设。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
// 脚本清单只认 popup.html —— 不许在这份文件里另写一份（2026-11-26 的教训见 helper 头注释）
import { loadPopupScripts } from "./helpers/popup-harness.mjs";

const EXT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HTML = readFileSync(join(EXT_ROOT, "public", "popup.html"), "utf-8");

/** 一个「必填 topic」的最小 Pack，够点出运行 */
const PACK = {
  metadata: { pack_id: "status-signal", pack_name: "状态信号自检" },
  workflow: {
    steps: [
      {
        id: "step_1",
        type: "local",
        input_fields: ["topic"],
        config: { required_fields: ["topic"] },
      },
    ],
  },
};

/**
 * 起一个 popup 实例，选中 Pack、填好必填项，然后点「运行 Pack」。
 *
 * @param {{success: boolean, error?: string, result?: object}|(() => Promise<any>)} execReply
 *        EXECUTE_PACK 的回执；给函数时由测试自己控制何时 resolve（用来观察「运行中」）
 * @returns {Promise<{statusEl: any, doc: any, window: any, scrolled: string[]}>}
 */
async function runOnce(execReply) {
  const dom = new JSDOM(HTML, { url: "https://localhost/", runScripts: "outside-only" });
  const { window } = dom;

  // jsdom 没实现 scrollIntoView。装上桩并把「滚了谁」记下来 ——
  // 不装的话 revealAfterRun 会走特性检测直接 return，N172 就没法被断言。
  const scrolled = [];
  window.Element.prototype.scrollIntoView = function scrollIntoView() {
    scrolled.push(this.id || this.className || "(anonymous)");
  };

  window.chrome = {
    storage: { local: { get: async () => ({ packs: [PACK] }) } },
    runtime: {
      lastError: null,
      sendMessage: async (msg) => {
        if (msg?.type === "GET_ALL_PACKS") return { packs: [PACK] };
        if (msg?.type === "EXECUTE_PACK") {
          return typeof execReply === "function" ? execReply(msg) : execReply;
        }
        return { success: true };
      },
      getURL: (p) => `chrome-extension://fake-id/${p}`,
    },
    tabs: {
      query: async () => [{ id: 7 }],
      create: async () => ({ id: 8 }),
      sendMessage: async () => ({ success: true }),
    },
  };

  loadPopupScripts(window);
  // 让 loadPacks 的 await 链跑完
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));

  const doc = window.document;
  const radio = doc.querySelector(".pack-radio");
  assert.ok(radio, "前置条件：Pack 列表要渲染出来");
  radio.checked = true;
  radio.dispatchEvent(new window.Event("change", { bubbles: true }));
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));

  const topic = doc.querySelector('#pack-input-fields input[data-field="topic"]');
  assert.ok(topic, "前置条件：选中 Pack 后要渲染出 topic 输入框");
  topic.value = "状态信号自检";

  doc.getElementById("run-pack-btn").click();
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));

  return { statusEl: doc.getElementById("status"), doc, window, scrolled };
}

/** 再等几轮微任务（让被控 promise resolve 之后的链跑完） */
async function settle() {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
}

test("执行失败时状态栏必须带 error 语义色（否则和「就绪」长得一样）", async () => {
  const { statusEl } = await runOnce({ success: false, error: "无法把提示词发到标签页 42" });
  assert.ok(
    statusEl.classList.contains("error"),
    `失败态必须带 .error。实际 class="${statusEl.className}"，文字「${statusEl.textContent}」\n` +
      "      成因：updateStatus 只写 textContent，theme.css 里 .status.error 从没被用上。",
  );
  assert.match(statusEl.textContent, /执行失败/, "颜色不是唯一信号：文字也要说清是失败");
});

test("执行成功时状态栏必须带 success 语义色，且不得残留上一轮的 error", async () => {
  const { statusEl } = await runOnce({ success: true, result: { output: { a: "一" }, steps: [] } });
  assert.ok(
    statusEl.classList.contains("success"),
    `成功态必须带 .success，实际 class="${statusEl.className}"`,
  );
  assert.ok(
    !statusEl.classList.contains("error"),
    "成功时还留着 .error ⇒ 上次失败的颜色会一直挂在状态条上",
  );
});

test("尺子自检：正常态不许挂语义类（否则「失败必带 error」这条断言恒真）", async () => {
  const dom = new JSDOM(HTML, { url: "https://localhost/", runScripts: "outside-only" });
  const { window } = dom;
  window.chrome = {
    storage: { local: { get: async () => ({ packs: [PACK] }) } },
    runtime: {
      lastError: null,
      sendMessage: async (msg) => (msg?.type === "GET_ALL_PACKS" ? { packs: [PACK] } : { success: true }),
    },
    tabs: { query: async () => [{ id: 7 }] },
  };
  loadPopupScripts(window);
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));

  const statusEl = window.document.getElementById("status");
  assert.match(statusEl.textContent, /就绪/, "前置条件：加载完成后状态栏应当是「就绪」");
  for (const cls of ["error", "success", "warn"]) {
    assert.ok(
      !statusEl.classList.contains(cls),
      `「就绪」不该带 .${cls} —— 带上了说明类是常量挂着的，上面两条断言就没意义了`,
    );
  }
  assert.ok(
    statusEl.classList.contains("status"),
    "语义类是**组合**选择器（.status.error），不能把 .status 本体抹掉",
  );
});

/**
 * N172 / N173 —— 真实弹窗尺寸下「看不看得见」与「能不能连点」
 *
 * 这两条不是配色问题，是**位置**问题：视口只有 400×600，而文档 896–1615px。
 * 上一轮把失败态改成红色之后，实测 `#status` 仍在视口下方 570–963px 处 ——
 * 红字在看不见的地方。所以必须单独钉住「滚进来」这个动作本身。
 */

test("N173：运行期间「运行 Pack」必须禁用并换文案（否则 97 秒里可以连点）", async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const { doc } = await runOnce(async () => {
    await gate;
    return { success: false, error: "用于观察运行中态" };
  });

  const btn = doc.getElementById("run-pack-btn");
  assert.equal(btn.disabled, true, "运行期间按钮必须禁用——实测这个 Pack 跑 97 秒，期间每点一次就是一轮真实投递");
  assert.match(btn.textContent || "", /执行中/, `运行中按钮要换文案，实际是「${btn.textContent}」`);

  release();
  await settle();
  assert.equal(btn.disabled, false, "结束后必须恢复可点，否则一次失败就让按钮永远灰着");
  assert.match(btn.textContent || "", /运行 Pack/, `文案要还原，实际是「${btn.textContent}」`);
});

test("N172：执行失败后必须把状态栏滚进视野（它在视口下方 570px）", async () => {
  const { scrolled } = await runOnce({ success: false, error: "boom" });
  assert.ok(
    scrolled.includes("status"),
    `失败后必须对 #status 调用 scrollIntoView，实际滚了：${JSON.stringify(scrolled)}\n` +
      "      实测：#status 在 400×600 弹窗里位于 1170–1223px，用户点了运行看不到任何反馈。",
  );
});

test("N172：执行成功且有产出后必须把产出面板滚进视野（它从视口底边开始）", async () => {
  const { scrolled } = await runOnce({
    success: true,
    result: { output: { a: "一" }, steps: [] },
  });
  assert.ok(
    scrolled.includes("pack-output-panel"),
    `成功后必须把产出面板滚进来，实际滚了：${JSON.stringify(scrolled)}\n` +
      "      实测：产出面板从 y=595 开始（视口底 600），不滚就是「执行成功」但屏幕上什么都没有。",
  );
});

test("Pack 输入面板必须写明「AI 步骤发到当前标签页」（N166 真机走查的缺口）", () => {
  // ⚠️ 必须读**元素的可见文本**，不能拿 HTML 源码做 substring 匹配。
  //
  // 第一版就是拿 `HTML.slice(输入面板)` 再 `assert.match(panel, /当前标签页/)`：
  // 面板里那段解释性 **HTML 注释**（讲 N166 来由）同样含「当前标签页」⇒
  // 把可见的说明句删掉之后断言照样绿，变异体存活（2026-11-25 变异检查实测）。
  // 注释不是给用户看的，不能算「告知过用户」。
  const dom = new JSDOM(HTML, { url: "https://localhost/" });
  const hint = dom.window.document.getElementById("pack-run-hint");
  assert.ok(hint, "Pack 输入面板里必须有 #pack-run-hint 这一行说明");

  const text = (hint.textContent || "").replace(/\s+/g, " ").trim();
  assert.match(
    text,
    /当前标签页/,
    `说明里必须点明投递目标是当前标签页，实际是「${text}」——` +
      "此前用户填完就点运行，3 秒后收到一个带裸 tabId 的英文报错，而他根本没开过 AI 页面",
  );
  assert.match(
    text,
    /元宝|清言|文心|DeepSeek/,
    `说明里要点出至少一个具体站点名，否则「受支持的 AI 站点」等于没说。实际：${text}`,
  );
});
