/**
 * 静态资源复制 — 构建产物里 public/ 的布局
 *
 * ## 为什么单独抽出来
 *
 * 复制逻辑此前有**两份**：`build.js` 里一份，`vite.config.js` 里一份
 * （后者还被 `export` 出去，却**没有任何地方调用**）。两份各写各的文件清单，
 * 于是「装好的扩展里到底有哪些页面」这件事没有唯一答案——
 * 2026-10-25 就是这么翻车的：
 *
 *   - `popup.js` / `settings.js` 打开 Pack 编辑器用的是
 *     `chrome.runtime.getURL('public/pack-editor.html')`
 *   - 而构建产物里 Pack 编辑器只被复制成**扁平**的 `dist/pack-editor.html`
 *   - ⇒ 那个 URL 在装好的扩展里 404 ⇒ 外部用户卡在「导入 Pack」这一步
 *
 * 现在复制只有这一份实现、这一个文件清单。
 *
 * ## 两种布局都保留
 *
 *   - `<dest>/<file>`          扁平（构建产物的 manifest 指向的就是这一份）
 *   - `<dest>/public/<file>`   嵌套（代码里 `getURL('public/...')` 用的就是这一份）
 *
 * 两种 URL 因此都打得开，代码里引用哪种都不会 404。
 *
 * @file
 */

const { copyFileSync, mkdirSync, existsSync, writeFileSync } = require("fs");
const { resolve } = require("path");

/** 需要复制到构建产物的 HTML 与 JS */
const STATIC_FILES = [
  "popup.html",
  "settings.html",
  "pack-editor.html",
  "style-editor.html",
  // 一次性导出页（2026-12-22）：扩展图标右键菜单与弹窗头部按钮都靠它导出。
  "export-last.html",
  "backend-config.js",
  "popup.js",
  "ui-state.js",
  "notebook-context.js",
  "pack-field-labels.js",
  "page-nav.js",
  "advanced-cards.js",
  "theme.css",
  "settings.js",
  "settings-shared.js",
  // 导出形状与文件名规则（设置页运行时 import、一次性导出页运行时 import，
  // 与 settings-shared.js 同一种「一份源文件、两个消费者」的做法）。
  "run-export.js",
  "export-last.js",
  // 浮层自动点击清单（2026-12-22）：设置页要当运行时文件加载它，
  // 内容脚本则在构建期把它内联进产物 —— 一份源文件、两个消费者。
  "settings-overlay-policy.js",
  "overlay-policy-shared.js",
  "source-catalog.js",
  "pack-editor.js",
  "style-editor.js",
];

/** 需要复制到构建产物的图标 */
const ICON_SIZES = ["16", "48", "128"];

/**
 * 把 public/ 下的静态资源复制到构建产物目录。
 *
 * @param {Object} options
 * @param {string} options.rootDir - 扩展根目录（含 public/）
 * @param {string} options.destDir - 构建产物目录
 * @returns {{files: string[], icons: string[]}} 实际复制过去的文件（相对 destDir）
 */
function copyStaticAssets({ rootDir, destDir }) {
  const publicDir = resolve(rootDir, "public");
  const files = [];
  const icons = [];

  // HTML 与 JS：扁平布局一份（产物 manifest 与 getURL 都用扁平路径）
  for (const file of STATIC_FILES) {
    const src = resolve(publicDir, file);
    if (!existsSync(src)) continue;
    copyFileSync(src, resolve(destDir, file));
    files.push(file);
  }

  // 图标：只在扁平布局下放一份（manifest 指向 icons/iconN.png）
  const iconsDir = resolve(destDir, "icons");
  if (!existsSync(iconsDir)) mkdirSync(iconsDir, { recursive: true });
  for (const size of ICON_SIZES) {
    const src = resolve(publicDir, "icons", `icon${size}.png`);
    if (!existsSync(src)) continue;
    copyFileSync(src, resolve(iconsDir, `icon${size}.png`));
    icons.push(`icons/icon${size}.png`);
  }

  return { files, icons };
}

