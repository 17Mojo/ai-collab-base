/**
 * `popup-keyboard-probe.mjs` 的门禁接线守卫 —— 让门禁自己也被门禁住
 *
 * ## 为什么这个文件存在
 *
 * 这个探针是**第二次**被写进仓库的。第一次（N94 时期）写完就从没进过任何默认链，
 * 结果 N111 把列表从「div + role=option」改成原生 radio 之后，它的 6 条断言里
 * 有 5 条变成红的 —— **而且没人知道**，因为它不在 `test:all` 里。
 * 2026-11-24 把它接进门禁时才发现它已经烂了。
 *
 * 所以这里的测试守的不是业务逻辑，是**这条门禁还在不在链上、还测不测得到它该测的东西**：
 *
 * - 不在 `test:all` 里 ⇒ 迟早再烂一次（断言存在性）
 * - 不带 `--gate` ⇒ 每次跑门禁都弄脏版本库里的证据文件，然后没人愿意跑（断言落盘）
 * - 不先 `build` ⇒ 测的是上一次的 `dist`，改了源码看不到变化（断言构建顺序）
 * - 夹具里没有「无输入字段」的 Pack ⇒ 结构上就测不到 N114（断言夹具形状）
 * - 不短路 `EXECUTE_PACK` ⇒ 门禁会真的让 service worker 去找站点，
 *   违反站点冻结（断言副作用边界）
 *
 * 最后两条是纯函数测试：`messageDelta` 是「零消息」判据的全部算法，
 * 它算错的话红绿都不作数。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { PACKS, messageDelta } from "./popup-keyboard-probe.mjs";

const REPO = fileURLToPath(new URL("../../", import.meta.url));
const PROBE = resolve(REPO, "tests/real-machine/popup-keyboard-probe.mjs");

function scripts() {
  return JSON.parse(readFileSync(resolve(REPO, "package.json"), "utf8")).scripts || {};
}

// ── 接线：这条门禁必须在默认链上 ──────────────────────────────

test("★ test:all 必须包含 gate:pack-select —— 否则 N114 那条断言会再次静默腐烂", () => {
  const s = scripts();
  assert.match(
    s["test:all"] || "",
    /gate:pack-select/,
    "test:all 没跑 gate:pack-select：这个探针曾在 2026-11-24 之前一直不在链上，" +
      "结果 N111 改了列表结构后 5/6 条断言变红而无人知晓",
  );
  assert.ok(s["gate:pack-select"], "gate:pack-select 脚本不存在");
});

test("★ gate:pack-select 必须带 --gate —— 否则每次跑门禁都弄脏被跟踪的证据文件", () => {
  const s = scripts();
  assert.match(
    s["gate:pack-select"],
    /popup-keyboard-probe\.mjs --gate/,
    "少了 --gate：每次都会改写 collaboration/results 下的 POPUP-KEYBOARD-<date>.json，" +
      "门禁跑得越勤 diff 噪音越大，最后没人愿意跑",
  );
});

test("★ gate:pack-select 必须先 build —— 跑的必须是当前源码构建出来的 dist", () => {
  const s = scripts();
  assert.match(
    s["gate:pack-select"],
    /node build\.js &&/,
    "没有先 build：审的是上一次的 dist，改了 popup.js 却看不到变化（假绿）",
  );
});

// ── 夹具：测得到 N114 才有意义 ────────────────────────────────

test("★ 夹具必须包含至少一个「无输入字段」的 Pack —— 那是 N114 唯一的触发形状", () => {
  const noField = PACKS.filter(
    (p) => !p.workflow.steps.some((s) => Array.isArray(s.input_fields) && s.input_fields.length),
  );
  assert.ok(
    noField.length >= 1,
    "没有无输入字段的 Pack：selectPack() 里 `fields.length === 0` 那条路径根本走不到，" +
      "这个门禁就算全绿也证明不了 N114 被修好",
  );
  // 同时必须有「有输入字段」的 Pack：否则「零消息」可能只是因为所有 Pack 都走不到执行分支
  const withField = PACKS.filter((p) =>
    p.workflow.steps.some((s) => Array.isArray(s.input_fields) && s.input_fields.length),
  );
  assert.ok(withField.length >= 1, "也要有带字段的 Pack，用来验证换项本身是正常的");
});

// ── 副作用边界：门禁自己不许碰站点 ─────────────────────────────

test("★ 探针必须短路 EXECUTE_PACK —— 否则门禁会真的让 SW 去找站点（违反站点冻结）", () => {
  const src = readFileSync(PROBE, "utf8");
  assert.match(
    src,
    /type === "EXECUTE_PACK"\)\s*return Promise\.resolve/,
    "没有短路 EXECUTE_PACK：探针要证的是「UI 有没有试图外发」，不是「外发成不成功」。" +
      "真发出去 service worker 就会去联系站点，而本脚本声明了候选集为空集",
  );
  // 注意：必须锚在行首（`^.../m`）。第一版写的是裸 `/assertCandidatesAllowed\(\[\]\)/`，
  // 结果那句**注释**里也出现了同样的调用写法（解释「用它把声明变成机器可检」），
  // 于是把真正的调用删掉后断言仍然通过 —— 变异反证当场抓到这个假绿。
  assert.match(
    src,
    /^\s*assertCandidatesAllowed\(\[\]\);/m,
    "缺少冻结闸门的空候选集声明",
  );
});

test("★ 断言口径必须是「零消息」而不是「零 EXECUTE_PACK」—— 否则改个消息名就漏过去", () => {
  const src = readFileSync(PROBE, "utf8");
  // 判据必须直接吃「全部消息的增量」：中间不许再按类型过滤。
  //
  // 第一版写的是 `doesNotMatch(/filter\([^)]*EXECUTE_PACK[^)]*\)\.length === 0/)`，
  // 变异反证当场证明它咬不住 —— 把过滤拆成两句（先 filter 再判 length）就绕过了。
  // 改成钉住那一行赋值本身：任何「先筛类型再判空」的改法都会改写这行。
  assert.match(
    src,
    /^\s*const traversalDelta = messageDelta\(sentBefore, sentAfterTraversal\);\s*$/m,
    "浏览期间的判据必须直接对**全部**消息的增量判空，不许再按类型筛选：" +
      "只白名单数 EXECUTE_PACK 时，把消息改名或换通道（tabs.sendMessage）就静默通过了",
  );
  assert.match(
    src,
    /traversalDelta\.length === 0/,
    "判空表达式不见了 —— 这条断言是 N114 的全部判据",
  );
});

test("★ 必须有阳性对照：显式点运行必须发且只发一条", () => {
  const src = readFileSync(PROBE, "utf8");
  assert.match(
    src,
    /runDelta\.length === 1 && runDelta\[0\] === "EXECUTE_PACK"/,
    "缺阳性对照：「零消息」在侦听器坏掉时同样成立 —— 不点一次运行就无法区分" +
      "「没发」与「量不到」",
  );
});

// ── messageDelta：判据的全部算法 ──────────────────────────────

test("messageDelta：新增的消息只返回增量部分", () => {
  assert.deepEqual(messageDelta([], ["EXECUTE_PACK"]), ["EXECUTE_PACK"]);
  assert.deepEqual(messageDelta(["PING"], ["PING", "EXECUTE_PACK"]), ["EXECUTE_PACK"]);
});

test("messageDelta：没有新增时返回空数组（这就是「零副作用」的判据）", () => {
  assert.deepEqual(messageDelta([], []), []);
  assert.deepEqual(messageDelta(["A", "B"], ["A", "B"]), []);
});

test("messageDelta：前缀对不上说明中途被清过 ⇒ 宁可报「有消息」也不静默放过", () => {
  // 页面重载会把 window.__sent 清空：before 里的历史已经不存在了。
  // 此时无法计算增量，返回整段 after 让调用方按「发生了消息」处理。
  assert.deepEqual(messageDelta(["A", "B"], ["C"]), ["C"]);
});

test("messageDelta：入参不是数组时不抛错（探针环境里 window.__sent 可能还没初始化）", () => {
  assert.deepEqual(messageDelta(undefined, ["A"]), ["A"]);
  assert.deepEqual(messageDelta(["A"], undefined), []);
});
