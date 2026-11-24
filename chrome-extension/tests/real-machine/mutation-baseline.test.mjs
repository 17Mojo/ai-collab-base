import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

import {
  BASELINE_VERDICT,
  classifyBaseline,
  loadFailureOf,
  syntaxErrorOf,
} from "./mutation-baseline.mjs";

// ─────────────────────────────────────────────────────────────────────
// 这张判据要挡的是「结论词比证据更肯定」。
//
// 变异门禁只有四种可能，其中**只有一种**是「守护有洞」：
//
//   加载失败 / 本来就红 / 名字漂移 ⇒ 这条锚**证明不了任何事**
//   真跑了、真没红                ⇒ 这才是洞
//
// 而「本来就红」还会被反着说成「杀死」——假杀死让人放心，比假存活贵。
// ─────────────────────────────────────────────────────────────────────

const anchor = (expectTest, testFile = "real-machine/some.test.mjs") => ({
  expectTest,
  testFile,
});

test("文件加载不起来 ⇒ load-failure（TAP 里跟的是文件路径，不是测试名）", () => {
  const base = {
    passed: [],
    failed: [
      "/repo/chrome-extension/.mutation-tmp/tests/real-machine/some.test.mjs",
    ],
  };
  const v = classifyBaseline(base, anchor("随便一条"));
  assert.equal(v.kind, BASELINE_VERDICT.LOAD_FAILURE);
  assert.match(v.reason, /干净沙箱/);
  // 关键：这时**不许**去比 expectTest —— 文件没跑起来，比出来的是噪声
  assert.doesNotMatch(v.reason, /未变异时就已经是红的/);
});

test("一条 ok/not ok 都没有 ⇒ 也当加载失败（模块顶层就抛了）", () => {
  const v = classifyBaseline({ passed: [], failed: [] }, anchor("x"));
  assert.equal(v.kind, BASELINE_VERDICT.LOAD_FAILURE);
});

test("按扩展名判加载失败是个陷阱：名字里带 .js 的用例不是加载失败", () => {
  // 反例来自真实场景：这个仓里就有「public/ 下的脚本必须语法正确」这类用例，
  // 名字里带 `.js`。旧实现 `/\.(mjs|cjs|js)$/` 会把它们判成「文件加载失败」
  // ⇒ 整个文件的锚全部变「无效」⇒ **假无效**：真问题再也报不出来，因为门禁先把锚判死了。
  const base = {
    passed: ["N20：download_url 协议白名单失效（javascript: 进 href）"],
    failed: ["public/popup.js"],
  };
  assert.equal(loadFailureOf(base, "real-machine/some.test.mjs"), false);
  const v = classifyBaseline(base, anchor("public/popup.js"));
  assert.equal(v.kind, BASELINE_VERDICT.ALREADY_RED);
});

test("期望的测试未变异就已经红了 ⇒ already-red（这是假杀死制造机）", () => {
  const v = classifyBaseline(
    { passed: ["别的用例"], failed: ["交付给外部用户的那个冒烟 Pack，执行器必须真的能跑起来"] },
    anchor("交付给外部用户的那个冒烟 Pack"),
  );
  assert.equal(v.kind, BASELINE_VERDICT.ALREADY_RED);
  assert.match(v.reason, /未变异时就已经是红的/);
  assert.match(v.reason, /N156/);
});

test("already-red 必须优先于 name-drift（一条红着的测试也是「找得到」的）", () => {
  // 两个条件同时成立时若判成 name-drift，会把人引去改名字，而真问题是「它本来就红」
  const v = classifyBaseline(
    { passed: [], failed: ["同一条名字"] },
    anchor("同一条"),
  );
  assert.equal(v.kind, BASELINE_VERDICT.ALREADY_RED);
});

test("名字既不在通过也不在失败里 ⇒ name-drift（锚永远不命中）", () => {
  const v = classifyBaseline({ passed: ["真实的用例名"], failed: [] }, anchor("写错了的用例名"));
  assert.equal(v.kind, BASELINE_VERDICT.NAME_DRIFT);
  assert.match(v.reason, /永远不会命中/);
});

test("真的通过了 ⇒ ok，且 reason 必须为空（空串是「这条锚有资格谈杀没杀死」的唯一信号）", () => {
  const v = classifyBaseline({ passed: ["测试名里的一段"], failed: [] }, anchor("测试名里的一段"));
  assert.equal(v.kind, BASELINE_VERDICT.OK);
  assert.equal(v.reason, "");
});

test("expectTest 是子串匹配（锚里写的是用例名的一段，不是全名）", () => {
  const v = classifyBaseline(
    { passed: ["★★ 每个凭据名都得能被对应平台认出来"], failed: [] },
    anchor("每个凭据名都得能被对应平台"),
  );
  assert.equal(v.kind, BASELINE_VERDICT.OK);
});

// ── 语法自检 ────────────────────────────────────────────────────────────

test("ESM 语法错误必须被抓到（这条挡的是 `node --check <file>` 的静默放过）", () => {
  const err = syntaxErrorOf("/tmp/does-not-matter.mjs", 'export const a = {;\n');
  assert.notEqual(err, "", "带 export 的语法错误被放过了 —— 说明又用回了 node --check <file>");
  assert.match(err, /SyntaxError/);
});

test("合法的 ESM 不许误报", () => {
  assert.equal(syntaxErrorOf("/tmp/does-not-matter.mjs", 'export const a = 1;\n'), "");
});

test("CJS 语法错误也要抓到（这一支传的是磁盘上的文件）", () => {
  const dir = mkdtempSync(join(tmpdir(), "syntax-probe-"));
  const file = join(dir, "probe.js");
  try {
    writeFileSync(file, "const a = {;\n", "utf-8");
    assert.match(syntaxErrorOf(file, "const a = {;\n"), /SyntaxError/);
    writeFileSync(file, "const a = 1;\n", "utf-8");
    assert.equal(syntaxErrorOf(file, "const a = 1;\n"), "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ─────────────────────────────────────────────────────────────────────
// CANARY —— 盯着 Node 自己的行为，不是盯我们的代码。
//
// `syntaxErrorOf` 里那套 ESM/CJS 分流，前提是「node --check <file> 读到 export
// 会静默退出 0」。如果哪天 Node 改了这个行为（真的去查 ESM 文件了），
// 分流就可以简化 —— 这条会红，提醒「可以删，而不是默默放宽」。
//
// 反过来：如果这条**悄悄被删掉**，下一个人就只剩注释里的一句话可依赖。
// ─────────────────────────────────────────────────────────────────────

test("CANARY：node --check <file> 对含 export 的文件仍静默放过（分流的前提）", () => {
  const dir = mkdtempSync(join(tmpdir(), "node-check-canary-"));
  const file = join(dir, "esm-with-syntax-error.js");
  try {
    writeFileSync(file, "export const a = {;\n", "utf-8");
    const res = spawnSync(process.execPath, ["--check", file], { encoding: "utf-8" });
    assert.equal(
      res.status,
      0,
      "Node 行为变了：`node --check` 现在能查 ESM 语法错误 ⇒ syntaxErrorOf 里的分流可以简化。" +
        "改的时候请把这条 canary 一起改，别只放宽它。",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
