"""Unit tests for scripts/project_healthcheck.py."""

from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]
SCRIPT_PATH = PROJECT_ROOT / "scripts" / "project_healthcheck.py"


def _load_module():
    spec = importlib.util.spec_from_file_location("project_healthcheck", SCRIPT_PATH)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def _minimal_data(git, health):
    return {
        "generated_at": "2026-10-24T00:00:00",
        "date_stamp": "2026-10-24",
        "tests": {
            "passed": 100,
            "failed": 0,
            "skipped": 0,
            "coverage_pct": "88",
            "miss_lines": "10",
            "last_line": "100 passed",
        },
        "git": git,
        "code_health": {
            "py_files": 10,
            "py_lines": 1000,
            "test_files": 5,
            "test_lines": 500,
            "test_to_code_ratio": 0.5,
        },
        "coverage_breakdown": {"low_coverage_modules": []},
        "static_analysis": {"ruff_errors": 0, "mypy_errors": 0},
        "dependencies": {"pip_audit": "skipped"},
        "health_rules": health,
    }


def _git(**over):
    base = {
        "recent_commits": [],
        "untracked_count": 0,
        "modified_count": 0,
        "untracked_files": [],
        "remotes": "",
        "ahead_of_origin": [],
        "has_origin_main": True,
    }
    base.update(over)
    return base


def _health(**over):
    base = {
        "claude_md_has_rules": True,
        "claude_md_rules_count": 3,
        "gitignore_present": True,
    }
    base.update(over)
    return base


def test_check_git_no_origin_main_reports_unknown(monkeypatch):
    module = _load_module()

    def fake_run(cmd, cwd=None, timeout=60):
        if "rev-parse --verify origin/main" in cmd:
            return (128, "", "fatal: unknown revision")
        if "origin/main..HEAD" in cmd:
            return (128, "", "fatal: unknown revision")
        return (0, "", "")

    monkeypatch.setattr(module, "run", fake_run)
    g = module.check_git()
    assert g["has_origin_main"] is False
    assert g["ahead_of_origin"] == []

    md = module.render_markdown(_minimal_data(g, _health()))
    assert "未知" in md
    assert "与 origin/main 同步" not in md


def test_check_git_with_origin_main_ahead(monkeypatch):
    module = _load_module()

    def fake_run(cmd, cwd=None, timeout=60):
        if "rev-parse --verify origin/main" in cmd:
            return (0, "abc1234", "")
        if "origin/main..HEAD" in cmd:
            return (0, "aaaa111 first\nbbbb222 second", "")
        if "log --oneline -10" in cmd:
            return (0, "aaaa111 first commit", "")
        return (0, "", "")

    monkeypatch.setattr(module, "run", fake_run)
    g = module.check_git()
    assert g["has_origin_main"] is True
    assert len(g["ahead_of_origin"]) == 2

    md = module.render_markdown(_minimal_data(g, _health()))
    assert "领先 origin/main 2 个 commit" in md


def test_check_health_rules_count_matches_grep():
    module = _load_module()
    h = module.check_health_rules()

    rc, out, _ = module.run("grep -c '^### 经验 [0-9]' CLAUDE.md 2>/dev/null || echo 0")
    expected = int(out.strip()) if out.strip().isdigit() else 0

    assert h["claude_md_rules_count"] == expected
    assert h["claude_md_has_rules"] == (expected >= 3)


def test_child_env_strips_sandbox_shim_but_keeps_other_pythonpath(monkeypatch):
    """体检子进程不能继承宿主的 shim PYTHONPATH —— 它会让 pytest 假红。

    只剔除 shim 条目；用户自己的 PYTHONPATH 必须原样保留。
    """
    module = _load_module()
    monkeypatch.setenv(
        "PYTHONPATH",
        f"/my/own/lib{os.pathsep}/Applications/WorkBuddy.app/Contents/Resources/"
        f"app.asar.unpacked/cli/vendor/sandbox-center-runtime-kit/shim{os.pathsep}/also/mine",
    )

    env = module._clean_child_env()

    assert module._SHIM_MARKER not in env.get("PYTHONPATH", "")
    assert "/my/own/lib" in env["PYTHONPATH"]
    assert "/also/mine" in env["PYTHONPATH"]

    monkeypatch.delenv("PYTHONPATH", raising=False)
    assert "PYTHONPATH" not in module._clean_child_env()


def test_json_mode_stdout_is_pure_json(monkeypatch, capsys):
    """--json 的 stdout 必须能被 json.loads 直接吃下；进度行只走 stderr。

    N278 收尾时留下的毛刺：main() 无条件 print 进度行到 stdout，
    下游 `json.loads(stdout)` 会炸 —— 而 JSON 模式存在的唯一理由就是给机器消费。
    """
    module = _load_module()
    for name in (
        "check_tests",
        "check_git",
        "check_code_health",
        "check_coverage_breakdown",
        "check_static_analysis",
        "check_dependencies",
        "check_health_rules",
    ):
        monkeypatch.setattr(module, name, lambda: {})
    monkeypatch.setattr(sys, "argv", ["project_healthcheck.py", "--json"])

    rc = module.main()
    captured = capsys.readouterr()

    assert rc == 0
    # 这条断言在污染版本上直接抛 JSONDecodeError —— 正是要守的失败形态。
    parsed = json.loads(captured.out)
    assert "tests" in parsed and "git" in parsed
    assert "Running project health check" in captured.err, "人类仍要看到进度，只是不能污染 stdout"


