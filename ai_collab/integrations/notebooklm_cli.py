"""NotebookLM CLI 通路适配层

为什么需要这一层
----------------
仓内原有的 REAL 通路（`notebooklm.py::_check_mcp_health`）靠
`hasattr(builtins, "mcp__plugin_notebooklm__get_health")` 探测宿主注入的 MCP 工具，
普通 Python 进程里这个属性永远不在，所以 REAL 在设计上就走不通——范例四因此被判 D0。
`nlm` CLI 是独立可执行程序，不需要任何宿主注入，走它能绕开这个前提。

本模块只做三件事，不做业务：
1. `probe_login_state()` —— 判「登录态」，四态而不是布尔
2. `health_check()` —— 只在「已登录」时返回 True
3. `deep_research()` —— 跑深度研究并取回真实源 URL

两个必须堵住的坑（都是实测踩出来的）
------------------------------------
1. **代理故障会伪装成"未登录"。** 裸跑时若继承了坏代理，`nlm login --check`
   打印的是 "Authentication failed: Could not verify NotebookLM credentials:
   network_error: ProxyError: 502 Bad Gateway"——里面既有 "Authentication failed"
   又有 "network_error"。若先判认证关键字，就会把"网络不通"误判成"凭据过期"，
   然后引导用户去做一次毫无意义的重新登录。因此判定顺序**必须**是：
   网络类标记 → 认证过期标记 → 其余失败 → 正面信号 → 已登录。
2. **退出码只说"没成"，不说"为什么"。** `nlm login --check` 凭据过期时返回 2，
   `notebook list` 返回 1——能判失败，但判不出该"重新登录"还是"查网络"。
   而这两件事对用户的下一步动作完全不同，所以状态必须从输出文本里读。

〔一处已被推翻的结论，留档〕早期版本这里写着"nlm 失败时退出码仍是 0"。
那是**测量错误**：当时用 `nlm ... 2>&1 | head` 观察，`$?` 取到的是管道末尾
`head` 的退出码（0），不是 nlm 的。去掉管道直接测，退出码是 1/2。
教训：在 shell 里 `cmd | head` 之后读 `$?` 会凭空造出一个"成功"。
"""

from __future__ import annotations

import json
import logging
import os
import re
import subprocess  # nosec B404  # 理由：固定命令 / shell=False，无外部可控输入
from collections.abc import Callable
from typing import Any

logger = logging.getLogger(__name__)

# nlm CLI 路径（可通过环境变量覆盖）
NLM_CLI_PATH = os.environ.get("NLM_CLI_PATH", "/Users/raymondna/.local/bin/nlm")

# 默认代理。宿主会话里常带着沙箱代理（如 127.0.0.1:58796），对 Google 出口返回 502，
# 裸跑 nlm 会被这个坏代理劫走，所以每次调用都显式覆盖。
DEFAULT_PROXY = os.environ.get("NLM_PROXY", "http://127.0.0.1:7890")

# 登录态四态。刻意不用布尔：`null`/unknown 这一档必须单独存在，
# 否则"查不出来"会被说成"没登录"，进而触发一堆无用的重登引导。
LOGIN_AUTHENTICATED = "authenticated"
LOGIN_EXPIRED = "expired"
LOGIN_NETWORK_ERROR = "network-error"
LOGIN_NO_CLI = "no-cli"
LOGIN_UNKNOWN = "unknown"
# 超时是独立一档，不是 network-error。2026-11-25 实测踩过：把 540s 超时报成
# network-error，而服务端其实已经把研究跑完了（notebook 建好、50 条源导入）。
# "我们等不及"和"网络不通"是两件事，混在一起会让人去查错方向。
LOGIN_TIMEOUT = "timeout"

LOGIN_STATE_TEXT: dict[str, str] = {
    LOGIN_AUTHENTICATED: "已登录",
    LOGIN_EXPIRED: "未登录（凭据已过期）",
    LOGIN_NETWORK_ERROR: "状态未知（网络/代理不通）",
    LOGIN_NO_CLI: "状态未知（找不到 nlm 命令）",
    LOGIN_UNKNOWN: "状态未知",
    LOGIN_TIMEOUT: "超时（结果未确认）",
}

# 判定顺序敏感：网络标记必须最先判。
_NETWORK_MARKERS = (
    "proxyerror",
    "network_error",
    "502 bad gateway",
    "connection refused",
    "connection reset",
    "timed out",
    "timeout",
    "sslerror",
    "temporary failure in name resolution",
    "getaddrinfo",
)

