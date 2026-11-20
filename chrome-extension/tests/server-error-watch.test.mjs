/**
 * 服务端错误码采集的契约（N72 ①）
 *
 * ## 为什么这些用例要紧
 *
 * 今天最贵的一课：**回执里没有"服务端说了什么"这个维度**。
 * kimi 服务端明确返回 `resource_exhausted`（HTTP 200 + 业务错误码），
 * 而我们的回执只写得出「Response timeout」⇒ 排查方向整个错位。
 *
 * 本文件要守住三件事：
 *   1. **HTTP 200 + 业务错误码也要能抓到** —— 只看状态码会漏掉今天这个坑；
 *   2. **没采到就说没采到** —— 绝不把「未采集」写成「服务端正常」；
 *   3. **不泄露内容** —— 只留错误码与 reason，不留响应体全文。
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { readFileSync } from "node:fs";
import { evidencePath } from "./helpers/evidence-path.mjs";

import {
  extractServerError,
  installServerErrorWatch,
  getLastServerError,
  getRecentServerErrors,
  resetServerErrorWatch,
} from "../src/content/server-error-watch.js";

/**
 * ★ 真实工件：kimi 服务端拒答时的响应体（2026-11-20 抓）
 *   evidence/kimi-server-reject-2026-11-20.json
 *
 * 用真实字节而不是手编 —— Connect 帧的长度头会因为多字节字符
 * （那个 U+FFFD 替换字符）而**对不上字节数**，手编的帧一定解析不出来。
 */
const REAL_KIMI_BODY = JSON.parse(
  readFileSync(evidencePath("kimi-server-reject-2026-11-20.json"), "utf8"),
).body;

// ─────────────────────────────────────────────────────────────────────
// 1 · 错误码抽取：几种真实见过的形态
// ─────────────────────────────────────────────────────────────────────

test("kimi 的真实形态：error.code + details[0].debug.reason", () => {
  const body = JSON.stringify({
    error: {
      code: "resource_exhausted",
      details: [
        {
          type: "common.error.v1.ErrorDetail",
          value: "xxx",
          debug: { reason: "REASON_SERVER_OVERLOADED_FOR_FREE_USER" },
        },
      ],
    },
  });
  const r = extractServerError(body);
  assert.equal(r.code, "resource_exhausted");
  assert.equal(r.reason, "REASON_SERVER_OVERLOADED_FOR_FREE_USER");
});

test("顶层 code 形态（百度风格）", () => {
  const body = JSON.stringify({ code: "unauthenticated", details: [{ debug: { reason: "Session expired" } }] });
  const r = extractServerError(body);
  assert.equal(r.code, "unauthenticated");
  assert.equal(r.reason, "Session expired");
});

test("裸字符串 error 形态", () => {
  const r = extractServerError(JSON.stringify({ error: "quota exceeded" }));
  assert.equal(r.code, null);
  assert.equal(r.reason, "quota exceeded");
});

test("code === '000' 是业务成功码，不算错误", () => {
  assert.equal(extractServerError(JSON.stringify({ code: "000", result: "ok" })), null);
});

test("没有 error 字段的正常响应不算错误", () => {
  assert.equal(extractServerError(JSON.stringify({ items: [], nextPageToken: "" })), null);
  assert.equal(extractServerError(JSON.stringify({ subscriptionBalance: { amountUsedRatio: 0.8 } })), null);
});

test("非 JSON（HTML 错误页）不硬解，返回 null", () => {
  assert.equal(extractServerError("<html><body>404 page not found</body></html>"), null);
  assert.equal(extractServerError(""), null);
  assert.equal(extractServerError(null), null);
});

// ─────────────────────────────────────────────────────────────────────
// 1b · Connect 协议（kimi 真实形态）：多帧拼接，HTTP 200 + 业务错误码
// ─────────────────────────────────────────────────────────────────────

test("kimi 的真实 Connect 响应（工件反验）：HTTP 200 + 多帧拼接也能抽出错误码", () => {
  const body = REAL_KIMI_BODY;
  const r = extractServerError(body);
  assert.ok(r, "必须能从 Connect 多帧体里抽出错误码");
  assert.equal(r.code, "resource_exhausted");
  assert.equal(r.reason, "REASON_SERVER_OVERLOADED_FOR_FREE_USER");
});

