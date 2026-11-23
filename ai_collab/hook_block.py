"""`git hooks` 的分块管理（台账 N90）。

## 为什么需要这个

`.git/hooks` 不进版本库，所以每台机器都得装一次。于是历史上有两个安装器各自
用 `cat > .git/hooks/pre-commit` 写整份文件：

- `scripts/install_memory_sync_hooks.sh`（memory 镜像检查）
- `scripts/install_result_gate_hook.py`（N89 结果文件契约门禁）

`cat >` 是**整文件覆盖**。谁后装谁赢，先装的那块静默消失——而且不报错，等到
某天门禁没拦住东西才会发现。这不是「注意安装顺序」能解决的，顺序依赖本身就是缺陷。

## 本模块的做法

同一个 hook 文件里**按标记块**维护自己那一段：

    # >>> memory-sync (N90) >>>
    ...
    # <<< memory-sync (N90) <<<

- 已有本块 → 原地替换（含历史遗留的重复块，一并清掉只留一份）
- 没有本块 → 插在最后一个 `exit 0` 之前（既拦得住失败，又不影响原有清理逻辑）
- 其余字节原样不动（别人的块、手写的 echo、注释，一个都不碰）

于是**安装顺序无关、重复执行无害**——这两条由 `tests/unit/test_hook_block.py`
的乱序 + 重复用例守着。

## 边界

只管「块」的增改删；判定块里写什么（是否阻断提交）是各安装器自己的事。
memory 那块刻意**不阻断**（只警告），result-gate 那块**要阻断**，语义不同不能合并。
"""

from __future__ import annotations

import stat
import subprocess
from pathlib import Path

SHEBANG = "#!/usr/bin/env sh\n"


# ── 纯文本变换（便于测试，不碰文件系统）────────────────────────────────


def render_block(begin: str, end: str, body: str) -> str:
    """把 body 包成带标记的块（不含前导空行，以换行结尾）。"""
    body = body.strip("\n")
    return f"{begin}\n{body}\n{end}\n"


def _block_end(text: str, start: int, end: str) -> int:
    """返回从 `start` 处标记开始的那个块，结束位置（含该行换行符）。

    块没闭合（被手改坏）时返回文件末尾——把残块整段切掉，好过留下半截。
    """
    finish = text.find(end, start)
    if finish == -1:
        return len(text)
    finish += len(end)
    # 吞掉该行剩余字符与一个换行符，避免删块时留下空行不断累积
    while finish < len(text) and text[finish] not in "\r\n":
        finish += 1
    if finish < len(text) and text[finish] == "\r":
        finish += 1
    if finish < len(text) and text[finish] == "\n":
        finish += 1
    return finish


def strip_block(text: str, begin: str, end: str) -> str:
    """删掉**所有**本块的实例；没有则原样返回。

    删「所有」而不是「第一个」：旧覆盖式安装器可能在同一文件里留下多份，
    只删一份会让 upsert 变成「留一份旧的 + 加一份新的」。
    """
    while begin in text:
        start = text.index(begin)
        text = text[:start] + text[_block_end(text, start, end) :]
    return text


def _insert_before_last_exit(text: str, block: str) -> str:
    lines = text.splitlines(keepends=True)
    for idx in range(len(lines) - 1, -1, -1):
        if lines[idx].strip() == "exit 0":
            head = "".join(lines[:idx])
            tail = "".join(lines[idx:])
            if head and not head.endswith("\n"):
                head += "\n"
            return f"{head}{block}{tail}"
    if text and not text.endswith("\n"):
        text += "\n"
    return f"{text}{block}"


def upsert_text(text: str, *, begin: str, end: str, body: str) -> str:
    """返回装好本块的完整 hook 内容（纯函数）。

    已有块就**原地替换**（不挪位置，避免每次安装都改行号），其余重复块顺手清掉；
    没有块就插在最后一个 `exit 0` 之前。
    """
    block = render_block(begin, end, body)
    if begin in text and end in text:
        start = text.index(begin)
        finish = _block_end(text, start, end)
        # 替换第一处，后面若还有重复块一并删掉
        return text[:start] + block + strip_block(text[finish:], begin, end)
    text = strip_block(text, begin, end)  # 只剩未闭合的残块时走这条
    if not text:
        return f"{SHEBANG}\n{block}exit 0\n"
    if not text.startswith("#!"):
        text = SHEBANG + text
    return _insert_before_last_exit(text, block)


def has_block(text: str, begin: str, end: str) -> bool:
    return begin in text and end in text


# ── 文件系统操作 ──────────────────────────────────────────────────────


def repo_root(start: Path | None = None) -> Path:
    out = subprocess.run(
        ["git", "rev-parse", "--show-toplevel"],
        cwd=str(start or Path.cwd()),
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    return Path(out)


def hook_path(root: Path, name: str = "pre-commit") -> Path:
    """取 hook 路径。

    用 `--git-common-dir` 而不是 `--git-dir`：`git worktree` 下各 worktree 的
    `.git` 是个文件，hook 只认主仓库那份——装到 worktree 私有目录等于白装。
    """
    common = subprocess.run(
        ["git", "rev-parse", "--git-common-dir"],
        cwd=str(root),
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    git_dir = Path(common)
    if not git_dir.is_absolute():
        git_dir = root / git_dir
    return git_dir / "hooks" / name


def read_hook(path: Path) -> str:
    return path.read_text(encoding="utf-8") if path.exists() else ""


def write_hook(path: Path, text: str) -> bool:
    """写入并补执行位；返回是否有内容变化。"""
    existing = read_hook(path)
    changed = text != existing
    if changed:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
    mode = path.stat().st_mode
    path.chmod(mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    return changed


def install(root: Path, *, begin: str, end: str, body: str, name: str = "pre-commit") -> tuple[Path, bool]:
    """在 root 的 hook 里装/更新本块；返回 (路径, 是否有变化)。"""
    target = hook_path(root, name)
    return target, write_hook(target, upsert_text(read_hook(target), begin=begin, end=end, body=body))


def is_installed(root: Path, *, begin: str, end: str, name: str = "pre-commit") -> bool:
    return has_block(read_hook(hook_path(root, name)), begin, end)