_AUTH_EXPIRED_MARKERS = (
    "authentication expired",
    "credentials have expired",
    "re-authenticate",
    "re-authenticate",
    "run 'nlm login'",
    'run "nlm login"',
    "not signed in",
    "authentication failed",
)

# 任何一项出现都说明"这次没成"，即使 returncode 是 0。
_FAILURE_MARKERS = ("✗", "error", "failed", "expired", "unavailable", "denied")

# 健康检查必须「失败关闭」：没有正面信号就一律不算已登录。
# 早期版本用「没有失败标记 ⇒ 已登录」，结果输出一句无意义的话也会被判成健康——
# 没有反证不等于正证。
_SUCCESS_MARKERS = ("✓", "authenticated", "valid", "success", "signed in")

_URL_ID_LINE = re.compile(r"^\s*(\S+?)\s*[:=]\s*(https?://\S+)\s*$")
_BARE_URL = re.compile(r"https?://[^\s'\"<>)\]]+")


class NotebookLMCliError(RuntimeError):
    """CLI 调用失败。带 state 字段，便于调用方区分"该重登"还是"该查网络"。"""

    def __init__(self, message: str, *, state: str = LOGIN_UNKNOWN, raw: str = ""):
        super().__init__(message)
        self.state = state
        self.raw = raw


def _build_env(proxy: str | None) -> dict[str, str]:
    """构造子进程环境。

    大小写成对写：httpx 优先读小写 `http_proxy`（2026-11-06 实测——宿主里小写被
    指向沙箱代理，只设大写时 nlm 的请求被劫走并返回 502/000）。
    """
    env = os.environ.copy()
    if proxy:
        env["HTTP_PROXY"] = proxy
        env["HTTPS_PROXY"] = proxy
        env["http_proxy"] = proxy
        env["https_proxy"] = proxy
    # Google 出口不该被 NO_PROXY 放行；localhost 仍按原样保留。
    env.pop("NO_PROXY", None)
    env.pop("no_proxy", None)
    return env


def _default_runner(cmd: list[str], *, env: dict[str, str], timeout: float) -> subprocess.CompletedProcess:
    return subprocess.run(  # nosec B603  # 理由：固定命令 / shell=False，无外部可控输入
        cmd,
        capture_output=True,
        text=True,
        env=env,
        timeout=timeout,
    )


def run_cli(
    args: list[str],
    *,
    proxy: str | None = DEFAULT_PROXY,
    timeout: float = 60.0,
    runner: Callable[..., subprocess.CompletedProcess] | None = None,
) -> subprocess.CompletedProcess:
    """跑一次 nlm。找不到命令时抛 NotebookLMCliError(state=no-cli)。"""
    run = runner or _default_runner
    cmd = [NLM_CLI_PATH, *args]
    try:
        return run(cmd, env=_build_env(proxy), timeout=timeout)
    except FileNotFoundError as exc:
        raise NotebookLMCliError(
            f"找不到 nlm CLI（{NLM_CLI_PATH}）；可用 NLM_CLI_PATH 环境变量指定",
            state=LOGIN_NO_CLI,
        ) from exc
    except subprocess.TimeoutExpired as exc:
        raise NotebookLMCliError(
            f"nlm 超时（{timeout}s）：{' '.join(args)}——注意这只说明本地等待超限，"
            f"不代表远端没做成，可用对应 status/list 命令核实",
            state=LOGIN_TIMEOUT,
        ) from exc


def _combined_text(result: subprocess.CompletedProcess) -> str:
    out = result.stdout or ""
    err = result.stderr or ""
    return f"{out}\n{err}".strip()


def classify_output(text: str, returncode: int = 0) -> str:
    """把一次 CLI 的输出归类成登录态。

    顺序即正确性：网络 → 认证过期 → 其他失败 → 正面信号 → 已登录。
    单独抽成纯函数，便于直接用真实输出样本做表驱动测试。

    注意这是「严格」判据：没有正面信号一律 unknown。它只适合
    `login --check` 这种本来就该表态的命令；像 `source list --url`
    这种输出本身就是结果的命令，请用 `failure_state()`。
    """
    fail = failure_state(text, returncode)
    if fail is not None:
        return fail

    if not any(m in text.lower() for m in _SUCCESS_MARKERS):
        return LOGIN_UNKNOWN

    return LOGIN_AUTHENTICATED


