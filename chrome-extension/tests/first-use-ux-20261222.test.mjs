/**
 * 2026-12-22 首次使用体验两条（外部试用者的真机反馈）
 *
 * ## 反馈原文
 *
 * 1. 「弹窗里常驻显示的『请先打开一个受支持的 AI 站点』容易误以为报错。」
 *    —— 外部试用者明确说这条**固定**提示容易误以为报错，但它其实不是错误：
 *    他当时已经在 Duck.ai 上、Pack 也跑成功了。
 * 2. 「导出入口要赶在关弹窗前点，弹窗一关就得去设置页的执行历史里找。」
 *    —— 「稍不顺手」。
 *
 * ## 这两个文件守的是什么
 *
 * 问题一：那句提示**不再是常驻文案**，而是「当前标签页的状态」。
 *   - 已打开受支持站点 ⇒ 绿字「已经就绪」，**不得**再出现「请先打开…��；
 *   - 当前页面不是受支持站点 ⇒ 琥珀色「💡 提示：…」（提示，不是报错）；
 *   - 判断不出来 ⇒ 保持原静态文案（不编结论），且**不得**与报错同色。
 * 问题二：弹窗关掉之后仍能导出**最近一次**执行，不重跑 Pack。
 *   - 弹窗头部有常驻入口（重新打开弹窗 ⇒ 一键）；
 *   - 扩展图标右键菜单有同一入口（弹窗根本不用再打开）。
 *
 * ## 为什么「静态文案一个字没改」也要有断言
 *
 * `scripts/check-delivery-consistency.mjs` 要求 `#pack-run-hint` 的文案在
 * 源码 `public/`、构建产物 `dist/`、交付包三处逐字一致。本轮不重建交付包
 * ⇒ 静态文案保持原样，三种状态的话术在**运行时**换上去。
 * 这条断言就是防止「有人顺手把静态文案也改了 ⇒ 交付一致性检查红」。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { JSDOM } from "jsdom";

import { loadServiceWorker } from "./helpers/service-worker-harness.mjs";
import { loadPopup, EXT_ROOT } from "./helpers/popup-harness.mjs";
import { buildRunExport, historyFileName } from "../public/run-export.js";

const POPUP_HTML = readFileSync(join(EXT_ROOT, "public", "popup.html"), "utf-8");
const MANIFEST = JSON.parse(readFileSync(join(EXT_ROOT, "manifest.json"), "utf-8"));

/** 让弹窗里的 Promise 链走完（tabs.query → sendMessage → 写文案）。 */
async function settle(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) await new Promise((r) => setTimeout(r, 0));
}

/** 从 popup.html 里取出 #pack-run-hint 的静态文案（去标签、折叠空白）。 */
function staticHintText(html = POPUP_HTML) {
  const dom = new JSDOM(html, { url: "https://localhost/" });
  const el = dom.window.document.getElementById("pack-run-hint");
  assert.ok(el, "popup.html 里必须有 #pack-run-hint");
  return (el.textContent || "").replace(/\s+/g, " ").trim();
}

// ─────────────────────────────────────────────────────────────────────
// 问题一：那行提示不该再像报错
// ─────────────────────────────────────────────────────────────────────

test("静态契约：#pack-run-hint 的文案保持原样（交付一致性依赖它逐字相同）", () => {
  const text = staticHintText();
  assert.match(
    text,
    /当前标签页/,
    "N166 契约：说明里必须点明投递目标是当前标签页",
  );
  assert.match(text, /Duck\.ai/, "交付一致性检查要求文案含 Duck.ai");
  assert.match(text, /元宝|清言|文心|DeepSeek/, "说明里要点出至少一个具体站点名");
});

