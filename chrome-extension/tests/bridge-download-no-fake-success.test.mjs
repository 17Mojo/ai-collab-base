/**
 * H-08（2026-11-29）：downloadArtifact 不许在下载失败时回「假成功」。
 *
 * 修复前 downloadArtifact 在 backend API 下载失败后仍无条件返回
 * `{success:true, mode:'mock', file_path:'/tmp/<id>.mp3'}`——一个编出来的
 * 假路径 + 绿勾。本方法当前全仓无调用点（死方法），但这段回落一旦被未来
 * 接线复用就会复活「绿勾零产物」。修复后改为如实返回 success:false。
 *
 * 这份测试同时验证：① 失败时确实回 success:false 且带可读原因；
 * ② 不再出现 mode:'mock' / 假 file_path（静态守卫防回退）。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { NotebookLMPackExecutorBridge } from "../src/background/notebooklm-packexecutor-bridge.js";

const SRC = fileURLToPath(
  new URL("../src/background/notebooklm-packexecutor-bridge.js", import.meta.url),
);

/** 把 fetch 换成「后端不可达」桩：任何请求都抛错。 */
function stubFetchFailure() {
  const original = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error("connect ECONNREFUSED（模拟后端不可达）");
  };
  return () => {
    globalThis.fetch = original;
  };
}

test("H-08-a 下载失败时 downloadArtifact 回 success:false，不再假成功", async () => {
  const restore = stubFetchFailure();
  try {
    const bridge = new NotebookLMPackExecutorBridge({
      notebooklmConfig: { notebookId: "nb1", fallbackToMock: true },
    });
    const result = await bridge.downloadArtifact("art-123", null);
    assert.equal(result.success, false, "下载失败必须回 success:false，不能假成功");
    assert.notEqual(result.mode, "mock", "不许再用 mode:'mock' 冒充成功");
    assert.equal(result.mode, "unavailable");
    assert.ok(result.error && /下载失败|未返回/.test(result.error), "必须带可读失败原因");
    assert.equal(result.file_path, undefined, "不许编造 /tmp 假路径");
  } finally {
    restore();
  }
});

test("H-08-b 源码里 downloadArtifact 不再有 mock 假成功回落（静态守卫）", () => {
  const src = readFileSync(SRC, "utf-8");
  const i = src.indexOf("async downloadArtifact(");
  assert.ok(i >= 0, "必须能定位 downloadArtifact 方法");
  // 取方法体：从方法名到下一个方法定义（async xxx( 或 结束）
  const rest = src.slice(i);
  const end = rest.indexOf("\n  async ", 1);
  const rawBody = end === -1 ? rest : rest.slice(0, end);
  // 关键：注释里会出现「此前是 mode:'mock'」这类历史说明，扫描前必须剥掉注释，
  // 否则守卫会把「解释旧行为的注释」误判成「还有假成功代码」（第一版就踩了）。
  const body = rawBody
    .replace(/\/\*[\s\S]*?\*\//g, "") // 块注释
    .replace(/\/\/[^\n]*/g, ""); // 行注释
  assert.ok(
    !/mode:\s*['"]mock['"]/.test(body),
    "downloadArtifact 方法体内不许再出现 mode:'mock' 假成功（注释不算）",
  );
  assert.ok(
    !/\/tmp\/\$\{artifactId\}/.test(body),
    "downloadArtifact 方法体内不许再编造 /tmp 假路径",
  );
  assert.ok(/success:\s*false/.test(body), "downloadArtifact 失败必须回 success:false");
});
