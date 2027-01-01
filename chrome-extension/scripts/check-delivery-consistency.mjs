#!/usr/bin/env node
/**
 * 交付包 ↔ 源码 / 构建产物一致性检查（2026-12-19，第七/八条阻塞缺陷）。
 *
 * ## 它防的是什么
 *
 * 交付包 `W-D2-delivery-2026-12-17` 曾出现「交付包 `popup.html` 的运行提示
 * 含 `Duck.ai`，而仓库源码 `public/popup.html` 与 `dist/popup.html` 不含」的
 * 构建漂移：当时是手工改交付包里的文件、没有回写仓库源文件，也没有任何检查
 * 能把两边对起来。结果用户看到的界面与源码审计不一致，后续修复/发布有回归风险。
 *
 * ## 口径（为什么不是直接比 dist 与交付包的全文件 hash）
 *
 * 交付包是**降噪副本**：注释被剥离、3 个 `.map` 被删、manifest 的 `_comment_*`
 * 键被删；而且工作树可以领先于交付包（例如 12-18/12-19 的六条缺陷修复）。
 * 因此同名文件逐字节 hash 天然不同，不能拿来判一致性。本检查改为三层：
 *
 *   1. **关键文案**：`popup.html` 的 `#pack-run-hint` 文案在
 *      源码 `public/`、构建产物 `dist/`、交付包 `FOR-TESTER/extension/` 三处必须一致，
 *      且包含约定的站点关键字（默认 `Duck.ai`）；
 *   2. **manifest 版本号**：源码 `manifest.json`、`dist/manifest.json`、交付包
 *      `manifest.json` 三处 `version` 必须一致；
 *   3. **关键文件 hash**：
 *      - 源码 `public/<file>` ↔ 构建产物 `dist/<file>` 逐字节 SHA-256 必须一致
 *        （防「改了源文件忘了重建 dist」）；
 *      - 交付清单 `*.manifest.json` 里记录的关键文件 SHA-256 / 字节数与交付包
 *        实际文件必须一致，且 zip 的 SHA-256 与清单 `zip.sha256` 一致
 *        （防手工改交付包文件、或目录与 zip 不同步）。
 *
 * ## 用法
 *
 *   node chrome-extension/scripts/check-delivery-consistency.mjs
 *   node chrome-extension/scripts/check-delivery-consistency.mjs --delivery <交付包名或zip/目录路径>
 *   node chrome-extension/scripts/check-delivery-consistency.mjs --json
 *
 * 默认自动寻找 `collaboration/results/external-user/` 下最新的
 * `W-D2-delivery-*.zip`；在工作树里运行时会通过 `git rev-parse --git-common-dir`
 * 回退到主仓库目录查找（交付包目录在主目录、且被 .gitignore 忽略）。
 * **外发附件包（`*-FOR-TESTER.zip`）不参与自动发现** —— 它只含 `FOR-TESTER/` 一层，
 * 既没有同名解压目录也没有交付清单，按名字取「最新」时它必排在完整包之后，
 * 选中它只会误报「找不到交付包目录」。
 *
 * 不一致时明确打印是哪一项、哪一侧、期望/实际值，并以退出码 1 结束。
 */

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_EXTENSION_ROOT = resolve(SCRIPT_DIR, "..");

/** 源码与 dist 之间应当逐字节一致的 key 文件（由 static-assets.cjs 原样复制）。 */
const KEY_BUILD_FILES = ["popup.html", "popup.js", "theme.css"];

/** 交付包里需要单独点名校验 hash 的关键文件（相对交付包根目录）。 */
const KEY_DELIVERY_FILES = [
  "FOR-TESTER/extension/popup.html",
  "FOR-TESTER/extension/manifest.json",
  "FOR-TESTER/extension/popup.js",
  "FOR-TESTER/extension/content-script.js",
  "FOR-TESTER/extension/service-worker.js",
];

/** 弹窗运行提示必须包含的关键文案契约（用户裁定「保持 Duck.ai」）。 */
const REQUIRED_HINT_TOKENS = ["Duck.ai"];

/**
 * 外发附件包的包名后缀。
 *
 * 外发附件包（`W-D2-delivery-<日期>-FOR-TESTER.zip`）是从完整交付包派生的**外发副本**：
 * 只装 `FOR-TESTER/` 一层，既没有同名解压目录也没有 `<包名>.manifest.json` 交付清单。
 * 按名字取「最新」时它恒排在完整包之后 ⇒ 自动发现会选中它 ⇒ 报「找不到交付包目录」。
 *
 * 这里只把「外发附件包」从候选里剔掉；完整包的判据（14 项检查）一律不变。
 */
