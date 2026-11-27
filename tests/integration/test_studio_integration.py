"""
集成测试: NotebookLM Studio 产物生成

测试 Chrome Extension 通过 Backend API 生成 Studio 多模态产物
"""

import os
from pathlib import Path

import pytest

# 尝试导入 Backend API 客户端
try:
    import httpx

    BACKEND_AVAILABLE = True
except ImportError:
    BACKEND_AVAILABLE = False

try:
    backend_path = Path(__file__).resolve().parents[2] / "local-backend"
    if str(backend_path) not in __import__("sys").path:
        __import__("sys").path.insert(0, str(backend_path))

    SETTINGS_AVAILABLE = True
except ImportError:
    SETTINGS_AVAILABLE = False

NOTEBOOK_ID = "test-studio-integration-notebook"
# BASE_URL 可用环境变量覆盖：本机 8000 长期被外项目（ComfyUI）占用，
# 固定端口会让这组测试永远 skip 或打错服务（N12）。
# CI 与本地真跑时设 STUDIO_TEST_BASE_URL 指向本仓后端实际端口即可。
BACKEND_URL = os.environ.get("STUDIO_TEST_BASE_URL", "http://127.0.0.1:8000")

# Check if backend is reachable
import socket
import urllib.request

BACKEND_REACHABLE = False
try:
    # 既要能 TCP 连接，又要确认端点上跑的**是本仓后端**——不是端口上有个 HTTP 服务就算。
    from urllib.parse import urlparse

    _parsed = urlparse(BACKEND_URL)
    _host, _port = _parsed.hostname or "127.0.0.1", _parsed.port or 80
    s = socket.create_connection((_host, _port), timeout=0.5)
    s.close()
    # 身份判据取本仓真实的响应体标识：
    #   - 路径探 `/health`（本仓 health.router 挂在无 prefix 的 `app.include_router`，
    #     见 main.py:205；本仓**没有** `/api/health`）
    #   - 标识认 `"prompt-pack-api"`（health.py:24 的 `service` 字段）
    #
    # 此前这里探 `/api/health`（本仓没这条路由）且判据是
    # `"ai-collab" in body or r.status == 200`：`ai-collab` 永不匹配本仓响应，
    # `or r.status == 200` 又让**任何**占着 8000 的服务都算「后端可达」⇒
    # 8000 被别的项目占着时，4 条 Studio 测试会去打一个没有
    # `/api/notebooklm/*` 的应用，恒红 404 而不是跳过。
    req = urllib.request.Request(BACKEND_URL.rstrip("/") + "/health")
    with urllib.request.urlopen(req, timeout=1) as r:
        body = r.read().decode(errors="ignore")
        BACKEND_REACHABLE = "prompt-pack-api" in body
except Exception:
    BACKEND_REACHABLE = False


@pytest.fixture
def client():
    """HTTP 客户端 fixture"""
    if not BACKEND_AVAILABLE:
        pytest.skip("httpx not installed")
    # trust_env=False 必须显式关：httpx 默认吃 http_proxy/https_proxy 环境变量，
    # localhost 请求会被发成代理 absolute-form（`POST http%3A//...`），路由 404——
    # 表现为「同 client 首个请求 200、后续全 404」，实为客户端环境污染而非后端缺陷
    # （2026-11-09 N12 真跑实锤，uvicorn 访问日志可见畸形请求行）。
    return httpx.Client(base_url=BACKEND_URL, timeout=30.0, trust_env=False)


@pytest.fixture
def bridge_js_path():
    """Bridge JS 文件路径"""
    path = (
        Path(__file__).resolve().parents[2]
        / "chrome-extension"
        / "src"
        / "background"
        / "notebooklm-packexecutor-bridge.js"
    )
    if not path.exists():
        pytest.skip("Bridge JS file not found")
    return path


@pytest.fixture
def service_worker_path():
    """Service Worker JS 文件路径"""
    path = Path(__file__).resolve().parents[2] / "chrome-extension" / "src" / "background" / "service-worker.js"
    if not path.exists():
        pytest.skip("Service Worker JS file not found")
    return path


