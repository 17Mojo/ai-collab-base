"""
高级能力状态 API（Phase3：范例三 / 范例五）

## 为什么这两个端点必须存在

Phase3 原本想让 settings 页直接显示「协作状态」「Hook 状态」，但浏览器跑不了
CLI，前端拿不到真值就只能编 —— 而编出来的绿灯比没有卡片更坏：没有卡片你会
去查，有绿灯你不会查（台账 N219）。

所以形态是：**后端执行本机检查，前端只读**。三条硬约束来自 N219：

1. 仅监听 `127.0.0.1`（由启动参数保证，见 README 的 uvicorn 命令）；
2. **超时 ≤3s**，超时即 `unknown`，不许无限等；
3. 取数失败返回 `unknown` **而不是默认值/假值** —— 卡片据此显示「未知」，
   绝不允许在不确定时显示绿。

## 为什么复用 service 层，而不是解析 CLI 文本

`orchestration status` 与 `codex hooks --action status` 打的都是下面这些
service 函数（`OrchestrationConfig` / `CodexIntegration`）。直接调同一份代码，
**字段一致性由构造保证**，不靠正则解析中文 + emoji 的文本输出 ——
那种解析一改文案就静默失配。

响应里的 `source` 字段写明实际调用路径，供前端标注「数据来自哪」，
也供断言核对「卡片确实来自这里」。
"""

from __future__ import annotations

import os
import sys
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeout
from pathlib import Path

# Add repo root to sys.path for ai_collab imports（与 soul.py 同一套做法）
project_root = Path(__file__).resolve().parent.parent.parent.parent
if str(project_root) not in sys.path:
    sys.path.insert(0, str(project_root))

from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel

router = APIRouter(prefix="/api", tags=["Advanced"])

#: 取数超时。N219 的硬约束是 ≤3s：状态卡是「顺手看一眼」的东西，
#: 让它转 8 秒等于把「查状态」变成「等状态」。
PROBE_TIMEOUT_SECONDS = 3.0

#: 默认工作区 = 仓库根。后端进程的 cwd 是 `local-backend/`，不能直接用 cwd，
#: 否则 `OrchestrationConfig` 会去 `local-backend/` 下找编排配置而加载失败。
DEFAULT_WORKSPACE = str(project_root)


def _resolve_workspace(workspace: str | None) -> str:
    return os.path.abspath(workspace or os.environ.get("AI_COLLAB_WORKSPACE") or DEFAULT_WORKSPACE)


def _run_with_timeout(fn, timeout: float = PROBE_TIMEOUT_SECONDS) -> Any:
    """在独立线程里跑，超时抛 `FutureTimeout`。

    为什么不用 `signal.alarm`：FastAPI 的 sync endpoint 可能跑在线程池里，
    非主线程装不了信号处理器，会直接抛 `ValueError`。
    """
    pool = ThreadPoolExecutor(max_workers=1)
    try:
        return pool.submit(fn).result(timeout=timeout)
    finally:
        # 超时也要收尾：不 shutdown 会漏线程。cancel_futures 让排队中的立刻放弃。
        pool.shutdown(wait=False, cancel_futures=True)


# ========== 范例三：角色编排 ==========


class RoleStatus(BaseModel):
    role_id: str
    display_name: str
    provider: str | None
    active: bool
    availability: str | None
    probed: bool


class OrchestrationStatus(BaseModel):
    ok: bool
    state: str
    source: str
    workspace: str
    binding_status: str | None = None
    startup_mode: str | None = None
    roles: list[RoleStatus] = []
    error: str | None = None


