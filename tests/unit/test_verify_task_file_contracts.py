"""`scripts/verify_task_file_contracts.py` 收口边界的回归守护。

背景（2026-12-21 踩坑）：这个脚本是**完工收口**工具，却对扫到的**每一张**工单
无条件 `update_task_status(COMPLETED)`——在还有待办的树上跑一次，待办工单被
一起收口成 completed（`TASK-P1-FIRST-RUN-UX-001` 本该是 pending，被翻过一次，
只能手动改回）。

本文件守住三条边界：

1. **待办工单不被收口**：树里同时有 completed 与 pending 工单时跑脚本，
   pending 仍为 pending（账本与 md 都不动），且跳过原因**不是**门禁未过；
2. **定向参数不放宽**：`--task-id` 指向待办工单，同样不收口；
3. **门禁判定不变**：completed 工单的验收命令必须逐字出现在结果文件正文里，
   缺一条即门禁未过、状态不落 completed；合规工单照常收口。
"""

from __future__ import annotations

import hashlib
import importlib.util
import json
from pathlib import Path
from types import ModuleType

import pytest

from ai_collab.state_manager import StateManager

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT_PATH = REPO_ROOT / "scripts" / "verify_task_file_contracts.py"

ACCEPTANCE_COMMAND = "python3 -m pytest tests/unit/test_alpha.py -q"


