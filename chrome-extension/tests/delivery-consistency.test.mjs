/**
 * 交付包 ↔ 源码 / 构建产物一致性检查的守护（2026-12-19，第八条阻塞缺陷）。
 *
 * ## 它守的是什么
 *
 * 交付包 `W-D2-delivery-2026-12-17` 的 `popup.html` 运行提示含 `Duck.ai`，
 * 而仓库源文件与 `dist/` 不含 —— 交付包被手工改过、源文件却没跟上，也没有任何
 * 检查能把两边对起来。`scripts/check-delivery-consistency.mjs` 负责把这件事变
 * 成可重复运行的检查：
 *   - popup.html 关键文案（#pack-run-hint）三处一致且包含约定关键字；
 *   - manifest 版本号三处一致；
 *   - 关键文件 hash：源码↔dist、交付清单↔交付文件、交付清单↔zip。
 *
 * 本测试用临时目录夹具验证「一致时通过、漂移时明确报错并非零退出」，
 * 并额外对真实工作树 + 真实交付包跑一遍（默认自动发现最新 W-D2-delivery-*.zip）。
 *
 * 自动发现这一层另有一条守护：**外发附件包**（`*-FOR-TESTER.zip`，只含 `FOR-TESTER/`）
 * 与完整交付包同名目录并存时，自动发现必须选完整包 —— 否则按名字取「最新」会选中
 * 附件包，而附件包既没有解压目录也没有交付清单 ⇒ 长期误报「找不到交付包目录」。
 *
 * 用法：node --test tests/delivery-consistency.test.mjs
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  checkDeliveryConsistency,
  extractRunHintText,
} from "../scripts/check-delivery-consistency.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = resolve(HERE, "..", "scripts", "check-delivery-consistency.mjs");

const GOOD_HINT =
  "AI 步骤会把提示词发到<b>当前标签页</b>：请先打开一个受支持的 AI 站点（如腾讯元宝 / 智谱清言 / 文心一言 / DeepSeek / Duck.ai 等），再从那个页面上运行。";
const OLD_HINT =
  "AI 步骤会把提示词发到<b>当前标签页</b>：请先打开一个受支持的 AI 站点（腾讯元宝 / 智谱清言 / 文心一言 / DeepSeek），再从那个页面上运行。";

function hintHtml(hint) {
  return `<!doctype html><html><body><p class="action-hint" id="pack-run-hint" data-testid="pack-run-hint">${hint}</p></body></html>`;
}

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function writeFile(filePath, content) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, content);
}

function listFilesRecursive(dir, base = dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) listFilesRecursive(full, base, out);
    else out.push(full.slice(base.length + 1).split("\\").join("/"));
  }
  return out.sort();
}

/** 重算交付清单（文件 bytes/sha256 + zip sha256），用于制造「只漂移某一项」的夹具。 */
function writeDeliveryManifest(deliveryDir, zipPath) {
  const files = listFilesRecursive(deliveryDir).map((relPath) => {
    const buf = readFileSync(join(deliveryDir, relPath));
    return { path: relPath, bytes: buf.length, sha256: sha256(buf) };
  });
  const zipBuf = readFileSync(zipPath);
  const manifestPath = `${deliveryDir}.manifest.json`;
  writeFile(
    manifestPath,
    JSON.stringify(
      {
        generated_at: "2026-12-19T00:00:00+08:00",
        source_extension: "chrome-extension/dist",
        files,
        zip: {
          path: zipPath.split("/").pop(),
          bytes: zipBuf.length,
          sha256: sha256(zipBuf),
        },
      },
      null,
      2,
    ),
  );
  return manifestPath;
}

/**
 * 建一套一致的临时工作树 + 交付包夹具。
 * @returns {object}
 */
