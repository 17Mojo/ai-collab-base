"""提交前结果文件门禁（台账 N89）。

**为什么放在 pre-commit 而不是只放 stage-* 命令**：`stage-safe` / `stage-docs` 只是
「方便地暂存」，绕开它直接用 `git add` 一样能把缺段的 RESULT 送进仓库。而 pre-commit
是所有提交路径的必经关卡——它才是真正的「提交前」。

**为什么只拦自称 completed 的文件**：四段契约（PROTOCOL §7.4）约束的是「交付声明」。
写作过程中的草稿本来就是不完整的，拦草稿只会逼人写占位段、把门禁变成形式主义。
判据取文件里的状态头：能解析成 `completed` 才检查章节；`in_progress` / 无状态头一律放行。

**失败时的输出**沿用 `result_file_contract.describe_missing()`，与写入门禁、回执门禁
同一套文案（N88）——同一个文件不该在三处看到三种说法。
"""

from __future__ import annotations

import argparse
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

from .result_consistency_audit import normalize_task_status, parse_result_header_status
from .result_file_contract import describe_missing, missing_sections

# 只有这些目录下的 Markdown 视为交付结果文件；别把普通文档也拦了。
DEFAULT_PREFIXES: tuple[str, ...] = ("collaboration/results/",)
RESULT_FILE_SUFFIX = ".md"


@dataclass(frozen=True)
class Violation:
    """一个「自称完成却不合规」的结果文件。"""

    path: str
    header_status: str
    missing: tuple[str, ...]
    hint: str


def list_staged_result_files(
    workspace: Path, *, prefixes: tuple[str, ...] = DEFAULT_PREFIXES
) -> list[str]:
    """返回暂存区里新增/修改的结果文件（相对路径，已排序）。"""
    try:
        out = subprocess.run(
            ["git", "diff", "--cached", "--name-only", "--diff-filter=ACM"],
            cwd=str(workspace),
            capture_output=True,
            text=True,
            check=True,
        ).stdout
    except (OSError, subprocess.CalledProcessError):
        return []

    files: list[str] = []
    for line in out.splitlines():
        rel = line.strip()
        if not rel.endswith(RESULT_FILE_SUFFIX):
            continue
        if not any(rel.startswith(prefix) for prefix in prefixes):
            continue
        files.append(rel)
    return sorted(files)


def check_files(
    workspace: Path, files: list[str] | tuple[str, ...], *, only_completed: bool = True
) -> list[Violation]:
    """逐个检查；只对「状态头解析为 completed」的文件要求四段齐备。"""
    violations: list[Violation] = []
    for rel in files:
        path = workspace / rel
        if not path.exists():
            continue
        try:
            text = path.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue

        header = parse_result_header_status(text)
        if only_completed and normalize_task_status(header) != "completed":
            continue

        missing = missing_sections(text)
        if missing:
            violations.append(
                Violation(
                    path=rel,
                    header_status=header or "<无状态头>",
                    missing=tuple(missing),
                    hint=describe_missing(text),
                )
            )
    return violations


def check_staged(
    workspace: Path, *, only_completed: bool = True, prefixes: tuple[str, ...] = DEFAULT_PREFIXES
) -> list[Violation]:
    return check_files(workspace, list_staged_result_files(workspace, prefixes=prefixes), only_completed=only_completed)


def format_report(violations: list[Violation], *, total_checked: int = 0) -> str:
    """组装人可读报告。合规时返回空串（调用方决定要不要静默）。"""
    if not violations:
        return ""
    lines = [
        f"结果文件四段契约未通过（{len(violations)} 个文件，PROTOCOL §7.4）：",
    ]
    for item in violations:
        lines.append(f"  ✗ {item.path}")
        lines.append(f"    状态头: {item.header_status}；缺段: {', '.join(item.missing)}")
        lines.append(f"    {item.hint}")
    lines.append("  修法: 补上 `## 执行命令` / `## 验证结果` / `## 风险` / `## 回滚`（风险+回滚可合并）")
    lines.append("  预检: python3 -m ai_collab.cli tasks check-result --file <path>")
    lines.append("  只拦「状态头 completed」的文件；草稿（in_progress）不会被拦。")
    if total_checked:
        lines.append(f"  （本批共检查 {total_checked} 个结果文件）")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python3 -m ai_collab.result_gate",
        description="提交前结果文件四段契约门禁（PROTOCOL §7.4）",
    )
    parser.add_argument("--staged", action="store_true", help="检查暂存区（pre-commit 用，默认）")
    parser.add_argument("--file", action="append", default=[], help="检查指定文件，可重复")
    parser.add_argument(
        "--include-drafts",
        action="store_true",
        help="连草稿一起检查（默认只查状态头为 completed 的文件）",
    )
    parser.add_argument("--workspace", default=None, help="工作区路径（默认当前目录）")
    parser.add_argument("--quiet", action="store_true", help="通过时不输出任何内容")
    args = parser.parse_args(argv)

    workspace = Path(args.workspace or ".").resolve()
    if args.file:
        targets = [str(Path(item)) for item in args.file]
    else:
        targets = list_staged_result_files(workspace)

    violations = check_files(workspace, targets, only_completed=not args.include_drafts)
    if not violations:
        if not args.quiet:
            print(f"结果文件契约: {len(targets)} 个文件通过（PROTOCOL §7.4）")
        return 0

    report = format_report(violations, total_checked=len(targets))
    print(report, file=sys.stderr)
    return 1


if __name__ == "__main__":  # pragma: no cover - 由 hook / CLI 调用
    raise SystemExit(main())