@pytest.fixture
def popup_html_path():
    """Popup HTML 文件路径"""
    path = Path(__file__).resolve().parents[2] / "chrome-extension" / "public" / "popup.html"
    if not path.exists():
        pytest.skip("Popup HTML file not found")
    return path


class TestStudioUI:
    """测试 Studio UI 组件存在"""

    def test_popup_has_studio_panel(self, popup_html_path):
        """Popup HTML 包含 Studio 面板"""
        content = popup_html_path.read_text()
        assert 'id="studio-panel"' in content
        assert 'id="studio-audio"' in content
        assert 'id="studio-video"' in content
        assert 'id="studio-slides"' in content
        # N212：后端 7 种类型必须在 UI 全有入口。此前这里只断言 3 种，
        # 于是「后端支持但 UI 不可达」的 4 种从没人发现。
        for ctype in ("infographic", "mindmap", "flashcards", "briefing"):
            assert f'id="studio-{ctype}"' in content, f"{ctype} 没有 UI 入口"
        assert 'id="generate-studio-btn"' in content
        assert 'id="studio-focus-text"' in content
        assert 'id="studio-status"' in content

    def test_popup_js_has_generate_function(self):
        """Popup JS 包含 generateStudioArtifacts 函数"""
        popup_js = Path(__file__).resolve().parents[2] / "chrome-extension" / "public" / "popup.js"
        content = popup_js.read_text()
        assert "GENERATE_STUDIO_ARTIFACTS" in content
        assert "generateStudioArtifacts" in content
        assert "getSelectedStudioTypes" in content
        assert "displayStudioStatus" in content


class TestServiceWorkerIntegration:
    """测试 Service Worker 消息处理"""

    def test_service_worker_handles_studio_message(self, service_worker_path):
        """Service Worker 处理 GENERATE_STUDIO_ARTIFACTS 消息"""
        content = service_worker_path.read_text()
        assert "GENERATE_STUDIO_ARTIFACTS" in content
        assert "NotebookLMPackExecutorBridge" in content
        assert "generateArtifact" in content

    def test_service_worker_imports_bridge(self, service_worker_path):
        """Service Worker 导入 Bridge 模块"""
        content = service_worker_path.read_text()
        assert "notebooklm-packexecutor-bridge.js" in content


class TestBridgeRealCall:
    """测试 Bridge 真实调用实现"""

    def test_bridge_has_wait_for_completion(self, bridge_js_path):
        """Bridge 包含 _waitForArtifactCompletion 方法"""
        content = bridge_js_path.read_text()
        assert "_waitForArtifactCompletion" in content

    def test_bridge_has_get_download_url(self, bridge_js_path):
        """Bridge 包含 _getDownloadUrl 方法"""
        content = bridge_js_path.read_text()
        assert "_getDownloadUrl" in content

    def test_bridge_generate_sends_focus_and_language(self, bridge_js_path):
        """Bridge generateArtifact 发送 focus 和 language 参数"""
        content = bridge_js_path.read_text()
        assert "options.focus" in content
        assert "options.language" in content

    def test_bridge_polls_status_endpoint(self, bridge_js_path):
        """Bridge 轮询 /status/ 端点"""
        content = bridge_js_path.read_text()
        assert "/api/notebooklm/status/" in content

    def test_bridge_has_download_url_endpoint(self, bridge_js_path):
        """Bridge 包含 download-url 端点"""
        content = bridge_js_path.read_text()
        assert "/api/notebooklm/download-url/" in content


# ─────────────────────────────────────────────────────────────────────────────
# D. 端点契约（离线：TestClient + monkeypatch）
# ─────────────────────────────────────────────────────────────────────────────
#
# 这一组**不需要后端进程、不需要出网**，所以它平时真的在跑。
#
# 为什么要把原来的「后端没启动就 skip」改掉：那 6 条长期是 skip 的，
# 也就是说 `/generate` 恒回 mock 这件事，没有任何一条测试在看着。
# 换成 monkeypatch 之后，契约本身（success 必须带真 id / 失败必须带 reason）
# 就变成了每次都会执行的断言。

REPO_ROOT = Path(__file__).resolve().parents[2]