function makeFixture() {
  const root = mkdtempSync(join(tmpdir(), "delivery-consistency-"));
  const extensionRoot = join(root, "chrome-extension");
  const publicDir = join(extensionRoot, "public");
  const distDir = join(extensionRoot, "dist");

  // 源码
  writeFile(join(extensionRoot, "manifest.json"), JSON.stringify({ version: "1.0.0" }));
  writeFile(join(publicDir, "popup.html"), hintHtml(GOOD_HINT));
  writeFile(join(publicDir, "popup.js"), "console.log('popup');\n");
  writeFile(join(publicDir, "theme.css"), "body { color: #111; }\n");

  // 构建产物（一致）
  writeFile(join(distDir, "manifest.json"), JSON.stringify({ version: "1.0.0" }));
  writeFile(join(distDir, "popup.html"), hintHtml(GOOD_HINT));
  writeFile(join(distDir, "popup.js"), "console.log('popup');\n");
  writeFile(join(distDir, "theme.css"), "body { color: #111; }\n");

  // 交付包（降噪副本，内容里有不同的注释/格式是正常的）
  const deliveryRoot = join(root, "collaboration", "results", "external-user");
  const deliveryDir = join(deliveryRoot, "W-D2-delivery-2099-01-01");
  writeFile(
    join(deliveryDir, "FOR-TESTER", "extension", "popup.html"),
    `<!-- stripped comment -->\n${hintHtml(GOOD_HINT)}\n`,
  );
  writeFile(
    join(deliveryDir, "FOR-TESTER", "extension", "manifest.json"),
    JSON.stringify({ version: "1.0.0" }),
  );
  writeFile(
    join(deliveryDir, "FOR-TESTER", "extension", "popup.js"),
    "console.log('popup'); // stripped\n",
  );
  writeFile(
    join(deliveryDir, "FOR-TESTER", "extension", "content-script.js"),
    "console.log('cs');\n",
  );
  writeFile(
    join(deliveryDir, "FOR-TESTER", "extension", "service-worker.js"),
    "console.log('sw');\n",
  );
  writeFile(join(deliveryDir, "FOR-HOST", "NOTES.md"), "# notes\n");
  const zipPath = `${deliveryDir}.zip`;
  writeFile(zipPath, "dummy-zip-bytes");
  const manifestPath = writeDeliveryManifest(deliveryDir, zipPath);

  const options = {
    extensionRoot,
    repoRoot: root,
    deliveryDirPath: deliveryDir,
    deliveryZipPath: zipPath,
    deliveryManifestPath: manifestPath,
  };
  return { root, extensionRoot, publicDir, distDir, deliveryDir, zipPath, manifestPath, options };
}

test("extractRunHintText 能取出带 <b> 的完整文案（不会在第一个闭合标签截断）", () => {
  const text = extractRunHintText(hintHtml(GOOD_HINT));
  assert.ok(text.includes("Duck.ai"), `文本应包含 Duck.ai，实际：${text}`);
  assert.match(text, /再从那个页面上运行/);
  assert.equal(extractRunHintText("<p>没有 id</p>"), null);
});

