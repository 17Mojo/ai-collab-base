/**
 * 门禁链（`test:all`）的**通用**接线守卫
 *
 * ## 为什么要「通用」而不是一条一条写
 *
 * 这个仓库已经被同一个坑咬过两次：
 *
 * 1. `gate:ax` 一开始不存在（N108 之前），AX 树问题只能靠人记得跑 `audit:ax`；
 * 2. `popup-keyboard-probe.mjs` 写好了但从不进任何链（N121），N111 改了列表结构后
 *    它变成 5/6 红，**十几天无人知晓**。
 *
 * 两次的形态一样：**判据写好了，但没有一个机制保证它被执行。**
 * 所以 `ax-tree-audit.test.mjs` 里那种「逐条断言 test:all 含 gate:ax」的写法不够 ——
 * 它只保护已经想到的那一条，下一次新增门禁时同样的漏接会再次发生。
 *
 * 这里改成正向规则：**凡 `gate:*`，必在 `test:all`；凡在 `test:all`，必带 `--gate` 且先 `build`。**
 * 新加一条门禁自动被覆盖，不需要再补测试。
 *
 * ## 逃生阀
 *
 * 如果某个 `gate:*` 确实不该进默认链（例如需要真登录态、需要解冻站点），
 * 正确做法是把它命名成 `audit:*`（取证命令）而不是 `gate:*` —— 名字本身就说明它不兜底。
 * 门槛是「叫 gate 就要在链上」，这样命名一旦说谎就会被测试抓住。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("../../", import.meta.url));

function scripts() {
  return JSON.parse(readFileSync(resolve(REPO, "package.json"), "utf8")).scripts || {};
}

/** 从一条 npm script 里抠出它执行的 `.mjs` 路径。 */
function scriptFiles(cmd) {
  return [...String(cmd).matchAll(/node\s+(tests\/[\w./-]+\.mjs)/g)].map((m) => m[1]);
}

/** `test:all` 里被调用的每个子脚本名（`npm run gate:ax` → `gate:ax`）。 */
function testAllSteps() {
  return [...String(scripts()["test:all"] || "").matchAll(/npm run ([\w:-]+)/g)].map((m) => m[1]);
}

/** 所有 `gate:*` 脚本名。 */
function gateNames() {
  return Object.keys(scripts()).filter((k) => k.startsWith("gate:"));
}

// ── 规则 1：叫 gate 就必须在链上（N121 的形态）──────────────────

test("★ 每一条 gate:* 都必须出现在 test:all —— 「叫 gate 却没人跑」等于没有", () => {
  const steps = testAllSteps();
  const missing = gateNames().filter((g) => !steps.includes(g));
  assert.deepEqual(
    missing,
    [],
    `这些 gate 定义了但没进 test:all：${missing.join("、")}。` +
      "popup-keyboard-probe 就是这么烂掉的（N121）。若它本就不该兜底，请改名成 audit:* —— " +
      "名字要能说明它跑不跑",
  );
});

test("★ test:all 调用的每个子脚本都必须真实存在", () => {
  const s = scripts();
  const missing = testAllSteps().filter((name) => !s[name]);
  assert.deepEqual(missing, [], `test:all 引用了不存在的脚本：${missing.join("、")}`);
});

test("★ test:all 必须包含四条核心真机门禁（防止被悄悄摘掉）", () => {
  const steps = testAllSteps();
  for (const required of ["gate:ax", "gate:pack-select", "gate:a11y", "gate:geometry"]) {
    assert.ok(
      steps.includes(required),
      `test:all 少了 ${required}。这四条各自守一类「肉眼看不出来」的问题：` +
        "AX 语义（X1–X10）/ 键盘副作用与选中态 / WCAG 硬伤 / 尺寸一致性",
    );
  }
});

// ── 规则 2：链上的 gate 必须不带脏证据、不审旧 dist ──────────────

test("★ 每个 gate:* 都必须带 --gate（否则每次跑门禁都弄脏被跟踪的证据文件）", () => {
  const s = scripts();
  const bad = gateNames().filter((g) => !/--gate\b/.test(s[g]));
  assert.deepEqual(
    bad,
    [],
    `这些 gate 没带 --gate：${bad.join("、")}。会改写 collaboration/results 下的证据 JSON，` +
      "门禁跑得越勤 diff 噪音越大，最后没人愿意跑",
  );
});