/**
 * 由 `manifest.json` **生成**构建产物用的 manifest。
 *
 * ## 为什么不再手写 `manifest.dist.json`
 *
 * 此前仓库里有**三份**平台清单：`manifest.json`、`manifest.dist.json`、
 * 以及 `tests/platforms.mjs`。而 `build.js` / `vite.config.js` 复制的是
 * **`manifest.dist.json`**（存在就用它）——于是改 `manifest.json` 根本不生效，
 * 而且两份清单会各自漂移：
 *
 *   - 2026-10-26 实测：`manifest.json` 里有 `wenxin.baidu.com`，
 *     `manifest.dist.json` 里**没有**；描述里一个写 10 个适配器、一个写 11 个。
 *   - 更要命的是**站点覆盖**：两份都只写了 `https://qianwen.com/*`，
 *     而千问的真站是 `https://www.qianwen.com/` ⇒ 内容脚本根本没注入。
 *
 * 现在：**`manifest.json` 是唯一的事实源**，产物里的 manifest 由它生成，
 * 路径按产物的扁平布局改写。改一处就够，不会再有「改了不生效」。
 *
 * 改写规则（与产物布局一一对应）：
 *   - `background.service_worker` → 文件名（产物里是扁平的 `service-worker.js`）
 *   - `content_scripts[].js`     → 文件名（`content-script.js`）
 *   - `action.default_popup`     → 文件名（`popup.html`）
 *   - `action.default_icon`      → 去掉 `public/` 前缀（`icons/icon16.png`）
 *
 * @param {Object} manifest - `manifest.json` 的内容
 * @returns {Object} 产物用的 manifest（深拷贝，不改原对象）
 */
function buildDistManifest(manifest) {
  const dist = JSON.parse(JSON.stringify(manifest));

  if (dist.background && dist.background.service_worker) {
    const p = dist.background.service_worker;
    dist.background.service_worker = p.slice(p.lastIndexOf("/") + 1);
  }

  for (const cs of dist.content_scripts || []) {
    cs.js = (cs.js || []).map((p) => p.slice(p.lastIndexOf("/") + 1));
  }

  if (dist.action && dist.action.default_popup) {
    const p = dist.action.default_popup;
    dist.action.default_popup = p.slice(p.lastIndexOf("/") + 1);
  }

  // 设置页（2026-11-24）：`options_ui.page` 也要按产物的扁平布局改写。
  // 加它的原因不是「manifest 少了这一项」—— 而是**用户根本找不到设置页**：
  // 在此之前，settings.html 只能从 Pack 编辑器点的「← 返回」进去，
  // 而编辑器又只能从弹窗的「📥 导入 / 管理」进 ⇒ 设置页在两次跳转之后，
  // 没有任何标准入口（右键扩展图标 →「选项」是灰的/不存在的）。
  // 执行历史、数据维护这些只在设置页里的功能因此等于半藏起来。
  if (dist.options_ui && dist.options_ui.page) {
    const p = dist.options_ui.page;
    dist.options_ui.page = p.slice(p.lastIndexOf("/") + 1);
  }

  if (dist.action && dist.action.default_icon) {
    dist.action.default_icon = Object.fromEntries(
      Object.entries(dist.action.default_icon).map(([size, p]) => [
        size,
        p.replace(/^public\//, ""),
      ]),
    );
  }

  return dist;
}

/**
 * 把 `manifest.json` 写进构建产物目录（内容由 buildDistManifest 生成）。
 *
 * @param {Object} options
 * @param {string} options.rootDir - 扩展根目录
 * @param {string} options.destDir - 构建产物目录
 * @returns {Object} 写进去的 manifest
 */
function writeDistManifest({ rootDir, destDir }) {
  const src = resolve(rootDir, "manifest.json");
  const manifest = JSON.parse(require("fs").readFileSync(src, "utf-8"));
  const dist = buildDistManifest(manifest);
  writeFileSync(resolve(destDir, "manifest.json"), `${JSON.stringify(dist, null, 2)}\n`, "utf-8");
  return dist;
}

module.exports = {
  copyStaticAssets,
  buildDistManifest,
  writeDistManifest,
  STATIC_FILES,
  ICON_SIZES,
};
