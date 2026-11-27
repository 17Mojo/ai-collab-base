"""
NotebookLM API Router
NotebookLM 知识查询集成

## 两个端点都走 `nlm` CLI，都不再有「假数据」这一档

2026-11-26 之前这里有两处「不报错的假成功」：

- `/generate`：恒回 `success:true` + `artifact_id:"mock-<type>-<ts>"` + `mode:"mock"`；
- `/query`：每一条失败分支都 `return get_mock_knowledge(query)` —— 一份写死的
  「小红书创作原则」，问什么都答它，而调用方只看得到 `mode:"mock"`。

两者是同一类病：**产出看起来有依据，实际是硬编码**。现在都换成真调用
（`nlm studio` / `nlm notebook query`），失败就带 reason 说清为什么。
"""

import asyncio
import os
import time

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel

from app.core import nlm_studio

router = APIRouter()

# 默认笔记本（调用方不传 notebook_id 时用它）
NOTEBOOK_ID = os.getenv("NOTEBOOKLM_NOTEBOOK_ID", "d2b04caa-257a-4aad-82b0-f58c28e0dad5")


class QueryRequest(BaseModel):
    """知识查询请求"""

    notebook_id: str = NOTEBOOK_ID
    query: str
    context: str = "创作原则"


class QueryResponse(BaseModel):
    """知识查询响应

    ## 为什么要多一个 `success`

    此前只有 `response` / `mode`，于是「查到了」和「没查到、给你一段写死的
    fallback」在结构上无法区分 —— 调用方只能拿 `mode == "mock"` 三个字母去猜，
    而猜错的代价是把假知识当真知识注入 prompt。

    `success=True` 现在意味着「这段答案是从这个笔记本里真问出来的」。
    失败时 `response` 为空 + `reason` 说明原因，**不再有「假答案」这一档**。
    """

    response: str
    sources: list[str] = []
    mode: str = "real"  # real | unavailable
    notebook_id: str
    query: str
    success: bool = True
    reason: str = ""
    error: str = ""
    conversation_id: str = ""


class GenerateArtifactRequest(BaseModel):
    """产物生成请求

    ## 为什么把 `focus` / `language` / `length` / `format` 显式列出来

    Pydantic v2 默认 `extra="ignore"`，所以这四项**此前是被静默丢掉的**：
    桥接层每次都在发 `focus`、`language`（见 notebooklm-packexecutor-bridge.js
    的 `_generateViaBackendAPI`），后端连收都没收到，生成出来自然是「没带焦点」。
    这种「参数在半路消失」不会报错，只会让用户觉得「我填了没用」。
    """

    notebook_id: str = NOTEBOOK_ID
    content_type: str  # audio, video, slides, infographic, mindmap, flashcards, briefing
    style: str = "default"
    # N209：video 的 --style custom 必须配 --style-prompt。此前模型没这一项，
    # Pydantic 会静默丢掉它（见上面 focus/language 的同款教训），custom 必失败。
    style_prompt: str = ""
    orientation: str = "vertical"
    focus: str = ""
    language: str = "zh-CN"
    length: str = "default"
    format: str = ""
    # N213：infographic 的视觉风格/细节层级与 report 的 Interactive 模板。
    # 此前 Pydantic 会静默丢掉这些字段（同 style_prompt 的教训）。
    detail: str = ""
    template: str = ""


class GenerateArtifactResponse(BaseModel):
    """产物生成响应

    ## `success` 的含义（2026-11-26 收紧，与桥接层同一口径）

    `success=True` 必须意味着「拿到了一个真在 Google 那边存在的 artifact_id」。
    此前这里恒回 `success=True` + `artifact_id:"mock-<type>-<ts>"` + `mode:"mock"`，
    一个时间戳冒充产物 —— 上层把它当成功，用户看到绿勾却什么都点不动。

    失败时不返回假 id，而是 `success=False` + `reason`（见 nlm_studio.REASON_*），
    让调用方能区分「装 CLI」「重新登录」「查网络」这三件完全不同的事。
    """

    success: bool
    artifact_id: str = ""
    content_type: str
    mode: str = "real"  # real | unavailable
    message: str = ""
    status: str = ""
    reason: str = ""
    error: str = ""
    download_url: str = ""
    ignored_options: list[str] = []


