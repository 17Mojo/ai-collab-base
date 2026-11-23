#!/usr/bin/env python3
"""把结果文件四段契约门禁装进 `.git/hooks/pre-commit`（台账 N89）。

**为什么不直接手写 hook**：`.git/hooks` 不受版本控制，手写的东西换台机器就没了。
本脚本可重复执行（幂等），并且**不覆盖**已有 hook 内容——只维护自己那段带标记的块，
其余行（例如 memory 镜像检查）原样保留。

用法::

    python3 scripts/install_result_gate_hook.py          # 安装/更新
    python3 scripts/install_result_gate_hook.py --check  # 只检查是否已装（CI 用）

装完之后：暂存区里状态头为 `completed` 的 RESULT 文件若缺四段，`git commit` 会被拦下；
草稿（`in_progress`）不受影响。临时跳过用 `git commit --no-verify`（不推荐）。
"""

from __future__ import annotations

import argparse
import stat
import subprocess
import sys
from pathlib import Path

BEGIN_MARK = "# >>> result-gate (N89) >>>"
END_MARK = "# <<< result-gate (N89) <<<"
# `import ai_collab` 守卫：本门禁需要 ai_collab 包。在没有它的仓库（裸副本/子模块）里
# 静默跳过，而不是让 hook 永远 exit 1 把所有人堵死——门禁不该因环境缺失变成故障。
GATE_LINE = (
    'if python3 -c "import ai_collab" >/dev/null 2>&1; then\n'
    "  python3 -m ai_collab.result_gate --staged --quiet || exit 1\n"
    "fi"
)
BLOCK = f"{BEGIN_MARK}\n{GATE_LINE}\n{END_MARK}\n"
SHEBANG = "#!/usr/bin/env sh\n"


def repo_root(start: Path | None = None) -> Path:
    out = subprocess.run(
        ["git", "rev-parse", "--show-toplevel"],
        cwd=str(start or Path.cwd()),
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    return Path(out)


def hook_path(root: Path) -> Path:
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
    return git_dir / "hooks" / "pre-commit"


def _replace_block(text: str) -> str:
    start = text.index(BEGIN_MARK)
    end = text.index(END_MARK) + len(END_MARK)
    return text[:start] + BLOCK.rstrip("\n") + text[end:]


def _insert_block(text: str) -> str:
    lines = text.splitlines(keepends=True)
    # 插在最后一个 `exit 0` 之前：既能拦住失败，又不影响原有清理逻辑。
    for idx in range(len(lines) - 1, -1, -1):
        if lines[idx].strip() == "exit 0":
            head = "".join(lines[:idx])
            tail = "".join(lines[idx:])
            if head and not head.endswith("\n"):
                head += "\n"
            return f"{head}{BLOCK}{tail}"
    if text and not text.endswith("\n"):
        text += "\n"
    return f"{text}{BLOCK}"


def render(existing: str) -> str:
    """把当前 hook 内容渲染成装好门禁的版本（纯函数，便于测试）。"""
    if not existing:
        return f"{SHEBANG}\n{BLOCK}\nexit 0\n"
    if BEGIN_MARK in existing and END_MARK in existing:
        updated = _replace_block(existing)
    else:
        updated = _insert_block(existing)
    if not updated.startswith("#!"):
        updated = SHEBANG + updated
    if not updated.endswith("\n"):
        updated += "\n"
    return updated


def install(root: Path) -> tuple[Path, bool]:
    """写入 hook；返回 (路径, 是否有变化)。"""
    target = hook_path(root)
    target.parent.mkdir(parents=True, exist_ok=True)
    existing = target.read_text(encoding="utf-8") if target.exists() else ""
    updated = render(existing)
    changed = updated != existing
    if changed:
        target.write_text(updated, encoding="utf-8")
    mode = target.stat().st_mode
    target.chmod(mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    return target, changed


def is_installed(root: Path) -> bool:
    target = hook_path(root)
    return target.exists() and BEGIN_MARK in target.read_text(encoding="utf-8")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="安装结果文件四段契约 pre-commit 门禁（N89）")
    parser.add_argument("--check", action="store_true", help="只检查是否已安装")
    parser.add_argument("--workspace", default=None, help="工作区路径（默认当前目录）")
    args = parser.parse_args(argv)

    root = repo_root(Path(args.workspace).resolve() if args.workspace else None)
    if args.check:
        if is_installed(root):
            print(f"已安装: {hook_path(root)}")
            return 0
        print(f"未安装: {hook_path(root)}（运行 python3 scripts/install_result_gate_hook.py）")
        return 1

    target, changed = install(root)
    if changed:
        print(f"已写入: {target}")
        print("  拦截条件: 暂存区 RESULT 文件状态头为 completed 却缺四段（PROTOCOL §7.4）")
        print("  临时跳过: git commit --no-verify（不推荐，会绕过全部门禁）")
    else:
        print(f"已是最新: {target}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