def failure_state(text: str, returncode: int = 0) -> str | None:
    """只判「有没有失败」，不判「是不是成功」。

    Returns:
        LOGIN_NETWORK_ERROR / LOGIN_EXPIRED / LOGIN_UNKNOWN（有失败但认不出）/ None（没失败信号）
    """
    low = text.lower()

    if any(m in low for m in _NETWORK_MARKERS):
        return LOGIN_NETWORK_ERROR

    if any(m in low for m in _AUTH_EXPIRED_MARKERS):
        return LOGIN_EXPIRED

    if returncode != 0:
        return LOGIN_UNKNOWN

    if any(m in low for m in _FAILURE_MARKERS):
        return LOGIN_UNKNOWN

    return None


def probe_login_state(
    *,
    proxy: str | None = DEFAULT_PROXY,
    timeout: float = 60.0,
    runner: Callable[..., subprocess.CompletedProcess] | None = None,
) -> dict[str, Any]:
    """探测 NotebookLM 登录态。

    Returns:
        {
          "state": "authenticated" | "expired" | "network-error" | "no-cli" | "unknown",
          "logged_in": True | False | None,   # 只有 authenticated/expired 才给确定值
          "text": "已登录" / ...,
          "raw": "原始输出（截断 2000 字）",
          "action": "none" | "relogin" | "check_network" | "install_cli",
        }

    注意 `logged_in` 是**三值**：网络不通 / 命令缺失时是 None。
    把 None 当 False 会诱导用户去做无意义的重登。
    """
    try:
        result = run_cli(["login", "--check"], proxy=proxy, timeout=timeout, runner=runner)
    except NotebookLMCliError as exc:
        state = exc.state
        return {
            "state": state,
            "logged_in": None,
            "text": LOGIN_STATE_TEXT.get(state, LOGIN_STATE_TEXT[LOGIN_UNKNOWN]),
            "raw": str(exc)[:2000],
            "action": {
                LOGIN_NO_CLI: "install_cli",
                LOGIN_TIMEOUT: "retry",
            }.get(state, "check_network"),
        }

    text = _combined_text(result)
    state = classify_output(text, result.returncode)
    logged_in: bool | None
    if state == LOGIN_AUTHENTICATED:
        logged_in = True
    elif state == LOGIN_EXPIRED:
        logged_in = False
    else:
        logged_in = None

    action = {
        LOGIN_AUTHENTICATED: "none",
        LOGIN_EXPIRED: "relogin",
        LOGIN_NETWORK_ERROR: "check_network",
        LOGIN_TIMEOUT: "retry",
    }.get(state, "check_network")

    return {
        "state": state,
        "logged_in": logged_in,
        "text": LOGIN_STATE_TEXT.get(state, LOGIN_STATE_TEXT[LOGIN_UNKNOWN]),
        "raw": text[:2000],
        "action": action,
    }


def health_check(
    *,
    proxy: str | None = DEFAULT_PROXY,
    timeout: float = 60.0,
    runner: Callable[..., subprocess.CompletedProcess] | None = None,
) -> bool:
    """范例四判据之一：REAL 模式下的健康检查。

    只有明确"已登录"才返回 True。`unknown` 一律 False——健康检查不该在
    "不知道"的时候报健康。
    """
    return probe_login_state(proxy=proxy, timeout=timeout, runner=runner)["state"] == LOGIN_AUTHENTICATED


_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")


def _uuid_in(text: str) -> str | None:
    """从输出里取 notebook id。

    实测输出形态（2026-11-25）：
        ✓ Research started
          Notebook ID: 661b5ca0-18ec-4d93-b02f-bf7578b78829
          Task ID: ChBk...                     ← 不是 UUID
        Research Status:
          Task ID: 389e2990-cfa3-4a6e-8ebf-10ef9d0d8f9a   ← 也是 UUID！
    所以不能「取最后一个」——那会拿到 Task ID，然后去 Task ID 上列源，必然失败。
    优先认显式标签 `Notebook ID:`，拿不到才退化成「取第一个 UUID」。
    """
    labeled = re.search(rf"Notebook ID:\s*({_UUID.pattern})", text or "", re.IGNORECASE)
    if labeled:
        return labeled.group(1)
    found = _UUID.findall(text or "")
    return found[0] if found else None


