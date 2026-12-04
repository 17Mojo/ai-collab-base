/**
 * 注入回归：Pack / 风格内容必须当**文本**渲染，不许被当 HTML 解析（N122）
 *
 * ## 为什么单独立一个文件
 *
 * 这不是「样式问题」，是执行面问题。Pack 内容来自用户**导入的 JSON**
 * （`IMPORT_PACKS` 只校验 `pack_id` 存在性，不做 schema 校验），风格内容来自后端。
 * 两者都不是本扩展能信任的输入。它们此前被直接拼进 `innerHTML` 的模板字符串里，
 * 于是 `"><img src=x onerror=...>` 会被当 HTML 解析 —— 而这段脚本跑在
 * **扩展页面上下文**里，能读写 `chrome.storage`（Pack 列表、会话设置）与 `chrome.runtime`。
 *
 * 同一类缺陷在这个仓库里出现过四次：
 *   1. N2 — popup 的输入面板（字段名拼进 innerHTML）
 *   2. N98 — pack-editor 的 Pack 卡片（名称/描述拼进 innerHTML）
 *   3. N122a — pack-editor 的**步骤区与分支区**（本次修，13 处）
 *   4. N122b — style-editor 的**风格卡片**（本次修，3 处）
 * 前两次修完之后都没做「同一类还有没有别处」的排查，所以后两次又活了很久。
 * 这组测试的作用就是把「同类还有没有别处」变成机器可查：**任何一处漏掉，
 * 都会在这里造出一个 `img` 元素**。
 *
 * ## 断言为什么是三条
 *
 * - 没有 `img` 元素 ⇒ 标签没被解析；
 * - `window.__pwned` 未定义 ⇒ `onerror` 没机会执行；
 * - 输入框的 `value` **原样等于**注入串 ⇒ 没有被吞掉、也没有被二次转义成 `&amp;lt;`。
 *   第三条是防止「为了安全把内容弄坏」——转义过头的实现会让用户看到一串实体。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { JSDOM } from "jsdom";

const EXT_ROOT = fileURLToPath(new URL("../", import.meta.url));
const PUBLIC = join(EXT_ROOT, "public");

/** 一个「怎么念都该是文本」的注入串：引号会提前闭合 value="" 属性。 */
const PAYLOAD = '"><img src=x onerror="window.__pwned=1">';

/**
 * 在 jsdom 里跑起**生产** pack-editor，并打开指定 Pack 的编辑器。
 *
 * 注意 `runScripts: "dangerously"`：生产脚本是经典脚本（`<script src="pack-editor.js">`），
 * 必须在窗口自己的 realm 里跑才能拿到同一份 `window` / `document`。
 */
async function openPackInEditor(pack) {
  const html = readFileSync(join(PUBLIC, "pack-editor.html"), "utf-8");
  const dom = new JSDOM(html, {
    url: "chrome-extension://fake/pack-editor.html",
    runScripts: "dangerously",
  });
  const { window } = dom;

  window.chrome = {
    runtime: {
      sendMessage: async (msg) => {
        if (msg.type === "GET_ALL_PACKS") return { packs: [pack] };
        if (msg.type === "REFRESH_PACKS") return { success: true };
        return {};
      },
      getURL: (p) => `chrome-extension://fake/${p}`,
    },
    storage: { local: { get: async () => ({}), set: async () => {} } },
  };

  const scriptEl = window.document.createElement("script");
  scriptEl.textContent = readFileSync(join(PUBLIC, "pack-editor.js"), "utf-8");
  window.document.body.appendChild(scriptEl);

  // 等 loadPacks() 落完（它是 async）
  await new Promise((r) => setTimeout(r, 120));

  const edit = window.document.querySelector(".edit-btn");
  assert.ok(edit, "没能渲染出 Pack 卡片的「编辑」按钮 —— 测试前提不成立");
  edit.click();
  await new Promise((r) => setTimeout(r, 120));

  return window;
}

/** 收集「注入是否真的发生了」的三条判据。 */
function inspect(window, container) {
  const root = container ? window.document.querySelector(container) : window.document.body;
  return {
    imgs: root.querySelectorAll("img").length,
    pwned: window.__pwned,
    html: root.innerHTML.length,
  };
}

test("★ N122：步骤 ID / 名称 / 输出字段里的 HTML 只当文本，不进 DOM", async () => {
  const pack = {
    metadata: { pack_id: "evil-pack", pack_name: "正常名称", description: "正常描述" },
    workflow: {
      steps: [
        {
          id: PAYLOAD,
          name: PAYLOAD,
          type: "analysis",
          output_field: PAYLOAD,
          branches: [],
        },
      ],
    },
  };

  const window = await openPackInEditor(pack);
  const st = inspect(window, "#stepsList");

  assert.equal(st.imgs, 0, "步骤区出现了 img 元素：Pack 内容被当 HTML 解析了");
  assert.equal(st.pwned, undefined, "onerror 被执行了：注入串进入了扩展页面上下文");

  // 内容要「看得见、但只是字」—— 转义过头会变成 &amp;quot; 之类，用户看到乱码
  const idInput = window.document.querySelector(".step-id-input");
  assert.equal(idInput.value, PAYLOAD, "输入框的值必须原样等于原始字符串（既不解析也不吞掉）");
  const nameEl = window.document.querySelector(".step-name");
  assert.equal(nameEl.textContent, PAYLOAD, "步骤名应以纯文本呈现原始字符串");
});

