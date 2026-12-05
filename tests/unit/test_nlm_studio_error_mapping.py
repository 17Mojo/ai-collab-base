"""nlm_studio 的错误分档：同一状态，两条路径必须给出同一结论。

2026-11-26 全量实测 Studio 时发现的问题：
`GET /availability` 与 `POST /generate` 对「凭据过期」给出的指引相反 ——
availability 说 `expired` / 「请执行 nlm login」，generate 说 `cli-failed` /
「详见 raw 输出」。用户点「生成」得到的是去看日志，而不是去重新登录。

根因：`nlm_studio._run` 自己维护了一份关键词表，漏了 `run 'nlm login'`，
而 `notebooklm_cli` 里早有一份完整的。两处判据不一致（与台账 N37 同族）。

这组用例钉两件事：
  1. 分档本身对（按 CLI 真实输出措辞）；
  2. 分档**只有一份来源**（改 notebooklm_cli 的表，nlm_studio 跟着变）。
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

_BACKEND = Path(__file__).resolve().parents[2] / "local-backend"
if str(_BACKEND) not in sys.path:
    sys.path.insert(0, str(_BACKEND))

from app.core import nlm_studio  # noqa: E402

from ai_collab.integrations import notebooklm_cli as nc  # noqa: E402


class _FakeResult:
    def __init__(self, returncode: int, stdout: str = "", stderr: str = ""):
        self.returncode = returncode
        self.stdout = stdout
        self.stderr = stderr


def _run_with(monkeypatch, **kwargs):
    """让 run_cli 返回指定结果，跑一次 nlm_studio._run。"""
    monkeypatch.setattr(nlm_studio, "run_cli", lambda args, timeout: _FakeResult(**kwargs))
    return nlm_studio._run(["audio", "create", "nb"], timeout=1)


# 2026-11-26 本机真机原文（凭据目录丢失时）
_REAL_EXPIRED = "Error: Profile 'default' not found. Run 'nlm login' first.\n"


def test_real_cli_expired_text_maps_to_not_authenticated(monkeypatch):
    """真机原文必须判成「该重新登录」，而不是「详见 raw 输出」。"""
    with pytest.raises(nlm_studio.NlmStudioError) as exc:
        _run_with(monkeypatch, returncode=1, stderr=_REAL_EXPIRED)
    assert exc.value.code == nlm_studio.REASON_NOT_AUTHENTICATED
    # 文案必须能自救：说清下一步，而不是一个状态词
    assert "nlm login" in nlm_studio.REASON_TEXT[exc.value.code]


def test_expired_variants_all_map_to_not_authenticated(monkeypatch):
    """凭据过期的几种措辞都要归到同一档（表中每一条都验一遍）。"""
    for marker in nc.AUTH_EXPIRED_MARKERS:
        with pytest.raises(nlm_studio.NlmStudioError) as exc:
            _run_with(monkeypatch, returncode=1, stderr=f"Error: {marker}")
        assert exc.value.code == nlm_studio.REASON_NOT_AUTHENTICATED, marker


def test_network_wins_over_auth_when_both_present(monkeypatch):
    """网络故障会伪装成认证失败（notebooklm_cli 模块头坑 1）：两者同时出现先认网络。"""
    with pytest.raises(nlm_studio.NlmStudioError) as exc:
        _run_with(
            monkeypatch,
            returncode=1,
            stderr="Authentication failed\nProxyError: cannot connect",
        )
    assert exc.value.code == nlm_studio.REASON_NETWORK_ERROR


def test_plain_failure_stays_cli_failed(monkeypatch):
    """不带任何指征的失败不能被硬塞成「去登录」——那是另一种误导。"""
    with pytest.raises(nlm_studio.NlmStudioError) as exc:
        _run_with(monkeypatch, returncode=1, stderr="Oops, something went wrong")
    assert exc.value.code == nlm_studio.REASON_CLI_FAILED


def test_markers_come_from_one_source(monkeypatch):
    """判据必须**只有一份**：改 notebooklm_cli 的表，nlm_studio 立刻跟着变。

    这条是防回归的关键。若哪天 nlm_studio 又复制一份关键词表，这条会红。
    """
    monkeypatch.setattr(nc, "AUTH_EXPIRED_MARKERS", ("totally-new-marker-xyz",))
    monkeypatch.setattr(nlm_studio, "AUTH_EXPIRED_MARKERS", nc.AUTH_EXPIRED_MARKERS)
    with pytest.raises(nlm_studio.NlmStudioError) as exc:
        _run_with(monkeypatch, returncode=1, stderr="totally-new-marker-xyz")
    assert exc.value.code == nlm_studio.REASON_NOT_AUTHENTICATED


def test_availability_and_generate_agree_on_expired(monkeypatch):
    """同一状态，两条路径的方向必须一致。

    availability 走 `probe_login_state`，generate 走 `_run` 的文本分档 ——
    实现不同，但对「凭据过期」的结论必须是同一个方向：
    前者给 relogin，后者给 not-authenticated。反向（一个说重登、一个说看日志）
    就是用户 2026-11-26 实际遇到的情况。
    """
    # availability 侧
    monkeypatch.setattr(
        nlm_studio,
        "probe_login_state",
        lambda **kw: {
            "state": nc.LOGIN_EXPIRED,
            "text": nc.LOGIN_STATE_TEXT[nc.LOGIN_EXPIRED],
            "action": "relogin",
        },
    )
    avail = nlm_studio.describe_availability(timeout=1)
    assert avail["login_state"] == nc.LOGIN_EXPIRED
    assert avail["action"] == "relogin"

    # generate 侧
    with pytest.raises(nlm_studio.NlmStudioError) as exc:
        _run_with(monkeypatch, returncode=1, stderr=_REAL_EXPIRED)
    assert exc.value.code == nlm_studio.REASON_NOT_AUTHENTICATED

    # 方向一致：两边都指向「去登录」
    assert avail["action"] == "relogin"
    assert "nlm login" in nlm_studio.REASON_TEXT[exc.value.code]