def _collect_orchestration(workspace: str) -> dict[str, Any]:
    from ai_collab.orchestration import OrchestrationConfig

    config = OrchestrationConfig(workspace_path=workspace)
    if not config.load():
        raise RuntimeError("无法加载角色编排配置（orchestration config）")

    # 可用性现算，不读落盘快照 —— 快照可能停在前几天（见 CLI 里的同款注释 / N44）。
    probes = config.detect_providers()
    roles: list[dict[str, Any]] = []
    for role_id, role in config.roles.items():
        provider = role.binding.get("provider")
        probe = probes.get(provider) if provider else None
        roles.append(
            {
                "role_id": role_id,
                "display_name": role.display_name,
                "provider": provider,
                "active": bool(role.is_active()),
                "availability": probe.connection_status.value if probe is not None else None,
                "probed": probe is not None,
            }
        )

    return {
        "binding_status": config.get_binding_status().value,
        "startup_mode": config.config.get("startup_mode"),
        "roles": roles,
    }


@router.get("/orchestration/status", response_model=OrchestrationStatus)
def orchestration_status(workspace: str | None = None) -> OrchestrationStatus:
    """范例三只读状态：绑定状态 / 启动模式 / 各角色可用性。"""
    ws = _resolve_workspace(workspace)
    source = "ai_collab.orchestration.OrchestrationConfig#detect_providers"
    try:
        data = _run_with_timeout(lambda: _collect_orchestration(ws))
    except FutureTimeout:
        return OrchestrationStatus(
            ok=False,
            state="unknown",
            source=source,
            workspace=ws,
            error=f"取数超时（>{PROBE_TIMEOUT_SECONDS:.0f}s）",
        )
    except Exception as exc:  # noqa: BLE001 - 任何失败都降级成 unknown，不编值
        return OrchestrationStatus(ok=False, state="unknown", source=source, workspace=ws, error=str(exc)[:400])

    return OrchestrationStatus(ok=True, state="detected", source=source, workspace=ws, **data)


# ========== 范例五：Hook ==========


class HookEntry(BaseModel):
    name: str
    enabled: bool


class HooksStatus(BaseModel):
    ok: bool
    state: str
    source: str
    workspace: str
    settings_file: str | None = None
    installed: bool | None = None
    hooks: list[HookEntry] = []
    error: str | None = None


#: 四项 Hook 的固定顺序。前端按这个顺序渲染，断言也按这个顺序比对 ——
#: 顺序由代码定，不依赖 dict 迭代顺序或后端返回的排列。
HOOK_ORDER = ("Stop", "PreCompact", "SessionStart", "PreToolUse")


def _collect_hooks(workspace: str) -> dict[str, Any]:
    from ai_collab.codex_integration import CodexIntegration

    result = CodexIntegration(workspace).hooks_status()
    details = getattr(result, "details", None) or {}
    hooks = [{"name": name, "enabled": bool(details.get(name, False))} for name in HOOK_ORDER]
    return {
        "settings_file": getattr(result, "settings_file", None),
        "installed": bool(getattr(result, "installed", False)),
        "hooks": hooks,
    }


@router.get("/hooks/status", response_model=HooksStatus)
def hooks_status(workspace: str | None = None) -> HooksStatus:
    """范例五只读状态：`~/.claude/settings.json` 里四项 Hook 的开关。

    **只读**。安装 / 卸载一律走「复制命令」，本端点不接受任何 mutating 动作 ——
    浏览器页面不该有「悄悄改用户 shell 配置」的能力。
    """
    ws = _resolve_workspace(workspace)
    source = "ai_collab.codex_integration.CodexIntegration#hooks_status"
    try:
        data = _run_with_timeout(lambda: _collect_hooks(ws))
    except FutureTimeout:
        return HooksStatus(
            ok=False,
            state="unknown",
            source=source,
            workspace=ws,
            error=f"取数超时（>{PROBE_TIMEOUT_SECONDS:.0f}s）",
        )
    except Exception as exc:  # noqa: BLE001
        return HooksStatus(ok=False, state="unknown", source=source, workspace=ws, error=str(exc)[:400])

    return HooksStatus(ok=True, state="detected", source=source, workspace=ws, **data)