test("★ 一致时通过：临时夹具全部检查 PASS", () => {
  const fx = makeFixture();
  try {
    const result = checkDeliveryConsistency(fx.options);
    assert.equal(result.ok, true, `应全部一致：${JSON.stringify(result.failures, null, 2)}`);
    assert.equal(result.packageName, "W-D2-delivery-2099-01-01");
    for (const check of result.checks) {
      assert.equal(check.ok, true, `${check.id} 应 PASS：${check.message}`);
    }
    assert.ok(result.checks.some((c) => c.id === "pack-run-hint-equal"));
    assert.ok(result.checks.some((c) => c.id === "manifest-version"));
    assert.ok(result.checks.some((c) => c.id === "build-hash:popup.html"));
    assert.ok(result.checks.some((c) => c.id === "delivery-hash:FOR-TESTER/extension/popup.html"));
    assert.ok(result.checks.some((c) => c.id === "delivery-zip-hash"));
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("★★ popup.html 关键文案漂移（源码缺 Duck.ai / dist 与交付包有）⇒ 明确报出 #pack-run-hint 不一致", () => {
  const fx = makeFixture();
  try {
    // 复现 2026-12-17 漂移现场：源码是旧文案，dist 与交付包已是新文案
    writeFile(join(fx.publicDir, "popup.html"), hintHtml(OLD_HINT));
    const result = checkDeliveryConsistency(fx.options);

    assert.equal(result.ok, false);
    const hintFailure = result.failures.find((f) => f.id === "pack-run-hint-equal");
    assert.ok(
      hintFailure,
      `必须报出 #pack-run-hint 文案不一致，实际 failures：${JSON.stringify(result.failures, null, 2)}`,
    );
    assert.match(hintFailure.message, /源码/);
    assert.match(hintFailure.message, /交付包/);
    assert.match(hintFailure.message, /Duck\.ai/, "要能看出是哪一侧缺/多了 Duck.ai 文案");
    assert.ok(
      result.failures.some((f) => f.id === "pack-run-hint-required-tokens"),
      "缺少约定关键字也要单独报出来",
    );
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("★★ manifest 版本号漂移 ⇒ 报出三处版本差异", () => {
  const fx = makeFixture();
  try {
    writeFile(
      join(fx.deliveryDir, "FOR-TESTER", "extension", "manifest.json"),
      JSON.stringify({ version: "1.0.1" }),
    );
    writeDeliveryManifest(fx.deliveryDir, fx.zipPath);

    const result = checkDeliveryConsistency(fx.options);
    assert.equal(result.ok, false);
    const failure = result.failures.find((f) => f.id === "manifest-version");
    assert.ok(failure, `必须报 manifest-version：${JSON.stringify(result.failures)}`);
    assert.match(failure.message, /source=1\.0\.0/);
    assert.match(failure.message, /dist=1\.0\.0/);
    assert.match(failure.message, /delivery=1\.0\.1/);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("★★ 关键文件 hash 漂移：dist 陈旧 / 交付文件被改 / zip 被改，三种都能报出", () => {
  // 1) dist 与源码不一致（改了源忘了重建）
  const fx1 = makeFixture();
  try {
    writeFile(join(fx1.distDir, "popup.js"), "console.log('stale');\n");
    const result = checkDeliveryConsistency(fx1.options);
    assert.equal(result.ok, false);
    const failure = result.failures.find((f) => f.id === "build-hash:popup.js");
    assert.ok(failure, `必须报 build-hash:popup.js：${JSON.stringify(result.failures)}`);
    assert.match(failure.message, /public=/);
    assert.match(failure.message, /dist=/);
  } finally {
    rmSync(fx1.root, { recursive: true, force: true });
  }

  // 2) 交付包文件被手工改过、清单没更新
  const fx2 = makeFixture();
  try {
    writeFile(
      join(fx2.deliveryDir, "FOR-TESTER", "extension", "popup.js"),
      "console.log('hand-edited');\n",
    );
    const result = checkDeliveryConsistency(fx2.options);
    assert.equal(result.ok, false);
    const failure = result.failures.find(
      (f) => f.id === "delivery-hash:FOR-TESTER/extension/popup.js",
    );
    assert.ok(failure, `必须报 delivery-hash:...popup.js：${JSON.stringify(result.failures)}`);
    assert.match(failure.message, /清单=/);
    assert.match(failure.message, /实际=/);
  } finally {
    rmSync(fx2.root, { recursive: true, force: true });
  }

  // 3) zip 与清单记录的 hash 不一致
  const fx3 = makeFixture();
  try {
    writeFile(fx3.zipPath, "tampered-zip-bytes");
    const result = checkDeliveryConsistency(fx3.options);
    assert.equal(result.ok, false);
    assert.ok(
      result.failures.some((f) => f.id === "delivery-zip-hash"),
      `必须报 delivery-zip-hash：${JSON.stringify(result.failures)}`,
    );
  } finally {
    rmSync(fx3.root, { recursive: true, force: true });
  }
});

test("★★ CLI：一致时 exit 0，不一致时明确报错并以非零退出", () => {
  const fx = makeFixture();
  try {
    const okRun = spawnSync(
      process.execPath,
      [SCRIPT, "--extension-root", fx.extensionRoot, "--delivery", fx.deliveryDir],
      { encoding: "utf-8" },
    );
    assert.equal(okRun.status, 0, `一致时应 exit 0：\n${okRun.stdout}\n${okRun.stderr}`);
    assert.match(okRun.stdout, /一致性检查通过/);

    // 制造丢弃：改交付包 popup.js 且不更新清单
    writeFile(
      join(fx.deliveryDir, "FOR-TESTER", "extension", "popup.js"),
      "console.log('drift');\n",
    );
    const badRun = spawnSync(
      process.execPath,
      [SCRIPT, "--extension-root", fx.extensionRoot, "--delivery", fx.deliveryDir],
      { encoding: "utf-8" },
    );
    assert.equal(badRun.status, 1, `漂移时必须非零退出：\n${badRun.stdout}\n${badRun.stderr}`);
    const output = `${badRun.stdout}\n${badRun.stderr}`;
    assert.match(output, /一致性检查失败/);
    assert.match(output, /delivery-hash:FOR-TESTER\/extension\/popup\.js/);
    assert.match(output, /清单=/);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("★★ 自动发现：完整交付包与外发附件包（只含 FOR-TESTER/）并存时不得误选附件包", () => {
  const fx = makeFixture();
  try {
    const deliveryRoot = dirname(fx.deliveryDir);
    // 外发附件包：只有 zip，没有解压目录、没有交付清单；包名排在完整包之后
    writeFile(
      join(deliveryRoot, "W-D2-delivery-2099-01-01-FOR-TESTER.zip"),
      "attachment-only-bytes",
    );

    const result = checkDeliveryConsistency({
      extensionRoot: fx.extensionRoot,
      repoRoot: fx.root,
      deliveryRoot,
    });
    assert.equal(
      result.packageName,
      "W-D2-delivery-2099-01-01",
      `自动发现必须选完整交付包，实际选中：${result.packageName}`,
    );
    assert.equal(result.ok, true, `应全部一致：${JSON.stringify(result.failures, null, 2)}`);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("★★ 自动发现：只有外发附件包时不得选它（宁可报「未发现完整交付包」）", () => {
  const fx = makeFixture();
  try {
    const deliveryRoot = dirname(fx.deliveryDir);
    // 只留下外发附件包：完整包的目录 / zip / 交付清单全部撤走
    rmSync(fx.deliveryDir, { recursive: true, force: true });
    rmSync(fx.zipPath, { force: true });
    rmSync(fx.manifestPath, { force: true });
    writeFile(
      join(deliveryRoot, "W-D2-delivery-2099-01-01-FOR-TESTER.zip"),
      "attachment-only-bytes",
    );

    const result = checkDeliveryConsistency({
      extensionRoot: fx.extensionRoot,
      repoRoot: fx.root,
      deliveryRoot,
    });
    assert.equal(result.packageName, null, "附件包不得被当成交付包选中");
    assert.equal(result.ok, false, "只存在附件包时不得判通过");
    const failure = result.failures.find((f) => f.id === "delivery-package");
    assert.ok(failure, `必须报 delivery-package：${JSON.stringify(result.failures)}`);
    assert.match(failure.message, /未发现完整交付包/);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("★ 真实工作树 + 真实交付包（自动发现最新 W-D2-delivery-*.zip）必须一致", () => {
  // 从工作树运行时通过 git common dir 回退到主仓库查找交付包
  const result = checkDeliveryConsistency();
  assert.ok(result.delivery, "应能自动发现交付包（可用 --delivery 指定）");
  assert.equal(
    result.ok,
    true,
    `真实交付一致性检查失败（${result.packageName}）：\n` +
      result.failures.map((f) => `- ${f.id}: ${f.message}`).join("\n"),
  );
});
