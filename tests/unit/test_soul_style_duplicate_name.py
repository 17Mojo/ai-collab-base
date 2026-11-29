"""
H-07（2026-11-29）：自定义风格重名必须回明确的 409，而不是冒泡成 500
让前端误报「服务端错误」。

修复前 soul.py 的 create_custom_style 只 catch ValueError；style_db.create_style
用裸 INSERT，重名撞 PRIMARY KEY(name) 抛 sqlite3.IntegrityError，没被接住。
"""

from __future__ import annotations

import sqlite3
import sys
from pathlib import Path

_BACKEND = Path(__file__).resolve().parents[2] / "local-backend"
if str(_BACKEND) not in sys.path:
    sys.path.insert(0, str(_BACKEND))

import pytest  # noqa: E402
from fastapi import HTTPException  # noqa: E402

from app.api.soul import StyleCreateRequest, create_custom_style  # noqa: E402


class _IntegrityErrorDB:
    """模仿重名：create_style 撞 PRIMARY KEY 抛 IntegrityError。"""

    def create_style(self, data):
        raise sqlite3.IntegrityError("UNIQUE constraint failed: custom_styles.name")


class _ValueErrorDB:
    def create_style(self, data):
        raise ValueError("Cannot overwrite preset style: demo")


class _OkDB:
    def create_style(self, data):
        return {
            "name": data["name"],
            "display_name": data.get("display_name", data["name"]),
            "prefix": data.get("prefix", ""),
            "suffix": data.get("suffix", ""),
            "tone": data.get("tone", ""),
            "keywords": data.get("keywords", []),
            "is_preset": False,
        }


@pytest.mark.asyncio
async def test_duplicate_name_returns_409_not_500(monkeypatch):
    monkeypatch.setattr("app.api.soul.get_style_db", lambda: _IntegrityErrorDB())
    req = StyleCreateRequest(name="dup", prefix="p", suffix="s")
    with pytest.raises(HTTPException) as exc:
        await create_custom_style(req)
    assert exc.value.status_code == 409, "重名必须是 409 冲突，不能是 500"
    assert "已存在" in str(exc.value.detail)
    assert "dup" in str(exc.value.detail)


@pytest.mark.asyncio
async def test_value_error_still_400(monkeypatch):
    """预设风格保护的 ValueError 不能被新的 IntegrityError catch 改变语义。"""
    monkeypatch.setattr("app.api.soul.get_style_db", lambda: _ValueErrorDB())
    req = StyleCreateRequest(name="demo", prefix="p", suffix="s")
    with pytest.raises(HTTPException) as exc:
        await create_custom_style(req)
    assert exc.value.status_code == 400


@pytest.mark.asyncio
async def test_normal_create_still_succeeds(monkeypatch):
    """正常创建不能被新 catch 误伤。"""
    monkeypatch.setattr("app.api.soul.get_style_db", lambda: _OkDB())
    req = StyleCreateRequest(name="ok", prefix="p", suffix="s")
    result = await create_custom_style(req)
    assert result.name == "ok"
