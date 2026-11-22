# RESULT — 范例二多平台共创：接线落地 + 三站真机端到端取证 · 2026-11-22

- **状态**: completed（阶段 1 从 D1 升至 **D3**；范例二整链 D3）
- 日期：2026-11-22 05:47:52.033Z – 05:48:47.987Z（工作流净耗时 38771 ms）
- 执行者：WorkBuddy（Agent 模式，用户授权原文：`授权接范例二`）
- 工作区：`/Users/raymondna/Documents/AI-collab/ai-collab-base`，HEAD `a9430c439330dca86252f44c8ac7eef6eefe6dea`
- 范围：范例二阶段 1（多平台并发注入）从 `@unwired` 零生产入口接线为可点按入口，并以三站真机回执证明**阶段 1 → 2 → 3 全链端到端**成立
- 判据：D3 = 按文档步骤从 popup 点按触发 → 真实平台回复进入共识 → 风格注入落产物 → 产出带时间戳、可机检、可被他人复核的回执文件

> **为什么做这件事**：`docs/EXAMPLE-ACCEPTANCE-MATRIX.md` 此前把范例二判为「阶段 1 = D1（代码在、未接线）/ 阶段 2-3 = D2」。
> D1 的证据是 `MultiPlatformExecutor` 文件在、符号在、单测在、**四路入口全无**（N36）。
> 用户 2026-11-22 授权接线后，本轮把四路入口补齐并拿到真机回执；按该表 §1 的档位定义，
> D1 → D3 **不能靠推理跳档**，必须凭本轮回执。

## 0 · 接线范围（本轮改了什么）

| 层 | 文件 | 变更 |
|---|---|---|
| 生产目标白名单 | `chrome-extension/src/background/multi-platform-targets.js`（新增） | `MULTI_PLATFORM_TARGETS` 镜像真机 4 活跃站（yuanbao / chatglm / yiyan / deepseek）；`resolvePlatformAdapters()` 复用 service-worker 生产 adapter 实例。冻结站不进生产入口 |
| 后端客户端 | `chrome-extension/src/background/multi-platform-backend-client.js`（新增） | `generateConsensus()` 发 `real_responses`；`injectSoul()` 发 `profile_name`；base URL `http://127.0.0.1:8000` |
| 执行器 | `chrome-extension/src/background/multi-platform-executor.js` | 删 `@unwired`；阶段 1 从自造 `INJECT_TEXT + GET_LATEST_RESPONSE` 改为复用生产 `SEND_TO_AI`；零真实回复时直接抛错，**拒绝回落 mock 共识** |
| 后台入口 | `chrome-extension/src/background/service-worker.js` | `initialize()` 构造执行器；消息 switch 新增 `EXECUTE_MULTI_PLATFORM` 分支 |
| 外部用户 UI | `chrome-extension/public/popup.html` / `popup.js` | 多平台勾选面板、topic 输入、触发按钮与结果区（`data-testid=multi-platform-*`）；发 `EXECUTE_MULTI_PLATFORM` |
| 权限 | `chrome-extension/manifest.json` | `host_permissions` 增加 `http://127.0.0.1:8000/*`（SW 要 fetch 本地后端）；**未**加入 `content_scripts.matches` |
| 绊线翻转 | `chrome-extension/tests/multiplatform-unwired.test.mjs` | 从「必须带 `@unwired`」翻转为「四路入口必须同时存在」；拆任一路都会红 |
| 行为测试 | `chrome-extension/tests/multiplatform-executor.test.mjs`（新增） | chrome mock 证明：只对活跃标签并发 `SEND_TO_AI`、冻结站不进结果、真实回复进 `real_responses`、零真实回复直接失败 |
| 跨文件一致性 | `tests/platform-registry.test.mjs` / `tests/external-user-path.test.mjs` | 前者改断言 `MULTI_PLATFORM_TARGETS` 与 `ACTIVE_PLATFORM_IDS` 一致；后者允许本地后端作为 host permission 唯一例外 |
| 变异锚 | `chrome-extension/tests/real-machine/mutation-check.mjs` | 退役 3 条旧 `@unwired` 锚，新增 4 条已接线锚（拆 SW 分支 / popup 改发错误 type / 白名单混入 stepfun / 零真实回复回落 mock） |
| 真机脚本 | `chrome-extension/tests/real-machine/multi-platform-e2e.mjs`（新增） | 接冻结闸门 `assertCandidatesAllowed(IDS, { allowFrozen: false })`；接 SW 缓存清理；运行时探针从 popup 页面发消息（SW 不会派发给自己） |

## 1 · 真机 E2E 判据与结果