def _code_only(src: str) -> str:
    """剥掉注释与字符串字面量（含 docstring），只留可执行代码的 token 串

    静态闸用它区分「注释里提到某标识符」与「代码里真的用它」。裸子串或行首
    正则都做不到这件事：前者会把解释历史的注释判成回退，后者漏掉
    `foo = get_mock_knowledge(x)` 这种写法。
    """
    import io
    import tokenize

    kept = [
        tok.string
        for tok in tokenize.generate_tokens(io.StringIO(src).readline)
        if tok.type not in (tokenize.COMMENT, tokenize.STRING)
    ]
    return " ".join(kept)


def _import_router():
    """导入本仓的 notebooklm 路由模块。

    `app.api.__init__` 会连带导入 packs（它要 `ai_collab`），所以两个路径都要在。
    """
    import sys

    for p in (str(REPO_ROOT), str(REPO_ROOT / "local-backend")):
        if p not in sys.path:
            sys.path.insert(0, p)
    from app.api import notebooklm as mod

    return mod


@pytest.fixture
def api(monkeypatch):
    """返回 (TestClient, 模块, monkeypatch)，用来打端点并替换 CLI 调用。"""
    pytest.importorskip("fastapi")
    pytest.importorskip("starlette.testclient")
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    mod = _import_router()
    app = FastAPI()
    app.include_router(mod.router, prefix="/api/notebooklm")
    return TestClient(app), mod


