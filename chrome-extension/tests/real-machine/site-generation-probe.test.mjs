/**
 * 守护：站点生成探针的**选择器不许与 adapter 漂移**，判据不许退化成「没红就是好」
 *
 * ## 为什么这两件事要分开守
 *
 * 1. **选择器抄了一份**。`site-generation-probe.mjs` 不能 import adapter
 *    （adapter 依赖 `window`），只能把三个选择器镜像一份。镜像就会漂移：
 *    adapter 改了选择器，探针还在用旧的 ⇒ 探针报「找不到输入框」，
 *    人会读成「站点改版了」，而真相是探针过期。所以这里直接比对
 *    `src/platforms/<id>-adapter.js` 的源码。
 *
 * 2. **判据是纯函数**。`classify()` 决定「这站是挂了还是好了」，写错了
 *    比没有探针更糟——它会给出一个看起来很确定的错结论。所以六个分支
 *    逐个钉住，包括两条最容易被写错的：
 *      - 「消息数没增加」不能算「站点挂住」（那是没提交，两回事）；
 *      - 「一直在出字但没收敛」不能算失败（出字本身就是可用的证据）。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { classify, PROBE_SELECTORS } from "./site-generation-probe.mjs";
import { PLATFORMS } from "../platforms.mjs";

const REPO = fileURLToPath(new URL("../../", import.meta.url));

/**
 * 取出 adapter 源码里 `SELECTORS.<key>: [ ... ]` 的数组字面量内容。
 *
 * 为什么要写扫描器而不是一个正则：选择器**自己就带方括号**
 * （`textarea[data-slot="textarea"]`），任何 `\[([\s\S]*?)\]` 都会在
 * 内层 `]` 处提前收尾。第一版就是这么错的，报出来的是
 * 「adapter 已是 "textarea"」—— 一条指向不存在问题的假红。
 * 假红比不测更糟：它会让人去改根本没坏的代码。
 *
 * 扫描器按「跳过引号内字符 + 计方括号深度」找配对的 `]`，与选择器长什么样无关。
 */
function arrayLiteralAfter(src, key) {
  const m = src.match(new RegExp(`${key}:\\s*\\[`));
  if (!m) return null;
  let i = m.index + m[0].length;
  const start = i;
  let depth = 1;
  let quote = null;
  for (; i < src.length; i += 1) {
    const ch = src[i];
    if (quote) {
      if (ch === "\\") i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) return src.slice(start, i);
    }
  }
  return null;
}

