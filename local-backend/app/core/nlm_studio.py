"""NotebookLM Studio 真实产物通路（走 `nlm` CLI）

为什么是 CLI，而不是浏览器自动化
------------------------------
`notebooklm.py::generate_artifact` 此前恒回 `mode:"mock"` + 毫秒时间戳假 id，
理由写的是「真实生成需要 NotebookLM 浏览器自动化」。2026-11-26 实测推翻了这个
前提：`nlm`（0.16.6）本身就能提交 Studio 任务、查状态、拉文件，三步都通：

    nlm audio create <nb> --confirm --json   → {"artifact_id": ..., "status":"queued"}
    nlm studio status <nb> --artifact-id <id> --json  → [{"status":"completed"}]
    nlm download audio <nb> --id <id> -o <path>      → 真文件落盘

真机证据（2026-11-26，账号 redacted@example.com）：brief/short 音频从 queued 到
completed 约 3 分钟，下载得 736KB 真 m4a；另一条历史产物 18MB m4a 亦是真文件。

三条必须守住的不变量
------------------
1. **`success=True` 必须意味着「有个真 artifact_id，且它真在 Google 那边存在」。**
   不允许再出现「拿时间戳造 id 然后说成功」。CLI 没给出 id 就是失败。
2. **失败必须带得走的 reason code**，不是一句 `mode:"mock"` 混过去。
   见 `REASON_*`：`no-cli` / `not-authenticated` / `network-error` / `cli-failed` /
   `bad-response` / `invalid-type`。上层据此决定是「装 CLI」「重新登录」还是「查网络」。
3. **产物台账必须落盘。** `/status/{id}` 与 `/download/{id}` 只拿得到一个 id，
   而 `nlm studio status` 必须要 notebook_id 才能查。进程重启、或用户从历史里点下载，
   都得还能查到。所以 `registry.json` 记 id → (notebook_id, content_type, file_path)。

代理这一层不是可选细节
--------------------
宿主环境里常带着指向沙箱的代理（如 127.0.0.1:5xxxx），对 Google 出口返 502。
`nlm` 继承了就会把「网络不通」表现成 "Authentication failed ... ProxyError: 502"。
所以这里**不自己拼 env**，统一复用 `ai_collab.integrations.notebooklm_cli.run_cli`
——它已经把这套（大小写变量成对写、pop 掉 NO_PROXY）验证过了。
"""

from __future__ import annotations

import json
import logging
import os
import sys
import threading
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

# 复用仓内已验证的 CLI 适配层（代理处理 + 错误分档都在里面）
_PROJECT_ROOT = Path(__file__).resolve().parents[3]
if str(_PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(_PROJECT_ROOT))

from ai_collab.integrations.notebooklm_cli import (  # noqa: E402
    AUTH_EXPIRED_MARKERS,
    LOGIN_AUTHENTICATED,
    LOGIN_NETWORK_ERROR,
    LOGIN_TIMEOUT,
    NETWORK_ERROR_MARKERS,
    NotebookLMCliError,
    probe_login_state,
    run_cli,
)

