"""门禁「提示到位」绊线（N88）：缺段时必须告诉执行者**怎么改**，而不只是缺什么。

背景：四段契约（PROTOCOL §7.4）本来就有权威实现，`describe_missing()` 也早就
写好了——但两个门禁都没调用它，只抛 `missing sections=[验证结果,风险,回滚]`。
第一次写 RESULT 的人（本仓 2026-11-23 实测）会在 `receipt` 最后一步才撞上，
而且从错误信息里看不出「风险是可以和回滚合并的」「必须是 H2–H4 标题」这些规则。

本文件守三件事：
1. 写入门禁（state_manager）与回执门禁（agent_receipt_bridge）都要把提示带出来；
2. 提示里要指路（PROTOCOL §7.4），不要让人猜去哪里看规则；
3. 提供 `tasks check-result --file` 预检入口，把「事后报错」变成「事前自查」。
"""

from __future__ import annotations

import importlib.util
from pathlib import Path
from types import SimpleNamespace

import pytest

from ai_collab import cli
from ai_collab.result_file_contract import describe_missing, missing_sections
from ai_collab.state_manager import StateManager

REPO_ROOT = Path(__file__).resolve().parents[2]
RECEIPT_BRIDGE = REPO_ROOT / "scripts" / "agent_receipt_bridge.py"

BAD = "# 结果\n\n## 执行命令\nls\n\n## 验证结果\nok\n"  # 缺「风险」「回滚」
GOOD = "## 执行命令\nls\n\n## 验证结果\nok\n\n## 风险与回滚\ngit revert\n"


def _load_receipt_bridge():
    spec = importlib.util.spec_from_file_location("_arb_hints", RECEIPT_BRIDGE)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def test_describe_missing_explains_the_shape_not_just_the_gap():
    """提示要说清「必须是标题」+ 给出可用同义词，否则改完还是错。"""
    hint = describe_missing(BAD)
    assert "风险✗" in hint and "回滚✗" in hint
    assert "可用：" in hint, "没给同义词候选，执行者只能猜"
    assert "验证结果✓" in hint, "已满足的组也要标出来，便于定位"


def test_state_manager_gate_message_carries_hint_and_pointer(tmp_path: Path, monkeypatch):
    import ai_collab.state_manager as state_manager

    monkeypatch.setattr(
        state_manager.VSCodeIntegration, "get_project_config", lambda: {"stateFile": "./logs/collaboration_state.json"}
    )
    monkeypatch.setattr(state_manager.VSCodeIntegration, "update_vscode_output", lambda *a, **k: None)
    monkeypatch.setattr(
        state_manager.VSCodeStateManager,
        "get_global_state_file",
        lambda: str(tmp_path / "global_collaboration_state.json"),
    )

    manager = StateManager(workspace_path=str(tmp_path))
    result = tmp_path / "collaboration" / "results" / "RESULT_T-HINT.md"
    result.parent.mkdir(parents=True, exist_ok=True)
    result.write_text(BAD, encoding="utf-8")
    manager.register_task(
        task_id="T-HINT",
        ai_type="claude_code",
        description="hint coverage",
        files=["ai_collab/state_manager.py"],
        result_file="collaboration/results/RESULT_T-HINT.md",
        contract_required=False,
    )

    with pytest.raises(ValueError) as excinfo:
        manager.update_task_status(task_id="T-HINT", status=state_manager.TaskStatus.COMPLETED, note="try")

    message = str(excinfo.value)
    assert "missing sections" in message
    assert "可用：" in message, f"门禁只报缺什么、没报怎么改: {message}"
    assert "§7.4" in message, "没指向契约出处，执行者要自己全仓搜"


def test_receipt_bridge_message_carries_hint_and_pointer(tmp_path: Path):
    bridge = _load_receipt_bridge()
    workspace = tmp_path / "ws"
    (workspace / "collaboration" / "results").mkdir(parents=True)
    (workspace / "collaboration" / "results" / "RESULT_T-BRIDGE.md").write_text(BAD, encoding="utf-8")

    error = bridge.check_result_file(
        workspace, {"task_id": "T-BRIDGE", "result_file": "collaboration/results/RESULT_T-BRIDGE.md"}
    )

    assert error and "missing sections" in error
    assert "可用：" in error, f"回执门禁没带提示: {error}"
    assert "§7.4" in error


def test_check_result_cli_reports_missing_and_exits_nonzero(tmp_path: Path, capsys):
    bad = tmp_path / "RESULT_BAD.md"
    bad.write_text(BAD, encoding="utf-8")

    code = cli.cmd_tasks_check_result(SimpleNamespace(file=str(bad)))
    out = capsys.readouterr().out

    assert code == 1
    assert "风险" in out and "回滚" in out
    assert "可用：" in out
    assert "§7.4" in out


def test_check_result_cli_accepts_compliant_file(tmp_path: Path, capsys):
    good = tmp_path / "RESULT_GOOD.md"
    good.write_text(GOOD, encoding="utf-8")

    assert missing_sections(GOOD) == []
    code = cli.cmd_tasks_check_result(SimpleNamespace(file=str(good)))
    out = capsys.readouterr().out

    assert code == 0
    assert "通过" in out
