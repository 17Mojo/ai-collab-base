"""
Pack Execution API 路由
"""

import os
import time
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.api.schemas import (
    GenerateStudioRequest,
    GenerateStudioResponse,
)
from app.core.database import get_db
from app.models.pack import ExecutionHistoryModel, PackModel

router = APIRouter()

EXECUTION_TIMEOUT = int(os.getenv("EXECUTION_TIMEOUT", "60000"))  # 60 seconds


# ==================== Pack Execution ====================


@router.post("/execute-pack")
async def execute_pack(request: dict[str, Any], db: Session = Depends(get_db)):
    """
    执行指定 Pack

    Args:
        pack_id: Pack ID
        platform: 目标平台 (claude, chatgpt, gemini, etc.)
        user_input: 用户输入内容
        enable_knowledge: 是否启用知识增强 (NotebookLM)
        context: 执行上下文数据

    Returns:
        execution_id: 执行 ID
        status: 执行状态 (pending, running, completed, failed)
        steps: 步骤执行结果列表
        duration_ms: 执行时长
    """
    pack_id = request.get("pack_id")
    platform = request.get("platform", "generic")
    user_input = request.get("user_input", "")
    enable_knowledge = request.get("enable_knowledge", False)
    context = request.get("context", {})

    if not pack_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="pack_id is required",
        )

    # 获取 Pack
    pack = db.query(PackModel).filter(PackModel.pack_id == pack_id, PackModel.is_active.is_(True)).first()

    if not pack:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Pack {pack_id} not found",
        )

    pack_data = pack.pack_data or {}

    # 使用真实 PackExecutor 执行
    start_time = time.perf_counter()
    from app.core.pack_executor import execute_pack

    input_data = {"user_input": user_input, "platform": platform, "context": context}
    execution_result = execute_pack(pack_data, input_data)

    # 创建执行记录
    db_execution = ExecutionHistoryModel(
        pack_id=pack_id,
        status="running",
        input_data=input_data,
    )
    db.add(db_execution)
    db.commit()
    db.refresh(db_execution)
    execution_id = str(db_execution.id)

    duration_ms = int((time.perf_counter() - start_time) * 1000)

    # 更新执行记录
    db_execution.status = "completed"
    db_execution.output_data = {
        "steps": execution_result["steps"],
        "iterations": execution_result["iterations"],
        "extracted_data": execution_result["extracted_data"],
        "duration_ms": duration_ms,
    }
    db_execution.completed_at = time.time()
    db.commit()

    # 更新 Pack 执行计数
    pack.execution_count += 1
    db.commit()

    return {
        "execution_id": execution_id,
        "pack_id": pack_id,
        "status": "completed",
        "steps": execution_result["steps"],
        "output": None,
        "duration_ms": duration_ms,
        "knowledge_sources": [] if not enable_knowledge else ["notebooklm"],
        "platform": platform,
        "branch_logic_enabled": execution_result["branch_logic_enabled"],
        "iterations": execution_result["iterations"],
    }


# ==================== Studio Generation ====================


class GenerateStudioRequest:
    """Studio 产物生成请求"""

    content: str
    artifacts: list[str]  # ['audio', 'video', 'slides']
    focus: str
    notebook_id: str | None = None


class GenerateStudioResponse:
    """Studio 产物生成响应"""

    artifact_id: str
    status: str
    artifacts: list[dict[str, Any]]
    download_urls: dict[str, str]


_STUDIO_MIGRATION = (
    "本接口已废弃：此前返回硬编码 size_mb 与 status=completed，产物并不存在。"
    "请改用 POST /api/notebooklm/generate（body: notebook_id + content_type 等），"
    "再用 GET /api/notebooklm/status/{artifact_id} 查状态、"
    "GET /api/notebooklm/download/{artifact_id} 取文件。"
)


@router.post("/generate-studio", deprecated=True)
async def generate_studio(request: dict[str, Any], db: Session = Depends(get_db)):
    """已废弃的假实现：保留路由只为给老调用方一条清晰的迁移指引（N211）。

    2026-11-26 实测：这条路由把 size_mb 写死、直接回 status=completed，
    下载端点则永远 501。它从未产出过任何文件，却被 OpenAPI 公开暴露、
    UAT 文档推荐。删除会让未知的外部调用方拿到无解释的 404，
    所以先返回 410 Gone + Migration 指引。
    """
    raise HTTPException(
        status_code=status.HTTP_410_GONE,
        detail=_STUDIO_MIGRATION,
    )


@router.get("/studio/download/{artifact_id}/{artifact_type}", deprecated=True)
async def download_studio_artifact(artifact_id: str, artifact_type: str):
    """已废弃的假下载端点：同上，明确指路而不是假装「未实现」。"""
    raise HTTPException(
        status_code=status.HTTP_410_GONE,
        detail=_STUDIO_MIGRATION,
    )


# ==================== Execution Status ====================


@router.get("/execution/{execution_id}")
async def get_execution_status(execution_id: str, db: Session = Depends(get_db)):
    """
    获取执行状态

    Args:
        execution_id: 执行 ID

    Returns:
        execution: 执行详情
    """
    execution = db.query(ExecutionHistoryModel).filter(ExecutionHistoryModel.id == int(execution_id)).first()

    if not execution:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Execution {execution_id} not found",
        )

    return {
        "execution_id": str(execution.id),
        "pack_id": execution.pack_id,
        "status": execution.status,
        "input_data": execution.input_data,
        "output_data": execution.output_data,
        "started_at": execution.started_at,
        "completed_at": execution.completed_at,
    }
