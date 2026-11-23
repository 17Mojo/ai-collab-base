# RESULT — 范例三 ACK 链复测（005）· 2026-11-23

- **状态**: completed

- 日期：2026-11-23 18:24–18:27 GMT+8
- 执行者：WorkBuddy（Agent 模式，用户「全量测试范例一、二、三」授权）
- 执行时 HEAD：`4fcc27f`（N90 一键初始化提交）
- 目的：与范例一/二同轮复跑，确认 ACK 链在 N90 改动后仍闭环
- 入口：按 N84 修正后的序列，**不使用**已失效的 `ack-watchdog`

## 执行命令

```bash
python3 -m ai_collab.cli tasks register --task-id TASK-EXAMPLE3-ACK-E2E-005 --ai claude_code \
  --description "全量复跑：范例三 ACK 链（点按测试同轮）" \
  --result-file collaboration/results/RESULT-EXAMPLE3-ACK-E2E-005.md --apply
python3 -m ai_collab.cli dispatch --include-pending
python3 -m ai_collab.cli ack --task-id TASK-EXAMPLE3-ACK-E2E-005 --ai claude_code --status ok
python3 -m ai_collab.cli receipt
python3 -m ai_collab.cli tasks update --task-id TASK-EXAMPLE3-ACK-E2E-005 --status testing --apply
python3 -m ai_collab.cli tasks audit-result-consistency   # 中间态快照
python3 -m ai_collab.cli tasks update --task-id TASK-EXAMPLE3-ACK-E2E-005 --status completed --apply
python3 -m ai_collab.cli receipt
python3 -m ai_collab.cli tasks audit-result-consistency   # 终态
```

## 验证结果

**前半链（register → dispatch → ack）**

| 步 | 结果 |
|---|---|
| register | `任务已注册: TASK-EXAMPLE3-ACK-E2E-005`，AI=claude_code |
| dispatch | 状态路径 `logs/agent_dispatch_state.json`；指令包 `AGENT_DISPATCH_ORDERS_latest.md`；assignees=claude_code, codearts_agent；两份 trigger payload 落盘 |
| ack | `X.ACK\|task=TASK-EXAMPLE3-ACK-E2E-005\|status=ok\|result=collaboration/results/RESULT-EXAMPLE3-ACK-E2E-005.md` |

**中间态审计（任务处于 testing，尚未 completed）**

```
audited=23  consistent=23  mismatch=0  unparseable=0
missing_result=0  artifact_optional=0  missing_failure_reason=0  ack_without_artifact=0
completed_count=0（receipt 报告）
```

`completed_count=0` 符合预期——ACK 的 `ok` 只代表「收到」，任务还没交付，回执桥不该替它收口。
这条与 R2 一致，是设计履职而不是缺陷。

**终态**

| 次序 | candidate | completed | error | 任务状态 |
|---|---|---|---|---|
| `receipt`（ack 后、仍 pending） | 0 | 0 | 0 | 仍 `pending` |
| 转 `testing` 后 `receipt` | **1** | **1** | **0** | **`completed`**（回执桥收口） |
| `tasks update --status completed` | — | — | — | 已是 completed，幂等 |

终态审计：`audited=23 / consistent=23 / mismatch=0 / unparseable=0`。

**本轮的一次操作弯路（记下来省下一个人一次困惑）**：我最初把顺序走成
`receipt → 转 testing → 审计 → 手动置 completed → receipt`，第二次 `receipt` 报
`completed_count=0`。原因不是故障：**回执桥只吃 `status=testing` 的候选**，
任务已经是 completed 就不在候选集里了。把状态退回 testing 重跑 `receipt` 立刻
`candidate_count=1 / completed_count=1`，任务由桥收口。这条在 004 已记为 F2，
本轮**复现**了一次，不是新缺陷。

## 风险

- 本轮 ACK 链是**单任务**验证，不覆盖并发多任务下回执桥的取舍顺序；并发场景仍由既有 e2e 测试守。
- 审计的 `consistent` 判据包含「状态头 vs 状态机」一致性；若后续有人手改 RESULT 状态头而不改状态机，会以 `terminal_status_mismatch` 报出（N82 行为，符合预期）。
- `dispatch` 会写 `collaboration/monitoring/` 下的 payload 文件；这些是运行时产物，纳入提交会造成噪音，本轮按 tracked-artifact-hygiene 未提交。

## 回滚

- 任务层面：`python3 -m ai_collab.cli tasks update --task-id TASK-EXAMPLE3-ACK-E2E-005 --status cancelled --apply`
- 文件层面：`git rm collaboration/results/RESULT-EXAMPLE3-ACK-E2E-005.md`（本文件独立，无代码依赖）
- 状态文件：`logs/agent_receipt_state.json` / `logs/agent_dispatch_state.json` 为运行时状态，如需复位删除对应条目即可，不影响其他任务。
