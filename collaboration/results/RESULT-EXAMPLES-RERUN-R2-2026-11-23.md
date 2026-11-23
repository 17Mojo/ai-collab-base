# RESULT — 治理改动回归：三范例 4 站真机复跑（R2）· 2026-11-23

- **状态**: completed

- 日期：2026-11-23 17:05–17:20 GMT+8
- 执行者：WorkBuddy（Agent 模式，用户「继续推进，按建议换个方向」授权）
- 工作区：`/Users/raymondna/Documents/AI-collab/ai-collab-base`
- 执行时 HEAD：`12251b9`
- **目的**：N82（审计状态头解析）/ N86（陈旧 e2e 断言）/ N87（dry-run 泄漏）三个治理层改动后，
  验证端到端链路未被破坏。**这是回归验证，不是新功能验收。**
- 主题：**为什么雨后空气闻起来特别清新？**（与 11-22 轮相同 ⇒ 受控对比，只让代码变）
- 范围：活跃白名单 4 站（`yuanbao` / `chatglm` / `yiyan` / `deepseek`），冷冻三站零触碰，全程不带 `ALLOW_FROZEN`

## 0 · 总判

| 范例 | 档位 | 判据 | 结果 |
|---|---|---|---|
| 一 · 小红书测评内容创作 | **D3 保持** | 4 站各 8/8 步、7 次真实 button 发送、六段非空 | ✅ 4/4 PASS |
| 二 · 多平台 AI 共创 | **D3 保持** | popup 点按 → 4 站真实回复 → `consensus.mode=real_chrome` → 风格注入 | ✅ PASS，`problems=[]` |
| 三 · 多 Agent 开发协作（ACK） | **D3 保持** | register → dispatch → ack → receipt + 一致性审计 | ✅ `completed_count=1`、终态审计 22/22 |

**结论：三个治理改动均未破坏端到端链路。** 且其中两条改动在真实路径上被**反向验证**（见 §4）。

## 1 · 执行命令

```bash
# 前置：本地后端 127.0.0.1:8000（/health=200）、常驻浏览器 host 127.0.0.1:9223
# 预检（先花 5 秒确认 SW 与登录态，避免跑完 8 步才发现环境坏）
PRECHECK=1 PLATFORM=yuanbao CANDIDATES=yuanbao node tests/real-machine/l2-platform-auto.mjs

EV=collaboration/results/real-machine-runs/evidence

# 范例一：4 站串行，每站独立回执
for p in yuanbao chatglm yiyan deepseek; do
  PLATFORM=$p TOPIC='为什么雨后空气闻起来特别清新？' \
  OUT=$EV/L2-$p-auto-2026-11-23.rain-scent-r2.json \
  SHOT=$EV/L2-$p-auto-2026-11-23.rain-scent-r2.png \
    node tests/real-machine/l2-platform-auto.mjs
done

# 范例二：4 站并发
OUT=$EV/EXAMPLE2-MULTI-2026-11-23.rain-scent-r2.json \
TOPIC='为什么雨后空气闻起来特别清新？请用一段话解释成因，并说明它和普通"空气变干净"的区别。' \
PLATFORM_IDS='yuanbao,chatglm,yiyan,deepseek' \
  node tests/real-machine/multi-platform-e2e.mjs

# 范例三：见 RESULT-EXAMPLE3-ACK-E2E-004.md（按 N84 修正后的入口，无 ack-watchdog）
```

## 2 · 范例一（Pack 8 步 × 4 站）

| 站 | status | 成功步 | button 发送 | final_content | 六段非空 |
|---|---|---|---|---|---|
| yuanbao | completed | 8/8 | 7/7（`matchesExpected=true`） | 529 字 | ✅ |
| chatglm | completed | 8/8 | 7/7（`matchesExpected=true`） | 524 字 | ✅ |
| yiyan | completed | 8/8 | 7/7（`matchesExpected=true`） | 766 字 | ✅ |
| deepseek | completed | 8/8 | 7/7（`matchesExpected=true`） | 906 字 | ✅ |

四份回执 `input.topic` 均为新主题，无旧主题残留；`platformPolicy.active=true` 四站皆真。
截图 `L2-*-2026-11-23.rain-scent-r2.png`（已人工查看 yuanbao 一张：真实会话界面、账号 17Mojo、
正文确为雨后泥土香主题的小红书笔记）。

## 3 · 范例二（多平台共创）与受控对比

