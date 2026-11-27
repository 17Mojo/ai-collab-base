"""N209/N210：两个「参数前置条件不满足就必失败」的组合必须在拼参层收住。

2026-11-26 的 62 条 CLI 探针发现：

* `nlm video create NB --style custom` 没有 `--style-prompt` ⇒ CLI 必拒，
  而生成侧 `ignored_options=[]`，用户完全看不出为什么失败（N209）；
* `nlm report create NB --format 'Create Your Own'` 没有 `--prompt` ⇒ CLI 必拒（N210）。

两处的共同点：spec 白名单说「合法」，CLI 却要求额外的伴生参数。白名单只回答
「这个值存在吗」，不回答「这些值放在一起能用吗」。本组用例把前置条件钉在
`_build_create_args`，保证不会拼出注定失败的命令——失败要发生在改代码时，
而不是用户点了生成之后。
"""

from __future__ import annotations

import sys
from pathlib import Path

_BACKEND = Path(__file__).resolve().parents[2] / "local-backend"
if str(_BACKEND) not in sys.path:
    sys.path.insert(0, str(_BACKEND))

from app.core.nlm_studio import _build_create_args  # noqa: E402


def _build(ctype: str, **kwargs):
    return _build_create_args("fake-notebook", ctype, **kwargs)


# ── N209：video style=custom 必须有 style_prompt ────────────────────────────


def test_custom_style_without_prompt_is_ignored_not_a_doomed_command():
    args, ignored = _build("video", style="custom")

    assert "--style" not in args, "缺 prompt 时不能拼出 CLI 必拒的 --style custom"
    assert "--style-prompt" not in args
    assert any("custom" in item and "style_prompt" in item for item in ignored), (
        f"要说清为什么丢掉 custom：{ignored}"
    )


def test_custom_style_with_prompt_emits_both_flags():
    args, ignored = _build("video", style="custom", style_prompt="一只在图书馆读图的猫")

    assert args[args.index("--style") + 1] == "custom"
    assert args[args.index("--style-prompt") + 1] == "一只在图书馆读图的猫"
    assert ignored == [], "两个前置条件都满足就不该报 ignored"


def test_non_custom_style_does_not_require_prompt():
    args, ignored = _build("video", style="anime")

    assert args[args.index("--style") + 1] == "anime"
    assert "--style-prompt" not in args
    assert ignored == []


def test_style_prompt_is_ignored_on_unrelated_types():
    """audio 不认 style_prompt；传了也不能悄悄生效或静默消失。"""
    args, ignored = _build("audio", style_prompt="随便写点什么")

    assert "--style-prompt" not in args
    assert any("style_prompt" in item for item in ignored)


# ── N210：briefing format='Create Your Own' 必须有 prompt ───────────────────


def test_create_your_own_without_focus_is_ignored_not_a_doomed_command():
    args, ignored = _build("briefing", fmt="Create Your Own")

    assert "--format" not in args, "缺 prompt 时不能拼出 CLI 必拒的 --format"
    assert "--prompt" not in args
    assert any("Create Your Own" in item for item in ignored), (
        f"要说清为什么丢掉这个格式：{ignored}"
    )


def test_create_your_own_with_focus_falls_back_to_prompt_mode():
    args, ignored = _build("briefing", fmt="Create Your Own", focus="按审计流程总结")

    assert args[args.index("--format") + 1] == "Create Your Own"
    assert args[args.index("--prompt") + 1] == "按审计流程总结"
    # focus 覆盖 format 是有意行为，但要如实报出来（11-26 的真机回执就是这个）
    assert any("被 focus 覆盖" in item for item in ignored)


def test_regular_briefing_format_still_works():
    args, ignored = _build("briefing", fmt="Study Guide")

    assert args[args.index("--format") + 1] == "Study Guide"
    assert "--prompt" not in args
    assert ignored == []


def test_api_request_model_accepts_style_prompt():
    """模型漏字段 = Pydantic 静默丢参数，正是这两个 bug 的同一家族。"""
    from app.api.notebooklm import GenerateArtifactRequest

    req = GenerateArtifactRequest(
        notebook_id="fake", content_type="video", style="custom", style_prompt="一只猫"
    )
    assert req.style_prompt == "一只猫"
