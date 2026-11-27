# RESULT — Phase 0 导航与反馈收口（2026-11-27）

## 结论

**P0-1 ~ P0-5 五个节点全部落地，8 条断言全部真机 PASS。**

```text
真机走查：36 / 36 断言 PASS · 62 步 · 0 page error · 1 真实确认弹窗
JS 单测：1338 passed / 0 failed（新增 13 条 page-nav 单测）
门禁：tab-order 0 违规 · a11y 0 违规 · geometry PASS · pack-select PASS
      pack-chain 14/14 · history PASS · lint 干净 · governance preflight OK · check-gaps 11 passed
```

改动范围只有四个页面 + 一个新脚本，**没动数据模型、没加权限、没改 Pack 格式**。

---

## 1. 做了什么

| 节点 | 改了什么 | 落在哪 |
|---|---|---|
| P0-1 | popup 头部加「⚙ 设置」，走 `chrome.runtime.openOptionsPage()` | `public/popup.html`、`public/popup.js` |
| P0-2 | 编辑器带 `?from=` 打开；返回按钮按来源显示「完成」或「← 返回设置」，行为随之分叉 | `public/pack-editor.html/js`、`public/page-nav.js` |
| P0-3 | 新增 `page-nav.js`：`openOrFocus` / `getFrom` / `leaveEditor` / `registerSelf` | `public/page-nav.js`（新） |
| P0-4 | popup 监听 `chrome.storage.local.packs` 变更，自己刷新列表 | `public/popup.js` |
| P0-5 | 「📥 导入 / 管理」→「📦 管理 Pack」，完整动作进 `title` + `aria-label` | `public/popup.html` |

配套：`static-assets.cjs` 的复制清单加 `page-nav.js`；三个页面启动时 `registerSelf()`。

---

## 2. 两处与原方案不同（都是被真机打回来的）

### 2.1 复用判据不能用 URL —— 没有 `tabs` 权限时 `tab.url` 恒为 null

原方案：`openOrFocus` 用 `chrome.tabs.query({})` 找同路径 tab。

第一版实现后真机直接红：

```text
[nav] NAV-03 重复点「打开 Pack 编辑器」只保留 1 个 tab => FAIL
      pack-editor tabs=2（pack-editor.html?from=settings , pack-editor.html?from=settings）
```

单独探针（`dist` 打进 Chromium，在设置页里 evaluate）给出原因：

```json
{
  "perm": ["storage", "activeTab", "scripting"],
  "tabs": [
    { "id": 1519806697, "url": null, "pendingUrl": null, "title": null },
    { "id": 1519806724, "url": null, "pendingUrl": null, "title": null }
  ]
}
```

**没 `tabs` 权限时连扩展自己的页面都读不到 `url`。** 于是反查永远匹配不上，每次点击都新建 tab —— 这个 bug 在单测里也能复现（`opened.length === 0`），前提是单测桩**照真实权限搭**（`query` 返回的 tab 不带 url）。

改法：`chrome.storage.session` 记一张「页面 → tabId」登记表，用 `tabs.get(id)` 校验存活（tab 关了会抛错 → 清登记、照常新建）。

**为什么不用更省事的 `tabs` 权限**：那会把用户所有标签页的 URL 暴露给扩展，为了「别开重复页」这个体验付这个代价不值得。`storage.session` 是内存态、不落盘、只在本次浏览器会话有效，且 `storage` 权限本来就有。

### 2.2 设置页只能自己报门牌号

`chrome.runtime.openOptionsPage()` 打开的 tab，调用方拿不到 `tabId`。所以设置页自己也 `registerSelf()` 一次 —— 页面知道自己是谁（`location.href`），也知道自己在哪个 tab（`tabs.getCurrent()`）。这样编辑器点「返回设置」才能找到那一个，而不是再开一个。

---

## 3. 断言对照（§5.0 矩阵）

