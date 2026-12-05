/**
 * 「↻ 刷新」不得拆散界面与内存两套真相（N176 / N178）
 *
 * ## 这两条是怎么被发现的
 *
 * 2026-11-25 第二轮真人探索（400×600）走的不是主线，而是「新人会随手点的地方」。
 * 选中 Pack、打字、点「↻ 刷新」，然后：
 *
 * | 观察项 | 刷新前 | 刷新后 |
 * |---|---|---|
 * | 列表里选中的 radio | `xiaohongshu-knowledge-creator` | **null** |
 * | `#pack-input-panel` | 展开 | **仍展开** |
 * | 输入框里的字 | 「这是一段我不要丢失的内容」 | **还在** |
 * | `#status` | `已选 xxx，填写输入后运行` | **`就绪`** |
 *
 * 界面上「看起来还选着」（面板开着、字在里面），实际一个都没选中；而
 * `selectedPackId` 仍指着旧 Pack ⇒ 运行按钮可用、**点了真的发出去**
 * （时序探针实测 `执行中...` → `执行失败: … 无法把提示词发到标签页 1785716106`）。
 *
 * 再点回同一个 Pack，字段被 `replaceChildren()` 重建 ⇒ 填的内容静默蒸发（N178）。
 *
 * ## 门禁守的形状
 *
 * 不是「刷新后状态栏文案对不对」，而是**两种不可能的组合**：
 *   ① 面板展开 ⇒ 必有 radio 被选中
 *   ② 运行按钮可用 ⇒ 必有 radio 被选中
 * 这两条一旦破，用户就无法从界面判断「我现在跑的是哪个 Pack」。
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

function makePack(id, name) {
  return {
    metadata: { pack_id: id, pack_name: name },
    workflow: {
      steps: [
        {
          id: "s1",
          type: "local",
          input_fields: ["topic"],
          config: { required_fields: ["topic"] },
          output_field: "topic_info",
        },
        { id: "s2", type: "analysis", input_fields: ["topic_info"], output_field: "final_content" },
      ],
    },
  };
}

const PACK_A = makePack("pack-a", "甲包");
const PACK_B = makePack("pack-b", "乙包");

/**
 * 搭一个 popup，并允许在「刷新」时改掉 storage 的内容（模拟 Pack 被删/被改名）。
 * @param {{packsAfterRefresh?: any[]|null}} opts
 */
async function setup(opts = {}) {
  const dom = new JSDOM(HTML, { url: "https://localhost/", runScripts: "outside-only" });
  const { window } = dom;
  let packs = [PACK_A, PACK_B];
  window.chrome = {
    storage: {
      local: {
        get: async () => ({ packs }),
      },
    },
    runtime: {
      lastError: null,
      sendMessage: async () => ({ success: true }),
      getURL: (p) => `chrome-extension://fake-id/${p}`,
    },
    tabs: { query: async () => [{ id: 7 }], sendMessage: async () => ({ success: true }) },
  };

  loadPopupScripts(window);
  const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
  };
  await settle();

  const doc = window.document;
  return {
    doc,
    window,
    settle,
    /** 勾上第 n 个 Pack，并等输入面板渲染完 */
    async select(index = 0) {
      const radio = doc.querySelectorAll(".pack-radio")[index];
      radio.checked = true;
      radio.dispatchEvent(new window.Event("change", { bubbles: true }));
      await settle();
      return radio.value;
    },
    /**
     * **真人点击**第 n 张卡（label）。
     *
     * 与 `select()` 的区别很重要：点一张**已经选中**的卡时，浏览器不会派发
     * `change`（checked 没变）—— 实测确认（jsdom 里 `label.click()` 后
     * change 次数为 0、checked 仍为 true）。用 `select()` 去测「再点回同一个」
     * 会强行造出一次不会发生的 change，量到的是测试自己的动作。
     */
    async clickCard(index = 0) {
      doc.querySelectorAll(".pack-option")[index].click();
      await settle();
    },
    /** 在第一个字段里打字（直接设 value —— 本文件测的是刷新，不是输入法） */
    type(text) {
      const el = doc.querySelector("#pack-input-fields input[data-field]");
      el.value = text;
      return el;
    },
    /** 点「↻ 刷新」 */
    async refresh() {
      if (opts.packsAfterRefresh) packs = opts.packsAfterRefresh;
      doc.getElementById("refreshBtn").click();
      await settle();
    },
    state() {
      const checked = doc.querySelector('#packList input[name="pp-pack"]:checked');
      const input = doc.querySelector("#pack-input-fields input[data-field]");
      return {
        checked: checked?.value ?? null,
        panelHidden: doc.getElementById("pack-input-panel")?.hidden,
        runDisabled: doc.getElementById("run-pack-btn")?.disabled,
        value: input?.value ?? null,
        inputExists: !!input,
        status: (doc.getElementById("status")?.textContent || "").replace(/\s+/g, " ").trim(),
        statusClass: doc.getElementById("status")?.className || "",
      };
    },
  };
}