主证据：`collaboration/results/real-machine-runs/evidence/EXAMPLE2-MULTI-2026-11-22.json`

| 判据 | 结果 |
|---|---|
| UI 点按真实发生 | `ui_click: true`；popup 状态 `共创成功：3 站真实回复已用于共识与风格注入` |
| 三站真实回复进入 `real_responses` | `realResponseCount: 3`，`failedPlatformCount: 0`，`consensus.mode: real_chrome` |
| 共识产物非空 | `consensus.sources` 三条（yuanbao / chatglm / yiyan，各 confidence 0.9） |
| 风格注入产物非空 | `soulInjection.success: true`，`personalized_content` 11764 字，`strategies_applied: 3`，profile = 董宇辉风格 |
| 冻结站不出现 | 回执 platforms / tab_states 仅 yuanbao、chatglm、yiyan；stepfun / kimi / longcat 零出现 |
| 问题列表为空 | `problems: []`，`verdict: PASS` |

各站真实回复（`platformExecution.aiResponses`）：

| 站 | 字数 | messageCount | 耗时 | 备注 |
|---|---|---|---|---|
| yuanbao | 562 | 2 | 17503 ms | 内容完整，含开头/正文/场景/边界/可带走内容 |
| chatglm | 10930 | 1 | 38504 ms | 含思考过程与 mermaid 样式片段（站点原样输出，未清洗） |
| yiyan | 213 | 1 | 17590 ms | 简洁定义 + 与聊天机器人对比 |

截图工件（同回执目录）：`EXAMPLE2-popup-before/after-2026-11-22T05-47-52-018Z.png`、
`EXAMPLE2-yuanbao-after-…png`、`EXAMPLE2-chatglm-after-…png`、`EXAMPLE2-yiyan-after-…png`。

### 1.1 关于 commit 归属（2026-11-22 补记）

回执的 `git_head` 字段记录的是**跑测前的基线** `a9430c439330dca86252f44c8ac7eef6eefe6dea`；
当时接线改动还在工作区，E2E 加载的是工作区 `dist/` 构建产物。所以这一字段**不能直接读成
「a9430c4 已支持多平台共创」**。

随后接线改动已提交为 **`c41626191ae8eeac12cb13496d312a4632ae1df2`**（52 文件，含全部生产代码、
测试、文档与证据）。提交的工作区内容就是回执当时的代码状态，因此**回执对应的代码树 ==
c416261 的树**。在该 HEAD 干净树上重跑门禁：`npm test` **862/862，受跟踪 75/75、未跟踪 0**，
结论已是 commit 级。watcher 运行时产物 `token-watch-offline.jsonl` 按
`tracked-artifact-hygiene` 排除在提交之外，不属于成果。

## 2 · 离线门禁（本轮改动后复跑）

| 门禁 | 结果 |
|---|---|
| `npm test`（扩展全套） | **862/862 pass**，受跟踪 **75/75**、未跟踪 **0**（HEAD `c416261` 干净树，见 §1.1） |
| 适配器矩阵 | **109/125 passed / 0 failed / 16 skipped**（SKIP 不是 PASS） |
| 治理 pytest（3 份门禁，独立 `--basetemp`） | **14 passed** |
| `openspec validate --all` | **6 passed / 0 failed** |
| 变异锚单文件预检（`MUTATION_TESTFILE=multiplatform-executor.test.mjs`） | **1/1 被杀死** |
| 全量变异 | 见 §4 回填 |

### 2.1 变异锚的一处实测修正

新增的第 4 条变异锚初版 `find` 写的是 `platformResults?.aiResponses.length`，
而重写后的执行器变量名是 `platformExecution.aiResponses.length`。
变异检查器对「找不到待替换片段」会**报错并计入 survivors**（不会静默跳过），
所以这不是「悄悄少杀一条」，而是会让整轮门禁变红。已把 `find` 改为实际变量名，
并先跑单文件预检确认锚有效，再启动全量变异。

### 2.2 全量复跑发现的变异锚撞车

第一次全量变异存活 1 条：`N20：状态行渲染回退 innerHTML（错误串注入复辟）`。
根因不是产品缺陷，而是本次接线在 `popup.js` 新增了 `setMultiPlatformStatus()`，
其中也写了 `item.textContent = text;`，与既有 Studio 状态渲染**同名**。
变异检查器用 `String.replace` 只替换第一处，于是变异打在新代码上，
而守护用例测的是旧代码 ⇒ 锚存活。

修法：给两条锚各带上下一行（`studioStatusEl.appendChild(item)` /
`multiPlatformStatusEl.appendChild(item)`）使其唯一；同时给新状态区补一条测试与专属锚。
单文件复检 **30/30 全杀**。检查器会把存活锚报出来（不会静默放行），
但这件事提醒：**新增与旧代码同名的片段，会让旧锚悄悄失去针对性**。