test("当前标签页是受支持站点（Duck.ai）⇒ 提示变成「已就绪」，不再出现「请先打开…」", async () => {
  const dom = await loadPopup(
    [],
    async (msg) => {
      if (msg.type === "RESOLVE_TAB_SITE") {
        return {
          success: true,
          site: {
            supported: true,
            platformId: "duck.ai",
            platformName: "Duck.ai",
            hostname: "duck.ai",
            reason: "",
          },
        };
      }
      return { success: true };
    },
    { tabUrl: "https://duck.ai/" },
  );
  await settle();

  const hint = dom.window.document.getElementById("pack-run-hint");
  const text = (hint.textContent || "").replace(/\s+/g, " ").trim();

  assert.equal(hint.dataset.state, "ready", `状态应是 ready，实际 ${hint.dataset.state}`);
  assert.ok(
    !text.includes("请先打开一个受支持的 AI 站点"),
    `已就绪时不得再出现那句会误读成报错的提示，实际：「${text}」`,
  );  assert.match(text, /Duck\.ai/, "就绪态要点明当前是哪个站点");
  assert.match(text, /就绪|发到这里/, "就绪态要说清「提示词会发到这里」");
});

test("当前标签页不是受支持站点 ⇒ 提示写成「💡 提示：…」（琥珀色，不是报错色）", async () => {
  const dom = await loadPopup(
    [],
    async (msg) => {
      if (msg.type === "RESOLVE_TAB_SITE") {
        return {
          success: true,
          site: {
            supported: false,
            platformId: "",
            platformName: "",
            hostname: "example.com",
            reason: "当前页面不是受支持的 AI 站点",
          },
        };
      }
      return { success: true };
    },
    { tabUrl: "https://example.com/" },
  );
  await settle();

  const hint = dom.window.document.getElementById("pack-run-hint");
  const text = (hint.textContent || "").replace(/\s+/g, " ").trim();

  assert.equal(hint.dataset.state, "missing");
  assert.match(text, /提示/, "必须是「提示」语气，不是报错语气");
  assert.match(text, /当前标签页/, "仍要保留 N166 那句「发到当前标签页」");
});

test("判断不出来（拿不到地址）⇒ 保持静态文案，不编「不是受支持站点」的结论", async () => {
  const dom = await loadPopup(
    [],
    async (msg) => {
      if (msg.type === "RESOLVE_TAB_SITE") {
        return { success: true, site: { supported: false, hostname: "", reason: "拿不到当前标签页地址" } };
      }
      return { success: true };
    },
    { tabUrl: null },
  );
  await settle();

  const hint = dom.window.document.getElementById("pack-run-hint");
  const text = (hint.textContent || "").replace(/\s+/g, " ").trim();

  assert.equal(hint.dataset.state, "unknown", `状态应是 unknown，实际 ${hint.dataset.state}`);
  assert.equal(
    text,
    staticHintText(),
    "判断不出来时必须原样保留静态文案（它是 N166 补的有用信息）",
  );
  assert.ok(
    !/不是受支持的 AI 站点/.test(text),
    "拿不到地址时不得断言「当前页面不是受支持的站点」——那是编造",
  );
});

test("样式：三种状态都不与报错同色（报错色只留给 .status.error）", () => {
  const ready = /#pack-run-hint\[data-state="ready"\]\s*\{[^}]*\}/.exec(POPUP_HTML);
  const missing = /#pack-run-hint\[data-state="missing"\]\s*\{[^}]*\}/.exec(POPUP_HTML);
  assert.ok(ready, "必须有 ready 态样式");
  assert.ok(missing, "必须有 missing 态样式");
  assert.match(ready[0], /--pp-success-text/, "ready 态用成功色（绿）");
  assert.match(missing[0], /--pp-warn-text/, "missing 态用警示色（琥珀）");
  for (const block of [ready[0], missing[0]]) {
    assert.ok(
      !/--pp-danger-text/.test(block),
      `这行提示永远不许与报错同色：${block}`,
    );
  }
});

// ─────────────────────────────────────────────────────────────────────
// 问题二：关掉弹窗后仍能导出
// ─────────────────────────────────────────────────────────────────────