class TestStudioEndpointContract:
    """`/generate` `/status` `/download` 的契约（不依赖后端进程与网络）"""

    def test_generate_success_carries_real_id(self, api, monkeypatch):
        """成功 ⇒ 真 artifact_id + mode=real + 绝对下载地址"""
        client, mod = api
        record = mod.nlm_studio.ArtifactRecord(
            artifact_id="9f1c0d2e-aaaa-bbbb-cccc-1234567890ab",
            notebook_id="d2b04caa-257a-4aad-82b0-f58c28e0dad5",
            content_type="audio",
            status="queued",
        )
        monkeypatch.setattr(mod.nlm_studio, "create_artifact", lambda *a, **k: record)

        r = client.post(
            "/api/notebooklm/generate",
            json={"content_type": "audio", "notebook_id": record.notebook_id},
        )
        assert r.status_code == 200
        body = r.json()
        assert body["success"] is True
        assert body["mode"] == "real", "真产物不许被标成 mock"
        assert body["artifact_id"] == record.artifact_id, "id 必须是 CLI 给的那个"
        assert body["status"] == "queued", "只提交，不等完成"
        # 下载地址必须是绝对 http(s)：扩展页面里解析相对路径会变成 chrome-extension://
        assert body["download_url"].startswith("http")
        assert record.artifact_id in body["download_url"]

    def test_generate_failure_has_no_fake_id_and_keeps_reason(self, api, monkeypatch):
        """失败 ⇒ 不造 id、不假装成功、reason 要说清下一步做什么"""
        client, mod = api

        def boom(*a, **k):
            raise mod.nlm_studio.NlmStudioError(
                mod.nlm_studio.REASON_NOT_AUTHENTICATED, "cookie 过期"
            )

        monkeypatch.setattr(mod.nlm_studio, "create_artifact", boom)

        r = client.post(
            "/api/notebooklm/generate",
            json={"content_type": "audio", "notebook_id": "whatever"},
        )
        # 刻意回 200：调用方需要结构化原因，回 5xx 会让 body 被丢掉
        assert r.status_code == 200
        body = r.json()
        assert body["success"] is False
        assert body["artifact_id"] == "", "失败时绝不能用时间戳造一个假 id"
        assert body["mode"] == "unavailable", "不许把失败说成 mock"
        assert body["reason"] == "not-authenticated"
        assert "nlm login" in body["error"], f"要说清怎么自救，实际 {body['error']}"

    def test_generate_rejects_unknown_content_type(self, api):
        """错误路径：非法 content_type 必须 400 拒绝"""
        client, _ = api
        r = client.post(
            "/api/notebooklm/generate",
            json={"content_type": "not-a-real-type", "notebook_id": "x"},
        )
        assert r.status_code == 400
        assert "Invalid content_type" in str(r.json().get("detail", ""))

    def test_status_of_unknown_artifact_is_200_found_false(self, api):
        """台账里没有这个 id ⇒ 200 + found:false（不是 404）

        桥接层把 `/status/` 的 404 读作「这个端点不存在」，若继续用 404 表示
        「id 不存在」，就会报出「真实生成没实现」这种彻底误导的话。
        """
        client, _ = api
        r = client.get("/api/notebooklm/status/00000000-0000-0000-0000-000000000000")
        assert r.status_code == 200
        body = r.json()
        assert body["found"] is False
        assert body["reason"] == "not-found"

    def test_status_completed_reflects_cli(self, api, monkeypatch):
        """状态来自 CLI，不是预设值"""
        client, mod = api
        record = mod.nlm_studio.ArtifactRecord(
            artifact_id="aid-1", notebook_id="nb-1", content_type="slides", status="queued"
        )
        monkeypatch.setattr(mod.nlm_studio, "load_record", lambda _id: record)

        def done(rec):
            rec.status = rec.raw_status = "completed"
            return rec

        monkeypatch.setattr(mod.nlm_studio, "refresh_status", done)

        body = client.get("/api/notebooklm/status/aid-1").json()
        assert body["found"] is True
        assert body["status"] == "completed"
        assert body["content_type"] == "slides"
        assert body["download_url"].startswith("http")

    def test_download_unknown_artifact_is_404(self, api):
        """不认识这个 id ⇒ 404，并且说清是「不认识」而不是「后端坏了」"""
        client, _ = api
        r = client.get("/api/notebooklm/download/00000000-0000-0000-0000-000000000000")
        assert r.status_code == 404
        assert "artifact_id" in str(r.json().get("detail", ""))

    def test_download_returns_real_bytes(self, api, monkeypatch):
        """已完成 ⇒ 真的返回文件字节与正确 mime/文件名（此前回的是 JSON 描述）"""
        import shutil
        import tempfile

        client, mod = api
        # 刻意不用 pytest 的 `tmp_path`：它在某些沙箱环境里会因 tmpdir 工厂
        # 建目录冲突而让**所有**用例一起报错（实测 FileExistsError:
        # pytest-of-unknown）。这条测试只需要一个临时目录，自己建更稳。
        workdir = tempfile.mkdtemp(prefix="nlm-dl-test-")
        try:
            f = Path(workdir) / "aid-file.m4a"
            f.write_bytes(b"\x00\x00\x00\x20ftypM4A fake-audio-bytes")

            record = mod.nlm_studio.ArtifactRecord(
                artifact_id="aid-file", notebook_id="nb-1", content_type="audio", status="queued"
            )
            monkeypatch.setattr(mod.nlm_studio, "load_record", lambda _id: record)

            def done(rec):
                rec.status = rec.raw_status = "completed"
                return rec

            monkeypatch.setattr(mod.nlm_studio, "refresh_status", done)
            monkeypatch.setattr(mod.nlm_studio, "ensure_download", lambda rec: f)

            r = client.get("/api/notebooklm/download/aid-file")
            assert r.status_code == 200
            assert r.content == f.read_bytes(), "必须是真的文件内容"
            assert r.headers["content-type"].startswith("audio/"), r.headers.get("content-type")
            assert "aid-file.m4a" in r.headers.get("content-disposition", "")
        finally:
            shutil.rmtree(workdir, ignore_errors=True)

    def test_download_when_still_running_is_425(self, api, monkeypatch):
        """还在生成 ⇒ 425 Too Early + 说清「稍后再点」，不许报成失败"""
        client, mod = api
        monkeypatch.setenv("NLM_DOWNLOAD_WAIT", "0")

        record = mod.nlm_studio.ArtifactRecord(
            artifact_id="aid-wait", notebook_id="nb-1", content_type="audio"
        )
        monkeypatch.setattr(mod.nlm_studio, "load_record", lambda _id: record)
        # 永远 queued
        monkeypatch.setattr(mod.nlm_studio, "refresh_status", lambda rec: rec)

        r = client.get("/api/notebooklm/download/aid-wait")
        assert r.status_code == 425, f"实际 {r.status_code}"
        detail = str(r.json().get("detail", ""))
        assert "仍在生成" in detail
        assert "稍后再点" in detail, "要告诉用户这条链接还有效"

    def test_notebook_status_is_not_hardcoded(self, api, monkeypatch):
        """`source_count` 必须来自 CLI，不许是写死的 17"""
        client, mod = api
        monkeypatch.setattr(
            mod.nlm_studio,
            "get_notebook_info",
            lambda nb: {"notebook_id": nb, "title": "T", "source_count": 42},
        )
        body = client.get("/api/notebooklm/notebook/nb-x/status").json()
        assert body["found"] is True
        assert body["source_count"] == 42, "写死的数字比没有端点更坏"

    def test_notebook_status_unavailable_says_so(self, api, monkeypatch):
        client, mod = api

        def boom(_nb):
            raise mod.nlm_studio.NlmStudioError(mod.nlm_studio.REASON_NETWORK_ERROR, "502")

        monkeypatch.setattr(mod.nlm_studio, "get_notebook_info", boom)
        body = client.get("/api/notebooklm/notebook/nb-x/status").json()
        assert body["found"] is False
        assert body["status"] == "unavailable"
        assert body["reason"] == "network-error"


