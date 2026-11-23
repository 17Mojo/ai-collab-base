"""
状态管理器模块 - VSCode 集成版

管理 Claude Code 与 GitHub Copilot 的协作状态
支持项目级和全局配置同步
"""

import json
import logging
import os
import re
import tempfile
import time
import uuid
from collections.abc import Callable
from contextlib import contextmanager
from dataclasses import asdict, dataclass, field
from datetime import datetime
from enum import Enum
from pathlib import Path
from typing import Any, TypeVar, cast

from .identity import (
    IDENTITY_REQUIRED_SINCE,
    derive_assignee_from_session,
    normalize_model_id,
    normalize_session_id,
    resolve_identity,
)
from .result_file_contract import SECTION_GROUPS, describe_missing
from .result_file_contract import missing_sections as missing_result_sections

T = TypeVar("T")


# ---------------------------------------------------------------------------
# 全局状态文件的回收与容量策略
#
# 全局文件 `~/.vscode/ai-collab/collaboration_state.json` 是**镜像**，不是事实源：
# 每个工作区自己的 `logs/collaboration_state.json` 才是事实源，全局文件只承担
# 「跨工作区索引」职责。因此删掉一个条目**不会**丢用户可见的状态——该工作区
# 下次同步时会被重新写回。
#
# 缺陷（2026-10-24 实测，2026-10-26 修复）：文件按 workspace_path 逐条累加、
# **从不回收**——开发机上已累积 1589 条，其中 1587 条是 pytest 临时目录路径
# （测试自身泄漏的产物），只有 2 条真实工作区，体积 5.4MB。后果是每次状态更新
# 都要把整份 5.4MB 重新序列化一遍（单次 update 0.098~0.103s，贴着 0.1s 阈值）。
#
# 策略（选型理由见 collaboration/results/RESULT-P1-GLOBAL-STATE-GROWTH-2026-10-26.md）：
#   ① 死条目回收（两级判据）：
#      - 路径已消失且在系统临时目录下 ⇒ 立即回收（实测泄漏全是这一类）
#      - 路径已消失但不在临时目录下 ⇒ 超过宽限期（默认 7 天）才回收
#        （保护「盘临时未挂载 / 目录刚被移动」的真实工作区）
#   ② 容量兜底：条目数 / 体积超上限时，按 last_sync 淘汰最旧的。
#   ③ 保守原则：判不出来的一律当作「活着」；当前正在写的条目永不被淘汰。
# ---------------------------------------------------------------------------


def _env_positive_int(name: str, default: int) -> int:
    """读环境变量里的正整数；缺失或非法时回落到默认值。"""
    raw = os.environ.get(name)
    if raw is None:
        return default
    try:
        value = int(raw)
    except ValueError:
        return default
    return value if value > 0 else default


# 条目数上限：超过后按 last_sync 淘汰最旧的（当前正在写的条目永不被淘汰）。
GLOBAL_STATE_MAX_ENTRIES = _env_positive_int("AI_COLLAB_GLOBAL_STATE_MAX_ENTRIES", 200)
# 体积上限（字节）：超过后同样按 last_sync 淘汰最旧的。
GLOBAL_STATE_MAX_BYTES = _env_positive_int("AI_COLLAB_GLOBAL_STATE_MAX_BYTES", 4 * 1024 * 1024)
# 死条目宽限期（天）：路径已消失但**不在**临时目录下的条目，宽限期内不回收。
# 专门保护「磁盘临时未挂载 / 目录刚被移动」的真实工作区。
GLOBAL_STATE_DEAD_GRACE_DAYS = _env_positive_int("AI_COLLAB_GLOBAL_STATE_DEAD_GRACE_DAYS", 7)


class TaskStatus(str, Enum):
    """任务状态枚举"""

    PENDING = "pending"
    PLANNING = "planning"
    IMPLEMENTING = "implementing"
    TESTING = "testing"
    BLOCKED = "blocked"
    COMPLETED = "completed"
    FAILED = "failed"
    CANCELLED = "cancelled"


class PatchStatus(str, Enum):
    """补丁状态枚举"""

    PENDING = "pending"
    IN_PROGRESS = "in_progress"
    COMPLETED = "completed"
    BLOCKED = "blocked"
    CANCELLED = "cancelled"


class FileStatus(str, Enum):
    """文件状态枚举"""

    CLEAN = "clean"
    MODIFIED = "modified"
    CONFLICT = "conflict"
    LOCKED = "locked"


@dataclass
class Task:
    """任务数据类"""

    task_id: str
    ai_type: str
    description: str
    files: list[str]
    status: TaskStatus = TaskStatus.PENDING
    created_at: str = field(default_factory=lambda: datetime.now().isoformat())
    updated_at: str = field(default_factory=lambda: datetime.now().isoformat())
    completed_at: str | None = None
    notes: list[str] = field(default_factory=list)
    vscode_context: dict[str, Any] = field(default_factory=dict)
    change_id: str | None = None
    assignee: str | None = None
    assignee_role: str | None = None
    reviewer: str | None = None
    primary_skill: str | None = None
    support_skills: list[str] = field(default_factory=list)
    acceptance_commands: list[str] = field(default_factory=list)
    result_file: str | None = None
    contract_required: bool = False
    ownership: dict[str, Any] = field(default_factory=dict)


@dataclass
class Patch:
    """Patch 一等对象"""

    patch_id: str
    task_id: str
    title: str
    files: list[str]
    assignee: str = ""
    status: PatchStatus = PatchStatus.PENDING
    created_at: str = field(default_factory=lambda: datetime.now().isoformat())
    updated_at: str = field(default_factory=lambda: datetime.now().isoformat())
    completed_at: str | None = None
    result_file: str | None = None
    notes: list[str] = field(default_factory=list)


@dataclass
class Conflict:
    """冲突数据类"""

    conflict_id: str
    task_id_1: str
    task_id_2: str
    ai_type_1: str
    ai_type_2: str
    overlapping_files: list[str]
    detected_at: str = field(default_factory=lambda: datetime.now().isoformat())
    status: str = "open"
    resolution: str | None = None


class VSCodeStateManager:
    """VSCode 集成状态管理辅助类"""

    @staticmethod
    def get_project_state_file() -> str:
        """获取项目状态文件路径"""
        workspace = VSCodeIntegration.get_workspace_path()
        config = VSCodeIntegration.get_project_config()
        state_file = config.get("stateFile", "./logs/collaboration_state.json")

        if workspace:
            state_file = os.path.join(workspace, state_file)
        else:
            # workspace 为 None 时，使用当前工作目录的绝对路径
            # 避免相对路径解析为无效路径（如 /./logs）
            cwd = os.path.abspath(os.getcwd())
            if cwd and VSCodeIntegration._is_valid_workspace(cwd):
                state_file = os.path.join(cwd, state_file)
            else:
                # 最后的 fallback：使用全局目录
                global_dir = os.path.expanduser("~/.vscode/ai-collab")
                state_file = os.path.join(global_dir, "collaboration_state.json")

        # 规范化路径，去除 ./ 等
        state_file = os.path.normpath(state_file)

        # 确保目录存在
        os.makedirs(os.path.dirname(state_file), exist_ok=True)
        return state_file

    @staticmethod
    def get_global_state_file() -> str:
        """获取全局状态文件路径"""
        global_dir = os.path.expanduser("~/.vscode/ai-collab")
        os.makedirs(global_dir, exist_ok=True)
        return os.path.join(global_dir, "collaboration_state.json")

    @staticmethod
    def get_issues_file() -> str:
        """获取问题记录文件路径"""
        workspace = VSCodeIntegration.get_workspace_path()
        if workspace:
            return os.path.join(workspace, "logs", "collaboration_issues.json")

        # workspace 为 None 时，使用当前工作目录或全局目录
        cwd = os.path.abspath(os.getcwd())
        if cwd and VSCodeIntegration._is_valid_workspace(cwd):
            return os.path.join(cwd, "logs", "collaboration_issues.json")

        # fallback：使用全局目录
        global_dir = os.path.expanduser("~/.vscode/ai-collab")
        return os.path.join(global_dir, "collaboration_issues.json")

    @staticmethod
    def get_backup_dir() -> str:
        """获取备份目录"""
        workspace = VSCodeIntegration.get_workspace_path()
        if workspace:
            dir_path = os.path.join(workspace, "logs", "backups")
        else:
            # workspace 为 None 时，使用当前工作目录
            cwd = os.path.abspath(os.getcwd())
            if cwd and VSCodeIntegration._is_valid_workspace(cwd):
                dir_path = os.path.join(cwd, "logs", "backups")
            else:
                # fallback：使用全局目录
                dir_path = os.path.expanduser("~/.vscode/ai-collab/backups")

        os.makedirs(dir_path, exist_ok=True)
        return dir_path


# 导入前向引用的类
class VSCodeIntegration:
    """VSCode 集成辅助类"""

    @staticmethod
    def _is_valid_workspace(path: str) -> bool:
        """验证工作区路径，过滤掉无效根路径。"""
        if not path:
            return False

        resolved = os.path.abspath(path)
        if resolved == os.path.abspath(os.sep):
            return False

        return os.path.isdir(resolved)

    @staticmethod
    def get_workspace_path() -> str | None:
        """获取当前 VSCode 工作区路径"""
        workspace = os.environ.get("VSCODE_CWD")
        if workspace and VSCodeIntegration._is_valid_workspace(workspace):
            return os.path.abspath(workspace)

        cwd = os.path.abspath(os.getcwd())
        if cwd:
            path = cwd
            while path and path != os.path.dirname(path):
                if os.path.exists(os.path.join(path, ".vscode")) or os.path.exists(os.path.join(path, "package.json")):
                    return path
                path = os.path.dirname(path)
        return cwd

    @staticmethod
    def get_project_config() -> dict[str, Any]:
        """获取项目级 AI 协作配置"""
        workspace = VSCodeIntegration.get_workspace_path()
        if not workspace:
            return {}

        config_file = os.path.join(workspace, ".vscode", "ai-collab.json")
        if os.path.exists(config_file):
            with open(config_file, encoding="utf-8") as f:
                loaded: dict[str, Any] = json.load(f)
                return loaded
        return {}

    @staticmethod
    def update_vscode_output(message: str, channel: str = "AI Collab"):
        """更新 VSCode 输出面板"""
        try:
            global_config_dir = os.path.expanduser("~/.vscode/ai-collab")
            os.makedirs(global_config_dir, exist_ok=True)
            log_file = os.path.join(global_config_dir, f"output_{datetime.now().strftime('%Y%m%d')}.log")
            with open(log_file, "a", encoding="utf-8") as f:
                f.write(f"[{datetime.now().isoformat()}] [{channel}] {message}\n")
        except Exception as exc:
            logging.getLogger(__name__).debug("写入状态日志失败（静默降级，不影响主流程）: %s", exc)


