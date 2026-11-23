#!/usr/bin/env python3
"""把结果文件四段契约门禁装进 `.git/hooks/pre-commit`（台账 N89）。

**为什么不直接手写 hook**：`.git/hooks` 不受版本控制，手写的东西换台机器就没了。
本脚本可重复执行（幂等），并且**不覆盖**已有 hook 内容——只维护自己那段带标记的块，
其余行（例如 memory 镜像检查）原样保留。

分块维护的实现在 `ai_collab/hook_block.py`（N90 抽出）：同一个 pre-commit 里可能有
多个安装器各自插块，`cat >` 式整文件覆盖会让「谁后装谁赢」，顺序依赖本身就是缺陷。

用法::

    python3 scripts/install_result_gate_hook.py          # 安装/更新
    python3 scripts/install_result_gate_hook.py --check  # 只检查是否已装（CI 用）

装完之后：暂存区里状态头为 `completed` 的 RESULT 文件若缺四段，`git commit` 会被拦下；
草稿（`in_progress`）不受影响。临时跳过用 `git commit --no-verify`（不推荐）。
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from ai_collab import hook_block  # noqa: E402

BEGIN_MARK = "# >>> result-gate (N89) >>>"
END_MARK = "# <<< result-gate (N89) <<<"
# `import ai_collab` 守卫：本门禁需要 ai_collab 包。在没有它的仓库（裸副本/子模块）里
# 静默跳过，而不是让 hook 永远 exit 1 把所有人堵死——门禁不该因环境缺失变成故障。
GATE_LINE = (
    'if python3 -c "import ai_collab" >/dev/null 2>&1; then\n'
    "  python3 -m ai_collab.result_gate --staged --quiet || exit 1\n"
    "fi"
)
BLOCK = hook_block.render_block(BEGIN_MARK, END_MARK, GATE_LINE)
SHEBANG = hook_block.SHEBANG

# 转出（既有测试与外部脚本从这个模块取名）
repo_root = hook_block.repo_root
hook_path = hook_block.hook_path


def render(existing: str) -> str:
    """把当前 hook 内容渲染成装好门禁的版本（纯函数，便于测试）。"""
    return hook_block.upsert_text(existing, begin=BEGIN_MARK, end=END_MARK, body=GATE_LINE)


def install(root: Path) -> tuple[Path, bool]:
    """写入 hook；返回 (路径, 是否有变化)。"""
    return hook_block.install(root, begin=BEGIN_MARK, end=END_MARK, body=GATE_LINE)


def is_installed(root: Path) -> bool:
    return hook_block.is_installed(root, begin=BEGIN_MARK, end=END_MARK)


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
