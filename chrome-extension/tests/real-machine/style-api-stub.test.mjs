import { test } from "node:test";
import assert from "node:assert/strict";

import { API_STUB_BASE, STYLE_FIXTURE, stubStyleApi } from "./style-api-stub.mjs";

/**
 * 用一个**假 page** 抓住 `stubStyleApi` 注册的 handler，再用假 route 调它。
 *
 * 为什么要单测一个"测试用的桩"：桩退化成固定响应时，症状不是它自己红，
 * 而是 `walkthrough-ui-acceptance.mjs` 的 Y4 在 `locator().click()` 上等 30 秒
 * 然后整轮崩掉（2026-11-25 实测）。那种红离病根隔了三层，没人会顺着查回来。
 */
async function makeStub(styles) {
  let handler = null;
  const fakePage = {
    route: async (_pattern, fn) => {
      handler = fn;
    },
  };
  await stubStyleApi(fakePage, styles);
  assert.ok(handler, "stubStyleApi 没有注册任何 route handler");

  /** 发一个请求，返回 {status, body} */
  return async function request(path, method = "GET", body = null) {
    let captured = null;
    const route = {
      // 注意：Playwright 的 Request 上 url/method/postData 都是**方法**，
      // 假对象也必须是方法 —— 写成属性会让桩里 `req.url()` 抛 TypeError，
      // 而那会被误读成「桩坏了」而不是「测试替身写错了」。
      request: () => ({
        url: () => `${API_STUB_BASE}${path}`,
        method: () => method,
        postData: () => (body == null ? null : JSON.stringify(body)),
      }),
      fulfill: async (resp) => {
        captured = resp;
      },
    };
    await handler(route);
    assert.ok(captured, `${method} ${path} 没有 fulfill —— handler 静默吞了请求`);
    return { status: captured.status, json: JSON.parse(captured.body) };
  };
}

test("GET 列表返回 fixture（两张卡，预设与自定义各一）", async () => {
  const req = await makeStub();
  const { status, json } = await req("/api/soul/styles");
  assert.equal(status, 200);
  assert.equal(json.styles.length, STYLE_FIXTURE.length);
  assert.ok(json.styles.some((s) => s.is_preset), "缺预设卡 —— Y2 找不到可点的只读态");
  assert.ok(json.styles.some((s) => !s.is_preset), "缺自定义卡 —— 删除/改名路径没有对象");
});

test("★ 读写自洽：POST 建了之后，GET 必须看得到", async () => {
  const req = await makeStub();
  const created = { name: "temp-1", display_name: "临时", prefix: "p", suffix: "s" };
  const post = await req("/api/soul/styles", "POST", created);
  assert.equal(post.status, 200);

  const { json } = await req("/api/soul/styles");
  assert.equal(json.styles.length, STYLE_FIXTURE.length + 1);
  assert.ok(
    json.styles.some((s) => s.name === "temp-1"),
    "POST 之后 GET 看不到新卡 —— 桩退化成固定响应了（Y4 会挂 30s 超时）",
  );
});

test("POST 缺 name 要 400（让「前端有没有处理失败」变成可测的）", async () => {
  const req = await makeStub();
  const { status } = await req("/api/soul/styles", "POST", { display_name: "无名" });
  assert.equal(status, 400);
});

test("PUT 改名后，旧名字消失、新名字在（Y5 的判据）", async () => {
  const req = await makeStub();
  await req("/api/soul/styles/warm", "PUT", { name: "warm-2", display_name: "温和2" });
  const { json } = await req("/api/soul/styles");
  assert.ok(json.styles.some((s) => s.name === "warm-2"));
  assert.ok(!json.styles.some((s) => s.name === "warm"));
});

test("DELETE 自定义风格后，列表里不再有它（Y8 的判据）", async () => {
  const req = await makeStub();
  await req("/api/soul/styles/warm", "DELETE");
  const { json } = await req("/api/soul/styles");
  assert.ok(!json.styles.some((s) => s.name === "warm"));
});

test("DELETE 预设风格必须 400 —— 桩不许比真后端宽松", async () => {
  const req = await makeStub();
  const { status, json } = await req("/api/soul/styles/concise", "DELETE");
  assert.equal(status, 400);
  assert.match(json.detail, /预设/);
  // 而且真的没删掉
  const after = await req("/api/soul/styles");
  assert.ok(after.json.styles.some((s) => s.name === "concise"));
});

test("桩没实现的路径要 404，不许静默成功", async () => {
  const req = await makeStub();
  const { status } = await req("/api/soul/other", "GET");
  assert.equal(status, 404);
});

test("API_STUB_BASE 必须与 public/style-editor.js 的 API_BASE 一致", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(
    new URL("../../public/style-editor.js", import.meta.url),
    "utf8",
  );
  const cfg = readFileSync(new URL("../../public/backend-config.js", import.meta.url), "utf8");
  const origin = /const\s+BASE_URL\s*=\s*['"]([^'"]+)['"]/.exec(cfg)?.[1];
  assert.ok(origin, "backend-config.js 里找不到 BASE_URL —— 桩无法派生地址");
  assert.match(src, /const API_BASE\s*=\s*globalThis\.AI_COLLAB_BACKEND_BASE/,
    "style-editor.js 必须从全局配置读地址，不再自带字面量");
  assert.equal(
    origin,
    API_STUB_BASE,
    "桩的地址与页面不一致 ⇒ 桩装上了也拦不到请求（页面仍显示「无法连接后端服务」）",
  );
});

test("★ 四个碰 style-editor 的运行时脚本都必须装桩（否则又是空态假绿）", async () => {
  const { readFileSync } = await import("node:fs");
  const scripts = [
    "ui-geometry.mjs",
    "ax-tree-audit.mjs",
    "axe-audit.mjs",
    "walkthrough-ui-acceptance.mjs",
  ];
  const missing = [];
  for (const f of scripts) {
    const src = readFileSync(new URL(`./${f}`, import.meta.url), "utf8");
    // 只有"碰了 style-editor"的脚本才需要桩 —— 将来若某脚本不再打开它，
    // 这条会自动放过，不会变成一条逼人保留无用 import 的规矩。
    if (!src.includes("style-editor")) continue;
    const imported = /from\s+["']\.\/style-api-stub\.mjs["']/.test(src);
    const called = /await\s+stubStyleApi\(/.test(src);
    if (!imported || !called) {
      missing.push(`${f}（import=${imported} 调用=${called}）`);
    }
  }
  assert.deepEqual(
    missing,
    [],
    "这些脚本会打开 style-editor 却没装桩：\n" +
      missing.map((m) => `  - ${m}`).join("\n") +
      "\n后果分三种，都难查：geometry 抛「没有 .style-card」、acceptance 等 30s 超时、" +
      "ax/axe 静默只审计空态（最坏——报告上写着通过）。",
  );
});