# ── 产物类型规格 ─────────────────────────────────────────────────────────────
#
# 注意 create 与 download 的子命令**名字不一样**，而且不是一一对应：
#   slides      → create `slides create`     / download `slide-deck`
#   mindmap     → create `mindmap create`    / download `mind-map`
#   briefing    → create `report create`     / download `report`
# 把它们写在一张表里，是为了让「新增一种类型」必须同时回答「怎么造、怎么取」，
# 而不是只把 create 加上、下载时才 404。
CONTENT_TYPE_SPECS: dict[str, dict[str, Any]] = {
    "audio": {
        "create": ("audio", "create"),
        "download": ("download", "audio"),
        "ext": ".m4a",
        "mime": "audio/mp4",
        # audio 的 --format 取值
        "formats": {"deep_dive", "brief", "critique", "debate"},
        "lengths": {"short", "default", "long"},
        "focus": "flag",
        "language": True,
        "progress_flag": True,
    },
    "video": {
        "create": ("video", "create"),
        "download": ("download", "video"),
        "ext": ".mp4",
        "mime": "video/mp4",
        "formats": {"explainer", "brief", "cinematic", "short"},
        "styles": {
            "auto_select",
            "custom",
            "classic",
            "whiteboard",
            "kawaii",
            "anime",
            "watercolor",
            "retro_print",
            "heritage",
            "paper_craft",
        },
        # N209：--style custom 必须配 --style-prompt，CLI 缺它会直接拒。
        # 声明这个位，让拼参函数知道该类型能收自定义提示词。
        "style_prompt": True,
        "focus": "flag",
        "language": True,
        "progress_flag": True,
    },
    "slides": {
        "create": ("slides", "create"),
        "download": ("download", "slide-deck", "--format", "pdf"),
        "ext": ".pdf",
        "mime": "application/pdf",
        "formats": {"detailed_deck", "presenter_slides"},
        "lengths": {"short", "default"},
        "focus": "flag",
        "language": True,
        "progress_flag": True,
    },
    "infographic": {
        "create": ("infographic", "create"),
        "download": ("download", "infographic"),
        "ext": ".png",
        "mime": "image/png",
        "orientations": {"landscape", "portrait", "square"},
        # N213：`nlm infographic create --help` 的完整取值（2026-11-27 实测）。
        # 此前未声明 ⇒ UI/API 只能拿到 CLI 默认 auto_select。
        "styles": {
            "auto_select",
            "sketch_note",
            "professional",
            "bento_grid",
            "editorial",
            "instructional",
            "bricks",
            "clay",
            "anime",
            "kawaii",
            "scientific",
        },
        "details": {"concise", "standard", "detailed"},
        "focus": "flag",
        "language": True,
        "progress_flag": True,
    },
    # mindmap / flashcards / briefing 三个是「窄命令」：CLI 没有 --language，
    # 也没有 --focus。硬套统一模板会得到 `No such option`（2026-11-26 实测
    # help 文本核对的结论），所以按类型声明各自支持什么。
    "mindmap": {
        "create": ("mindmap", "create"),
        "download": ("download", "mind-map"),
        "ext": ".json",
        "mime": "application/json",
        # mindmap 只有 --title：把焦点当标题用，语义最接近
        "focus": "title",
        "language": False,
        "progress_flag": False,
    },
    "flashcards": {
        "create": ("flashcards", "create"),
        "download": ("download", "flashcards"),
        "ext": ".json",
        "mime": "application/json",
        "difficulties": {"easy", "medium", "hard"},
        "focus": "flag",  # flashcards create 确实有 --focus
        "language": False,
        "progress_flag": False,
    },
    "briefing": {
        "create": ("report", "create"),
        "download": ("download", "report"),
        "ext": ".md",
        "mime": "text/markdown",
        "formats": {"Briefing Doc", "Study Guide", "Blog Post", "Create Your Own", "Interactive"},
        # N213：`--template` 在 CLI 里只对 `--format Interactive` 生效（help 原文）。
        # 其他格式下传了会被静默忽略 —— 所以拼参层要判 ignored 并说清。
        "template_only_for": "Interactive",
        # report create 没有 --focus，但有 --prompt（配合 format='Create Your Own'）。
        # 把焦点写进 --prompt，用户填的那句话才真的起作用。
        "focus": "prompt",
        "language": True,
        "progress_flag": False,
    },
}

# UI 上的「无指定」占位值。它们**不是**合法的 CLI 取值，直接丢给 CLI 会被拒，
# 所以显式列出来当「省略」处理。
_NEUTRAL_VALUES = {"", "default", "auto", "auto_select", "none", "any"}

# 桥接层对**每种类型**都会带上的默认值（`orientation:"vertical"` 是 popup 的
# 出厂默认，不是用户填的）。这类值落到不支持它的类型上时**不报** ignored ——
# 否则每次生成都会回一句「orientation 被丢弃」，把真正的丢弃信息淹掉。
_QUIET_VALUES = _NEUTRAL_VALUES | {"vertical"}

# UI 的横竖说法 → CLI 的世界观
_ORIENTATION_ALIASES = {"vertical": "portrait", "horizontal": "landscape"}

# 失败原因码
REASON_NO_CLI = "no-cli"
REASON_NOT_AUTHENTICATED = "not-authenticated"
REASON_NETWORK_ERROR = "network-error"
REASON_TIMEOUT = "timeout"
REASON_CLI_FAILED = "cli-failed"
REASON_BAD_RESPONSE = "bad-response"
REASON_INVALID_TYPE = "invalid-type"
REASON_NOT_FOUND = "not-found"

