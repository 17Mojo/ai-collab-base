import json
from pathlib import Path

from ai_collab.codex_integration import CODEX_PROMPT, CodexIntegration, resolve_executor


def _our_hook_entry(command: str, matcher: str = "") -> dict:
    return {"matcher": matcher, "hooks": [{"type": "command", "command": command, "timeout": 1000}]}


def test_merge_hooks_replaces_our_entries(tmp_path):
    integration = CodexIntegration(str(tmp_path))
    settings = {
        "hooks": {
            "Stop": [
                _our_hook_entry('python3 "/tmp/ai_collab/hooks/stop_check.py"'),
                _our_hook_entry("echo external-stop"),
            ]
        }
    }

    merged = integration._merge_hooks(settings, integration._build_hook_config())
    stop_entries = merged["hooks"]["Stop"]

    assert sum(1 for entry in stop_entries if integration._entry_is_our_hook(entry)) == 1
    assert any(
        isinstance(entry, dict) and any(hook.get("command") == "echo external-stop" for hook in entry.get("hooks", []))
        for entry in stop_entries
    )


def test_remove_our_hooks_keeps_external_entries(tmp_path):
    integration = CodexIntegration(str(tmp_path))
    settings = {
        "hooks": {
            "Stop": [
                _our_hook_entry('python3 "/tmp/ai_collab/hooks/stop_check.py"'),
                _our_hook_entry("echo external-stop"),
            ],
            "PreCompact": [_our_hook_entry('python3 "/tmp/ai_collab/hooks/pre_compact.py"')],
            "SessionStart": [_our_hook_entry('python3 "/tmp/ai_collab/hooks/session_inject.py"')],
            "PreToolUse": [
                _our_hook_entry('python3 "/tmp/ai_collab/hooks/spawn_agent_preflight.py"', matcher="Agent"),
                _our_hook_entry("echo external-agent-hook", matcher="Agent"),
            ],
        }
    }

    cleaned = integration._remove_our_hooks(settings)

    assert "PreCompact" not in cleaned["hooks"]
    assert "SessionStart" not in cleaned["hooks"]
    assert len(cleaned["hooks"]["PreToolUse"]) == 1
    assert cleaned["hooks"]["PreToolUse"][0]["hooks"][0]["command"] == "echo external-agent-hook"
    assert len(cleaned["hooks"]["Stop"]) == 1
    assert cleaned["hooks"]["Stop"][0]["hooks"][0]["command"] == "echo external-stop"


