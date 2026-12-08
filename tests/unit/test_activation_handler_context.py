"""
Activation handler context routing tests.
"""

import json
import os
import sys
from pathlib import Path

import pytest

project_root = Path(__file__).parent.parent.parent
sys.path.insert(0, str(project_root))

import ai_collab.activation_handler as activation_handler
from ai_collab.activation_handler import ActivationHandler, ActivationMode, AIType, VSCodeIntegration


def _write_state(tmp_path: Path, payload: dict) -> None:
    logs_dir = tmp_path / "logs"
    logs_dir.mkdir(parents=True, exist_ok=True)
    (logs_dir / "collaboration_state.json").write_text(
        json.dumps(payload, ensure_ascii=False),
        encoding="utf-8",
    )


def test_extract_context_prefers_same_ai_from_active_tasks(tmp_path):
    _write_state(
        tmp_path,
        {
            "active_tasks": ["TASK-CLAUDE", "TASK-CODEARTS"],
            "tasks": {
                "TASK-CLAUDE": {
                    "task_id": "TASK-CLAUDE",
                    "ai_type": "claude_code",
                    "status": "implementing",
                    "description": "Claude task",
                },
                "TASK-CODEARTS": {
                    "task_id": "TASK-CODEARTS",
                    "ai_type": "codearts_agent",
                    "status": "implementing",
                    "description": "CodeArts task",
                },
            },
        },
    )

    handler = ActivationHandler(AIType.CODEARTS_AGENT, workspace_path=str(tmp_path))
    context = handler._extract_context_from_state()

    assert context["task_id"] == "TASK-CODEARTS"
    assert context["ai_type"] == "codearts_agent"


def test_extract_context_supports_codearts_copilot_alias(tmp_path):
    _write_state(
        tmp_path,
        {
            "active_tasks": ["TASK-COPILOT"],
            "tasks": {
                "TASK-COPILOT": {
                    "task_id": "TASK-COPILOT",
                    "ai_type": "copilot",
                    "status": "implementing",
                    "description": "Legacy copilot task",
                }
            },
        },
    )

    handler = ActivationHandler(AIType.CODEARTS_AGENT, workspace_path=str(tmp_path))
    context = handler._extract_context_from_state()

    assert context["task_id"] == "TASK-COPILOT"
    assert context["ai_type"] == "copilot"


def test_extract_context_fallbacks_to_any_active_task(tmp_path):
    _write_state(
        tmp_path,
        {
            "active_tasks": ["TASK-CLAUDE"],
            "tasks": {
                "TASK-CLAUDE": {
                    "task_id": "TASK-CLAUDE",
                    "ai_type": "claude_code",
                    "status": "implementing",
                    "description": "Claude task",
                }
            },
        },
    )

    handler = ActivationHandler(AIType.CODEARTS_AGENT, workspace_path=str(tmp_path))
    context = handler._extract_context_from_state()

    assert context["task_id"] == "TASK-CLAUDE"


def test_check_activation_covers_every_mode(tmp_path, monkeypatch):
    monkeypatch.setattr(VSCodeIntegration, "get_project_config", staticmethod(lambda: {}))
    handler = ActivationHandler(AIType.CLAUDE_CODE, str(tmp_path))

    assert handler.check_activation("") is False
    assert handler.check_activation("2X do it") is True
    assert handler.check_activation("plain text") is False
    assert handler.check_activation("note.py", ActivationMode.ON_SAVE) is True
    assert handler.check_activation("note.txt", ActivationMode.ON_SAVE) is False
    assert handler.check_activation("anything", ActivationMode.EVENT) is True
    assert handler.check_activation("anything", ActivationMode.COMMAND) is True
    assert handler.check_activation("anything", object()) is False


def test_activate_runs_callback_and_returns_exact_result(tmp_path, monkeypatch):
    monkeypatch.setattr(VSCodeIntegration, "update_vscode_output", staticmethod(lambda *a, **k: None))
    seen = []
    handler = ActivationHandler(
        AIType.CLAUDE_CODE,
        str(tmp_path),
        on_activated=lambda *args: seen.append(args),
    )

    result = handler.activate(mode=ActivationMode.CLI, context={"source": "unit"})

    assert result["success"] is True
    assert result["mode"] == "cli"
    assert result["context"] == {"source": "unit"}
    assert result["ai_type"] == "claude_code"
    assert len(seen) == 1
    assert seen[0][0] == result["session_id"]
    assert seen[0][1] == result["rules_loaded"]
    assert seen[0][2] == {"source": "unit"}