test("弹窗头部有常驻的「导出上次结果」入口（重新打开弹窗即一键）", () => {
  const dom = new JSDOM(POPUP_HTML, { url: "https://localhost/" });
  const btn = dom.window.document.getElementById("export-last-result-btn");
  assert.ok(btn, "弹窗头部必须有 #export-last-result-btn");
  assert.equal(btn.dataset.testid, "export-last-result");
  assert.match(btn.textContent, /导出/, "按钮上要有「导出」二字（不能只有图标）");
  assert.match(btn.title, /不需要重新运行 Pack/, "title 要说清不用重跑 Pack");
  // 弹窗正文只有 320px 宽：标准内边距下这个按钮会把标题挤成两行
  // （实测标题 141.7px + 设置按钮 71.4px + 12px 间距 = 225.1px，只剩 62.9px）。
  assert.match(
    POPUP_HTML,
    /#export-last-result-btn\s*\{[^}]*padding:\s*0 8px/,
    "导出按钮必须用 8px 内边距，否则标题会换行（页头从 58px 涨到 85px）",
  );
});

test("没有执行记录时导出按钮禁用；有记录时启用", async () => {
  const empty = await loadPopup([], null, {});
  await settle();
  const emptyBtn = empty.window.document.getElementById("export-last-result-btn");
  assert.equal(emptyBtn.disabled, true, "没有记录时不该给一个点了必失败的按钮");

  const withRun = await loadPopup(
    [],
    null,
    {
      storage: {
        packs: [],
        runHistory: [
          {
            run_id: "run-1",
            pack_id: "demo",
            pack_name: "演示",
            status: "success",
            started_at: "2026-12-22T00:00:00.000Z",
            finished_at: "2026-12-22T00:00:01.000Z",
            step_count: 1,
            outputs: { ai_reply: "你好" },
          },
        ],
      },
    },
  );
  await settle();
  const runBtn = withRun.window.document.getElementById("export-last-result-btn");
  assert.equal(runBtn.disabled, false, "有记录时按钮必须可点");
});

test("点头部导出 ⇒ 走后台 EXPORT_LAST_RESULT（不重跑 Pack）并回报文件名", async () => {
  const sent = [];
  const dom = await loadPopup(
    [],
    async (msg) => {
      sent.push(msg);
      if (msg.type === "EXPORT_LAST_RESULT") {
        return { success: true, filename: "pack-output-demo-20261222-0000.json" };
      }
      return { success: true };
    },
    {
      storage: {
        packs: [],
        runHistory: [
          {
            run_id: "run-1",
            pack_id: "demo",
            started_at: "2026-12-22T00:00:00.000Z",
            outputs: { ai_reply: "你好" },
          },
        ],
      },
    },
  );
  await settle();

  const btn = dom.window.document.getElementById("export-last-result-btn");
  btn.click();
  await settle();

  assert.ok(
    sent.some((m) => m.type === "EXPORT_LAST_RESULT"),
    `必须走后台导出，实际消息：${JSON.stringify(sent.map((m) => m.type))}`,
  );
  assert.ok(
    !sent.some((m) => m.type === "EXECUTE_PACK"),
    "导出**不得**触发重新执行 Pack",
  );
  const status = dom.window.document.getElementById("status");
  assert.match(status.textContent, /已导出/, `状态栏要回报导出结果，实际「${status.textContent}」`);
});

test("manifest 声明了 contextMenus（图标右键菜单所需），且刻意不加 downloads", () => {
  assert.ok(
    MANIFEST.permissions.includes("contextMenus"),
    "没有 contextMenus 就没有图标右键菜单入口",
  );
  // 刻意**不加** downloads：实测（Chrome 156）chrome.downloads.download 的
  // filename 参数被忽略（落盘名变成 download.json）、同名还会互相覆盖；
  // 页面里的 <a download="…"> 文件名才说了算 ⇒ 导出走一次性导出页。
  assert.ok(
    !MANIFEST.permissions.includes("downloads"),
    "导出页用 <a download>，不需要 downloads 权限（少一个权限少一份授权面）",
  );
});

// ─────────────────────────────────────────────────────────────────────
// 后台：站点判定 + 导出下载
// ─────────────────────────────────────────────────────────────────────