# 给上层看的话。刻意「能自救」：说清下一步该做什么，而不是一个状态词。
REASON_TEXT = {
    REASON_NO_CLI: "找不到 nlm CLI；请安装或用 NLM_CLI_PATH 指定路径",
    REASON_NOT_AUTHENTICATED: "NotebookLM 登录态无效；请在本机执行一次 `nlm login`",
    REASON_NETWORK_ERROR: "访问 Google 的网络不通（代理问题）；请检查 NLM_PROXY",
    REASON_TIMEOUT: "nlm 调用超时；任务可能仍在远端进行，可用 studio status 核实",
    REASON_CLI_FAILED: "nlm 执行失败，详见 raw 输出",
    REASON_BAD_RESPONSE: "nlm 输出无法解析（可能 CLI 版本变更）",
    REASON_INVALID_TYPE: "不支持的产物类型",
    REASON_NOT_FOUND: "台账里没有这个 artifact_id（可能来自另一个后端进程）",
}

# 终态 / 进行态。用集合而不是 if 链，是为了「以后 CLI 加一个新状态」
# 落在「未知即不终态」这一侧——宁可多轮询一次，也不要把未知当完成。
_STATUS_DONE = {"completed", "complete", "ready", "done"}
_STATUS_FAILED = {"failed", "error", "cancelled", "canceled"}

# 轮询等待上限（秒）。audio brief/short 实测约 3 分钟；video 更长。
CREATE_TIMEOUT = float(os.getenv("NLM_CREATE_TIMEOUT", "180"))
STATUS_TIMEOUT = float(os.getenv("NLM_STATUS_TIMEOUT", "120"))
DOWNLOAD_TIMEOUT = float(os.getenv("NLM_DOWNLOAD_TIMEOUT", "900"))

ARTIFACT_DIR = Path(os.getenv("NLM_ARTIFACT_DIR", str(Path(__file__).resolve().parents[2] / "data" / "nlm_artifacts")))
REGISTRY_PATH = ARTIFACT_DIR / "registry.json"

_LOCK = threading.Lock()


class NlmStudioError(RuntimeError):
    """带 reason code 的失败。上层据此给出「能自救」的下一步。"""

    def __init__(self, code: str, detail: str = "", *, raw: str = ""):
        self.code = code
        self.detail = detail
        self.raw = raw
        text = REASON_TEXT.get(code, code)
        super().__init__(f"{text}" + (f"：{detail}" if detail else ""))

    def as_dict(self) -> dict[str, Any]:
        return {
            "success": False,
            "reason": self.code,
            "error": str(self),
            "raw": self.raw[-2000:] if self.raw else "",
        }


@dataclass
class ArtifactRecord:
    """一条产物台账记录。

    `status` 用 CLI 的原始词（queued/completed/...），不做归一化——
    归一化会把「CLI 新增了一个我们没见过的状态」压成看起来正常的值。
    """

    artifact_id: str
    notebook_id: str
    content_type: str
    created_at: float = field(default_factory=time.time)
    status: str = "queued"
    raw_status: str = "queued"
    file_path: str | None = None
    error: str | None = None
    focus: str = ""
    language: str = ""
    ignored_options: list[str] = field(default_factory=list)

    @property
    def is_done(self) -> bool:
        return (self.status or "").lower() in _STATUS_DONE

    @property
    def is_failed(self) -> bool:
        return (self.status or "").lower() in _STATUS_FAILED

    @property
    def exists_locally(self) -> bool:
        return bool(self.file_path) and Path(self.file_path).exists()

    def as_dict(self) -> dict[str, Any]:
        data = asdict(self)
        data["exists_locally"] = self.exists_locally
        spec = CONTENT_TYPE_SPECS.get(self.content_type, {})
        data["ext"] = spec.get("ext", "")
        data["mime"] = spec.get("mime", "application/octet-stream")
        return data


# ── 台账读写 ────────────────────────────────────────────────────────────────


