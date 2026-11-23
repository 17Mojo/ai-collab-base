"""memory 镜像检查安装器的绊线（台账 N90）。

两条不变量：

1. **不覆盖别人的块**：旧版 `.sh` 用 `cat >` 整文件覆盖，装一次 memory 就把
   result-gate 门禁（N89）抹掉。现在必须两块共存。
2. **仍然不阻断提交**：memory 镜像过期是常态，这块只 `echo` 警告。
   如果有人把它改成 `exit 1`，提交会天天被卡，最后大家一起 `--no-verify`，
   连累真正该阻断的门禁——所以这条要钉在测试里。
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "scripts"))

import install_memory_sync_hook as mem  # noqa: E402
import install_result_gate_hook as gate  # noqa: E402


def _init_repo(path: Path) -> None:
    path.mkdir(parents=True, exist_ok=True)
    subprocess.run(["git", "init", "-q"], cwd=str(path), check=True)


def _hook(tmp: Path) -> Path:
    return tmp / ".git" / "hooks" / "pre-commit"


def test_memory_block_is_installed_with_marks(tmp_path: Path):
    _init_repo(tmp_path)
    target, changed = mem.install(tmp_path)
    text = target.read_text(encoding="utf-8")
    assert changed is True
    assert text.count(mem.BEGIN_MARK) == 1 and text.count(mem.END_MARK) == 1
    assert "sync_agent_memory.py" in text


def test_memory_block_warns_but_never_blocks_commit():
    """非阻断是设计意图，不是疏漏。"""
    text = mem.render("")
    block = text[text.index(mem.BEGIN_MARK) : text.index(mem.END_MARK)]
    assert "echo" in block
    assert "exit 1" not in block, "memory 镜像检查变成阻断门禁了"


def test_installing_memory_after_gate_keeps_gate_block(tmp_path: Path):
    """正是旧 `.sh` 的翻车场景：先装门禁，再装 memory。"""
    _init_repo(tmp_path)
    gate.install(tmp_path)
    mem.install(tmp_path)

    text = _hook(tmp_path).read_text(encoding="utf-8")
    assert gate.BEGIN_MARK in text, "memory 安装器把 result-gate 门禁覆盖掉了"
    assert mem.BEGIN_MARK in text
    assert text.index(gate.BEGIN_MARK) < text.rindex("exit 0")


def test_installing_gate_after_memory_keeps_memory_block(tmp_path: Path):
    _init_repo(tmp_path)
    mem.install(tmp_path)
    gate.install(tmp_path)

    text = _hook(tmp_path).read_text(encoding="utf-8")
    assert mem.BEGIN_MARK in text, "result-gate 安装器把 memory 检查覆盖掉了"
    assert gate.BEGIN_MARK in text


def test_legacy_unmarked_body_is_migrated_not_duplicated(tmp_path: Path):
    """旧版装出来的 hook 里那段是没有标记的裸文本；重装不能变成跑两遍。"""
    _init_repo(tmp_path)
    hook = _hook(tmp_path)
    hook.parent.mkdir(parents=True, exist_ok=True)
    hook.write_text(f"#!/usr/bin/env sh\n{mem.MEMORY_LINE}\nexit 0\n", encoding="utf-8")

    mem.install(tmp_path)
    text = hook.read_text(encoding="utf-8")

    assert text.count("sync_agent_memory.py --check") == 1, "旧裸块没被迁走，会在 hook 里跑两遍"
    assert text.count(mem.BEGIN_MARK) == 1


def test_install_is_idempotent(tmp_path: Path):
    _init_repo(tmp_path)
    mem.install(tmp_path)
    first = _hook(tmp_path).read_text(encoding="utf-8")
    _, changed = mem.install(tmp_path)
    assert changed is False
    assert _hook(tmp_path).read_text(encoding="utf-8") == first


def test_shim_entry_delegates_and_preserves_gate_block(tmp_path: Path):
    """旧 `.sh` 路径保留为 shim：历史文档引用过，且不能再覆盖别人的块。"""
    _init_repo(tmp_path)
    gate.install(tmp_path)

    proc = subprocess.run(
        ["sh", str(REPO_ROOT / "scripts" / "install_memory_sync_hooks.sh"), "--workspace", str(tmp_path)],
        capture_output=True,
        text=True,
        cwd=str(REPO_ROOT),
    )

    assert proc.returncode == 0, proc.stderr
    assert "Traceback" not in proc.stderr
    text = _hook(tmp_path).read_text(encoding="utf-8")
    assert mem.BEGIN_MARK in text, "shim 没把 memory 块装上"
    assert gate.BEGIN_MARK in text, "shim 把 result-gate 门禁覆盖掉了"


@pytest.mark.parametrize("module", [mem, gate], ids=["memory", "gate"])
def test_check_flag_reflects_installation_state(tmp_path: Path, module):
    _init_repo(tmp_path)
    assert module.is_installed(tmp_path) is False
    module.install(tmp_path)
    assert module.is_installed(tmp_path) is True