test("后台：RESOLVE_TAB_SITE 按适配器注册表判定受支持站点", async () => {
  const { send } = await loadServiceWorker([]);

  const duck = await send({ type: "RESOLVE_TAB_SITE", url: "https://duck.ai/" });
  assert.equal(duck.success, true);
  assert.equal(duck.site.supported, true);
  assert.equal(duck.site.platformId, "duck.ai");
  assert.equal(duck.site.platformName, "Duck.ai");
  assert.equal(duck.site.hostname, "duck.ai");

  const other = await send({ type: "RESOLVE_TAB_SITE", url: "https://example.com/" });
  assert.equal(other.site.supported, false);
  assert.equal(other.site.hostname, "example.com", "非受支持站点也要报出主机名（≠ 判断不出来）");

  const unknown = await send({ type: "RESOLVE_TAB_SITE", url: "" });
  assert.equal(unknown.site.supported, false);
  assert.equal(unknown.site.hostname, "", "拿不到地址 ⇒ hostname 为空 ⇒ 弹窗按「判断不出来」处理");
});

test("后台：EXPORT_LAST_RESULT 打开一次性导出页（后台标签页），并等它回报结果", async () => {
  const { send, createdTabs } = await loadServiceWorker([]);

  // 不 await：这个请求要等导出页回报才有结果。
  const pending = send({ type: "EXPORT_LAST_RESULT" });
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(createdTabs.length, 1, "应当开一个导出页");
  const opened = createdTabs[0];
  assert.match(opened.url, /export-last\.html/, `导出页地址：${opened.url}`);
  assert.equal(opened.active, false, "导出页必须是**后台**标签页（用户看不见、焦点不动）");

  // 模拟导出页回报（requestId 从 URL 里取 —— 后台就是这样串起来的）。
  const requestId = new URL(opened.url).searchParams.get("requestId");
  assert.ok(requestId, "导出页 URL 必须带 requestId，否则回报对不上发起方");
  await send({
    type: "EXPORT_LAST_RESULT_DONE",
    requestId,
    ok: true,
    filename: "pack-output-demo-20261222-0000.json",
  });

  const result = await pending;
  assert.equal(result.success, true, `应当回报成功：${JSON.stringify(result)}`);
  assert.equal(result.filename, "pack-output-demo-20261222-0000.json");
});

test("一次性导出页：文件名由 <a download> 决定、产出在顶层 + _meta", async () => {
  // 直接在 jsdom 里跑生产脚本（public/export-last.js 是 ESM，Node 能 import）。
  const html = readFileSync(join(EXT_ROOT, "public", "export-last.html"), "utf-8");
  const dom = new JSDOM(html, { url: "https://localhost/export-last.html?requestId=t1" });

  const blobs = [];
  const BlobStub = class {
    constructor(parts, opts) {
      this.parts = parts;
      this.type = opts?.type || "";
      blobs.push(this);
    }
  };
  dom.window.Blob = BlobStub;
  // ⚠️ 被 import 的模块跑在 **Node 的 realm** 里，不是 jsdom 的 realm：
  //    只改 `dom.window.Blob` 没用，必须把 global 也换掉。
  dom.window.URL.createObjectURL = () => "blob:fake";
  dom.window.URL.revokeObjectURL = () => {};

  let filename = "";
  const realCreate = dom.window.document.createElement.bind(dom.window.document);
  dom.window.document.createElement = (tag) => {
    const el = realCreate(tag);
    if (tag === "a") {
      Object.defineProperty(el, "download", {
        set(v) { filename = v; },
        get() { return filename; },
      });
    }
    return el;
  };

  const reports = [];
  const record = {
    run_id: "run-export-1",
    pack_id: "demo-pack",
    pack_name: "演示 Pack",
    status: "success",
    started_at: "2026-12-22T00:00:00.000Z",
    finished_at: "2026-12-22T00:00:05.000Z",
    step_count: 1,
    steps_planned: 1,
    outputs: { ai_reply: "导出正文" },
  };

  const prev = {
    document: global.document,
    window: global.window,
    chrome: global.chrome,
    location: global.location,
    Blob: global.Blob,
    URL: global.URL,
  };
  global.window = dom.window;
  global.document = dom.window.document;
  global.location = { search: "?requestId=t1" };
  global.Blob = BlobStub;
  global.URL = { createObjectURL: () => "blob:fake", revokeObjectURL: () => {} };
  global.chrome = {
    storage: { local: { get: async () => ({ runHistory: [record] }) } },
    runtime: { sendMessage: async (msg) => { reports.push(msg); return { success: true }; } },
    tabs: { getCurrent: async () => null, remove: async () => {} },
  };
  try {
    await import(`../public/export-last.js?bust=${Date.now()}`);
    await new Promise((r) => setTimeout(r, 50));
  } finally {
    global.document = prev.document;
    global.window = prev.window;
    global.chrome = prev.chrome;
    global.location = prev.location;
    global.Blob = prev.Blob;
    global.URL = prev.URL;
  }

  assert.equal(blobs.length, 1, "导出必须产生一个 Blob");
  assert.equal(blobs[0].type, "application/json");
  const parsed = JSON.parse(blobs[0].parts[0]);
  assert.equal(parsed.ai_reply, "导出正文", "产出字段在顶层");
  assert.equal(parsed._meta.pack_id, "demo-pack");
  assert.equal(parsed._meta.run_id, "run-export-1");
  assert.match(
    filename,
    /^pack-output-demo-pack-\d{8}-\d{4}\.json$/,
    `文件名必须带 pack id 与时间（download 属性说了算）：${filename}`,
  );
  assert.ok(
    reports.some((r) => r.type === "EXPORT_LAST_RESULT_DONE" && r.ok === true),
    `导出页必须向后台回报结果，实际：${JSON.stringify(reports)}`,
  );
});

