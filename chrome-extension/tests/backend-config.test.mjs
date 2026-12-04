/**
 * 后端地址唯一事实源的守护（2026-12-05，8000 端口冲突引出）
 *
 * ## 缺陷形状
 *
 * 8000 端口被 ComfyUI 占着时，风格编辑器拿到 404，界面只说
 * 「后端暂时不可用」，用户既不知道是端口冲突，也不知道地址写在哪。
 * 翻代码发现 `http://127.0.0.1:8000` 散在 5 处代码 + manifest 权限 +
 * 用户可见文案里 —— 换端口要改 8 处，漏一处就变成「有的页面能用、
 * 有的不能」，而且症状是 404 这种最容易被误读的形态。
 *
 * ## 现在守什么
 *
 *   1. 配置文件是唯一写入 `http://127.0.0.1:<port>` 字面量的源码；
 *   2. manifest 的 host_permissions 必须声明配置里的同一 origin —— Chrome
 *      不支持运行时扩权，漏这条 fetch 会被权限层直接拦，症状也是失败；
 *   3. 消费者都从 globalThis 读，不自己写地址；
 *   4. 三个用到后端的 HTML 都必须先加载配置再加载业务脚本；
 *   5. 两个直接 eval 业务脚本的 harness 也要加载配置（否则测试测的是
 *      生产里不存在的状态）。
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { URL } from "node:url";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

const CONFIG = read("public/backend-config.js");
const MANIFEST = JSON.parse(read("manifest.json"));

/** 从配置文件里提取它安装的 BASE_URL —— 不复制常量，直接读源码。 */
function configuredOrigin() {
  const m = /const\s+BASE_URL\s*=\s*["']([^"']+)["']/.exec(CONFIG);
  assert.ok(m, "backend-config.js 找不到 const BASE_URL = '...' —— 改写法就同步改这里");
  const url = new URL(m[1]);
  assert.equal(url.hostname, "127.0.0.1", "本地后端必须绑 127.0.0.1，不要绑 localhost 或 0.0.0.0");
  assert.ok(url.port, "端口必须显式写出来，靠默认端口会跟 80/443 撞");
  return m[1];
}

test("端口已从 8000 换成 18080，且配置里只有一处地址字面量", () => {
  const origin = configuredOrigin();
  assert.equal(origin, "http://127.0.0.1:18080");
  assert.equal(
    (CONFIG.match(/127\.0\.0\.1:\d+/g) || []).length,
    1,
    "backend-config.js 里只能有一处地址字面量（注释里的历史说明不算代码，但别再加第二处）",
  );
});

test("manifest 的 host_permissions 必须声明配置的同一 origin", () => {
  const origin = configuredOrigin();
  assert.ok(
    MANIFEST.host_permissions.includes(`${origin}/*`),
    `manifest 缺 ${origin}/* —— Chrome 不支持运行时扩权，漏了 fetch 会被权限层拦掉`,
  );
  assert.ok(
    !MANIFEST.host_permissions.some((p) => /^http:\/\/127\.0\.0\.1:8000\//.test(p)),
    "manifest 还留着旧的 8000 权限",
  );
});

test("manifest 的 host_permissions 只有一条本地后端 origin", () => {
  const locals = MANIFEST.host_permissions.filter((p) => /^http:\/\/127\.0\.0\.1:/.test(p));
  assert.equal(locals.length, 1, `本地后端权限应恰好一条，实际：${locals.join(", ")}`);
});

test("消费者都从 globalThis 读地址，不再自己写 http://127.0.0.1:<port>", () => {
  const consumers = [
    "public/style-editor.js",
    "public/popup.js",
    "public/advanced-cards.js",
    "src/background/multi-platform-backend-client.js",
    "src/background/notebooklm-packexecutor-bridge.js",
    "public/style-editor.html", // 用户可见文案
  ];
  for (const p of consumers) {
    const src = read(p);
    assert.doesNotMatch(
      src,
      /http:\/\/127\.0\.0\.1:\d+/,
      `${p} 还有写死的本地地址 —— 必须从 globalThis.AI_COLLAB_BACKEND_BASE 派生`,
    );
  }
  for (const p of consumers.filter((x) => x.endsWith(".js"))) {
    const src = read(p);
    assert.match(
      src,
      /AI_COLLAB_BACKEND_BASE/,
      `${p} 没读 globalThis.AI_COLLAB_BACKEND_BASE —— 配置接上了但没人用`,
    );
  }
});

test("src 侧消费者必须 import 同一份配置文件", () => {
  for (const p of [
    "src/background/multi-platform-backend-client.js",
    "src/background/notebooklm-packexecutor-bridge.js",
  ]) {
    assert.match(
      read(p),
      /import\s+["']\.\.\/\.\.\/public\/backend-config\.js["']/,
      `${p} 没 import 配置文件 —— 在 background 里 globalThis 上不会有这个量`,
    );
  }
});

test("三个用到后端的页面：配置 script 必须排在业务脚本之前", () => {
  const cases = [
    ["public/popup.html", "popup.js"],
    ["public/settings.html", "advanced-cards.js"],
    ["public/style-editor.html", "style-editor.js"],
  ];
  for (const [htmlFile, bizScript] of cases) {
    const html = read(htmlFile);
    const cfg = html.indexOf('src="backend-config.js"');
    const biz = html.indexOf(`src="${bizScript}"`);
    assert.ok(cfg > -1, `${htmlFile} 没有加载 backend-config.js`);
    assert.ok(biz > -1, `${htmlFile} 没有加载 ${bizScript}`);
    assert.ok(cfg < biz, `${htmlFile} 里 backend-config.js 必须排在 ${bizScript} 之前`);
  }
});

test("两个直接 eval 业务脚本的 harness 也加载了配置", () => {
  const styleHarness = read("tests/helpers/style-editor-harness.mjs");
  assert.ok(styleHarness.includes('"backend-config.js"'), "style harness 没加载配置");

  const cardsTest = read("tests/advanced-cards.test.mjs");
  assert.match(cardsTest, /BACKEND_CONFIG_SRC/, "advanced-cards harness 没加载配置");
});