test("Connect 帧里的正常帧（heartbeat / done）不算错误", () => {
  const only = REAL_KIMI_BODY.split("\u0000").filter(Boolean).join("");
  // 只留 heartbeat 那部分
  const r = extractServerError('\u0000\u0000\u0000\u0000\u0010{"heartbeat":{}}');
  assert.equal(r, null, "heartbeat 帧不是错误");
});

test("localizedMessage.message 也能当 reason", () => {
  const body = JSON.stringify({
    error: { code: "x", details: [{ debug: { localizedMessage: { message: "会话已过期" } } }] },
  });
  assert.equal(extractServerError(body).reason, "会话已过期");
});

// ─────────────────────────────────────────────────────────────────────
// 2 · 装上之后能抓到 fetch 里的业务错误（HTTP 200）
// ─────────────────────────────────────────────────────────────────────

test("HTTP 200 + 业务错误码也要抓到（只看状态码会漏掉今天这个坑）", async () => {
  resetServerErrorWatch();
  const listeners = [];
  const fakeWindow = {
    fetch: async (url) => ({
      status: 200,
      clone() {
        return { text: async () => JSON.stringify({ error: { code: "resource_exhausted", details: [{ debug: { reason: "OVERLOADED" } }] } }) };
      },
    }),
    addEventListener: (t, fn) => listeners.push(fn),
    XMLHttpRequest: undefined,
  };

  assert.equal(installServerErrorWatch({ windowObj: fakeWindow }), true, "第一次装应为 true");
  assert.equal(installServerErrorWatch({ windowObj: fakeWindow }), false, "重复装应为 false（幂等）");

  await fakeWindow.fetch("/apiv2/kimi.gateway.chat.v1.ChatService/Chat");

  const last = getLastServerError();
  assert.ok(last, "必须抓到");
  assert.equal(last.code, "resource_exhausted");
  assert.equal(last.reason, "OVERLOADED");
  assert.equal(last.httpStatus, 200);
});

test("HTTP >= 400 即使没有业务码也要记（reason 标明是 HTTP 状态）", async () => {
  resetServerErrorWatch();
  const fakeWindow = {
    fetch: async () => ({
      status: 503,
      clone() {
        return { text: async () => "Service Unavailable" };
      },
    }),
    addEventListener: () => {},
  };
  installServerErrorWatch({ windowObj: fakeWindow });
  await fakeWindow.fetch("/apiv2/whatever");
  const last = getLastServerError();
  assert.equal(last.httpStatus, 503);
  assert.match(last.reason, /503/);
});

test("网络失败也要记（reason 写清失败原因）", async () => {
  resetServerErrorWatch();
  const fakeWindow = {
    fetch: async () => {
      throw new Error("Failed to fetch");
    },
    addEventListener: () => {},
  };
  installServerErrorWatch({ windowObj: fakeWindow });
  await assert.rejects(() => fakeWindow.fetch("/x"), /Failed to fetch/);
  const last = getLastServerError();
  assert.ok(last);
  assert.match(last.reason, /网络失败/);
});

// ─────────────────────────────────────────────────────────────────────
// 3 · 诚实性：没采到就说没采到
// ─────────────────────────────────────────────────────────────────────

test("没有错误时 getLastServerError() 返回 null（不是「服务端正常」）", () => {
  resetServerErrorWatch();
  assert.equal(getLastServerError(), null);
});

test("resetServerErrorWatch 清空后也是 null", async () => {
  resetServerErrorWatch();
  const fakeWindow = {
    fetch: async () => ({ status: 500, clone: () => ({ text: async () => "err" }) }),
    addEventListener: () => {},
  };
  installServerErrorWatch({ windowObj: fakeWindow });
  await fakeWindow.fetch("/x");
  assert.ok(getLastServerError());
  resetServerErrorWatch();
  assert.equal(getLastServerError(), null);
});

// ─────────────────────────────────────────────────────────────────────
// 4 · 不泄露内容
// ─────────────────────────────────────────────────────────────────────

test("记录里只有错误码/reason，不含响应体全文", async () => {
  resetServerErrorWatch();
  const secret = "用户的私密提示词内容-do-not-log";
  const fakeWindow = {
    fetch: async () => ({
      status: 400,
      clone: () => ({ text: async () => JSON.stringify({ error: { code: "bad", details: [{ debug: { reason: "invalid" } }] }, echo: secret }) }),
    }),
    addEventListener: () => {},
  };
  installServerErrorWatch({ windowObj: fakeWindow });
  await fakeWindow.fetch("/x");
  const dumped = JSON.stringify(getRecentServerErrors());
  assert.ok(!dumped.includes(secret), "响应体内容不许进记录");
});