| 断言 | 判据 | 结果 | 证据 |
|---|---|---|---|
| NAV-01 | popup 点「⚙ 设置」→ settings.html 打开 | PASS | `url=.../settings.html` |
| NAV-02a | 从设置页进编辑器：URL 带 `from=settings`、按钮写「← 返回设置」 | PASS | `back="← 返回设置"` |
| NAV-02b | 从弹窗进编辑器：URL 带 `from=popup`、按钮写「完成」 | PASS | `back="完成"` |
| NAV-02b2 | 点「完成」关掉标签页，不送去设置页 | PASS | `closed=true` |
| NAV-03 | 连点两次「打开 Pack 编辑器」→ 1 个 tab | PASS | `pack-editor tabs=1` |
| NAV-04 | 入口文案说「管理」，完整动作在 aria-label | PASS | `text="📦 管理 Pack" aria="管理 Pack（导入 / 导出 / 编辑）"` |
| PACK-01 | 保存后 popup 列表自动出现新 Pack（全程没点「↻ 刷新」） | PASS | `auto-refreshed=true` |
| PACK-01b | 删除后 popup 列表同步移除 | PASS | `packId` 消失 |

---

## 4. 顺带修的（都是同一类 URL 判据漂移）

`?from=` 一加，三处 `endsWith("pack-editor.html")` 立刻失真。逐个改成「含文件名即算打开」，并把断言**收紧**到 `from=` 具体值，避免「放宽」变成「随便什么都算过」：

| 文件 | 改法 |
|---|---|
| `tests/extension-wiring.test.mjs:1306` | `/pack-editor\.html$/` → `/pack-editor\.html\?from=popup$/` |
| `tests/real-machine/walkthrough-pack-chain.mjs:137` | `endsWith` → `/pack-editor\.html/` |
| `tests/real-machine/human-walkthrough.mjs` `openFromButton` | glob `**/style-editor.html` → RegExp（glob 要求路径就此结束，带查询串不匹配，实测 10s 超时） |

---

## 5. 真机合规（脚本此前没过这三条门禁）

`human-walkthrough.mjs` 是上一轮新建的，本轮跑全量时被三条脚本级门禁拦下，已按本仓既有写法整改：

| 门禁 | 要求 | 改法 |
|---|---|---|
| `frozen-platform-guard` | 碰页面的真机脚本必须过冻结闸门 | `assertCandidatesAllowed([])` —— 空候选集，明确声明「一个站点都不开」 |
| `profile-lock` | 不许直接 `chromium.launchPersistentContext` | 改 `launchGuardedContext(chromium, PROFILE, {...}, { purpose })` |
| `script-side-effect-guard` | 可执行脚本必须有 `isMain` 守卫 | `const isMain = ...`；`if (isMain) main()` |

---

## 6. 边界（没有做的事，不许读成做了）

1. **style-editor 仍只有边界证据。** `127.0.0.1:8000` 拒绝连接：预设只读项 skip、保存 toast 为 `Failed to fetch`。按真实回执记录，未伪装成功。这就是台账 N218 / N220 说的那件事，**没被本轮修掉**。
2. **P1 / P2 / Phase3 一行没动。** 19 条断言里还有 11 条待建，对应节点尚未实现。
3. **没给扩展加任何新权限。** manifest `permissions` 仍是 `storage` / `activeTab` / `scripting`。
4. **没提交。** 本轮改动全部在工作区。

---

## 7. 证据锚点

- 走查结果：`collaboration/results/real-machine-runs/evidence/human-walkthrough-2026-11-27/walkthrough.json`
- 截图 10 张：同目录 `01-popup-initial.png` … `12-style-editor-after.png`（新增 `08b-pack-editor-from-popup.png`）
- 单测：`chrome-extension/tests/page-nav.test.mjs`（13 条）
- 门禁证据：`chrome-extension/.runtime/{editor-tab-order-gate,axe-gate-2026-11-27,geometry-gate-2026-11-27,popup-keyboard-gate-2026-11-27}.json`
- 方案：`collaboration/results/PLAN-FOUR-PAGE-REFORM-2026-11-27.md` §3 Phase 0、§5.0 矩阵
