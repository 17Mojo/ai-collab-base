/**
 * 「各平台的凭据名在两个载体里各出现过哪些」—— 扫描 + 快照（N154 的守护底座）
 *
 * ## 为什么需要快照，而不是直接读 evidence
 *
 * `credential-carrier.test.mjs` 要断言「清单里的名字必须出现在**它真实的载体**里」。
 * 它第一版直接读 `collaboration/results/.../evidence/*.json`，结果：
 *
 * ```
 * 变异检查：✗ 存活 2 条
 *   实际失败：.../.mutation-tmp/tests/real-machine/credential-carrier.test.mjs
 * ```
 *
 * 不是守护没洞，是它在**变异沙箱里崩了** —— `mutation-check.mjs` 只把
 * `tests/ src/ public/ packs/` 拷进 `.mutation-tmp/`，**不拷 `collaboration/`**
 * ⇒ 相对路径指向不存在的目录 ⇒ `readdirSync` 抛错 ⇒ 没有测试跑起来
 * ⇒ 变异检查分不清「崩溃」与「通过」⇒ 判「存活」（守护形同不存在）。
 *
 * ⇒ 证据必须**收进仓内的快照**（`tests/real-machine/fixtures/`），测试自包含；
 *   再用一条「快照 vs 真实 evidence 不许漂移」的测试防止快照腐化 ——
 *   那条在沙箱里会显式 skip（没有 evidence 目录），所以不影响变异判定。
 *
 * ## 用法
 *
 *     node tests/real-machine/credential-carrier-scan.mjs            # 打印摘要
 *     node tests/real-machine/credential-carrier-scan.mjs --write    # 更新快照
 *
 * ⚠️ 快照只存**名字**，不存任何值。
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** `ds_session_id(S)` 这种带会话型标记的写法 → 去掉后缀 */
const bare = (s) => String(s).replace(/\(S\)$/, "").trim();

export const EVIDENCE_DIR = new URL(
  "../../../collaboration/results/real-machine-runs/evidence/",
  import.meta.url,
);

export const FIXTURE_PATH = new URL(
  "./fixtures/credential-carrier-snapshot.json",
  import.meta.url,
);

/**
 * 扫证据目录，按平台收集两种载体里出现过的名字。
 *
 * 支持的工件形态（都是本仓真实产出）：
 *   · auth-surface 类：`rows[]` 每行一个平台，`raw.cookieNames` / `raw.lsKeys`
 *   · distinctiveness 类：顶层 `platform` + guest/real 两侧，
 *     `pageCookieNames` / `cookieRows.rows[].name` / `localStorage` 的键
 *
 * @param {URL|string} [dir]
 * @returns {{cookie: Object<string,string[]>, storage: Object<string,string[]>, files: number}}
 */
export function collectSeen(dir = EVIDENCE_DIR) {
  const cookie = new Map();
  const storage = new Map();
  const add = (m, platform, names) => {
    if (!platform || !Array.isArray(names)) return;
    if (!m.has(platform)) m.set(platform, new Set());
    for (const n of names) if (n) m.get(platform).add(bare(n));
  };

  const files = readdirSync(dir).filter((x) => x.endsWith(".json"));
  let used = 0;
  for (const f of files) {
    let d;
    try {
      d = JSON.parse(readFileSync(new URL(f, dir), "utf8"));
    } catch {
      continue; // 坏文件跳过：本模块不负责语法校验
    }
    used++;

    for (const r of Array.isArray(d.rows) ? d.rows : []) {
      add(cookie, r.platform, r.raw?.cookieNames);
      add(cookie, r.platform, r.credLikeKeys?.cookies);
      add(storage, r.platform, r.raw?.lsKeys);
      add(storage, r.platform, r.credLikeKeys?.localStorage);
    }

    const p = d.platform;
    for (const side of ["guest", "real", "before", "after"]) {
      const s = d[side];
      if (!s || typeof s !== "object") continue;
      add(cookie, p, s.pageCookieNames);
      add(cookie, p, (s.cookieRows?.rows || []).map((x) => x.name));
      add(storage, p, Object.keys(s.localStorage || {}));
    }
  }

  const toSorted = (m) =>
    Object.fromEntries(
      [...m.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, [...v].sort()]),
    );
  return { cookie: toSorted(cookie), storage: toSorted(storage), files: used };
}

/** 把扫描结果压成可入仓的快照（只名字，无值） */
export function snapshotOf(seen) {
  return {
    generatedAt: new Date().toISOString(),
    purpose:
      "credential-carrier.test.mjs 的底座：记录各平台在 cookie / localStorage 两个载体里" +
      "各出现过哪些名字。**只存名字，不存值。** 由 credential-carrier-scan.mjs --write 生成。",
    scannedFiles: seen.files,
    cookie: seen.cookie,
    storage: seen.storage,
  };
}

async function main() {
  const write = process.argv.includes("--write");
  const seen = collectSeen();
  const snap = snapshotOf(seen);
  console.log(
    `扫了 ${seen.files} 份工件；cookie 载体 ${Object.keys(seen.cookie).length} 个平台、` +
      `localStorage 载体 ${Object.keys(seen.storage).length} 个平台`,
  );
  for (const [p, names] of Object.entries(seen.cookie)) {
    console.log(`  cookie   ${p.padEnd(9)} ${names.length} 个名字`);
  }
  for (const [p, names] of Object.entries(seen.storage)) {
    console.log(`  storage  ${p.padEnd(9)} ${names.length} 个键`);
  }

  if (!write) {
    console.log("\n（只打印，未写文件。加 --write 更新快照）");
    return;
  }

  const path = fileURLToPath(FIXTURE_PATH);
  const dir = path.slice(0, path.lastIndexOf("/"));
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(path, `${JSON.stringify(snap, null, 2)}\n`);
  console.log(`\n💾 快照已更新：${path}`);
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  await main();
}
