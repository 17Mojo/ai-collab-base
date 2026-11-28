# 交付：新增 Duck.ai 源 / 删除 Gemini 源（2026-11-28）

## 用户要求与可行性裁定

用户原话：「加入一个模型服务网页源 https://duck.ai，删除一个源 Gemini。请模拟人在 UI 界面操作，现在能实施吗？」

**结论**：纯 UI 操作**不能**完成——设置页 10 个平台是硬编码 checkbox（`settings.html:381-458`），无增删入口；popup 的 4 个目标是 `Object.freeze` 清单。这是工程变更。已向用户说明，用户裁定：① 完整工程变更；② 授权冻结放行；③ 站点不可用时先接骨架并标注待验。

## 回溯修正（基于调研新证据）

- **未把 duck 加入 `ACTIVE_PLATFORM_IDS`**：该白名单只管真机自动化，`platform-freeze.test.mjs:34-40` 要求恰好 4 站，加进去反而红。duck 作为「设置里可选的平台」不需要进去。用户当初的「授权放行」在此范围内无需执行；若将来要真机跑 duck，再单独走显式授权。
- **不声称 duck 源完全可用**：站点返回 84f2，回复容器未取证。按用户裁定接骨架 + 标注待验，登记 N231（P2 open）。

## 真机取证事实（duck.ai）

| 项 | 值 | 状态 |
|---|---|---|
| hostname | `duck.ai` | ✅ 已取证 |
| 输入框 | `textarea[name="user-prompt"]`，testid `duckai-chat-input` | ✅ 已取证 |
| 发送按钮 | `button[type=submit][aria-label="Ask"]`，空输入 disabled、填入后 enabled | ✅ 已取证 |
| 停止按钮 | `button[aria-label="Stop generating"]` | ✅ 已取证 |
| 用户消息 | `[data-testid="user-message"]` | ✅ 已取证 |
| AI 回复容器 | 站点两次提交均返回「temporarily unavailable」（84f2），无回复落地 | ❌ **未取证（N231）** |

## 改动清单

**新增 duck（11 处）**：`src/platforms/duck-adapter.js`（`replyPathVerified=false`）、`tests/platforms.mjs` 条目、`manifest.json` 三处、`service-worker.js` import+注册、`content-script.js` import+PLATFORM_CONFIGS+TIMEOUT、`mock-dom-duck.html`、`fixtures/real/duck.json`（`capture_failed` + reason）、`settings-shared.js` 清单+别名、`settings.html` checkbox、真人 UI 验收探针。

**删除 Gemini**：adapter 整文件、manifest 三处、SW import+注册、content-script 三处、platforms.mjs 条目、两个 fixture、settings 两处、settings.html 块。

**隐藏硬引用**：`adapter-test-runner.js:397/408/419` 的 `loadFixture("gemini")` 三处 → 改为专用 `mock-dom-util-guard.html`（保留 body 的 `enable-lm-loading-animation` class 以复现原缺陷）。

**测试语义调整**：`sendbutton-crosscheck`（contradiction 5→4、载体 gemini→chatglm、unusable 组加 duck 并写明 84f2）；`platform-freeze.test` / `frozen-platform-guard` 冻结样例 gemini→stepfun；`platform-registry` 存在性断言改 duck。数量断言 `PLATFORMS.length===11`、`ids.length===10` 不变（删一加一）。

## 验证

| 项 | 结果 |
|---|---|
| 对账测试 7 组（registry/settings/sendbutton/snapshot-fixtures/timeout/external-path/freeze） | **97/97 PASS** |
| `npm run build` | rc=0；`dist/manifest.json` 3 处 duck、0 处 gemini |
| `npm test` | **1445/1445**（印章 fresh 后原 skip 消失；0 fail 0 skip） |
| **真人 UI 验收 `platform-source-swap-probe.mjs`** | **5/5 PASS**：设置页有 Duck.ai、无 Gemini；真点开关→保存→重开持久化正确；截图 `16-settings-platform-source-swap.png` |
| 真人走查 `human-walkthrough.mjs` | **57/57**，skip 0 |
| `npm run test:all`（lint+单测+七门禁） | rc=0（0 fail） |
| duck adapter 矩阵 | **9/11 ALL PASS**（2 skip：发送按钮真机不可用、第三选择器未触发） |
| interaction gate（最终） | **rc=0 · PASS**：diff 新增 0/消失 0/变差 0；`ok=378 warn=22 blind=0 gap=0`；印章 `7185b297f5863954`（=`e0f9b0b` 当前源码），55 文件；预期内 404 192 条 |

## interaction 基线收编判读（trace）

第一次真跑 interaction gate 时 `rc=1`，原因**不是**变差：`[diff] 新增 3 · 消失 3 · 变差 0 · 变好 0`。逐条判读 `baselineDiff`：

| 方向 | 元素 | 状态 | verdict |
|---|---|---|---|
| 消失 ×3 | `platform-gemini` | settings/初始 · 清空历史已武装 · 去重已武装 | ok |
| 新增 ×3 | `platform-duck` | settings/初始 · 清空历史已武装 · 去重已武装 | ok |

消失的正是被删的 Gemini 开关，新增的正是新接的 Duck.ai 开关，全部落在 settings 三态，与本次改动范围完全吻合，`added_not_ok=0`。这是「元素键改名显示成消失+新增」的诚实表达（见 `interaction-baseline.mjs` 头部注释），非控件丢失。据此才做收编：复用脚本自身 `planBaselineUpdate()` 纯函数，带理由（写明平台替换、逐条判读结论、变差 0）与执行人 `AI-Collab Auditor @ e0f9b0b`，写入 388 条新基线。收编后串行重跑：diff 0/0/0/0、`[gate] PASS`、`rc=0`。

## 操作失误（如实记录）

第一次重跑 interaction gate 时我把它放后台，又在前台跑了 `audit:platform-source-swap`（内含 `node build.js`），两者都重建 `dist/`，Chrome 读到半成品报 `ERR_FILE_NOT_FOUND ... pack-editor.html`，rc=1。这是**我的调度错误**，非产品回归；已串行重跑。**这是同一轮里第二次犯同型错误**（上午的只读契约收口也发生过），已记入 memory：真机脚本共用 `dist/` 时绝不并行。

## 诚实口径

- Duck.ai 的**发送侧已取证可用**，**回复侧未验证**（84f2）。本交付不声称「新增的源完全可用」——N231 显式 open 登记待验。
- 设置页 UI 的新增/删除是本次代码变更实现的；用户原以为能在 UI 里直接加源，实际 UI 至今仍无「新增平台」表单——duck 是工程化接入后出现在固定清单里的。若用户未来要「用户在 UI 里自助加任意源」，那是另一个更大的功能，本交付未做。
