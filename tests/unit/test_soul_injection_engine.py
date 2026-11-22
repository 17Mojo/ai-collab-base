"""
Unit tests for SoulInjectionEngine real/fallback/mock routing.
"""

from __future__ import annotations

import pytest

from ai_collab.engines.soul_injection_engine import SoulInjectionEngine


class _FakeStyleDB:
    """最小 style_db 替身：只暴露 get_style，避免测试依赖真实 sqlite。"""

    def __init__(self, styles: dict):
        self._styles = styles

    def get_style(self, name: str):
        return self._styles.get(name)


@pytest.mark.asyncio
async def test_custom_style_from_style_db_is_injectable():
    """前台 /styles 建的自定义风格，后端 /inject 必须能用（风格源分裂回归）。"""
    engine = SoulInjectionEngine()
    engine._mock = True
    db = _FakeStyleDB(
        {
            "test_lu_xun": {
                "name": "test_lu_xun",
                "display_name": "测试风格",
                "prefix": "【开头】",
                "suffix": "【结尾】",
                "tone": "冷峻",
                "keywords": ["然而"],
            }
        }
    )
    result = await engine.inject_soul("正文", profile_name="test_lu_xun", style_db=db)
    assert result["success"] is True
    assert result["personalized_content"].startswith("【开头】正文")
    assert result["personalized_content"].endswith("【结尾】")
    # 自定义风格没有 method/viewpoint，不许出现空标签
    assert "【方法论】" not in result["personalized_content"]
    assert "【核心观点】" not in result["personalized_content"]
    assert result["soul_profile"]["name"] == "测试风格"


@pytest.mark.asyncio
async def test_builtin_profile_unchanged_when_style_db_present():
    """内置画像优先于 DB，既有回执形态与内容保持不变。"""
    engine = SoulInjectionEngine()
    engine._mock = True
    db = _FakeStyleDB({"dongyuhui": {"name": "dongyuhui", "prefix": "改前缀"}})
    result = await engine.inject_soul("正文", profile_name="dongyuhui", style_db=db)
    assert result["personalized_content"].startswith("就像正文")
    assert "改前缀" not in result["personalized_content"]
    assert "prefix" not in result["soul_profile"]


@pytest.mark.asyncio
async def test_unknown_profile_still_rejected():
    """没有的画像仍必须报错，不能静默走默认。"""
    engine = SoulInjectionEngine()
    with pytest.raises(ValueError, match="未找到灵魂画像"):
        await engine.inject_soul("正文", profile_name="__nope__", style_db=_FakeStyleDB({}))


def test_soul_engine_default_fallback_mode(monkeypatch):
    """Soul engine defaults to fallback mode (_mock=False)."""
    monkeypatch.delenv("AI_INTEGRATION_MODE", raising=False)
    monkeypatch.delenv("AI_INTEGRATION_MODE_SOUL_INJECTION", raising=False)
    engine = SoulInjectionEngine()
    assert engine._mock is False
    assert "fallback" in engine._mock_reason.lower()


@pytest.mark.asyncio
async def test_inject_soul_mock_mode():
    """Mock mode should route to mock and return content."""
    engine = SoulInjectionEngine()
    engine._mock = True
    engine._mock_reason = "test mock"
    result = await engine.inject_soul("测试内容")
    assert result["success"] is True
    assert result["mode"] == "mock"
    assert result["personalized_content"]


@pytest.mark.asyncio
async def test_inject_soul_fallback_when_real_unavailable(monkeypatch):
    """Fallback mode should switch to mock when real engine is unavailable."""
    monkeypatch.setenv("AI_INTEGRATION_MODE_SOUL_INJECTION", "fallback")
    monkeypatch.setenv("SOUL_ENGINE_AVAILABLE", "false")
    engine = SoulInjectionEngine()

    result = await engine.inject_soul("测试内容")
    assert result["success"] is True
    assert result["mode"] == "fallback"
    assert engine._mock is True


@pytest.mark.asyncio
async def test_inject_soul_real_when_available(monkeypatch):
    """Real mode should use real path when engine is available."""
    monkeypatch.setenv("AI_INTEGRATION_MODE_SOUL_INJECTION", "real")
    monkeypatch.setenv("SOUL_ENGINE_AVAILABLE", "true")
    engine = SoulInjectionEngine()

    result = await engine.inject_soul("测试内容")
    assert result["success"] is True
    assert result["mode"] == "real"


@pytest.mark.asyncio
async def test_inject_soul_real_returns_error_when_unavailable(monkeypatch):
    """Real mode should return explicit error when real engine is unavailable."""
    monkeypatch.setenv("AI_INTEGRATION_MODE_SOUL_INJECTION", "real")
    monkeypatch.setenv("SOUL_ENGINE_AVAILABLE", "false")
    engine = SoulInjectionEngine()

    result = await engine.inject_soul("测试内容")
    assert result["success"] is False
    assert result["mode"] == "real"
    assert "unavailable" in result["error"].lower()