# ─────────────────────────────────────────────────────────────────────────────
# D2. `/query` 的契约（N206 第 2 条）
# ─────────────────────────────────────────────────────────────────────────────
#
# 与 Studio 同类的第二个出口：`query_notebooklm` 此前在**每一条**失败分支上都
# `return get_mock_knowledge(query)` —— 一张写死的「小红书创作原则」表，问什么都
# 答它，而 `mode:"mock"` 是唯一线索。上层把它当知识注入 prompt，产出看着有依据。
#
# 这一组钉的是「拿不到就说拿不到」：`success:false` + 空 `response` + `reason`。


class TestQueryEndpointContract:
    """`/query` `/batch-query` 不许用编造的原文冒充知识"""

    def test_query_success_is_real_answer(self, api, monkeypatch):
        client, mod = api
        monkeypatch.setattr(
            mod.nlm_studio,
            "query_notebook",
            lambda nb, q, **k: {
                "answer": "三大组件是 Chrome Extension、Local Backend、NotebookLM [1]。",
                "question": q,
                "conversation_id": "conv-1",
                "sources": ["7768d66f-c678-4e32-8d17-5d9e1f2e8510"],
                "references": [],
            },
        )

        body = client.post(
            "/api/notebooklm/query",
            json={"notebook_id": "nb-1", "query": "有哪三大组件"},
        ).json()

        assert body["success"] is True
        assert body["mode"] == "real", "真答案不许被标成 mock"
        assert body["response"].startswith("三大组件")
        assert body["sources"] == ["7768d66f-c678-4e32-8d17-5d9e1f2e8510"]
        assert body["conversation_id"] == "conv-1"

    def test_query_failure_has_no_fabricated_answer(self, api, monkeypatch):
        client, mod = api

        def boom(nb, q, **k):
            raise mod.nlm_studio.NlmStudioError(mod.nlm_studio.REASON_NOT_AUTHENTICATED, "cookie 过期")

        monkeypatch.setattr(mod.nlm_studio, "query_notebook", boom)

        r = client.post("/api/notebooklm/query", json={"notebook_id": "nb-1", "query": "随便问问"})
        assert r.status_code == 200
        body = r.json()
        assert body["success"] is False
        assert body["mode"] == "unavailable"
        assert body["response"] == "", "查不到就必须是空，不许填一段写死的文本"
        assert body["reason"] == "not-authenticated"
        # 旧实现在这里会返回「小红书知识型内容创作原则」
        assert "小红书" not in body["response"]
        assert "小红书" not in body["error"]

    def test_batch_query_reports_per_item_outcome(self, api, monkeypatch):
        """一条成功一条失败时，两条各自表态 —— 不许整批看起来都成功"""
        client, mod = api
        calls = {"n": 0}

        def flaky(nb, q, **k):
            calls["n"] += 1
            if calls["n"] == 1:
                return {"answer": "真答案", "question": q, "conversation_id": "", "sources": [], "references": []}
            raise mod.nlm_studio.NlmStudioError(mod.nlm_studio.REASON_CLI_FAILED, "boom")

        monkeypatch.setattr(mod.nlm_studio, "query_notebook", flaky)

        items = client.post(
            "/api/notebooklm/batch-query",
            json=[
                {"notebook_id": "nb-1", "query": "q1"},
                {"notebook_id": "nb-1", "query": "q2"},
            ],
        ).json()

        assert [i["success"] for i in items] == [True, False]
        assert items[0]["response"] == "真答案"
        assert items[1]["response"] == ""
        assert items[1]["reason"] == "cli-failed"

    def test_no_hardcoded_knowledge_remains_in_source(self):
        """静态守卫：`get_mock_knowledge` 不许再被任何路径自动调用

        这条是回归闸。修好行为之后，最容易发生的回退是「某个分支又加一句
        `return get_mock_knowledge(...)`」。

        判据不能用裸子串，也不能用行首正则：
        - 裸子串会把模块 docstring 里那句「每一条失败分支都
          `return get_mock_knowledge(query)`」判成回退 —— 闸不该要求后来者
          删掉对历史的解释；
        - 行首正则漏 `foo = get_mock_knowledge(x)` 这类写法（`=` 不在行首）。

        所以先用 `tokenize` 把注释与字符串字面量整体剥掉，再在**剩下的可执行
        代码**里查标识符。这样「提到」与「真的用」被结构性地分开了，与书写
        姿势无关。
        """
        path = REPO_ROOT / "local-backend" / "app" / "api" / "notebooklm.py"
        src = path.read_text(encoding="utf-8")
        assert "get_mock_knowledge" not in _code_only(src), (
            "get_mock_knowledge 又出现在可执行代码里 —— "
            "拿不到知识就该诚实失败，不许拿硬编码顶替"
        )


