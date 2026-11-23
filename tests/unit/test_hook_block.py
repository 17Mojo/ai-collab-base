"""hook 分块管理的绊线（台账 N90）。

守的核心是一句话：**同一份 `pre-commit` 里多个安装器共存，顺序无关、重复无害。**

历史事故：memory 安装器用 `cat >` 整文件覆盖，谁后装谁赢，先装的块静默消失。
所以这里的用例不只是「函数行为对不对」，而是「换任何顺序都不会互相抹掉」——
只测单次渲染等于没测这个缺陷。
"""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

from ai_collab import hook_block

A = ("# >>> A >>>", "# <<< A <<<")
B = ("# >>> B >>>", "# <<< B <<<")
EXISTING = '#!/usr/bin/env sh\necho "keep me"\nexit 0\n'


def _upsert(text: str, marks: tuple[str, str], body: str) -> str:
    return hook_block.upsert_text(text, begin=marks[0], end=marks[1], body=body)


# ── 基本形状 ──────────────────────────────────────────────────────────


def test_empty_hook_gets_shebang_block_and_exit_zero():
    text = _upsert("", A, "echo a")
    assert text.startswith("#!/usr/bin/env sh\n")
    assert A[0] in text and A[1] in text
    assert text.rstrip().endswith("exit 0"), "空 hook 必须自带 exit 0，否则最后一行是块标记"


def test_block_is_inserted_before_last_exit_zero():
    text = _upsert(EXISTING, A, "echo a")
    assert text.index(A[0]) < text.rindex("exit 0")
    assert 'echo "keep me"' in text


def test_existing_foreign_lines_survive_byte_for_byte():
    text = _upsert(EXISTING, A, "echo a")
    assert EXISTING.split("exit 0")[0].strip() in text
    # 把块挖掉之后应当还原成原文件（说明没有顺带改写别人）
    assert hook_block.strip_block(text, *A) == EXISTING


def test_upsert_is_idempotent():
    once = _upsert(EXISTING, A, "echo a")
    twice = _upsert(once, A, "echo a")
    assert once == twice


def test_body_update_replaces_in_place_without_moving_block():
    once = _upsert(EXISTING, A, "echo a")
    updated = _upsert(once, A, "echo a2")
    assert "echo a2" in updated and "echo a\n" not in updated
    assert updated.index(A[0]) == once.index(A[0]), "更新内容不该把块挪位置"


# ── 顺序无关 / 重复无害（核心）────────────────────────────────────────


def test_two_blocks_coexist_in_either_order():
    ab = _upsert(_upsert("", A, "echo a"), B, "echo b")
    ba = _upsert(_upsert("", B, "echo b"), A, "echo a")
    # 块内顺序可能不同（后装的插在 exit 0 之前），但两块都必须存在
    for text in (ab, ba):
        assert text.count(A[0]) == 1 and text.count(B[0]) == 1
        assert "echo a" in text and "echo b" in text


def test_reinstalling_first_installer_does_not_disturb_second():
    """旧安装器在这里会把 B 整块抹掉——这是 N90 要杀的缺陷。"""
    text = _upsert(_upsert("", A, "echo a"), B, "echo b")
    again = _upsert(text, A, "echo a")
    assert again == text, "重复装 A 后文件应逐字不变"
    assert B[0] in again, "装 A 时把 B 弄丢了"


def test_duplicate_blocks_are_collapsed_to_one():
    """旧 `cat >` 时代可能在同一文件里留下多份同名块。"""
    text = _upsert("", A, "echo a")
    damaged = text.replace(A[1] + "\n", A[1] + "\n" + A[0] + "\necho a\n" + A[1] + "\n", 1)
    assert damaged.count(A[0]) == 2
    healed = _upsert(damaged, A, "echo a")
    assert healed.count(A[0]) == 1, "重复块没清掉"


def test_unclosed_block_is_dropped_rather_than_left_half_written():
    text = "#!/usr/bin/env sh\n# >>> A >>>\necho broken\n"
    healed = _upsert(text, A, "echo a")
    assert healed.count(A[0]) == 1 and healed.count(A[1]) == 1
    assert "echo broken" not in healed


def test_strip_block_removes_only_target_block():
    text = _upsert(_upsert("", A, "echo a"), B, "echo b")
    stripped = hook_block.strip_block(text, *B)
    assert A[0] in stripped and B[0] not in stripped
    assert "echo b" not in stripped


# ── 落盘 ──────────────────────────────────────────────────────────────


def _init_repo(path: Path) -> None:
    path.mkdir(parents=True, exist_ok=True)
    subprocess.run(["git", "init", "-q"], cwd=str(path), check=True)


def test_install_writes_hook_and_sets_executable_bit(tmp_path: Path):
    _init_repo(tmp_path)
    target, changed = hook_block.install(tmp_path, begin=A[0], end=A[1], body="echo a")
    assert changed is True
    assert target == tmp_path / ".git" / "hooks" / "pre-commit"
    assert os.access(target, os.X_OK), "hook 不可执行等于没装"
    assert hook_block.is_installed(tmp_path, begin=A[0], end=A[1])

    _, changed_again = hook_block.install(tmp_path, begin=A[0], end=A[1], body="echo a")
    assert changed_again is False