def _parse_source_urls(text: str) -> list[dict[str, str]]:
    """从 `nlm source list <id> --url` 的输出里取真实源 URL。

    正常形态是每行 `ID: https://...`；也兼容纯 URL 列表与 JSON。
    """
    stripped = text.strip()

    # 兼容 JSON 形态（未来 CLI 若加 --json 不会白跑）
    if stripped.startswith("[") or stripped.startswith("{"):
        try:
            data = json.loads(stripped)
        except json.JSONDecodeError:
            data = None
        if data is not None:
            items = data if isinstance(data, list) else data.get("sources", [])
            out = []
            for it in items:
                if not isinstance(it, dict):
                    continue
                url = it.get("url") or it.get("source_url") or ""
                if url.startswith("http"):
                    out.append({"id": str(it.get("id") or it.get("source_id") or ""), "url": url})
            if out:
                return out

    sources: list[dict[str, str]] = []
    for line in text.splitlines():
        m = _URL_ID_LINE.match(line)
        if m:
            sources.append({"id": m.group(1), "url": m.group(2)})
            continue
        for url in _BARE_URL.findall(line):
            sources.append({"id": "", "url": url})
    return sources


def list_source_urls(
    notebook_id: str,
    *,
    proxy: str | None = DEFAULT_PROXY,
    timeout: float = 90.0,
    runner: Callable[..., subprocess.CompletedProcess] | None = None,
) -> list[dict[str, str]]:
    """列出某个 notebook 的真实源 URL。"""
    result = run_cli(["source", "list", notebook_id, "--url"], proxy=proxy, timeout=timeout, runner=runner)
    text = _combined_text(result)
    # 输出本身就是结果（URL 列表），不该要求它包含成功字样。
    fail = failure_state(text, result.returncode)
    if fail is not None:
        raise NotebookLMCliError(
            f"列源失败（{LOGIN_STATE_TEXT.get(fail)}）",
            state=fail,
            raw=text[:2000],
        )
    return _parse_source_urls(text)


def _list_notebooks(
    *,
    proxy: str | None = DEFAULT_PROXY,
    timeout: float = 90.0,
    runner: Callable[..., subprocess.CompletedProcess] | None = None,
) -> list[dict[str, Any]]:
    """`nlm notebook list --json` 的解析结果；失败返回空列表。"""
    result = run_cli(["notebook", "list", "--json"], proxy=proxy, timeout=timeout, runner=runner)
    text = _combined_text(result)
    if failure_state(text, result.returncode) is not None:
        return []
    try:
        data = json.loads(text[text.index("[") : text.rindex("]") + 1])
    except (ValueError, json.JSONDecodeError):
        return []
    return [it for it in data if isinstance(it, dict)]


def _find_notebook_by_title(
    title: str,
    *,
    exclude_ids: set[str] | None = None,
    proxy: str | None = DEFAULT_PROXY,
    timeout: float = 90.0,
    runner: Callable[..., subprocess.CompletedProcess] | None = None,
) -> str | None:
    """按标题精确找 notebook，找不到返回 None。

    用途：`research start` 本地等待超时后，把已经建好的 notebook 找回来。

    参数 `exclude_ids` 用来排除「跑之前就已经存在的」notebook。
    没有这道闸，同名主题复跑时会认领上一轮那个旧 notebook，把旧源当成本次结果——
    等于用一次假成功伪造取证。
    """
    exclude = exclude_ids or set()
    for item in _list_notebooks(proxy=proxy, timeout=timeout, runner=runner):
        if item.get("title") == title and item.get("id") not in exclude:
            return item.get("id")
    return None


