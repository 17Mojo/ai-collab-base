"""一键初始化的绊线（台账 N90）。

守四件事：

1. 空仓库跑一次就装齐两块（真 `git init`，不是 mock）。
2. 跑第二次**不动文件**——幂等是「一条命令能反复跑」的前提。
3. `--check` 在未就绪时退出码非零，装好之后为零（否则 CI 拿它当摆设）。
4. `SKIP` 与 `FAIL` 分得清：新机器没有 CodeArts 记忆源目录是正常现象，
   判成失败会让「bootstrap 成功」变成靠运气。
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "scripts"))

import bootstrap  # noqa: E402


def _init_repo(path: Path) -> None:
    path.mkdir(parents=True, exist_ok=True)
    subprocess.run(["git", "init", "-q"], cwd=str(path), check=True)


def _hook(tmp: Path) -> Path:
    return tmp / ".git" / "hooks" / "pre-commit"


# ── 主流程 ────────────────────────────────────────────────────────────


def test_fresh_repo_gets_both_hook_blocks(tmp_path: Path, capsys):
    _init_repo(tmp_path)

    code = bootstrap.main(["--workspace", str(tmp_path)])
    out = capsys.readouterr().out

    assert code == 0
    text = _hook(tmp_path).read_text(encoding="utf-8")
    assert "# >>> memory-sync (N90) >>>" in text
    assert "# >>> result-gate (N89) >>>" in text
    assert "hook:memory-sync" in out and "hook:result-gate" in out


def test_second_run_changes_nothing(tmp_path: Path, capsys):
    _init_repo(tmp_path)
    bootstrap.main(["--workspace", str(tmp_path)])
    first = _hook(tmp_path).read_text(encoding="utf-8")

    capsys.readouterr()
    code = bootstrap.main(["--workspace", str(tmp_path)])
    out = capsys.readouterr().out

    assert code == 0
    assert _hook(tmp_path).read_text(encoding="utf-8") == first, "第二次跑改了文件"
    assert "FIXED" not in out, "幂等失败：第二次仍报告修复过"


def test_check_fails_before_install_and_passes_after(tmp_path: Path, capsys):
    _init_repo(tmp_path)

    assert bootstrap.main(["--check", "--workspace", str(tmp_path)]) == 1
    assert "未装" in capsys.readouterr().out

    bootstrap.main(["--workspace", str(tmp_path)])
    capsys.readouterr()
    assert bootstrap.main(["--check", "--workspace", str(tmp_path)]) == 0


def test_check_does_not_write_hook(tmp_path: Path, capsys):
    _init_repo(tmp_path)
    bootstrap.main(["--check", "--workspace", str(tmp_path)])
    capsys.readouterr()
    assert not _hook(tmp_path).exists(), "--check 不该写文件"


def test_non_git_directory_is_rejected(tmp_path: Path, capsys):
    assert bootstrap.main(["--workspace", str(tmp_path)]) == 2
    assert "不是 git 仓库" in capsys.readouterr().err


# ── 步骤语义 ──────────────────────────────────────────────────────────


def test_missing_memory_source_is_skip_not_fail(tmp_path: Path):
    """新环境没有 CodeArts 记忆源目录：这是正常状态，不该判失败。

    注：`tests/conftest.py` 的 autouse fixture 会把 `HOME` 指到临时目录，
    所以真实仓库在这里也会走「源目录不存在」这条分支——正好是要验的那条。
    """
    _init_repo(tmp_path)
    step = bootstrap.step_memory(tmp_path, check_only=False)
    assert step.status == bootstrap.SKIP


STUB_SYNC = """#!/usr/bin/env python3
import pathlib
import sys

missing_source = {missing!r}
marker = pathlib.Path(__file__ + ".stale")
synced = pathlib.Path(__file__ + ".synced")
stale = marker.exists() and not synced.exists()

if "--check" in sys.argv:
    if missing_source:
        print("source memory dir not found: /nope")
        sys.exit(1)
    if stale:
        print("out of sync")
        sys.exit(1)
    sys.exit(0)

synced.write_text("1", encoding="utf-8")
sys.exit(0)
"""


def _stub_repo(tmp_path: Path, *, stale: bool = False, missing_source: bool = False) -> Path:
    _init_repo(tmp_path)
    (tmp_path / "scripts").mkdir()
    script = tmp_path / "scripts" / "sync_agent_memory.py"
    script.write_text(STUB_SYNC.format(missing=missing_source), encoding="utf-8")
    if stale:
        (tmp_path / "scripts" / "sync_agent_memory.py.stale").write_text("1", encoding="utf-8")
    return tmp_path


def test_memory_step_reports_in_sync(tmp_path: Path):
    step = bootstrap.step_memory(_stub_repo(tmp_path), check_only=True)
    assert step.status == bootstrap.OK


def test_memory_step_skips_when_source_missing(tmp_path: Path):
    step = bootstrap.step_memory(_stub_repo(tmp_path, missing_source=True), check_only=False)
    assert step.status == bootstrap.SKIP


def test_memory_step_warns_when_stale_and_check_only(tmp_path: Path):
    step = bootstrap.step_memory(_stub_repo(tmp_path, stale=True), check_only=True)
    assert step.status == bootstrap.WARN, "--check 不该动手，过期只报警"
    assert step.status != bootstrap.FAIL, "镜像过期不等于初始化失败"


def test_memory_step_syncs_when_stale_and_allowed(tmp_path: Path):
    repo = _stub_repo(tmp_path, stale=True)
    step = bootstrap.step_memory(repo, check_only=False)
    assert step.status == bootstrap.FIXED
    assert (repo / "scripts" / "sync_agent_memory.py.synced").exists(), "没真跑同步"


def test_report_separates_fail_warn_and_skip():
    steps = [
        bootstrap.Step("python", bootstrap.OK, "3.10.9"),
        bootstrap.Step("hook:result-gate", bootstrap.FAIL, "未装"),
        bootstrap.Step("memory", bootstrap.WARN, "镜像过期"),
        bootstrap.Step("extension", bootstrap.SKIP, "未构建"),
    ]
    out = bootstrap.render_report(steps)

    assert "未通过：1 项需处理" in out
    assert "hook:result-gate" in out
    assert "注意：memory" in out, "WARN 必须单独提示，不能混进失败"
    assert "跳过：extension" in out, "失败时也要列跳过项，否则会误以为查过了"


def test_report_does_not_claim_success_when_failed():
    out = bootstrap.render_report([bootstrap.Step("hook", bootstrap.FAIL, "未装")])
    assert "bootstrap 完成" not in out, "有 FAIL 时不许说完成"