| 指标 | 11-22 轮 | 11-23 轮（本轮） | 判读 |
|---|---|---|---|
| `realResponseCount` | 4 | **4** | 一致 |
| `failedPlatformCount` | 0 | **0** | 一致 |
| `consensus.mode` | `real_chrome` | **`real_chrome`** | 一致 |
| `consensus.sources` | 4 | **4** | 一致 |
| `soulInjection.mode` | `fallback` | **`fallback`** | 一致（设计默认） |
| 注入增量 | +55 字 | **+55 字** | 一致（模板固定，逐字可复现） |
| `finalOutput == personalized_content` | True | **True** | 一致 |
| 共识长度 | 9255 | 2219 | **需归因，见下** |

**共识长度差 4 倍的归因（不是代码问题）**：

| 站 | 11-22 回复长度 | 11-23 回复长度 |
|---|---|---|
| chatglm | **8440** | **1326** |
| yuanbao / yiyan / deepseek | 254 / 219 / 336 | 335 / 298 / 254 |
| 四站合计 | 9249 | 2213 |
| 共识长度 | 9255 | 2219 |
| 共识/合计 | **1.00** | **1.00** |

两轮共识长度都**恰好等于**四站回复字数之和（比率恒 1.00），差异全部来自 chatglm 单次输出长度波动
（8440 → 1326）。聚合逻辑没有变，是模型话痨程度变了。

## 4 · 范例三 + 治理改动的反向验证

详见 `RESULT-EXAMPLE3-ACK-E2E-004.md`。摘要：

| 检查点 | 实测 |
|---|---|
| `receipt` 首次（未转 testing） | `candidate_count=0`，任务停 `pending`（F2 复现，文档缺步） |
| 转 testing 后首次 `receipt` | `error_count=1`，`category=result_file_invalid`，缺 `['验证结果','风险','回滚']` 三段 |
| 补全段落再 `receipt` | `completed_count=1`，任务 → `completed` |
| 中间态审计（头 `in_progress`、任务 `completed`） | `unparseable=0`，`type=terminal_status_mismatch`，`result=implementing` |
| 终态审计（头 `completed`） | `audited=22 / consistent=22 / mismatch=0 / unparseable=0` |

**这就是 N82 的生产级验证**：修复前，头写 `in_progress` 会被报「解析不了」；现在它被解析成
`implementing`（状态机规范值），并被正确归类为「状态不一致」——错误分类变得诚实。

**N87 的路径覆盖**：范例三的 `dispatch` / `receipt` 正是走 `_generate_reports_and_summaries`
的命令（apply 模式）。全链跑通、`completed_count=1` 说明「给 `dry_run` 加必填参数 + 三处透传」
没有破坏正常写盘路径（若透传写错成 True，回执不会收口）。

## 5 · 风险与局限

- **机器判定 ≠ 人工验收**：`success=true`、`matchesExpected=true` 只证明链路跑通且产物非空，
  未做语义质量评分。四站内容质量差异（如 deepseek 906 字 vs chatglm 524 字）未评级。
- **单轮样本**：每个组合只跑一次，模型输出长度天然波动（本轮 chatglm 共识贡献从 8440 掉到 1326），
  不要把单轮长度当稳定指标。
- **回执结构门禁是硬约束**：RESULT 缺「验证结果 / 风险 / 回滚」会被 `result_file_invalid` 拒绝，
  这是设计（防占位文件骗过回执），不是故障。
- 任务 `TASK-EXAMPLE3-ACK-E2E-004` 留在状态库，审计基数由 21 → 22，属预期。
- 冷冻三站（stepfun / kimi / longcat）零触碰，`N81` 解冻条件未变。

## 6 · 回滚

本轮**无代码改动**，只新增证据与文档：

- 证据：`evidence/L2-*-auto-2026-11-23.rain-scent-r2.{json,png}`、`EXAMPLE2-MULTI-2026-11-23.rain-scent-r2.json`、
  `EXAMPLE2-*-2026-11-23T09-13-14-864Z.png`、`L2-precheck-2026-11-23.yuanbao.json`；
- 文档：本文件、`RESULT-EXAMPLE3-ACK-E2E-004.md`；
- 状态库：新增任务 `TASK-EXAMPLE3-ACK-E2E-004` 与对应 ACK 桥接条目。

回退方式：删除上述文件 + 从 `logs/collaboration_state.json` / `logs/agent_ack_bridge_state.json`
移除该任务条目即可，无迁移、无 schema 变更。