const ATTACHMENT_PACKAGE_SUFFIX = "-FOR-TESTER";

const HINT_ID = "pack-run-hint";

/**
 * 计算文件 SHA-256；文件不存在返回 null。
 * @param {string} filePath
 * @returns {string|null}
 */
function sha256File(filePath) {
  if (!existsSync(filePath)) return null;
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

/**
 * 读 JSON；解析失败返回 { error }。
 * @param {string} filePath
 * @returns {{ value: any }|{ error: string }}
 */
function readJsonSafe(filePath) {
  if (!existsSync(filePath)) return { error: `文件不存在：${filePath}` };
  try {
    return { value: JSON.parse(readFileSync(filePath, "utf-8")) };
  } catch (error) {
    return { error: `JSON 解析失败 ${filePath}: ${error.message}` };
  }
}

/**
 * 从 HTML 里抽取 `#pack-run-hint` 的纯文本（去标签、解码常见实体、折叠空白）。
 * @param {string} html
 * @returns {string|null}
 */
export function extractRunHintText(html) {
  const match = new RegExp(
    `<p\\b[^>]*\\bid\\s*=\\s*["']${HINT_ID}["'][^>]*>([\\s\\S]*?)<\\/p>`,
  ).exec(String(html || ""));
  if (!match) return null;
  const text = match[1]
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  return text || null;
}

/**
 * 列出候选的 external-user 目录：当前仓库根 + git 公共目录所属的主仓库根。
 * @param {string} repoRoot
 * @returns {string[]}
 */
function candidateExternalUserRoots(repoRoot) {
  const roots = [join(repoRoot, "collaboration", "results", "external-user")];
  try {
    const common = execFileSync("git", ["rev-parse", "--git-common-dir"], {
      cwd: repoRoot,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (common) {
      const commonRoot = dirname(resolve(repoRoot, common));
      const mainCandidate = join(commonRoot, "collaboration", "results", "external-user");
      if (!roots.includes(mainCandidate)) roots.push(mainCandidate);
    }
  } catch {
    // 不是 git 仓库 / git 不可用：只用当前仓库根
  }
  return roots;
}

/**
 * 自动找最新的 `W-D2-delivery-*.zip`（**外发附件包除外**）。
 *
 * 候选 = 完整交付包（解压目录 + 交付清单齐全）；外发附件包 `*-FOR-TESTER.zip`
 * 不是交付包，不参与候选。
 *
 * @param {string[]} roots
 * @returns {{name: string, dirPath: string, zipPath: string, manifestPath: string}|null}
 */
function discoverLatestDelivery(roots) {
  const found = [];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const name of readdirSync(root)) {
      if (!/^W-D2-delivery-.*\.zip$/.test(name)) continue;
      const stem = name.replace(/\.zip$/, "");
      // 外发附件包（只含 FOR-TESTER/）不是交付包：没有解压目录、没有交付清单。
      if (stem.toUpperCase().endsWith(ATTACHMENT_PACKAGE_SUFFIX.toUpperCase())) continue;
      const zipPath = join(root, name);
      const stemPath = zipPath.replace(/\.zip$/, "");
      found.push({
        name: stem,
        dirPath: stemPath,
        zipPath,
        manifestPath: `${stemPath}.manifest.json`,
      });
    }
  }
  found.sort((a, b) => a.name.localeCompare(b.name));
  return found.length ? found[found.length - 1] : null;
}

/**
 * 解析 `--delivery` 参数（名字 / 目录 / zip 路径）。
 * @param {string} spec
 * @param {string[]} roots
 * @returns {{name: string, dirPath: string, zipPath: string, manifestPath: string}}
 */
function resolveDeliverySpec(spec, roots) {
  const candidates = [];
  if (isAbsolute(spec)) candidates.push(spec);
  else {
    candidates.push(resolve(process.cwd(), spec));
    for (const root of roots) candidates.push(join(root, spec));
  }
  let hit = null;
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      hit = candidate;
      break;
    }
  }
  if (!hit) {
    // 名字形式（W-D2-delivery-2026-12-17）即使目录不在也允许，后面会报缺失
    const fallbackRoot = roots.find((r) => existsSync(r));
    hit = fallbackRoot ? join(fallbackRoot, spec) : resolve(process.cwd(), spec);
  }
  if (hit.endsWith(".zip")) {
    const dirPath = hit.replace(/\.zip$/, "");
    return {
      name: basename(dirPath),
      dirPath,
      zipPath: hit,
      manifestPath: `${dirPath}.manifest.json`,
    };
  }
  return {
    name: basename(hit),
    dirPath: hit,
    zipPath: `${hit}.zip`,
    manifestPath: `${hit}.manifest.json`,
  };
}