def _read_registry() -> dict[str, dict[str, Any]]:
    try:
        return json.loads(REGISTRY_PATH.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError, OSError):
        # 坏文件不该让整个功能瘫掉：读不出来就当空台账（下面的写入会覆盖它）。
        return {}


def _write_registry(data: dict[str, dict[str, Any]]) -> None:
    ARTIFACT_DIR.mkdir(parents=True, exist_ok=True)
    # 只留最近 200 条：台账是「还能不能下载」的索引，不是历史存档。
    if len(data) > 200:
        keep = sorted(data.items(), key=lambda kv: kv[1].get("created_at", 0), reverse=True)[:200]
        data = dict(keep)
    tmp = REGISTRY_PATH.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(REGISTRY_PATH)  # 原子替换：半写文件会让下次读直接判坏


def save_record(record: ArtifactRecord) -> None:
    with _LOCK:
        data = _read_registry()
        data[record.artifact_id] = asdict(record)
        _write_registry(data)


def load_record(artifact_id: str) -> ArtifactRecord | None:
    raw = _read_registry().get(artifact_id)
    if not raw:
        return None
    known = {f for f in ArtifactRecord.__dataclass_fields__}
    return ArtifactRecord(**{k: v for k, v in raw.items() if k in known})


# ── CLI 调用与解析 ──────────────────────────────────────────────────────────


def _run(args: list[str], *, timeout: float) -> str:
    """跑一次 nlm，把 CLI 层异常翻译成带 reason 的 NlmStudioError。"""
    try:
        result = run_cli(args, timeout=timeout)
    except NotebookLMCliError as exc:
        code = {
            "no-cli": REASON_NO_CLI,
            LOGIN_NETWORK_ERROR: REASON_NETWORK_ERROR,
            LOGIN_TIMEOUT: REASON_TIMEOUT,
        }.get(exc.state, REASON_CLI_FAILED)
        raise NlmStudioError(code, str(exc), raw=getattr(exc, "raw", "") or str(exc)) from exc

    out = f"{result.stdout or ''}\n{result.stderr or ''}".strip()
    if result.returncode != 0:
        # 网络故障会伪装成认证失败（见 notebooklm_cli 模块头的坑 1）。
        # 判定表与判定顺序都复用 notebooklm_cli 的那一份，**不在这里另写**：
        # 2026-11-26 实测——本函数曾自己写了一份，漏掉 `run 'nlm login'`，
        # 于是凭据过期时这里报 `cli-failed`（「详见 raw 输出」），而同一时刻
        # `describe_availability` 报 `expired`（「请执行 nlm login」）。
        # 用户点「生成」得到的指引是去看 raw 输出，而不是去重新登录。
        low = out.lower()
        if any(m in low for m in NETWORK_ERROR_MARKERS):
            raise NlmStudioError(REASON_NETWORK_ERROR, out[-800:], raw=out)
        if any(m in low for m in AUTH_EXPIRED_MARKERS):
            raise NlmStudioError(REASON_NOT_AUTHENTICATED, out[-800:], raw=out)
        raise NlmStudioError(REASON_CLI_FAILED, out[-800:], raw=out)
    return out


def _extract_json(text: str) -> Any:
    """从 CLI 输出里挖出 JSON。

    不假设 stdout 干净：进度条、`✓ ...` 之类会混进来，所以用 raw_decode
    从第一个 `{` / `[` 起解，解到哪儿算哪儿。
    """
    decoder = json.JSONDecoder()
    for idx, ch in enumerate(text):
        if ch in "{[":
            try:
                value, _ = decoder.raw_decode(text[idx:])
                return value
            except json.JSONDecodeError:
                continue
    raise NlmStudioError(REASON_BAD_RESPONSE, "输出里找不到可解析的 JSON", raw=text)


def _first_artifact_id(payload: Any) -> str | None:
    """从 create 的响应里取 artifact_id。dict 或 list 都认。"""
    items = payload if isinstance(payload, list) else [payload]
    for item in items:
        if isinstance(item, dict):
            for key in ("artifact_id", "id", "artifactId"):
                value = item.get(key)
                if isinstance(value, str) and value.strip():
                    return value.strip()
    return None


# ── 对外能力 ────────────────────────────────────────────────────────────────