def deep_research(
    query: str,
    *,
    notebook_id: str | None = None,
    mode: str = "deep",
    proxy: str | None = DEFAULT_PROXY,
    timeout: float = 900.0,
    runner: Callable[..., subprocess.CompletedProcess] | None = None,
) -> dict[str, Any]:
    """范例四判据之二：跑深度研究并返回真实源 URL。

    走 `nlm research start <query> -s web -m deep --auto-import`：
    `--auto-import` 让 CLI 等任务跑完并把发现的源导入 notebook，
    随后再用 `source list --url` 取真实 URL——这比解析 research 的进度输出稳。

    Args:
        query: 研究主题
        notebook_id: 目标 notebook；为空则让 CLI 新建（用 --title）
        mode: "deep"（~40 源）或 "fast"（~10 源）
        timeout: 总超时，deep 模式约 5 分钟，留足余量

    Raises:
        NotebookLMCliError: 未登录 / 网络不通 / CLI 缺失。state 字段可区分该做什么。
    """
    state = probe_login_state(proxy=proxy, timeout=min(timeout, 60.0), runner=runner)
    if state["state"] != LOGIN_AUTHENTICATED:
        raise NotebookLMCliError(
            f"深度研究未开始：{state['text']}",
            state=state["state"],
            raw=state.get("raw", ""),
        )

    title = None if notebook_id else query[:80]
    args = ["research", "start", query, "-s", "web", "-m", mode, "--auto-import"]
    if notebook_id:
        args += ["-n", notebook_id]
    else:
        args += ["-t", title or query[:80]]

    # 开跑前先记下已有 notebook id。超时恢复只认「跑完之后新出现的」那个，
    # 否则同名主题复跑会认领上一轮的旧 notebook，拿旧源冒充本次结果。
    pre_existing: set[str] = set()
    if title:
        pre_existing = {
            str(it.get("id")) for it in _list_notebooks(proxy=proxy, runner=runner) if it.get("id")
        }

    recovered = False
    try:
        result = run_cli(args, proxy=proxy, timeout=timeout, runner=runner)
    except NotebookLMCliError as exc:
        # 实测教训（2026-11-25）：本地等待超时 ≠ 服务端没做成。
        # nlm 是"先建 notebook、再跑研究、最后导入源"，超时时往往活已经干完了。
        # 所以超时不要直接放弃，先按标题把 notebook 找回来。
        if exc.state != LOGIN_TIMEOUT or not title:
            raise
        recovered_nb = _find_notebook_by_title(title, exclude_ids=pre_existing, proxy=proxy, runner=runner)
        if not recovered_nb:
            raise
        logger.warning("研究等待超时，但已按标题找回新 notebook %s，继续取源", recovered_nb)
        recovered = True
        result = subprocess.CompletedProcess(args=["nlm", *args], returncode=0, stdout="", stderr="")
        notebook_id = recovered_nb

    text = _combined_text(result)
    fail = failure_state(text, result.returncode)
    if fail is not None:
        # 最后一公里失败不该毁掉整趟活。实测（2026-11-25 两轮）：
        #   ✓ Research started  Notebook ID: 661b5ca0-...
        #   Research Status: Status: completed, Sources found: 57
        #   Importing discovered sources...
        #   Error: Failed to import sources: The read operation timed out
        # 研究成功找到 57 条源，只在导入那步读超时，源其实已经落进 notebook 了。
        # 所以失败时先从输出里捞 notebook id，去把已落盘的源救回来；
        # 救不回来才如实报错。
        salvaged_nb = notebook_id or _uuid_in(text)
        if salvaged_nb:
            try:
                salvaged = list_source_urls(salvaged_nb, proxy=proxy, timeout=timeout, runner=runner)
            except NotebookLMCliError:
                salvaged = []
            if salvaged:
                logger.warning(
                    "研究/导入阶段报错（%s），但从 notebook %s 救回 %d 条源",
                    LOGIN_STATE_TEXT.get(fail),
                    salvaged_nb,
                    len(salvaged),
                )
                return {
                    "query": query,
                    "notebook_id": salvaged_nb,
                    "mode": mode,
                    "sources": salvaged,
                    "source_count": len(salvaged),
                    "recovered_from_timeout": recovered,
                    "salvaged": True,
                    "salvage_reason": text[-600:],
                    "raw": text[:4000],
                }
        raise NotebookLMCliError(
            f"深度研究失败（{LOGIN_STATE_TEXT.get(fail)}）",
            state=fail,
            raw=text[:2000],
        )

    # notebook_id 缺失时，从输出里捞一个
    resolved_nb = notebook_id
    if not resolved_nb:
        resolved_nb = _uuid_in(text)

    sources: list[dict[str, str]] = []
    if resolved_nb:
        try:
            sources = list_source_urls(resolved_nb, proxy=proxy, timeout=timeout, runner=runner)
        except NotebookLMCliError as exc:
            logger.warning("研究完成但列源失败: %s", exc)

    # 兜底：直接从 research 输出里抽 URL
    if not sources:
        sources = [{"id": "", "url": u} for u in dict.fromkeys(_BARE_URL.findall(text))]

    return {
        "query": query,
        "notebook_id": resolved_nb,
        "mode": mode,
        "sources": sources,
        "source_count": len(sources),
        "recovered_from_timeout": recovered,
        "salvaged": False,
        "raw": text[:4000],
    }