def test_text_mode_keeps_report_on_stdout():
    """反例：别为了修 JSON 把文本模式的 stdout 也搬走。

    静态断言即可守住这条边界 —— 真跑 main() 会写仓库里的报告文件，
    而这里的目的是防止「顺手把 print(md) 也改成 stderr」这种误伤。
    """
    src = SCRIPT_PATH.read_text(encoding="utf-8")

    assert 'print("🔍 Running project health check...", file=sys.stderr)' in src
    assert "    print(md)" in src, "文本模式的报告必须留在 stdout"
    assert "报告已写入" in src


def test_n278_check_tests_fails_loud_when_no_cov_interpreter(monkeypatch):
    """采集器缺失时不得写「0 passed / 陈旧覆盖率」冒充真值。"""
    module = _load_module()
    monkeypatch.setattr(module, "resolve_coverage_python", lambda: None)
    result = module.check_tests()
    assert result["collection_error"] is True
    assert result["passed"] == "N/A"
    assert result["coverage_pct"] == "N/A"
    assert "unavailable" in result["last_line"]


def test_n278_check_tests_fails_loud_on_nonzero_rc(monkeypatch):
    """pytest 跑失败（如 --cov 不识别）时，不许回退去读旧 .coverage。"""
    module = _load_module()
    monkeypatch.setattr(module, "resolve_coverage_python", lambda: "/fake/python")
    calls = []

    def fake_run(cmd, cwd=None, timeout=60):
        calls.append(cmd)
        if "-m pytest" in cmd:
            return (2, "unrecognized arguments: --cov=ai_collab", "")
        return (0, "TOTAL 100 10 90%", "")

    monkeypatch.setattr(module, "run", fake_run)
    result = module.check_tests()
    assert result["collection_error"] is True
    assert result["passed"] == "N/A"
    # 关键：根本不该发起 coverage report，否则就会读到陈旧数据
    assert not any("-m coverage report" in c for c in calls)


def test_n278_check_tests_uses_same_interpreter_for_collect_and_report(monkeypatch):
    """采集与读报告必须走同一个解释器，消除 7.15/7.16 版本错位。"""
    module = _load_module()
    py = "/fake/cov-python"
    monkeypatch.setattr(module, "resolve_coverage_python", lambda: py)
    calls = []

    def fake_run(cmd, cwd=None, timeout=60):
        calls.append(cmd)
        if "-m pytest" in cmd:
            return (0, "3237 passed, 1 skipped in 84s", "")
        return (0, "TOTAL 17183 1871 89%", "")

    monkeypatch.setattr(module, "run", fake_run)
    result = module.check_tests()
    assert result["collection_error"] is False
    assert result["passed"] == 3237
    assert result["coverage_pct"] == "89"
    assert result["coverage_python"] == py
    report_cmds = [c for c in calls if "coverage report" in c]
    assert len(report_cmds) == 1
    assert report_cmds[0].startswith(py + " -m coverage report")


def test_n278_collection_error_denies_score(monkeypatch):
    """采集失败时不给 failed=0 的 30 分，也不给覆盖率分。"""
    module = _load_module()
    git = _git()
    health = _health()
    data = _minimal_data(git, health)
    data["tests"]["collection_error"] = True
    data["tests"]["passed"] = "N/A"
    data["tests"]["failed"] = "N/A"
    data["tests"]["coverage_pct"] = "N/A"
    md = module.render_markdown(data)
    assert "采集失败" in md
    # 采集失败 → failed 30 分与 coverage 25 分都不给；只剩 git 20 + ahead 15 + rules 10
    assert "总分: 45/100" in md


def test_check_coverage_breakdown_parses_4col(tmp_path, monkeypatch):
    module = _load_module()
    fake = tmp_path / "coverage.txt"
    fake.write_text(
        "Name          Stmts   Miss  Cover\n"
        "ai_collab/lowmod.py   100     40    60%\n"
        "ai_collab/highmod.py  200     10    95%\n"
        "TOTAL                 300     50    83%\n",
        encoding="utf-8",
    )

    def fake_run(cmd, cwd=None, timeout=60):
        new_cmd = cmd.replace("coverage report", f"cat {fake}")
        r = subprocess.run(new_cmd, shell=True, capture_output=True, text=True, timeout=timeout)
        return r.returncode, r.stdout.strip(), r.stderr.strip()

    # N278：check_coverage_breakdown 现在会用探测到的解释器拼
    # `<py> -m coverage report`。这里 mock 成 None，让它退化成裸
    # `coverage report`，fake_run 的 replace 才能命中（本测试只验解析，不验解释器）。
    monkeypatch.setattr(module, "resolve_coverage_python", lambda: None)
    monkeypatch.setattr(module, "run", fake_run)
    result = module.check_coverage_breakdown()
    low = dict(result["low_coverage_modules"])
    assert low.get("ai_collab/lowmod.py") == 60
    assert "ai_collab/highmod.py" not in low