async def query_notebooklm(notebook_id: str, query: str) -> dict:
    """向笔记本提问（真实，走 `nlm notebook query`）

    ## 为什么重写

    此前这个函数在**每一条**失败分支上都 `return get_mock_knowledge(query)` ——
    一份写死的「小红书创作原则」。也就是说：问什么都答同一段话，而调用方只看
    得到 `mode:"mock"` 三个字母。上层把它当真实知识注入 prompt，产出的东西
    看着有依据、实际是硬编码文案。这与 Studio 那轮的「假成功」是同一类病
    （N205），只是换了个端点（记在 N206）。

    现在不再有「假知识」这一档：要么拿到真答案，要么返回可读的失败原因。

    Returns:
        dict: 成功 {success:True, response, sources, mode:"real", ...}
              失败 {success:False, response:"", sources:[], mode:"unavailable",
                    reason, error}
    """
    try:
        result = await asyncio.to_thread(nlm_studio.query_notebook, notebook_id, query)
    except nlm_studio.NlmStudioError as exc:
        return {
            "success": False,
            "response": "",
            "sources": [],
            "mode": "unavailable",
            "reason": exc.code,
            "error": str(exc),
        }
    except Exception as exc:  # noqa: BLE001 - 未预期异常也要说清，而不是伪装成查到了
        return {
            "success": False,
            "response": "",
            "sources": [],
            "mode": "unavailable",
            "reason": nlm_studio.REASON_CLI_FAILED,
            "error": str(exc),
        }

    return {
        "success": True,
        "response": result["answer"],
        # sources 与答案里的 [1..n] 序号一一对应：给 id 而不是标题，
        # 因为「哪一段被引用了」比「来源叫什么」更能被核实。
        "sources": result["sources"],
        "mode": "real",
        "conversation_id": result.get("conversation_id", ""),
    }


@router.post("/query", response_model=QueryResponse)
async def query_knowledge(request: QueryRequest):
    """查询 NotebookLM 知识（真实，走 `nlm notebook query`）

    失败时回 200 + `success:false` + `reason`，理由同 `/generate`：
    这个端点的契约是「告诉我发生了什么」，回 5xx 会让调用方丢掉结构化原因。
    """
    result = await query_notebooklm(request.notebook_id, request.query)

    return QueryResponse(
        response=result["response"],
        sources=result["sources"],
        mode=result["mode"],
        notebook_id=request.notebook_id,
        query=request.query,
        success=result.get("success", True),
        reason=result.get("reason", ""),
        error=result.get("error", ""),
        conversation_id=result.get("conversation_id", ""),
    )


def _download_url(artifact_id: str) -> str:
    """产物的下载地址（绝对 URL）。

    给绝对地址而不是相对路径，是因为它要放进 popup 的 `<a href>`：
    在扩展页面里解析相对路径会拼成 `chrome-extension://...`，点了必然失败。
    """
    base = os.getenv("NOTEBOOKLM_PUBLIC_BASE_URL", "").rstrip("/")
    if not base:
        host = os.getenv("NOTEBOOKLM_BIND_HOST", "127.0.0.1")
        port = os.getenv("NOTEBOOKLM_BIND_PORT", os.getenv("PORT", "8000"))
        base = f"http://{host}:{port}"
    return f"{base}/api/notebooklm/download/{artifact_id}"


@router.get("/availability")
async def studio_availability():
    """如实报告「现在能不能真生成」。

    给 UI / 排障用。`ready=false` 时把 reason 和该做的动作一起带出去，
    避免面板显示「可用」而每次点击都失败。
    """
    try:
        info = await asyncio.to_thread(nlm_studio.describe_availability)
    except Exception as exc:  # noqa: BLE001 - 探测本身失败也是一种答案，不该 500
        return {
            "ready": False,
            "login_state": "unknown",
            "login_text": "探测失败",
            "reason": str(exc),
            "artifact_dir": str(nlm_studio.ARTIFACT_DIR),
        }
    return info


