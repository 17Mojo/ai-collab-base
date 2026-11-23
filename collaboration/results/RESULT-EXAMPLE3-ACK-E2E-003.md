# RESULT — 范例三端到端 ACK 流复测（TASK-EXAMPLE3-ACK-E2E-003）

> 执行日期：2026-11-22
> 执行者：WorkBuddy（Agent 模式，用户「再全量真机进行范例一、二、三测试」授权）
> 目的：在新主题（雨后空气气味）重跑三范例时，同步复测范例三 ACK 协议链，确认 D3 仍成立。
> 口径：只记录实际输出，不写预期输出；与文档不符处单列为发现。

- **状态**: completed

## 执行命令

```bash
python3 -m ai_collab.cli orchestration detect
python3 -m ai_collab.cli orchestration status
python3 -m ai_collab.cli tasks register \
  --task-id TASK-EXAMPLE3-ACK-E2E-003 --ai claude_code \
  --description "重跑范例一/二/三全量真机（新主题：雨后空气气味），生成 D3 回执" \
  --result-file collaboration/results/RESULT-EXAMPLE3-ACK-E2E-003.md --apply
python3 -m ai_collab.cli dispatch --include-pending
python3 -m ai_collab.cli ack --task-id TASK-EXAMPLE3-ACK-E2E-003 --ai claude_code --status ok
python3 -m ai_collab.cli receipt
python3 -m ai_collab.cli tasks update --task-id TASK-EXAMPLE3-ACK-E2E-003 --status testing --apply
python3 -m ai_collab.cli receipt
python3 -m ai_collab.cli ack-watchdog
python3 -m ai_collab.cli tasks audit-result-consistency
```

> ⚠️ 上面 `ack-watchdog` 这行本轮**就是失败点**（F8）：报 `invalid choice: 'ack-watchdog'`。
> 现入口见 F8 补注——不是 `ack-remediation`，而是聚合步骤自动执行。原文命令按取证留痕保留。

## 验证结果

### 测试结论

**前半链实测（2026-11-22 16:01:50 GMT+8）：**

| 步骤 | 实际输出 | 判定 |
|---|---|---|
| `orchestration status` | `active` / `multi_agent`；AGENT_ARCH→claude_code `connected`；AGENT_EXEC→codearts_agent `unavailable` | ✅ 成立（F4 复现） |
| `tasks register` | `任务已注册: TASK-EXAMPLE3-ACK-E2E-003`，`AI: claude_code` | ✅ 成立 |
| `dispatch --include-pending` | `candidate_count=1`、`dispatched_count=1`、`mode=fallback`；派单含本任务 | ✅ 成立 |
| `ack` | `X.ACK\|task=TASK-EXAMPLE3-ACK-E2E-003\|status=ok\|result=collaboration/results/RESULT-EXAMPLE3-ACK-E2E-003.md` | ✅ 成立（前缀 X，F1 口径复现） |
| `receipt`（未转 testing） | `candidate_count=0`、`completed_count=0`、`state_updated=false` | ❌ F2 复现：文档四步骤缺 `tasks update --status testing` |
| `tasks update --status testing` | `任务状态已更新: TASK-EXAMPLE3-ACK-E2E-003 -> testing` | ✅ 补步成功 |

**后半链实测（2026-11-22 16:04 GMT+8）：**

| 步骤 | 实际输出 | 判定 |
|---|---|---|
| `receipt`（转 testing 后） | `candidate_count=1`、`completed_count=1`、`error_count=0`、`state_updated=true`、`completed_tasks=[TASK-EXAMPLE3-ACK-E2E-003]` | ✅ 成立 |
| `ack-watchdog` | **命令不存在**：`invalid choice: 'ack-watchdog'`；当前 CLI 子命令表只有 `ack` / `ack-remediation`，无此入口 | ❌ 文档命令失效（F8） |
| `tasks audit-result-consistency`（首次） | `audited=21`、`consistent=20`、`mismatch=0`、`unparseable=1`；issue=`TASK-EXAMPLE3-ACK-E2E-003 type=unparseable_result_header` | ❌ 解析缺陷（F9，非本文件流程错误） |
| 修正状态头后复审 | `audited=21`、`consistent=21`、`mismatch=0`、`unparseable=0`、`missing_result=0` | ✅ 全绿 |

**判定：** 协议主链 register → dispatch → ack → receipt 全部走通并留回执，范例三 D3 保持成立；
F8/F9 是本轮新暴露的两个旁支问题，不影响 D3 结论，但需分别登记。