# ─────────────────────────────────────────────────────────────────────────────
# E. 真机端到端（默认跳过）
# ─────────────────────────────────────────────────────────────────────────────
#
# 要真跑，先 `nlm login`，然后：
#   STUDIO_TEST_NOTEBOOK_ID=<真实笔记本 id> python3 -m pytest tests/integration/test_studio_integration.py -k live
# 全 7 种类型都跑（每种消耗一次配额，合计约 15–25 分钟）：
#   STUDIO_TEST_NOTEBOOK_ID=<id> STUDIO_TEST_TYPES=all python3 -m pytest tests/integration/test_studio_integration.py -k live
# 只跑指定几种：
#   STUDIO_TEST_NOTEBOOK_ID=<id> STUDIO_TEST_TYPES=mindmap,flashcards python3 -m pytest ... -k live
#
# 为什么不给默认 id：这条会**消耗真实生成配额**（audio brief/short 约 2–3 分钟，
# video 更长）。给个默认 id 就等于让每次跑测试都往用户账号里塞产物。
# 为什么默认只跑 audio：2026-11-26 之前这个类**只测 audio 一种**，其余 6 种
# 从没有过真机信号。补全时不能顺手把默认改成全跑 —— 那会让「跑一次 live」
# 从 3 分钟变成 20+ 分钟并烧 7 次配额，实际后果是没人再跑。

LIVE_NOTEBOOK_ID = os.environ.get("STUDIO_TEST_NOTEBOOK_ID", "")

