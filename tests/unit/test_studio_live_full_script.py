"""真机验收脚本的登录态前提：CDP 刷新必须发生在可用性探测之前。

2026-11-27 slides 补跑踩过：脚本先查 `describe_availability` 拿到 `expired`
就中止，`--cdp-url` 的刷新写在循环里根本没机会执行，看起来像「限流还没过」
其实是脚本顺序错了。这组用例把顺序钉住，并验证刷新失败时不会带着旧凭据往下跑。
"""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest

_ROOT = Path(__file__).resolve().parents[2]
_SCRIPT = _ROOT / "scripts" / "studio_live_full.py"


@pytest.fixture
def script():
    spec = importlib.util.spec_from_file_location("studio_live_full_under_test", _SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _argv(*extra: str):
    return ["studio_live_full.py", "--yes", "--only", "mindmap", *extra]


def test_cdp_refresh_precedes_availability_probe(monkeypatch, script):
    calls: list[tuple] = []

    monkeypatch.setenv("STUDIO_TEST_NOTEBOOK_ID", "fake-notebook")
    monkeypatch.setattr(sys, "argv", _argv("--cdp-url", "http://cdp.invalid:18800"))
    monkeypatch.setattr(script, "_refresh_login", lambda url: calls.append(("refresh", url)) or True)

    def fake_availability(timeout=60):
        calls.append(("availability", timeout))
        return {"ready": True, "login_state": "authenticated", "reason": ""}

    def fake_create(*args, **kwargs):
        calls.append(("create",))
        raise RuntimeError("在提交前停下即可，不碰真机")  # noqa: TRY002

    monkeypatch.setattr(script.nlm_studio, "describe_availability", fake_availability)
    monkeypatch.setattr(script.nlm_studio, "create_artifact", fake_create)

    script.main()

    assert calls[:2] == [
        ("refresh", "http://cdp.invalid:18800"),
        ("availability", 60),
    ]
    assert ("create",) in calls  # 刷新后确实往下走了，不是提前 return


def test_failed_cdp_refresh_aborts_before_probe(monkeypatch, script):
    calls: list[tuple] = []

    monkeypatch.setenv("STUDIO_TEST_NOTEBOOK_ID", "fake-notebook")
    monkeypatch.setattr(sys, "argv", _argv("--cdp-url", "http://cdp.invalid:18800"))
    monkeypatch.setattr(script, "_refresh_login", lambda url: calls.append(("refresh", url)) or False)

    def forbidden(*args, **kwargs):
        raise AssertionError("刷新失败后不应探测可用性，也不应提交")

    monkeypatch.setattr(script.nlm_studio, "describe_availability", forbidden)
    monkeypatch.setattr(script.nlm_studio, "create_artifact", forbidden)

    assert script.main() == 1
    assert calls == [("refresh", "http://cdp.invalid:18800")]