def describe_availability(*, timeout: float = 60.0) -> dict[str, Any]:
    """如实报告「现在能不能真生成」。

    这是给 `/health` 类调用用的：`ready=False` 时把 reason 一起带出去，
    避免面板显示「可用」而实际每次都失败。
    """
    state = probe_login_state(timeout=timeout)
    ready = state["state"] == LOGIN_AUTHENTICATED
    return {
        "ready": ready,
        "login_state": state["state"],
        "login_text": state["text"],
        "action": state["action"],
        "reason": None
        if ready
        else REASON_TEXT.get(
            {
                "no-cli": REASON_NO_CLI,
                "network-error": REASON_NETWORK_ERROR,
                "expired": REASON_NOT_AUTHENTICATED,
            }.get(state["state"], REASON_CLI_FAILED)
        ),
        "artifact_dir": str(ARTIFACT_DIR),
    }


def _build_create_args(
    notebook_id: str,
    content_type: str,
    *,
    focus: str = "",
    language: str = "",
    style: str = "",
    style_prompt: str = "",
    orientation: str = "",
    length: str = "",
    fmt: str = "",
    detail: str = "",
    template: str = "",
) -> tuple[list[str], list[str]]:
    """拼 create 命令。返回 (args, ignored) —— ignored 是「给了但这次用不上」的项。

    数据驱动而不是 if 链，原因有两层：
      1. CLI 各类型的选项**并不一致**（mindmap/flashcards 没有 --language，
         report 没有 --focus）。统一模板拼出来的命令会以 `No such option`
         直接失败，而且报错发生在生成那一刻、离改代码的人很远。
      2. UI 上有 3 个 checkbox + 1 个 focus 框，用户很容易在勾 Audio 时填一个
         只对 Slides 有意义的 format。静默丢弃 = 用户以为生效了。
    """
    spec = CONTENT_TYPE_SPECS[content_type]
    args: list[str] = [*spec["create"], notebook_id]
    ignored: list[str] = []

    # ── focus：三种落法（--focus / --prompt / --title），或该类型干脆没有 ──
    focus_value = focus.strip()
    focus_mode = spec.get("focus")
    if focus_value:
        if focus_mode == "flag":
            args += ["--focus", focus_value]
        elif focus_mode == "prompt":
            # report create 的 --prompt 只在 format='Create Your Own' 下生效。
            # 用户既然填了焦点，就把它当自定义指令用，而不是记一句「被丢弃」。
            args += ["--format", "Create Your Own", "--prompt", focus_value]
        elif focus_mode == "title":
            args += ["--title", focus_value]
        else:
            ignored.append(f"focus={focus_value}")

    # ── language：只有声明支持的类型才发 ──
    if language.strip() and spec.get("language"):
        args += ["--language", language.strip()]
    elif language.strip() and not spec.get("language"):
        ignored.append(f"language={language}")

    # ── format：report 的取值带空格（"Briefing Doc"），所以比较时不 lower ──
    fmt_value = fmt.strip()
    if fmt_value and fmt_value not in _NEUTRAL_VALUES:
        allowed = spec.get("formats")
        if allowed and (fmt_value in allowed or fmt_value.lower() in allowed):
            # N210：report create 的 'Create Your Own' 必须配 --prompt。
            # focus 走 prompt 模式时，非空的 focus 会落到 --prompt（见上文），
            # 此时 --format 已经有了；但若 focus 为空，只发 --format 会被 CLI 拒。
            # 宁可如实判 ignored，也不拼一条注定失败的命令。
            needs_prompt = fmt_value == "Create Your Own" and focus_mode == "prompt" and not focus_value
            # focus 走 prompt 模式时已经写过 --format，别写第二次；
            # 但要说清「你给的 format 被 focus 顶掉了」，否则用户以为两个都生效。
            if focus_mode == "prompt" and focus_value:
                ignored.append(f"format={fmt_value}（被 focus 覆盖）")
            elif needs_prompt:
                ignored.append("format=Create Your Own（该格式要一句自定义指令，请填焦点/focus）")
            else:
                args += ["--format", fmt_value]
        else:
            ignored.append(f"format={fmt_value}")

    length_value = length.strip().lower()
    if length_value and length_value not in _NEUTRAL_VALUES:
        allowed_len = spec.get("lengths")
        if allowed_len and length_value in allowed_len:
            args += ["--length", length_value]
        else:
            ignored.append(f"length={length}")

    # flashcards 的难度没有独立控件，复用 style 位承载（easy/medium/hard），
    # 所以它必须先于「未知 style 就报 ignored」那一步判定，否则会被误报成丢弃。
    style_value = style.strip().lower()
    consumed_as_difficulty = bool(style_value) and style_value in spec.get("difficulties", set())
    if consumed_as_difficulty:
        args += ["--difficulty", style_value]
    elif style_value and style_value not in _NEUTRAL_VALUES:
        allowed_style = spec.get("styles")
        if allowed_style and style_value in allowed_style:
            # N209：custom 没有 --style-prompt 会被 CLI 以
            # `--style custom requires --style-prompt` 拒绝，而生成侧 ignored
            # 为空 —— 用户完全看不出为什么失败。两种情况下都不发这条必败命令：
            # 有 prompt 就一起发；没有就把 style 判 ignored 并说清前置条件。
            if style_value == "custom":
                prompt_value = style_prompt.strip()
                if spec.get("style_prompt") and prompt_value:
                    args += ["--style", style_value, "--style-prompt", prompt_value]
                else:
                    ignored.append("style=custom（需要自定义提示词 style_prompt，本次未指定）")
            else:
                args += ["--style", style_value]
        else:
            ignored.append(f"style={style}")

    # style_prompt 只有 video 的 custom 用得上。传了却没落到命令上必须报出来：
    # 静默丢参数正是这个模块开头警告过的家族（focus/language 曾因此失效）。
    # 不回显原文，避免把用户写的自定义指令带进回执/日志。
    if style_prompt.strip() and "--style-prompt" not in args:
        ignored.append("style_prompt=（只有 video 的 custom 风格用得上）")

    orientation_value = orientation.strip()
    if orientation_value and orientation_value.lower() not in _NEUTRAL_VALUES:
        want = _ORIENTATION_ALIASES.get(orientation_value.lower(), orientation_value.lower())
        allowed_orient = spec.get("orientations")
        if allowed_orient and want in allowed_orient:
            args += ["--orientation", want]
        elif orientation_value.lower() not in _QUIET_VALUES:
            ignored.append(f"orientation={orientation_value}")

    # N213：infographic 的 --detail（concise/standard/detailed）。
    # 只在该类型声明了 details 时发，其他类型传了如实报 ignored。
    detail_value = detail.strip().lower()
    if detail_value and detail_value not in _NEUTRAL_VALUES:
        allowed_detail = spec.get("details")
        if allowed_detail and detail_value in allowed_detail:
            args += ["--detail", detail_value]
        else:
            ignored.append(f"detail={detail}")

    # N213：report 的 --template 只对 `--format Interactive` 生效（CLI help 原文）。
    # 无条件透传会变成「spec 看似合法、CLI 静默忽略」——与 N209/N210 同族，
    # 所以非 Interactive 时明确判 ignored 并说清前置条件。
    template_value = template.strip()
    if template_value and template_value not in _NEUTRAL_VALUES:
        need_fmt = spec.get("template_only_for")
        effective_fmt = fmt_value if (fmt_value and fmt_value not in _NEUTRAL_VALUES) else ""
        # focus 走 prompt 模式时会强制写 `--format Create Your Own`，此时
        # 用户给的 Interactive format 已被覆盖，template 同样落不了地。
        if focus_mode == "prompt" and focus_value:
            effective_fmt = "Create Your Own"
        if need_fmt and effective_fmt == need_fmt:
            args += ["--template", template_value]
        else:
            ignored.append(f"template={template_value}（只有 format={need_fmt or 'Interactive'} 时用得上）")

    args += ["--confirm", "--json"]
    return args, ignored


