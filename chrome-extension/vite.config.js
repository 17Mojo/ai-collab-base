/**
 * Vite 构建配置 — Chrome Extension (Manifest V3)
 *
 * 构建策略：
 * - 使用两次独立构建，避免多入口代码拆分问题
 * - Service Worker: ESM 打包为单文件（Manifest V3 支持 type:module）
 * - Content Script: ESM 打包为 IIFE（Manifest V3 content_scripts 不支持 type:module）
 * - Popup/Settings: 直接复制（不参与构建）
 * - manifest.json: 复制到 dist，路径指向构建产物
 *
 * 选择器自动同步：
 * Content Script 通过 ESM import 从适配器文件导入 SELECTORS 常量，
 * Vite 构建时自动将选择器配置内联到产物中，无需手动维护两份配置。
 */

import { defineConfig } from "vite";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { copyFileSync, mkdirSync, existsSync, readdirSync, rmSync } from "fs";
import staticAssets from "./static-assets.cjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const rootDir = resolve(__dirname);
const srcDir = resolve(rootDir, "src");
const publicDir = resolve(rootDir, "public");
const distDir = resolve(rootDir, "dist");

/**
 * 复制静态资源到 dist 目录
 *
 * 实现只有一份：在 static-assets.cjs 里（build.js 也用它）。
 * 此前 build.js 和本文件各写各的文件清单，两边对不上，
 * 于是代码里 getURL('public/pack-editor.html') 在产物里 404。
 *
 * @param {string} [dest=distDir] - 目标目录
 */
function copyStaticAssets(dest = distDir) {
  // 1. manifest.json：由源 manifest 生成（不再手写第二份 manifest.dist.json）
  staticAssets.writeDistManifest({ rootDir, destDir: dest });

  // 2. public/ 下的 HTML / JS / 图标（扁平 + public/ 嵌套两种布局）
  staticAssets.copyStaticAssets({ rootDir, destDir: dest });

  console.log("[vite] Static assets copied to dist/");
}

// 根据环境变量决定构建哪个入口
const buildTarget = process.env.BUILD_TARGET || "all";

const configs = {
  // Service Worker 构建（ESM 单文件）
  "service-worker": defineConfig({
    root: rootDir,
    publicDir: false,
    build: {
      outDir: resolve(rootDir, ".vite-tmp/sw"),
      emptyDirFirst: true,
      minify: false,
      sourcemap: true,
      lib: {
        entry: resolve(srcDir, "background/service-worker.js"),
        formats: ["es"],
        fileName: () => "service-worker.js",
      },
      rollupOptions: {
        external: [],
      },
    },
    resolve: {
      alias: { "@": srcDir },
    },
  }),

  // ★ MAIN world Content Script 构建（IIFE 单文件，N72 ①）
  //
  // 必须**单独**构建：它要跑在 MAIN world（与页面同一个 JS 世界），
  // 才能改页面自己的 fetch/XHR。ISOLATED world 里改 fetch 对页面无效
  // （2026-11-20 实测证实：Playwright 在 MAIN world 里看到 window.fetch 未被 patch）。
  //
  // 产物名固定为 main-world-server-error.js —— manifest 的
  // content_scripts[].js 指向它（buildDistManifest 会把路径拍平）。
  "main-world": defineConfig({
    root: rootDir,
    publicDir: false,
    build: {
      outDir: resolve(rootDir, ".vite-tmp/mw"),
      emptyDirFirst: true,
      minify: false,
      sourcemap: true,
      lib: {
        entry: resolve(srcDir, "content/main-world-server-error.js"),
        formats: ["iife"],
        fileName: () => "main-world-server-error.js",
        name: "MainWorldServerError",
      },
      rollupOptions: {
        external: [],
      },
    },
    resolve: {
      alias: { "@": srcDir },
    },
  }),

  // Content Script 构建（IIFE 单文件）
  "content-script": defineConfig({
    root: rootDir,
    publicDir: false,
    build: {
      outDir: resolve(rootDir, ".vite-tmp/cs"),
      emptyDirFirst: true,
      minify: false,
      sourcemap: true,
      lib: {
        entry: resolve(srcDir, "content/content-script.js"),
        formats: ["iife"],
        fileName: () => "content-script.js",
        name: "PromptPackCS",
      },
      rollupOptions: {
        external: [],
      },
    },
    resolve: {
      alias: { "@": srcDir },
    },
  }),
};

// 默认导出：根据 BUILD_TARGET 选择配置
// 如果 BUILD_TARGET=all，则导出 service-worker 配置（第一个构建）
// 完整构建需要运行: npm run build（内部执行两次 vite build）
export default configs[buildTarget] || configs["service-worker"];

// 导出复制静态资源的函数供构建脚本使用
export { copyStaticAssets };
