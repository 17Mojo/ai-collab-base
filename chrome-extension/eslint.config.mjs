/**
 * ESLint flat config（N52 ①）
 *
 * ## 为什么只开两条规则
 *
 * N52 说的风险面是「**删了定义留着调用**」——`const log` 被删、10 处
 * `log(...)` 留着。Node 只在**执行到那一行**才报 ReferenceError，
 * 而那行在一个没人 import 的脚本里 ⇒ 三道门禁全绿。
 *
 * ⇒ 需要的是 **`no-undef`（未定义变量）** 与 **`no-unused-vars`（未使用变量）**
 * 这两条**引用完整性**规则。
 *
 * ## 为什么不开更多
 *
 * 规则一多，噪音就淹掉信号。本仓的代码风格是「能跑就行」，很多「不规范」
 * 的写法（`var`、隐式全局、`==`）**不是风险**，只是风格。
 * ⇒ **只开对症的两条**，其余全关。
 *
 * ## 关于 globals
 *
 * 两套：
 * - `src/` 是扩展代码 ⇒ 用 `globals.browser` + `globals.serviceworker` + `globals.webextensions`
 * - `tests/` 是 Node 脚本 ⇒ 用 `globals.node` + `globals.browser`（真机脚本用 Playwright）
 *
 * ⚠️ **`no-unused-vars` 的 `args` 必须配 `none`**：本仓大量用
 * `async function foo(a, b)` 但只用 `a`（`b` 是被忽略的参数）——
 * 默认会把它们全报出来，噪音极大。
 */

import globals from "globals";
import jsdoc from "eslint-plugin-jsdoc";

export default [
  {
    ignores: [
      "dist/**",
      ".vite-tmp/**",
      "node_modules/**",
      // ⚠️ 2026-11-21：`.mutation-tmp/` 是变异检查的**临时镜像副本**
      //   （`mutation-check.mjs` 每次把工作区复制进去，在副本上做变异）。
      //   它是 `src/` 的**逐字复制** ⇒ lint 它只会把同一份代码报两遍，
      //   而且**上一轮被超时打断时它会残留**（今天实测残留 286 个文件，
      //   其中一条 `Unused eslint-disable directive` 警告就来自这里，
      //   让人误以为是真问题）。
      //   ⇒ 它不是代码，是工件目录，同 `collaboration/**` 的待遇。
      //   已在 `.gitignore` 第 139 行忽略，这里补齐 lint 侧的忽略。
      ".mutation-tmp/**",
      // 工件目录：里面有真实站点的 DOM 片段与证据 JSON，不是代码
      "collaboration/**",
      // `_archive/` 是**归档的死代码**（当年的试验脚本）。
      // 它们本来就跑不起来（引用了早就删掉的模块），lint 它们只会
      // 让「真问题」淹没在历史垃圾里 ⇒ 不 lint，但**不许删**
      // （里面有时能查到的旧实验结论）。
      "tests/_archive/**",
    ],
  },

  // ── src/：扩展代码（浏览器 + service worker + 扩展 API）────────────
  {
    files: ["src/**/*.js", "src/**/*.mjs"],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: "module",
      globals: {
        ...globals.browser,
        ...globals.webextensions,
        ...globals.serviceworker,
        chrome: "readonly",
        // ★ 外部注入的 MCP 全局（2026-11-20）：notebooklm 桥接模块调用
        //   `mcp__plugin_notebooklm__notebook_query(...)` / `..._studio_create(...)`，
        //   这些名字由**宿主环境**注入，不是本仓的模块 ⇒ 必须声明成全局，
        //   否则 no-undef 会把它们报成未定义（真阳性但无解 —— 改不了代码）。
        mcp__plugin_notebooklm__notebook_query: "readonly",
        mcp__plugin_notebooklm__studio_create: "readonly",
      },
    },
    rules: {
      "no-undef": "error",
      "no-unused-vars": [
        "error",
        {
          args: "none", // 本仓大量「声明但不用」的参数
          varsIgnorePattern: "^_",
          caughtErrors: "none", // catch (e) 里不用 e 很常见
        },
      ],
      // ★ JSDoc 里的类型标注**算作使用**（2026-11-20）。
      //
      // 没有这条时，`import PlatformAdapter from "../platforms/adapter.js"`
      // 会报「defined but never used」—— 因为它只在
      // `@returns {{ adapter: PlatformAdapter, platformId: string }}` 里出现。
      //
      // ⇒ 不能删那个 import（删了 JSDoc 就指向不存在的类型），
      //   也不能为了消警告而改 JSDoc（那是在降级类型信息）。
      //   正确做法是**让 lint 认识 JSDoc 里的引用**。
      "jsdoc/no-undefined-types": "off",
    },
    plugins: { jsdoc },
  },

  // ── 根目录的 .js/.mjs（eslint.config.mjs、build.js 等）──────────────
  //
  // ⚠️ 2026-11-20 实测踩到：这条**原来没有** ⇒ 根目录的文件
  //   **完全不受任何规则约束**（flat config 默认不匹配）⇒
  //   `const x = notDefinedAnywhere` 在根目录里**不报错**。
  //
  // ⇒ 补上。根目录是 Node 侧（build.js / eslint.config.mjs 都是 ESM/CJS 混用），
  //   globals 取 node + browser。
  {
    files: ["*.js", "*.mjs"],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: "module",
      globals: {
        ...globals.node,
        ...globals.browser,
      },
    },
    rules: {
      "no-undef": "error",
      "no-unused-vars": [
        "error",
        { args: "none", varsIgnorePattern: "^_", caughtErrors: "none" },
      ],
    },
  },

  // ── tests/：Node 脚本 + 真机脚本（Playwright）────────────────────────
  {
    files: ["tests/**/*.js", "tests/**/*.mjs"],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: "module",
      globals: {
        ...globals.node,
        ...globals.browser,
        ...globals.es2025,
        // ★ 真机脚本里的 `chrome` 是**扩展上下文**的全局 ——
        //   它们在扩展页（chrome-extension://…）里 evaluate，
        //   那里 `chrome.runtime` / `chrome.tabs` 真实存在。
        //   Node 侧没有它 ⇒ no-undef 会误报（2026-11-20 实测 12 处）。
        chrome: "readonly",
      },
    },
    rules: {
      "no-undef": "error",
      "no-unused-vars": [
        "error",
        {
          args: "none",
          varsIgnorePattern: "^_",
          caughtErrors: "none",
        },
      ],
    },
  },
];