# 每种类型的真机参数、产物最小字节数、等待上限。
#
# 参数**不能统一给**：mindmap 没有 --language、briefing 的 format 带空格、
# flashcards 用 style 位承载 difficulty、video 的 style=custom 还必须带
# --style-prompt（本条 2026-11-26 实测：缺了它 CLI 直接拒，且生成侧
# ignored 为空，见台账 N209）。统一模板拼出来的命令会以 `No such option`
# 失败，而失败发生在生成那一刻、离改代码的人很远。
#
# min_bytes 只验「不是空壳」，不验内容质量 —— 具体内容需要人听/看一遍。
# 数取保守下限：产物结构不同，json 天然比音视频小两个数量级。
LIVE_CASES: dict[str, dict] = {
    "audio": {
        "payload": {"format": "brief", "length": "short", "language": "zh-CN"},
        "min_bytes": 10_000,
        "wait": 600,
    },
    "video": {
        "payload": {"format": "brief"},
        "min_bytes": 50_000,
        "wait": 1200,
    },
    "slides": {
        "payload": {"format": "detailed_deck", "length": "short", "language": "zh-CN"},
        "min_bytes": 5_000,
        "wait": 600,
    },
    "infographic": {
        "payload": {"orientation": "landscape", "language": "zh-CN"},
        "min_bytes": 5_000,
        "wait": 600,
    },
    "mindmap": {
        "payload": {},
        "min_bytes": 100,
        "wait": 300,
    },
    "flashcards": {
        # difficulty 走 style 位（UI 没有独立难度控件）
        "payload": {"style": "easy"},
        "min_bytes": 100,
        "wait": 300,
    },
    "briefing": {
        "payload": {"format": "Study Guide", "language": "zh-CN"},
        "min_bytes": 100,
        "wait": 600,
    },
}


def _live_selected_types() -> list[str]:
    """按 STUDIO_TEST_TYPES 解析要真跑的类型。未设时只跑 audio。"""
    raw = (os.environ.get("STUDIO_TEST_TYPES") or "audio").strip()
    if raw.lower() == "all":
        return list(LIVE_CASES)
    picked = [t.strip() for t in raw.split(",") if t.strip()]
    unknown = [t for t in picked if t not in LIVE_CASES]
    if unknown:
        raise ValueError(f"STUDIO_TEST_TYPES 里有未知类型 {unknown}；可选 {list(LIVE_CASES)}")
    return picked or ["audio"]


@pytest.mark.live
@pytest.mark.skipif(not LIVE_NOTEBOOK_ID, reason="未设 STUDIO_TEST_NOTEBOOK_ID（会消耗真实配额）")
class TestStudioLive:
    """真机：提交 → 轮询 → 下载，全走 nlm CLI

    参数化覆盖 CONTENT_TYPE_SPECS 的全部 7 种类型。默认只跑 audio
    （见文件头 LIVE_CASES 上的说明），STUDIO_TEST_TYPES=all 才全跑。
    """

    @pytest.mark.parametrize("content_type", _live_selected_types())
    def test_full_loop(self, content_type):
        pytest.importorskip("fastapi")
        from fastapi import FastAPI
        from fastapi.testclient import TestClient

        case = LIVE_CASES[content_type]
        mod = _import_router()
        app = FastAPI()
        app.include_router(mod.router, prefix="/api/notebooklm")
        client = TestClient(app)

        payload = {
            "content_type": content_type,
            "notebook_id": LIVE_NOTEBOOK_ID,
            "focus": "端到端自检",
            **case["payload"],
        }
        gen = client.post("/api/notebooklm/generate", json=payload)
        body = gen.json()
        assert body["success"] is True, f"{content_type}: {body}"
        assert body["mode"] == "real", f"{content_type} 落到了 {body['mode']}"
        artifact_id = body["artifact_id"]
        assert artifact_id and not artifact_id.startswith("mock-"), "不许是造出来的 id"

        # 生成侧说不清的丢弃项要在回执里点名（N169 同族：不静默）
        assert "ignored_options" in body, "回执必须带 ignored_options，哪怕是空"

        import time

        deadline = time.time() + case["wait"]
        status = None
        while time.time() < deadline:
            status = client.get(f"/api/notebooklm/status/{artifact_id}").json()["status"]
            if status in ("completed", "failed"):
                break
            time.sleep(10)
        assert status == "completed", f"{content_type}: {case['wait']}s 内最终状态 {status}"

        dl = client.get(f"/api/notebooklm/download/{artifact_id}")
        assert dl.status_code == 200, f"{content_type}: 下载 HTTP {dl.status_code}"
        assert len(dl.content) > case["min_bytes"], (
            f"{content_type}: 只有 {len(dl.content)} 字节（下限 {case['min_bytes']}，"
            f"只验不是空壳）"
        )
