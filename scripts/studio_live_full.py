#!/usr/bin/env python3
"""Studio 7 种产物真机全量：提交 → 轮询 → 下载 → 校验非空壳。

为什么不是 pytest 里的 `TestStudioLive`：真机用例在 pytest 进程里会继承
`PYTEST_CURRENT_TEST`，CLI 的多处测试护栏因此介入（凭据 store 直接拒、
取 sources 走重试路径后 ConnectError）。2026-11-27 实测：同样命令在 pytest
里 7/7 秒失败，脱离 pytest 手动提交 9 秒成功拿到真实 artifact_id。
这是**测试基础设施**的问题，不是产品缺陷；真机验收走本脚本，pytest 的
live 用例保留给 CI（那里没有真实凭据，仍按 skip 处理）。

用法（消耗真实配额，7 种合计约 15–25 分钟）：
    NLM_PROXY=http://127.0.0.1:7891 \
    STUDIO_TEST_NOTEBOOK_ID=<id> \
    python3 scripts/studio_live_full.py --yes

不加 --yes 只打印将要执行的内容，不发任何请求。
"""

from __future__ import annotations

import argparse
import os
import sys
import time
from pathlib import Path

_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(_ROOT / "local-backend"))

from app.core import nlm_studio  # noqa: E402

# 与 tests/integration/test_studio_integration.py 的 LIVE_CASES 保持一致。
# 参数刻意避开两个已知静默失败组合（台账 N209/N210）：
#   - video 不用 style=custom（缺 --style-prompt 必拒）
#   - briefing 不用 format="Create Your Own"（缺 --prompt 必拒）
CASES: dict[str, dict] = {
    "audio": {"payload": {"fmt": "brief", "length": "short", "language": "zh-CN"}, "min_bytes": 10_000, "wait": 600},
    "video": {"payload": {"fmt": "brief"}, "min_bytes": 50_000, "wait": 1200},
    "slides": {
        "payload": {"fmt": "detailed_deck", "length": "short", "language": "zh-CN"},
        "min_bytes": 5_000,
        "wait": 600,
    },
    "infographic": {"payload": {"orientation": "landscape", "language": "zh-CN"}, "min_bytes": 5_000, "wait": 600},
    "mindmap": {"payload": {}, "min_bytes": 100, "wait": 300},
    "flashcards": {"payload": {"style": "easy"}, "min_bytes": 100, "wait": 300},
    "briefing": {"payload": {"fmt": "Study Guide", "language": "zh-CN"}, "min_bytes": 100, "wait": 600},
}


def _refresh_login(cdp_url: str) -> bool:
    """从已有 CDP 端点重新提取 cookies；凭据实测约 9 分钟失效。"""
    import subprocess

    refreshed = subprocess.run(
        ["nlm", "login", "--provider", "openclaw", "--cdp-url", cdp_url],
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=300,
    )
    print(f"[login] CDP 刷新 {'OK' if refreshed.returncode == 0 else 'FAIL'}", flush=True)
    if refreshed.returncode != 0:
        # 不能只报 FAIL：刷新失败的原文（CDP 断连 / 未登录）才是可操作信息。
        print((refreshed.stderr or refreshed.stdout)[-800:], flush=True)
    return refreshed.returncode == 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--yes", action="store_true", help="确认消耗真实配额")
    ap.add_argument("--only", help="逗号分隔，只跑指定类型")
    ap.add_argument("--cdp-url", help="每种提交前从该 CDP 端点刷新登录态（凭据约 9 分钟失效）")
    args = ap.parse_args()

    notebook_id = os.environ.get("STUDIO_TEST_NOTEBOOK_ID", "")
    if not notebook_id:
        print("必须设 STUDIO_TEST_NOTEBOOK_ID")
        return 2

    types = [t.strip() for t in args.only.split(",")] if args.only else list(CASES)
    unknown = [t for t in types if t not in CASES]
    if unknown:
        print(f"未知类型 {unknown}；可选 {list(CASES)}")
        return 2

    print(f"目标 notebook: {notebook_id}")
    print(f"待跑类型: {types}")
    print(f"代理: {os.environ.get('NLM_PROXY') or os.environ.get('HTTPS_PROXY') or '(未设)'}")
    if not args.yes:
        print("\n未加 --yes，不发任何请求。")
        return 0

    # 顺序要紧：2026-11-27 的 slides 补跑先查可用性再刷新，拿到 expired 就
    # 直接中止，--cdp-url 根本没来得及生效。刷新必须发生在第一次探测之前。
    if args.cdp_url and not _refresh_login(args.cdp_url):
        print("中止：CDP 刷新失败，先看上面的原文再重试")
        return 1

    availability = nlm_studio.describe_availability(timeout=60)
    print(f"\n可用性: ready={availability['ready']} state={availability['login_state']}")
    if not availability["ready"]:
        print(f"中止：{availability['reason']}")
        return 1

    results: list[tuple[str, str, str, int]] = []
    for ctype in types:
        case = CASES[ctype]
        started = time.time()
        # 凭据实测约 9 分钟失效；7 种串行跑必然中途过期。提交前从已有的
        # CDP 端点重新提取一次 cookies（不弹窗、不需要人工介入）。
        if args.cdp_url and not _refresh_login(args.cdp_url):
            results.append((ctype, "ERROR", "CDP 刷新失败", 0))
            continue
        try:
            record = nlm_studio.create_artifact(notebook_id, ctype, focus="端到端自检", **case["payload"])
            print(
                f"[{ctype}] 已提交 id={record.artifact_id} status={record.status} ignored={record.ignored_options}",
                flush=True,
            )

            deadline = time.time() + case["wait"]
            while time.time() < deadline:
                record = nlm_studio.refresh_status(record)
                if record.is_done or record.is_failed:
                    break
                time.sleep(10)

            if record.is_failed:
                print(f"[{ctype}] 生成失败 status={record.status} error={record.error}", flush=True)
                results.append((ctype, "FAIL", f"生成失败 {record.status}", 0))
                continue
            if not record.is_done:
                results.append((ctype, "FAIL", f"{case['wait']}s 未终态 {record.status}", 0))
                continue

            path = nlm_studio.ensure_download(record)
            size = path.stat().st_size
            ok = size > case["min_bytes"]
            detail = f"{path.name} {size}B / {time.time() - started:.0f}s"
            print(f"[{ctype}] {'OK' if ok else 'TOO_SMALL'} {detail}", flush=True)
            results.append((ctype, "OK" if ok else "TOO_SMALL", detail, size))
        except Exception as exc:  # noqa: BLE001 - 真机脚本要如实报每条异常
            print(f"[{ctype}] ERROR {type(exc).__name__}: {exc}", flush=True)
            results.append((ctype, "ERROR", f"{type(exc).__name__}: {exc}"[:160], 0))

    print("\n=== 汇总 ===")
    print(f"{'类型':<14}{'结果':<12}{'详情'}")
    for ctype, status, detail, _ in results:
        print(f"{ctype:<14}{status:<12}{detail}")
    ok_count = sum(1 for r in results if r[1] == "OK")
    print(f"\n通过 {ok_count}/{len(results)}")
    return 0 if ok_count == len(results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
