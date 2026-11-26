/**
 * NotebookLM 笔记本 id 的来源：从当前标签页 URL 解析（台账 N205）
 *
 * ## 这个文件补的是什么
 *
 * N205 的根因是 `currentNotebookId` 从未被赋值 ⇒ 请求永远带 `null` ⇒ 后端 422。
 * 修法是「从当前标签页地址解析」。这条修法本身有两个容易出事的点：
 *
 * 1. **解析**：URL 是外部输入。`notebooklm.google.com.evil.com`、
 *    `/notebook/../..`、`javascript:`、URL 里的 HTML —— 一个判错就是
 *    「把内容发到错的笔记本」或「拼出奇怪的字符串」。所以先钉一张表。
 * 2. **失败要说清**：`activeTab` 不是总会给 URL（不是点图标打开的、页面不允许）。
 *    返回 null 了事等于把「不知道为什么」丢给用户 —— 那是 N205 同一类错误的另一种写法。
 *
 * ## 为什么不写真 NotebookLM 的集成测试
 *
 * 出网闸拦着（`MAP * ~NOTFOUND`），也没有 Google 账号。所以这里验的是
 * 「拿到这个 URL 会怎样」与「拿不到 URL 会怎样」，而不是「真去 google 拉一次」。
 * 真机那一段见 `.runtime/probe-studio-notebook.mjs`（用 route 拦截伪造 URL 形态）。
 *
 * @file
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadPopup } from "./helpers/popup-harness.mjs";

/** 后端默认笔记本 id 的形态（UUID）。 */
const UUID = "d2b04caa-257a-4aad-82b0-f58c28e0dad5";

/**
 * 只装解析器，不关心 popup 的其它逻辑。
 *
 * @returns {Promise<object>} window.NotebookContext
 */
async function loadContext() {
  const dom = await loadPopup([]);
  return dom.window.NotebookContext;
}

/* ─────────────────────────────────────────────────────────────
 * A. 解析表
 * ───────────────────────────────────────────────────────────── */

test("N205-A1：标准笔记本地址能解析出 id（含 authuser / 尾斜杠 / hash 变体）", async () => {
  const ctx = await loadContext();
  const cases = [
    `https://notebooklm.google.com/notebook/${UUID}`,
    `https://notebooklm.google.com/notebook/${UUID}/`,
    `https://notebooklm.google.com/notebook/${UUID}?authuser=0`,
    `https://notebooklm.google.com/notebook/${UUID}?authuser=1&hl=zh-CN`,
    `https://notebooklm.google.com/notebook/${UUID}#section`,
    // 多账号场景下 Google 会把 authuser 塞在 query —— 上面两条已覆盖，
    // 这里再钉一个「query 在 hash 之后也不影响」的形态。
    `https://notebooklm.google.com/notebook/${UUID}/?authuser=2#x`,
  ];
  for (const url of cases) {
    const v = ctx.parseNotebookUrl(url);
    assert.equal(v.id, UUID, `应解析出 id：${url}`);
    assert.equal(v.code, "ok");
    assert.equal(v.reason, null);
  }
});

test("N205-A1b：规范域名 notebook.google.com 同样要认（旧域名会 301 过去）", async () => {
  /*
   * 这一条是 2026-11-26 真机对账补的：`curl -I https://notebooklm.google.com/notebook/<id>`
   * 回 301 → `https://notebook.google.com/notebook/<id>`，`nlm notebook get` 的
   * `url` 字段也是新域名。用户地址栏里看到的是**新**域名，只认旧域名时
   * 功能会对着一个完全正常的笔记本页说「不是 NotebookLM 页面」。
   */
  const ctx = await loadContext();
  const cases = [
    `https://notebook.google.com/notebook/${UUID}`,
    `https://notebook.google.com/notebook/${UUID}/`,
    `https://notebook.google.com/notebook/${UUID}?authuser=0`,
    `https://notebook.google.com/notebook/${UUID}#x`,
  ];
  for (const url of cases) {
    const v = ctx.parseNotebookUrl(url);
    assert.equal(v.id, UUID, `应解析出 id：${url}`);
    assert.equal(v.code, "ok");
  }
});

