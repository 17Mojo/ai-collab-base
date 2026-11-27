"""N211：假的 /api/generate-studio 不能再返回「成功」的假产物。

2026-11-26 实测：这条路由把 size_mb 写死、直接回 status=completed，
下载端点则永远 501。它从未产出过任何文件，却在 OpenAPI 公开暴露、
UAT 文档推荐。本轮按用户决策改成 410 Gone + 迁移指引：

* 老调用方拿到 410 而不是突然 404，detail 里能直接找到真接口；
* 任何「假装成功」的回归都会被这组用例抓住。
"""

from __future__ import annotations

import sys
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

_BACKEND = Path(__file__).resolve().parents[2] / "local-backend"
if str(_BACKEND) not in sys.path:
    sys.path.insert(0, str(_BACKEND))

from app.api import executor  # noqa: E402

app = FastAPI()
app.include_router(executor.router, prefix="/api")
client = TestClient(app)

_REAL_API = "/api/notebooklm/generate"


def test_generate_studio_returns_410_not_fake_success():
    resp = client.post(
        "/api/generate-studio",
        json={"content": "x", "artifacts": ["audio"], "focus": "t"},
    )
    assert resp.status_code == 410, resp.text
    body = resp.json()
    # detail 里提到「此前回 status=completed」是解释历史，不算假成功；
    # 要钉的是响应体本身不再有这些字段（老调用方曾经靠它们判断成功）。
    assert set(body) == {"detail"}, body
    assert "completed" not in body or "此前" in body["detail"]
    assert "size_mb" not in body


def test_generate_studio_detail_points_to_real_api():
    resp = client.post("/api/generate-studio", json={"artifacts": ["audio"]})
    detail = resp.json()["detail"]
    assert _REAL_API in detail
    assert "/api/notebooklm/status/" in detail
    assert "/api/notebooklm/download/" in detail


def test_legacy_download_returns_410_with_same_guidance():
    resp = client.get("/api/studio/download/studio-123/audio")
    assert resp.status_code == 410, resp.text
    assert _REAL_API in resp.json()["detail"]


def test_routes_are_marked_deprecated_in_openapi():
    schema = client.get("/openapi.json").json()
    post = schema["paths"]["/api/generate-studio"]["post"]
    get = schema["paths"]["/api/studio/download/{artifact_id}/{artifact_type}"]["get"]
    assert post.get("deprecated") is True
    assert get.get("deprecated") is True


def test_uat_scenarios_no_longer_recommend_fake_endpoint():
    doc = (
        Path(__file__).resolve().parents[2]
        / "tests"
        / "uat"
        / "UAT_SCENARIOS.md"
    ).read_text()
    assert "后端 API `/api/generate-studio` 可用" not in doc
    assert _REAL_API in doc
