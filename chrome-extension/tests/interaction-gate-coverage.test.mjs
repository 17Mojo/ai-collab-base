/**
 * 交互门禁「覆盖印章」的判据测试（台账 N198「什么时候跑」）。
 *
 * ## 这份测试要回答的两个不同问题
 *
 * 1. **印章本身对不对**（纯函数）：同内容必同摘要、变一个字节必变摘要、改文件名必变摘要、
 *    没有文件不等同于有文件。这四条决定「fresh/stale」判得准不准 —— 判错的方向有两个，
 *    都很难在真机上发现：假 fresh（改了源码还报覆盖）会让门禁形同虚设；
 *    假 stale（没改也报重跑）会让人学会忽略它。
 * 2. **当前这套源码有没有被覆盖**：这条不是固定断言 —— 它依赖「上次走查跑的是哪份源码」。
 *    所以没有覆盖时 **skip 并写明要跑什么**，不红：把 13 分钟的真机测试做成硬红灯，
 *    会阻断与它无关的改动，然后所有人都学会绕过（N198 detail 已论证过 pre-commit 为什么不行）。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  STAMP_ROOTS,
  computeSourceDigest,
  readRunStamp,
  stalenessReport,
} from "./real-machine/interaction-stamp.mjs";

const EXT_ROOT = fileURLToPath(new URL("..", import.meta.url));
// `EXT_ROOT` 已经是 chrome-extension/，所以退一级到仓库根。
// 这里曾经写成 `../../collaboration/...`（跟着走查里的三段路径抄，忘了走查是从
// `tests/real-machine/` 起算的），结果是读不到 result.json ⇒ 永远判「没有覆盖证据」
// ⇒ 机制静默失效而**不报错**。下面那条「证据目录存在」的用例就是为这个坑加的。
const RESULT_JSON = resolve(
  EXT_ROOT,
  "../collaboration/results/real-machine-runs/evidence/ui-interaction-full/result.json",
);

/**
 * 造一个最小「扩展根」：只有印章关心的三个入口。
 * @param {{pub?: Record<string,string>, src?: Record<string,string>, manifest?: string|null}} spec
 */
function makeTree(spec = {}) {
  const root = mkdtempSync(join(tmpdir(), "stamp-"));
  const pub = spec.pub ?? { "popup.js": "console.log(1);", "popup.html": "<div/>" };
  const src = spec.src ?? { "background/sw.js": "export const a = 1;" };
  mkdirSync(join(root, "public"), { recursive: true });
  mkdirSync(join(root, "src/background"), { recursive: true });
  for (const [rel, body] of Object.entries(pub)) writeFileSync(join(root, "public", rel), body);
  for (const [rel, body] of Object.entries(src)) writeFileSync(join(root, "src", rel), body);
  if (spec.manifest !== null) {
    writeFileSync(join(root, "manifest.json"), spec.manifest ?? '{"manifest_version":3}');
  }
  return root;
}

