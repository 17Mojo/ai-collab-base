# RESULT — 范例三 ACK 链复测（TASK-EXAMPLE3-ACK-E2E-004，治理改动回归）

- **状态**: completed

> 执行日期：2026-11-23 17:13–17:18 GMT+8
> 执行者：WorkBuddy（Agent 模式，用户「继续推进，按建议换个方向」授权）
> 目的：N82 / N86 / N87 三个治理层改动后，验证范例三 ACK 协议链在真实工作区仍成立。
> 口径：只记录实际输出，不写预期输出；与文档不符处单列为发现。
> 执行时 HEAD：`12251b9`

## 执行命令

（本轮按 N84 修正后的入口执行，不再使用已失效的 `ack-watchdog`）

```bash
python3 -m ai_collab.cli tasks register --task-id TASK-EXAMPLE3-ACK-E2E-004 --ai claude_code \
  --description "治理改动（N82/N86/N87）后复测范例三 ACK 链" \
  --result-file collaboration/results/RESULT-EXAMPLE3-ACK-E2E-004.md --apply
python3 -m ai_collab.cli dispatch --include-pending
python3 -m ai_collab.cli ack --task-id TASK-EXAMPLE3-ACK-E2E-004 --ai claude_code --status ok
python3 -m ai_collab.cli receipt
python3 -m ai_collab.cli tasks update --task-id TASK-EXAMPLE3-ACK-E2E-004 --status testing --apply
python3 -m ai_collab.cli receipt
python3 -m ai_collab.cli tasks audit-result-consistency
```

## 验证结果

### 前半链（register → dispatch → ack）

| 步骤 | 实际输出 |
|---|---|
| `tasks register --apply` | `任务已注册: TASK-EXAMPLE3-ACK-E2E-004` |
| `dispatch --include-pending` | 模式 apply；`AGENT_DISPATCH_ORDERS_latest.md` 与两份 `AGENT_TRIGGER_*_latest.md` 刷新；assignees `claude_code, codearts_agent` |
| `ack --status ok` | `X.ACK|task=TASK-EXAMPLE3-ACK-E2E-004|status=ok|result=collaboration/results/RESULT-EXAMPLE3-ACK-E2E-004.md` |

### 后半链（receipt → testing → receipt）

| 次序 | candidate | completed | error | 任务状态 |
|---|---|---|---|---|
| 第一次 `receipt`（未转 testing） | 0 | 0 | 0 | 仍 `pending` |
| 转 `testing` 后 `receipt`（首跑，文档缺段） | 1 | 0 | 1 | 仍 `testing` |
| 补全文档段落后 `receipt` | **1** | **1** | **0** | **`completed`** |

三次实测说明：`dispatch` 只写派发状态、不改任务状态，而回执桥只吃 `status=testing` 的候选——
与上轮 F2 记录一致，**这是文档缺步，不是回执故障**。本轮把它复现了一次，未改写结论。

### 附带发现（新）：回执对 RESULT 结构有硬门禁

首次 `receipt` 返回 `error_count=1`，`category=result_file_invalid`：

```
result_file missing sections: ['验证结果', '风险', '回滚']
```

即回执不是「有文件就收」，而是校验段落骨架。补上三段后立刻 `completed_count=1`。
这是**门禁正常履职**（防止占位文件骗过回执），记录在此以免下次误判为功能故障。

### 一致性审计（两种口径都对）

中间态（任务 `completed`、文档头 `in_progress`）：

```
audited=22  consistent=21  mismatch=1  unparseable=0
issue: TASK-EXAMPLE3-ACK-E2E-004 type=terminal_status_mismatch state=completed result=implementing
```

这一行正是 **N82 修复的生产验证**：`unparseable=0`（修复前此处必报「解析不了」），
且错误被正确归类为「状态不一致」，`result=implementing` 说明 `in_progress` 已被解析成状态机规范值。

文档头同步为 `completed` 后终态：

```
audited=22  consistent=22  mismatch=0  unparseable=0
```

## 风险

- 本轮 `receipt` 触发的 `post-receipt hygiene` 会执行工作区治理（`blocked=False errors=0`），
  如工作区有未暂存改动会被治理流程识别；本轮已确认 `errors=0`。
- 任务 `TASK-EXAMPLE3-ACK-E2E-004` 留在状态库中，`sentinel` 性质与 003 一致；
  如需清理须显式删除，不在本轮范围。
- 审计 `audited=22` 比上轮 21 多一条，是本轮新增任务的预期结果，非口径漂移。

## 回滚

- 任务记录：从 `logs/collaboration_state.json` 移除 `TASK-EXAMPLE3-ACK-E2E-004` 即可；
- ACK 桥接：`logs/agent_ack_bridge_state.json` 中对应条目同步移除；
- 文档：删除本文件与 `RESULT-EXAMPLE3-ACK-E2E-004.md` 的引用即可，无代码改动，无迁移。
