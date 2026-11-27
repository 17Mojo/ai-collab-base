/**
 * `downloadJSON` 的 A/B 对照探针（P1-5 附带）。
 *
 * ## 这个探针要回答的问题
 *
 * 2026-11-27 给 `downloadJSON` 换了个写法：锚点挂进 `document.body`、
 * 点完 `a.remove()`、`revokeObjectURL` 推迟到 10s。
 *
 * 换的理由是「更稳」，**不是**因为老写法在本机坏掉了。但项目里最容易被
 * 写错的一句话就是「修了一个 bug」—— 一旦这么写，后来人就会以为
 * 老写法必然失败，从而不再去查真正的失败条件。
 *
 * 所以这里把两种写法放进**同一个真实浏览器、同一个扩展页面**里各跑一次，
 * 用真实 `download` 事件判定：
 *
 * - A：老写法（游离节点 + 点完立刻 revoke）
 * - B：新写法（挂 body + remove + 10s 后 revoke）
 *
 * 判过标准（写进 RESULT-P1-PACK-2026-11-27.md §5）：
 * **两者都能产出下载 ⇒ 这是加固，不是修 bug。** 若只有 B 能下载，
 * 那才叫修 bug，回执必须改口径。
 *
 * 注意：下载事件挂在 **page** 上（context 级不派发），这是踩过的坑。
 */

import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve, dirname, join } from "node:path";
import { launchGuardedContext } from "../profile-lock.mjs";
import { assertCandidatesAllowed } from "../platform-freeze.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const EXT_DIR = resolve(HERE, "../../../dist");
const REPO = resolve(HERE, "../../../..");
const PROFILE = resolve(HERE, "../.runtime/download-ab-profile");
const OUT = join(REPO, "collaboration/results/real-machine-runs/evidence/download-json-ab-2026-11-27.json");
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

mkdirSync(PROFILE, { recursive: true });

/**
 * 老写法：锚点是游离节点，点完立刻 revoke。
 * 与换之前 `pack-editor.js` 里的实现逐字一致。
 */
const OLD_IMPL = `
(() => {
  const blob = new Blob([JSON.stringify({ probe: "A", at: Date.now() })], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "download-ab-old.json";
  a.click();
  URL.revokeObjectURL(url);
  return "clicked";
})()
`;

/** 新写法：挂进 body、remove、推迟 revoke。与当前实现一致。 */
const NEW_IMPL = `
(() => {
  const blob = new Blob([JSON.stringify({ probe: "B", at: Date.now() })], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "download-ab-new.json";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return "clicked";
})()
`;

async function runOnce(context, extId, label, script) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extId}/pack-editor.html`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(600);
  const downloadPromise = page.waitForEvent("download", { timeout: 8000 }).catch(() => null);
  const returned = await page.evaluate(script);
  const download = await downloadPromise;
  let filename = null;
  if (download) {
    filename = download.suggestedFilename();
    await download.path().catch(() => null);
  }
  await page.close();
  return { variant: label, returned, downloaded: !!download, filename };
}

async function main() {
  if (!isMain) return;
  assertCandidatesAllowed([], { allowFrozen: false });

  const context = await launchGuardedContext(
    chromium,
    PROFILE,
    {
      headless: false,
      ignoreDefaultArgs: ["--disable-extensions"],
      args: [
        "--enable-unsafe-extension-debugging",
        `--disable-extensions-except=${EXT_DIR}`,
        `--load-extension=${EXT_DIR}`,
        "--no-first-run",
        "--no-default-browser-check",
      ],
    },
    { purpose: "download-json-ab" },
  );

  let extId = null;
  for (let i = 0; i < 20 && !extId; i++) {
    for (const sw of context.serviceWorkers()) {
      const m = sw.url().match(/chrome-extension:\/\/([^/]+)/);
      if (m) {
        extId = m[1];
        break;
      }
    }
    if (!extId) await new Promise((r) => setTimeout(r, 500));
  }
  if (!extId) throw new Error("拿不到扩展 id，探针无法进行");

  // 每轮跑两次，排除「第一次能下、第二次不能」这种偶发。
  const results = [];
  for (let round = 0; round < 2; round++) {
    results.push(await runOnce(context, extId, `A-old-round${round + 1}`, OLD_IMPL));
    results.push(await runOnce(context, extId, `B-new-round${round + 1}`, NEW_IMPL));
  }

  const oldOk = results.filter((r) => r.variant.startsWith("A-")).every((r) => r.downloaded);
  const newOk = results.filter((r) => r.variant.startsWith("B-")).every((r) => r.downloaded);
  const conclusion =
    oldOk && newOk
      ? "两种写法都能下载 ⇒ 本次改动是加固，不是修 bug"
      : newOk && !oldOk
        ? "只有新写法能下载 ⇒ 本次改动确实是修 bug，回执必须改口径"
        : "至少一种写法没能下载 ⇒ 结论不成立，不许下判断";

  const payload = {
    at: new Date().toISOString(),
    extId,
    rounds: 2,
    results,
    oldAllDownloaded: oldOk,
    newAllDownloaded: newOk,
    conclusion,
  };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, `${JSON.stringify(payload, null, 2)}\n`);
  console.log(JSON.stringify(payload, null, 2));

  await context.close();
  if (!newOk) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