def create_artifact(
    notebook_id: str,
    content_type: str,
    *,
    focus: str = "",
    language: str = "",
    style: str = "",
    style_prompt: str = "",
    orientation: str = "",
    length: str = "",
    fmt: str = "",
    detail: str = "",
    template: str = "",
) -> ArtifactRecord:
    """提交一次 Studio 生成，返回台账记录（status 通常是 queued）。

    只负责「提交成功并拿到真 id」。**不等它变 completed** —— audio 要 3 分钟，
    在这个请求里干等会把 HTTP 超时和「生成失败」混在一起。等待交给 /status。
    """
    if content_type not in CONTENT_TYPE_SPECS:
        raise NlmStudioError(
            REASON_INVALID_TYPE,
            f"{content_type}；可选: {sorted(CONTENT_TYPE_SPECS)}",
        )
    if not notebook_id or not str(notebook_id).strip():
        raise NlmStudioError(REASON_INVALID_TYPE, "notebook_id 为空")

    args, ignored = _build_create_args(
        notebook_id,
        content_type,
        focus=focus,
        language=language,
        style=style,
        style_prompt=style_prompt,
        orientation=orientation,
        length=length,
        fmt=fmt,
        detail=detail,
        template=template,
    )

    logger.info("nlm studio create: %s", " ".join(args))
    out = _run(args, timeout=CREATE_TIMEOUT)
    payload = _extract_json(out)
    artifact_id = _first_artifact_id(payload)
    if not artifact_id:
        raise NlmStudioError(
            REASON_BAD_RESPONSE,
            "CLI 没有返回 artifact_id（不能拿时间戳造一个）",
            raw=out,
        )

    raw_status = "queued"
    items = payload if isinstance(payload, list) else [payload]
    for item in items:
        if isinstance(item, dict) and item.get("artifact_id") == artifact_id:
            raw_status = str(item.get("status") or "queued")
            break

    record = ArtifactRecord(
        artifact_id=artifact_id,
        notebook_id=str(notebook_id).strip(),
        content_type=content_type,
        status=raw_status,
        raw_status=raw_status,
        focus=focus,
        language=language,
        ignored_options=ignored,
    )
    save_record(record)
    return record