def test_doctor_hooks_repairs_malformed_settings(tmp_path, monkeypatch):
    integration = CodexIntegration(str(tmp_path))
    settings_file = tmp_path / "settings.json"
    settings_file.write_text(
        json.dumps(
            {
                "hooks": {
                    "Stop": {"matcher": "", "hooks": {"bad": "shape"}},
                    "SessionStart": [1, {"matcher": ""}],
                }
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(CodexIntegration, "_claude_settings_file", lambda self: settings_file)

    result = integration.doctor_hooks(repair=True)
    repaired_settings = json.loads(settings_file.read_text(encoding="utf-8"))

    assert result.installed is True
    assert result.details["repaired"] is True
    assert isinstance(result.details["issues"], list) and result.details["issues"]
    assert isinstance(repaired_settings["hooks"]["Stop"], list)
    assert isinstance(repaired_settings["hooks"]["SessionStart"], list)
    assert isinstance(repaired_settings["hooks"]["PreToolUse"], list)
    assert any(integration._entry_is_our_hook(entry) for entry in repaired_settings["hooks"]["Stop"])
    assert any(integration._entry_is_our_hook(entry) for entry in repaired_settings["hooks"]["PreCompact"])
    assert any(integration._entry_is_our_hook(entry) for entry in repaired_settings["hooks"]["SessionStart"])
    assert any(integration._entry_is_our_hook(entry) for entry in repaired_settings["hooks"]["PreToolUse"])


def test_build_hook_config_includes_agent_pretooluse(tmp_path):
    integration = CodexIntegration(str(tmp_path))

    hook_config = integration._build_hook_config()

    assert "PreToolUse" in hook_config
    assert hook_config["PreToolUse"][0]["matcher"] == "Agent"
    command = hook_config["PreToolUse"][0]["hooks"][0]["command"]
    assert "spawn_agent_preflight.py" in command


def test_ensure_output_file_writes_fallback(tmp_path):
    integration = CodexIntegration(str(tmp_path))
    log_file = tmp_path / "run.log"
    out_file = tmp_path / "run-output.md"
    log_file.write_text("line-1\nline-2\n", encoding="utf-8")

    integration._ensure_output_file(log_file=log_file, out_file=out_file, exit_reason="hard_timeout(10s)")

    content = out_file.read_text(encoding="utf-8")
    assert "hard_timeout(10s)" in content
    assert "line-1" in content


# ---------------------------------------------------------------------------
# 执行器解析与 claude 无头命令（2026-11-09 弃用 codex CLI、换 Claude Code）
# ---------------------------------------------------------------------------


def test_resolve_executor_prefers_claude(monkeypatch):
    monkeypatch.setattr(
        "ai_collab.codex_integration.shutil.which",
        lambda name: "/opt/homebrew/bin/claude" if name == "claude" else None,
    )
    name, path = resolve_executor()
    assert name == "claude"
    assert path == "/opt/homebrew/bin/claude"


def test_resolve_executor_never_consults_codex(monkeypatch):
    """codex CLI 已弃用（2026-11-09 用户裁定）——连探测都不应发生。"""

    def _which(name):
        if name == "codex":
            raise AssertionError("codex CLI 已弃用，不应再被探测")
        return "/fake/claude" if name == "claude" else None

    monkeypatch.setattr("ai_collab.codex_integration.shutil.which", _which)
    assert resolve_executor() == ("claude", "/fake/claude")


def test_resolve_executor_missing_raises_with_candidates(monkeypatch):
    monkeypatch.setattr("ai_collab.codex_integration.shutil.which", lambda name: None)
    try:
        resolve_executor()
    except RuntimeError as e:
        assert "claude" in str(e)
    else:
        raise AssertionError("expected RuntimeError")


def test_build_executor_cmd_claude_permission_modes():
    cmd_ro = CodexIntegration._build_executor_cmd("claude", "/fake/claude", readonly=True)
    cmd_rw = CodexIntegration._build_executor_cmd("claude", "/fake/claude", readonly=False)
    assert cmd_ro[0] == cmd_rw[0] == "/fake/claude"
    assert "-p" in cmd_ro and "-p" in cmd_rw
    assert "plan" in cmd_ro
    assert "acceptEdits" in cmd_rw
    assert CODEX_PROMPT in cmd_ro and CODEX_PROMPT in cmd_rw


def test_run_codex_invokes_claude_headless(tmp_path, monkeypatch):
    integration = CodexIntegration(str(tmp_path))
    integration.progress_file.parent.mkdir(parents=True, exist_ok=True)
    integration.progress_file.write_text("- [ ] step-1\n", encoding="utf-8")
    monkeypatch.setattr(CodexIntegration, "validate_progress", lambda self: {"total_steps": 1})
    monkeypatch.setattr("ai_collab.codex_integration.resolve_executor", lambda: ("claude", "/fake/claude"))
    captured: dict = {}

    class _FakeProc:
        returncode = 0

        def wait(self, timeout=None):
            return 0

    def _fake_popen(cmd, **kwargs):
        captured["cmd"] = cmd
        return _FakeProc()

    monkeypatch.setattr("ai_collab.codex_integration.subprocess.Popen", _fake_popen)

    result = integration.run_codex()

    assert captured["cmd"][0] == "/fake/claude"
    assert "-p" in captured["cmd"]
    assert "--permission-mode" in captured["cmd"]
    assert result.return_code == 0
    assert result.exit_reason == "done"
    assert Path(result.output_file).exists()


# ---------------------------------------------------------------------------
# 2026-12-08：补 codex_integration 缺口（403 stmts / 197 miss = 51%）
# 只补行为断言，不碰纯 IO 脚手架；目标是让「进度解析 / 状态迁移 / 超时分支」
# 这些不可逆路径有测试，不是凑数字。
# ---------------------------------------------------------------------------


def test_write_progress_renders_steps_scope_and_falls_back_to_goal(tmp_path):
    integration = CodexIntegration(str(tmp_path))
    path = integration.write_progress(
        goal="修好网关",
        steps=["改配置", "跑回归"],
        tech_stack="Python 3.13",
        related_files=["a.py", "b.py"],
        test_cmd="make test",
    )
    content = path.read_text(encoding="utf-8")

    assert "**Step 1: 改配置**" in content
    assert "**Step 2: 跑回归**" in content
    assert "- [ ] **Step 1" in content  # 初始都未完成
    assert "a.py, b.py" in content
    assert "Python 3.13" in content
    assert "make test" in content
    assert "## Execution Log" in content
    assert "## Blockers" in content

    # 空 steps 回退：用 goal 当唯一一步，不能写出空步骤列表
    path2 = integration.write_progress(goal="单步任务", steps=[])
    assert "**Step 1: 单步任务**" in path2.read_text(encoding="utf-8")


def test_parse_progress_handles_case_insensitive_x_and_dedups_scope(tmp_path):
    integration = CodexIntegration(str(tmp_path))
    integration.progress_file.parent.mkdir(parents=True, exist_ok=True)
    integration.progress_file.write_text(
        "# Codex Task Progress\n\n"
        "## Task Goal\n\n修网关\n\n"
        "## Steps\n\n"
        "- [x] **Step 1: 已完成**\n"
        "  - **Scope:** a.py, b.py\n"
        "- [X] **Step 2: 大写X也算完成**\n"
        "  - **Scope:** b.py, TBD, -\n"
        "- [ ] **Step 3: 未完成**\n"
        "  - **Scope:** c.py\n\n"
        "## Blockers\n(None)\n",
        encoding="utf-8",
    )

    info = integration.parse_progress()
    assert info["total_steps"] == 3
    assert info["done_steps"] == 2  # x 与 X 都算
    assert info["goal"] == "修网关"
    assert info["scope_files"] == ["a.py", "b.py", "c.py"]  # 去重排序，TBD/- 过滤


def test_parse_progress_missing_file_returns_empty(tmp_path):
    """没有 progress 文件时不得抛异常，返回全空让上层守卫处理。"""
    info = CodexIntegration(str(tmp_path)).parse_progress()
    assert info == {"done_steps": 0, "total_steps": 0, "goal": "", "scope_files": []}


def test_validate_progress_flags_missing_steps_and_tbd(tmp_path):
    integration = CodexIntegration(str(tmp_path))
    integration.progress_file.parent.mkdir(parents=True, exist_ok=True)
    integration.progress_file.write_text("## Task Goal\n\nTBD\n", encoding="utf-8")

    info = integration.validate_progress()
    assert info["total_steps"] == 0
    assert any("Step" in issue for issue in info["issues"])
    assert any("TBD" in issue for issue in info["issues"])


def test_progress_to_status_three_states(tmp_path):
    integration = CodexIntegration(str(tmp_path))
    from ai_collab.state_manager import TaskStatus

    assert integration._progress_to_status(3, 0) == TaskStatus.PLANNING
    assert integration._progress_to_status(3, 1) == TaskStatus.IMPLEMENTING
    assert integration._progress_to_status(3, 3) == TaskStatus.COMPLETED
    assert integration._progress_to_status(0, 0) == TaskStatus.PLANNING  # 无步骤不误判完成


def test_read_runtime_falls_back_to_empty_on_corrupt_json(tmp_path):
    integration = CodexIntegration(str(tmp_path))
    integration.runtime_file.parent.mkdir(parents=True, exist_ok=True)
    integration.runtime_file.write_text("{not json", encoding="utf-8")
    assert integration._read_runtime() == {}


def test_run_codex_guards_missing_progress_and_no_steps(tmp_path, monkeypatch):
    integration = CodexIntegration(str(tmp_path))
    monkeypatch.setattr("ai_collab.codex_integration.resolve_executor", lambda: ("claude", "/fake/claude"))

    import pytest

    with pytest.raises(RuntimeError, match="codex-progress.md"):
        integration.run_codex()

    integration.progress_file.parent.mkdir(parents=True, exist_ok=True)
    integration.progress_file.write_text("## Task Goal\n\n无步骤\n", encoding="utf-8")
    with pytest.raises(RuntimeError, match="有效步骤"):
        integration.run_codex()


# ---------------------------------------------------------------------------
# 进程终止：不可逆操作，四条分支各要有断言（SIGTERM / SIGKILL / 双超时 / 异常）
# ---------------------------------------------------------------------------


class _FakeProc:
    def __init__(self, *, already_done=False, term_works=True, kill_works=True, raises_on_terminate=False):
        self.pid = 4242
        self._already_done = already_done
        self._term_works = term_works
        self._kill_works = kill_works
        self._raises_on_terminate = raises_on_terminate
        self.terminated = False
        self.killed = False

    def poll(self):
        return 0 if (self._already_done or self.killed or (self.terminated and self._term_works)) else None

    def terminate(self):
        if self._raises_on_terminate:
            raise OSError("no such process")
        self.terminated = True

    def kill(self):
        self.killed = True

    def wait(self, timeout=None):
        from subprocess import TimeoutExpired

        if self.terminated and self._term_works:
            return 0
        if self.killed and self._kill_works:
            return -9
        raise TimeoutExpired("claude", timeout or 0)


def test_terminate_process_already_done_is_noop(tmp_path):
    integration = CodexIntegration(str(tmp_path))
    proc = _FakeProc(already_done=True)
    assert integration._terminate_process_safely(proc) is True
    assert proc.terminated is False  # 已退出的进程不该再发信号


def test_terminate_process_sigterm_success(tmp_path):
    integration = CodexIntegration(str(tmp_path))
    proc = _FakeProc(term_works=True)
    assert integration._terminate_process_safely(proc) is True
    assert proc.terminated is True
    assert proc.killed is False  # SIGTERM 生效就不该升级 SIGKILL


def test_terminate_process_escalates_to_sigkill(tmp_path):
    integration = CodexIntegration(str(tmp_path))
    proc = _FakeProc(term_works=False, kill_works=True)
    assert integration._terminate_process_safely(proc) is True
    assert proc.terminated is True
    assert proc.killed is True  # SIGTERM 无效才升级


def test_terminate_process_double_timeout_warns_and_returns_false(tmp_path):
    import warnings

    integration = CodexIntegration(str(tmp_path))
    proc = _FakeProc(term_works=False, kill_works=False)
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        assert integration._terminate_process_safely(proc, timeout=1) is False
    assert any("Failed to terminate" in str(w.message) for w in caught)


def test_terminate_process_exception_warns_and_returns_false(tmp_path):
    import warnings

    integration = CodexIntegration(str(tmp_path))
    proc = _FakeProc(raises_on_terminate=True)
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        assert integration._terminate_process_safely(proc) is False
    assert any("Exception during process termination" in str(w.message) for w in caught)


# ---------------------------------------------------------------------------
# run_codex 超时分支：用 fake 进程让 wait 抛 TimeoutExpired，
# 验证 hard_timeout / stale_timeout 都能终止进程并写入 runtime。
# ---------------------------------------------------------------------------


def _install_fake_timeout_env(monkeypatch, integration, *, stale=False):
    """stale=False → 时钟推进触发 hard_timeout；stale=True → 文件不涨触发 stale_timeout。"""
    import subprocess

    clock = {"t": 1000.0}
    monkeypatch.setattr("ai_collab.codex_integration.time.time", lambda: clock["t"])
    monkeypatch.setattr(
        "ai_collab.codex_integration.resolve_executor",
        lambda: ("claude", "/fake/claude"),
    )
    integration.progress_file.parent.mkdir(parents=True, exist_ok=True)
    integration.progress_file.write_text("- [ ] **Step 1: 任务**\n  - **Scope:** a.py\n", encoding="utf-8")
    monkeypatch.setattr(CodexIntegration, "validate_progress", lambda self: {"total_steps": 1})

    terminated = {"called": False}

    class _StuckProc:
        returncode = None

        def wait(self, timeout=None):
            # 每次调用把时钟推进到足以触发一个超时分支
            clock["t"] += 20
            raise subprocess.TimeoutExpired("claude", timeout or 0)

        def terminate(self):
            terminated["called"] = True

        def poll(self):
            return None

        def kill(self):
            pass

    def _fake_popen(cmd, **kwargs):
        return _StuckProc()

    monkeypatch.setattr("ai_collab.codex_integration.subprocess.Popen", _fake_popen)
    monkeypatch.setattr(
        CodexIntegration,
        "_terminate_process_safely",
        lambda self, proc, timeout=5: terminated.__setitem__("called", True) or True,
    )
    return terminated


def test_run_codex_hard_timeout_terminates_and_records(tmp_path, monkeypatch):
    integration = CodexIntegration(str(tmp_path))
    terminated = _install_fake_timeout_env(monkeypatch, integration)

    result = integration.run_codex(max_timeout=1)

    assert result.return_code == 124
    assert result.exit_reason == "hard_timeout(1s)"
    assert terminated["called"] is True
    assert integration._read_runtime()["exit_reason"] == "hard_timeout(1s)"


def test_run_codex_error_exit_reason_records_code(tmp_path, monkeypatch):
    integration = CodexIntegration(str(tmp_path))
    monkeypatch.setattr("ai_collab.codex_integration.resolve_executor", lambda: ("claude", "/fake/claude"))
    integration.progress_file.parent.mkdir(parents=True, exist_ok=True)
    integration.progress_file.write_text("- [ ] **Step 1: 任务**\n", encoding="utf-8")
    monkeypatch.setattr(CodexIntegration, "validate_progress", lambda self: {"total_steps": 1})

    class _FailProc:
        returncode = 3

        def wait(self, timeout=None):
            return 3

    monkeypatch.setattr("ai_collab.codex_integration.subprocess.Popen", lambda cmd, **kw: _FailProc())

    result = integration.run_codex()
    assert result.return_code == 3
    assert result.exit_reason == "error(code=3)"


# ---------------------------------------------------------------------------
# hooks 状态机 + sync_to_state
# ---------------------------------------------------------------------------


def test_hooks_install_status_uninstall_roundtrip(tmp_path, monkeypatch):
    integration = CodexIntegration(str(tmp_path))
    settings_file = tmp_path / "settings.json"
    monkeypatch.setattr(CodexIntegration, "_claude_settings_file", lambda self: settings_file)

    assert integration.hooks_status().installed is False

    installed = integration.install_hooks()
    assert installed.action == "install"
    assert installed.installed is True
    assert integration.hooks_status().installed is True

    uninstalled = integration.uninstall_hooks()
    assert uninstalled.action == "uninstall"
    assert uninstalled.installed is False
    assert integration.hooks_status().installed is False


def test_sync_to_state_registers_new_task_and_maps_status(tmp_path, monkeypatch):
    from ai_collab.state_manager import StateManager

    integration = CodexIntegration(str(tmp_path))
    integration.progress_file.parent.mkdir(parents=True, exist_ok=True)
    integration.progress_file.write_text(
        "## Task Goal\n\n同步测试\n\n"
        "- [x] **Step 1: 完成**\n  - **Scope:** a.py\n"
        "- [x] **Step 2: 也完成**\n  - **Scope:** b.py\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(
        StateManager,
        "__init__",
        lambda self, workspace=str(tmp_path): setattr(self, "workspace", Path(workspace)),
    )
    state = StateManager(str(tmp_path))
    calls = {}
    monkeypatch.setattr(
        StateManager,
        "register_task",
        lambda self, **kw: (
            calls.setdefault("register", kw) or {"task_id": kw["task_id"], "status": "planning", "notes": []}
        ),
    )
    monkeypatch.setattr(StateManager, "get_task", lambda self, tid: None)
    monkeypatch.setattr(
        StateManager,
        "update_task_status",
        lambda self, tid, status, note, actor: calls.setdefault("update", (tid, status.value, actor)),
    )
    monkeypatch.setattr(StateManager, "_save_state", lambda self: None)

    result = integration.sync_to_state(state, task_id="TASK-SYNC-TEST")

    assert result["status"] == "completed"
    assert result["done_steps"] == 2
    assert result["total_steps"] == 2
    assert calls["register"]["ai_type"] == "codex"
    assert calls["update"][1] == "completed"
    assert integration._read_runtime()["task_id"] == "TASK-SYNC-TEST"


# ---------------------------------------------------------------------------
# 第三批：剩余行为路径（plan_roles / stale_timeout / sync 更新 / sandbox / 容错）
# ---------------------------------------------------------------------------


def test_plan_roles_persists_intent_and_plan_to_runtime(tmp_path, monkeypatch):
    integration = CodexIntegration(str(tmp_path))
    monkeypatch.setattr("ai_collab.codex_integration.AgentOrchestrator", lambda ws: _StubOrchestrator())

    plan = integration.plan_roles("做一个网关", models=["claude"], operator="tester", force_lead="lead")

    assert plan["lead"] == "lead"
    runtime = integration._read_runtime()
    assert runtime["last_intent"] == "做一个网关"
    assert runtime["models"] == ["claude"]
    assert runtime["operator"] == "tester"
    assert runtime["role_plan"] == plan
    assert runtime["last_plan_at"].startswith("20")  # ISO 时间戳，不是空串占位


class _StubOrchestrator:
    def build_plan(self, *, intent, models, operator, force_lead):
        return _StubPlan({"lead": force_lead or "auto", "intent": intent})


class _StubPlan:
    def __init__(self, data):
        self._data = data

    def to_dict(self):
        return dict(self._data)


def test_run_codex_stale_timeout_terminates_and_records(tmp_path, monkeypatch):
    """进程一直活着但输出不增长 → stale_timeout，不能无限等。"""
    import subprocess

    integration = CodexIntegration(str(tmp_path))
    clock = {"t": 1000.0}
    monkeypatch.setattr("ai_collab.codex_integration.time.time", lambda: clock["t"])
    monkeypatch.setattr("ai_collab.codex_integration.resolve_executor", lambda: ("claude", "/fake/claude"))
    integration.progress_file.parent.mkdir(parents=True, exist_ok=True)
    integration.progress_file.write_text("- [ ] **Step 1: 任务**\n", encoding="utf-8")
    monkeypatch.setattr(CodexIntegration, "validate_progress", lambda self: {"total_steps": 1})

    class _QuietProc:
        returncode = None

        def wait(self, timeout=None):
            clock["t"] += 20  # 推进时钟但文件不写 → 触发 stale
            raise subprocess.TimeoutExpired("claude", timeout or 0)

    monkeypatch.setattr("ai_collab.codex_integration.subprocess.Popen", lambda cmd, **kw: _QuietProc())
    monkeypatch.setattr(CodexIntegration, "_terminate_process_safely", lambda self, proc, timeout=5: True)

    result = integration.run_codex(stale_timeout=1)

    assert result.return_code == 124
    assert result.exit_reason == "stale_timeout(1s)"
    assert integration._read_runtime()["exit_reason"] == "stale_timeout(1s)"


def test_sync_to_state_updates_existing_task_without_status_change(tmp_path, monkeypatch):
    """已存在任务且状态未变 → 追加 note，不重复 register/update_status。"""
    from ai_collab.state_manager import StateManager

    integration = CodexIntegration(str(tmp_path))
    integration.progress_file.parent.mkdir(parents=True, exist_ok=True)
    integration.progress_file.write_text("- [ ] **Step 1: 起步**\n  - **Scope:** a.py\n", encoding="utf-8")
    state = StateManager(str(tmp_path))
    existing = {"task_id": "T", "status": "planning", "description": "old", "files": [], "notes": []}
    updates = []
    monkeypatch.setattr(StateManager, "get_task", lambda self, tid: existing)
    monkeypatch.setattr(
        StateManager,
        "update_task_status",
        lambda self, tid, status, note, actor: updates.append(tid),
    )
    monkeypatch.setattr(StateManager, "_save_state", lambda self: None)

    result = integration.sync_to_state(state, task_id="T")

    assert result["status"] == "planning"
    assert updates == []  # 状态没变，不该再发状态迁移
    assert any("codex-sync" in n for n in existing["notes"])
    assert result["goal"] == "Codex batch execution"  # 无 Task Goal 时用默认值


def test_resolve_sandbox_precedence(tmp_path, monkeypatch):
    integration = CodexIntegration(str(tmp_path))
    assert integration._resolve_sandbox("custom", readonly=True) == "custom"
    assert integration._resolve_sandbox(None, readonly=True) == "read-only"
    monkeypatch.setattr("ai_collab.codex_integration.platform.system", lambda: "Windows")
    assert integration._resolve_sandbox(None, readonly=False) == "danger-full-access"
    monkeypatch.setattr("ai_collab.codex_integration.platform.system", lambda: "Darwin")
    assert integration._resolve_sandbox(None, readonly=False) == "workspace-write"


def test_ensure_gitignore_entries_is_idempotent(tmp_path):
    integration = CodexIntegration(str(tmp_path))
    gitignore = tmp_path / ".gitignore"
    gitignore.write_text("existing.txt\n", encoding="utf-8")

    integration._ensure_gitignore_entries()
    first = gitignore.read_text(encoding="utf-8")
    integration._ensure_gitignore_entries()
    assert gitignore.read_text(encoding="utf-8") == first  # 幂等，不重复追加
    assert ".cc-claude-codex/" in first
    assert "existing.txt" in first


def test_ensure_gitignore_entries_noop_when_no_gitignore(tmp_path):
    integration = CodexIntegration(str(tmp_path))
    integration._ensure_gitignore_entries()  # 不应创建 .gitignore
    assert not (tmp_path / ".gitignore").exists()


def test_read_settings_and_raw_handle_corrupt_and_non_object_json(tmp_path):
    integration = CodexIntegration(str(tmp_path))
    bad = tmp_path / "bad.json"
    bad.write_text("{broken", encoding="utf-8")
    assert integration._read_settings(bad) == {}
    assert integration._read_settings_raw(bad) == ({}, True)

    not_object = tmp_path / "list.json"
    not_object.write_text("[1,2]", encoding="utf-8")
    assert integration._read_settings_raw(not_object) == ({}, True)
    assert integration._read_settings_raw(tmp_path / "missing.json") == ({}, False)


def test_normalize_settings_repairs_missing_and_non_dict_hooks(tmp_path):
    integration = CodexIntegration(str(tmp_path))
    issues = []
    out = integration._normalize_settings({"other": 1}, issues)
    assert out["hooks"] == {}
    assert any("缺少 hooks" in i for i in issues)

    issues2 = []
    out2 = integration._normalize_settings({"hooks": "not-dict"}, issues2)
    assert out2["hooks"] == {}
    assert any("不是对象" in i for i in issues2)


def test_normalize_settings_repairs_bad_hook_entry_shapes(tmp_path):
    integration = CodexIntegration(str(tmp_path))
    issues = []
    out = integration._normalize_settings(
        {
            "hooks": {
                "Stop": [
                    "not-a-dict",
                    {"matcher": ""},  # 缺 hooks
                    {"matcher": "x", "hooks": "not-list"},  # hooks 非数组
                    {"matcher": "ok", "hooks": [{"type": "command"}]},
                ],
                "PreCompact": "not-list",
            }
        },
        issues,
    )
    assert len(out["hooks"]["Stop"]) == 3  # 非法 entry 移除
    assert out["hooks"]["Stop"][0]["hooks"] == []
    assert out["hooks"]["Stop"][1]["hooks"] == []
    assert out["hooks"]["PreCompact"] == []
    assert len(issues) >= 4


def test_doctor_hooks_without_repair_does_not_write(tmp_path, monkeypatch):
    integration = CodexIntegration(str(tmp_path))
    settings_file = tmp_path / "settings.json"
    settings_file.write_text("{broken", encoding="utf-8")
    monkeypatch.setattr(CodexIntegration, "_claude_settings_file", lambda self: settings_file)

    result = integration.doctor_hooks(repair=False)

    assert result.installed is False
    assert result.details["repaired"] is False
    assert any("不是合法 JSON" in i for i in result.details["issues"])
    assert settings_file.read_text(encoding="utf-8") == "{broken"  # 没修就不许写


def test_entry_is_our_hook_rejects_malformed_shapes(tmp_path):
    """断言质量锚：非 dict entry / hooks 非 list 必须判 False，
    否则畸形配置会被当成自家 hook 改写（变异探针实测此处曾有盲区）。"""
    integration = CodexIntegration(str(tmp_path))
    our_cmd = 'python3 "/tmp/ai_collab/hooks/stop_check.py"'
    valid = {"hooks": [{"type": "command", "command": our_cmd}]}

    assert integration._entry_is_our_hook(valid) is True
    assert integration._entry_is_our_hook("not-a-dict") is False
    assert integration._entry_is_our_hook(None) is False
    assert integration._entry_is_our_hook({"hooks": "not-list"}) is False
    assert integration._entry_is_our_hook({"hooks": None}) is False
