# RESULT — 三范例全量真机复跑（新主题：雨后空气气味）· 2026-11-22

- **状态**: completed
- 日期：2026-11-22 16:01–16:18 GMT+8
- 执行者：WorkBuddy（Agent 模式，用户「再全量 真机 进行范例一、二、三 测试，主题你自己重新选」授权）
- 工作区：`/Users/raymondna/Documents/AI-collab/ai-collab-base`
- 执行时 HEAD：`01f3ce17e0e4708d1c72d26b6ee2fec9b7f39229`
- 主题：**为什么雨后空气闻起来特别清新？**（与 11-22 旧轮「AI 智能体（Agent）到底是什么」完全不同）
- 范围：活跃白名单 4 站（`yuanbao` / `chatglm` / `yiyan` / `deepseek`），冷冻三站零触碰，全程不带 `ALLOW_FROZEN`

## 0 · 总判

| 范例 | 档位 | 判据 | 结果 |
|---|---|---|---|
| 一 · 小红书测评内容创作 | **D3** | 4 站各 8/8 步、7 次真实 button 发送、final_content 非空 | ✅ 4/4 PASS，32/32 步 |
| 二 · 多平台 AI 共创 | **D3** | popup 点按 → SW 并发 → 4 站真实回复 → `consensus.mode=real_chrome` → 风格注入 | ✅ PASS，4 站真实回复，problems=[] |
| 三 · 多 Agent 开发协作（ACK） | **D3** | register → dispatch → ack → receipt 全链 + 一致性审计 | ✅ `completed_count=1`、`consistent=21` |

**三范例均 D3。** 范例四仍 D0（NotebookLM REAL 依赖宿主注入 MCP），明确不验收，不在本轮范围。

## 1 · 执行命令

```bash
# 前置：本地后端（127.0.0.1:8000，/health=200）与常驻浏览器 host（127.0.0.1:9223）
EV=collaboration/results/real-machine-runs/evidence

# 范例一：4 站串行，每站独立回执，新主题另存不覆盖旧证据
for p in yuanbao chatglm yiyan deepseek; do
  PLATFORM=$p TOPIC='为什么雨后空气闻起来特别清新？' \
  OUT=$EV/L2-$p-auto-2026-11-22.rain-scent.json \
  SHOT=$EV/L2-$p-auto-2026-11-22.rain-scent.png \
    node tests/real-machine/l2-platform-auto.mjs
done

# 范例二：4 站并发（默认脚本是 3 站，本轮显式覆盖为全活跃站）
OUT=$EV/EXAMPLE2-MULTI-2026-11-22.rain-scent.json \
TOPIC='为什么雨后空气闻起来特别清新？请用一段话解释成因，并说明它和普通"空气变干净"的区别。' \
PLATFORM_IDS='yuanbao,chatglm,yiyan,deepseek' \
  node tests/real-machine/multi-platform-e2e.mjs

# 范例三：CLI 协议链，见 collaboration/results/RESULT-EXAMPLE3-ACK-E2E-003.md
```

## 2 · 验证结果

### 2.1 范例一（Pack 8 步 × 4 站）

| 站 | 状态 | 步骤 | 真实发送 | final_content | 发送路径 |
|---|---|---|---|---|---|
| yuanbao | completed / success=true | 8/8 | 7 | 931 字 | button ×7，`matchesExpected=true` |
| chatglm | completed / success=true | 8/8 | 7 | 528 字 | button ×7，`matchesExpected=true` |
| yiyan | completed / success=true | 8/8 | 7 | 713 字 | button ×7，`matchesExpected=true` |
| deepseek | completed / success=true | 8/8 | 7 | 473 字 | button ×7，`matchesExpected=true` |

四份回执的 `topic_info.topic` 均为新主题，无旧主题残留；各站 `hook_statement` / `explanation_text` /
`use_cases` / `boundary_notes` / `takeaway_content` / `visual_content` 六段全部非空。
截图同目录 `L2-*-rain-scent.png`。

### 2.2 范例二（多平台共创）

回执 `EXAMPLE2-MULTI-2026-11-22.rain-scent.json`：

- `verdict=PASS`、`ui_click=true`、`platforms=[yuanbao, chatglm, yiyan, deepseek]`、`problems=[]`
- `platformExecution.aiResponses` = 4 站真实回复
- `consensus.mode=real_chrome`、共识文本 9255 字
- 风格注入成品 `finalOutput` 9310 字，但 **`soulInjection.mode=fallback`**：
  注入前 9255 字 → 后 9310 字，**净增 55 字**（开头「就像」+ 结尾两段模板句 +
  `【方法论】`/`【核心观点】`两标签），共识原文 99.4% 未动。不得表述为「AI 重写全文」；
  REAL 链路需 `SOUL_ENGINE_AVAILABLE=true` + `SOUL_AI_SERVICE_URL`，本轮均未配置。
