#!/usr/bin/env python3
"""用仓库**自己的**校验器，验 `collaboration/tasks/*.md` 的契约与结果文件一致性。

## 为什么需要这个脚本

`python3 -m ai_collab.cli tasks validate-contract` 读的是**运行时状态库**
（`logs/collaboration_state.json`），**不读** `collaboration/tasks/*.md`。
所以「工单文件写好了」**不等于**「工单过了门禁」——必须先把工单登记进状态库，
再让仓库自己的校验器去判。

这个脚本把「登记 → 收口 completed → 契约校验 → 终态一致性审计」串成一步，
而且**只动本工作区的状态文件**，**不写全局状态文件**
（`~/.vscode/ai-collab/collaboration_state.json`）——`_sync_to_global` 与
`_backup_state` 被替换成空操作。全局文件是**镜像**，不是事实源（见 memory）。

## 收口边界：只收口「已完成」的工单（2026-12-21 修订）

**本脚本是完工收口工具，不是状态搬运工。**

旧实现对扫到的**每一张**工单都无条件 `update_task_status(COMPLETED)`，
于是在还有待办的树上跑一次，**待办工单会被一起收口成 completed**。
2026-12-21 整理外部试用记录时踩过一次（`TASK-P1-FIRST-RUN-UX-001`
本该是 pending，被翻成 completed，只能手动改回）。

现在的规则：

- **只有 md 明确声明 `status: completed` 的工单才收口**，收口仍走原有结果文件门禁；
- 其余状态（`pending` / `planning` / `implementing` / `testing` / `failed` /
  `cancelled`，以及**没有 status 字段**的工单）**一律不收口、不改状态**，
  只做契约登记，并在输出里逐条说明为什么跳过；
- `--task-id` 只**收窄**扫描范围，**不能**放宽收口条件——
  定向到一张待办工单，它依然不会被收口。

想要收口一张待办工单？**先把 md 的 `status` 改成 `completed`**——
md 是工单状态的声明事实源（见 `ai_collab/task_md_sync.py`），再跑本脚本。
脚本不替人宣布工单做完了。

门禁判据本身**一个字没改**：结果文件必须存在、章节齐备
（执行命令 / 验证结果 / 风险 / 回滚）、无否定信号、验收命令逐字出现在正文里。
收口失败**不许中断整轮**：一个工单不合规不能掩盖其余工单的问题。

被跳过（非 completed）的工单**不进门禁**——门禁是「准不准收口」的判据，
不是「结果文件写得好不好」的体检。后者按需单跑：
`python3 -m ai_collab.cli tasks check-result --file <结果文件>`。

## 用法

```bash
python3 scripts/verify_task_file_contracts.py                 # 全部工单（只收口 completed）
python3 scripts/verify_task_file_contracts.py --task-id TASK-P1-XXX-001
```

退出码：0 = 全部通过；1 = 有契约问题或一致性不一致。
"""

from __future__ import annotations

import argparse
import sys
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT))

from ai_collab.result_consistency_audit import (  # noqa: E402
    run_terminal_result_consistency_audit,
)
from ai_collab.state_manager import StateManager, TaskStatus  # noqa: E402
from ai_collab.task_md_sync import collect_task_files, parse_frontmatter  # noqa: E402

# 唯一允许收口的状态。md 没声明、或声明的不是这个值 ⇒ 不碰它的状态。
CLOSABLE_STATUS = "completed"

# 一眼能看懂的「为什么没收口」文案，避免输出里出现裸状态值。
STATUS_LABELS = {
    "pending": "待办",
    "planning": "规划中",
    "implementing": "实施中",
    "testing": "测试中",
    "failed": "已失败",
    "cancelled": "已取消",
}


def declared_status(frontmatter: dict[str, Any]) -> str:
    """读 md frontmatter 里声明的工单状态（规范化：小写、去空白）。

    读不到就是空字符串——**空 ≠ 已完成**，调用方据此拒绝收口。
    """
    raw = frontmatter.get("status")
    if isinstance(raw, str):
        return raw.strip().lower()
    return ""


def status_label(status: str) -> str:
    """给人看的状态说明。"""
    if not status:
        return "未声明"
    return f"{STATUS_LABELS.get(status, status)}（{status}）"


