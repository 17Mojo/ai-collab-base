#!/usr/bin/env node
/**
 * Chrome Extension 构建脚本
 *
 * 执行两次 Vite 构建（输出到临时目录），然后合并到 dist 目录
 */

const { execSync } = require("child_process");
const { rmSync, existsSync, copyFileSync, mkdirSync, readdirSync } = require("fs");
const { resolve } = require("path");
const { pruneDist } = require("./dist-prune.cjs");

const rootDir = __dirname;
const distDir = resolve(rootDir, "dist");
const tmpDir = resolve(rootDir, ".vite-tmp");

console.log("=== Chrome Extension Build ===\n");

/**
 * 本轮真正写进 dist 的文件（相对 distDir，正斜杠）。见下方 `pruneDist`。
 * @type {Set<string>}
 */
const produced = new Set(["manifest.json"]);

// 只清临时目录：dist 留给 `pruneDist`（dist-prune.cjs）精确清理。
if (existsSync(tmpDir)) rmSync(tmpDir, { recursive: true });
console.log("[1/6] Cleaned temp directory");

// 构建 Content Script（IIFE 格式）
console.log("\n[2/6] Building Content Script (IIFE)...");
try {
  execSync("npx vite build --config vite.config.js", {
    env: { ...process.env, BUILD_TARGET: "content-script" },
    stdio: "inherit",
    cwd: rootDir,
  });
  console.log("  ✅ Content Script built");
} catch (e) {
  console.error("  ❌ Content Script build failed");
  process.exit(1);
}

// 构建 MAIN world Content Script（IIFE 格式，N72 ①）
console.log("\n[3/6] Building MAIN world Content Script (IIFE)...");
try {
  execSync("npx vite build --config vite.config.js", {
    env: { ...process.env, BUILD_TARGET: "main-world" },
    stdio: "inherit",
    cwd: rootDir,
  });
  console.log("  ✅ MAIN world Content Script built");
} catch (e) {
  console.error("  ❌ MAIN world Content Script build failed");
  process.exit(1);
}

// 构建 Service Worker（ESM 格式）
console.log("\n[4/6] Building Service Worker (ESM)...");
try {
  execSync("npx vite build --config vite.config.js", {
    env: { ...process.env, BUILD_TARGET: "service-worker" },
    stdio: "inherit",
    cwd: rootDir,
  });
  console.log("  ✅ Service Worker built");
} catch (e) {
  console.error("  ❌ Service Worker build failed");
  process.exit(1);
}

// 合并构建产物到 dist
console.log("\n[5/6] Merging build outputs...");
mkdirSync(distDir, { recursive: true });

// 复制 CS 产物
const csDir = resolve(tmpDir, "cs");
if (existsSync(csDir)) {
  for (const file of readdirSync(csDir)) {
    copyFileSync(resolve(csDir, file), resolve(distDir, file));
    produced.add(file);
  }
  console.log("  ✅ Content Script merged");
}

// 复制 MAIN world 产物
const mwDir = resolve(tmpDir, "mw");
if (existsSync(mwDir)) {
  for (const file of readdirSync(mwDir)) {
    copyFileSync(resolve(mwDir, file), resolve(distDir, file));
    produced.add(file);
  }
  console.log("  ✅ MAIN world Content Script merged");
}

// 复制 SW 产物
const swDir = resolve(tmpDir, "sw");
if (existsSync(swDir)) {
  for (const file of readdirSync(swDir)) {
    copyFileSync(resolve(swDir, file), resolve(distDir, file));
    produced.add(file);
  }
  console.log("  ✅ Service Worker merged");
}

// 复制静态资源
console.log("\n[6/6] Copying static assets...");

// manifest.json：由源 manifest **生成**（不再手写第二份 manifest.dist.json）
// 详见 static-assets.cjs 的 buildDistManifest 注释——此前改 manifest.json
// 根本不生效（复制的是另一份手写清单），两份清单还各自漂移。
const { copyStaticAssets, writeDistManifest } = require("./static-assets.cjs");
writeDistManifest({ rootDir, destDir: distDir });

// HTML / JS / 图标：复制逻辑只有 static-assets.cjs 这一份
// （此前 build.js 和 vite.config.js 各写各的文件清单，两边对不上，
//   于是代码里 getURL('public/pack-editor.html') 在产物里 404）
const copied = copyStaticAssets({ rootDir, destDir: distDir });
for (const f of [...copied.files, ...copied.icons]) produced.add(f);
console.log(`  ✅ Static assets copied (${copied.files.length} files, ${copied.icons.length} icons)`);

// 精确清理：删掉「这轮没产出」的旧文件（正常 0 个；源文件被删/改名时才会命中）。
// 整目录清空会吃掉沙箱每 turn 50 次删除的配额，把后续清理和 build 自己一起拖死 ——
// 详见本文件顶部 `pruneDist` 上的实测栈。
const staleRemoved = { removed: [], failed: [] };
pruneDist(distDir, produced, staleRemoved);
if (staleRemoved.removed.length > 0) {
  console.log(
    `  🧹 已清理 ${staleRemoved.removed.length} 个过时产物：${staleRemoved.removed.join(", ")}`,
  );
} else {
  console.log("  🧹 无过时产物");
}
if (staleRemoved.failed.length > 0) {
  // 不 exit：产物本身是对的，只是留下了壳。但必须让人看见。
  console.warn(`  ⚠️ ${staleRemoved.failed.length} 项没能清理（产物仍可用，dist 会留旧文件）：`);
  for (const f of staleRemoved.failed) console.warn(`     - ${f}`);
}

// ⚠️ 不要在这里 `rmSync(tmpDir)`。
//   那会额外花掉 25 次删除，让 build 单次就用满 50 的配额（余量为 0），
//   任何「build 之后再清理」的脚本必崩。留着由下一次 build 开头的
//   `rmSync(tmpDir)` 清 —— 稳态仍是 25 次/turn，不是 50。
console.log("  ℹ️ .vite-tmp 保留给下一次 build 开头清理（省删除配额）");

console.log("  ✅ Static assets copied");
console.log("\n=== Build Complete ===");
console.log("Output directory: dist/");
console.log("Load in Chrome: chrome://extensions → Developer mode → Load unpacked → select dist/");
