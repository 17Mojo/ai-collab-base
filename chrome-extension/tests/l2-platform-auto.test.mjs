/**
 * `l2-platform-auto.mjs` 的**登录等待逻辑**守护
 *
 * ## 它挡的是什么
 *
 * ⚠️ 2026-11-21 实测（yiyan）：站点会**跳转**
 *   （`yiyan.baidu.com` → `wenxin.baidu.com`）
 *   ⇒ 第 1 轮采样时输入框还没渲染 ⇒ 判「未登录」；
 *   而凭据判据说 `present`（凭据在且是真凭据）
 *   ⇒ 原逻辑**立刻 break** ⇒ 报「登录未完成」⇒ **假失败**。
 *
 *   实测：同一时刻用探针等 8 秒再看 ⇒ `loggedIn: true`（输入框可见 + 有账号信号）
 *   ⇒ **页面只是还没加载完**，不是「没戏」。
 *
 * ⇒ `PRESENT` 必须**给页面加载宽限几轮**，超过宽限期仍未就绪才收场。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("./real-machine/l2-platform-auto.mjs", import.meta.url));

test("★ `PRESENT` 必须给页面加载**宽限几轮**（不能立刻收场）", () => {
  const src = readFileSync(SRC, "utf-8");
  assert.ok(
    /PRESENT_GRACE_ROUNDS/.test(src),
    "必须有宽限轮数常量",
  );
  assert.ok(
    /presentGraceRounds/.test(src),
    "必须记录已宽限的轮数",
  );
  // 关键：PRESENT 分支里必须**先**判宽限，**后**才 break
  const presentIdx = src.indexOf("CREDENTIAL_DISPOSITION.PRESENT");
  assert.ok(presentIdx > 0, "找不到 PRESENT 分支");
  const branch = src.slice(presentIdx, presentIdx + 900);
  assert.ok(
    branch.indexOf("presentGraceRounds") < branch.indexOf("break"),
    "PRESENT 分支里**必须先判宽限再 break** —— 否则页面还在跳转就被判「没戏」",
  );
});

test("★ 宽限期耗尽后仍要**说清**是提前结束（不是等满）", () => {
  const src = readFileSync(SRC, "utf-8");
  assert.ok(
    /宽限.*轮后仍未就绪/.test(src),
    "必须打印「宽限 N 轮后仍未就绪」⇒ 人才知道这不是等满 LOGIN_WAIT 的结果",
  );
});

test("★ `GUEST_COVERED` 仍然**立刻**结束（游客版等扫码没用）", () => {
  const src = readFileSync(SRC, "utf-8");
  const gIdx = src.indexOf("CREDENTIAL_DISPOSITION.GUEST_COVERED");
  assert.ok(gIdx > 0, "找不到 GUEST_COVERED 分支");
  const branch = src.slice(gIdx, gIdx + 400);
  assert.ok(
    branch.includes("break"),
    "游客版必须立刻结束 —— 人扫码换不回被覆盖的 token",
  );
});

test("★ `ABSENT` 必须**继续等**（该等人扫码）", () => {
  const src = readFileSync(SRC, "utf-8");
  // ABSENT 不该出现在提前 break 的条件里
  const breakIdx = src.indexOf("break;");
  const around = src.slice(Math.max(0, breakIdx - 600), breakIdx);
  assert.ok(
    !/CREDENTIAL_DISPOSITION\.ABSENT/.test(around),
    "ABSENT 不该触发提前结束 —— 凭据不在正是「等人扫码」的信号",
  );
});