/**
 * 执行一致性检查。
 *
 * @param {object} [options]
 * @param {string} [options.extensionRoot] chrome-extension 根目录
 * @param {string} [options.repoRoot] 仓库根目录（默认 extensionRoot 的上一级）
 * @param {string} [options.deliveryRoot] external-user 目录（覆盖自动发现）
 * @param {string} [options.deliveryPath] 指定的交付包（名字 / 目录 / zip 路径）
 * @param {string} [options.deliveryDirPath] 直接指定交付包解压目录（测试用）
 * @param {string} [options.deliveryZipPath] 直接指定 zip 路径（测试用）
 * @param {string} [options.deliveryManifestPath] 直接指定清单路径（测试用）
 * @param {string[]} [options.requiredHintTokens] 运行提示必须包含的关键字
 * @returns {{ok: boolean, packageName: string|null, extensionRoot: string,
 *   delivery: object|null, checks: Array<object>, failures: Array<object>}}
 */
export function checkDeliveryConsistency(options = {}) {
  const extensionRoot = resolve(options.extensionRoot || DEFAULT_EXTENSION_ROOT);
  const repoRoot = resolve(options.repoRoot || dirname(extensionRoot));
  const roots = options.deliveryRoot
    ? [resolve(options.deliveryRoot)]
    : candidateExternalUserRoots(repoRoot);

  let delivery;
  if (options.deliveryDirPath || options.deliveryZipPath || options.deliveryManifestPath) {
    const dirPath = resolve(
      options.deliveryDirPath ||
        (options.deliveryZipPath ? options.deliveryZipPath.replace(/\.zip$/, "") : ""),
    );
    const zipPath = resolve(options.deliveryZipPath || `${dirPath}.zip`);
    const manifestPath = resolve(options.deliveryManifestPath || `${dirPath}.manifest.json`);
    delivery = { name: basename(dirPath), dirPath, zipPath, manifestPath };
  } else if (options.deliveryPath) {
    delivery = resolveDeliverySpec(options.deliveryPath, roots);
  } else {
    delivery = discoverLatestDelivery(roots);
  }

  const result = {
    ok: true,
    packageName: delivery?.name ?? null,
    extensionRoot,
    delivery,
    checks: [],
    failures: [],
  };
  const add = (id, ok, message, detail) => {
    const check = { id, ok, message, ...(detail !== undefined ? { detail } : {}) };
    result.checks.push(check);
    if (!ok) {
      result.ok = false;
      result.failures.push(check);
    }
  };

  if (!delivery || !existsSync(delivery.dirPath)) {
    add(
      "delivery-package",
      false,
      `找不到交付包目录：${delivery?.dirPath || "(未发现完整交付包 W-D2-delivery-*.zip)"}`,
      `已查找：${roots.join(", ")}；外发附件包 *${ATTACHMENT_PACKAGE_SUFFIX}.zip 不计入（只含 FOR-TESTER/，无解压目录与交付清单）；可用 --delivery <名字|目录|zip> 指定。`,
    );
    return result;
  }

  const requiredTokens = Array.isArray(options.requiredHintTokens)
    ? options.requiredHintTokens
    : REQUIRED_HINT_TOKENS;
  const sourcePopup = join(extensionRoot, "public", "popup.html");
  const distPopup = join(extensionRoot, "dist", "popup.html");
  const deliveryPopup = join(delivery.dirPath, "FOR-TESTER", "extension", "popup.html");

  // ── 1. popup.html 关键文案 ──────────────────────────────────────────
  const hintSides = {
    source: sourcePopup,
    dist: distPopup,
    delivery: deliveryPopup,
  };
  const hints = {};
  const hintMissing = [];
  for (const [side, filePath] of Object.entries(hintSides)) {
    if (!existsSync(filePath)) {
      hintMissing.push(`${side}=${filePath}(文件不存在)`);
      continue;
    }
    const text = extractRunHintText(readFileSync(filePath, "utf-8"));
    if (!text) hintMissing.push(`${side}=${filePath}(缺少 #${HINT_ID})`);
    else hints[side] = text;
  }
  if (hintMissing.length) {
    add(
      `${HINT_ID}-exists`,
      false,
      `popup.html 的 #${HINT_ID} 关键文案缺失：${hintMissing.join("；")}`,
      `检查的文件：${JSON.stringify(hintSides)}`,
    );
  } else {
    const values = [hints.source, hints.dist, hints.delivery];
    const same = values.every((value) => value === values[0]);
    add(
      `${HINT_ID}-equal`,
      same,
      same
        ? `popup.html #${HINT_ID} 关键文案在三处一致（长度 ${hints.source.length}）`
        : `popup.html #${HINT_ID} 关键文案不一致：` +
            `源码 = ${JSON.stringify(hints.source)}；` +
            `构建产物 = ${JSON.stringify(hints.dist)}；` +
            `交付包 = ${JSON.stringify(hints.delivery)}`,
      same ? undefined : hintSides,
    );

    const missingTokens = [];
    for (const token of requiredTokens) {
      if (!hints.source.includes(token)) missingTokens.push(`source 缺 ${token}`);
      if (!hints.dist.includes(token)) missingTokens.push(`dist 缺 ${token}`);
      if (!hints.delivery.includes(token)) missingTokens.push(`delivery 缺 ${token}`);
    }
    add(
      `${HINT_ID}-required-tokens`,
      missingTokens.length === 0,
      missingTokens.length === 0
        ? `popup.html #${HINT_ID} 包含关键文案契约：${requiredTokens.join(", ")}`
        : `popup.html #${HINT_ID} 缺少约定的关键文案：${missingTokens.join("；")}`,
    );
  }

  // ── 2. manifest 版本号 ──────────────────────────────────────────────
  const manifestSides = {
    source: join(extensionRoot, "manifest.json"),
    dist: join(extensionRoot, "dist", "manifest.json"),
    delivery: join(delivery.dirPath, "FOR-TESTER", "extension", "manifest.json"),
  };
  const versions = {};
  const manifestErrors = [];
  for (const [side, filePath] of Object.entries(manifestSides)) {
    const parsed = readJsonSafe(filePath);
    if (parsed.error) manifestErrors.push(`${side}=${parsed.error}`);
    else versions[side] = parsed.value?.version;
  }
  if (manifestErrors.length) {
    add("manifest-version", false, `读取 manifest 失败：${manifestErrors.join("；")}`);
  } else {
    const { source: sv, dist: dv, delivery: lv } = versions;
    const same = Boolean(sv) && sv === dv && sv === lv;
    add(
      "manifest-version",
      same,
      same
        ? `manifest 版本号三处一致：${sv}`
        : `manifest 版本号不一致：source=${sv ?? "(缺失)"} dist=${dv ?? "(缺失)"} delivery=${lv ?? "(缺失)"}`,
      same ? undefined : manifestSides,
    );
  }

  // ── 3a. 源码 ↔ 构建产物关键文件 hash ────────────────────────────────
  for (const file of KEY_BUILD_FILES) {
    const srcPath = join(extensionRoot, "public", file);
    const distPath = join(extensionRoot, "dist", file);
    const srcHash = sha256File(srcPath);
    const distHash = sha256File(distPath);
    if (!srcHash || !distHash) {
      add(
        `build-hash:${file}`,
        false,
        `关键文件缺失：${file}（public=${srcHash ? "ok" : "缺失"}，dist=${distHash ? "ok" : "缺失"}）`,
      );
      continue;
    }
    const same = srcHash === distHash;
    add(
      `build-hash:${file}`,
      same,
      same
        ? `${file} 源码与 dist 的 SHA-256 一致（${srcHash.slice(0, 12)}…）`
        : `${file} 构建产物 hash 与源码不一致：public=${srcHash} dist=${distHash}`,
      same ? undefined : { source: srcPath, dist: distPath },
    );
  }

  // ── 3b. 交付清单 ↔ 交付包关键文件 hash + zip hash ───────────────────
  const manifestParsed = readJsonSafe(delivery.manifestPath);
  if (manifestParsed.error) {
    add("delivery-manifest", false, `读取交付清单失败：${manifestParsed.error}`);
  } else {
    const manifest = manifestParsed.value;
    const entries = Array.isArray(manifest?.files) ? manifest.files : [];
    const byPath = new Map(entries.map((entry) => [entry.path, entry]));
    add(
      "delivery-manifest",
      entries.length > 0,
      entries.length > 0
        ? `交付清单可读：${entries.length} 个文件条目（${delivery.manifestPath}）`
        : `交付清单没有 files 数组：${delivery.manifestPath}`,
    );

    for (const relPath of KEY_DELIVERY_FILES) {
      const entry = byPath.get(relPath);
      const actualPath = join(delivery.dirPath, relPath);
      const actualHash = sha256File(actualPath);
      if (!entry) {
        add(
          `delivery-hash:${relPath}`,
          false,
          `交付清单缺少关键文件条目：${relPath}`,
        );
      } else if (!actualHash) {
        add(
          `delivery-hash:${relPath}`,
          false,
          `交付包缺少关键文件：${actualPath}`,
        );
      } else {
        const same = actualHash === entry.sha256;
        add(
          `delivery-hash:${relPath}`,
          same,
          same
            ? `${relPath} hash 与交付清单一致（${actualHash.slice(0, 12)}…）`
            : `${relPath} 的实际 hash 与交付清单不一致：清单=${entry.sha256} 实际=${actualHash}`,
        );
      }
    }

    // 清单里其余文件也校验一遍（聚合输出，发现任何手工改动）
    const otherMismatches = [];
    for (const entry of entries) {
      if (KEY_DELIVERY_FILES.includes(entry.path)) continue;
      const actualPath = join(delivery.dirPath, entry.path);
      const actualHash = sha256File(actualPath);
      if (!actualHash) {
        otherMismatches.push(`${entry.path} 缺失`);
      } else if (actualHash !== entry.sha256) {
        otherMismatches.push(
          `${entry.path} 清单=${String(entry.sha256).slice(0, 12)}… 实际=${actualHash.slice(0, 12)}…`,
        );
      }
    }
    add(
      "delivery-other-files-hash",
      otherMismatches.length === 0,
      otherMismatches.length === 0
        ? `交付清单其余 ${Math.max(entries.length - KEY_DELIVERY_FILES.length, 0)} 个文件 hash 全部一致`
        : `交付包其他文件与清单不一致：${otherMismatches.join("；")}`,
    );

    // zip hash
    const expectedZipHash = manifest?.zip?.sha256;
    const zipPath = existsSync(delivery.zipPath)
      ? delivery.zipPath
      : manifest?.zip?.path
        ? join(dirname(delivery.dirPath), manifest.zip.path)
        : delivery.zipPath;
    const actualZipHash = sha256File(zipPath);
    if (!expectedZipHash || !actualZipHash) {
      add(
        "delivery-zip-hash",
        false,
        `交付 zip 校验失败：清单 zip.sha256=${expectedZipHash || "(缺失)"} 实际=${actualZipHash || `(找不到 ${zipPath})`}`,
      );
    } else {
      const same = expectedZipHash === actualZipHash;
      add(
        "delivery-zip-hash",
        same,
        same
          ? `交付 zip SHA-256 与清单一致（${actualZipHash.slice(0, 12)}…）`
          : `交付 zip SHA-256 与清单不一致：清单=${expectedZipHash} 实际=${actualZipHash}`,
      );
    }
  }

  return result;
}