def test_activate_survives_callback_failure_and_without_callback(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(VSCodeIntegration, "update_vscode_output", staticmethod(lambda *a, **k: None))

    def boom(*args):
        raise RuntimeError("boom")

    failing = ActivationHandler(AIType.CLAUDE_CODE, str(tmp_path), on_activated=boom)
    result = failing.activate(context={"source": "failure"})

    assert result["success"] is True
    assert "激活回调执行失败: boom" in capsys.readouterr().out

    plain = ActivationHandler(AIType.COPILOT, str(tmp_path))
    assert plain.activate(context={"source": "none"})["success"] is True


def test_extract_context_prefers_explicit_active_task(tmp_path):
    _write_state(
        tmp_path,
        {
            "active_task": "TASK-ACTIVE",
            "active_tasks": ["TASK-LATER"],
            "tasks": {
                "TASK-ACTIVE": {
                    "task_id": "TASK-ACTIVE",
                    "ai_type": "claude_code",
                    "status": "in_progress",
                    "description": "explicit active",
                },
                "TASK-LATER": {
                    "task_id": "TASK-LATER",
                    "ai_type": "claude_code",
                    "status": "in_progress",
                    "description": "later active",
                },
            },
        },
    )

    handler = ActivationHandler(AIType.CLAUDE_CODE, str(tmp_path))

    assert handler._extract_context_from_state()["task_id"] == "TASK-ACTIVE"


def test_extract_context_full_scan_sorts_by_updated_at(tmp_path):
    _write_state(
        tmp_path,
        {
            "active_task": "TASK-OTHER-AI",
            "active_tasks": [123, "NOT-A-DICT"],
            "tasks": {
                "TASK-OTHER-AI": {"task_id": "TASK-OTHER-AI", "ai_type": "copilot", "status": "blocked"},
                "NOT-A-DICT": "broken",
                "OLD": {
                    "task_id": "OLD",
                    "ai_type": "claude_code",
                    "status": "testing",
                    "updated_at": "2026-01-01T00:00:00",
                },
                "NEW": {
                    "task_id": "NEW",
                    "ai_type": "claude_code",
                    "status": "testing",
                    "updated_at": "2026-12-01T00:00:00",
                },
            },
        },
    )

    handler = ActivationHandler(AIType.CLAUDE_CODE, str(tmp_path))

    assert handler._extract_context_from_state()["task_id"] == "NEW"


def test_extract_context_malformed_state_returns_empty(tmp_path):
    handler = ActivationHandler(AIType.CLAUDE_CODE, str(tmp_path))

    _write_state(tmp_path, {"tasks": []})
    assert handler._extract_context_from_state() == {}

    (tmp_path / "logs" / "collaboration_state.json").write_text("{broken", encoding="utf-8")
    assert handler._extract_context_from_state() == {}


def test_get_rules_content_reads_absolute_and_relative_paths(tmp_path, monkeypatch):
    absolute_rule = tmp_path / "absolute.md"
    absolute_rule.write_text("ABS", encoding="utf-8")
    rules_dir = tmp_path / "rules"
    rules_dir.mkdir()
    (rules_dir / "relative.md").write_text("REL", encoding="utf-8")
    monkeypatch.setattr(
        VSCodeIntegration,
        "get_rule_files",
        staticmethod(lambda ai_type: [str(absolute_rule), "rules/relative.md", "rules/missing.md"]),
    )

    handler = ActivationHandler(AIType.CLAUDE_CODE, str(tmp_path))

    assert handler.get_rules_content() == {"absolute.md": "ABS", "relative.md": "REL"}


def test_get_active_sessions_reads_state_and_filters_missing_tasks(tmp_path, monkeypatch):
    state_file = tmp_path / "state.json"
    state_file.write_text(
        json.dumps({"active_tasks": ["T1", "MISSING"], "tasks": {"T1": {"task_id": "T1"}}}),
        encoding="utf-8",
    )
    monkeypatch.setattr(VSCodeIntegration, "get_project_config", staticmethod(lambda: {"stateFile": str(state_file)}))
    monkeypatch.setattr(VSCodeIntegration, "get_workspace_path", staticmethod(lambda: str(tmp_path)))

    assert ActivationHandler.get_active_sessions() == [{"task_id": "T1"}]

    monkeypatch.setattr(VSCodeIntegration, "get_project_config", staticmethod(lambda: {}))
    assert ActivationHandler.get_active_sessions() == []

    monkeypatch.setattr(VSCodeIntegration, "get_project_config", staticmethod(lambda: {"stateFile": str(state_file)}))
    state_file.write_text("[]", encoding="utf-8")
    assert ActivationHandler.get_active_sessions() == []

    state_file.unlink()
    assert ActivationHandler.get_active_sessions() == []


def test_vscode_integration_workspace_and_project_config(tmp_path, monkeypatch):
    assert VSCodeIntegration._is_valid_workspace("") is False
    assert VSCodeIntegration._is_valid_workspace(os.sep) is False
    assert VSCodeIntegration._is_valid_workspace(str(tmp_path)) is True

    monkeypatch.setenv("VSCODE_CWD", str(tmp_path))
    assert VSCodeIntegration.get_workspace_path() == os.path.abspath(str(tmp_path))

    monkeypatch.setenv("VSCODE_CWD", os.sep)
    monkeypatch.chdir(tmp_path)
    (tmp_path / ".vscode").mkdir(exist_ok=True)
    assert VSCodeIntegration.get_workspace_path() == str(tmp_path)

    config_file = tmp_path / ".vscode" / "ai-collab.json"
    payload = {"rulesDir": "./rules"}
    config_file.write_text(json.dumps(payload), encoding="utf-8")
    assert VSCodeIntegration.get_project_config() == payload

    config_file.write_text("[]", encoding="utf-8")
    assert VSCodeIntegration.get_project_config() == {}

    VSCodeIntegration.save_project_config({"rulesDir": "./new-rules"})
    assert json.loads(config_file.read_text(encoding="utf-8")) == {"rulesDir": "./new-rules"}


def test_extract_context_copilot_alias_and_fallback_paths(tmp_path):
    _write_state(
        tmp_path,
        {
            "active_tasks": "not-a-list",
            "tasks": {
                "LEGACY": {
                    "task_id": "LEGACY",
                    "ai_type": "codearts_agent",
                    "status": "in_progress",
                    "description": "legacy codearts task",
                }
            },
        },
    )
    handler = ActivationHandler(AIType.COPILOT, str(tmp_path))
    assert handler._extract_context_from_state()["task_id"] == "LEGACY"

    _write_state(
        tmp_path,
        {
            "active_tasks": ["DONE", "OTHER-AI"],
            "tasks": {
                "DONE": {"task_id": "DONE", "ai_type": "claude_code", "status": "completed"},
                "OTHER-AI": {"task_id": "OTHER-AI", "ai_type": "claude_code", "status": "in_progress"},
            },
        },
    )
    assert handler._extract_context_from_state()["task_id"] == "OTHER-AI"

    _write_state(
        tmp_path,
        {"active_tasks": ["DONE"], "tasks": {"DONE": {"task_id": "DONE", "status": "completed"}}},
    )
    assert handler._extract_context_from_state() == {}

    _write_state(
        tmp_path,
        {"active_tasks": "bad", "tasks": {"DONE": {"task_id": "DONE", "status": "completed"}}},
    )
    assert handler._extract_context_from_state() == {}


def test_load_rules_and_generate_ack_fallback(tmp_path, monkeypatch):
    absolute_rule = tmp_path / "abs.md"
    absolute_rule.write_text("ABS", encoding="utf-8")
    rules_dir = tmp_path / "rules"
    rules_dir.mkdir(exist_ok=True)
    (rules_dir / "rel.md").write_text("REL", encoding="utf-8")
    monkeypatch.setattr(
        VSCodeIntegration,
        "get_rule_files",
        staticmethod(lambda ai_type: [str(absolute_rule), "rules/rel.md", "rules/missing.md"]),
    )

    handler = ActivationHandler(AIType.CLAUDE_CODE, str(tmp_path))

    assert handler._load_rules() == ["abs.md", "rel.md"]

    monkeypatch.setattr(ActivationHandler, "ACK_TEMPLATES", {})
    assert handler._generate_ack([]) == "AI ACK: 记忆已激活，已读取 无规则文件，准备执行。"


def test_get_active_sessions_without_workspace_prefix(tmp_path, monkeypatch):
    state_file = tmp_path / "collaboration_state.json"
    state_file.write_text(
        json.dumps({"active_tasks": ["T1"], "tasks": {"T1": {"task_id": "T1"}}}),
        encoding="utf-8",
    )
    monkeypatch.setattr(VSCodeIntegration, "get_project_config", staticmethod(lambda: {"stateFile": state_file.name}))
    monkeypatch.setattr(VSCodeIntegration, "get_workspace_path", staticmethod(lambda: None))
    monkeypatch.chdir(tmp_path)

    assert ActivationHandler.get_active_sessions() == [{"task_id": "T1"}]


def test_vscode_config_helpers_handle_missing_workspace_and_global_config(tmp_path, monkeypatch):
    monkeypatch.setattr(VSCodeIntegration, "get_workspace_path", staticmethod(lambda: None))

    assert VSCodeIntegration.get_project_config() == {}
    with pytest.raises(ValueError, match="无法获取工作区路径"):
        VSCodeIntegration.save_project_config({"x": 1})

    global_dir = tmp_path / ".vscode" / "ai-collab"
    global_dir.mkdir(parents=True)
    monkeypatch.setattr(
        activation_handler.os.path,
        "expanduser",
        lambda value: str(tmp_path / value[2:]) if value.startswith("~") else value,
    )

    assert VSCodeIntegration.get_global_config() == {}

    (global_dir / "config.json").write_text(json.dumps({"theme": "dark"}), encoding="utf-8")
    assert VSCodeIntegration.get_global_config() == {"theme": "dark"}

    (global_dir / "config.json").write_text("[]", encoding="utf-8")
    assert VSCodeIntegration.get_global_config() == {}


def test_update_vscode_output_swallows_write_failure(monkeypatch):
    def boom(*args, **kwargs):
        raise OSError("denied")

    monkeypatch.setattr(activation_handler.os, "makedirs", boom)

    VSCodeIntegration.update_vscode_output("message")


def test_workspace_search_falls_back_to_cwd(tmp_path, monkeypatch):
    nested = tmp_path / "a" / "b"
    nested.mkdir(parents=True)
    monkeypatch.setenv("VSCODE_CWD", os.sep)
    monkeypatch.chdir(nested)

    assert VSCodeIntegration.get_workspace_path() == os.path.abspath(nested)
