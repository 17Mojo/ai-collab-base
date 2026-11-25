/**
 * 次要面板默认收起（N175）
 *
 * 400×600 实测首屏：多平台 281px + Studio 254px = 535px，而 Pack 列表只有 176px。
 * 新人第一眼看到四个默认勾选的平台和一个灰按钮，**主路径「运行 Pack」还没出现**。
 *
 * 守两条：默认收起；开关时 `hidden` 与 `aria-expanded` 必须同步
 * （分叉过一次就够了 —— N111 的 `.selected` 与 `checked` 就是同一个坑）。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const EXT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HTML = readFileSync(join(EXT_ROOT, "public", "popup.html"), "utf-8");
const POPUP_JS = readFileSync(join(EXT_ROOT, "public", "popup.js"), "utf-8");

function boot() {
  const dom = new JSDOM(HTML, { url: "https://localhost/", runScripts: "outside-only" });
  const { window } = dom;
  window.chrome = {
    storage: { local: { get: async () => ({ packs: [] }) } },
    runtime: {
      lastError: null,
      sendMessage: async (msg) => (msg?.type === "GET_ALL_PACKS" ? { packs: [] } : { success: true }),
      getURL: (p) => `chrome-extension://fake-id/${p}`,
    },
    tabs: { query: async () => [{ id: 7 }], sendMessage: async () => ({ success: true }) },
  };
  window.eval(readFileSync(join(EXT_ROOT, "public", "pack-field-labels.js"), "utf-8"));
  window.eval(POPUP_JS);
  return window.document;
}

const PANELS = [
  ["multi-platform-toggle", "multi-platform-body"],
  ["studio-toggle", "studio-body"],
];

test("N175：两个次要面板默认收起（首屏留给 Pack 主路径）", () => {
  const doc = boot();
  for (const [toggleId, bodyId] of PANELS) {
    const toggle = doc.getElementById(toggleId);
    const body = doc.getElementById(bodyId);
    assert.ok(toggle, `少了折叠开关 ${toggleId}`);
    assert.ok(body, `少了面板内容容器 ${bodyId}`);
    assert.equal(body.hidden, true, `${bodyId} 必须默认 hidden —— 否则 400×600 首屏被它占满`);
    assert.equal(toggle.getAttribute("aria-expanded"), "false", `${toggleId} 的 aria-expanded 要与收起一致`);
    assert.equal(
      (toggle.querySelector(".section-toggle-mark")?.textContent || "").trim(),
      "展开",
      "收起态要显示可点的文字「展开」，不能只靠颜色或图标",
    );
  }
});

test("N175：点标题展开，hidden 与 aria-expanded 同步翻转，再点收回", () => {
  const doc = boot();
  for (const [toggleId, bodyId] of PANELS) {
    const toggle = doc.getElementById(toggleId);
    const body = doc.getElementById(bodyId);

    toggle.click();
    assert.equal(body.hidden, false, `${bodyId} 点一次后要展开`);
    assert.equal(toggle.getAttribute("aria-expanded"), "true", "展开时 aria-expanded 必须同步");
    assert.equal((toggle.querySelector(".section-toggle-mark")?.textContent || "").trim(), "收起");

    toggle.click();
    assert.equal(body.hidden, true, `${bodyId} 再点一次要收回`);
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
  }
});

test("N175：面板收起不影响内部控件的存在（不能靠删元素来做折叠）", () => {
  const doc = boot();
  assert.ok(doc.getElementById("execute-multi-platform-btn"), "多平台按钮必须还在 DOM 里");
  assert.ok(doc.getElementById("generate-studio-btn"), "Studio 按钮必须还在 DOM 里");
  assert.ok(
    doc.querySelectorAll("#multi-platform-options input[type=checkbox]").length > 0,
    "平台勾选项必须仍然渲染 —— 收起 ≠ 不初始化",
  );
});