def _load_script() -> ModuleType:
    """按路径加载脚本模块（scripts/ 不是包）。"""
    spec = importlib.util.spec_from_file_location("verify_task_file_contracts_script", SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


script = _load_script()


@pytest.fixture(autouse=True)
def _restore_state_manager_globals():
    """脚本会把自己的全局状态写入纪律钉在 StateManager 类上，跑完还原。"""
    original_sync = StateManager._sync_to_global
    original_backup = StateManager._backup_state
    yield
    StateManager._sync_to_global = original_sync
    StateManager._backup_state = original_backup


@pytest.fixture
def workspace(tmp_path: Path) -> Path:
    (tmp_path / "collaboration" / "tasks").mkdir(parents=True)
    (tmp_path / "collaboration" / "results").mkdir(parents=True)
    (tmp_path / "logs").mkdir(parents=True)
    return tmp_path


def _write_task(
    workspace: Path,
    task_id: str,
    *,
    status: str | None,
    acceptance_commands: list[str] | None = None,
    result_file: str | None = None,
) -> Path:
    """写一张工单 md。``status=None`` 表示 frontmatter 里**不声明**状态。"""
    commands = list(acceptance_commands or [ACCEPTANCE_COMMAND])
    result_rel = result_file or f"collaboration/results/RESULT-{task_id}.md"
    lines = [
        "---",
        f"task_id: {task_id}",
        "change_id: bugfix/no-spec",
    ]
    if status is not None:
        lines.append(f"status: {status}")
    lines += [
        "priority: P1",
        "assignee: claude_code",
        "assignee_role: AGENT_EXEC",
        "reviewer: codearts_agent",
        "primary_skill: api-test-pro",
        "support_skills:",
        "  - testing",
        "created_at: 2026-10-24T10:00:00+08:00",
        "session_id: sess-verify-20261221",
        "model_id: vendor/model-1",
        "acceptance_commands:",
    ]
    lines += [f'  - "{command}"' for command in commands]
    lines += [
        f"result_file: {result_rel}",
        "---",
        "",
        f"# {task_id}",
        "",
    ]
    path = workspace / "collaboration" / "tasks" / f"{task_id}.md"
    path.write_text("\n".join(lines), encoding="utf-8")
    return path


def _write_result(
    workspace: Path,
    task_id: str,
    *,
    commands: list[str] | None = None,
    header_status: str = "completed",
) -> Path:
    """写一份合规结果文件（四段齐备 + 头部状态可解析）。"""
    body = "\n".join(f"$ {command}" for command in (commands or [ACCEPTANCE_COMMAND]))
    content = (
        f"# RESULT-{task_id}\n"
        "\n"
        f"**状态**: {header_status}\n"
        f"**任务**: `{task_id}`\n"
        "\n"
        "---\n"
        "\n"
        "## 一、执行命令\n"
        "\n"
        "```bash\n"
        f"{body}\n"
        "```\n"
        "\n"
        "## 二、验证结果\n"
        "\n"
        "- [x] 门禁用例通过\n"
        "\n"
        "## 三、风险\n"
        "\n"
        "无。\n"
        "\n"
        "## 四、回滚\n"
        "\n"
        "`git revert` 该提交即可回退。\n"
    )
    path = workspace / "collaboration" / "results" / f"RESULT-{task_id}.md"
    path.write_text(content, encoding="utf-8")
    return path


def _run(workspace: Path, task_ids: list[str] | None = None) -> tuple[dict, list[str]]:
    """跑脚本并把输出收进列表。"""
    lines: list[str] = []
    result = script.run_verification(
        repo_root=workspace,
        tasks_dir=workspace / "collaboration" / "tasks",
        task_ids=task_ids,
        emit=lambda *args: lines.append(" ".join(str(item) for item in args)),
    )
    return result, lines


def _ledger(workspace: Path) -> dict:
    state_file = StateManager(workspace_path=str(workspace))._get_state_file()
    return json.loads(Path(state_file).read_text(encoding="utf-8"))


def _digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


class TestPendingIsNeverClosed:
    """回归：树里同时有 completed 与 pending 工单时，pending 仍为 pending。"""

    def test_pending_task_stays_pending_when_tree_has_completed_task(self, workspace):
        done_md = _write_task(workspace, "TASK-ALPHA-001", status="completed")
        pending_md = _write_task(workspace, "TASK-BETA-002", status="pending")
        _write_result(workspace, "TASK-ALPHA-001")
        # 待办工单**也有**合规结果文件：跳过它必须是因为状态边界，不是因为门禁没过。
        _write_result(workspace, "TASK-BETA-002")
        before = {done_md: _digest(done_md), pending_md: _digest(pending_md)}

        result, lines = _run(workspace)

        ledger = _ledger(workspace)
        assert ledger["tasks"]["TASK-ALPHA-001"]["status"] == "completed"
        assert ledger["tasks"]["TASK-BETA-002"]["status"] == "pending"
        assert "TASK-BETA-002" not in ledger.get("completed_tasks", [])
        assert ("TASK-BETA-002", "pending") in result["skipped"]
        assert result["closed"] == ["TASK-ALPHA-001"]
        assert result["close_failures"] == [], "跳过收口不得伴随门禁失败"
        assert any("跳过收口" in line and "TASK-BETA-002" in line for line in lines)
        # md 一个字节都没动
        for path, digest in before.items():
            assert _digest(path) == digest, f"{path.name} 的状态不得被脚本改动"

    def test_task_id_targeting_does_not_bypass_close_boundary(self, workspace):
        _write_task(workspace, "TASK-BETA-002", status="pending")
        _write_result(workspace, "TASK-BETA-002")

        result, _ = _run(workspace, task_ids=["TASK-BETA-002"])

        ledger = _ledger(workspace)
        assert ledger["tasks"]["TASK-BETA-002"]["status"] == "pending"
        assert result["closed"] == []
        assert result["skipped"] == [("TASK-BETA-002", "pending")]

    def test_task_without_declared_status_is_not_closed(self, workspace):
        _write_task(workspace, "TASK-GAMMA-003", status=None)
        _write_result(workspace, "TASK-GAMMA-003")

        result, lines = _run(workspace)

        ledger = _ledger(workspace)
        assert ledger["tasks"]["TASK-GAMMA-003"]["status"] != "completed"
        assert result["closed"] == []
        assert result["skipped"] == [("TASK-GAMMA-003", "")]
        assert any("未声明" in line for line in lines)

    @pytest.mark.parametrize("status", ["planning", "implementing", "testing"])
    def test_in_progress_statuses_are_not_closed(self, workspace, status):
        _write_task(workspace, "TASK-DELTA-004", status=status)
        _write_result(workspace, "TASK-DELTA-004")

        result, _ = _run(workspace)

        ledger = _ledger(workspace)
        assert ledger["tasks"]["TASK-DELTA-004"]["status"] != "completed"
        assert result["closed"] == []
        assert result["skipped"] == [("TASK-DELTA-004", status)]


class TestGateUnchanged:
    """门禁判定必须一个字没变：验收命令逐字出现在结果文件正文里。"""

    def test_completed_task_with_valid_result_is_closed(self, workspace):
        _write_task(workspace, "TASK-ALPHA-001", status="completed")
        _write_result(workspace, "TASK-ALPHA-001")

        result, _ = _run(workspace)

        ledger = _ledger(workspace)
        assert result["closed"] == ["TASK-ALPHA-001"]
        assert result["close_failures"] == []
        assert ledger["tasks"]["TASK-ALPHA-001"]["status"] == "completed"
        assert result["exit_code"] == 0

    def test_missing_acceptance_command_blocks_completion(self, workspace):
        _write_task(workspace, "TASK-ALPHA-001", status="completed")
        # 结果文件里跑的是**另一条**命令 ⇒ 验收命令没逐字出现 ⇒ 门禁未过。
        _write_result(workspace, "TASK-ALPHA-001", commands=["python3 -m pytest tests/unit/test_other.py -q"])

        result, lines = _run(workspace)

        ledger = _ledger(workspace)
        assert result["closed"] == []
        assert len(result["close_failures"]) == 1
        assert "missing acceptance_commands" in result["close_failures"][0]
        assert ledger["tasks"]["TASK-ALPHA-001"]["status"] != "completed"
        assert result["exit_code"] == 1
        assert any("门禁未过" in line for line in lines)

    def test_missing_result_file_blocks_completion(self, workspace):
        _write_task(workspace, "TASK-ALPHA-001", status="completed")
        _write_task(
            workspace,
            "TASK-ALPHA-002",
            status="completed",
            result_file="collaboration/results/RESULT-NOT-THERE.md",
        )

        result, _ = _run(workspace)

        ledger = _ledger(workspace)
        assert result["closed"] == []
        assert ledger["tasks"]["TASK-ALPHA-002"]["status"] != "completed"
        assert result["exit_code"] == 1