test("N205-A2：主机名必须是这两个之一 —— 仿冒域与 http 一律拒", async () => {
  const ctx = await loadContext();
  const bad = [
    // 仿冒：hostname 比较必须精确，不能 startsWith / includes
    `https://notebooklm.google.com.evil.com/notebook/${UUID}`,
    `https://notebook.google.com.evil.com/notebook/${UUID}`,
    `https://evil.com/notebook/${UUID}`,
    `https://notebooklm.google.com.cn/notebook/${UUID}`,
    // 形近但不相等：多一个 s、少一个点
    `https://notebooks.google.com/notebook/${UUID}`,
    `https://notebookgoogle.com/notebook/${UUID}`,
    // 协议不对：真实世界没有 http 的 NotebookLM，伪协议的 hostname 是空串
    `http://notebooklm.google.com/notebook/${UUID}`,
    // 新域名也必须是 https —— 不能因为「换了主机名」就顺手把协议判定放松
    `http://notebook.google.com/notebook/${UUID}`,
    `javascript:alert(1)//notebook/${UUID}`,
    `data:text/html,<b>x</b>`,
  ];
  for (const url of bad) {
    const v = ctx.parseNotebookUrl(url);
    assert.equal(v.id, null, `不该解析出 id：${url}`);
    assert.equal(v.code, "not-notebooklm", `原因码应是 not-notebooklm：${url} → ${v.code}`);
  }
});

test("N205-A3：NotebookLM 首页（不在笔记本里）与「路径写了一半」分得开", async () => {
  const ctx = await loadContext();
  const noNotebook = [
    "https://notebooklm.google.com/",
    "https://notebooklm.google.com/notebooks",
    // `..` 会被 URL 规范化掉，不能靠它绕过路径检查
    "https://notebooklm.google.com/notebook/../settings",
  ];
  for (const url of noNotebook) {
    assert.equal(ctx.parseNotebookUrl(url).code, "no-notebook", `：${url}`);
  }
  // `/notebook/` 后面是空的，属于「路径对但没 id」，与「根本不是笔记本路径」不同
  assert.equal(ctx.parseNotebookUrl("https://notebooklm.google.com/notebook/").code, "bad-id");
});

test("N205-A4：id 段必须过字符集与长度，URL 编码的 HTML 也进不来", async () => {
  const ctx = await loadContext();
  const bad = [
    `https://notebooklm.google.com/notebook/abc`, // 太短：防 /notebook/new 这类占位
    `https://notebooklm.google.com/notebook/${UUID}%2F..%2Fetc`, // 编码后的斜杠
    `https://notebooklm.google.com/notebook/%3Cimg%20src%3Dx%3E`, // 编码后的 HTML
    `https://notebooklm.google.com/notebook/${UUID}%20`, // 尾随空格
  ];
  for (const url of bad) {
    const v = ctx.parseNotebookUrl(url);
    assert.equal(v.id, null, `不该解析出 id：${url}`);
    assert.ok(["bad-id", "not-notebooklm"].includes(v.code), `原因码：${url} → ${v.code}`);
  }
});

test("N205-A5：没有 URL 时给的是可读原因，不是裸 null", async () => {
  const ctx = await loadContext();
  for (const bad of [undefined, null, "", "   ", 42, {}]) {
    const v = ctx.parseNotebookUrl(bad);
    assert.equal(v.id, null);
    assert.equal(v.code, "no-url", `入参 ${JSON.stringify(bad)} 应归为 no-url`);
    assert.ok(v.reason && v.reason.length > 6, "必须有一句给用户看的话");
  }
});

test("N205-A6：提示文案只含短 id，且不含 HTML 尖括号", async () => {
  const ctx = await loadContext();
  assert.equal(ctx.shortenNotebookId(UUID), "d2b04caa…");
  const ok = ctx.describeNotebookContext({ id: UUID, reason: null });
  assert.ok(ok.includes("已连接笔记本"), `实际「${ok}」`);
  assert.ok(!ok.includes(UUID), "完整 UUID 会把提示挤成两行，只需短 id");

  const failed = ctx.describeNotebookContext({ id: null, reason: "当前标签页不是 NotebookLM 笔记本页" });
  assert.ok(failed.startsWith("未连接笔记本："), `实际「${failed}」`);
});

