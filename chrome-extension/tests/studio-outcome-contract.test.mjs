/**
 * Studio 产物生成：`success` 的语义契约（台账 N205）
 *
 * ## 为什么要有这个文件
 *
 * 「生成 Studio 产物」这个按钮长期是**假成功**：点下去 UI 出绿勾 `✓ audio [mock]`，
 * 而实际零产物、零下载链接。三层测试各自都是绿的，却都没发现——因为它们各自
 * 只测了自己那一半：
 *
 * | 层 | 测了什么 | 漏在哪 |
 * |---|---|---|
 * | jsdom（`extension-wiring.test.mjs` 的 N20 三条） | 回执**注入面**（不许当 HTML 解析） | 回执由 stub 给成 `success:true`，等于假设了成功 |
 * | 真机走查（`walkthrough-interaction-full.mjs`） | 按钮**存在且可见** | 判据里「按钮 disabled ⇒ warn 跳过」，而基线态**恒 disabled** ⇒ 从未被点过 |
 * | 后端集成（`integration/test_studio_integration.py`） | 传对 id 时后端工作正常 | 传的是常量 `NOTEBOOK_ID`，而扩展实际传的是 `null` |
 *
 * 所以这里补的不是「又一条用例」，而是**缺失的判据**：
 *
 * 1. **装配线**：`success === true` 必须意味着「产物真的可用」——这是全局契约，
 *    在 bridge 的每条返回路径上逐条验；
 * 2. **不接通就别装**：没有 notebook id 时**一个请求都不许发**，UI 必须说清原因；
 * 3. **渲染三态**：成功 / 模拟 / 失败必须长得不一样，失败必须带原因。
 *
 * ## 为什么渲染层测试直接调 `displayStudioStatus` 而不点按钮
 *
 * 因为这个按钮**在产品里目前点不出回执**：`popup.js` 的 `currentNotebookId`
 * 是个从未被赋值的死变量（N205 记录在案），前置拦截一加，点击路径就止于
 * 「未连接笔记本」那条提示。于是「点一下 → 渲染回执」这条装配**暂时不存在**。
 *
 * 假装它存在（比如给渲染函数开个测试后门去塞 id）会让测试测到一个生产里
 * 走不到的状态——那正是 N96 那次「测试跑的是生产里不存在的状态」的同款错误。
 * 所以这里分层验：渲染层直调（本文件 B 段），装配层验「零请求 + 说清原因」（C 段），
 * 等真接通了再接端到端。
 *
 * @file
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadPopup } from "./helpers/popup-harness.mjs";
import {
  NotebookLMPackExecutorBridge,
} from "../src/background/notebooklm-packexecutor-bridge.js";

/* ─────────────────────────────────────────────────────────────
 * 工具：装一个可控的 fetch / logger，跑完还原
 * ───────────────────────────────────────────────────────────── */

/**
 * 把 global.fetch 换成记录调用次数的桩。
 *
 * handler 返回 `Error` 表示网络层抛错；返回对象表示 HTTP 响应，
 * 其中 `__status` 指定状态码（默认 200），`body` 是 JSON 体（缺省时用对象本身）。
 *
 * @param {(url: string, init: object) => object|Error} handler
 * @returns {{ calls: string[], restore: () => void }}
 */
