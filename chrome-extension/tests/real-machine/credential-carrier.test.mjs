/**
 * 凭据名必须出现在**它真实载体**的证据里（N154）
 *
 * ## 它守什么
 *
 * 2026-11-24 的翻案：`yb_token` / `yb_user_id` 是 **localStorage 键**，
 * 却被写进了 `PLATFORM_CREDENTIALS`（cookie 清单），躺了三天。
 *
 * 为什么三天没人发现：
 *   · `staticHas` 查 cookie 库 ⇒ 永远查不到 ⇒ 两个条目**从不生效**；
 *   · 也**从不报错** —— 清单里多两个永不命中的名字，任何测试都不会红；
 *   · 更糟的是既有测试「localStorage 凭据名必须出现在真机工件里」**绿**了，
 *     因为 `yb_token` 确实出现在某份工件里 —— 只是出现在那份工件的
 *     **localStorage 字段**里，而它被登记在 **cookie** 清单。
 *     ⇒ 「出现过」这条守护**不看载体**，所以挡不住这种错。
 *
 * ## 为什么读快照，而不是直接读 evidence
 *
 * 第一版直接读 `collaboration/results/.../evidence/*.json`，变异检查报「存活 2 条」，
 * 报错是「实际失败：.../.mutation-tmp/tests/real-machine/credential-carrier.test.mjs」。
 * 查下去发现不是守护没洞，是它在**变异沙箱里崩了**：`mutation-check.mjs` 只拷
 * `tests/ src/ public/ packs/`，不拷 `collaboration/` ⇒ 目录不存在 ⇒ 没有测试跑起来
 * ⇒ 变异检查分不清「崩溃」与「通过」。
 *
 * ⇒ 证据收成仓内快照 `fixtures/credential-carrier-snapshot.json`（由
 *   `credential-carrier-scan.mjs --write` 生成，只存名字不存值），测试自包含；
 *   另用一条「快照 vs 真实 evidence」的检查防它腐化（沙箱里显式 skip）。
 *
 * ## 边界
 *
 * · 它证明「这个名字曾在**这个载体**里被观测到」，**不证明**它是凭据
 *   （`theme` 也可能出现在 localStorage 里）。是不是凭据由
 *   `PLATFORM_INDISTINCTIVE` / `credentialDisposition` 那套判据负责。
 * · 平台在快照里没有名字（如冷冻的 longcat）⇒ **显式 skip**，不静默通过。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

import {
  PLATFORM_CREDENTIALS,
  PLATFORM_STORAGE_CREDENTIALS,
} from "./login-credential-verdict.mjs";
import {
  EVIDENCE_DIR,
  FIXTURE_PATH,
  collectSeen,
} from "./credential-carrier-scan.mjs";

const snap = JSON.parse(readFileSync(FIXTURE_PATH, "utf8"));
const has = (bag, platform, name) => (bag[platform] || []).includes(name);
const known = (bag, platform) => (bag[platform] || []).length > 0;

test("★ cookie 清单里的名字必须真的在 cookie 证据里出现过（不许放错载体）", (t) => {
  for (const [platform, names] of Object.entries(PLATFORM_CREDENTIALS)) {
    if (!known(snap.cookie, platform)) {
      t.diagnostic(
        `${platform}: 快照里没有该平台的 cookie 名 ⇒ skip（不是「通过」；` +
          `跑了 auth-surface-probe 之后用 credential-carrier-scan.mjs --write 更新快照）`,
      );
      continue;
    }
    for (const n of names) {
      assert.ok(
        has(snap.cookie, platform, n),
        `\`${n}\` 登记在 ${platform} 的 **cookie** 清单里，但没有任何工件的 cookie 名里出现过它。` +
          (has(snap.storage, platform, n)
            ? `\n  ⚠️ 它出现在**localStorage** 证据里 —— 大概率就是 N154 那种「放错载体」：` +
              `搬到 PLATFORM_STORAGE_CREDENTIALS.${platform} 才对。`
            : `\n  要么名字写错了，要么该跑一次 auth-surface-probe 补证据。`),
      );
    }
  }
});

test("★ localStorage 清单里的名字必须真的在 localStorage 证据里出现过", (t) => {
  for (const [platform, names] of Object.entries(PLATFORM_STORAGE_CREDENTIALS)) {
    if (!known(snap.storage, platform)) {
      t.diagnostic(`${platform}: 快照里没有该平台的 localStorage 键 ⇒ skip（不是「通过」）`);
      continue;
    }
    for (const n of names) {
      assert.ok(
        has(snap.storage, platform, n),
        `\`${n}\` 登记在 ${platform} 的 **localStorage** 清单里，但没有任何工件采到过这个键。` +
          (has(snap.cookie, platform, n)
            ? `\n  ⚠️ 它出现在**cookie** 证据里 —— 可能该留在 PLATFORM_CREDENTIALS.${platform}。`
            : `\n  要么名字写错了，要么该跑一次 auth-surface-probe 补证据。`),
      );
    }
  }
});

test("★ 快照本身要有东西（否则两个空集合会让上面永远绿）", () => {
  const cookiePlatforms = Object.values(snap.cookie).filter((v) => v.length > 0).length;
  const storagePlatforms = Object.values(snap.storage).filter((v) => v.length > 0).length;
  assert.ok(cookiePlatforms >= 4, `快照里只有 ${cookiePlatforms} 个平台有 cookie 名`);
  assert.ok(storagePlatforms >= 2, `快照里只有 ${storagePlatforms} 个平台有 localStorage 键`);
  assert.ok(snap.scannedFiles > 0, "快照没记扫过几份工件");
});

test("★ 快照不许与真实 evidence 漂移（沙箱里没有 evidence ⇒ 显式 skip）", (t) => {
  // 变异沙箱只拷 tests/ ⇒ 这里必然 skip。正常环境下它守「快照没腐化」。
  if (!existsSync(EVIDENCE_DIR)) {
    t.skip("当前环境没有 evidence 目录（变异沙箱/单文件运行）⇒ 无法比对");
    return;
  }
  const live = collectSeen();
  const diffs = [];
  for (const bag of ["cookie", "storage"]) {
    for (const [p, names] of Object.entries(live[bag])) {
      const snapNames = snap[bag][p] || [];
      const added = names.filter((n) => !snapNames.includes(n));
      if (added.length) diffs.push(`${bag}.${p} 新增 ${added.length} 个：${added.slice(0, 5).join(", ")}`);
    }
  }
  assert.deepEqual(
    diffs,
    [],
    "快照落后于真实 evidence —— 跑\n" +
      "  node tests/real-machine/credential-carrier-scan.mjs --write\n" +
      "然后重新跑测试。快照过期会让「放错载体」的守护用旧世界判新清单。",
  );
});
