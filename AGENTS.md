# AGENTS.md — 双 Agent 协作规则入口

本文件是 Claude Code 与 CodeArts 的**共同规则入口**。完整协作规则以同目录 `CLAUDE.md` 为单一事实源。
本文件保留机读的必读文件清单，供 `scripts/validate_collaboration_governance.py` 校验。

## 必读文件（机读清单）

以下每行须为**纯相对路径**（不得加 `-`、反引号、引号或任何前缀），校验脚本按整行精确匹配。

collaboration/AI_BEHAVIOR_CONSTRAINT_FILES.md
collaboration/COLLABORATION_GUIDELINES.md
collaboration/PROTOCOL.md
rules/AI-COLLABORATION-STANDARDS.md

## 共享记忆

- 记忆镜像事实源：`memory/`（由 CodeArts 记忆单向同步生成，只读）
- 索引：`memory/MEMORY.md`
- 同步命令：`python3 scripts/sync_agent_memory.py`
- 校验命令：`python3 scripts/sync_agent_memory.py --check`

## 当前主线与验证面冻结令（2026-12-10 起）

**产品现状以 `docs/SOURCE-OF-TRUTH.md` 为单一事实源**，本文件与 `CLAUDE.md` / README
里的状态字段都不许另写一份。发现不一致：以事实源为准，改对方并在事实源 §7 留一行。

**主线只有一条**：L2-b（真人发送 + 观测器）与 L2-c（真人外部走查）取证 → 路线 A/B 裁定。

**冻结令（主线走完即解除）**：

1. 不加新探针、不加新 gate、不加新台账条目（阻塞主线的除外）。
2. 新问题一律进 backlog，不开工。
3. 真机脚本只跑服务主线的（`dom-contract-probe` 的 L1 预检、`l2-send-observer`）。
4. 过期探针记 backlog，不在本轮修。

> 这条冻结令本身**不再**配新的 gate/探针去守 —— 那正是它要止住的自我复制循环。
> 挡住后续 Agent 的是本条 + `docs/SOURCE-OF-TRUTH.md` §6，靠人读，不靠脚本。