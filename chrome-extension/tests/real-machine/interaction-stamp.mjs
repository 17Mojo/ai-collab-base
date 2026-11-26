/**
 * 交互门禁的「覆盖印章」—— 回答一个问题：**这套 13 分钟的真机走查，跑的是不是当前这份源码？**
 *
 * ## 它要解决的是台账 N198 的「什么时候跑」
 *
 * N198 的未做项只有一句：「没进 `test:all`；跑几次、什么时候跑仍未定（当前建议：发布前 `--gate`）」。
 * 「建议」没有约束力 —— 想不起来跑，就是没跑。
 *
 * 但也不能把它变成硬红灯：一轮 13 分钟、还要真实显示器，挂成阻断会逼人绕过，
 * 而绕过之后门禁就变成装饰（N198 detail 里已经论证过 pre-commit 为什么不成立）。
 *
 * 所以取中间那档：**不阻断，但无法被遗忘** —— 每次 `npm test` 都会问一次
 * 「你上次跑走查时，源码长这样吗」。答案是「不一样」时那条测试会 **skip 并写明原因**，
 * 而不是红：红会阻断与这条缺陷无关的改动，skip 只在输出里留一行。
 *
 * ## 为什么印章盖在「源码内容」上，不盖在 commit 上
 *
 * 这是本条最容易做错的地方。`baseline.json` 里本来就有 `meta.git_head`，看着像现成的印章，
 * 但它**必然误报**：走查通常在**提交之前**跑（要先验再提交），于是 `git_head` 记的是上一个
 * commit，而实际被测的是尚未提交的源码。2026-11-26 当场发生过一次 ——
 * `meta.git_head = 4757f5c`，而当轮测的是它之后的未提交改动。
 *
 * 所以印章是 **public/ + src/ + manifest.json 的内容 sha256**。它与「什么时候提交」无关，
 * 也与「dist 什么时候构建」无关（见下）。
 *
 * ## 为什么不含 `dist/`
 *
 * `dist/` 是 `node build.js` 的产物，而它是否过期有**另一条**专门的门禁
 * （`tests/dist-freshness.test.mjs`，按 mtime 判）。把它并进这个印章会有个坏后果：
 * 只要重新 build 一次（哪怕源码一个字没改），印章就变 ⇒ 假的「需要重跑 13 分钟」。
 * 两条门禁各管一件事：这条管「源码变没变」，那条管「dist 有没有跟上源码」。
 *
 * ## 边界（写出来，免得被读成它保证的事）
 *
 * 印章只能证明「时间序」：你在这份源码上跑过。它**不能**证明跑的时候那些断言还有效 ——
 * 那是走查自己的事。它也不能替代「发布前必须看一眼 diff」：印章新鲜 + 结论变差，
 * 依然是坏的。
 */

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

/** 参与印章的源码集合（相对扩展根）。顺序无关，内部会排序。 */
export const STAMP_ROOTS = ["public", "src", "manifest.json"];

/** 不参与计算的文件名（系统垃圾，存在与否都与 UI 行为无关） */
const IGNORED = new Set([".DS_Store", "Thumbs.db"]);

/**
 * 递归收集 `STAMP_ROOTS` 下的全部文件。
 *
 * @param {string} extRoot 扩展根目录（含 public/ src/ manifest.json）
 * @returns {string[]} 绝对路径，已排序
 */
function collectFiles(extRoot) {
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      if (IGNORED.has(entry)) continue;
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else out.push(full);
    }
  };
  for (const rel of STAMP_ROOTS) {
    const full = resolve(extRoot, rel);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue; // 缺项不算错：清单本身可以演进，印章只对存在的文件负责
    }
    if (st.isDirectory()) walk(full);
    else if (!IGNORED.has(rel)) out.push(full);
  }
  return out.sort();
}

/**
 * 计算源码内容摘要。
 *
 * 为什么把**路径**也喂进哈希：只哈希内容的话，「把 a.js 改名成 b.js」这种改动
 * 摘要不变，而那恰恰可能是 UI 行为变化（脚本清单顺序、引用路径）。
 * 路径用相对路径，这样换一台机器、换个 clone 目录，摘要是同一个。
 *
 * @param {string} extRoot
 * @returns {{digest: string, files: number}}
 */