@router.post("/generate", response_model=GenerateArtifactResponse)
async def generate_artifact(request: GenerateArtifactRequest):
    """提交一次 NotebookLM Studio 生成（真实，走 nlm CLI）

    ## 为什么失败回 200 而不是 5xx

    这个端点的契约是「告诉我发生了什么」，调用方需要的是一条**结构化原因**。
    回 5xx 会让桥接层的 `if (!response.ok) throw` 把 body 丢掉，只剩一句
    `Backend API error: 503` —— 于是「该重新登录」和「代理坏了」又变成同一个
    无法区分的错误。HTTP 状态码留给**请求形状**错误（非法 content_type → 400）。

    ## 为什么不等生成完成

    audio overview 实测约 3 分钟，video 更长。在这个请求里干等，HTTP 超时和
    「生成失败」会混成一件事。所以这里只负责「提交成功 + 拿到真 id」，
    等待交给 `GET /status/{artifact_id}`。
    """
    # 验证 content_type
    valid_types = ["audio", "video", "slides", "infographic", "mindmap", "flashcards", "briefing"]
    if request.content_type not in valid_types:
        raise HTTPException(
            status_code=400,
            detail=f"Invalid content_type: {request.content_type}. Valid types: {valid_types}",
        )

    try:
        record = await asyncio.to_thread(
            nlm_studio.create_artifact,
            request.notebook_id,
            request.content_type,
            focus=request.focus,
            language=request.language,
            style=request.style,
            style_prompt=request.style_prompt,
            orientation=request.orientation,
            length=request.length,
            fmt=request.format,
            detail=request.detail,
            template=request.template,
        )
    except nlm_studio.NlmStudioError as exc:
        # 不造 id、不假装成功。reason 让调用方能给出下一步。
        return GenerateArtifactResponse(
            success=False,
            content_type=request.content_type,
            mode="unavailable",
            message=str(exc),
            reason=exc.code,
            error=str(exc),
        )
    except Exception as exc:  # noqa: BLE001 - 未预期异常也必须说清，而不是 500 一个空壳
        return GenerateArtifactResponse(
            success=False,
            content_type=request.content_type,
            mode="unavailable",
            message=f"提交生成时出错：{exc}",
            reason=nlm_studio.REASON_CLI_FAILED,
            error=str(exc),
        )

    return GenerateArtifactResponse(
        success=True,
        artifact_id=record.artifact_id,
        content_type=record.content_type,
        mode="real",
        message="已提交到 NotebookLM Studio，正在生成",
        status=record.status,
        download_url=_download_url(record.artifact_id),
        ignored_options=record.ignored_options,
    )


@router.get("/status/{artifact_id}")
async def get_artifact_status(artifact_id: str):
    """查产物的生成状态。

    ## 为什么「查不到」回 200 而不是 404

    桥接层把 `/status/` 的 404 当成「这个端点不存在」，据此判定「真实生成根本
    没实现」并立刻收手（那是上一版没有本端点时的正确行为）。现在端点存在了，
    404 若继续表示「台账里没这个 id」，就会和那个历史判断撞车，报出
    「status endpoint not implemented」这种彻底误导的话。
    所以这里恒回 200 + `found:false`，让「端点不存在」和「id 不存在」彻底分开。
    """
    record = nlm_studio.load_record(artifact_id)
    if record is None:
        return {
            "success": False,
            "found": False,
            "artifact_id": artifact_id,
            "status": "unknown",
            "reason": nlm_studio.REASON_NOT_FOUND,
            "error": nlm_studio.REASON_TEXT[nlm_studio.REASON_NOT_FOUND],
        }

    try:
        record = await asyncio.to_thread(nlm_studio.refresh_status, record)
    except nlm_studio.NlmStudioError as exc:
        return {
            "success": False,
            "found": True,
            "artifact_id": artifact_id,
            "status": record.status,
            "content_type": record.content_type,
            "reason": exc.code,
            "error": str(exc),
        }

    return {
        "success": True,
        "found": True,
        **record.as_dict(),
        "download_url": _download_url(artifact_id),
    }


@router.get("/download-url/{artifact_id}")
async def get_download_url(artifact_id: str):
    """只取下载地址，不触发下载。

    有了本端点，桥接层就不必先打一个 404 再回落拼地址（此前每次生成
    都会白打一次 `/download-url/`）。
    """
    record = nlm_studio.load_record(artifact_id)
    if record is None:
        return {
            "success": False,
            "artifact_id": artifact_id,
            "reason": nlm_studio.REASON_NOT_FOUND,
            "error": nlm_studio.REASON_TEXT[nlm_studio.REASON_NOT_FOUND],
        }
    return {
        "success": True,
        "artifact_id": artifact_id,
        "content_type": record.content_type,
        "status": record.status,
        "download_url": _download_url(artifact_id),
    }


