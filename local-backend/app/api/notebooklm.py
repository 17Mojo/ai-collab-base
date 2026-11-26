"""
NotebookLM API Router
NotebookLM 知识查询集成
"""

import asyncio
import os
import time
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel

from app.core import nlm_studio

router = APIRouter()

# NotebookLM 配置
NOTEBOOK_ID = os.getenv("NOTEBOOKLM_NOTEBOOK_ID", "d2b04caa-257a-4aad-82b0-f58c28e0dad5")

# NotebookLM Skill 路径
SKILL_DIR = Path.home() / ".claude" / "skills" / "notebooklm"
SCRIPTS_DIR = SKILL_DIR / "scripts"
RUN_WRAPPER = SCRIPTS_DIR / "run.py"
ASK_QUESTION_SCRIPT = SCRIPTS_DIR / "ask_question.py"

# 默认 Notebook URL
DEFAULT_NOTEBOOK_URL = f"https://notebooklm.google.com/notebook/{NOTEBOOK_ID}"


class QueryRequest(BaseModel):
    """知识查询请求"""

    notebook_id: str = NOTEBOOK_ID
    query: str
    context: str = "创作原则"


class QueryResponse(BaseModel):
    """知识查询响应"""

    response: str
    sources: list[str] = []
    mode: str = "real"
    notebook_id: str
    query: str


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
    orientation: str = "vertical"
    focus: str = ""
    language: str = "zh-CN"
    length: str = "default"
    format: str = ""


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
    """
    通过 NotebookLM Skill 查询 NotebookLM

    Args:
        notebook_id: Notebook ID
        query: 查询问题

    Returns:
        dict: 查询结果
    """
    try:
        # 构建 Notebook URL
        notebook_url = f"https://notebooklm.google.com/notebook/{notebook_id}"

        # 使用 NotebookLM Skill 的 run.py wrapper
        if RUN_WRAPPER.exists() and ASK_QUESTION_SCRIPT.exists():
            # 构建命令
            cmd = [
                "python",
                str(RUN_WRAPPER),
                str(ASK_QUESTION_SCRIPT.name),
                "--question",
                query,
                "--notebook-url",
                notebook_url,
            ]

            # 执行命令（使用 asyncio）
            process = await asyncio.create_subprocess_exec(
                *cmd,
                cwd=str(SCRIPTS_DIR),
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )

            stdout, stderr = await process.communicate()

            if process.returncode != 0:
                error_msg = stderr.decode() if stderr else "Unknown error"
                # 如果认证失败，返回 Mock 数据
                if "Not authenticated" in error_msg or "authentication" in error_msg.lower():
                    return {
                        "response": "",
                        "sources": [],
                        "mode": "auth_required",
                        "error": "NotebookLM authentication required",
                    }
                # 网络错误，返回 Mock fallback
                if "ERR_CONNECTION" in error_msg or "network" in error_msg.lower():
                    return get_mock_knowledge(query)

            # 解析输出
            output = stdout.decode()

            # 移除 Follow-up reminder
            if "EXTREMELY IMPORTANT: Is that ALL" in output:
                output = output.split("EXTREMELY IMPORTANT: Is that ALL")[0].strip()

            # 提取回答和来源
            response_text = output
            sources = []

            # 尝试解析来源（如果输出包含来源信息）
            if "Sources:" in output or "来源:" in output:
                parts = output.split("Sources:") if "Sources:" in output else output.split("来源:")
                response_text = parts[0].strip()
                if len(parts) > 1:
                    sources_text = parts[1].strip()
                    sources = [s.strip() for s in sources_text.split("\n") if s.strip() and s.strip() != "None"]

            return {"response": response_text, "sources": sources, "mode": "real"}

        else:
            # Skill scripts not found, return mock
            return get_mock_knowledge(query)

    except FileNotFoundError:
        # Return mock data fallback
        return get_mock_knowledge(query)
    except Exception:
        # Network or other errors, return mock fallback
        return get_mock_knowledge(query)


