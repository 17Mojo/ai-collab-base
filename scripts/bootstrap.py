#!/usr/bin/env python3
"""新环境一键初始化（台账 N90）。

## 为什么要一条命令

新克隆的仓库有 5 件「不装就出事、但要翻文档才知道」的事：

1. Python 版本够不够（`pyproject.toml` 要求 >= 3.10）
2. 依赖装没装（缺 fastapi/pytest 时全量测试直接 collect error）
3. `pre-commit` 里的 memory 镜像检查
4. `pre-commit` 里的结果文件契约门禁（N89）
5. `memory/` 镜像与 CodeArts 记忆源是否一致

3 和 4 都在 `.git/hooks/` 里——**不进版本库**，所以每台机器都得手动装一次。
以前的做法是「记得跑这两个脚本」，于是有人装、有人没装、有人只装了一个。

本脚本把这些收成一条命令，并且**幂等**：已经装好的不会重装，重复执行结果字节级稳定。

## 用法

    python3 scripts/bootstrap.py                  # 安装/修复（推荐）
    python3 scripts/bootstrap.py --check          # 只检查，不改文件（CI / 新机自检）
    python3 scripts/bootstrap.py --with-deps      # 顺带 pip install -r requirements.txt
    python3 scripts/bootstrap.py --with-extension # 顺带构建 Chrome 扩展
    make bootstrap                                # 等价于第一条

## 状态口径

`OK` 已满足 / `FIXED` 本次修好 / `SKIP` 不适用（缺源目录、未要可选步骤）/
`WARN` 有偏差但不阻断（memory 镜像过期）/ `FAIL` 必须处理。

`FAIL` 才让退出码非零。`SKIP` 不是失败——新机器上没有 CodeArts 记忆源目录是正常的，
把它判失败会让「bootstrap 成功」变成靠运气。
"""

from __future__ import annotations

import argparse
import importlib.util
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
SCRIPTS = REPO_ROOT / "scripts"

REQUIRED_PYTHON = (3, 10)

# 只查「缺了就一定跑不起来」的包。列太全反而变成维护负担。
CORE_IMPORTS = ("fastapi", "pydantic", "pydantic_settings", "sqlalchemy", "yaml", "requests", "pytest")

OK, FIXED, SKIP, WARN, FAIL = "OK", "FIXED", "SKIP", "WARN", "FAIL"


@dataclass
class Step:
    name: str
    status: str
    detail: str


def _run(cmd: list[str], *, cwd: Path | None = None, timeout: int = 600) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, cwd=str(cwd or REPO_ROOT), capture_output=True, text=True, timeout=timeout)


# ── 各步骤 ────────────────────────────────────────────────────────────


def step_python() -> Step:
    major, minor = sys.version_info[:2]
    want = ".".join(map(str, REQUIRED_PYTHON))
    got = f"{major}.{minor}.{sys.version_info[2]}"
    if (major, minor) >= REQUIRED_PYTHON:
        return Step("python", OK, f"{got}（要求 >= {want}）")
    return Step("python", FAIL, f"{got} 低于要求 {want}；换 Python 后重跑")


def step_deps(*, install: bool) -> Step:
    missing = [name for name in CORE_IMPORTS if importlib.util.find_spec(name) is None]
    if not missing:
        return Step("deps", OK, f"{len(CORE_IMPORTS)} 个核心包就绪")
    if not install:
        return Step(
            "deps",
            FAIL,
            f"缺 {', '.join(missing)}；跑 `make bootstrap WITH_DEPS=1` 或 `pip install -r requirements.txt`",
        )
    proc = _run([sys.executable, "-m", "pip", "install", "-r", "requirements.txt"])
    if proc.returncode != 0:
        tail = (proc.stderr or proc.stdout).strip().splitlines()[-3:]
        return Step("deps", FAIL, "pip install 失败：" + " / ".join(tail))
    still = [name for name in missing if importlib.util.find_spec(name) is None]
    if still:
        return Step("deps", FAIL, f"装完仍缺 {', '.join(still)}（可能需要重启解释器）")
    return Step("deps", FIXED, f"已装 {len(missing)} 个：{', '.join(missing)}")


def step_hooks(root: Path, *, check_only: bool) -> list[Step]:
    """装/验 pre-commit 里的两个块。返回每块一条，便于定位是哪块缺。"""
    if str(SCRIPTS) not in sys.path:
        sys.path.insert(0, str(SCRIPTS))
    import install_memory_sync_hook as mem  # noqa: PLC0415
    import install_result_gate_hook as gate  # noqa: PLC0415

    from ai_collab import hook_block  # noqa: PLC0415

    specs = (
        ("hook:memory-sync", mem.BEGIN_MARK, mem.END_MARK, mem.install, mem.is_installed),
        ("hook:result-gate", gate.BEGIN_MARK, gate.END_MARK, gate.install, gate.is_installed),
    )
    steps: list[Step] = []
    for name, begin, end, do_install, do_check in specs:
        if do_check(root) and hook_block.is_installed(root, begin=begin, end=end):
            steps.append(Step(name, OK, "已装"))
            continue
        if check_only:
            steps.append(Step(name, FAIL, f"未装；跑 `make bootstrap`（{hook_block.hook_path(root)}）"))
            continue
        target, changed = do_install(root)
        steps.append(Step(name, FIXED if changed else OK, f"已写入 {target}" if changed else f"已是最新 {target}"))

    # 装完做一次真检查：shell 语法 + 执行位。只做 `sh -n`，不真跑（避免被暂存区内容左右结论）。
    path = hook_block.hook_path(root)
    if path.exists():
        syntax = _run(["sh", "-n", str(path)])
        if syntax.returncode != 0:
            steps.append(Step("hook:syntax", FAIL, (syntax.stderr or "").strip() or "shell 语法检查失败"))
        elif not path.stat().st_mode & 0o111:
            steps.append(Step("hook:syntax", FAIL, f"{path} 缺执行位"))
        else:
            steps.append(Step("hook:syntax", OK, "语法通过、可执行"))
    return steps


