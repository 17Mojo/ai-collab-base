# 交付：删除 Claude.ai 源 / 以 Gemini 替换 ChatGPT 源（2026-11-29）

## 用户要求与裁定

用户承接上一轮 UI 验收格式提出：「模拟人在 UI 操作——删除 claude.ai，替换 ChatGPT 为 Gemini」。纯 UI 无增删源入口，走完整工程变更。AskUserQuestion 确认：① 有意删 Claude.ai + 用 Gemini 替换 ChatGPT；② Gemini「先接骨架并标注待验」（它上一轮以「不能用」被删，本轮未重新实测站点）。计划见 `PLAN-GEMINI-REPLACE-CHATGPT-REMOVE-CLAUDE-2026-11-29.md`。

## 回溯修正（基于调研）

- 当前 HEAD `f8400eb` 是 11 平台、无 Gemini；Gemini 的 adapter/fixture/快照均可从 git `e0f9b0b` 无损恢复。
- Gemini 选择器有 2026-10-25 真实 Chrome（zh-CN/en-US）取证依据，但 fixture 是**未登录落地页**（`sendButtonFound=false`、`messageCount=0`）。因此本轮**不声称站点可用**，登记 N232（P2 open）。
- 数量口径区分两层：`tests/platforms.mjs` 11→**10**；`settings-shared.js` 开关 10→**9**（本就比 platforms 层少 stepfun）。adapter 目录 10 个。

## 改动清单

**删 Claude.ai**：adapter、manifest 3 处、SW import+注册、content-script 三处、platforms 条目、settings 开关/别名、mock fixture、真机快照、sendbutton 测试样本。

**ChatGPT → Gemini**：adapter 恢复（git e0f9b0b）、manifest 3 处、SW import+注册、content-script 三处、platforms 条目（hostname/module/fixture）、settings 开关/别名、mock fixture、真机快照恢复。

**测试语义**：`platform-registry`（存在性 duck→gemini、数量 11→10）、`sendbutton-crosscheck`（事实地图：unusable 组去 chatgpt/claude 剩 duck；contradiction 组加 gemini 成 5 家）、`settings-shared`（数量 10→9）、`popup-ux`（样本 chatgpt→stepfun）。

**不动的历史锚**：`tests/_archive/`、`dom-contract-probe` 注释、`frozen-platform-guard` 防御正则、`walkthrough-interaction-full` 的 BLOCKED_HOSTS 保留 claude/chatgpt/gemini 站名——它们是通用拦截/历史叙述，删除反而削弱拦截（与上一轮保留 Gemini 名同口径）。

## 真人 UI 验收（本轮核心）

`platform-source-swap-probe.mjs` 改写后 **6/6 PASS**：

| 项 | 结果 |
|---|---|
| ① 设置页有 Gemini 开关 | ✅ |
| ② 已无 Claude.ai 开关 | ✅ |
| ③ 已无 ChatGPT 开关 | ✅ |
| ④ Gemini 开关有 data-testid | ✅ |
| ⑤ 取消勾选 Gemini→保存→重开仍取消 | ✅ |
| ⑥ 再勾选→保存→重开恢复勾选 | ✅ |

实际 9 个开关：`platform-gemini, platform-duck, platform-kimi, platform-qianwen, platform-chatglm, platform-longcat, platform-yuanbao, platform-yiyan, platform-deepseek`。截图 `17-settings-gemini-replace-chatgpt.png`（不覆盖上一轮 `16-settings-platform-source-swap.png`）。

## 验证

| 项 | 结果 |
|---|---|
| adapter 矩阵 | **100/114 passed · 0 failed**（10 平台，Gemini 9/11 ALL PASS） |
| `npm test` | 1444/1445（1 skip = interaction 印章过期，真机重跑后消；0 fail） |
| 真人走查 `human-walkthrough.mjs` | **57/57** · 106 步 · skip 0 · `head_commit=f8400eb` |
| `npm run test:all` | rc=0（7 gate 全绿，阳性对照按需抓到） |
| 真人 UI 增删源 | **6/6 PASS**（见上） |
| interaction gate（最终） | **rc=0 · PASS**：diff 0/0/0/0；`ok=375 warn=22 blind=0 gap=0`；印章 `aeddc30db036ee28`（54 文件 == 当前源码）；预期内 404 186 条 |

## interaction 基线收编判读（trace）

首跑 `rc=1`，原因不是变差：`[diff] 新增 3 · 消失 6 · 变差 0 · 变好 0`。逐条判读 `baselineDiff`：

| 方向 | 元素 | 状态 | verdict |
|---|---|---|---|
| 消失 ×6 | `platform-claude` ×3、`platform-chatgpt` ×3 | settings/初始 · 清空历史已武装 · 去重已武装 | ok |
| 新增 ×3 | `platform-gemini` ×3 | settings/初始 · 清空历史已武装 · 去重已武装 | ok |

消失的正是被删的 Claude.ai + ChatGPT 两个开关，新增的正是替换进来的 Gemini 开关，全落在 settings 三态，与改动完全吻合，`worse=0 added_not_ok=0`。这是「元素键改名显示成消失+新增」的诚实表达（`interaction-baseline.mjs` 头部注释），非控件丢失。据此才收编：复用脚本自身 `planBaselineUpdate()` 纯函数，带理由（写明替换、逐条判读、变差 0）与执行人 `AI-Collab Auditor @ f8400eb`，写入 385 条新基线。收编后串行重跑：`diff 0/0/0/0`、`[gate] PASS`、`rc=0`，印章 `aeddc30db036ee28` 与当前源码一致。

## 诚实口径

- **Gemini 的发送/回复闭环未真机实测**：真人 UI 验收只证明设置开关增删正确；站点可用性仍待验（N232 P2 open）。用户裁定「先接骨架、标注待验」，本交付不声称 Gemini 源完全可用。
- 上一轮 N231（duck.ai 回复侧 84f2）仍 open，不受本轮影响。
- 项目边界：植物图鉴 V6 / LLM Wiki 与本交付无关，不属本项目。