def run_verification(
    *,
    repo_root: Path,
    tasks_dir: Path,
    task_ids: Sequence[str] | None = None,
    emit: Callable[..., None] = print,
) -> dict[str, Any]:
    """跑一轮「登记 → 收口 → 契约校验 → 终态一致性审计」。

    返回 ``{"exit_code": int, "closed": [...], "skipped": [...], "close_failures": [...]}``。
    ``closed`` 是**实际收口成 completed** 的工单，``skipped`` 是
    ``(task_id, 声明状态)``——声明状态不是 completed 的工单一律进这里，
    它们的状态一个字节都不改。
    """
    # ── 纪律：全局状态文件与备份一律不写 ───────────────────────────────
    StateManager._sync_to_global = lambda self: None  # type: ignore[method-assign]
    StateManager._backup_state = lambda self: None  # type: ignore[method-assign]

    files = collect_task_files(tasks_dir, list(task_ids) if task_ids else None)
    if not files:
        emit(f"没找到工单文件：{tasks_dir}")
        return {
            "exit_code": 1,
            "closed": [],
            "skipped": [],
            "close_failures": [],
        }

    state = StateManager(workspace_path=str(repo_root))
    close_failures: list[str] = []
    closed: list[str] = []
    skipped: list[tuple[str, str]] = []

    for path in files:
        if not path.exists():
            emit(f"[跳过] 工单文件不存在：{path}")
            continue
        fm = parse_frontmatter(path)
        task_id = fm.get("task_id") or path.stem
        if task_id in state.state.get("tasks", {}):
            # 已登记过：**更新**契约字段，不重复登记（脚本要可重复跑）。
            state.update_task_contract(
                task_id=task_id,
                change_id=fm.get("change_id"),
                assignee=fm.get("assignee"),
                assignee_role=fm.get("assignee_role"),
                reviewer=fm.get("reviewer"),
                primary_skill=fm.get("primary_skill"),
                support_skills=fm.get("support_skills"),
                acceptance_commands=fm.get("acceptance_commands"),
                result_file=fm.get("result_file"),
                session_id=fm.get("session_id"),
                model_id=fm.get("model_id"),
                actor="claude_code",
            )
        else:
            state.register_task(
                task_id=task_id,
                ai_type=fm.get("assignee", "claude_code"),
                description=path.stem,
                files=[],
                vscode_context={"source": "verify_task_file_contracts"},
                change_id=fm.get("change_id"),
                assignee=fm.get("assignee"),
                assignee_role=fm.get("assignee_role"),
                reviewer=fm.get("reviewer"),
                primary_skill=fm.get("primary_skill"),
                support_skills=fm.get("support_skills"),
                acceptance_commands=fm.get("acceptance_commands"),
                result_file=fm.get("result_file"),
                session_id=fm.get("session_id"),
                model_id=fm.get("model_id"),
            )

        # ── 收口边界：只收口 md 声明为 completed 的工单 ──────────────────
        # 其余状态（pending / planning / implementing / testing / 未声明）**不改状态**。
        # 旧实现在这里无条件收口 completed，于是待办工单被一起翻掉（2026-12-21 实踩）。
        status = declared_status(fm)
        if status != CLOSABLE_STATUS:
            skipped.append((str(task_id), status))
            emit(f"[跳过收口] {task_id}：md 声明状态为{status_label(status)}，非 {CLOSABLE_STATUS}，不改状态")
            continue

        # 收口到 completed：**这一步会触发结果文件门禁**
        # （章节齐备、无负向信号、验收命令逐字出现在结果文件里）。
        #
        # 门禁失败**不许中断整轮**：一个工单不合规不能掩盖其余工单的问题。
        # 2026-10-27 实测：脚本原先在第一个不合规工单上直接抛异常退出，
        # 后面 20 来个工单一条都没验到——「只报第一个错」等于「只看了第一个」。
        try:
            state.update_task_status(task_id=task_id, status=TaskStatus.COMPLETED, actor="claude_code")
        except ValueError as exc:
            close_failures.append(f"{task_id}: {exc}")
            emit(f"[门禁未过] {task_id}：{exc}")
            continue
        closed.append(str(task_id))
        emit(f"已登记并收口：{task_id}")

    emit()
    report = state.validate_task_contracts(scope="all")
    emit(
        f"契约校验: checked={report.get('checked_tasks')} "
        f"invalid={report.get('invalid_count')} "
        f"skipped={report.get('skipped_tasks')}"
    )
    for item in report.get("issues", []):
        emit("  -", item)

    emit()
    emit(
        f"收口结果: 已收口={len(closed)} "
        f"跳过收口={len(skipped)}（非 {CLOSABLE_STATUS}，状态未改动） "
        f"门禁未过={len(close_failures)}"
    )

    emit()
    audit = run_terminal_result_consistency_audit(
        workspace=repo_root,
        task_id=None,
        report_path="logs/task_result_consistency_report.json",
        summary_path="collaboration/monitoring/TASK_RESULT_CONSISTENCY_SUMMARY_latest.md",
    )
    emit(
        "终态结果一致性审计: "
        f"audited={audit.get('audited_count')} "
        f"consistent={audit.get('consistent_count')} "
        f"mismatch={audit.get('mismatch_count')} "
        f"unparseable={audit.get('unparseable_count')} "
        f"missing_result={audit.get('missing_result_count')}"
    )
    for item in audit.get("issues", [])[:10]:
        emit("  issue:", item)

    bad = bool(report.get("issues")) or int(audit.get("issue_count", 0)) > 0 or bool(close_failures)
    emit()
    if close_failures:
        emit(f"收口失败 {len(close_failures)} 个工单（结果文件门禁没过）：")
        for item in close_failures:
            emit("  -", item)
        emit()
    emit("结论：", "有问题" if bad else "全部通过")
    return {
        "exit_code": 1 if bad else 0,
        "closed": closed,
        "skipped": skipped,
        "close_failures": close_failures,
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--task-id", action="append", dest="task_ids")
    parser.add_argument("--tasks-dir", default=str(REPO_ROOT / "collaboration" / "tasks"))
    args = parser.parse_args()

    result = run_verification(
        repo_root=REPO_ROOT,
        tasks_dir=Path(args.tasks_dir).resolve(),
        task_ids=args.task_ids,
    )
    return int(result["exit_code"])


if __name__ == "__main__":
    raise SystemExit(main())