## 发现

### F1〔文档口径·复现〕ACK 前缀走 assignee_role，不是 provider 兜底表

`claude_code` 在 AGENT_ARCH 角色下发出的 ACK 前缀是 `X`（`X.RUN` → `X.ACK`），不是文档 provider 表里的 `C`。照文档 grep `C.ACK` 会找不到。

### F2〔文档口径·复现〕四步骤缺「转 testing」，按文档原文走不到回执

`dispatch` 只写派发状态，不改 `collaboration_state.json` 的任务状态；回执桥过滤 `status != "testing"`。本轮第一次 `receipt` 实测 `candidate_count=0`，补 `tasks update --status testing` 后才有候选。这是文档步骤缺项，不是回执功能故障。

### F8〔文档命令失效·新发现〕`ack-watchdog` 已不在 CLI 子命令表

E2E-001 记录的 `python3 -m ai_collab.cli ack-watchdog` 在当前版本报
`invalid choice: 'ack-watchdog'`；现有入口是 `ack-remediation`（支持 `--dry-run` / `--task-id`）
与 `run`（串联 dispatch/receipt/benefit）。属取证文档命令陈旧，不是看门狗功能消失。

**补注（2026-11-23，N84 closed）**：上面这句把两件事并列了，容易误读成「用 `ack-remediation` 顶替看门狗」，
**两者职责不同**。精确入口关系是：

| 想要 | 现在怎么触发 | 落盘/后果 |
|---|---|---|
| 真实重派 + 刷新 payload | 任跑 `cli run` / `cli dispatch` / `cli receipt` / `cli daily-report`——聚合步骤会自动执行 `run_ack_watchdog(dry_run=False)` | 写回 dispatch 状态 + `logs/ack_watchdog_report.json` |
| 只观测不写回 | `cli sessions health`（内部 `dry_run=True`） | 进 session health 聚合，不改状态 |
| 审计历史非显式 ACK 残留 | `cli ack-remediation [--dry-run] [--task-id]` | 标记 bridge 残留，**不重派** |

### F9〔代码缺陷·新发现〕状态头 `in_progress` 会被判 `unparseable_result_header`

- 复现：`parse_result_header_status("- **状态**: in_progress")` 返回 `''`。
- 根因链：`_clean_status_token()` 先执行 `re.sub(r"[*_~`]+", "", token)` 剥掉下划线，
  `in_progress` → `inprogress`；`normalize_task_status()` 随后匹配的却是字面量
  `"in_progress"` / `"in progress"` / `"进行中"`，该分支**永远不可达**。
- 影响：任何状态头写 `in_progress` 的终态结果文件都会被审计误判为「无法解析」，
  而非与任务状态比对。与 F2 的「文档缺步」不同，这是实现缺陷。
- 本轮处理：RESULT 状态头按已收口的任务状态同步为 `completed`（流程正确做法）；
  解析缺陷单独登记台账，不在本文件里改门禁代码。

### F4〔配置矛盾·复现〕主执行者绑定在 unavailable 的 provider 上

`orchestration status` 显示 `AGENT_EXEC → codearts_agent [主执行者]`，而 detect 报 `unavailable`。本轮走 AGENT_ARCH 路径未被阻塞；与 E2E-001 同一形态，维持已登记口径。

## 风险

- 本轮会向 `logs/collaboration_state.json` 等治理状态文件追加一条新任务及其 ACK/回执痕迹，属可追溯增量，不覆盖历史任务。
- `ack` 是声明不是验收（F3）：产物存在性与格式由 `receipt` 的 `check_result_file` 与一致性审计把关。本文件在 receipt 之前落盘，避免撞上「ACK 成功但产物缺失」的假闭环。
- 并行风险：本轮范例一/二真机脚本不写治理状态文件，与 CLI 链无交叉写。

## 回滚

- 任务链可撤销：删除本任务在 `logs/collaboration_state.json`、`logs/agent_ack_bridge_state.json`、`logs/agent_dispatch_state.json`、`logs/agent_receipt_state.json` 中 id 为 `TASK-EXAMPLE3-ACK-E2E-003` 的条目，并删除本 RESULT 文件。
- 范例三协议链本身不改代码。本轮为恢复真机环境改过 `browser-host.mjs` / `browser-attach.mjs`
  的浏览器启动参数（见 N83），那属于范例一的前置修复，不随本任务的回滚一起撤销。
- 若回执审计判定产物格式不合格，优先修本文件措辞后重跑 `receipt`，不要改门禁判据。