/**
 * CLI 输出与退出码。
 * @param {string[]} argv
 * @returns {number} 退出码
 */
function runCli(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--json") opts.json = true;
    else if (arg === "--delivery") opts.deliveryPath = argv[++i];
    else if (arg === "--delivery-root") opts.deliveryRoot = argv[++i];
    else if (arg === "--extension-root") opts.extensionRoot = argv[++i];
    else {
      console.error(`未知参数：${arg}（用 --help 查看用法）`);
      return 2;
    }
  }
  if (opts.help) {
    console.log(
      [
        "用法：node chrome-extension/scripts/check-delivery-consistency.mjs [选项]",
        "  --delivery <名字|目录|zip路径>  指定交付包（默认自动选最新的 W-D2-delivery-*.zip）",
        "  --delivery-root <目录>         external-user 目录（默认自动发现）",
        "  --extension-root <目录>        chrome-extension 根目录（默认脚本上一级）",
        "  --json                         输出 JSON 结果",
      ].join("\n"),
    );
    return 0;
  }

  const result = checkDeliveryConsistency(opts);
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(
      `交付一致性检查 — 扩展=${result.extensionRoot} 交付包=${result.packageName || "(未找到)"}`,
    );
    for (const check of result.checks) {
      console.log(`  [${check.ok ? "PASS" : "FAIL"}] ${check.id}: ${check.message}`);
      if (!check.ok && check.detail && typeof check.detail === "string") {
        console.log(`         ${check.detail}`);
      }
    }
    if (result.ok) {
      console.log(`\n✅ 一致性检查通过（${result.checks.length} 项全部一致）`);
    } else {
      console.error(`\n❌ 一致性检查失败：${result.failures.length} 项不一致`);
      for (const failure of result.failures) {
        console.error(`   - ${failure.id}: ${failure.message}`);
      }
    }
  }
  return result.ok ? 0 : 1;
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  process.exitCode = runCli(process.argv.slice(2));
}
