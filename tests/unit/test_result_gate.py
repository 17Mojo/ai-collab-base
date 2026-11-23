"""提交前结果文件门禁的绊线（N89）。

守四件事：

1. 只拦「自称完成」的 RESULT：状态头 `completed` + 缺四段 → 拦；草稿 → 放行。
2. 只管 `collaboration/results/*.md`：普通文档被暂存不该被牵连。
3. 安装器幂等、不覆盖已有 hook（memory 镜像检查必须原样保留）。
4. **端到端**：真跑一次 `git commit`，确认 hook 真能把缺段文件拦在提交外。
   这条最重要——只测函数等于没测「接进链路」。
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

from ai_collab import result_gate

REPO_ROOT = Path(__file__).resolve().parents[2]
INSTALLER = REPO_ROOT / "scripts" / "install_result_gate_hook.py"

BAD_COMPLETED = "# R\n\n- **状态**: completed\n\n## 执行命令\nls\n\n## 验证结果\nok\n"
GOOD_COMPLETED = "## 执行命令\nls\n\n## 验证结果\nok\n\n## 风险与回滚\ngit revert\n"
DRAFT = "# R\n\n- **状态**: in_progress\n\n## 执行命令\nls\n"


def _git(workspace: Path, *args: str, env: dict | None = None) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["git", *args], cwd=str(workspace), capture_output=True, text=True, env=env
    )


def _init_repo(workspace: Path) -> None:
    workspace.mkdir(parents=True, exist_ok=True)
    _git(workspace, "init", "-q")
    _git(workspace, "config", "user.email", "test@example.com")
    _git(workspace, "config", "user.name", "Test")


def _write(workspace: Path, rel: str, text: str) -> Path:
    path = workspace / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


# ── 判据 ──────────────────────────────────────────────────────────────


def test_staged_completed_result_missing_sections_is_violation(tmp_path: Path):
    _init_repo(tmp_path)
    _write(tmp_path, "collaboration/results/RESULT_T-1.md", BAD_COMPLETED)
    _git(tmp_path, "add", "collaboration/results/RESULT_T-1.md")

    violations = result_gate.check_staged(tmp_path)

    assert len(violations) == 1
    item = violations[0]
    assert item.path == "collaboration/results/RESULT_T-1.md"
    assert item.header_status == "completed"
    assert set(item.missing) == {"风险", "回滚"}
    assert "可用：" in item.hint, "提示必须给可用标题，否则执行者只能猜"


def test_staged_compliant_result_passes(tmp_path: Path):
    _init_repo(tmp_path)
    _write(tmp_path, "collaboration/results/RESULT_T-2.md", GOOD_COMPLETED)
    _git(tmp_path, "add", "collaboration/results/RESULT_T-2.md")

    assert result_gate.check_staged(tmp_path) == []


def test_staged_draft_is_not_blocked(tmp_path: Path):
    """写作过程中的草稿允许不完整——否则门禁会逼人写占位段。"""
    _init_repo(tmp_path)
    _write(tmp_path, "collaboration/results/RESULT_T-3.md", DRAFT)
    _git(tmp_path, "add", "collaboration/results/RESULT_T-3.md")

    assert result_gate.check_staged(tmp_path) == []


def test_include_drafts_flags_draft_too(tmp_path: Path):
    _init_repo(tmp_path)
    _write(tmp_path, "collaboration/results/RESULT_T-3.md", DRAFT)
    _git(tmp_path, "add", "collaboration/results/RESULT_T-3.md")

    violations = result_gate.check_staged(tmp_path, only_completed=False)
    assert len(violations) == 1
    assert "<无状态头>" not in violations[0].header_status  # 有状态头，只是非 completed


def test_non_result_files_are_ignored(tmp_path: Path):
    _init_repo(tmp_path)
    _write(tmp_path, "docs/notes.md", "# 缺段但不是结果文件\n## 执行命令\nls\n")
    _write(tmp_path, "collaboration/results/other.txt", "x")
    _git(tmp_path, "add", "docs/notes.md", "collaboration/results/other.txt")

    assert result_gate.check_staged(tmp_path) == []


def test_deleted_result_file_is_skipped(tmp_path: Path):
    _init_repo(tmp_path)
    path = _write(tmp_path, "collaboration/results/RESULT_T-4.md", BAD_COMPLETED)
    _git(tmp_path, "add", "collaboration/results/RESULT_T-4.md")
    _git(tmp_path, "commit", "-q", "-m", "seed", "--no-verify")
    _git(tmp_path, "rm", "-q", "collaboration/results/RESULT_T-4.md")

    assert not path.exists()
    assert result_gate.check_staged(tmp_path) == []


# ── CLI 入口 ──────────────────────────────────────────────────────────


def test_main_exits_nonzero_and_prints_hint(tmp_path: Path, capsys):
    _init_repo(tmp_path)
    _write(tmp_path, "collaboration/results/RESULT_T-5.md", BAD_COMPLETED)
    _git(tmp_path, "add", "collaboration/results/RESULT_T-5.md")

    code = result_gate.main(["--staged", "--workspace", str(tmp_path)])
    err = capsys.readouterr().err

    assert code == 1
    assert "风险" in err and "回滚" in err
    assert "§7.4" in err or "PROTOCOL" in err
    assert "草稿" in err, "要说明为什么不拦草稿，否则用户会以为漏检"


def test_main_quiet_passes_silently(tmp_path: Path, capsys):
    _init_repo(tmp_path)
    _write(tmp_path, "collaboration/results/RESULT_T-6.md", GOOD_COMPLETED)
    _git(tmp_path, "add", "collaboration/results/RESULT_T-6.md")

    assert result_gate.main(["--staged", "--quiet", "--workspace", str(tmp_path)]) == 0
    captured = capsys.readouterr()
    assert captured.out == "" and captured.err == ""


# ── 安装器：幂等 + 不覆盖既有 hook ────────────────────────────────────


def test_installer_preserves_existing_hook_and_is_idempotent(tmp_path: Path, monkeypatch):
    sys.path.insert(0, str(REPO_ROOT / "scripts"))
    import install_result_gate_hook as installer  # noqa: PLC0415

    _init_repo(tmp_path)
    hook = tmp_path / ".git" / "hooks" / "pre-commit"
    hook.parent.mkdir(parents=True, exist_ok=True)
    hook.write_text(
        "#!/usr/bin/env sh\n"
        'echo "[memory-sync] check"\n'
        "exit 0\n",
        encoding="utf-8",
    )

    first_path, changed_once = installer.install(tmp_path)
    text_once = first_path.read_text(encoding="utf-8")
    second_path, changed_twice = installer.install(tmp_path)
    text_twice = second_path.read_text(encoding="utf-8")

    assert changed_once is True
    assert changed_twice is False, "重复安装不该再改文件"
    assert text_once == text_twice
    assert text_once.count(installer.BEGIN_MARK) == 1, "标记块重复了"
    assert "memory-sync" in text_once, "既有 hook 内容被覆盖了"
    assert text_once.index(installer.BEGIN_MARK) < text_once.rindex("exit 0"), "门禁必须在 exit 0 之前"
    assert os.access(first_path, os.X_OK), "hook 必须可执行"


# ── 端到端：真跑 git commit，确认被拦 ────────────────────────────────


def _commit(workspace: Path) -> subprocess.CompletedProcess:
    env = dict(os.environ)
    env["PYTHONPATH"] = str(REPO_ROOT)  # 让 hook 里的 `import ai_collab` 找到包
    return _git(workspace, "commit", "-m", "try", env=env)


def test_hook_blocks_commit_for_incomplete_completed_result(tmp_path: Path):
    sys.path.insert(0, str(REPO_ROOT / "scripts"))
    import install_result_gate_hook as installer  # noqa: PLC0415

    _init_repo(tmp_path)
    installer.install(tmp_path)
    _write(tmp_path, "collaboration/results/RESULT_T-7.md", BAD_COMPLETED)
    _git(tmp_path, "add", "collaboration/results/RESULT_T-7.md")

    result = _commit(tmp_path)

    assert result.returncode != 0, "缺段的 completed 结果文件居然提交成功了"
    assert "风险" in result.stderr and "回滚" in result.stderr


def test_hook_allows_commit_for_compliant_result(tmp_path: Path):
    sys.path.insert(0, str(REPO_ROOT / "scripts"))
    import install_result_gate_hook as installer  # noqa: PLC0415

    _init_repo(tmp_path)
    installer.install(tmp_path)
    _write(tmp_path, "collaboration/results/RESULT_T-8.md", GOOD_COMPLETED)
    _git(tmp_path, "add", "collaboration/results/RESULT_T-8.md")

    result = _commit(tmp_path)
    assert result.returncode == 0, result.stderr


def test_hook_allows_commit_for_draft(tmp_path: Path):
    sys.path.insert(0, str(REPO_ROOT / "scripts"))
    import install_result_gate_hook as installer  # noqa: PLC0415

    _init_repo(tmp_path)
    installer.install(tmp_path)
    _write(tmp_path, "collaboration/results/RESULT_T-9.md", DRAFT)
    _git(tmp_path, "add", "collaboration/results/RESULT_T-9.md")

    result = _commit(tmp_path)
    assert result.returncode == 0, result.stderr
