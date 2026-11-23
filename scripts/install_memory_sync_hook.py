#!/usr/bin/env python3
"""把 memory 镜像检查装进 `.git/hooks/pre-commit`（台账 N90）。

## 与旧版（`install_memory_sync_hooks.sh`）的区别

旧版用 `cat > .git/hooks/pre-commit` 写整份文件——**整文件覆盖**。如果之后才装
result-gate 门禁（N89），或者反过来，后装的那次会把先装的块抹掉，且不报错。
现在改成**标记块**：只维护 `# >>> memory-sync (N90) >>>` 到 `# <<< ... <<<` 之间
的内容，别人的块原样保留。安装顺序无关、重复执行无害。

旧 `.sh` 路径保留为 shim（历史文档里引用过），行为等价。

## 语义没变：这块**不阻断提交**

`--check` 失败只是 `echo` 一行警告，不 `exit 1`。memory 镜像过期是常态
（CodeArts 那边会写新记忆），阻断提交会把人逼向 `--no-verify`，
连累真正该阻断的门禁。要近实时同步用 cron，不靠 hook 卡人。

用法::

    python3 scripts/install_memory_sync_hook.py           # 安装/更新
    python3 scripts/install_memory_sync_hook.py --check   # 只检查是否已装
    python3 scripts/install_memory_sync_hook.py --print-cron  # 打印 cron 行
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT))

from ai_collab import hook_block  # noqa: E402

BEGIN_MARK = "# >>> memory-sync (N90) >>>"
END_MARK = "# <<< memory-sync (N90) <<<"
MEMORY_LINE = (
    "if [ -f scripts/sync_agent_memory.py ]; then\n"
    "  python3 scripts/sync_agent_memory.py --check --quiet || \\\n"
    '    echo "[memory-sync] memory/ mirror stale; run: python3 scripts/sync_agent_memory.py"\n'
    "fi"
)

repo_root = hook_block.repo_root
hook_path = hook_block.hook_path


def _drop_legacy_body(text: str) -> str:
    """清掉旧版（`cat >` 时代）留下的**无标记**同名检查，避免同一件事跑两遍。

    只在文件里还没有本块标记时才调用：有标记说明已经是新版布局，块体里的
    同名行是正常工作内容，不能删。
    """
    idx = text.find(MEMORY_LINE)
    if idx == -1:
        return text
    end = idx + len(MEMORY_LINE)
    if text[end : end + 1] == "\n":
        end += 1
    # 前后都是换行 ⇒ 删除后会留下双空行，多吞一个
    if text[idx - 1 : idx] == "\n" and text[end : end + 1] == "\n":
        end += 1
    return text[:idx] + text[end:]


def render(existing: str) -> str:
    text = existing
    if BEGIN_MARK not in text:
        text = _drop_legacy_body(text)
    return hook_block.upsert_text(text, begin=BEGIN_MARK, end=END_MARK, body=MEMORY_LINE)


def install(root: Path) -> tuple[Path, bool]:
    """走 `render()` 而不是直接 upsert，才能带上旧布局迁移。"""
    target = hook_block.hook_path(root)
    return target, hook_block.write_hook(target, render(hook_block.read_hook(target)))


def is_installed(root: Path) -> bool:
    return hook_block.is_installed(root, begin=BEGIN_MARK, end=END_MARK)


def cron_line(root: Path) -> str:
    return f"*/5 * * * * cd {root} && python3 scripts/sync_agent_memory.py --quiet"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="安装 memory 镜像检查 pre-commit 块（N90）")
    parser.add_argument("--check", action="store_true", help="只检查是否已安装")
    parser.add_argument("--print-cron", action="store_true", help="只打印 cron 行")
    parser.add_argument("--workspace", default=None, help="工作区路径（默认当前目录）")
    args = parser.parse_args(argv)

    root = repo_root(Path(args.workspace).resolve() if args.workspace else None)
    if args.print_cron:
        print(cron_line(root))
        return 0
    if args.check:
        if is_installed(root):
            print(f"已安装: {hook_path(root)}")
            return 0
        print(f"未安装: {hook_path(root)}（运行 python3 scripts/install_memory_sync_hook.py）")
        return 1

    target, changed = install(root)
    print(f"{'已写入' if changed else '已是最新'}: {target}")
    print("  语义: 只警告不阻断（镜像过期不该卡住提交）")
    print(f"  近实时同步 cron: {cron_line(root)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