def refresh_status(record: ArtifactRecord) -> ArtifactRecord:
    """查一次远端状态并更新台账。

    两条「不查」的短路：
      - 已终态：不必再花一次网络往返（用户点刷新时也不该打 Google）。
      - 本地已有文件：产物肯定生成完过，状态只会是 completed。
    """
    if record.is_done or record.is_failed or record.exists_locally:
        if record.exists_locally and not record.is_done:
            record.status = record.raw_status = "completed"
            save_record(record)
        return record

    out = _run(
        ["studio", "status", record.notebook_id, "--artifact-id", record.artifact_id, "--json"],
        timeout=STATUS_TIMEOUT,
    )
    payload = _extract_json(out)
    items = payload if isinstance(payload, list) else [payload]

    found = None
    for item in items:
        if isinstance(item, dict) and _first_artifact_id(item) == record.artifact_id:
            found = item
            break
    if found is None and len(items) == 1 and isinstance(items[0], dict):
        found = items[0]

    if found is None:
        # 远端查不到 = 这个 id 不属于这个笔记本，或已被删除。
        # 不能当「还在生成」，否则前端会一直轮询到超时。
        record.status = "failed"
        record.raw_status = "not-found"
        record.error = "远端查不到该 artifact_id（可能已删除或 notebook_id 不匹配）"
        save_record(record)
        return record

    raw_status = str(found.get("status") or "").lower() or "unknown"
    record.raw_status = raw_status
    record.status = (
        "completed" if raw_status in _STATUS_DONE else ("failed" if raw_status in _STATUS_FAILED else raw_status)
    )
    if record.status == "failed":
        record.error = found.get("error") or found.get("message") or record.error
    save_record(record)
    return record


def ensure_download(record: ArtifactRecord) -> Path:
    """把产物拉到本地缓存目录，返回文件路径。

    先写 `.part` 再 rename：下载中途断掉会留半文件，若直接写目标名，
    下一次 `exists_locally` 就会把半个文件当成已完成。
    """
    spec = CONTENT_TYPE_SPECS.get(record.content_type)
    if spec is None:
        raise NlmStudioError(REASON_INVALID_TYPE, record.content_type)

    if record.exists_locally:
        return Path(record.file_path)  # type: ignore[arg-type]

    ARTIFACT_DIR.mkdir(parents=True, exist_ok=True)
    target = ARTIFACT_DIR / f"{record.artifact_id}{spec['ext']}"
    partial = target.with_suffix(target.suffix + ".part")

    args = [*spec["download"], record.notebook_id, "--id", record.artifact_id, "-o", str(partial)]
    if spec.get("progress_flag"):
        args.append("--no-progress")

    logger.info("nlm download: %s", " ".join(args))
    _run(args, timeout=DOWNLOAD_TIMEOUT)

    if not partial.exists() or partial.stat().st_size == 0:
        raise NlmStudioError(REASON_CLI_FAILED, "下载命令成功但没有产出文件", raw=str(partial))

    partial.replace(target)
    record.file_path = str(target)
    record.status = record.raw_status = "completed"
    save_record(record)
    return target