- `git_head=01f3ce1`（执行时 HEAD）

脚本运行时确认 SW 候选 `npganfoeb…` 源码与运行时都命中、长度 150748。

### 2.3 范例三（ACK 协议）

取证文件 `RESULT-EXAMPLE3-ACK-E2E-003.md`，实测：

- `tasks register` 成功；`dispatch` `candidate_count=1, dispatched_count=1`
- `ack` 输出 `X.ACK|task=TASK-EXAMPLE3-ACK-E2E-003|status=ok|result=...`
- 第一次 `receipt`（未转 testing）`candidate_count=0` —— F2 复现
- 补 `tasks update --status testing` 后 `receipt`：`candidate_count=1`、`completed_count=1`、`state_updated=true`
- `tasks audit-result-consistency`：修正状态头后 `audited=21`、`consistent=21`、`mismatch=0`、`unparseable=0`

## 3 · 本轮环境修复与新发现

### 3.1 真机基础设施阻塞（N83，已修）

首轮四站全部卡在 `FAIL: 没等到扩展 service worker`，与站点、登录态无关。排查链见 N83：
Playwright 默认注入 `--disable-extensions` 废掉 `--load-extension`，且 Chrome 147 要求未打包扩展
开启开发者模式。已在 `browser-host.mjs` / `browser-attach.mjs` 补
`ignoreDefaultArgs: ["--disable-extensions"]` 与 `--enable-unsafe-extension-debugging`，
并在 profile 开启开发者模式；随后 SW 自检 `hasGate/hasStatusSelector/hasMin50` 全 true，四站恢复。

附带教训：用 `connectOverCDP` 诊断后调 `browser.close()` 会连带关掉常驻 host（SIGTERM），
正在跑的 Pack 会断在 `page.evaluate`。本轮因此中断过一次，之后改为只用 HTTP 探测 host 存活。
当前沙箱下 `launchctl bootstrap` 报 I/O error，launchd 托管不可用，后台 `serve` 为可行方式。

### 3.2 审计误判（N82，已修）

首次审计出现 `unparseable_result_header`。根因不在结果文件流程，而在
`normalize_task_status()`：下划线先被 `_clean_status_token()` 剥掉，`in_progress` → `inprogress`，
导致匹配字面量 `"in_progress"` 的分支永远不可达。结果文件状态头按已收口状态改为 `completed`
后复审全绿；解析缺陷单独登记，未在本轮改门禁代码。

**修复轮（同日，N82 closed）**：`_clean_status_token()` 不再全局剥下划线——`[*~`]` 照旧清，
`_` 只剥「包裹强调」的首尾（`_x_` / `__x__`），标识符内的 `_` 保留；`in_progress / in progress /
in-progress / inprogress / 进行中` 统一归到状态机规范值 `implementing`（对齐
`StateManager.TASK_STATUS_ALIASES`），使状态头与 state 用同一把尺子比对。补 4 条回归测试
（含「已 completed 但头写 in_progress」必须判 `terminal_status_mismatch` 而非「解析不了」）。
本工作区复审 21/21 consistent、`unparseable=0`，与修复前一致（该文件状态头早已按流程改为 `completed`）。

### 3.3 失效命令（N84，open）

历史取证文档里的 `cli ack-watchdog` 在当前版本报 `invalid choice`，现入口是
`ack-remediation` / `run`。协议主链不受影响。

## 4 · 门禁

| 门禁 | 结果 |
|---|---|
| `npm test`（扩展全套） | **862/862**，受跟踪 75/75、未跟踪 0 |
| 全量变异 | **223/223 全部被杀死、0 存活** |

变异收尾报 `.mutation-tmp/` 残留 293 文件（safe-delete turn 阈值 50 触发，路径在 `.gitignore` 内），
与 11-22 上一轮同形态；检查器自己把「删不掉」报出来，不影响变异结论。

## 5 · 风险

- 范例一/二会真实发送消息、消耗站点额度；冷冻三站零触碰。
- 浏览器启动参数改动影响所有真机脚本的启动路径，已用单测与全量变异验证。
- deepseek 登录预检未取到账号信号（只有「看起来有人登录了」），但 Pack 8/8 完成，
  按既有口径把账号信号当证据强度标注、不作为通过判据。

## 6 · 回滚

- 三范例回执与本报告均为新增文件，删除即可撤销本轮留痕。
- 范例三任务链（`TASK-EXAMPLE3-ACK-E2E-003`）的撤销方式见其 RESULT 的「回滚」段。
- 浏览器启动参数改动如需回滚，revert `browser-host.mjs` / `browser-attach.mjs` 两处；
  但开发者模式是 profile 侧持久化设置，需手动关闭。