@router.get("/notebook/{notebook_id}/status")
async def get_notebook_status(notebook_id: str):
    """获取 Notebook 状态（真实，走 `nlm notebook get`）

    此前这里恒回 `source_count: 17` —— 一个写死的数字。它比「没有这个端点」
    更糟：调用方会把它当成真的源数量。现在查不到就说查不到。
    """
    try:
        info = await asyncio.to_thread(nlm_studio.get_notebook_info, notebook_id)
    except nlm_studio.NlmStudioError as exc:
        return {
            "notebook_id": notebook_id,
            "found": False,
            "status": "unavailable",
            "reason": exc.code,
            "error": str(exc),
        }
    except Exception as exc:  # noqa: BLE001
        return {
            "notebook_id": notebook_id,
            "found": False,
            "status": "unavailable",
            "error": str(exc),
        }

    if not isinstance(info, dict):
        return {"notebook_id": notebook_id, "found": False, "status": "unavailable"}

    return {
        "notebook_id": info.get("notebook_id", notebook_id),
        "title": info.get("title", ""),
        "source_count": info.get("source_count"),
        "url": info.get("url", ""),
        "found": True,
        "status": "ready",
    }


@router.get("/download/{artifact_id}")
async def download_artifact(artifact_id: str):
    """下载 NotebookLM Studio 产物（真实文件）

    此前这里回一段 JSON 描述（`mode:"mock"`），却在 `content_type_map` 里
    假装有 mime/ext —— 调用方拿到 200 以为下到了文件。现在：
      - 有文件 → FileResponse 真字节
      - 还在生成 → 最多等 `NLM_DOWNLOAD_WAIT` 秒，仍未好则 425 Too Early
      - 台账里没有 → 404，说清是「不认识这个 id」而不是「后端坏了」
      - CLI 失败 → 502，body 带 reason
    """
    record = nlm_studio.load_record(artifact_id)
    if record is None:
        raise HTTPException(
            status_code=404,
            detail=(
                f"不认识 artifact_id={artifact_id}。台账里没有它 —— "
                "可能由另一个后端进程生成，或后端重启前的旧记录。"
            ),
        )

    # 还在生成就先等一会儿：用户点下载链接的时刻，往往刚刚好是快好了。
    wait_budget = float(os.getenv("NLM_DOWNLOAD_WAIT", "90"))
    deadline = time.time() + wait_budget
    while True:
        try:
            record = await asyncio.to_thread(nlm_studio.refresh_status, record)
        except nlm_studio.NlmStudioError as exc:
            raise HTTPException(status_code=502, detail=f"[{exc.code}] {exc}") from exc

        if record.is_done:
            break
        if record.is_failed:
            raise HTTPException(
                status_code=409,
                detail=f"产物生成失败：{record.error or record.raw_status}",
            )
        if time.time() >= deadline:
            raise HTTPException(
                status_code=425,
                detail=(
                    f"产物仍在生成（status={record.status}）。已经等了 {int(wait_budget)} 秒，"
                    "稍后再点这个链接即可 —— 生成在 NotebookLM 那边继续，不会因为这里超时而中断。"
                ),
            )
        await asyncio.sleep(3)

    try:
        path = await asyncio.to_thread(nlm_studio.ensure_download, record)
    except nlm_studio.NlmStudioError as exc:
        raise HTTPException(status_code=502, detail=f"[{exc.code}] {exc}") from exc

    return FileResponse(
        path=str(path),
        media_type=nlm_studio.CONTENT_TYPE_SPECS[record.content_type]["mime"],
        filename=path.name,
    )


@router.post("/batch-query")
async def batch_query_knowledge(requests: list[QueryRequest]):
    """批量查询 NotebookLM 知识

    每条独立成败：一条问不出来不该让整批失败，也不该让那一条看起来成功。
    所以结果里逐条带 `success` / `reason`（此前逐条都是 `mode:"mock"` 的假答案）。
    """
    results = []
    for req in requests:
        result = await query_notebooklm(req.notebook_id, req.query)
        results.append(
            QueryResponse(
                response=result["response"],
                sources=result["sources"],
                mode=result["mode"],
                notebook_id=req.notebook_id,
                query=req.query,
                success=result.get("success", True),
                reason=result.get("reason", ""),
                error=result.get("error", ""),
                conversation_id=result.get("conversation_id", ""),
            )
        )
    return results