test("N176：刷新后原来选中的 Pack 必须仍然选中（界面不能变成「没选」）", async () => {
  const p = await setup();
  await p.select(1); // 选第二个，排除「恰好默认第一个」的巧合
  await p.refresh();
  const s = p.state();
  assert.equal(s.checked, "pack-b", `刷新后选中的是「${s.checked}」——列表被重建后没人把它勾回去`);
});

test("N176：刷新后已填内容必须保留（不能看着还在、重选就没了）", async () => {
  const p = await setup();
  await p.select(0);
  p.type("这段话不能因为点了一下刷新就消失");
  await p.refresh();
  const s = p.state();
  assert.equal(s.value, "这段话不能因为点了一下刷新就消失", "刷新把用户填的内容清空了");
  assert.match(s.status, /已保留/, `状态栏应说明内容已保留，实际「${s.status}」`);
});

test("N178：刷新后点回同一张卡（真实点击，不产生 change）内容不能被清空", async () => {
  const p = await setup();
  await p.select(0);
  p.type("刷新后我还会点回来");
  await p.refresh();
  await p.clickCard(0); // 真实点击：已选中的卡，浏览器不派发 change
  const s = p.state();
  assert.equal(
    s.value,
    "刷新后我还会点回来",
    "刷新后点一下自己选中的卡就把内容丢了 —— 用户眼里这是「刷新没事，点一下才丢」",
  );
});

test("N179：用方向键在列表里浏览（A→B→A），草稿不能凭空消失", async () => {
  const p = await setup();
  await p.select(0);
  p.type("我只是按了方向键看看有哪几个 Pack");
  // 方向键遍历会真的改变 checked ⇒ 真的派发 change（这条和上一条不同）
  await p.select(1);
  await p.select(0);
  const s = p.state();
  assert.equal(
    s.value,
    "我只是按了方向键看看有哪几个 Pack",
    "浏览列表把草稿清掉了 —— N114 只修了「浏览不要执行」，没修「浏览不要丢草稿」",
  );
});

test("N176：面板展开 ⇒ 必有 Pack 被选中（不允许「开着面板却没选中」）", async () => {
  const p = await setup();
  await p.select(0);
  await p.refresh();
  const s = p.state();
  assert.equal(
    s.panelHidden === false && s.checked === null,
    false,
    "出现「输入面板开着、但没有任何 Pack 被选中」——运行按钮此刻仍可点，用户无法判断跑的是谁",
  );
});

test("N176：运行按钮可用 ⇒ 必有 Pack 被选中", async () => {
  const p = await setup();
  await p.select(0);
  await p.refresh();
  const s = p.state();
  if (s.runDisabled === false) {
    assert.notEqual(
      s.checked,
      null,
      "运行按钮可用但没有任何 Pack 被选中 —— 实测这种状态下点下去会真的把提示词发出去",
    );
  }
});

