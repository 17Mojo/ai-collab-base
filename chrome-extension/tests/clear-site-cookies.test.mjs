/**
 * 「按域清 cookie」的**域匹配**判据
 *
 * ## 为什么这条判据必须精确
 *
 * 这个脚本的唯一风险就是**误清别的站的 cookie** ——
 * 那是 N71 说的「整罐重写」的病（清一次，所有站的登录态一起没）。
 *
 * ⇒ 匹配规则必须挡掉这两种"看起来像"的情况：
 * - `notchatglm.cn` —— 后缀相同但**不是同一个站**
 * - `chatglm.cn.evil.com` —— 前缀相同但**不是同一个站**
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { hostMatchesDomains, domainToPlatformId } from "./real-machine/clear-site-cookies.mjs";

test("★ 精确命中本域与它的子域", () => {
  assert.equal(hostMatchesDomains("chatglm.cn", ["chatglm.cn"]), true);
  assert.equal(hostMatchesDomains(".chatglm.cn", ["chatglm.cn"]), true);
  assert.equal(hostMatchesDomains("api.chatglm.cn", ["chatglm.cn"]), true);
});

test("★ 挡掉「后缀相同但不是同一个站」", () => {
  assert.equal(hostMatchesDomains("notchatglm.cn", ["chatglm.cn"]), false);
  assert.equal(hostMatchesDomains("fakechatglm.cn", ["chatglm.cn"]), false);
});

test("★ 挡掉「前缀相同但不是同一个站」", () => {
  assert.equal(hostMatchesDomains("chatglm.cn.evil.com", ["chatglm.cn"]), false);
});

test("★ 别的站的 cookie 一条都不该命中", () => {
  for (const h of [
    "www.kimi.com",
    ".longcat.chat",
    ".meituan.com",
    "chat.deepseek.com",
    ".baidu.com",
    ".tencent.com",
  ]) {
    assert.equal(hostMatchesDomains(h, ["chatglm.cn"]), false, `${h} 不该命中`);
  }
});

test("★ 支持多个域（一次清两个站）", () => {
  const doms = ["chatglm.cn", "kimi.com"];
  assert.equal(hostMatchesDomains("chatglm.cn", doms), true);
  assert.equal(hostMatchesDomains(".www.kimi.com", doms), true);
  assert.equal(hostMatchesDomains(".longcat.chat", doms), false);
});

// ─────────────────────────────────────────────────────────────────────
// 2 · 域名 → 平台 id 的映射
//
// ⚠️ 闸门只认**平台 id**（`chatglm`），不认**域名**（`chatglm.cn`）
// ⇒ 2026-11-21 实测踩到：传域名 ⇒ 被当成**冻结平台**
//   ⇒ 报「候选集含冻结平台 [chatglm.cn]」⇒ 整个脚本起不来。
// ─────────────────────────────────────────────────────────────────────

test("★ 域名能映射回平台 id", () => {
  assert.equal(domainToPlatformId("chatglm.cn"), "chatglm");
  assert.equal(domainToPlatformId(".chatglm.cn"), "chatglm");
  assert.equal(domainToPlatformId("www.kimi.com"), "kimi");
  assert.equal(domainToPlatformId("longcat.chat"), "longcat");
  assert.equal(domainToPlatformId("chat.deepseek.com"), "deepseek");
});

test("★ 映射不到的平台返回 null（不许瞎猜）", () => {
  assert.equal(domainToPlatformId("example.com"), null);
  assert.equal(domainToPlatformId(""), null);
  assert.equal(domainToPlatformId("chatglm.cn.evil.com"), null);
});