/* ─────────────────────────────────────────────────────────────
 * B. 接线：解析结果真的决定发不发请求
 * ───────────────────────────────────────────────────────────── */

test("N205-B1：标签页是笔记本 ⇒ 请求带的就是那个 id（不再是 null）", async () => {
  const sent = [];
  const dom = await loadPopup(
    [],
    async (msg) => {
      sent.push(msg);
      return { success: true, artifacts: [] };
    },
    { tabUrl: `https://notebooklm.google.com/notebook/${UUID}?authuser=0` },
  );
  const doc = dom.window.document;
  doc.getElementById("studio-audio").click();
  doc.getElementById("generate-studio-btn").click();
  await new Promise((r) => setTimeout(r, 0));

  const call = sent.find((m) => m?.type === "GENERATE_STUDIO_ARTIFACTS");
  assert.ok(call, "有 id 就该发请求");
  assert.equal(call.notebookId, UUID, "必须是解析出来的那个 id，不是 null");
  // 数组来自 jsdom 的 realm，`deepEqual` 会因 Array.prototype 不同而判不等 —— 拷回来再比
  assert.deepEqual([...call.contentTypes], ["audio"]);
});

test("N205-B2：标签页不是笔记本 ⇒ 零请求，且状态里说清「为什么」", async () => {
  const sent = [];
  const dom = await loadPopup(
    [],
    async (msg) => {
      sent.push(msg);
      return { success: true, artifacts: [] };
    },
    { tabUrl: "https://chat.deepseek.com/" },
  );
  const doc = dom.window.document;
  doc.getElementById("studio-audio").click();
  doc.getElementById("generate-studio-btn").click();
  await new Promise((r) => setTimeout(r, 0));

  assert.deepEqual(
    sent.filter((m) => m?.type === "GENERATE_STUDIO_ARTIFACTS"),
    [],
    "认不出笔记本就不许发请求",
  );
  const text = doc.querySelector("#studio-status .artifact-item").textContent;
  assert.ok(text.includes("无法生成"), `实际「${text}」`);
  assert.ok(text.includes("不是 NotebookLM"), `原因要具体到「不是 NotebookLM 页」，实际「${text}」`);
});

test("N205-B3：读不到标签页地址（activeTab 没授权）⇒ 零请求 + 明说是读不到", async () => {
  const sent = [];
  const dom = await loadPopup(
    [],
    async (msg) => {
      sent.push(msg);
      return { success: true };
    },
    {
      tabQuery: async () => {
        throw new Error("no permission");
      },
    },
  );
  const doc = dom.window.document;
  doc.getElementById("studio-audio").click();
  doc.getElementById("generate-studio-btn").click();
  await new Promise((r) => setTimeout(r, 0));

  assert.deepEqual(sent.filter((m) => m?.type === "GENERATE_STUDIO_ARTIFACTS"), []);
  const text = doc.querySelector("#studio-status .artifact-item").textContent;
  assert.ok(text.includes("读不到"), `实际「${text}」`);
  // 这句话必须是「读不到地址」，不能滑成「不是 NotebookLM 页」—— 那是两个不同的修法方向
  assert.ok(!text.includes("不是 NotebookLM"), `别把「读不到」说成「不是」：实际「${text}」`);
});

test("N205-B4：打开 popup 就先给结论（#studio-notebook-hint），不等用户点", async () => {
  const okDom = await loadPopup([], undefined, {
    tabUrl: `https://notebooklm.google.com/notebook/${UUID}`,
  });
  const okText = okDom.window.document.getElementById("studio-notebook-hint").textContent;
  assert.ok(okText.includes("已连接笔记本"), `实际「${okText}」`);
  assert.ok(okText.includes("d2b04caa"), "要显示短 id，让用户能对上自己开的是哪个");

  const badDom = await loadPopup([], undefined, { tabUrl: "https://claude.ai/" });
  const badText = badDom.window.document.getElementById("studio-notebook-hint").textContent;
  assert.ok(badText.startsWith("未连接笔记本："), `实际「${badText}」`);
  assert.ok(!badText.includes("正在确认"), "不许停在初始的「正在确认」文案上");
});
