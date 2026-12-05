"""N213：把 CLI 已有但 spec 未声明的三个选项真正接进来。

2026-11-26 的 62 条探针确认 CLI 支持：`--template`（report）、infographic 的
`--style` 与 `--detail`；但 CONTENT_TYPE_SPECS 没声明，API 与 UI 都传不过去。
2026-11-27 读 `nlm infographic create --help` / `nlm report create --help`
又拿到两个关键约束：

* infographic --style 完整取值是 11 个（台账里写的「…」漏了 scientific）；
* report --template **只对 `--format Interactive` 生效**，别的格式下传了会被静默忽略。

第二点与 N209/N210 同族：spec 白名单合法 ≠ 组合有效。所以 template
在非 Interactive 时必须判 ignored，不能无条件透传。
"""

from __future__ import annotations

import sys
from pathlib import Path

_BACKEND = Path(__file__).resolve().parents[2] / "local-backend"
if str(_BACKEND) not in sys.path:
    sys.path.insert(0, str(_BACKEND))

from app.api.notebooklm import GenerateArtifactRequest  # noqa: E402
from app.core.nlm_studio import CONTENT_TYPE_SPECS, _build_create_args  # noqa: E402


def _build(ctype: str, **kwargs):
    return _build_create_args("fake-notebook", ctype, **kwargs)


# ── infographic --style：11 个真实取值（不是台账里的「…」） ────────────────


def test_infographic_styles_match_cli_help_exactly():
    assert CONTENT_TYPE_SPECS["infographic"]["styles"] == {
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
    }


def test_infographic_style_is_emitted():
    args, ignored = _build("infographic", style="sketch_note")
    assert args[args.index("--style") + 1] == "sketch_note"
    assert ignored == []


def test_infographic_unknown_style_is_ignored_not_sent():
    args, ignored = _build("infographic", style="not_a_style")
    assert "--style" not in args
    assert any("style=" in item for item in ignored)


# ── infographic --detail ──────────────────────────────────────────────────


def test_infographic_detail_is_emitted():
    args, ignored = _build("infographic", detail="detailed")
    assert args[args.index("--detail") + 1] == "detailed"
    assert ignored == []


def test_infographic_detail_rejects_unknown_value():
    args, ignored = _build("infographic", detail="ultra")
    assert "--detail" not in args
    assert any("detail=" in item for item in ignored)


def test_detail_on_unrelated_type_is_reported_not_silently_dropped():
    args, ignored = _build("audio", detail="detailed")
    assert "--detail" not in args
    assert any("detail=" in item for item in ignored)


# ── report --template：只对 Interactive 生效 ─────────────────────────────


def test_template_with_interactive_format_is_emitted():
    args, ignored = _build("briefing", fmt="Interactive", template="learning_overview")
    assert args[args.index("--template") + 1] == "learning_overview"
    assert ignored == []


def test_template_without_interactive_format_is_ignored():
    """CLI 会静默忽略非 Interactive 的 template —— 我们必须在回执里说清。"""
    args, ignored = _build("briefing", fmt="Study Guide", template="learning_overview")
    assert "--template" not in args
    assert any("template=" in item and "Interactive" in item for item in ignored)


def test_template_with_focus_prompt_mode_is_ignored():
    """focus 非空会强制 --format Create Your Own，template 同样落不了地。"""
    args, ignored = _build("briefing", fmt="Interactive", template="learning_overview", focus="重点")
    assert "--template" not in args
    assert args[args.index("--format") + 1] == "Create Your Own"
    assert any("template=" in item for item in ignored)


def test_template_on_unrelated_type_is_reported():
    args, ignored = _build("mindmap", template="whatever")
    assert "--template" not in args
    assert any("template=" in item for item in ignored)


# ── API 模型：新字段不能被 Pydantic 静默丢掉 ─────────────────────────────


def test_api_request_model_accepts_new_fields():
    req = GenerateArtifactRequest(
        notebook_id="fake",
        content_type="infographic",
        detail="detailed",
        template="learning_overview",
    )
    assert req.detail == "detailed"
    assert req.template == "learning_overview"
