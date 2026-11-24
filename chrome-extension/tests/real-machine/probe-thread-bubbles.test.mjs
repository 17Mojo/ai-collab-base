/**
 * 探针的读数集合不许在改动中悄悄变少（N147）
 *
 * ## 它守什么
 *
 * `probe-thread-bubbles.mjs` 是从 gitignore 的 `.runtime/probe-yuanbao-thread.mjs` 重写搬进来的。
 * 搬家时**丢了两个读数**，而且没有任何东西会因此转红：
 *
 * | 丢掉的 | 它原本回答什么 | 丢了以后 |
 * |---|---|---|
 * | `composerText` | 输入框里还留着那句话吗 | 「没发出去」与「发了但没渲染」再也分不开 |
 * | 每条 hit 的 `cls` | 这条命中在哪个类名下 | 事后没法回看「这把尺子当时量的是对话区还是页面外壳」 |
 *
 * 第一条不是洁癖：N78 就是「消息数停在 0」被读成「没发出去」，真相是采样太早、
 * 输入框早就清空了。**分辨点只有输入框**。
 *
 * 第二条是 N145 的落点：那次是靠回看留存 `rawHits` 的 `class`（全是对话区类名）
 * 才证明旧结论成立的。尺子要能自证，就得留原件特征。
 *
 * ## 为什么是静态断言而不是行为测试
 *
 * 计数逻辑在 `page.evaluate()` 里，**必须自包含**（不能调外部 import 的函数），
 * 所以抽不出来做单测；而这个探针要开真实站点，进不了 `test:all`。
 * ⇒ 只能守「读数集合」与「外壳选择器不许放回已知坏写法」。
 * 这是**弱守护**：它保证字段还在，不保证字段算得对 —— 算得对由真机读数与截图对齐来保。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const SRC = readFileSync(new URL("./probe-thread-bubbles.mjs", import.meta.url), "utf8");

/** 取 `page.evaluate` 里 return 的那段对象源码（够用即可：截到 evaluate 的收尾）。 */
function evaluateReturnBlock(src) {
  const start = src.indexOf("const facts = await page.evaluate(");
  assert.notEqual(start, -1, "找不到 page.evaluate 段 —— 结构变了，先更新本测试");
  const end = src.indexOf("}, KEYWORD);", start);
  assert.notEqual(end, -1, "找不到 evaluate 的收尾 `}, KEYWORD);`");
  return src.slice(start, end);
}

test("★ 探针必须交出 composer 读数（「没发出去」vs「发了没渲染」的唯一分辨点）", () => {
  const block = evaluateReturnBlock(SRC);
  assert.match(block, /composer\s*:\s*\{/, "evaluate 的返回值里必须有 composer 对象");
  assert.match(block, /found\s*:\s*Boolean\(composer\)/, "composer.found 必须真的量到元素是否存在");
  assert.match(block, /text\s*:\s*composerText/, "composer.text 必须交出输入框文本");
  assert.match(
    SRC,
    /composerStillHasKeyword/,
    "reading 里必须给出 composerStillHasKeyword —— 否则读的人还得自己比字符串",
  );
});

test("★ 每条 hit 必须带 cls（尺子自证用；N145 就是靠它复核的）", () => {
  const block = evaluateReturnBlock(SRC);
  assert.match(block, /cls\s*:\s*el\.className/, "hit 里必须有 cls —— 丢了就没法事后复核量的是哪个区域");
});

test("★ 外壳命中必须单独记账，不许静默丢弃（N145：假阴性比假阳性危险）", () => {
  const block = evaluateReturnBlock(SRC);
  assert.match(block, /chromeHits\s*:\s*all\.filter/, "必须把被排除的命中记进 chromeHits");
  // 计数报在 reading 里（evaluate 段之外）
  assert.match(SRC, /chromeHitsExcluded\s*:\s*facts\.chromeHits\.length/, "reading 里必须报出排除了几条");
});

test("★ 外壳选择器不许用 `[class*=\"nav\"]` 这类宽写法", () => {
  const m = SRC.match(/const CHROME_SELECTORS\s*=\s*\[([^\]]*)\]/);
  assert.ok(m, "找不到 CHROME_SELECTORS");
  const selectors = m[1].split(",").map((s) => s.trim()).filter(Boolean);
  assert.ok(selectors.length > 0 && selectors.length <= 4, `外壳根只该是少数几个验证过的：${selectors}`);
  for (const s of selectors) {
    assert.match(s, /^"\.[a-z0-9_-]+"$/i, `外壳选择器必须是单个具体类名，得到 ${s}`);
    assert.ok(
      !/class\*=|nav/i.test(s) || s === '".yb-nav"',
      `外壳选择器 ${s} 太宽：2026-11-24 用 [class*="nav"] 时撞上对话列表自己的 ` +
        `agent-chat__list--qa-nav ⇒ 整段对话被判成外壳 ⇒ hits=0（假阴性）`,
    );
  }
});

test("★ 证据路径必须带时间戳（N140：固定路径 = 后一次运行销毁前一次的结论）", () => {
  assert.match(SRC, /const stamp = new Date\(\)\.toISOString\(\)/, "缺时间戳");
  assert.match(SRC, /const BASE = `[^`]*\$\{stamp\}`/, "文件名必须拼上 stamp");
  assert.ok(
    !/OUT\s*=\s*new URL\("\.\/[a-z-]+\.json"/i.test(SRC),
    "不许再用固定文件名 —— 那就是 N140",
  );
});

test("★ 开真实站点之前必须先过冻结闸门", () => {
  const gateAt = SRC.indexOf("assertCandidatesAllowed([PLATFORM])");
  const launchAt = SRC.indexOf("attachOrLaunch(");
  assert.notEqual(gateAt, -1, "没有 assertCandidatesAllowed([PLATFORM])");
  assert.notEqual(launchAt, -1, "没有 attachOrLaunch");
  assert.ok(gateAt < launchAt, "闸门必须在启动浏览器之前 —— 之后声明等于没声明");
});