## 3 · D0/D1/D2/D3 定位

| 阶段 | 接线前（11-18 裁定） | 接线后（11-22 本轮） |
|---|---|---|
| 阶段 1 多平台并发注入 | **D1**（代码在、四路入口全无、无法点按） | **D3**（popup 点按 → 三站真实回复 → 回执） |
| 阶段 2 后端共识 | D2（API 可独立调通） | D3（真实回复以 `real_responses` 进入，`mode=real_chrome`） |
| 阶段 3 风格注入 | D2（API 可独立调通） | D3（产物 11764 字落回执） |
| **范例二整体** | **D1 + D2**（不能说跑通） | **D3**（可以说跑通） |

四范例总口径因此从「2 个 D3 + 范例二 D1/D2 + 范例四 D0」变为
**「3 个 D3（范例一/二/三）+ 范例四 D0 明确不验收」**。

## 4 · 回填：全量变异

**223/223 全部被杀死，0 存活，退出码 0。** 这一轮是在 §2.2 的锚撞车修复之后跑的；
首次全量曾因同名片段存活 1 条 N20 锚，已修。当前 223 条含 4 条范例二接线锚与
1 条多平台状态区新锚。

**提交后复核**：在成果 commit `c416261` 的干净树上重跑全量变异，仍为 **223/223 全杀、
EXIT=0**，与提交前一致——锚与代码一起进了同一个 commit，结论可随 commit 复现。

收尾仍报 `.mutation-tmp/` 残留 245 个文件的环境警告：沙箱 safe-delete 的 turn 批量阈值 50
触发 `SAFE_DELETE_BULK_CONFIRM_REQUIRED`；检查器如实报数、不改退出码，路径在 `.gitignore` 内。
这是检查器自身 2026-11-21 修过的诚实性行为（删不掉必须报数，不许静默吞掉），**不影响变异结论**。

## 5 · 风险与边界

- **机器判定 ≠ 人工验收**：`verdict: PASS` 只证明链路跑通且产物非空，不证明内容质量合格；chatglm 回复夹带思考过程与 mermaid 样式片段，需人工目检截图判断是否可接受。
- **登录信号强度不一**：yuanbao / yiyan 取到账号信号；chatglm 只有「输入框可见 + 无登录提示 + 非认证路径 + 无登录弹窗」，回执如实写「看起来有人登录了」，不构成真人登录证据。
- **共识/风格后端是 fallback 模式**：`backend.health.mode = fallback`、`soulInjection.mode = fallback`。这说的是**后端引擎**的模式，不影响共识的 `real_chrome` 来源判定——`real_responses` 确实来自三站真机。
- **权限只加本地后端**：`http://127.0.0.1:8000/*` 仅进 host permissions，不进 content_scripts.matches，避免内容脚本注入本地后端页面。
- **冻结站未碰**：本轮没有用 `ALLOW_FROZEN` 变相放宽；解冻条件仍逐站写在 `known_gaps.json` N81。
- **commit 归属**：见 §1.1，成果已提交为 `c416261`，门禁在该 HEAD 干净树上重跑为 commit 级；
  真机回执的 `git_head=a9430c4` 是跑前基线，不是成果所在 commit。

## 6 · 回滚

- 生产代码改动集中在 `chrome-extension/src/background/{multi-platform-targets,multi-platform-backend-client,multi-platform-executor,service-worker}.js`、
  `chrome-extension/public/{popup.html,popup.js}`、`chrome-extension/manifest.json`；回滚用 `git revert` 对应提交或逐文件还原。
- `dist/` 是构建产物，回滚源码后须重跑 `npm run build`，否则运行时仍在用旧产物（本轮 E2E 曾因此出现 `Unknown message type`）。
- 真机回执与截图是只读证据，不随回滚删除；如需清理须单独裁定。

## 7 · 留档文件

```
collaboration/results/RESULT-EXAMPLE2-MULTI-2026-11-22.md          （本文）
collaboration/results/real-machine-runs/evidence/
  EXAMPLE2-MULTI-2026-11-22.json
  EXAMPLE2-popup-before-2026-11-22T05-47-52-018Z.png
  EXAMPLE2-popup-after-2026-11-22T05-47-52-018Z.png
  EXAMPLE2-yuanbao-after-2026-11-22T05-47-52-018Z.png
  EXAMPLE2-chatglm-after-2026-11-22T05-47-52-018Z.png
  EXAMPLE2-yiyan-after-2026-11-22T05-47-52-018Z.png
```