export function computeSourceDigest(extRoot) {
  const files = collectFiles(extRoot);
  const h = createHash("sha256");
  for (const f of files) {
    const rel = relative(resolve(extRoot), f).split("\\").join("/");
    const body = readFileSync(f);
    // 分隔符用 \0：它不可能出现在路径里，因此「路径+内容」的拼接不会产生歧义
    h.update(rel, "utf8");
    h.update("\0", "utf8");
    h.update(String(body.length), "utf8");
    h.update("\0", "utf8");
    h.update(body);
    h.update("\0", "utf8");
  }
  return { digest: h.digest("hex").slice(0, 16), files: files.length };
}

/**
 * 读「上次真跑」的印章（走查每次运行都会把它写进 `result.json`）。
 *
 * 为什么读 `result.json` 而不是 `baseline.json`：`baseline.json` 只在**收编**时更新，
 * 而收编是「人判读完 diff」之后的动作，可能落后于实际运行。判断「跑没跑过这份源码」
 * 要用**最后一次运行**的记录。
 *
 * @param {string} resultPath
 * @returns {{digest: string, at: string|null, label: string} | null} null = 从未跑过
 */
export function readRunStamp(resultPath) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(resultPath, "utf-8"));
  } catch {
    return null;
  }
  const digest = raw?.sourceDigest?.digest;
  if (!digest) return null; // 旧格式：加印章之前跑的，也算「没有覆盖证据」
  return {
    digest,
    at: raw?.sourceDigest?.at || raw?.at || null,
    files: raw?.sourceDigest?.files ?? null,
    label: raw?.pageArg ? `--page=${raw.pageArg}` : "四页全量",
  };
}

/**
 * 「这套源码被走查覆盖过吗」的判定。
 *
 * @param {{extRoot: string, resultPath: string}} opts
 * @returns {{current: string, stamped: string|null, stale: boolean, reason: string, ranAt: string|null, label: string|null}}
 */
export function stalenessReport({ extRoot, resultPath }) {
  const now = computeSourceDigest(extRoot);
  const stamp = readRunStamp(resultPath);

  if (!stamp) {
    return {
      current: now.digest,
      stamped: null,
      stale: true,
      ranAt: null,
      label: null,
      reason:
        "没有覆盖证据：交互走查在当前源码上从未跑过（或 result.json 早于印章机制）。" +
        "发布前请跑 `npm run audit:interaction:gate`。",
    };
  }

  if (stamp.digest !== now.digest) {
    return {
      current: now.digest,
      stamped: stamp.digest,
      stale: true,
      ranAt: stamp.at,
      label: stamp.label,
      reason:
        `源码在走查之后改过（走查时 ${stamp.digest}，现在 ${now.digest}；` +
        `上次运行 ${stamp.at || "时间未知"}，${stamp.label}）。` +
        "发布前请重跑 `npm run audit:interaction:gate`。",
    };
  }

  return {
    current: now.digest,
    stamped: stamp.digest,
    stale: false,
    ranAt: stamp.at,
    label: stamp.label,
    reason: `${stamp.files} 个源码文件的摘要与上次走查一致（${stamp.digest}，${stamp.at || "时间未知"}）`,
  };
}

// ── 可直接运行：不跑 13 分钟也能量一下「要不要重跑」 ──────────────────
//
// `npm run audit:interaction:status`
if (process.argv[1] && process.argv[1].endsWith("interaction-stamp.mjs")) {
  const extRoot = resolve(import.meta.dirname, "../..");
  // 从 `tests/real-machine/` 起算要退三级才是仓库根（chrome-extension → ai-collab-base）。
  // 2026-11-26 这里写错过一次 `../..`（退两级 = 退过头一层），症状是**永远报「没有覆盖证据」**
  // ——注意它不会报错，只会把已有印章读成不存在。与「解析器全返回 no-url」是同一种自伤。
  const resultPath = resolve(
    import.meta.dirname,
    "../../../collaboration/results/real-machine-runs/evidence/ui-interaction-full/result.json",
  );
  const r = stalenessReport({ extRoot, resultPath });
  console.log(`[status] ${r.stale ? "STALE —— 需要重跑" : "FRESH —— 已覆盖当前源码"}`);
  console.log(`[current] ${r.current}`);
  console.log(`[stamped] ${r.stamped ?? "（无）"}`);
  console.log(`[detail] ${r.reason}`);
  process.exit(r.stale ? 1 : 0);
}