test("一次性导出页：没有执行记录时要明说，不静默失败", async () => {
  const html = readFileSync(join(EXT_ROOT, "public", "export-last.html"), "utf-8");
  const dom = new JSDOM(html, { url: "https://localhost/export-last.html?requestId=t2" });
  const reports = [];
  const prev = {
    document: global.document,
    window: global.window,
    chrome: global.chrome,
    location: global.location,
    Blob: global.Blob,
    URL: global.URL,
  };
  global.window = dom.window;
  global.document = dom.window.document;
  global.location = { search: "?requestId=t2" };
  global.chrome = {
    storage: { local: { get: async () => ({}) } },
    runtime: { sendMessage: async (msg) => { reports.push(msg); return { success: true }; } },
    tabs: { getCurrent: async () => null, remove: async () => {} },
  };
  try {
    await import(`../public/export-last.js?bust=${Date.now()}-empty`);
    await new Promise((r) => setTimeout(r, 50));
  } finally {
    global.document = prev.document;
    global.window = prev.window;
    global.chrome = prev.chrome;
    global.location = prev.location;
    global.Blob = prev.Blob;
    global.URL = prev.URL;
  }
  const done = reports.find((r) => r.type === "EXPORT_LAST_RESULT_DONE");
  assert.ok(done, "必须回报结果");
  assert.equal(done.ok, false);
  assert.match(done.error, /还没有执行记录/);
});

test("后台：图标右键菜单已注册，标题是「导出上次结果 JSON」", async () => {
  const created = [];
  await loadServiceWorker([], {
    contextMenus: {
      removeAll: (cb) => cb && cb(),
      create: (opts) => {
        created.push(opts);
        return opts.id;
      },
      onClicked: { addListener: () => {} },
    },
  });
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(created.length, 1, `应当注册一个右键菜单项，实际 ${created.length}`);
  assert.equal(created[0].title, "导出上次结果 JSON");
  assert.deepEqual(created[0].contexts, ["action"], "菜单挂在扩展图标上");
});

// ─────────────────────────────────────────────────────────────────────
// 共享导出模块
// ─────────────────────────────────────────────────────────────────────

test("run-export：产出字段恰好叫 _meta 时，元信息退让到 __meta__", () => {
  const payload = buildRunExport({ outputs: { _meta: "真产出" } });
  assert.equal(payload._meta, "真产出");
  assert.equal(payload.__meta__?.source, "prompt-pack-extension");
});

test("run-export：导出文件名带 pack id 与本地时间", () => {
  const name = historyFileName({
    pack_id: "demo-pack",
    started_at: "2026-12-22T00:00:00.000Z",
  });
  assert.match(name, /^pack-output-demo-pack-\d{8}-\d{4}\.json$/, `实际：${name}`);
});