function stubFetch(handler) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push(String(url));
    const out = handler(String(url), init);
    if (out instanceof Error) throw out;
    const status = out.__status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => out.body ?? out,
    };
  };
  return {
    calls,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

/** 把 console 的 warn/error 吞掉：这几条路径有意会 warn，别糊满测试输出。 */
function muteLogger() {
  const { warn, error, log } = console;
  console.warn = () => {};
  console.error = () => {};
  console.log = () => {};
  return () => {
    console.warn = warn;
    console.error = error;
    console.log = log;
  };
}

/* ─────────────────────────────────────────────────────────────
 * A. bridge 层：`success` 的语义
 * ───────────────────────────────────────────────────────────── */

test("N205-A1：没有 notebook id 时一个请求都不发，且明说没接通", async () => {
  const muted = muteLogger();
  const f = stubFetch(() => ({ success: true }));
  try {
    const bridge = new NotebookLMPackExecutorBridge();
    // 四种「没有 id」的形态都要挡住：null 是实际观测到的值，其余是同一类错。
    for (const bad of [null, undefined, "", "   "]) {
      const r = await bridge.generateArtifact(bad, "audio");
      assert.equal(r.success, false, `notebookId=${JSON.stringify(bad)} 不许返回成功`);
      assert.equal(r.mode, "no-notebook", "要能和后端偶发失败区分开");
      assert.equal(r.simulated, false, "这不是「模拟成功」，是压根没接通");
      assert.ok(/notebook id/i.test(r.error), "错误串要说清缺的是什么");
    }
    assert.deepEqual(f.calls, [], "既然注定 422，就不许把请求打出去");
  } finally {
    f.restore();
    muted();
  }
});

test("N205-A2：后端没启动（网络层抛错）时，不许说成「模拟成功」", async () => {
  const muted = muteLogger();
  // fetch 直接抛错 = 压根连不上。这是「后端没启动」这一档。
  const f = stubFetch(() => {
    const err = new Error("Failed to fetch");
    return err;
  });
  try {
    const bridge = new NotebookLMPackExecutorBridge();
    const r = await bridge.generateArtifact("real-notebook-id", "audio");
    assert.equal(r.success, false, "后端失败不能算成功");
    assert.equal(r.mode, "unreachable", "网络层真抛错 = 连不上，这是 unreachable 那一档");
    assert.equal(r.simulated, false, "「连不上」不是「模拟成功」，别拿 mock 当兜底理由");
    assert.equal(r.download_url, null, "没有产物就没有下载地址");
    assert.ok(r.error, "必须给出原因，否则 UI 只能显示一个叉号");
    assert.ok(/后端/.test(r.error), `要指向后端，实际「${r.error}」`);
  } finally {
    f.restore();
    muted();
  }
});

test("N205-A2b：backend-error 与 unreachable 必须是两句不同的话", async () => {
  const muted = muteLogger();

  // ① HTTP 有回音，但状态码不对
  const f1 = stubFetch(() => ({ __status: 422, body: { detail: "Input should be a valid string" } }));
  let viaHttp;
  try {
    const bridge = new NotebookLMPackExecutorBridge();
    viaHttp = await bridge.generateArtifact("real-notebook-id", "audio");
  } finally {
    f1.restore();
  }

  // ② 压根没连上
  const f2 = stubFetch(() => new Error("Failed to fetch"));
  let viaNetwork;
  try {
    const bridge = new NotebookLMPackExecutorBridge();
    viaNetwork = await bridge.generateArtifact("real-notebook-id", "audio");
  } finally {
    f2.restore();
    muted();
  }

  assert.equal(viaHttp.success, false);
  assert.equal(viaHttp.reason, "backend-error", `实际 ${viaHttp.reason}`);
  assert.ok(/422/.test(viaHttp.error), `要说清是几几，实际「${viaHttp.error}」`);

  assert.equal(viaNetwork.success, false);
  assert.equal(viaNetwork.reason, "backend-unreachable", `实际 ${viaNetwork.reason}`);

  // 两者的 reason 不同是重点：一个让人去看请求体，一个让人去查进程。
  assert.notEqual(viaHttp.reason, viaNetwork.reason);
});

test("N205-A3：后端声称成功但没有 artifact_id 时，仍然明说没有产物", async () => {
  const muted = muteLogger();
  // 这是 A2 的另一面：HTTP 200 但 body 里 success:true、artifact_id 缺失。
  // 若直接信 `data.success`，就又会回到「绿勾 + 无产物」。
  const f = stubFetch(() => ({ success: true, message: "queued" }));
  try {
    const bridge = new NotebookLMPackExecutorBridge();
    const r = await bridge.generateArtifact("real-notebook-id", "audio");
    assert.equal(r.success, false, "没有 artifact_id 就没有可用产物");
    assert.equal(r.download_url, null, "没有产物就没有下载地址");
  } finally {
    f.restore();
    muted();
  }
});

test("N205-A4：后端自述 mode:\"mock\" 时不得被洗成 real（生产里的真实形态）", async () => {
  const muted = muteLogger();
  // 这条回执是**照抄后端实际返回**（local-backend/app/api/notebooklm.py:generate_artifact）：
  // 它诚实地说 mode:"mock"、artifact_id 是 `mock-audio-<时间戳>`。
  // 而桥接层原先写死 `mode: 'real'`，把这句自述洗掉——上层于是认为拿到了真产物。
  const f = stubFetch((url) => {
    // 后端没有 `/status/<artifact_id>` 这个端点（实测只有 `/notebook/{id}/status`），
    // 所以真实响应是 404——这里照实模拟，否则会掉进 120 秒轮询。
    if (url.includes("/status/")) return { __status: 404, body: { detail: "Not Found" } };
    if (url.includes("/download-url/")) return { download_url: null };
    return {
      success: true,
      artifact_id: `mock-audio-${Math.floor(Date.now() / 1000)}`,
      content_type: "audio",
      mode: "mock",
      message: "Studio artifact generated in mock mode.",
    };
  });
  try {
    const bridge = new NotebookLMPackExecutorBridge();
    const r = await bridge.generateArtifact("real-notebook-id", "audio");
    assert.notEqual(r.mode, "real", "后端说了 mock，桥接层不许改口");
    assert.equal(r.success, false, "mock 产物不可用，不是成功");
    assert.equal(r.simulated, true, "要标成模拟，让 UI 能显示黄灯而不是绿灯");
  } finally {
    f.restore();
    muted();
  }
});

test("N205-A5：状态端点 404 时立刻收手，不许白等满 120 秒", async () => {
  const muted = muteLogger();
  const f = stubFetch((url) => {
    if (url.includes("/status/")) return { __status: 404, body: { detail: "Not Found" } };
    return { success: true, artifact_id: "real-123", content_type: "audio", mode: "real" };
  });
  try {
    const bridge = new NotebookLMPackExecutorBridge();
    const t0 = Date.now();
    const r = await bridge.generateArtifact("real-notebook-id", "audio");
    const elapsed = Date.now() - t0;

    // 轮询间隔是 3s。若还在盲轮询，这里至少 120s 起步（实测会被测试进程挂死）。
    assert.ok(elapsed < 3000, `不要把「端点不存在」等成「生成超时」，耗时 ${elapsed}ms`);
    assert.equal(r.success, false, "拿不到产物就不许报成功");
    assert.ok(
      f.calls.some((u) => u.includes("/status/")),
      "该探的还是要探，别为了快而直接跳过",
    );
  } finally {
    f.restore();
    muted();
  }
});

test("N205-A6：非法 content_type 走 error 分支，不冒充分成功/模拟", async () => {
  const muted = muteLogger();
  const f = stubFetch(() => ({ success: true }));
  try {
    const bridge = new NotebookLMPackExecutorBridge();
    const r = await bridge.generateArtifact("real-notebook-id", "podcast");
    assert.equal(r.success, false);
    assert.equal(r.mode, "error", "非法入参和「未接通」不是同一件事");
    assert.equal(r.simulated, undefined, "别把它说成模拟");
    assert.deepEqual(f.calls, [], "入参就不合法，没什么可请求的");
  } finally {
    f.restore();
    muted();
  }
});

test("N205-A7：后端的结构化失败原因必须原样透传，不许被洗成 mock", async () => {
  /*
   * 后端（2026-11-26 起）在失败时回 200 + `success:false` + `mode:"unavailable"`
   * + `reason`（no-cli / not-authenticated / network-error / ...）。
   *
   * 改之前：桥接层只 `warn` 一句就继续往下走，最后统一回一句自己的
   * 「演示模式：后端未实现真实生成」。那句在今天已是假话，而且把三种
   * **下一步动作完全不同**的原因压成了同一句。
   */
  const muted = muteLogger();
  for (const reason of ["no-cli", "not-authenticated", "network-error"]) {
    const f = stubFetch(() => ({
      success: false,
      artifact_id: "",
      content_type: "audio",
      mode: "unavailable",
      reason,
      error: `后端说：${reason}`,
    }));
    try {
      const bridge = new NotebookLMPackExecutorBridge();
      const r = await bridge.generateArtifact("real-notebook-id", "audio");
      assert.equal(r.success, false);
      assert.equal(r.reason, reason, `reason 要原样带出，实际 ${r.reason}`);
      assert.notEqual(r.mode, "mock", "原因不是 mock，别拿它当兜底");
      assert.equal(r.simulated, false, "这不是模拟，是后端真的做不了");
      assert.ok(
        String(r.error).includes(reason),
        `错误串要由后端来写（含 ${reason}），实际「${r.error}」`,
      );
      assert.equal(r.download_url, null, "没有产物就不许给下载地址");
    } finally {
      f.restore();
    }
  }
  muted();
});

test("N205-A8：生成还没完（status 一直 queued）⇒ pending + 仍然给出可用下载链接", async () => {
  /*
   * 这一档是真机实测出来的：audio brief 从 queued 到 completed 约 2 分 35 秒
   * （2026-11-26，artifact e1ca33b2）。若把它报成「失败」，用户会重跑一次、
   * 多花一份配额，而 Google 那边其实正在好好生成。
   *
   * 正确说法是「已提交，仍在生成」，并且**链接照给** —— 后端在点开时才去拉文件，
   * 那时候通常已经好了。
   */
  const muted = muteLogger();
  const f = stubFetch((url) => {
    if (url.includes("/status/")) {
      return { success: true, found: true, status: "queued", content_type: "audio" };
    }
    if (url.includes("/download-url/")) {
      return { success: true, download_url: "http://127.0.0.1:18080/api/notebooklm/download/abc" };
    }
    return {
      success: true,
      artifact_id: "e1ca33b2-5608-42ef-aeff-04cabab00e89",
      content_type: "audio",
      mode: "real",
      status: "queued",
      download_url: "http://127.0.0.1:18080/api/notebooklm/download/e1ca33b2",
    };
  });
  try {
    const bridge = new NotebookLMPackExecutorBridge();
    // 缩短等待预算，否则这条要真等 4 分钟。轮询也调快。
    const r = await bridge.generateArtifact("real-notebook-id", "audio", { waitMs: 1500, pollMs: 300 });

    assert.equal(r.success, false, "还没生成完就不许报成功");
    assert.equal(r.mode, "pending", `这是「进行中」，不是「失败」，实际 ${r.mode}`);
    assert.equal(r.reason, "still-running");
    assert.ok(/仍在生成/.test(r.error), `要说清还在跑，实际「${r.error}」`);
    assert.equal(
      r.download_url,
      "http://127.0.0.1:18080/api/notebooklm/download/e1ca33b2",
      "进行中也必须给出链接（稍后点开就有文件）",
    );
    assert.equal(r.artifact_id, "e1ca33b2-5608-42ef-aeff-04cabab00e89", "artifact_id 要留住");
  } finally {
    f.restore();
    muted();
  }
});

test("N205-A9：status 查不到这个 id（found:false）⇒ 立刻收手，不白等", async () => {
  const muted = muteLogger();
  const f = stubFetch((url) => {
    if (url.includes("/status/")) {
      return { success: false, found: false, status: "unknown", reason: "not-found", error: "台账里没有" };
    }
    if (url.includes("/download-url/")) return { success: false };
    return { success: true, artifact_id: "abc12345", content_type: "audio", mode: "real" };
  });
  try {
    const bridge = new NotebookLMPackExecutorBridge();
    const t0 = Date.now();
    const r = await bridge.generateArtifact("real-notebook-id", "audio", { waitMs: 60000, pollMs: 200 });
    const elapsed = Date.now() - t0;

    assert.ok(elapsed < 5000, `found:false 要立刻收手，实际耗时 ${elapsed}ms`);
    assert.equal(r.success, false);
    assert.equal(r.reason, "not-found", `实际 ${r.reason}`);
  } finally {
    f.restore();
    muted();
  }
});

/* ─────────────────────────────────────────────────────────────
 * B. 渲染层：三态
 *    （N20 已覆盖「注入面」，这里只验「成功/模拟/失败长得不一样」）
 * ───────────────────────────────────────────────────────────── */

test("N205-B1：mock 回执渲染成 warn（不是绿勾），并把原因写出来", async () => {
  const dom = await loadPopup([]);
  const doc = dom.window.document;
  dom.window.displayStudioStatus([
    {
      success: false,
      simulated: true,
      content_type: "audio",
      mode: "mock",
      error: "演示模式：后端未实现 NotebookLM 真实生成，本次没有产生产物",
      download_url: null,
    },
  ]);

  const status = doc.getElementById("studio-status");
  const item = status.querySelector(".artifact-item");
  assert.ok(item, "得渲染出一行");
  assert.ok(item.classList.contains("warn"), "模拟态是黄灯，不是绿灯也不是红灯");
  assert.ok(!item.classList.contains("success"), "绝不许显示成成功");
  assert.ok(item.textContent.startsWith("!"), `模拟态图标应为 !，实际「${item.textContent}」`);
  assert.ok(item.textContent.includes("mock"), "要标出 [mock]，让人知道这是什么模式");
  assert.ok(item.textContent.includes("演示模式"), "原因必须显示出来");
  assert.equal(status.querySelector("a"), null, "没有产物就不许给链接");
});

test("N205-B2：no-notebook 回执渲染成 error，并说清缺什么", async () => {
  const dom = await loadPopup([]);
  const doc = dom.window.document;
  dom.window.displayStudioStatus([
    {
      success: false,
      simulated: false,
      content_type: "audio",
      mode: "no-notebook",
      error: "未连接 NotebookLM 笔记本：当前没有可用的 notebook id，生成功能尚未接通",
    },
  ]);

  const item = doc.querySelector("#studio-status .artifact-item");
  assert.ok(item.classList.contains("error"));
  assert.ok(item.textContent.startsWith("✗"), "失败态图标应为 ✗");
  assert.ok(item.textContent.includes("未连接 NotebookLM 笔记本"), "原因必须显示出来");
  assert.equal(doc.querySelector("#studio-status a"), null);
});

test("N205-B3：绿勾只给 success；链接只要绝对 http(s) 就给", async () => {
  const dom = await loadPopup([]);
  const doc = dom.window.document;
  dom.window.displayStudioStatus([
    {
      success: true,
      content_type: "audio",
      mode: "real",
      download_url: "https://example.com/a.mp3",
    },
  ]);

  const item = doc.querySelector("#studio-status .artifact-item");
  assert.ok(item.classList.contains("success"));
  assert.ok(item.textContent.startsWith("✓"));
  const links = doc.querySelectorAll("#studio-status a");
  assert.equal(links.length, 1, "成功态必须有可点的下载链接");
  assert.equal(links[0].getAttribute("href"), "https://example.com/a.mp3");
});

test("N205-B4：success 但链接是相对路径时，不渲染出点不动的链接", async () => {
  const dom = await loadPopup([]);
  const doc = dom.window.document;
  // 这正是 mock 分支曾经给的东西：`/api/notebooklm/download/123`。
  dom.window.displayStudioStatus([
    { success: true, content_type: "audio", mode: "mock", download_url: "/api/notebooklm/download/123" },
  ]);
  assert.equal(
    doc.querySelectorAll("#studio-status a").length,
    0,
    "相对路径过不了白名单，与其渲染一个点了没反应的链接，不如不渲染",
  );
});

test("N205-B5：pending（还在生成）渲染成 warn + 链接文案说清「之后才可下载」", async () => {
  /*
   * pending 不是失败：产物已在 NotebookLM 那边生成中。用 error 的红叉会误导，
   * 用 success 的绿勾则是撒谎。黄灯 + 一句「仍在生成」才是准确的那一档。
   */
  const dom = await loadPopup([]);
  const doc = dom.window.document;
  dom.window.displayStudioStatus([
    {
      success: false,
      content_type: "audio",
      mode: "pending",
      reason: "still-running",
      status: "queued",
      error: "已提交到 NotebookLM Studio，仍在生成（当前 queued）",
      download_url: "http://127.0.0.1:18080/api/notebooklm/download/abc",
    },
  ]);

  const item = doc.querySelector("#studio-status .artifact-item");
  assert.ok(item.classList.contains("warn"), "进行中要用 warn，不是 error 也不是 success");
  assert.ok(item.textContent.startsWith("!"), `图标应是 !，实际「${item.textContent}」`);
  assert.ok(item.textContent.includes("仍在生成"), "要说清在跑");
  assert.ok(!item.textContent.includes("✗"), "还在生成，不该给失败图标");

  const links = doc.querySelectorAll("#studio-status a");
  assert.equal(links.length, 1, "进行中也要给链接：稍后点开就有文件");
  assert.equal(links[0].getAttribute("href"), "http://127.0.0.1:18080/api/notebooklm/download/abc");
  assert.equal(
    links[0].textContent,
    "生成完成后可下载",
    "链接文案要提前说清「现在点可能还要等」，否则用户看到 425 会以为坏了",
  );
});

/* ─────────────────────────────────────────────────────────────
 * C. 装配层：入口拦截
 * ───────────────────────────────────────────────────────────── */

test("N205-C1：解析不出 notebook id 时点生成，零请求 + 说清「为什么解析不出」", async () => {
  const sent = [];
  // 默认 harness 的 tab 没有 url ⇒ activeTab 拿不到地址这一支
  const dom = await loadPopup([], async (msg) => {
    sent.push(msg);
    return { success: true, artifacts: [] };
  });
  const doc = dom.window.document;

  // 勾上 audio：否则按钮 disabled（那是另一条正确行为，N118/N120）。
  doc.getElementById("studio-audio").click();
  doc.getElementById("generate-studio-btn").click();
  await new Promise((r) => setTimeout(r, 0));

  const studioMsgs = sent.filter((m) => m?.type === "GENERATE_STUDIO_ARTIFACTS");
  assert.deepEqual(studioMsgs, [], "没有 notebook id 就不许发请求（后端必回 422）");

  const item = doc.querySelector("#studio-status .artifact-item");
  assert.ok(item, "点了要有反应，不能静默");
  assert.ok(item.classList.contains("warn"), "这是「认不出笔记本」，不是「生成失败」");
  // 2026-11-26 接上真实来源后文案由「尚未接通」改为「无法生成：<具体原因>」。
  // 要的是「说清为什么」，所以断言拆成两段：结论 + 原因。
  assert.ok(item.textContent.includes("无法生成"), `要给出结论，实际「${item.textContent}」`);
  assert.ok(
    item.textContent.includes("读不到"),
    `要说清是「读不到地址」（不是「不是 NotebookLM 页」——那是另一条原因），实际「${item.textContent}」`,
  );
  assert.ok(
    !doc.getElementById("generate-studio-btn").disabled,
    "按钮保持可点——禁掉的话用户只能看到灰按钮，不知道为什么",
  );
});