class StateManager:
    """
    状态管理器 - VSCode 集成版

    特性：
    - 项目级 + 全局状态同步
    - 冲突检测（文件保存 + 命令触发）
    - 自动备份
    """

    # 会触发冲突的任务状态
    CONFLICT_STATUSES = {TaskStatus.IMPLEMENTING, TaskStatus.TESTING, TaskStatus.PLANNING}
    TASK_STATUS_ALIASES = {
        "in_progress": TaskStatus.IMPLEMENTING.value,
    }
    TASK_CONTRACT_REQUIRED_STR_FIELDS = (
        "change_id",
        "assignee",
        "assignee_role",
        "reviewer",
        "primary_skill",
        "result_file",
    )
    TASK_CONTRACT_REQUIRED_LIST_FIELDS = (
        "support_skills",
        "acceptance_commands",
    )
    # 身份字段：切点之后必填（见 ai_collab/identity.py 的 IDENTITY_REQUIRED_SINCE）。
    TASK_CONTRACT_IDENTITY_FIELDS = ("session_id", "model_id")
    MD_SYNC_META_KEY = "md_sync"
    TASK_CONTRACT_DEFAULT_CHANGE_ID = "legacy/task-contract-migration"
    TASK_CONTRACT_DEFAULT_REVIEWER = "codex"
    # 无法从 orchestration 反查角色时的兜底角色代号（PROTOCOL §7.3）
    TASK_CONTRACT_DEFAULT_ASSIGNEE_ROLE = "AGENT_EXEC"
    # provider → 默认角色代号。orchestration 配置缺失时的降级依据，
    # 与当前共创分工一致：CodeArts 承接执行位，Claude Code 承接架构位。
    TASK_CONTRACT_DEFAULT_ROLE_BY_ASSIGNEE = {
        "codearts_agent": "AGENT_EXEC",
        "claude_code": "AGENT_ARCH",
        "codex": "AGENT_TEST",
    }
    TASK_CONTRACT_DEFAULT_SUPPORT_SKILLS = ("legacy-contract-migration",)
    TASK_CONTRACT_DEFAULT_ACCEPTANCE_COMMANDS = (
        "python3 -m ai_collab.cli tasks validate-contract --scope all --strict",
    )
    TASK_CONTRACT_SPECIAL_CHANGE_IDS = {
        "bugfix/no-spec",
        TASK_CONTRACT_DEFAULT_CHANGE_ID,
    }
    # 兼容视图：由 ai_collab.result_file_contract.SECTION_GROUPS 派生。
    # 历史形状是 (组名, *同义词)，组名同时充当第一个关键词；新模块用 (组名, (同义词...))。
    # 判据本体已收敛到 result_file_contract（台账 N41），此处只保留形状以兼容外部引用。
    TASK_RESULT_REQUIRED_SECTION_GROUPS = tuple((label, *keywords) for label, keywords in SECTION_GROUPS)
    TASK_RESULT_NEGATIVE_SIGNAL_MARKERS = (
        "⚠️ blocked",
        "❌ blocked",
        "❌ file not found",
        "❌ not found",
        "未集成",
        "待集成",
        "待添加",
        "- [ ]",
    )
    OWNERSHIP_SYSTEM_ACTORS = {
        "system",
        "receipt_bridge",
        "controller",
        "task_controller_daemon",
        "reconcile_state_drift",
        "synthesize_verification_results",
    }

    def __init__(self, workspace_path: str | None = None):
        """
        初始化状态管理器

        Args:
            workspace_path: 工作区路径（可选）
        """
        self.workspace_path = workspace_path or VSCodeIntegration.get_workspace_path()
        self.state = self._load_state()

    def _get_state_file(self) -> str:
        """获取项目状态文件路径（使用实例的 workspace_path）"""
        config = VSCodeIntegration.get_project_config()
        state_file = config.get("stateFile", "./logs/collaboration_state.json")

        if self.workspace_path:
            state_file = os.path.join(self.workspace_path, state_file)

        # 确保目录存在
        os.makedirs(os.path.dirname(state_file), exist_ok=True)
        return str(state_file)

    def _load_state(self) -> dict[str, Any]:
        """加载状态文件"""
        state_file = self._get_state_file()

        if os.path.exists(state_file):
            try:
                with open(state_file, encoding="utf-8") as f:
                    loaded_state: dict[str, Any] = json.load(f)
                    return self._normalize_state(loaded_state)
            except json.JSONDecodeError:
                return self._create_initial_state()

        return self._create_initial_state()

    def _normalize_state(self, loaded_state: dict[str, Any]) -> dict[str, Any]:
        """兼容旧版状态文件，补齐缺失字段。"""
        normalized = self._create_initial_state()
        now = datetime.now().isoformat()

        if not isinstance(loaded_state, dict):
            return normalized

        for key, value in loaded_state.items():
            if key not in {"tasks", "patches", "workspace"}:
                normalized[key] = value

        # workspace 是本机运行时元数据，不是需要跨机合并的业务数据。
        # 仓库被移动/改名后，磁盘上的旧路径快照会让漂移检测与 controller
        # 静默找不到 RESULT 文件，因此始终以当前解析出的工作区为准。
        normalized["workspace"] = self.workspace_path or normalized.get("workspace", "") or ""

        tasks = loaded_state.get("tasks", {})
        normalized["tasks"] = {}
        if isinstance(tasks, dict):
            for task_id, raw_task in tasks.items():
                task = dict(raw_task) if isinstance(raw_task, dict) else {}

                task["task_id"] = task.get("task_id") or task_id
                task["ai_type"] = task.get("ai_type") or task.get("assigned_to") or "unknown"
                task["description"] = task.get("description", "")

                files = task.get("files")
                task["files"] = files if isinstance(files, list) else []

                notes = task.get("notes")
                task["notes"] = notes if isinstance(notes, list) else []

                status = task.get("status") or TaskStatus.PENDING.value
                task["status"] = self._normalize_task_status_value(status)

                created_at = task.get("created_at", now)
                task["created_at"] = created_at
                task["updated_at"] = task.get("updated_at", created_at)
                task["completed_at"] = task.get("completed_at")

                vscode_context = task.get("vscode_context")
                task["vscode_context"] = vscode_context if isinstance(vscode_context, dict) else {}
                ownership = task.get("ownership")
                task["ownership"] = ownership if isinstance(ownership, dict) else {}

                normalized["tasks"][task_id] = task

        patches = loaded_state.get("patches", {})
        normalized["patches"] = {}
        if isinstance(patches, dict):
            for patch_id, raw_patch in patches.items():
                patch = dict(raw_patch) if isinstance(raw_patch, dict) else {}
                patch["patch_id"] = patch.get("patch_id") or patch_id
                patch["task_id"] = patch.get("task_id") or ""
                patch["title"] = patch.get("title", "")

                files = patch.get("files")
                patch["files"] = files if isinstance(files, list) else []

                notes = patch.get("notes")
                patch["notes"] = notes if isinstance(notes, list) else []

                status = patch.get("status") or PatchStatus.PENDING.value
                patch["status"] = status.value if isinstance(status, PatchStatus) else str(status)
                patch["assignee"] = str(patch.get("assignee", ""))

                created_at = patch.get("created_at", now)
                patch["created_at"] = created_at
                patch["updated_at"] = patch.get("updated_at", created_at)
                patch["completed_at"] = patch.get("completed_at")
                patch["result_file"] = patch.get("result_file")

                normalized["patches"][patch_id] = patch

        active_tasks = normalized.get("active_tasks")
        normalized["active_tasks"] = active_tasks if isinstance(active_tasks, list) else []

        completed_tasks = normalized.get("completed_tasks")
        normalized["completed_tasks"] = completed_tasks if isinstance(completed_tasks, list) else []

        conflicts = normalized.get("conflicts")
        normalized["conflicts"] = conflicts if isinstance(conflicts, list) else []

        file_status = normalized.get("file_status")
        normalized["file_status"] = file_status if isinstance(file_status, dict) else {}

        # 修复历史状态文件中 active/completed 与任务状态不一致的问题。
        terminal_statuses = {
            TaskStatus.COMPLETED.value,
            TaskStatus.FAILED.value,
            TaskStatus.CANCELLED.value,
        }
        task_ids = set(normalized["tasks"].keys())

        active_list = [task_id for task_id in normalized["active_tasks"] if task_id in task_ids]
        completed_list = [task_id for task_id in normalized["completed_tasks"] if task_id in task_ids]

        active_set = set(active_list)
        completed_set = set(completed_list)
        for task_id, task in normalized["tasks"].items():
            status = str(task.get("status", TaskStatus.PENDING.value))
            if status in terminal_statuses:
                completed_set.add(task_id)
                active_set.discard(task_id)
                task["completed_at"] = task.get("completed_at") or task.get("updated_at") or now
            else:
                active_set.add(task_id)
                completed_set.discard(task_id)
                task["completed_at"] = None

        # 去重并保持原有顺序
        normalized["active_tasks"] = [task_id for task_id in active_list if task_id in active_set] + [
            task_id for task_id in normalized["tasks"] if task_id in active_set and task_id not in active_list
        ]
        normalized["completed_tasks"] = [task_id for task_id in completed_list if task_id in completed_set] + [
            task_id for task_id in normalized["tasks"] if task_id in completed_set and task_id not in completed_list
        ]

        return normalized

    def _normalize_task_status_value(self, status: Any) -> str:
        """标准化任务状态，兼容历史别名。"""
        if isinstance(status, TaskStatus):
            raw = status.value
        else:
            raw = str(status or TaskStatus.PENDING.value).strip().lower()
        if not raw:
            return TaskStatus.PENDING.value

        mapped = self.TASK_STATUS_ALIASES.get(raw, raw)
        valid_values = {item.value for item in TaskStatus}
        if mapped in valid_values:
            return mapped
        return raw

    def _create_initial_state(self) -> dict[str, Any]:
        """创建初始状态"""
        return {
            "version": "2.0.0",
            "workspace": self.workspace_path or "",
            "last_updated": datetime.now().isoformat(),
            "tasks": {},
            "patches": {},
            "active_tasks": [],
            "completed_tasks": [],
            "conflicts": [],
            "file_status": {},
        }

    def _get_backup_dir(self) -> str:
        """获取备份目录（使用实例的 workspace_path）"""
        if self.workspace_path:
            dir_path = os.path.join(self.workspace_path, "./logs/backups")
        else:
            dir_path = "./logs/backups"
        os.makedirs(dir_path, exist_ok=True)
        return dir_path

    def _get_issues_file(self) -> str:
        """获取问题记录文件路径（使用实例的 workspace_path）"""
        if self.workspace_path:
            return os.path.join(self.workspace_path, "./logs/collaboration_issues.json")
        return "./logs/collaboration_issues.json"

    def _get_patch_ops_file(self) -> str:
        """获取 patch 操作日志文件路径。"""
        if self.workspace_path:
            return os.path.join(self.workspace_path, "./logs/patch_ops.jsonl")
        return "./logs/patch_ops.jsonl"

    def _get_task_ops_file(self) -> str:
        """获取 task 操作日志文件路径。"""
        if self.workspace_path:
            return os.path.join(self.workspace_path, "./logs/task_ops.jsonl")
        return "./logs/task_ops.jsonl"

    def _append_patch_op(
        self,
        patch_id: str,
        task_id: str,
        old_status: str,
        new_status: str,
        actor: str = "system",
        source: str = "state_manager",
        reason: str = "",
    ):
        """追加写 patch 操作日志（JSONL）。"""
        ops_file = self._get_patch_ops_file()
        os.makedirs(os.path.dirname(ops_file) or ".", exist_ok=True)
        payload = {
            "op_id": f"POP-{uuid.uuid4().hex}",
            "ts": datetime.now().isoformat(),
            "actor": actor,
            "source": source,
            "task_id": task_id,
            "patch_id": patch_id,
            "old_status": old_status,
            "new_status": new_status,
            "reason": reason,
        }
        with self._file_lock(ops_file):
            with open(ops_file, "a", encoding="utf-8") as f:
                f.write(json.dumps(payload, ensure_ascii=False) + "\n")

    def _append_task_op(
        self,
        *,
        task_id: str,
        op_type: str,
        actor: str = "system",
        source: str = "state_manager",
        reason: str = "",
        note: str = "",
        old_assignee: str = "",
        new_assignee: str = "",
    ) -> None:
        """追加写 task 元数据操作日志（JSONL）。"""
        ops_file = self._get_task_ops_file()
        os.makedirs(os.path.dirname(ops_file) or ".", exist_ok=True)
        payload = {
            "op_id": f"TOP-{uuid.uuid4().hex}",
            "ts": datetime.now().isoformat(),
            "actor": actor,
            "source": source,
            "task_id": task_id,
            "op_type": op_type,
            "reason": reason,
            "note": note,
            "old_assignee": old_assignee,
            "new_assignee": new_assignee,
        }
        with self._file_lock(ops_file):
            with open(ops_file, "a", encoding="utf-8") as f:
                f.write(json.dumps(payload, ensure_ascii=False) + "\n")

    def _atomic_write_json(self, target_file: str, payload: dict[str, Any]):
        """原子写 JSON，避免并发写导致状态文件损坏。"""
        directory = os.path.dirname(target_file) or "."
        os.makedirs(directory, exist_ok=True)
        fd, temp_file = tempfile.mkstemp(prefix=".state_tmp_", suffix=".json", dir=directory)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(payload, f, ensure_ascii=False, indent=2)
                f.flush()
                os.fsync(f.fileno())
            os.replace(temp_file, target_file)
        finally:
            if os.path.exists(temp_file):
                os.remove(temp_file)

    def _to_epoch(self, ts: Any) -> float:
        """将时间戳字段转换为可比较的 epoch，异常时返回 -1。"""
        if not ts:
            return -1.0
        try:
            value = str(ts).replace("Z", "+00:00")
            return datetime.fromisoformat(value).timestamp()
        except (TypeError, ValueError):
            return -1.0

    def _pick_newer_task(self, latest_task: dict[str, Any], local_task: dict[str, Any]) -> dict[str, Any]:
        """按 updated_at/created_at 选择更新的任务版本。"""
        latest_ts = self._to_epoch(latest_task.get("updated_at") or latest_task.get("created_at"))
        local_ts = self._to_epoch(local_task.get("updated_at") or local_task.get("created_at"))
        return local_task if local_ts >= latest_ts else latest_task

    def _merge_conflicts(self, latest_conflicts: Any, local_conflicts: Any) -> list[dict[str, Any]]:
        """按 conflict_id 合并冲突列表，保留无 ID 条目。"""
        merged_by_id: dict[str, dict[str, Any]] = {}
        no_id_items: list[dict[str, Any]] = []

        for conflict in latest_conflicts or []:
            if not isinstance(conflict, dict):
                continue
            conflict_id = conflict.get("conflict_id")
            if conflict_id:
                merged_by_id[str(conflict_id)] = conflict
            else:
                no_id_items.append(conflict)

        for conflict in local_conflicts or []:
            if not isinstance(conflict, dict):
                continue
            conflict_id = conflict.get("conflict_id")
            if conflict_id:
                merged_by_id[str(conflict_id)] = conflict
            else:
                no_id_items.append(conflict)

        return list(merged_by_id.values()) + no_id_items

    def _merge_states_with_latest(self, latest_state: dict[str, Any]) -> dict[str, Any]:
        """将本地内存状态与磁盘最新状态合并，降低并发覆盖风险。"""
        latest_norm = self._normalize_state(latest_state if isinstance(latest_state, dict) else {})
        local_norm = self._normalize_state(self.state if isinstance(self.state, dict) else {})

        merged = dict(latest_norm)
        merged["version"] = local_norm.get("version") or latest_norm.get("version") or "2.0.0"
        merged["workspace"] = self.workspace_path or local_norm.get("workspace") or latest_norm.get("workspace") or ""
        merged["file_status"] = {
            **(latest_norm.get("file_status") or {}),
            **(local_norm.get("file_status") or {}),
        }
        merged["conflicts"] = self._merge_conflicts(latest_norm.get("conflicts"), local_norm.get("conflicts"))

        merged_tasks: dict[str, dict[str, Any]] = {}
        all_task_ids = set((latest_norm.get("tasks") or {}).keys()) | set((local_norm.get("tasks") or {}).keys())
        for task_id in all_task_ids:
            latest_task = (latest_norm.get("tasks") or {}).get(task_id)
            local_task = (local_norm.get("tasks") or {}).get(task_id)
            if latest_task and local_task:
                merged_tasks[task_id] = self._pick_newer_task(latest_task, local_task)
            elif local_task:
                merged_tasks[task_id] = local_task
            elif latest_task:
                merged_tasks[task_id] = latest_task

        merged["tasks"] = merged_tasks
        merged_patches: dict[str, dict[str, Any]] = {}
        all_patch_ids = set((latest_norm.get("patches") or {}).keys()) | set((local_norm.get("patches") or {}).keys())
        for patch_id in all_patch_ids:
            latest_patch = (latest_norm.get("patches") or {}).get(patch_id)
            local_patch = (local_norm.get("patches") or {}).get(patch_id)
            if latest_patch and local_patch:
                merged_patches[patch_id] = self._pick_newer_task(latest_patch, local_patch)
            elif local_patch:
                merged_patches[patch_id] = local_patch
            elif latest_patch:
                merged_patches[patch_id] = latest_patch

        merged["patches"] = merged_patches
        merged["active_tasks"] = list(latest_norm.get("active_tasks") or []) + [
            task_id
            for task_id in (local_norm.get("active_tasks") or [])
            if task_id not in (latest_norm.get("active_tasks") or [])
        ]
        merged["completed_tasks"] = list(latest_norm.get("completed_tasks") or []) + [
            task_id
            for task_id in (local_norm.get("completed_tasks") or [])
            if task_id not in (latest_norm.get("completed_tasks") or [])
        ]

        return self._normalize_state(merged)

    @contextmanager
    def _file_lock(
        self,
        target_file: str,
        timeout_sec: float = 5.0,
        stale_sec: float = 120.0,
        poll_interval: float = 0.05,
    ):
        """通过 lock 文件提供跨进程互斥，避免并发写冲突。

        锁文件路径用 realpath 归一化，确保与 ai_collab.governance.file_lock
        对同一账本拿到的是同一把锁（治理覆盖层 D5：所有写入共用互斥入口）。
        """
        lock_file = f"{os.path.realpath(target_file)}.lock"
        start = time.time()
        fd = None
        token = uuid.uuid4().hex

        while True:
            try:
                fd = os.open(lock_file, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                lock_payload = f"{token}|{os.getpid()}|{datetime.now().isoformat()}\n"
                os.write(fd, lock_payload.encode("utf-8"))
                break
            except FileExistsError:
                try:
                    if time.time() - os.path.getmtime(lock_file) > stale_sec:
                        os.remove(lock_file)
                        continue
                except FileNotFoundError:
                    continue

                if time.time() - start >= timeout_sec:
                    raise TimeoutError(f"获取文件锁超时: {lock_file}")
                time.sleep(poll_interval)

        try:
            yield
        finally:
            if fd is not None:
                os.close(fd)
            try:
                if os.path.exists(lock_file):
                    content = ""
                    with open(lock_file, encoding="utf-8") as f:
                        content = f.read(128)
                    if content.startswith(f"{token}|"):
                        os.remove(lock_file)
            except (FileNotFoundError, OSError):
                pass

    def _save_state(self):
        """保存状态到文件（项目 + 全局）"""
        project_state_file = self._get_state_file()
        with self._file_lock(project_state_file):
            latest_state: dict[str, Any] = {}
            if os.path.exists(project_state_file):
                try:
                    with open(project_state_file, encoding="utf-8") as f:
                        latest_state = json.load(f)
                except json.JSONDecodeError:
                    latest_state = {}

            self.state = self._merge_states_with_latest(latest_state)
            self.state["last_updated"] = datetime.now().isoformat()

            # 创建备份
            self._backup_state()

            # 保存项目状态
            self._atomic_write_json(project_state_file, self.state)

            # 同步到全局状态
            self._sync_to_global()

            # 更新 VSCode 输出
            VSCodeIntegration.update_vscode_output(
                f"状态已更新: {len(self.state['active_tasks'])} 个活跃任务", "AI Collab State"
            )

    def _commit_state_transaction(
        self,
        *,
        mutate: Callable[[], T],
        output_message: str | None = None,
        output_channel: str = "AI Collab Tasks",
    ) -> T:
        """在持有项目状态锁时刷新最新状态、执行修改并落盘。"""
        state_file = self._get_state_file()
        with self._file_lock(state_file):
            latest_state: dict[str, Any] = {}
            if os.path.exists(state_file):
                try:
                    with open(state_file, encoding="utf-8") as f:
                        latest_state = json.load(f)
                except json.JSONDecodeError:
                    latest_state = {}

            self.state = self._merge_states_with_latest(latest_state)
            result = mutate()
            self.state["last_updated"] = datetime.now().isoformat()
            self._backup_state()
            self._atomic_write_json(state_file, self.state)

        self._sync_to_global()
        if output_message:
            VSCodeIntegration.update_vscode_output(output_message, output_channel)
        return result

    def _backup_state(self):
        """创建状态备份"""
        timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        backup_file = os.path.join(self._get_backup_dir(), f"state_{timestamp}.json")

        try:
            self._atomic_write_json(backup_file, self.state)
        except Exception as e:
            print(f"警告: 状态备份失败: {e}")

    # 全局状态里「判不出是否为路径」的 key（如 workspace_path 为空时的 "unknown"）。
    # 这类 key 一律当作活着处理——宁可多留一条，也绝不误删。
    _GLOBAL_UNJUDGEABLE_KEYS = frozenset({"", "unknown"})

    @staticmethod
    def _resolve_global_key(key: str) -> str | None:
        """把全局状态里的 key 解析成可判断的绝对路径；解析不了就返回 None。"""
        try:
            return os.path.abspath(os.path.expanduser(key))
        except (OSError, ValueError):
            return None

    @staticmethod
    def _global_path_exists(path: str) -> bool:
        """路径是否还在。stat 不到但也没报「不存在」（权限等）时按**还在**处理。"""
        try:
            os.stat(path)
        except FileNotFoundError:
            return False
        except OSError:
            return True
        return True

    @staticmethod
    def _is_under_temp_dir(path: str) -> bool:
        """路径是否位于系统临时目录之下。

        临时目录里的东西按定义是**短命的**（pytest 的临时工作区就在这儿），
        消失即可回收——这是 2026-10-24 实测到的 1587 条泄漏的全部形态。
        用 realpath 比较：macOS 上 `/var/folders/...` 与 `/private/var/folders/...`
        是同一个目录，pytest 写进全局文件的是后者。
        """
        try:
            temp_root = os.path.realpath(tempfile.gettempdir())
            real_path = os.path.realpath(path)
        except OSError:
            return False
        return real_path == temp_root or real_path.startswith(temp_root + os.sep)

    def _global_entry_is_stale(self, value: Any) -> bool:
        """条目的 last_sync 是否已超过宽限期（宽限期从 last_sync 起算）。"""
        if not isinstance(value, dict):
            return False
        last_sync = self._to_epoch(value.get("last_sync"))
        if last_sync <= 0:
            return False
        return (time.time() - last_sync) / 86400.0 >= GLOBAL_STATE_DEAD_GRACE_DAYS

    def _global_entry_is_reclaimable(self, key: str, value: Any) -> bool:
        """判断某条全局状态记录是否**可以**被回收（两级判据）。

        ① 路径已不存在，且位于系统临时目录下 ⇒ **立即**回收。
        ② 路径已不存在，但不在临时目录下 ⇒ 需超过宽限期（默认 7 天）才回收。
           这一层专门保护「磁盘临时未挂载 / 目录刚被移动」的真实工作区——
           宁可让它多留几天，也不误删用户看得见的工作区。
        ③ 路径还在 ⇒ 不回收。
        ④ 判不出来（不是路径形状、stat 不到、last_sync 缺失）⇒ 不回收。
        """
        if not key or key in self._GLOBAL_UNJUDGEABLE_KEYS:
            return False
        resolved = self._resolve_global_key(key)
        if resolved is None:
            return False
        if self._global_path_exists(resolved):
            return False
        if self._is_under_temp_dir(resolved):
            return True
        return self._global_entry_is_stale(value)

    def _reclaim_dead_global_entries(self, global_state: dict[str, Any], current_key: str) -> list[str]:
        """回收可以回收的全局状态条目，返回被回收的 key 列表。

        当前正在写的条目（current_key）永不被回收——哪怕它自己的路径不存在，
        也要留着：它是这次写入的主体，不是历史垃圾。
        """
        reclaimed: list[str] = []
        for key in list(global_state.keys()):
            if key == current_key:
                continue
            if self._global_entry_is_reclaimable(key, global_state.get(key)):
                del global_state[key]
                reclaimed.append(key)
        return reclaimed

    def _global_eviction_order(self, global_state: dict[str, Any], current_key: str) -> list[tuple[str, Any]]:
        """给出容量淘汰的候选顺序：按 last_sync 从旧到新。

        last_sync 解析不出来的条目按「最旧」处理（_to_epoch 返回 -1.0）。
        当前正在写的条目排在最后，且永不被淘汰。
        """

        def sort_key(item: tuple[str, Any]) -> tuple[float, float]:
            key, value = item
            if key == current_key:
                return (float("inf"), 0.0)
            last_sync = value.get("last_sync") if isinstance(value, dict) else None
            return (self._to_epoch(last_sync), 0.0)

        return sorted(global_state.items(), key=sort_key)

    def _evict_global_entries_over_count_cap(self, global_state: dict[str, Any], current_key: str) -> list[str]:
        """条目数兜底：超过上限就按 last_sync 淘汰最旧的。"""
        evicted: list[str] = []
        overflow = len(global_state) - GLOBAL_STATE_MAX_ENTRIES
        if overflow <= 0:
            return evicted
        for key, _ in self._global_eviction_order(global_state, current_key):
            if len(evicted) >= overflow:
                break
            if key == current_key:
                continue
            del global_state[key]
            evicted.append(key)
        return evicted

    def _enforce_global_byte_cap(
        self,
        global_state_file: str,
        global_state: dict[str, Any],
        current_key: str,
    ) -> list[str]:
        """体积兜底：写回后若仍超上限，按 last_sync 淘汰最旧的并重写。

        用写后 `os.path.getsize`（O(1)）判断——正常路径零额外序列化开销；
        只有真超标才付出「按条目计字节」的代价。字节数按写回时**完全相同**的
        序列化方式算（`json.dumps(..., indent=2)`），所以上限是精确的。
        """
        try:
            size = os.path.getsize(global_state_file)
        except OSError:
            return []
        if size <= GLOBAL_STATE_MAX_BYTES:
            return []

        evicted: list[str] = []
        sizes = {
            key: len(json.dumps(value, ensure_ascii=False, indent=2).encode("utf-8"))
            for key, value in global_state.items()
        }
        # 整体体积 = 各条目体积之和 + 结构开销（缩进/分隔符）；`total` 取实际写回
        # 的字节数，淘汰时按各条目自己的体积扣减——上限因此是精确的。
        total = size
        for key, _ in self._global_eviction_order(global_state, current_key):
            if total <= GLOBAL_STATE_MAX_BYTES:
                break
            if key == current_key:
                continue
            total -= sizes.get(key, 0)
            del global_state[key]
            evicted.append(key)
        if evicted:
            self._atomic_write_json(global_state_file, global_state)
        return evicted

    def _sync_to_global(self):
        """同步状态到全局配置（跨工作区索引）。

        全局文件是**镜像**：每个工作区自己的状态文件才是事实源。这里只保留
        「路径还存在的」工作区条目，并执行容量兜底，避免死条目（测试临时目录等）
        无限累积——那是 2026-10-24 实测到的真实缺陷（1589 条里 1587 条是垃圾）。
        """
        global_state_file = VSCodeStateManager.get_global_state_file()
        with self._file_lock(global_state_file):
            # 读取现有全局状态
            global_state: dict[str, Any] = {}
            if os.path.exists(global_state_file):
                try:
                    with open(global_state_file, encoding="utf-8") as f:
                        global_state = json.load(f)
                except json.JSONDecodeError:
                    pass

            # 更新当前工作区的状态
            workspace_key = self.workspace_path or "unknown"
            global_state[workspace_key] = {
                "last_sync": datetime.now().isoformat(),
                "tasks": self.state["tasks"],
                "patches": self.state.get("patches", {}),
                "active_tasks": self.state["active_tasks"],
                "conflicts": self.state["conflicts"],
            }

            # ① 回收死条目（路径已不存在的工作区）
            reclaimed = self._reclaim_dead_global_entries(global_state, workspace_key)
            # ② 条目数兜底
            evicted = self._evict_global_entries_over_count_cap(global_state, workspace_key)
            # ③ 保存全局状态
            self._atomic_write_json(global_state_file, global_state)
            # ④ 体积兜底（写后量，正常路径零开销）
            evicted += self._enforce_global_byte_cap(global_state_file, global_state, workspace_key)

            if reclaimed or evicted:
                VSCodeIntegration.update_vscode_output(
                    f"全局状态回收：死条目 {len(reclaimed)} 条，容量淘汰 {len(evicted)} 条",
                    "AI Collab State",
                )

    def register_task(
        self,
        task_id: str,
        ai_type: str,
        description: str,
        files: list[str],
        vscode_context: dict[str, Any] | None = None,
        change_id: str | None = None,
        assignee: str | None = None,
        assignee_role: str | None = None,
        reviewer: str | None = None,
        primary_skill: str | None = None,
        support_skills: list[str] | None = None,
        acceptance_commands: list[str] | None = None,
        result_file: str | None = None,
        session_id: str | None = None,
        model_id: str | None = None,
        contract_required: bool = True,
    ) -> dict[str, Any]:
        """
        注册新任务

        Args:
            task_id: 任务唯一标识
            ai_type: AI 类型 (claude_code / copilot)
            description: 任务描述
            files: 涉及的文件列表
            vscode_context: VSCode 上下文信息

        Returns:
            任务信息字典
        """
        task = Task(
            task_id=task_id,
            ai_type=ai_type,
            description=description,
            files=files,
            status=TaskStatus.PENDING,
            vscode_context=vscode_context or {},
            change_id=change_id,
            assignee=assignee,
            # 未显式指定角色时按 orchestration 的 provider→role 绑定反查，
            # 避免新注册任务立刻卡在契约门禁（PROTOCOL §7.3 要求声明角色）。
            assignee_role=(
                self._normalize_non_empty_str(assignee_role)
                or self._default_assignee_role(assignee or ai_type)
                or self.TASK_CONTRACT_DEFAULT_ASSIGNEE_ROLE
            ),
            reviewer=reviewer,
            primary_skill=primary_skill,
            support_skills=[item for item in (support_skills or []) if isinstance(item, str) and item.strip()],
            acceptance_commands=[
                item for item in (acceptance_commands or []) if isinstance(item, str) and item.strip()
            ],
            result_file=result_file,
            contract_required=contract_required,
        )

        normalized_session_id = None if not session_id else normalize_session_id(session_id)
        normalized_model_id = None if not model_id else normalize_model_id(model_id)
        if session_id and not normalized_session_id:
            raise ValueError(f"session_id 格式非法: {session_id!r}（约束见 ai_collab/identity.py）")
        if model_id and not normalized_model_id:
            raise ValueError(f"model_id 格式非法: {model_id!r}（约束见 ai_collab/identity.py）")

        def _mutate() -> dict[str, Any]:
            if task_id in self.state["tasks"]:
                raise ValueError(f"任务ID已存在: {task_id}")
            task_dict: dict[str, Any] = asdict(task)
            # 身份字段不进 Task dataclass：它是契约层事实，按需写入即可，
            # 避免为两个可选字段改动整个状态模型的字段顺序与序列化形状。
            if normalized_session_id:
                task_dict["session_id"] = normalized_session_id
            if normalized_model_id:
                task_dict["model_id"] = normalized_model_id
            self.state["tasks"][task_id] = task_dict
            if task_id not in self.state["active_tasks"]:
                self.state["active_tasks"].append(task_id)
            return task_dict

        return self._commit_state_transaction(
            mutate=_mutate,
            output_message=f"任务已注册: {task_id} ({ai_type})",
        )

    def _normalize_actor_id(self, actor: str | None) -> str | None:
        """标准化状态写入 actor。"""
        if not isinstance(actor, str):
            return None
        normalized = actor.strip().lower()
        return normalized or None

    def _current_task_owner(self, task: dict[str, Any]) -> str | None:
        """获取任务当前 owner。"""
        return (
            self._normalize_non_empty_str(task.get("assignee"))
            or self._normalize_non_empty_str(task.get("ai_type"))
            or self._normalize_non_empty_str(task.get("assigned_to"))
        )

    def _active_ownership_lock(self, task: dict[str, Any]) -> dict[str, Any] | None:
        """获取激活中的 owner lock。"""
        ownership = task.get("ownership")
        if not isinstance(ownership, dict):
            return None

        owner = self._normalize_actor_id(str(ownership.get("owner", "")))
        if not owner:
            return None
        if not bool(ownership.get("lock_active", False)):
            return None

        lock_payload = dict(ownership)
        lock_payload["owner"] = owner
        return lock_payload

    def _assert_task_update_actor_allowed(
        self,
        *,
        task_id: str,
        task: dict[str, Any],
        status: TaskStatus,
        actor: str | None,
    ) -> None:
        """在 owner lock 激活时，拒绝非 owner 的迟到写入。"""
        lock = self._active_ownership_lock(task)
        if not lock:
            return

        normalized_actor = self._normalize_actor_id(actor)
        if normalized_actor in self.OWNERSHIP_SYSTEM_ACTORS:
            return
        if normalized_actor == lock["owner"]:
            return

        requested = status.value if isinstance(status, TaskStatus) else str(status)
        actor_display = normalized_actor or "<unspecified>"
        raise ValueError(
            "任务接管防并发拦截: "
            f"{task_id}; actor={actor_display}; owner={lock['owner']}; "
            f"requested_status={requested}. "
            "请先显式接管任务，或使用归属 owner 执行状态更新。"
        )

    def takeover_task(
        self,
        task_id: str,
        owner: str,
        *,
        actor: str | None = None,
        note: str | None = None,
        reason: str | None = None,
        source: str = "tasks.takeover",
    ) -> dict[str, Any]:
        """将任务归属锁定到指定 owner，防止其他 actor 迟到写入。"""
        normalized_owner = self._normalize_actor_id(owner)
        if not normalized_owner:
            raise ValueError("owner 不能为空")

        normalized_actor = self._normalize_actor_id(actor) or normalized_owner

        def _mutate() -> dict[str, Any]:
            if task_id not in self.state["tasks"]:
                raise ValueError(f"任务不存在: {task_id}")

            task = self.state["tasks"][task_id]
            old_owner = self._current_task_owner(task)
            now = datetime.now().isoformat()
            ownership = dict(task.get("ownership") or {})
            ownership.update(
                {
                    "owner": normalized_owner,
                    "previous_owner": old_owner,
                    "lock_active": True,
                    "locked_at": now,
                    "locked_by": normalized_actor,
                    "reason": (reason or "").strip(),
                    "source": source,
                }
            )
            task["ownership"] = ownership
            task["assignee"] = normalized_owner
            task["updated_at"] = now
            task.setdefault("notes", [])

            detail_parts = [
                f"[ownership] locked owner={normalized_owner}",
                f"previous_owner={old_owner or '<none>'}",
                f"actor={normalized_actor}",
            ]
            if reason:
                detail_parts.append(f"reason={reason.strip()}")
            if note:
                detail_parts.append(f"note={note.strip()}")
            task["notes"].append(f"[{now}] {'; '.join(detail_parts)}")

            return {
                "task_id": task_id,
                "owner": normalized_owner,
                "previous_owner": old_owner,
                "locked_at": now,
                "locked_by": normalized_actor,
                "lock_active": True,
            }

        return self._commit_state_transaction(
            mutate=_mutate,
            output_message=f"任务 owner 已锁定: {task_id} -> {normalized_owner}",
        )

    def repair_task_assignee(
        self,
        task_id: str,
        assignee: str,
        *,
        actor: str | None = None,
        note: str | None = None,
        reason: str | None = None,
        source: str = "tasks.repair_assignee",
    ) -> dict[str, Any]:
        """修复任务 assignee 元数据，并记录审计痕迹。"""
        normalized_assignee = self._normalize_actor_id(assignee)
        if not normalized_assignee:
            raise ValueError("assignee 不能为空")

        normalized_actor = self._normalize_actor_id(actor) or "system"

        def _mutate() -> dict[str, Any]:
            if task_id not in self.state["tasks"]:
                raise ValueError(f"任务不存在: {task_id}")

            task = self.state["tasks"][task_id]
            old_assignee = self._current_task_owner(task) or ""
            now = datetime.now().isoformat()
            task["assignee"] = normalized_assignee
            task["updated_at"] = now
            task.setdefault("notes", [])

            detail_parts = [
                f"[assignee-repair] old_assignee={old_assignee or '<none>'}",
                f"new_assignee={normalized_assignee}",
                f"actor={normalized_actor}",
            ]
            if reason:
                detail_parts.append(f"reason={reason.strip()}")
            if note:
                detail_parts.append(f"note={note.strip()}")
            if source:
                detail_parts.append(f"source={source}")
            task["notes"].append(f"[{now}] {'; '.join(detail_parts)}")

            self._append_task_op(
                task_id=task_id,
                op_type="repair_assignee",
                actor=normalized_actor,
                source=source,
                reason=(reason or "").strip(),
                note=(note or "").strip(),
                old_assignee=old_assignee,
                new_assignee=normalized_assignee,
            )

            return {
                "task_id": task_id,
                "old_assignee": old_assignee,
                "new_assignee": normalized_assignee,
                "actor": normalized_actor,
                "updated_at": now,
            }

        return self._commit_state_transaction(
            mutate=_mutate,
            output_message=f"任务 assignee 已修复: {task_id} -> {normalized_assignee}",
        )

    def update_task_status(
        self,
        task_id: str,
        status: TaskStatus,
        note: str | None = None,
        actor: str | None = None,
    ) -> dict[str, Any]:
        """
        更新任务状态

        Args:
            task_id: 任务ID
            status: 新状态
            note: 可选备注
        """

        def _mutate() -> dict[str, Any]:
            if task_id not in self.state["tasks"]:
                raise ValueError(f"任务不存在: {task_id}")

            task = self.state["tasks"][task_id]
            old_status = task["status"]
            self._assert_task_update_actor_allowed(
                task_id=task_id,
                task=task,
                status=status,
                actor=actor,
            )

            # 新工单契约门禁：契约任务不得在字段缺失时进入 implementing。
            if status == TaskStatus.IMPLEMENTING:
                contract_check = self.validate_task_contract(task_id)
                if not contract_check.get("valid", True):
                    missing = ",".join(contract_check.get("missing_fields", []))
                    invalid = ",".join(contract_check.get("invalid_fields", []))
                    raise ValueError(f"任务契约校验失败: {task_id}; missing=[{missing}] invalid=[{invalid}]")
            if status == TaskStatus.COMPLETED:
                self._validate_result_artifact_for_completion(task_id, task)

            now = datetime.now().isoformat()
            task["status"] = status.value
            task["updated_at"] = now

            if note:
                task.setdefault("notes", [])
                task["notes"].append(f"[{now}] {note}")

            if status in {TaskStatus.COMPLETED, TaskStatus.FAILED, TaskStatus.CANCELLED}:
                task["completed_at"] = now
                if task_id in self.state["active_tasks"]:
                    self.state["active_tasks"].remove(task_id)
                if task_id not in self.state["completed_tasks"]:
                    self.state["completed_tasks"].append(task_id)
            else:
                task["completed_at"] = None
                if task_id in self.state["completed_tasks"]:
                    self.state["completed_tasks"].remove(task_id)
                if task_id not in self.state["active_tasks"]:
                    self.state["active_tasks"].append(task_id)

            return {
                "task_id": task_id,
                "old_status": old_status,
                "new_status": status.value,
                "updated_at": task["updated_at"],
            }

        return self._commit_state_transaction(
            mutate=_mutate,
            output_message=f"任务状态更新: {task_id} -> {status.value}",
        )

    def update_task_contract(
        self,
        task_id: str,
        *,
        change_id: str | None = None,
        assignee: str | None = None,
        assignee_role: str | None = None,
        reviewer: str | None = None,
        primary_skill: str | None = None,
        support_skills: list[str] | None = None,
        acceptance_commands: list[str] | None = None,
        result_file: str | None = None,
        session_id: str | None = None,
        model_id: str | None = None,
        note: str | None = None,
        actor: str | None = None,
    ) -> dict[str, Any]:
        """更新任务契约字段，且不改变任务状态。

        与 update_task_status 分开的原因：契约字段是工单的"内容"，
        状态是工单的"进度"。混在一条命令里会导致只想改验收命令时
        顺带把状态重置（历史 CLI 行为），也让契约修正无法追溯。

        Args:
            task_id: 任务唯一标识
            change_id: OpenSpec 变更 ID 或特殊标签
            assignee: 路由键（Agent 提供商标签）。PROTOCOL §7.3 已改为
                session_id + model_id 声明身份，此字段降级为运行时投递键。
            assignee_role: 承接角色代号（PROTOCOL §7.3 的 assignee_role，如 AGENT_EXEC）
            reviewer: 审核者
            primary_skill: 主技能
            support_skills: 支撑技能列表
            acceptance_commands: 验收命令列表
            result_file: 结果文件相对路径
            session_id: 执行会话标识（PROTOCOL §7.3 身份字段）
            model_id: 执行模型标识（PROTOCOL §7.3 身份字段）
            note: 可选备注，会写入任务 notes
            actor: 写入者标识，用于 owner lock 判定
        """

        def _mutate() -> dict[str, Any]:
            if task_id not in self.state["tasks"]:
                raise ValueError(f"任务不存在: {task_id}")

            task = self.state["tasks"][task_id]
            updated: dict[str, Any] = {}

            def _set_str(field: str, value: str | None) -> None:
                normalized = self._normalize_non_empty_str(value)
                if normalized is None:
                    return
                if task.get(field) != normalized:
                    task[field] = normalized
                    updated[field] = normalized

            def _set_list(field: str, value: list[str] | None) -> None:
                if value is None:
                    return
                normalized = self._normalize_non_empty_list(value)
                if not normalized:
                    return
                if task.get(field) != normalized:
                    task[field] = normalized
                    updated[field] = normalized

            _set_str("change_id", change_id)
            _set_str("assignee", assignee)
            _set_str("assignee_role", assignee_role)
            _set_str("reviewer", reviewer)
            _set_str("primary_skill", primary_skill)
            _set_str("result_file", result_file)
            _set_list("support_skills", support_skills)
            _set_list("acceptance_commands", acceptance_commands)

            def _set_identity(field: str, value: str | None) -> None:
                """身份字段只接受合法格式，非法即报错——静默丢弃会让工单看起来「已声明」。"""
                if value is None:
                    return
                raw = value.strip()
                if not raw:
                    return
                normalized = normalize_session_id(raw) if field == "session_id" else normalize_model_id(raw)
                if not normalized:
                    raise ValueError(f"{field} 格式非法: {value!r}（约束见 ai_collab/identity.py）")
                if task.get(field) != normalized:
                    task[field] = normalized
                    updated[field] = normalized

            _set_identity("session_id", session_id)
            _set_identity("model_id", model_id)

            if not updated:
                return {
                    "task_id": task_id,
                    "updated_fields": {},
                    "updated_at": task.get("updated_at"),
                }

            now = datetime.now().isoformat()
            task["updated_at"] = now
            if note:
                task.setdefault("notes", [])
                task["notes"].append(f"[{now}] {note}")

            return {
                "task_id": task_id,
                "updated_fields": updated,
                "updated_at": now,
            }

        return self._commit_state_transaction(
            mutate=_mutate,
            output_message=f"任务契约已更新: {task_id}",
        )

    def register_patch(
        self,
        patch_id: str,
        task_id: str,
        title: str,
        files: list[str],
        assignee: str = "",
        status: PatchStatus = PatchStatus.PENDING,
        note: str | None = None,
        actor: str = "system",
        source: str = "patch.create",
        reason: str = "",
    ) -> dict[str, Any]:
        """注册 patch。"""
        patches = self.state.setdefault("patches", {})
        if patch_id in patches:
            raise ValueError(f"Patch ID已存在: {patch_id}")

        patch = Patch(
            patch_id=patch_id,
            task_id=task_id,
            title=title,
            files=files,
            assignee=assignee,
            status=status,
        )
        item = asdict(patch)
        if note:
            item["notes"].append(f"[{datetime.now().isoformat()}] {note}")
        patches[patch_id] = item
        self._append_patch_op(
            patch_id=patch_id,
            task_id=task_id,
            old_status="",
            new_status=status.value,
            actor=actor,
            source=source,
            reason=reason or note or "create",
        )
        self._save_state()
        return item

    def update_patch_status(
        self,
        patch_id: str,
        status: PatchStatus,
        note: str | None = None,
        result_file: str | None = None,
        actor: str = "system",
        source: str = "patch.update",
        reason: str = "",
    ) -> dict[str, Any]:
        """更新 patch 状态。"""
        patches = self.state.setdefault("patches", {})
        if patch_id not in patches:
            raise ValueError(f"Patch 不存在: {patch_id}")

        patch = patches[patch_id]
        old_status = str(patch.get("status", PatchStatus.PENDING.value))
        patch["status"] = status.value
        patch["updated_at"] = datetime.now().isoformat()
        patch.setdefault("notes", [])

        if note:
            patch["notes"].append(f"[{datetime.now().isoformat()}] {note}")
        if result_file:
            patch["result_file"] = result_file
        if status in {PatchStatus.COMPLETED, PatchStatus.CANCELLED}:
            patch["completed_at"] = datetime.now().isoformat()
        elif status == PatchStatus.IN_PROGRESS:
            patch["completed_at"] = None

        self._append_patch_op(
            patch_id=patch_id,
            task_id=str(patch.get("task_id", "")),
            old_status=old_status,
            new_status=status.value,
            actor=actor,
            source=source,
            reason=reason or note or "",
        )
        self._save_state()
        return {
            "patch_id": patch_id,
            "old_status": old_status,
            "new_status": status.value,
            "updated_at": patch["updated_at"],
        }

    def get_patch(self, patch_id: str) -> dict[str, Any] | None:
        """获取 patch 信息。"""
        patches = cast(dict[str, Any], self.state.get("patches", {}))
        result = patches.get(patch_id)
        return cast(dict[str, Any], result) if result is not None else None

    def list_patches(
        self,
        status_filter: str | None = None,
        task_id: str | None = None,
    ) -> list[dict[str, Any]]:
        """列出 patch。"""
        patches = list(self.state.get("patches", {}).values())
        if status_filter:
            patches = [p for p in patches if str(p.get("status")) == status_filter]
        if task_id:
            patches = [p for p in patches if str(p.get("task_id")) == task_id]
        return patches

    def check_conflicts(self, ai_type: str, files: list[str], check_mode: str = "both") -> list[dict[str, Any]]:
        """
        检查文件冲突

        Args:
            ai_type: 当前 AI 类型
            files: 要修改的文件列表
            check_mode: 检查模式 ('on_save', 'command', 'both')

        Returns:
            冲突列表
        """
        conflicts = []
        file_set = set(files)

        # 标记文件状态为修改中
        for file_path in files:
            self.state.setdefault("file_status", {})[file_path] = FileStatus.MODIFIED.value

        # 检查与其他任务的冲突
        for task_id, task in self.state["tasks"].items():
            # 跳过自己 AI 的任务
            if task.get("ai_type") == ai_type:
                continue

            # 只检查活跃状态的任务
            if task.get("status") not in [s.value for s in self.CONFLICT_STATUSES]:
                continue

            # 检查文件重叠
            task_files_raw = task.get("files", [])
            task_files = set(task_files_raw if isinstance(task_files_raw, list) else [])
            overlapping = file_set & task_files

            if overlapping:
                conflict = {
                    "task_id": task_id,
                    "ai_type": task.get("ai_type", "unknown"),
                    "description": task.get("description", ""),
                    "status": task.get("status", TaskStatus.PENDING.value),
                    "overlapping_files": list(overlapping),
                    "detected_at": datetime.now().isoformat(),
                    "check_mode": check_mode,
                }
                conflicts.append(conflict)

                # 标记文件为冲突状态
                for file_path in overlapping:
                    self.state.setdefault("file_status", {})[file_path] = FileStatus.CONFLICT.value

                # 记录冲突
                self._record_conflict(task_id, ai_type, list(overlapping), check_mode)

                # VSCode 通知
                VSCodeIntegration.update_vscode_output(
                    f"冲突检测: {ai_type} 与 {task_id} 在 {len(overlapping)} 个文件上冲突",
                    "AI Collab Conflicts",
                )

        self._save_state()
        return conflicts

    def _record_conflict(self, task_id: str, conflicting_ai: str, files: list[str], check_mode: str):
        """记录冲突到问题文件"""
        task = self.state["tasks"].get(task_id)
        if not task:
            return

        conflict_entry = {
            "conflict_id": f"CONFLICT-{uuid.uuid4().hex}",
            "task_id_1": task_id,
            "task_id_2": f"ATTEMPT-{conflicting_ai}",
            "ai_type_1": task.get("ai_type", "unknown"),
            "ai_type_2": conflicting_ai,
            "overlapping_files": files,
            "detected_at": datetime.now().isoformat(),
            "status": "open",
            "check_mode": check_mode,
        }

        issues_file = self._get_issues_file()
        os.makedirs(os.path.dirname(issues_file) or ".", exist_ok=True)

        with self._file_lock(issues_file):
            # 加载或创建问题文件
            issues: dict[str, Any] = {"issues": []}
            if os.path.exists(issues_file):
                try:
                    with open(issues_file, encoding="utf-8") as f:
                        issues = json.load(f)
                except (OSError, json.JSONDecodeError):
                    issues = {"issues": []}

            if not isinstance(issues.get("issues"), list):
                issues["issues"] = []

            issues["issues"].append(conflict_entry)
            self._atomic_write_json(issues_file, issues)

    def get_task(self, task_id: str) -> dict[str, Any] | None:
        """获取任务信息"""
        tasks = cast(dict[str, Any], self.state["tasks"])
        result = tasks.get(task_id)
        return cast(dict[str, Any], result) if result is not None else None

    def _evaluate_task_contract(self, task: dict[str, Any]) -> dict[str, Any]:
        """评估单个任务是否满足工单契约字段。"""
        missing_fields: list[str] = []
        invalid_fields: list[str] = []

        for field_name in self.TASK_CONTRACT_REQUIRED_STR_FIELDS:
            value = task.get(field_name)
            if value is None:
                missing_fields.append(field_name)
                continue
            if not isinstance(value, str) or not value.strip():
                invalid_fields.append(field_name)
                continue
            if field_name == "change_id" and not self._is_valid_change_id(value):
                invalid_fields.append(field_name)

        for field_name in self.TASK_CONTRACT_REQUIRED_LIST_FIELDS:
            value = task.get(field_name)
            if value is None:
                missing_fields.append(field_name)
                continue
            if not isinstance(value, list) or not value:
                invalid_fields.append(field_name)
                continue
            if any(not isinstance(item, str) or not item.strip() for item in value):
                invalid_fields.append(field_name)

        # 身份：切点之后必填，切点之前按历史处理（不判错、不编造，只计数）。
        identity = resolve_identity(task)
        if identity["state"] == "missing":
            missing_fields.extend(self.TASK_CONTRACT_IDENTITY_FIELDS)
        elif identity["state"] == "invalid":
            invalid_fields.extend(
                name for name in self.TASK_CONTRACT_IDENTITY_FIELDS if task.get(name) and not identity.get(name)
            )

        valid = not missing_fields and not invalid_fields
        return {
            "valid": valid,
            "missing_fields": missing_fields,
            "invalid_fields": invalid_fields,
            "identity_state": identity["state"],
            "legacy_identity": identity["state"] == "legacy",
        }

    def _normalize_non_empty_str(self, value: Any) -> str | None:
        """标准化非空字符串。"""
        if not isinstance(value, str):
            return None
        normalized = value.strip()
        return normalized if normalized else None

    def _normalize_non_empty_list(self, value: Any) -> list[str]:
        """标准化字符串列表，过滤空值。"""
        if not isinstance(value, list):
            return []
        return [item.strip() for item in value if isinstance(item, str) and item.strip()]

    def _default_primary_skill(self, ai_type: str) -> str:
        """按执行者默认主技能。"""
        normalized = ai_type.strip().lower()
        mapping = {
            "codex": "duoai-coordinator",
            "claude_code": "backend-architect",
            "codearts_agent": "api-test-pro",
            "copilot": "api-test-pro",
        }
        return mapping.get(normalized, "planning-with-files")

    def _default_assignee_role(self, assignee: str) -> str | None:
        """按 orchestration 的 provider→role 绑定反查角色代号。

        PROTOCOL §7.3 要求工单声明 assignee_role（角色代号）与
        assignee_provider（实际提供商）；本仓库的 state 用 assignee 承载
        provider，assignee_role 需要从编排配置反查。
        """
        normalized = self._normalize_non_empty_str(assignee)
        if not normalized:
            return None

        workspace = str(self.workspace_path or "").strip()
        if not workspace:
            # 没有工作区就不要实例化 OrchestrationConfig，
            # 否则它会在当前目录建出 config/ 目录。
            return None

        try:
            from .orchestration import OrchestrationConfig
        except ImportError:  # pragma: no cover - 编排模块不可用时降级
            return None

        try:
            config = OrchestrationConfig(workspace_path=workspace)
            if not config.load():
                return None
        except OSError:
            return None

        matched: list[tuple[str, str]] = []
        for role_id, role in config.roles.items():
            provider = str((role.binding or {}).get("provider") or "").strip()
            if provider and provider == normalized:
                matched.append((role_id, str(role.raci_role or "").strip().upper()))

        if not matched:
            # 编排配置里没有该 provider 的绑定时，退到静态默认表
            return self.TASK_CONTRACT_DEFAULT_ROLE_BY_ASSIGNEE.get(normalized)

        # 优先 R（执行位），其次 AGENT_EXEC，最后按角色代号排序取第一个
        for role_id, raci in matched:
            if raci == "R":
                return role_id
        for role_id, _ in matched:
            if role_id == "AGENT_EXEC":
                return role_id
        return sorted(role_id for role_id, _ in matched)[0]

    def _default_result_file(self, task_id: str) -> str:
        """生成默认结果文件路径。"""
        safe_task_id = task_id.strip() or "UNKNOWN-TASK"
        return f"collaboration/results/RESULT_{safe_task_id}.md"

    def _workspace_root(self) -> str:
        """获取工作区根目录。"""
        return self.workspace_path or VSCodeIntegration.get_workspace_path() or os.getcwd()

    def _resolve_result_file_path(self, result_file: str) -> str:
        """将 result_file 解析为绝对路径。"""
        normalized = result_file.strip()
        if os.path.isabs(normalized):
            return normalized
        return os.path.join(self._workspace_root(), normalized)

    def _normalize_command_text(self, command: str) -> str:
        """压缩命令文本中的空白，便于在结果文件中做稳健匹配。"""
        return " ".join(str(command or "").split())

    def _validate_result_artifact_for_completion(self, task_id: str, task: dict[str, Any]):
        """completed 状态门禁：结果文件必须存在、具备最小章节，并覆盖验收命令。"""
        result_file = self._normalize_non_empty_str(task.get("result_file"))
        if not result_file:
            inferred_path = os.path.join(
                self._workspace_root(),
                "collaboration",
                "results",
                f"RESULT_{task_id}.md",
            )
            if os.path.exists(inferred_path):
                result_file = os.path.relpath(inferred_path, self._workspace_root())
                task["result_file"] = result_file
            else:
                raise ValueError(f"任务结果门禁失败: {task_id}; missing result_file")

        resolved_path = self._resolve_result_file_path(result_file)
        if not os.path.exists(resolved_path):
            raise ValueError(f"任务结果门禁失败: {task_id}; result_file not found: {result_file}")

        try:
            with open(resolved_path, encoding="utf-8") as f:
                content = f.read()
        except OSError as exc:
            raise ValueError(f"任务结果门禁失败: {task_id}; unable to read result_file: {result_file}") from exc

        if not content.strip():
            raise ValueError(f"任务结果门禁失败: {task_id}; result_file is empty: {result_file}")

        # 章节判据唯一实现见 ai_collab/result_file_contract.py（PROTOCOL §7.4，台账 N41）。
        # 这里曾经是「子串匹配 + 三组替代词 + 回滚当作风险的替代词」，与回执桥的
        # 字面 `## 测试结论` 判据互相矛盾：合规文件被回执桥拦、缺强制段的文件两处放行。
        missing_sections = missing_result_sections(content)

        if missing_sections:
            missing_label = ",".join(missing_sections)
            # N88：只报「缺什么」不够，还要报「怎么改」+ 去哪看规则。
            raise ValueError(
                f"任务结果门禁失败: {task_id}; result_file missing sections=[{missing_label}]; "
                f"{describe_missing(content)}；契约见 PROTOCOL §7.4（ai_collab/result_file_contract.py）；"
                f"可先用 `python3 -m ai_collab.cli tasks check-result --file {result_file}` 预检"
            )

        # 否定信号判据与章节契约无关，仍用小写全文匹配。
        lowered = content.lower()
        negative_hits: list[str] = []
        for marker in self.TASK_RESULT_NEGATIVE_SIGNAL_MARKERS:
            if marker.lower() in lowered:
                negative_hits.append(marker)
        if negative_hits:
            negative_label = ",".join(negative_hits)
            raise ValueError(f"任务结果门禁失败: {task_id}; result_file contains_negative_signals=[{negative_label}]")

        acceptance_commands = task.get("acceptance_commands")
        if isinstance(acceptance_commands, list):
            normalized_content = self._normalize_command_text(content)
            missing_commands: list[str] = []
            for command in acceptance_commands:
                normalized_command = self._normalize_command_text(command)
                if normalized_command and normalized_command not in normalized_content:
                    missing_commands.append(str(command))
            if missing_commands:
                missing_label = " | ".join(missing_commands)
                raise ValueError(
                    f"任务结果门禁失败: {task_id}; result_file missing acceptance_commands=[{missing_label}]"
                )

    def _is_valid_change_id(self, change_id: str) -> bool:
        """校验 change_id 是否为白名单标签或真实 OpenSpec 变更。"""
        normalized = change_id.strip()
        if normalized in self.TASK_CONTRACT_SPECIAL_CHANGE_IDS:
            return True

        if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", normalized):
            return False

        workspace = self._workspace_root()
        open_changes_dir = os.path.join(workspace, "openspec", "changes")
        direct_change_dir = os.path.join(open_changes_dir, normalized)
        if os.path.isdir(direct_change_dir):
            return True

        archive_root = os.path.join(open_changes_dir, "archive")
        if not os.path.isdir(archive_root):
            return False

        suffix = f"-{normalized}"
        for item in os.listdir(archive_root):
            archive_item = os.path.join(archive_root, item)
            if item.endswith(suffix) and os.path.isdir(archive_item):
                return True
        return False

    def validate_task_contract(self, task_id: str) -> dict[str, Any]:
        """
        校验单个任务工单契约。
        """
        task = self.get_task(task_id)
        if not task:
            raise ValueError(f"任务不存在: {task_id}")

        check = self._evaluate_task_contract(task)
        check["task_id"] = task_id
        check["skipped"] = False
        return check

    def validate_task_contracts(
        self,
        scope: str = "active",
    ) -> dict[str, Any]:
        """
        批量校验工单契约。

        Args:
            scope: active | all
        """
        if scope not in {"active", "all"}:
            raise ValueError(f"不支持的 scope: {scope}")

        if scope == "active":
            tasks = self.get_active_tasks()
        else:
            tasks = self.get_all_tasks()

        checked = 0
        skipped = 0
        legacy_identity = 0
        issues: list[dict[str, Any]] = []

        for task in tasks:
            task_id = str(task.get("task_id", ""))
            if not task_id:
                continue

            checked += 1
            check = self._evaluate_task_contract(task)
            if check.get("legacy_identity"):
                legacy_identity += 1
            if check["valid"]:
                continue

            issues.append(
                {
                    "task_id": task_id,
                    "missing_fields": check["missing_fields"],
                    "invalid_fields": check["invalid_fields"],
                    "identity_state": check.get("identity_state", ""),
                    "remediation": (
                        "re-register task with --change-id --session-id --model-id --reviewer "
                        "--primary-skill --support-skills --acceptance-commands --result-file "
                        "or update task metadata to satisfy contract"
                    ),
                }
            )

        return {
            "scope": scope,
            "checked_tasks": checked,
            "skipped_tasks": skipped,
            "legacy_identity": legacy_identity,
            "invalid_count": len(issues),
            "valid": len(issues) == 0,
            "issues": issues,
        }

    def _identity_input_source(self) -> dict[str, Any]:
        """身份审计的输入来源说明，让账本条数不再被误读为全量。"""
        meta = self.state.get(self.MD_SYNC_META_KEY)
        if not isinstance(meta, dict) or not meta:
            return {
                "synced": False,
                "synced_count": 0,
                "synced_at": "",
                "text": "未同步过 md；审计仅覆盖当前账本，不能解释为全量",
            }
        synced_at = str(meta.get("synced_at") or "")
        synced_count = int(meta.get("synced_count") or 0)
        return {
            "synced": True,
            "synced_count": synced_count,
            "synced_at": synced_at,
            "text": f"账本源自 md 同步（{synced_at}，{synced_count} 条）",
        }

    def sync_tasks_from_md(
        self,
        tasks_dir: str | Path,
        *,
        dry_run: bool = False,
        only: list[str] | None = None,
    ) -> dict[str, Any]:
        """把 `collaboration/tasks/TASK-*.md` 已声明的事实同步进当前工作树账本。

        为什么需要这一步：账本在 gitignored 的 `logs/` 下，每个工作树各一份。
        全新检出的账本为空，直接跑身份审计会报 `total=0`，那不是「没有历史欠账」，
        只是「这台机器没同步过」。同步让审计覆盖集合等于磁盘 md 集合。

        严格单向：只从 md 写账本，绝不回写 md；只写 md **已声明**的身份字段，
        缺失字段留空由 `resolve_identity` 判 legacy / partial。不推导、不补全、不编造。

        边界：md 后来删掉身份字段时，账本里已有的身份不会被清空
        （`update_task_contract` 对空值跳过）。这是有意保守——避免一次误删 md 字段
        就把已核验的身份抹掉；如需清空，须显式走 `tasks update` 的人工流程。
        """
        from .task_md_sync import collect_task_files, declared_identity, parse_frontmatter

        directory = Path(tasks_dir)
        files = collect_task_files(directory, only)
        if not files:
            return {
                "dry_run": dry_run,
                "source_files": 0,
                "created": 0,
                "updated": 0,
                "unchanged": 0,
                "items": [],
                "error": f"没有找到工单文件：{directory}",
            }

        plans: list[dict[str, Any]] = []
        for path in files:
            fm = parse_frontmatter(path)
            task_id = str(fm.get("task_id") or path.stem)
            identity = declared_identity(fm)
            existing = self.state.get("tasks", {}).get(task_id)
            if existing is None:
                action = "create"
            elif any(str(existing.get(field) or "") != value for field, value in identity.items()):
                action = "update"
            else:
                action = "unchanged"
            plans.append({"path": path, "frontmatter": fm, "task_id": task_id, "identity": identity, "action": action})

        counts = {
            "created": sum(p["action"] == "create" for p in plans),
            "updated": sum(p["action"] == "update" for p in plans),
            "unchanged": sum(p["action"] == "unchanged" for p in plans),
        }
        if dry_run:
            return {
                "dry_run": True,
                "source_files": len(files),
                **counts,
                "items": [{"task_id": p["task_id"], "action": p["action"]} for p in plans],
            }

        applied = {"create": 0, "update": 0}
        for plan in plans:
            if plan["action"] == "unchanged":
                continue
            fm = plan["frontmatter"]
            task_id = plan["task_id"]
            identity = plan["identity"]
            if plan["action"] == "create":
                self.register_task(
                    task_id=task_id,
                    ai_type=str(fm.get("assignee") or "claude_code"),
                    description=plan["path"].stem,
                    files=[],
                    vscode_context={"source": "sync-from-md"},
                    change_id=fm.get("change_id"),
                    assignee=fm.get("assignee"),
                    assignee_role=fm.get("assignee_role"),
                    reviewer=fm.get("reviewer"),
                    primary_skill=fm.get("primary_skill"),
                    support_skills=fm.get("support_skills"),
                    acceptance_commands=fm.get("acceptance_commands"),
                    result_file=fm.get("result_file"),
                    session_id=identity.get("session_id"),
                    model_id=identity.get("model_id"),
                )
            else:
                self.update_task_contract(
                    task_id,
                    session_id=identity.get("session_id"),
                    model_id=identity.get("model_id"),
                    note="md 同步：只写已声明身份",
                    actor="md_sync",
                )
            applied[plan["action"]] += 1

        def _record_sync() -> None:
            # register_task 不接受 created_at，创建时用它自己的当前时间。
            # 那会让切点前的历史工单被误判成「切点后缺身份」（missing），
            # 因此这里按 md 里已声明的事实覆盖——同步的事实源必须是 md。
            for plan in plans:
                created = str(plan["frontmatter"].get("created_at") or "").strip()
                if not created:
                    continue
                task = self.state.get("tasks", {}).get(plan["task_id"])
                if isinstance(task, dict):
                    task["created_at"] = created
            self.state[self.MD_SYNC_META_KEY] = {
                "synced_at": datetime.now().isoformat(),
                "synced_count": len(files),
                "created": applied["create"],
                "updated": applied["update"],
                "source_files": len(files),
                "actor": "sync-from-md",
            }

        self._commit_state_transaction(mutate=_record_sync, output_message="md 同步元数据已记录")
        return {
            "dry_run": False,
            "source_files": len(files),
            "created": applied["create"],
            "updated": applied["update"],
            "unchanged": counts["unchanged"],
            "items": [{"task_id": p["task_id"], "action": p["action"]} for p in plans],
        }

    def audit_task_identity(self, scope: str = "all", apply: bool = False) -> dict[str, Any]:
        """身份迁移审计：逐条给出身份状态，只按注册表事实补路由键，不编造身份。

        - declared：session_id + model_id 齐全且合法
        - partial：只给了其中一个（可补齐，但补什么得由人决定）
        - legacy：切点之前创建且未声明（历史欠账，无事实可依，保持原样）
        - missing：切点之后创建且未声明（必须补，否则契约不合法）
        - invalid：给了但格式非法

        写入只在一种情况下发生：工单已有 session_id 但缺 `assignee` 路由键，且该会话在
        注册表里可查——写入的是注册表里的事实，不是推测。
        """
        if scope not in {"active", "all"}:
            raise ValueError(f"不支持的 scope: {scope}")

        tasks = self.get_active_tasks() if scope == "active" else self.get_all_tasks()
        counts = {"declared": 0, "partial": 0, "legacy": 0, "missing": 0, "invalid": 0}
        details: list[dict[str, Any]] = []
        route_fillable: list[dict[str, str]] = []
        applied: list[str] = []

        workspace = Path(self._workspace_root())
        for task in tasks:
            task_id = str(task.get("task_id") or "")
            if not task_id:
                continue

            identity = resolve_identity(task)
            state = identity["state"]
            has_session = bool(str(task.get("session_id") or "").strip())
            has_model = bool(str(task.get("model_id") or "").strip())
            if state != "invalid" and has_session != has_model:
                state = "partial"
            counts[state] = counts.get(state, 0) + 1

            entry = {
                "task_id": task_id,
                "state": state,
                "session_id": str(task.get("session_id") or ""),
                "model_id": str(task.get("model_id") or ""),
                "created_at": str(task.get("created_at") or ""),
            }
            details.append(entry)

            if has_session and not str(task.get("assignee") or "").strip():
                derived = derive_assignee_from_session(workspace, str(task.get("session_id")))
                if derived:
                    route_fillable.append({"task_id": task_id, "assignee": derived})
                    if apply:
                        self.update_task_contract(
                            task_id,
                            assignee=derived,
                            note="身份审计：按会话注册表补路由键",
                            actor="identity_audit",
                        )
                        applied.append(task_id)

        return {
            "scope": scope,
            "apply": apply,
            "cutoff": IDENTITY_REQUIRED_SINCE,
            "total": len(details),
            "counts": counts,
            "input_source": self._identity_input_source(),
            "route_fillable": route_fillable,
            "applied": applied,
            "details": details,
        }

    def migrate_task_contracts(
        self,
        scope: str = "all",
        dry_run: bool = False,
        default_change_id: str | None = None,
        reviewer: str | None = None,
    ) -> dict[str, Any]:
        """
        迁移历史任务到契约完整态，消除 legacy 分支依赖。

        Args:
            scope: active | all
            dry_run: 仅预览，不落盘
            default_change_id: 缺省 change_id
            reviewer: 缺省 reviewer
        """
        if scope not in {"active", "all"}:
            raise ValueError(f"不支持的 scope: {scope}")

        change_id_fallback = self._normalize_non_empty_str(default_change_id) or self.TASK_CONTRACT_DEFAULT_CHANGE_ID
        reviewer_fallback = self._normalize_non_empty_str(reviewer) or self.TASK_CONTRACT_DEFAULT_REVIEWER

        if scope == "active":
            candidate_ids = [
                task_id for task_id in self.state.get("active_tasks", []) if task_id in self.state.get("tasks", {})
            ]
        else:
            candidate_ids = list(self.state.get("tasks", {}).keys())

        migrated_task_ids: list[str] = []
        already_compliant = 0
        legacy_detected = 0
        invalid_after_migration: list[dict[str, Any]] = []
        changed_any = False

        for task_id in candidate_ids:
            raw_task = self.state.get("tasks", {}).get(task_id)
            if not isinstance(raw_task, dict):
                continue

            if not bool(raw_task.get("contract_required", False)):
                legacy_detected += 1

            check_before = self._evaluate_task_contract(raw_task)
            if bool(raw_task.get("contract_required", False)) and check_before["valid"]:
                already_compliant += 1
                continue

            task = dict(raw_task)
            normalized_task_id = self._normalize_non_empty_str(task.get("task_id")) or task_id
            ai_type = (
                self._normalize_non_empty_str(task.get("assignee"))
                or self._normalize_non_empty_str(task.get("ai_type"))
                or self._normalize_non_empty_str(task.get("assigned_to"))
                or "legacy_agent"
            )

            task["task_id"] = normalized_task_id
            task["change_id"] = self._normalize_non_empty_str(task.get("change_id")) or change_id_fallback
            task["assignee"] = self._normalize_non_empty_str(task.get("assignee")) or ai_type
            task["assignee_role"] = (
                self._normalize_non_empty_str(task.get("assignee_role"))
                or self._default_assignee_role(ai_type)
                or self.TASK_CONTRACT_DEFAULT_ASSIGNEE_ROLE
            )
            task["reviewer"] = self._normalize_non_empty_str(task.get("reviewer")) or reviewer_fallback
            task["primary_skill"] = self._normalize_non_empty_str(
                task.get("primary_skill")
            ) or self._default_primary_skill(ai_type)

            support_skills = self._normalize_non_empty_list(task.get("support_skills"))
            task["support_skills"] = support_skills or list(self.TASK_CONTRACT_DEFAULT_SUPPORT_SKILLS)

            acceptance_commands = self._normalize_non_empty_list(task.get("acceptance_commands"))
            task["acceptance_commands"] = acceptance_commands or list(self.TASK_CONTRACT_DEFAULT_ACCEPTANCE_COMMANDS)

            task["result_file"] = self._normalize_non_empty_str(task.get("result_file")) or self._default_result_file(
                normalized_task_id
            )
            task["contract_required"] = True
            task.setdefault("notes", [])
            if not isinstance(task.get("notes"), list):
                task["notes"] = []
            task["notes"].append(f"[{datetime.now().isoformat()}] migrated task contract to eliminate legacy path")
            task["updated_at"] = datetime.now().isoformat()

            check_after = self._evaluate_task_contract(task)
            if check_after["valid"]:
                migrated_task_ids.append(task_id)
                if not dry_run:
                    self.state["tasks"][task_id] = task
                    changed_any = True
            else:
                invalid_after_migration.append(
                    {
                        "task_id": task_id,
                        "missing_fields": check_after["missing_fields"],
                        "invalid_fields": check_after["invalid_fields"],
                    }
                )

        if changed_any:
            self._save_state()

        remaining_legacy = len(
            [
                task
                for task in self.state.get("tasks", {}).values()
                if isinstance(task, dict) and not bool(task.get("contract_required", False))
            ]
        )
        if dry_run:
            # dry-run 下 remaining_legacy 使用迁移后的估算值，避免误导。
            remaining_legacy = max(
                0,
                remaining_legacy - len(migrated_task_ids),
            )

        return {
            "scope": scope,
            "dry_run": dry_run,
            "total_tasks": len(candidate_ids),
            "legacy_detected": legacy_detected,
            "already_compliant": already_compliant,
            "migrated_count": len(migrated_task_ids),
            "migrated_task_ids": migrated_task_ids,
            "invalid_after_migration_count": len(invalid_after_migration),
            "invalid_after_migration": invalid_after_migration,
            "remaining_legacy": remaining_legacy,
            "legacy_branch_eliminated": remaining_legacy == 0,
            "valid": len(invalid_after_migration) == 0 and remaining_legacy == 0,
        }

    def get_active_tasks(self) -> list[dict[str, Any]]:
        """获取所有活跃任务"""
        return [
            self.state["tasks"][task_id] for task_id in self.state["active_tasks"] if task_id in self.state["tasks"]
        ]

    def get_all_tasks(self) -> list[dict[str, Any]]:
        """获取所有任务"""
        return list(self.state["tasks"].values())

    def get_conflicts(self, status: str | None = None) -> list[dict[str, Any]]:
        """
        获取冲突列表

        Args:
            status: 按状态过滤 ('open', 'resolved', None 表示全部)
        """
        issues_file = self._get_issues_file()

        if not os.path.exists(issues_file):
            return []

        with open(issues_file, encoding="utf-8") as f:
            issues = json.load(f)

        conflicts_raw: list[Any] = issues.get("issues", [])

        if status:
            conflicts_raw = [c for c in conflicts_raw if c.get("status") == status]

        return cast(list[dict[str, Any]], conflicts_raw)

    def resolve_conflict(self, conflict_id: str, resolution: str) -> bool:
        """
        解决冲突

        Args:
            conflict_id: 冲突ID
            resolution: 解决方案描述
        """
        issues_file = self._get_issues_file()

        if not os.path.exists(issues_file):
            return False

        with open(issues_file, encoding="utf-8") as f:
            issues = json.load(f)

        updated = False
        for conflict in issues.get("issues", []):
            if conflict.get("conflict_id") == conflict_id:
                conflict["status"] = "resolved"
                conflict["resolution"] = resolution
                conflict["resolved_at"] = datetime.now().isoformat()
                updated = True

                # 清除文件冲突状态
                for file_path in conflict.get("overlapping_files", []):
                    if self.state["file_status"].get(file_path) == FileStatus.CONFLICT.value:
                        self.state["file_status"][file_path] = FileStatus.CLEAN.value

        if updated:
            with open(issues_file, "w", encoding="utf-8") as f:
                json.dump(issues, f, ensure_ascii=False, indent=2)
            self._save_state()

        return updated

    def clear_completed_tasks(self, days: int = 7) -> dict[str, int]:
        """
        清理已完成的任务

        Args:
            days: 保留最近几天的任务
        """
        cutoff = datetime.now().timestamp() - (days * 24 * 60 * 60)
        to_remove: list[str] = []

        for task_id in self.state["completed_tasks"]:
            task = self.state["tasks"].get(task_id)
            if task and task.get("completed_at"):
                completed_time = datetime.fromisoformat(task["completed_at"]).timestamp()
                if completed_time < cutoff:
                    to_remove.append(task_id)

        for task_id in to_remove:
            del self.state["tasks"][task_id]
            self.state["completed_tasks"].remove(task_id)

        self._save_state()

        return {"cleared": len(to_remove), "remaining": len(self.state["completed_tasks"])}

    # ==================== 双向交接回通知功能 ====================

    def _get_handoff_file(self) -> str:
        """获取主交接状态文件路径。"""
        config = VSCodeIntegration.get_project_config()
        handoff_file = config.get("handoffFile", "./logs/handoff_status.json")
        handoff_file = str(handoff_file)
        if self.workspace_path and not os.path.isabs(handoff_file):
            return os.path.join(self.workspace_path, handoff_file)
        return handoff_file

    def _get_legacy_handoff_file(self) -> str:
        """获取历史交接文件路径（兼容旧流程）。"""
        if self.workspace_path:
            return os.path.join(self.workspace_path, "handoff_status.json")
        return "./handoff_status.json"

    def _read_handoff_file(self, handoff_file: str) -> dict[str, Any]:
        """读取单个交接文件。"""
        if not os.path.exists(handoff_file):
            return {}
        try:
            with open(handoff_file, encoding="utf-8") as f:
                payload = json.load(f)
                return payload if isinstance(payload, dict) else {}
        except json.JSONDecodeError:
            return {}

    def _write_handoff_file(self, handoff_file: str, handoffs: dict[str, Any]):
        """原子写交接文件。"""
        os.makedirs(os.path.dirname(handoff_file) or ".", exist_ok=True)
        with self._file_lock(handoff_file):
            self._atomic_write_json(handoff_file, handoffs)

    def create_handoff(
        self,
        from_ai: str,
        to_ai: str,
        task_description: str,
        files: list[str] | None = None,
        context: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """
        创建交接任务

        Args:
            from_ai: 发起方 AI
            to_ai: 接收方 AI
            task_description: 任务描述
            files: 涉及的文件列表
            context: 上下文信息

        Returns:
            交接任务信息
        """
        handoff_id = f"HANDOFF-{int(time.time())}"
        handoff = {
            "handoff_id": handoff_id,
            "from_ai": from_ai,
            "to_ai": to_ai,
            "task_description": task_description,
            "files": files or [],
            "context": context or {},
            "status": "PENDING",
            "created_at": datetime.now().isoformat(),
            "processed_at": None,
            "return_status": None,
        }

        # 保存交接状态
        handoffs = self._load_handoffs()
        handoffs[handoff_id] = handoff
        self._save_handoffs(handoffs)

        VSCodeIntegration.update_vscode_output(
            f"交接任务已创建: {handoff_id} ({from_ai} -> {to_ai})", "AI Collab Handoff"
        )

        return handoff

    def _load_handoffs(self) -> dict[str, Any]:
        """加载所有交接任务"""
        primary = self._get_handoff_file()
        legacy = self._get_legacy_handoff_file()

        for handoff_file in [primary, legacy]:
            payload = self._read_handoff_file(handoff_file)
            if payload:
                return payload
        return {}

    def _save_handoffs(self, handoffs: dict[str, Any]):
        """保存交接任务"""
        primary = self._get_handoff_file()
        self._write_handoff_file(primary, handoffs)

        # 兼容旧流程：如果历史文件存在，则同步一份避免老轮询器失联。
        legacy = self._get_legacy_handoff_file()
        if os.path.abspath(legacy) != os.path.abspath(primary) and os.path.exists(legacy):
            self._write_handoff_file(legacy, handoffs)

    def get_handoff(self, handoff_id: str) -> dict[str, Any] | None:
        """
        获取交接任务信息

        Args:
            handoff_id: 交接 ID

        Returns:
            交接任务信息，不存在则返回 None
        """
        handoffs = self._load_handoffs()
        return handoffs.get(handoff_id)

    def get_pending_handoffs(self, to_ai: str | None = None) -> list[dict[str, Any]]:
        """
        获取待处理的交接任务

        Args:
            to_ai: 按接收方 AI 过滤

        Returns:
            待处理的交接任务列表
        """
        handoffs = self._load_handoffs()
        pending = [h for h in handoffs.values() if h.get("status") == "PENDING"]

        if to_ai:
            pending = [h for h in pending if h.get("to_ai") == to_ai]

        return pending

    def acknowledge_handoff(
        self, handoff_id: str, status: str, message: str = "", result_files: list[str] | None = None
    ) -> dict[str, Any]:
        """
        确认交接并更新状态（双向交接回通知）

        Args:
            handoff_id: 交接 ID
            status: 处理状态 (completed, failed, pending)
            message: 处理结果消息
            result_files: 处理结果文件列表

        Returns:
            更新后的交接状态
        """
        handoffs = self._load_handoffs()

        if handoff_id not in handoffs:
            raise ValueError(f"交接任务不存在: {handoff_id}")

        handoff = handoffs[handoff_id]

        # 更新状态
        status_map = {
            "completed": "ACKNOWLEDGED_COMPLETED",
            "failed": "ACKNOWLEDGED_FAILED",
            "pending": "ACKNOWLEDGED_PROCESSING",
        }
        handoff["status"] = status_map.get(status, f"ACKNOWLEDGED_{status.upper()}")
        handoff["processed_at"] = datetime.now().isoformat()

        # 添加回通知信息（双向交接的关键）
        handoff["return_status"] = {
            "from_ai": handoff["to_ai"],  # 回通知发送方
            "to_ai": handoff["from_ai"],  # 回通知接收方（原发送方）
            "status": status,
            "message": message,
            "result_files": result_files or [],
            "acknowledged_at": datetime.now().isoformat(),
        }

        # 保存更新
        handoffs[handoff_id] = handoff
        self._save_handoffs(handoffs)

        VSCodeIntegration.update_vscode_output(
            f"交接已确认: {handoff_id} -> {status} (回通知: {handoff['to_ai']} -> {handoff['from_ai']})",
            "AI Collab Handoff",
        )

        return cast(dict[str, Any], handoff)

    def list_handoffs(
        self, status: str | None = None, from_ai: str | None = None, to_ai: str | None = None
    ) -> list[dict[str, Any]]:
        """
        列出交接任务

        Args:
            status: 按状态过滤
              from_ai: 按发送方过滤
              to_ai: 按接收方过滤

        Returns:
            交接任务列表
        """
        handoffs = self._load_handoffs()
        result = list(handoffs.values())

        if status:
            result = [h for h in result if h.get("status") == status]
        if from_ai:
            result = [h for h in result if h.get("from_ai") == from_ai]
        if to_ai:
            result = [h for h in result if h.get("to_ai") == to_ai]

        # 按创建时间倒序
        result.sort(key=lambda x: x.get("created_at", ""), reverse=True)
        return result
