"""codex_integration 断言质量变异探针（可选工具，不进强制门禁）。

用途：在临时副本里把关键语义改坏，验证测试是否变红。
有效锚三条：
  1. 基线测试本来绿；
  2. 变异文本在源码中真实命中（不能漂移）；
  3. 变异后至少一条测试变红（=被杀死）。

存活的变异 = 断言盲区，如实报告并以非零退出码结束。

为什么是可选工具而不是门禁：
  - 变异靠文本锚，源码重构后需要同步更新锚；
  - 它验证的是「断言能否抓错」，不是功能测试，重复跑价值递减；
  - 真正改动断言或 codex_integration 语义时，手动跑一次即可。
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent

MUTANTS = [
    (
        "parse_progress: 完成判定翻转",
        'sum(1 for m in step_matches if m.lower() == "x")',
        'sum(1 for m in step_matches if m.lower() != "x")',
    ),
    (
        "parse_progress: 去掉去重排序",
        'return {\n            "done_steps": done_steps,\n            "total_steps": total_steps,\n            "goal": goal,\n            "scope_files": unique_scope,\n        }',
        'return {\n            "done_steps": done_steps,\n            "total_steps": total_steps,\n            "goal": goal,\n            "scope_files": scope_files,\n        }',
    ),
    (
        "_progress_to_status: >= 改成 >",
        "if total_steps > 0 and done_steps >= total_steps:",
        "if total_steps > 0 and done_steps > total_steps:",
    ),
    ("_terminate_process_safely: 跳过 SIGTERM", "proc.terminate()", "proc.kill()"),
    (
        "resolve_executor: 命中判定翻转",
        "if path:\n            return name, path",
        "if not path:\n            return name, path",
    ),
    (
        "_build_executor_cmd: plan/acceptEdits 互换",
        '"plan" if readonly else "acceptEdits"',
        '"acceptEdits" if readonly else "plan"',
    ),
    (
        "run_codex: 吞掉非零退出码",
        'exit_reason = f"error(code={return_code})"',
        'exit_reason = "done"',
    ),
    (
        "run_codex: hard_timeout 原因改写",
        'exit_reason = f"hard_timeout({max_timeout}s)"',
        'exit_reason = "done"',
    ),
    ("_resolve_sandbox: readonly 不生效", 'return "read-only"', 'return "workspace-write"'),
    (
        "_read_runtime: 损坏 JSON 污染",
        "except json.JSONDecodeError:\n                return {}",
        'except json.JSONDecodeError:\n                return {"corrupt": True}',
    ),
    ("_ensure_gitignore_entries: 破坏幂等", "if item not in content:", "if True:"),
    (
        "_normalize_settings: 静默吞掉非法 hooks",
        'issues.append("hooks 不是对象，已重置为空。")',
        "pass",
    ),
    (
        "_detect_our_hooks: 检测失效",
        "if self._entry_is_our_hook(entry):\n                    status[event] = True",
        "if self._entry_is_our_hook(entry):\n                    status[event] = False",
    ),
    (
        "_entry_is_our_hook: 非 dict 也放行",
        "if not isinstance(entry, dict):\n            return False",
        "if not isinstance(entry, dict):\n            return True",
    ),
]


def _tail(text: str) -> str:
    return text[-600:]


def run_tests(tmp_path: Path, env: dict[str, str]) -> tuple[int, str]:
    result = subprocess.run(
        [
            sys.executable,
            "-m",
            "pytest",
            "tests/unit/test_codex_integration.py",
            "-q",
            "--no-header",
            "-p",
            "no:warnings",
        ],
        cwd=tmp_path,
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
    )
    return result.returncode, _tail(result.stdout + result.stderr)


def main() -> int:
    test_file = REPO_ROOT / "tests" / "unit" / "test_codex_integration.py"
    if not test_file.exists():
        print(f"测试文件不存在: {test_file}", file=sys.stderr)
        return 2

    env = dict(os.environ)
    env["PYTHONPATH"] = "."

    with tempfile.TemporaryDirectory(prefix="codex-mut-") as tmp:
        tmp_path = Path(tmp)
        shutil.copytree(REPO_ROOT / "ai_collab", tmp_path / "ai_collab")
        test_copy = tmp_path / "tests" / "unit" / test_file.name
        test_copy.parent.mkdir(parents=True)
        shutil.copy2(test_file, test_copy)

        source = tmp_path / "ai_collab" / "codex_integration.py"
        original = source.read_text(encoding="utf-8")

        rc, tail = run_tests(tmp_path, env)
        if rc != 0:
            print(f"基线测试未通过，拒绝继续变异：\n{tail}", file=sys.stderr)
            return 2

        results: list[tuple[str, str, str]] = []
        for name, old, new in MUTANTS:
            if old not in original:
                results.append((name, "NO-ANCHOR", "变异文本未命中源码（锚漂移）"))
                continue
            mutated = original.replace(old, new, 1)
            try:
                source.write_text(mutated, encoding="utf-8")
                rc, tail = run_tests(tmp_path, env)
            finally:
                source.write_text(original, encoding="utf-8")
            verdict = "KILLED" if rc != 0 else "SURVIVED"
            results.append((name, verdict, tail if verdict == "SURVIVED" else ""))

    print("=== MUTATION RESULTS ===")
    killed = sum(1 for _, verdict, _ in results if verdict == "KILLED")
    for name, verdict, tail in results:
        print(f"[{verdict:9}] {name}")
        if verdict == "SURVIVED":
            print(f"    tail: {tail[-200:]!r}")
    print(f"\nKILLED {killed}/{len(results)}")
    return 0 if killed == len(results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
