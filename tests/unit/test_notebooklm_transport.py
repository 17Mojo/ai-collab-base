"""NotebookLM 传输通路（mcp / cli / auto）选择测试

这段测的是「为什么连不上」要能被说清楚：
- 旧代码里 CLI 不可用、MCP 不可用、凭据过期全都只是一个 False
- 现在 transport 决定走哪条路，login_state 留下四态原因
"""

from __future__ import annotations

from typing import Any

import pytest

from ai_collab.config.integration_flags import (
    DEFAULT_NOTEBOOKLM_TRANSPORT,
    get_notebooklm_transport,
)
from ai_collab.integrations import notebooklm_cli as nc
from ai_collab.integrations.notebooklm import NotebookLMIntegration


def state(st: str) -> dict[str, Any]:
    """必须与真实 probe_login_state 的返回值同构，尤其 logged_in 是三值。"""
    if st == nc.LOGIN_AUTHENTICATED:
        logged_in: bool | None = True
    elif st == nc.LOGIN_EXPIRED:
        logged_in = False
    else:
        logged_in = None

    return {
        "state": st,
        "logged_in": logged_in,
        "text": nc.LOGIN_STATE_TEXT[st],
        "raw": "",
        "action": "none",
    }


@pytest.fixture
def cli_healthy(monkeypatch):
    monkeypatch.setattr(nc, "probe_login_state", lambda **k: state(nc.LOGIN_AUTHENTICATED))


@pytest.fixture
def cli_expired(monkeypatch):
    monkeypatch.setattr(nc, "probe_login_state", lambda **k: state(nc.LOGIN_EXPIRED))


@pytest.fixture
def cli_unreachable(monkeypatch):
    monkeypatch.setattr(nc, "probe_login_state", lambda **k: state(nc.LOGIN_NETWORK_ERROR))


class TestTransportFlag:
    def test_default_is_mcp(self, monkeypatch):
        """默认必须保持旧行为，否则单测会意外启子进程。"""
        monkeypatch.delenv("NLM_TRANSPORT", raising=False)
        assert get_notebooklm_transport() == "mcp"
        assert DEFAULT_NOTEBOOKLM_TRANSPORT == "mcp"

    def test_env_override(self, monkeypatch):
        monkeypatch.setenv("NLM_TRANSPORT", "cli")
        assert get_notebooklm_transport() == "cli"

    def test_invalid_value_raises(self, monkeypatch):
        """非法值不静默降级——否则「为什么还是走 MCP」查不出来。"""
        monkeypatch.setenv("NLM_TRANSPORT", "carrier-pigeon")
        with pytest.raises(ValueError, match="NLM_TRANSPORT"):
            get_notebooklm_transport()


class TestConnectViaCli:
    def test_cli_healthy_connects(self, monkeypatch, cli_healthy):
        monkeypatch.setenv("AI_INTEGRATION_MODE_NOTEBOOKLM", "real")
        integration = NotebookLMIntegration(notebook_id="nb-1", transport="cli")

        assert integration.connect() is True
        assert integration.is_connected is True
        assert integration._transport_used == "cli"
        assert integration._mock is False
        assert integration.login_state["state"] == nc.LOGIN_AUTHENTICATED

    def test_cli_expired_real_returns_false_and_keeps_reason(self, monkeypatch, cli_expired):
        monkeypatch.setenv("AI_INTEGRATION_MODE_NOTEBOOKLM", "real")
        integration = NotebookLMIntegration(notebook_id="nb-1", transport="cli")

        assert integration.connect() is False
        assert integration.is_connected is False
        assert integration.login_state["state"] == nc.LOGIN_EXPIRED

    def test_cli_expired_fallback_goes_mock(self, monkeypatch, cli_expired):
        monkeypatch.setenv("AI_INTEGRATION_MODE_NOTEBOOKLM", "fallback")
        integration = NotebookLMIntegration(notebook_id="nb-1", transport="cli")

        assert integration.connect() is True
        assert integration._mock is True
        assert integration.login_state["state"] == nc.LOGIN_EXPIRED

    def test_cli_unreachable_does_not_claim_logged_out(self, monkeypatch, cli_unreachable):
        """网络不通时登录态必须是「未知」，不能说成「没登录」。"""
        monkeypatch.setenv("AI_INTEGRATION_MODE_NOTEBOOKLM", "real")
        integration = NotebookLMIntegration(notebook_id="nb-1", transport="cli")
        integration.connect()

        assert integration.login_state["state"] == nc.LOGIN_NETWORK_ERROR
        assert integration.login_state["logged_in"] is None


class TestMcpTransportDoesNotTouchCli:
    def test_default_transport_never_probes_cli(self, monkeypatch):
        """默认通路下不该为了探测登录态去启子进程。"""
        monkeypatch.delenv("NLM_TRANSPORT", raising=False)
        monkeypatch.setenv("AI_INTEGRATION_MODE_NOTEBOOKLM", "real")

        called = {"n": 0}

        def boom(**kwargs: Any):
            called["n"] += 1
            return state(nc.LOGIN_AUTHENTICATED)

        monkeypatch.setattr(nc, "probe_login_state", boom)

        integration = NotebookLMIntegration(notebook_id="nb-1")
        integration.connect()  # REAL + MCP 会失败，这是既有行为

        assert called["n"] == 0
        assert integration.login_state is None


class TestAutoTransport:
    def test_auto_prefers_cli(self, monkeypatch, cli_healthy):
        monkeypatch.setenv("AI_INTEGRATION_MODE_NOTEBOOKLM", "real")
        integration = NotebookLMIntegration(notebook_id="nb-1", transport="auto")

        assert integration.connect() is True
        assert integration._transport_used == "cli"