test("N176：原选中的 Pack 从列表消失 ⇒ 收起面板 + 明说原因（warn）", async () => {
  const p = await setup({ packsAfterRefresh: [PACK_B] }); // 甲包被删
  await p.select(0); // 选中 pack-a
  p.type("这个 Pack 马上要被删掉");
  await p.refresh();
  const s = p.state();
  assert.equal(s.checked, null, "Pack 都没了，不该还有选中项");
  assert.equal(s.panelHidden, true, `面板必须收起，否则又回到「开着面板却没选中」。状态：${s.status}`);
  assert.match(s.status, /pack-a/, `状态栏要点名哪个 Pack 不见了，实际「${s.status}」`);
  assert.match(s.statusClass, /warn/, `这是「需要你注意」而不是普通就绪，class 实际「${s.statusClass}」`);
});

test("刷新且从未选过 Pack ⇒ 仍是普通「就绪」，不该冒出 warn/error", async () => {
  const p = await setup();
  await p.refresh();
  const s = p.state();
  assert.equal(s.checked, null);
  assert.equal(s.panelHidden, true);
  assert.doesNotMatch(s.statusClass, /warn|error/, `无端报警，class「${s.statusClass}」`);
  assert.match(s.status, /就绪/);
});

// ─────────────────────────────────────────────────────────────
// N177：两处「往外部站点发东西」的面板都要说清前置条件
// ─────────────────────────────────────────────────────────────

test("N177：多平台共创必须写明「要各自开着页面并已登录」", async () => {
  const p = await setup();
  const el = p.doc.getElementById("multi-platform-site-hint");
  assert.ok(el, "缺少 #multi-platform-site-hint —— 默认 4 个平台全勾，却没告诉用户前提");
  // 静态说明是一层，运行时引导是另一层：popup.js 的 updateMultiPlatformGuidance()
  // 会覆写 textContent，所以只查可见文本会漏掉「静态说明被删掉」这种回归。
  assert.match(
    HTML,
    /各自开着页面并已登录/,
    "静态说明没写明前置条件（可见文本会被运行时引导覆写，不能替它作证）",
  );
  const text = (el.textContent || "").replace(/\s+/g, " ").trim();
  assert.match(text, /已登录|登录/, `运行时文案没提到登录前提，实际「${text}」`);
  assert.match(text, /开着|打开/, `运行时文案没提到「页面要开着」，实际「${text}」`);
});

test("N177：Studio 必须写明产物发到当前标签页的 AI 站点", async () => {
  const p = await setup();
  const el = p.doc.getElementById("studio-site-hint");
  assert.ok(el, "缺少 #studio-site-hint");
  const text = (el.textContent || "").replace(/\s+/g, " ").trim();
  assert.match(text, /当前标签页|标签页/, `文案没说明发到哪，实际「${text}」`);
});

// ─────────────────────────────────────────────────────────────
// 尺子自检：上面这些断言真的会因为「旧行为」变红吗
// ─────────────────────────────────────────────────────────────

test("尺子自检：把快照逻辑关掉，N176/N178 的断言必须变红", async () => {
  // 用「不调 loadPacks 的重建」近似旧行为：直接清空列表 + 重建，不恢复选中
  const p = await setup();
  await p.select(0);
  p.type("旧行为下这句话会留在框里，但选中会没");
  const doc = p.doc;
  // 模拟旧 loadPacks 的最后一步：列表重建后直接 updateStatus('就绪')
  doc.getElementById("packList").textContent = "";
  doc.getElementById("status").textContent = "状态: 就绪";
  const s = p.state();
  assert.equal(s.checked, null, "这是「旧行为」应有的样子");
  assert.equal(
    s.panelHidden === false && s.checked === null,
    true,
    "旧行为确实会造出「面板开着却没选中」——如果这里为 false，说明尺子量不到这个形状",
  );
});