const withTree = (spec, fn) => {
  const root = makeTree(spec);
  try {
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

// ─────────────────────────────────────────────────────────────────────
// 1 · 印章本身：稳定与敏感，两个方向都要测
// ─────────────────────────────────────────────────────────────────────

test("同内容两次计算结果相同（否则每次跑都报 stale，机制会被当成噪音）", () => {
  withTree({}, (root) => {
    assert.equal(computeSourceDigest(root).digest, computeSourceDigest(root).digest);
  });
});

test("改一个字节，摘要必变（假 fresh 是这条机制最危险的失效方向）", () => {
  withTree({}, (a) => {
    withTree({ pub: { "popup.js": "console.log(2);", "popup.html": "<div/>" } }, (b) => {
      assert.notEqual(computeSourceDigest(a).digest, computeSourceDigest(b).digest);
    });
  });
});

test("只改文件名、内容不变，摘要也要变（脚本清单顺序/引用路径会变）", () => {
  withTree({ pub: { "popup.js": "X" } }, (a) => {
    withTree({ pub: { "popup2.js": "X" } }, (b) => {
      assert.notEqual(
        computeSourceDigest(a).digest,
        computeSourceDigest(b).digest,
        "路径必须参与哈希；否则改文件名会被判成「没变」",
      );
    });
  });
});

test("内容互换位置（a→b、b→a）也要变，不能只看内容多重集", () => {
  withTree({ pub: { "a.js": "1", "b.js": "2" } }, (a) => {
    withTree({ pub: { "a.js": "2", "b.js": "1" } }, (b) => {
      assert.notEqual(computeSourceDigest(a).digest, computeSourceDigest(b).digest);
    });
  });
});

test("空目录不算错：缺少某类源码时摘要照样算得出来", () => {
  withTree({ pub: {}, src: {}, manifest: null }, (root) => {
    const r = computeSourceDigest(root);
    assert.equal(typeof r.digest, "string");
    assert.equal(r.files, 0);
  });
});

test(".DS_Store 不参与（系统垃圾不该让门禁报 stale）", () => {
  withTree({}, (a) => {
    withTree({}, (b) => {
      writeFileSync(join(b, "public/.DS_Store"), "junk");
      assert.equal(computeSourceDigest(a).digest, computeSourceDigest(b).digest);
    });
  });
});

test("覆盖的源码根是 public / src / manifest.json（dist 不进来，见模块注释）", () => {
  // 这条钉住「不要顺手把 dist 加进去」：加了会让「重新 build 一次」= 假 stale。
  assert.deepEqual([...STAMP_ROOTS], ["public", "src", "manifest.json"]);
});

test("证据目录必须存在（路径算错会让整条机制静默失效，而且不报错）", () => {
  // 2026-11-26 实测踩过：路径多退一级 ⇒ readRunStamp 读不到文件 ⇒ 永远返回 null ⇒
  // 永远判「从未跑过」。症状与「真的没跑过」一模一样，靠肉眼分辨不出来。
  // 所以这里钉住「这个路径指向的目录真的在仓库里」，而不是只钉字符串。
  assert.ok(
    existsSync(dirname(RESULT_JSON)),
    `证据目录不存在，说明 RESULT_JSON 算错了：${RESULT_JSON}`,
  );
  assert.ok(
    RESULT_JSON.includes("collaboration/results/real-machine-runs/evidence/ui-interaction-full"),
    `RESULT_JSON 必须指向交互走查的证据目录：${RESULT_JSON}`,
  );
});

// ─────────────────────────────────────────────────────────────────────
// 2 · 读印章：三种「没有」必须能区分
// ─────────────────────────────────────────────────────────────────────

test("result.json 不存在 ⇒ 没有印章（不是「全新」）", () => {
  assert.equal(readRunStamp("/tmp/definitely-not-a-result-file-xyz.json"), null);
});

test("旧格式 result.json（没有 sourceDigest）⇒ 也当作没有印章", () => {
  withTree({}, (root) => {
    const p = join(root, "result.json");
    writeFileSync(p, JSON.stringify({ at: "2026-11-26T00:00:00Z", results: [] }));
    assert.equal(
      readRunStamp(p),
      null,
      "加印章之前跑的走查不能算「覆盖了当前源码」——那是这个机制最容易被糊过去的地方",
    );
  });
});

test("有印章 ⇒ 带出 digest / 时间 / 是单页还是全量", () => {
  withTree({}, (root) => {
    const p = join(root, "result.json");
    writeFileSync(
      p,
      JSON.stringify({
        at: "2026-11-26T01:00:00Z",
        pageArg: null,
        sourceDigest: { digest: "abc123", files: 51, at: "2026-11-26T01:00:01Z" },
      }),
    );
    const s = readRunStamp(p);
    assert.equal(s.digest, "abc123");
    assert.equal(s.files, 51);
    assert.equal(s.label, "四页全量");
  });
});

// ─────────────────────────────────────────────────────────────────────
// 3 · 判定：fresh / stale 两个方向
// ─────────────────────────────────────────────────────────────────────

test("印章与当前源码一致 ⇒ fresh", () => {
  withTree({}, (root) => {
    const { digest, files } = computeSourceDigest(root);
    const p = join(root, "result.json");
    writeFileSync(p, JSON.stringify({ sourceDigest: { digest, files, at: "t" } }));
    const r = stalenessReport({ extRoot: root, resultPath: p });
    assert.equal(r.stale, false);
    assert.match(r.reason, /一致/);
  });
});

test("印章与当前源码不一致 ⇒ stale，且理由里两个摘要都要出现（否则人无法判断差在哪）", () => {
  withTree({}, (root) => {
    const p = join(root, "result.json");
    writeFileSync(p, JSON.stringify({ sourceDigest: { digest: "deadbeef", files: 1, at: "t" } }));
    const r = stalenessReport({ extRoot: root, resultPath: p });
    assert.equal(r.stale, true);
    assert.match(r.reason, /deadbeef/);
    assert.match(r.reason, new RegExp(r.current));
  });
});

// ─────────────────────────────────────────────────────────────────────
// 4 · 当前这套源码的覆盖状态（会被 skip，不红）
// ─────────────────────────────────────────────────────────────────────

const report = stalenessReport({ extRoot: EXT_ROOT, resultPath: RESULT_JSON });

test(
  "交互门禁覆盖了当前源码（skip ⇒ 源码在走查之后改过，需要重跑）",
  { skip: report.stale ? report.reason : false },
  () => {
    assert.equal(report.stale, false);
    assert.ok(report.stamped, "有覆盖时印章必须可读");
  },
);