test("★ 每个 gate:* 都必须先 build（否则审的是上一次的 dist，改了源码看不到变化）", () => {
  const s = scripts();
  const bad = gateNames().filter((g) => !/node build\.js\s*&&/.test(s[g]));
  assert.deepEqual(bad, [], `这些 gate 没有先 build：${bad.join("、")} —— 改成 HTML 也看不到变化（假绿）`);
});

test("★ 每个 gate:* 的入口文件都必须存在", () => {
  const s = scripts();
  for (const g of gateNames()) {
    const files = scriptFiles(s[g]);
    assert.ok(files.length > 0, `${g} 没有指向任何 tests/*.mjs：${s[g]}`);
    for (const f of files) {
      assert.ok(existsSync(resolve(REPO, f)), `${g} 指向的文件不存在：${f}`);
    }
  }
});

// ── 规则 3：取证与门禁必须跑同一个脚本，否则两套口径会分叉 ──────

test("★ audit:X 与 gate:X 必须指向同一个脚本（取证跑 A、门禁跑 B 就是两套口径）", () => {
  const s = scripts();
  const pairs = [
    ["audit:ax", "gate:ax"],
    ["audit:a11y", "gate:a11y"],
    ["audit:geometry", "gate:geometry"],
  ];
  for (const [audit, gate] of pairs) {
    if (!s[audit] || !s[gate]) continue; // 配对缺一半不在此测，由上面的规则负责
    const a = scriptFiles(s[audit]);
    const g = scriptFiles(s[gate]);
    assert.deepEqual(g, a, `${gate} 跑的脚本 (${g}) 与 ${audit} (${a}) 不一致：两条路会给出不同的结论`);
  }
});

// ── 规则 4：门禁脚本自身的两条硬约束 ────────────────────────────

test("★ 每个 gate 脚本都必须支持 --gate 并落 .runtime/（不许写版本库里的证据目录）", () => {
  const s = scripts();
  for (const g of gateNames()) {
    const [file] = scriptFiles(s[g]);
    const src = readFileSync(resolve(REPO, file), "utf8");
    assert.match(src, /process\.argv\.includes\("--gate"\)/, `${g} 的脚本 ${file} 没有读 --gate`);
    assert.match(
      src,
      /\.runtime\//,
      `${g} 的脚本 ${file} 没有把门禁模式写到 .runtime/：` +
        "那就会在每次门禁跑完后把被跟踪的证据 JSON 弄脏",
    );
  }
});

test("★ 每个 gate 脚本都必须声明「候选集为空集」（不许门禁偷偷开站点）", () => {
  const s = scripts();
  for (const g of gateNames()) {
    const [file] = scriptFiles(s[g]);
    const src = readFileSync(resolve(REPO, file), "utf8");
    // 锚行首：注释里也出现过同样的调用写法，裸匹配会假绿（2026-11-24 实测踩过）
    assert.match(
      src,
      /^\s*assertCandidatesAllowed\(\[\]\);/m,
      `${g} 的脚本 ${file} 没有 assertCandidatesAllowed([])：` +
        "站点冻结期间，门禁每跑一次就可能开一次站点",
    );
  }
});

// ── 规则 5：退出码语义 ─────────────────────────────────────────

test("★ 每个 gate 脚本都必须在失败时给出非零退出码（否则 && 链会一路绿灯）", () => {
  const s = scripts();
  for (const g of gateNames()) {
    const [file] = scriptFiles(s[g]);
    const src = readFileSync(resolve(REPO, file), "utf8");
    // 必须先切掉文件末尾的 `if (isMain) { main().catch(err => process.exit(1)) }`。
    // 那段是「脚本自己崩了」的兜底，不是「判定失败」—— 不切掉的话，把真正的判定
    // 改成恒 exit 0 后这条断言照样绿（2026-11-24 变异反证实测到过这个假绿）。
    const body = src.split(/\nif \(isMain\) \{/)[0];
    assert.match(
      body,
      /process\.exitCode\s*=\s*[^;]*\?[^;]*:\s*1|process\.exitCode\s*=\s*1|process\.exit\(\d\)/,
      `${g} 的脚本 ${file} 在判定失败时没有返回非零退出码：` +
        "npm 的 && 链只看退出码，全绿打印但 exit 0 等于没有门禁",
    );
  }
});