def step_memory(root: Path, *, check_only: bool) -> Step:
    script = root / "scripts" / "sync_agent_memory.py"
    if not script.exists():
        return Step("memory", SKIP, "仓库里没有 sync_agent_memory.py")
    probe = _run([sys.executable, str(script), "--check", "--quiet"])
    blob = f"{probe.stdout}\n{probe.stderr}"
    if "not found" in blob:
        return Step("memory", SKIP, "本机没有 CodeArts 记忆源目录（新环境正常现象）")
    if probe.returncode == 0:
        return Step("memory", OK, "镜像一致")
    if check_only:
        return Step("memory", WARN, "镜像过期；跑 `make bootstrap` 同步")
    sync = _run([sys.executable, str(script), "--quiet"])
    if sync.returncode != 0:
        return Step("memory", FAIL, (sync.stderr or sync.stdout).strip()[:200] or "同步失败")
    recheck = _run([sys.executable, str(script), "--check", "--quiet"])
    if recheck.returncode == 0:
        return Step("memory", FIXED, "已同步镜像")
    return Step("memory", WARN, "同步后仍不一致，需人工看 sync_agent_memory.py 输出")


def step_extension(root: Path, *, build: bool) -> Step:
    ext = root / "chrome-extension"
    if not ext.exists():
        return Step("extension", SKIP, "没有 chrome-extension/ 目录")
    dist = ext / "dist"
    if not build:
        if dist.exists():
            return Step("extension", OK, "dist/ 已存在（未重建）")
        return Step("extension", SKIP, "未构建；要跑真机测试时用 `make bootstrap WITH_EXTENSION=1`")
    if not (ext / "package.json").exists():
        return Step("extension", FAIL, "缺 package.json")
    proc = _run(["sh", "-c", "npm install && npm run build"], cwd=ext)
    if proc.returncode != 0:
        tail = (proc.stderr or proc.stdout).strip().splitlines()[-3:]
        return Step("extension", FAIL, "构建失败：" + " / ".join(tail))
    return Step("extension", FIXED, "npm install + build 完成（dist/）")


# ── 汇总输出 ──────────────────────────────────────────────────────────


def render_report(steps: list[Step]) -> str:
    width = max(len(s.name) for s in steps) if steps else 0
    lines = [f"  [{s.status:<5}] {s.name:<{width}}  {s.detail}" for s in steps]
    fails = [s for s in steps if s.status == FAIL]
    warns = [s for s in steps if s.status == WARN]
    fixed = [s for s in steps if s.status == FIXED]
    skipped = [s for s in steps if s.status == SKIP]

    lines.append("")
    if fails:
        lines.append(f"未通过：{len(fails)} 项需处理 —— " + "、".join(s.name for s in fails))
    else:
        lines.append("bootstrap 完成" + (f"（{len(fixed)} 项本次修复）" if fixed else ""))
    # 跳过项**两种情况下都列**：失败时更需要知道「哪些没查」，否则会误以为查过了
    if skipped:
        lines.append("跳过：" + "、".join(s.name for s in skipped))
    if warns:
        lines.append("注意：" + "、".join(f"{s.name}（{s.detail}）" for s in warns))
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="新环境一键初始化：hook + memory 镜像（N90）")
    parser.add_argument("--check", action="store_true", help="只检查，不改任何文件")
    parser.add_argument("--with-deps", action="store_true", help="缺依赖时顺带 pip install")
    parser.add_argument("--with-extension", action="store_true", help="顺带构建 Chrome 扩展")
    parser.add_argument("--workspace", default=None, help="目标仓库（默认本脚本所在仓库）")
    args = parser.parse_args(argv)

    root = Path(args.workspace).resolve() if args.workspace else REPO_ROOT
    if not (root / ".git").exists():
        print(f"不是 git 仓库：{root}（hook 无处可装）", file=sys.stderr)
        return 2

    steps: list[Step] = [step_python()]
    # Python 版本不达标时后面的步骤没有意义，直接给结论
    if steps[0].status == FAIL:
        print(render_report(steps))
        return 1

    steps.append(step_deps(install=args.with_deps and not args.check))
    steps.extend(step_hooks(root, check_only=args.check))
    steps.append(step_memory(root, check_only=args.check))
    steps.append(step_extension(root, build=args.with_extension and not args.check))

    print(render_report(steps))
    return 1 if any(s.status == FAIL for s in steps) else 0


if __name__ == "__main__":
    sys.exit(main())
