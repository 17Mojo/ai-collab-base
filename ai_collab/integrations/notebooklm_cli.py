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
import time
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
#
# 这两张表（NETWORK_ERROR_MARKERS / AUTH_EXPIRED_MARKERS）是「CLI 输出怎么分档」
# 的**唯一来源**，跨模块复用（local-backend/app/core/nlm_studio.py 也导入它们）。
# 2026-11-26 实测教训：nlm_studio 曾自己维护一份关键词表，漏了 `run 'nlm login'`，
# 于是凭据过期时 generate 报 `cli-failed`（「详见 raw 输出」），而同一时刻
# availability 报 `expired`（「请执行 nlm login」）—— 两条路径对同一状态结论相反。
NETWORK_ERROR_MARKERS = (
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

AUTH_EXPIRED_MARKERS = (
    "authentication expired",
    "credentials have expired",
    "re-authenticate",
    "run 'nlm login'",
    'run "nlm login"',
    "not signed in",
    "authentication failed",
    # 2026-11-26 补：本机实测到的最常见一条。CLI 在凭据目录整个丢失时
    # 输出的是 `Error: Profile 'default' not found. Run 'nlm login' first.`
    # —— 同一句话里已有 "run 'nlm login'"，这里再单列是为了让「有人只截取了
    # 前半句」时也不至于掉进 cli-failed。
    "profile 'default' not found",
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

    if any(m in low for m in NETWORK_ERROR_MARKERS):
        return LOGIN_NETWORK_ERROR

    if any(m in low for m in AUTH_EXPIRED_MARKERS):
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
    # probe_login_state 返回 dict[str, Any]，["state"] 是 Any ⇒ 比较结果仍是
    # Any，声明 `-> bool` 会触发 mypy no-any-return。这里用 bool() 收口：
    # 比较本来就只有 True/False 两值，bool() 不改变语义，只把 Any 收敛成
    # 真正的 bool（满足 `is True` / `is False` 的严格断言）。
    state = probe_login_state(proxy=proxy, timeout=timeout, runner=runner)["state"]
    return bool(state == LOGIN_AUTHENTICATED)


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


def read_sources(
    notebook_id: str,
    *,
    proxy: str | None = DEFAULT_PROXY,
    timeout: float = 120.0,
    runner: Callable[..., subprocess.CompletedProcess] | None = None,
) -> dict[str, Any]:
    """读盘：返回 `{"ok": bool, "sources": [...], "error": str | None}`。

    **为什么不用 `source list --url` 的文本输出**：实测（2026-11-25）代理抖动时
    `source list` 会打 `ProxyError: 502 Bad Gateway`。此时文本里既没有 URL 也没有
    任何"成功"字样，`_parse_source_urls` 解析出 `[]` —— 于是「读失败」和「盘上
    一条都没有」长得完全一样。下游一旦据此判差集，就会把整份清单重补一遍，
    在盘上造出一堆重复源。

    所以这里有三个状态，不是两个：
    - `ok=True, sources=[...]`：读到了，有什么就是什么（可以是空列表）
    - `ok=True, sources=[]`：**确认**盘上是空的
    - `ok=False`：读不到，状态不明 —— 调用方不许把它当成"空"

    走 `--json` 而不是文本：空 notebook 的 JSON 就是合法的 `[]`，与失败天然可分；
    且 JSON 里带 `type`，能看出 `web_page` / `pdf` / 无 URL 的文本源各自多少条。

    抓取失败的源会以 `type=unknown / url="" / title="<URL>"` 的**占位条目**存在。
    这里把 title 里的 URL 提到 `url` 并把 `placeholder` 置 True —— 占位算「在册」
    （否则每次差集都判缺失，会反复重补、把占位越堆越多），但内容确实没取到。
    """
    result = run_cli(["source", "list", notebook_id, "--json"], proxy=proxy, timeout=timeout, runner=runner)
    text = _combined_text(result)
    fail = failure_state(text, result.returncode)
    if fail is not None:
        return {
            "ok": False,
            "sources": [],
            "error": f"列源失败（{LOGIN_STATE_TEXT.get(fail)}）",
        }
    try:
        start, end = text.index("["), text.rindex("]")
        data = json.loads(text[start : end + 1])
    except (ValueError, json.JSONDecodeError) as exc:
        # 解析不出来就是「不知道」，不是「空」。宁可报错，不许猜。
        return {"ok": False, "sources": [], "error": f"源清单 JSON 解析失败: {exc}"}
    if not isinstance(data, list):
        return {"ok": False, "sources": [], "error": "源清单不是数组"}
    sources = []
    for it in data:
        if not isinstance(it, dict):
            continue
        url = str(it.get("url") or "").strip()
        title = str(it.get("title") or "").strip()
        placeholder = False
        if not url and title.lower().startswith(("http://", "https://")):
            # 抓取失败的源会留下 `type=unknown` 的空条目，URL 落在 title 里。
            # 实测（2026-11-25，notebook 88246df8）：清单里 5 条「缺失」其实都以这种
            # 占位形式存在。只按 `url` 字段做差集会把它们判成缺失 → 每次运行重复补
            # → 占位条目越堆越多。所以占位也要算「在册」，但单独标记内容未取到。
            url = title
            placeholder = True
        sources.append(
            {
                "id": str(it.get("id") or ""),
                "title": title,
                "url": url,
                "type": str(it.get("type") or ""),
                "placeholder": placeholder,
            }
        )
    return {"ok": True, "sources": sources, "error": None}


def _sleep(seconds: float) -> None:
    """退避等待。独立成函数，便于测试注入（单测不该真的睡）。"""
    time.sleep(seconds)


def _read_sources_with_retry(
    notebook_id: str,
    *,
    attempts: int = 3,
    proxy: str | None = DEFAULT_PROXY,
    timeout: float = 120.0,
    runner: Callable[..., subprocess.CompletedProcess] | None = None,
) -> dict[str, Any]:
    """读盘带重试。代理抖动是间歇性的，重试两次多数能过；仍失败就如实返回 ok=False。"""
    last: dict[str, Any] = {"ok": False, "sources": [], "error": "未尝试"}
    for i in range(max(1, attempts)):
        last = read_sources(notebook_id, proxy=proxy, timeout=timeout, runner=runner)
        if last["ok"]:
            return last
        if i + 1 < attempts:
            _sleep(min(2**i, 4))
    return last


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


def _kv(text: str, key: str) -> str | None:
    """取 `Key: value` 里**最后一个** value。

    空白只吃同行（`[ \\t]`），不能写 `\\s` —— `\\s` 含换行，会把下一行的内容
    当成这一行的值。实测（2026-11-25）：`Research Status:\\n  Status: completed`
    用 `\\s*` 会匹配成 `"Status: completed"`，把标签本身也算进了值里。
    """
    found = re.findall(rf"{re.escape(key)}[ \t]*:[ \t]*(.+)", text or "")
    return found[-1].strip() if found else None


def _parse_discovered_sources(text: str) -> list[dict[str, Any]]:
    """解析 `research status --full` 里 `Discovered Sources:` 之后的清单。

    真实形态（URL 会被终端折行，绝不能靠「把所有空白换成空格再切」来解析——
    那样 URL 会在换行处被截断，两边的 URL 集合会各差 27 条，看起来像数据丢了）：

        Discovered Sources:
          [0] 报告标题
          [1] China's booming NEV market - Infineum Insight
              https://www.infineuminsight.com/en-gb/articles/china-s-booming-nev-
        market/

    规则：`[N]` 开头的行开始新条目；此后不含空白的行都是 URL 片段（原样拼接），
    含空白的行在 URL 尚未开始时算标题折行，URL 开始后一律忽略（那是正文尾巴）。
    """
    if "Discovered Sources:" not in (text or ""):
        return []

    out: list[dict[str, Any]] = []
    cur: dict[str, Any] | None = None
    for line in text.split("Discovered Sources:", 1)[1].splitlines():
        m = re.match(r"^\s{2}\[(\d+)\]\s*(.*)$", line)
        if m:
            if cur and cur["url"]:
                out.append(cur)
            cur = {"index": int(m.group(1)), "title": m.group(2).strip(), "url": ""}
            continue
        if cur is None:
            continue
        stripped = line.strip()
        if not stripped:
            continue
        if stripped.startswith("http"):
            cur["url"] += stripped
        elif cur["url"] and re.fullmatch(r"\S+", stripped):
            cur["url"] += stripped
        elif not cur["url"]:
            cur["title"] = f"{cur['title']} {stripped}".strip()
    if cur and cur["url"]:
        out.append(cur)
    return out


def research_status(
    notebook_id: str,
    *,
    full: bool = True,
    max_wait: int = 0,
    proxy: str | None = DEFAULT_PROXY,
    timeout: float = 300.0,
    runner: Callable[..., subprocess.CompletedProcess] | None = None,
) -> dict[str, Any]:
    """取研究状态 + 发现源清单（`--full` 才有清单）。"""
    args = ["research", "status", notebook_id, "--max-wait", str(max_wait)]
    if full:
        args.append("--full")
    result = run_cli(args, proxy=proxy, timeout=timeout, runner=runner)
    text = _combined_text(result)
    fail = failure_state(text, result.returncode)
    if fail is not None:
        raise NotebookLMCliError(f"取研究状态失败（{LOGIN_STATE_TEXT.get(fail)}）", state=fail, raw=text[:2000])
    found_raw = _kv(text, "Sources found")
    return {
        "status": _kv(text, "Status"),
        "sources_found": int(found_raw) if found_raw and found_raw.isdigit() else None,
        "discovered": _parse_discovered_sources(text),
        "raw": text,
    }


def _try_add_urls(
    notebook_id: str,
    urls: list[str],
    *,
    retries: int,
    proxy: str | None,
    timeout: float,
    runner: Callable[..., subprocess.CompletedProcess] | None,
) -> bool:
    """一次 `source add --url ...`（含重试）。返回命令**回执**是否成功。

    注意：回执不等于落盘。实测（2026-11-25）两个方向都出现过——
    报错但源写进去了、报成功但盘上没有。判定一律交给调用方读盘。
    """
    for attempt in range(retries + 1):
        args = ["source", "add", notebook_id]
        for u in urls:
            args += ["--url", u]
        try:
            result = run_cli(args, proxy=proxy, timeout=timeout, runner=runner)
        except NotebookLMCliError as exc:
            if attempt >= retries:
                logger.warning("补源失败（%s），这批 %d 条", exc, len(urls))
                return False
            continue
        text = _combined_text(result)
        if failure_state(text, result.returncode) is None:
            return True
        if attempt >= retries:
            logger.warning("补源报错，这批 %d 条：%s", len(urls), text[-200:])
            return False
    return False


def add_sources_by_url(
    notebook_id: str,
    urls: list[str],
    *,
    batch_size: int = 5,
    retries: int = 2,
    proxy: str | None = DEFAULT_PROXY,
    timeout: float = 300.0,
    runner: Callable[..., subprocess.CompletedProcess] | None = None,
) -> dict[str, list[str]]:
    """逐批 `source add --url` 补源，绕开会读超时的 `research import`。

    批量导入是一个大请求，在本网络下会读超时；而 `source add` 每批几个 URL，
    请求小、可重试。实测（2026-11-25）`research import` 单独重试 540s 仍超时，
    所以这条不是「备选」，是唯一能补的路。

    **整批失败会退化成逐条重试**：一批 5 条里只要一条 URL 服务端不接受，整批回执
    都是错，另外 4 条会被连坐。实测（2026-11-25）清单里 5 条一起补全部报错，
    但单独重试时 ofweek 那条其实**能加进去**。

    返回值是**命令回执**口径（`added` / `failed`）。回执双向不可信，判落盘必须读盘，
    所以 `deep_research` 不直接采信这里的 `added`，而是用补前/补后的盘上差集重算。
    """
    added: list[str] = []
    failed: list[str] = []
    for start in range(0, len(urls), batch_size):
        chunk = urls[start : start + batch_size]
        ok = _try_add_urls(notebook_id, chunk, retries=retries, proxy=proxy, timeout=timeout, runner=runner)
        if ok:
            added += chunk
            continue
        if len(chunk) == 1:
            failed += chunk
            continue
        logger.warning("整批 %d 条失败，退化成逐条重试（避免一条坏 URL 连坐）", len(chunk))
        for u in chunk:
            if _try_add_urls(notebook_id, [u], retries=retries, proxy=proxy, timeout=timeout, runner=runner):
                added.append(u)
            else:
                failed.append(u)
    return {"added": added, "failed": failed}


def _sources_or_empty(
    notebook_id: str | None,
    *,
    proxy: str | None = DEFAULT_PROXY,
    timeout: float = 300.0,
    runner: Callable[..., subprocess.CompletedProcess] | None = None,
) -> list[dict[str, str]]:
    """【勿用】把「读失败」压成 `[]` 的旧入口。

    保留只为不破坏外部引用；`deep_research` 已改用 `read_sources()`。
    它的语义缺陷是「读不到」和「盘上为空」返回同一个值，下游据此判差集就会
    在状态不明时重补整份清单。
    """
    if not notebook_id:
        return []
    try:
        return list_source_urls(notebook_id, proxy=proxy, timeout=timeout, runner=runner)
    except NotebookLMCliError as exc:
        logger.warning("列源失败: %s", exc)
        return []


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

    Returns:
        一个 dict，其中**三个计数不能互相替代**：
        `source_count`（行数，时点值，会因异步导入继续增长）、
        `unique_url_count`（唯一 URL 数，可复核口径）、
        `unfetched_count`（在册但正文没取到的占位源数）。
        `import_verified` 只证明源条目在册；要拿源正文做摘要请看 `content_verified`。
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
        pre_existing = {str(it.get("id")) for it in _list_notebooks(proxy=proxy, runner=runner) if it.get("id")}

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

    resolved_nb = notebook_id or _uuid_in(text)
    if not resolved_nb:
        if fail is not None:
            raise NotebookLMCliError(f"深度研究失败（{LOGIN_STATE_TEXT.get(fail)}）", state=fail, raw=text[:2000])
        raise NotebookLMCliError("研究已启动但拿不到 notebook id，无法取源", state=LOGIN_UNKNOWN, raw=text[:2000])

    # ---- 判成败用磁盘真值，不用命令的输出 ----
    # 实测（2026-11-25）：`research import` 报 "The read operation timed out"，
    # 但 `source list` 显示 43 条源一条不少，与 `research status --full` 的
    # Discovered Sources 清单**完全一致**（逐条对账，两向零差异）。
    # 也就是说：命令报错 ≠ 活没干成。以 notebook 里实际有什么为准。
    #
    # 但「读不到」和「盘上为空」必须分开：代理抖动时 `source list` 会 502，
    # 旧写法把两者都当 `[]`，差集于是等于整份清单 —— 会在状态不明时把源重补一遍。
    read = _read_sources_with_retry(resolved_nb, proxy=proxy, timeout=timeout, runner=runner)
    if not read["ok"]:
        raise NotebookLMCliError(
            f"读不到 notebook 的源清单（{read['error']}），拒绝在状态不明时补源——这不等于「盘上为空」",
            state=failure_state(read["error"] or "") or LOGIN_UNKNOWN,
            raw=str(read["error"])[:500],
        )
    actual = read["sources"]

    discovered: list[dict[str, Any]] = []
    try:
        discovered = research_status(
            resolved_nb,
            full=True,
            max_wait=0,
            proxy=proxy,
            timeout=min(timeout, 300.0),
            runner=runner,
        )["discovered"]
    except NotebookLMCliError as exc:
        logger.warning("取研究清单失败（不影响已落盘的源）: %s", exc)

    have = {s["url"].rstrip("/") for s in actual}
    missing = [d for d in discovered if d["url"].rstrip("/") not in have]

    topped_up: list[str] = []
    still_missing: list[str] = []
    verify_ok = True
    if missing:
        logger.warning("清单中 %d 条未落盘，改用 source add 逐条补（绕开 research import）", len(missing))
        attempted = [d["url"] for d in missing]
        fix = add_sources_by_url(
            resolved_nb,
            attempted,
            proxy=proxy,
            timeout=min(timeout, 300.0),
            runner=runner,
        )
        # 补源回执**双向不可信**（实测 2026-11-25：报错但落盘 / 报成功但没落盘），
        # 所以 added 只当"尝试过"用，真正补上了哪些一律按补前补后的盘上差集算。
        still_missing = fix["failed"]
        # source add 报成功也可能没落盘，补完必须重新读盘对账，
        # 不以命令回执为准（同一条教训：判成败用磁盘真值）。
        reread = _read_sources_with_retry(resolved_nb, proxy=proxy, timeout=timeout, runner=runner)
        if reread["ok"]:
            actual = reread["sources"]
            have_now = {s["url"].rstrip("/") for s in actual}
            still_missing = [d["url"] for d in discovered if d["url"].rstrip("/") not in have_now]
            topped_up = [u for u in attempted if u.rstrip("/") in have_now and u.rstrip("/") not in have]
        else:
            # 补完读不到 = 无法确认。保守记为「仍缺失」，不报 verified。
            verify_ok = False
            still_missing = attempted
            logger.warning("补源后复查读盘失败，无法确认是否落盘: %s", reread["error"])

    if not actual:
        detail = f"：notebook {resolved_nb} 内确认不到任何源（清单 {len(discovered)} 条，补加后仍为空）"
        if fail is not None:
            raise NotebookLMCliError(
                f"深度研究失败（{LOGIN_STATE_TEXT.get(fail)}）{detail}",
                state=fail,
                raw=text[:2000],
            )
        raise NotebookLMCliError(
            f"研究结束但{detail.lstrip('：')}",
            state=LOGIN_UNKNOWN,
            raw=text[:2000],
        )

    unfetched = sorted({s["url"] for s in actual if s.get("placeholder")})
    unique_urls = {s["url"].rstrip("/") for s in actual if s.get("url")}
    import_verified = bool(discovered) and not still_missing and verify_ok
    return {
        "query": query,
        "notebook_id": resolved_nb,
        "mode": mode,
        "sources": actual,
        # ── 三个数含义不同，别互相替代 ──────────────────────────────────
        # `source_count` 是**行数**：既会漏（notebook 里的源可能重复），也会变
        # （research 在命令返回之后仍在异步写入，同一条 notebook 几小时内能从
        #  43 涨到 86）。所以它是**时点值**，`observed_at` 是它的有效期起点。
        # `unique_url_count` 才是可复核的口径：拿 `sources` 里的 URL 去重即可复现。
        # 复核请比**集合**，不要比数字 —— 数字对不上通常不代表数据被改过。
        "source_count": len(actual),
        "unique_url_count": len(unique_urls),
        "observed_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "discovered_count": len(discovered),
        # `import_verified` 只证明**源条目在册**（清单里的 URL 盘上都有），
        # 不证明**正文取到了**：占位源（只有标题、url 为空、由 title 提升而来）
        # 也算在册。下游若要拿源正文做摘要，必须看 `content_verified`。
        "import_verified": import_verified,
        "content_verified": import_verified and not unfetched,
        "topped_up": topped_up,
        "still_missing": still_missing,
        "unfetched": unfetched,
        "unfetched_count": len(unfetched),
        "recovered_from_timeout": recovered,
        "command_error": LOGIN_STATE_TEXT.get(fail) if fail is not None else None,
        "raw": text[:4000],
    }