/** 数组字面量里的第一个选择器（引号须同种闭合，反向引用 \1）。 */
function firstSelectorOf(src, key) {
  const literal = arrayLiteralAfter(src, key);
  if (literal === null) return null;
  // ★ 先剥注释（N250）。adapter 会在数组里写注释说明**为什么**换掉某个选择器，
  //   注释里引一段旧选择器是很自然的写法 —— 不剥的话，那段引号会被当成
  //   「第一个选择器」，报出一条指向不存在问题的假红（假红比不测更糟：
  //   它会让人去改根本没坏的代码）。
  //   只剥行首的 `//`（`^\s*//`），避免误伤选择器里的 `https://` 这种内容。
  const code = literal
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|\n)[ \t]*\/\/[^\n]*/g, "$1");
  const first = code.match(/(["'`])((?:(?!\1).)+)\1/);
  return first ? first[2] : null;
}

test("探针选择器与 stepfun adapter 源码一致（漂移即红）", () => {
  const src = readFileSync(resolve(REPO, "src/platforms/stepfun-adapter.js"), "utf8");
  const probe = PROBE_SELECTORS.stepfun;

  for (const key of ["chatInput", "sendButton", "messageList"]) {
    const adapterFirst = firstSelectorOf(src, key);
    assert.ok(adapterFirst, `adapter 里找不到 ${key}，测试本身失效了`);
    assert.equal(
      probe[key][0],
      adapterFirst,
      `探针的 ${key} 首选项是 "${probe[key][0]}"，adapter 已是 "${adapterFirst}" —— ` +
        `改 adapter 时记得同步探针，否则探针会误报「站点改版」`,
    );
  }
});

test("每条探针配置都对应一个已登记平台，且首项选择器非空", () => {
  const ids = new Set(PLATFORMS.map((p) => p.id));
  for (const [id, cfg] of Object.entries(PROBE_SELECTORS)) {
    assert.ok(ids.has(id), `探针配置了未登记平台 ${id}`);
    for (const key of ["chatInput", "sendButton", "messageList"]) {
      assert.ok(Array.isArray(cfg[key]) && cfg[key].length > 0, `${id}.${key} 为空`);
    }
    assert.match(cfg.url, /^https:\/\//, `${id}.url 必须是 https`);
  }
});

test("未登录 ⇒ 退出码 2（无法判定），不许当成故障也不许当成好", () => {
  const r = classify({
    loggedIn: false,
    composerFound: true,
    submitted: false,
    messagesBefore: 0,
    messagesAfter: 0,
    maxGrowth: 0,
    settled: true,
  });
  assert.equal(r.code, "logged_out");
  assert.equal(r.exit, 2);
  assert.equal(r.ok, false);
});

test("找不到输入框 ⇒ 退出码 2，提示先看 DOM 结构而不是改 adapter", () => {
  const r = classify({
    loggedIn: true,
    composerFound: false,
    submitted: false,
    messagesBefore: 2,
    messagesAfter: 2,
    maxGrowth: 0,
    settled: true,
  });
  assert.equal(r.code, "no_composer");
  assert.equal(r.exit, 2);
  assert.match(r.hint, /dom-shape-probe/);
});

test("消息数没增加 ⇒ 是「没提交」，不是「站点挂住」", () => {
  const r = classify({
    loggedIn: true,
    composerFound: true,
    submitted: false,
    messagesBefore: 2,
    messagesAfter: 2,
    maxGrowth: 0,
    settled: true,
  });
  assert.equal(r.code, "not_submitted");
  assert.equal(r.exit, 1);
  assert.doesNotMatch(r.verdict, /挂住/);
});

test("用户消息出现但零出字 ⇒ stuck_no_text（N79 同型）", () => {
  const r = classify({
    loggedIn: true,
    composerFound: true,
    submitted: true,
    messagesBefore: 2,
    messagesAfter: 3,
    maxGrowth: 0,
    settled: true,
  });
  assert.equal(r.code, "stuck_no_text");
  assert.equal(r.exit, 1);
  assert.match(r.hint, /SITE_STUCK/);
});

test("出字但没等到收敛 ⇒ 仍算可用（出字本身就是证据）", () => {
  const r = classify({
    loggedIn: true,
    composerFound: true,
    submitted: true,
    messagesBefore: 2,
    messagesAfter: 3,
    maxGrowth: 40,
    settled: false,
  });
  assert.equal(r.code, "still_streaming");
  assert.equal(r.exit, 0);
  assert.equal(r.ok, true);
});

test("出字并收敛 ⇒ generation_ok，且提示解冻需逐站授权", () => {
  const r = classify({
    loggedIn: true,
    composerFound: true,
    submitted: true,
    messagesBefore: 2,
    messagesAfter: 3,
    maxGrowth: 120,
    settled: true,
  });
  assert.equal(r.code, "generation_ok");
  assert.equal(r.exit, 0);
  assert.match(r.hint, /授权/);
});

test("零出字一律非 ok，出字一律 ok —— 两个方向的边界都钉住", () => {
  const base = {
    loggedIn: true,
    composerFound: true,
    submitted: true,
    messagesBefore: 1,
    messagesAfter: 2,
    settled: true,
  };
  assert.equal(classify({ ...base, maxGrowth: 0 }).ok, false);
  assert.equal(classify({ ...base, maxGrowth: 1 }).ok, true);
});