test("★ N122：分支匹配值 / 正则 pattern 里的 HTML 同样只当文本", async () => {
  const pack = {
    metadata: { pack_id: "evil-pack-2", pack_name: "分支注入", description: "x" },
    workflow: {
      steps: [
        {
          id: "s1",
          name: "第一步",
          type: "analysis",
          branches: [
            { condition_type: "contains", condition_value: PAYLOAD, negate: false },
          ],
        },
        {
          id: "s2",
          name: "第二步",
          type: "analysis",
          branches: [
            {
              condition_type: "regex_match",
              regex_config: { pattern: PAYLOAD, flags: PAYLOAD },
              negate: false,
            },
          ],
        },
      ],
    },
  };

  const window = await openPackInEditor(pack);
  const st = inspect(window, "#stepsList");

  assert.equal(st.imgs, 0, "分支区出现了 img 元素：condition_value / pattern 被当 HTML 解析了");
  assert.equal(st.pwned, undefined, "onerror 被执行了（分支区）");

  const valueInput = window.document.querySelector(".condition-value-input");
  assert.equal(valueInput.value, PAYLOAD, "匹配值必须原样保留");
  const patternInput = window.document.querySelector(".regex-pattern");
  assert.equal(patternInput.value, PAYLOAD, "正则 pattern 必须原样保留");
});

test("★ N122：转义不能把正常内容弄坏（正向对照）", async () => {
  const pack = {
    metadata: { pack_id: "normal-pack", pack_name: "正常 Pack", description: "正常描述" },
    workflow: {
      steps: [
        {
          id: "analyze",
          name: "分析原文 → 提取要点",
          type: "analysis",
          output_field: "summary",
          branches: [{ condition_type: "contains", condition_value: "完成", negate: false }],
        },
      ],
    },
  };

  const window = await openPackInEditor(pack);
  const st = inspect(window, "#stepsList");
  assert.equal(st.imgs, 0, "正常内容不该产生 img（这条是对照，不是注入）");
  assert.equal(
    window.document.querySelector(".step-name").textContent,
    "分析原文 → 提取要点",
    "正常中文/箭头必须原样显示：转义只该处理 `& < > \" '` 五个字符",
  );
  assert.equal(window.document.querySelector(".condition-value-input").value, "完成");
});

test("★ N122：风格卡片的名称/基调/前缀后缀里的 HTML 只当文本", async () => {
  const html = readFileSync(join(PUBLIC, "style-editor.html"), "utf-8");
  const dom = new JSDOM(html, {
    url: "chrome-extension://fake/style-editor.html",
    runScripts: "dangerously",
  });
  const { window } = dom;

  window.chrome = {
    runtime: { sendMessage: async () => ({}), getURL: (p) => `chrome-extension://fake/${p}` },
    storage: { local: { get: async () => ({}), set: async () => {} } },
  };
  // 后端返回一个「名字是注入串」的风格
  window.fetch = async () => ({
    ok: true,
    json: async () => ({
      styles: [
        {
          name: "evil",
          display_name: PAYLOAD,
          tone: PAYLOAD,
          prefix: PAYLOAD,
          suffix: PAYLOAD,
          is_preset: false,
        },
      ],
    }),
  });

  const scriptEl = window.document.createElement("script");
  // 生产里 style-editor.html 先加载配置；测试也必须同序，否则 API_BASE 是 undefined。
  const cfgEl = window.document.createElement("script");
  cfgEl.textContent = readFileSync(join(PUBLIC, "backend-config.js"), "utf-8");
  window.document.body.appendChild(cfgEl);
  scriptEl.textContent = readFileSync(join(PUBLIC, "style-editor.js"), "utf-8");
  window.document.body.appendChild(scriptEl);

  await new Promise((r) => setTimeout(r, 150));

  const grid = window.document.getElementById("stylesGrid");
  assert.ok(grid.querySelector(".style-card"), "风格卡片没渲染出来 —— 测试前提不成立");
  assert.equal(grid.querySelectorAll("img").length, 0, "风格卡片出现了 img 元素：后端内容被当 HTML 解析");
  assert.equal(window.__pwned, undefined, "onerror 被执行了（风格卡片）");
  assert.equal(
    grid.querySelector(".style-name").textContent,
    PAYLOAD,
    "风格名应以纯文本呈现原始字符串",
  );
});