def get_mock_knowledge(query: str) -> dict:
    """
    获取 Mock 知识数据（用于 fallback）

    Args:
        query: 查询问题

    Returns:
        dict: Mock 知识结果
    """
    # 小红书创作规范 Mock 数据
    mock_knowledge = {
        "创作原则": {
            "response": """
## 小红书知识型内容创作原则

1. **先给结论，再解释原因**
   - 开头必须是明确观点或反常识判断
   - 避免铺垫、背景介绍、学术定义

2. **讲人话，不讲术语**
   - 能不用专业名词就不用，必须用时一句话翻译
   - 多用生活类比、工作场景、真实体验

3. **场景化表达**
   - 每条内容包含至少1个具体场景
   - 明确：谁 + 在做什么 + 为什么用到它

4. **小红书友好结构**
   - 一句话结论 / 反直觉观点
   - 2-4个短段落解释（每段只讲1点）
   - 一个真实例子或对比
   - 一个避坑点 / 行内经验

5. **主动标注边界**
   - 允许说"目前还不成熟"
   - 明确什么人适合、什么人不适合
   - 不做"万能工具"叙事

6. **结尾给可带走的东西**
   - 一个判断标准
   - 一个简单框架
   - 一个可立即尝试的小动作
""",
            "sources": ["小红书知识型博主创作指南.md", "小红书内容规范.md"],
        },
        "图片格式": {
            "response": """
## 小红书图片格式规范

1. **基础参数**
   - 比例：3:4 竖版（最佳）
   - 分辨率：1080×1440px
   - 数量：3-6张
   - 格式：PNG/JPG，单张 ≤ 20MB

2. **封面图要求**
   - 超大标题（占画面1/3以上）
   - 字号：80-120px
   - 高对比度（黑底白字/黄底黑字）
   - 一句话核心观点

3. **内容图要求**
   - 每张图只讲1个点
   - 文字占比 ≤ 40%
   - 字号：标题60-80px，正文40-50px
   - 序号提示（如2/5）

4. **配色规范**
   - 主色调：黑白灰 + 1个高亮色
   - 禁止超过4种颜色
   - 禁止低对比度
""",
            "sources": ["小红书图片格式规范.md", "小红书视觉指南.md"],
        },
        "避坑指南": {
            "response": """
## 小红书创作避坑指南

❌ **禁止事项**:
- 标题党但内容空
- 过度乐观或恐吓式表达
- 把复杂问题一句话"神化解决"
- 明显的割韭菜话术
- 虚假宣传或夸大功效

⚠️ **常见错误**:
- 开头铺垫太多，读者3秒内不知道值不值得看
- 使用太多专业术语，普通人看不懂
- 没有具体场景，泛泛而谈
- 没有标注边界，读者不知道适不适合自己
- 结尾没有可带走的东西，看完就忘

✅ **正确做法**:
- 3秒内让读者知道核心观点
- 用生活类比解释复杂概念
- 至少1个具体使用场景
- 明确适用人群和不适用人群
- 结尾给判断标准或小动作
""",
            "sources": ["小红书避坑指南.md", "内容合规规范.md"],
        },
        "旅游攻略": {
            "response": """
## 旅游攻略创作原则

1. **实用优先**
   - 提供具体地址、交通路线、价格信息
   - 标注开放时间、预约方式
   - 给出真实体验评价

2. **场景化推荐**
   - 适合什么人群（亲子/情侣/独行）
   - 最佳游玩时间
   - 天气影响因素

3. **安全提示**
   - 天气注意事项
   - 紧急联系方式
   - 当地风俗禁忌

4. **预算参考**
   - 交通费用明细
   - 住宿推荐档次
   - 餐饮预算范围
""",
            "sources": ["旅游攻略创作指南.md", "北方旅游注意事项.md"],
        },
    }

    # 查找匹配的知识
    for key, knowledge in mock_knowledge.items():
        if key in query or query in key:
            return {
                "response": knowledge["response"],
                "sources": knowledge["sources"],
                "mode": "mock",
            }

    # 默认返回创作原则
    return {
        "response": mock_knowledge["创作原则"]["response"],
        "sources": mock_knowledge["创作原则"]["sources"],
        "mode": "mock",
    }


@router.post("/query", response_model=QueryResponse)
async def query_knowledge(request: QueryRequest):
    """
    查询 NotebookLM 知识

    Args:
        request: 查询请求

    Returns:
        QueryResponse: 查询结果
    """
    result = await query_notebooklm(request.notebook_id, request.query)

    return QueryResponse(
        response=result["response"],
        sources=result["sources"],
        mode=result["mode"],
        notebook_id=request.notebook_id,
        query=request.query,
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
            orientation=request.orientation,
            length=request.length,
            fmt=request.format,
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
    """
    批量查询 NotebookLM 知识

    Args:
        requests: 查询请求列表

    Returns:
        list: 查询结果列表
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
            )
        )
    return results