def get_or_refresh(artifact_id: str) -> ArtifactRecord:
    """从台账取记录并刷新状态。取不到就明确说 not-found。"""
    record = load_record(artifact_id)
    if record is None:
        raise NlmStudioError(REASON_NOT_FOUND, artifact_id)
    return refresh_status(record)


def get_notebook_info(notebook_id: str) -> dict[str, Any]:
    """取笔记本的真实元信息（源数量、标题、地址）。

    存在的意义：`/notebook/{id}/status` 此前恒回 `source_count: 17` 这个写死的数字。
    一个假的数字比没有端点更坏 —— 调用方会当真。
    """
    out = _run(["notebook", "get", notebook_id, "--json"], timeout=STATUS_TIMEOUT)
    info = _extract_json(out)
    if not isinstance(info, dict):
        raise NlmStudioError(REASON_BAD_RESPONSE, "notebook get 的输出不是对象", raw=out)
    return info


QUERY_TIMEOUT = float(os.getenv("NLM_QUERY_TIMEOUT", "180"))


def query_notebook(
    notebook_id: str,
    question: str,
    *,
    new_conversation: bool = True,
    timeout: float | None = None,
) -> dict[str, Any]:
    """向笔记本提问，取回带引用的真答案。

    为什么要有它
    ------------
    `notebooklm.py::query_notebooklm` 此前在一连串失败分支上都会 `return
    get_mock_knowledge(query)` —— 一份写死的「小红书创作原则」。也就是说：
    **问什么都答那段话，而 `mode:"mock"` 只有三个字母提示**。上层把它当知识
    注入 prompt，产出的东西看着有依据、实际是硬编码文案。这与 Studio 那边的
    「假成功」是同一类病（N205），只是换了个端点（记在 N206）。

    `nlm notebook query` 本身是真能力（实测返回 answer + citations + references
    的 cited_text），所以这里不需要退化成「诚实失败」，直接把真能力接上。

    Returns:
        {
          "answer": str,
          "question": str,
          "conversation_id": str,
          "sources": [source_id, ...],        # 与 answer 里的 [n] 序号一一对应
          "references": [{source_id, citation_number, cited_text}, ...],
        }
    """
    if not str(question or "").strip():
        raise NlmStudioError(REASON_INVALID_TYPE, "question 为空")

    args = [
        "notebook",
        "query",
        notebook_id,
        str(question).strip(),
        "--json",
        "--timeout",
        str(timeout if timeout is not None else QUERY_TIMEOUT),
    ]
    if new_conversation:
        args.append("--new-conversation")

    out = _run(args, timeout=(timeout or QUERY_TIMEOUT) + 30)
    payload = _extract_json(out)
    if not isinstance(payload, dict):
        raise NlmStudioError(REASON_BAD_RESPONSE, "notebook query 的输出不是对象", raw=out)

    answer = payload.get("answer")
    if not isinstance(answer, str) or not answer.strip():
        # 有响应但没有答案：不能当成「答案为空」糊过去，那会让上层以为查成功了。
        raise NlmStudioError(
            REASON_BAD_RESPONSE,
            "notebook query 没有返回 answer",
            raw=out,
        )

    refs = payload.get("references") or []
    sources: list[str] = []
    for ref in refs if isinstance(refs, list) else []:
        if isinstance(ref, dict) and ref.get("source_id"):
            sources.append(str(ref["source_id"]))
    if not sources:
        sources = [str(s) for s in (payload.get("sources_used") or []) if s]

    return {
        "answer": answer.strip(),
        "question": str(payload.get("question") or question),
        "conversation_id": str(payload.get("conversation_id") or ""),
        "sources": sources,
        "references": refs if isinstance(refs, list) else [],
    }
