"""性能基线用例的隔离装置：基线必须与「运行者的机器历史」解耦。

2026-10-24 实测根因（复核发现 #2 的真实成因，与「阈值抖动」无关）：
`test_state_update_performance` 测的 `update_task_status` 会经由
`StateManager._sync_to_global()` **重写全局状态文件**
`~/.vscode/ai-collab/collaboration_state.json`。该文件按 `workspace_path`
逐条累加、从不回收——开发机上已累积 1581 条，其中 1578 条是 pytest 临时目录
路径（测试自身泄漏的产物），只有 3 条是真实工作区，体积 5.4MB。

于是「单次状态更新」每次都要把这份 5.4MB 重新序列化一遍：真实 HOME 下
40 次采样有 36 次越过 0.1s 阈值，而隔离环境下同一用例只要 0.0011s——75 倍差距。
换句话说，这条基线过去测的是**开发机的历史垃圾清理成本**，不是产品自身开销。

因此这里把 `HOME` / `USERPROFILE` 指向临时目录：全局状态文件随之落到临时目录
（`os.path.expanduser` 跟随 `HOME`），基线才测产品本身。子进程（`python3 -m
ai_collab.cli`）继承同一环境，隔离对它们同样成立。

**边界**：本装置只隔离**测量环境**。全局状态文件无上限增长、死条目从不回收
本身是产品的独立缺陷，另行跟踪，不在性能基线的修复范围内。
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest


# --------------------------------------------------------------------------
# 第二层环境前提：写类文件操作可能被沙箱 shim 改写成「宿主 RPC」（2026-11-26）
# --------------------------------------------------------------------------
# 上面的 `isolated_home` 解决的是「全局状态文件累积到 5.4MB」这一层。修掉之后
# `test_state_update_performance` 仍然稳定超阈 2.5 倍（0.253s / 0.257s / 0.254s，
# 三次波动 ±2%，不是负载噪声）。cProfile 定位到真正开销：
#
#     20215 次 `socket.recv` + 1 次 `select.poll`，累计 130ms，
#     全部在 sandbox-center-runtime-kit/shim/sitecustomize.py:444 `_broker_readline`
#
# 也就是说：单次状态更新 174ms 里约 130ms 是**到宿主的 IPC 往返**，产品逻辑本身
# 只占几十毫秒。shim 把 `mkdir` / `rename` / `copy` / `link` / `chmod` / `delete` /
# `touch` 这些写类操作逐个转成宿主 RPC（`_broker_request_host_operation`），而一次
# 状态更新（原子写 = 临时文件 + rename，再加 `_sync_to_global()`）正好撞上好几次。
#
# 决定性 A/B（同一工作树、同一命令、紧邻执行）：
#   带 shim   2 failed / 5 passed / 11.88s
#   去 shim   7 passed            /  0.38s
#
# 所以这不是性能退化。但「阈值在 shim 下不可达」这个前提过去没写下来，代价是
# 2026-10-24 那次 0.101s vs 0.1s 被读成「环境性计时抖动」，随后干脆把
# `tests/perf/` 移出 CI —— 一条真判据因为前提不清而整体失效。
#
# 处置：把前提显式化，**不放宽阈值**（放宽是把尺子改短去迁就环境）。shim 激活时
# 那两条「绝对延迟」用例 skip 并说明原因与复跑方法；没检测到 shim 就照常跑，
# 红了也是真信号 —— 宁可红，不要假绿。
def _sandbox_broker_shim() -> str | None:
    """检测「写类文件操作被改写成宿主 RPC」的 shim，命中返回其路径/条目。"""
    module = sys.modules.get("sitecustomize")
    path = getattr(module, "__file__", "") or ""
    if "sandbox-center-runtime-kit" in path:
        return path
    for entry in (os.environ.get("PYTHONPATH") or "").split(os.pathsep):
        if "sandbox-center-runtime-kit" in entry:
            return entry
    return None


@pytest.fixture(scope="session")
def sandbox_broker() -> str | None:
    """命中即「本次测量的 I/O 实现不是裸文件系统」，绝对延迟阈值不适用。"""
    return _sandbox_broker_shim()


@pytest.fixture(autouse=True)
def isolated_home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """把 HOME / USERPROFILE 指向临时目录，隔离全局状态文件。

    `os.path.expanduser` 在 POSIX 上跟随 `HOME`、在 Windows 上跟随
    `USERPROFILE`，两者都要设——CI runner 是 Ubuntu、开发机是 macOS，
    但同一份用例在两端跑，漏掉一个就会在另一端失效。
    """
    fake_home = tmp_path / "fake-home"
    fake_home.mkdir(exist_ok=True)
    monkeypatch.setenv("HOME", str(fake_home))
    monkeypatch.setenv("USERPROFILE", str(fake_home))
    return fake_home
