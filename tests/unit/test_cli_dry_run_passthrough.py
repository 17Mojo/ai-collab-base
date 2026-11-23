"""N87：`--dry-run` 必须穿透到聚合步骤里的写回动作。

聚合步骤 `_generate_reports_and_summaries` 同时服务 `dispatch` / `receipt` / `run` /
`daily-report`，它内部有三个会写盘的动作：

- `run_ack_remediation`（标记 ACK bridge 残留）
- `run_missing_ack_monitor`（补写 ACK 桥接记录）
- `run_ack_watchdog`（重派 + 刷新 assignee payload）

修复前这三处分别硬编码 `dry_run=False` / 走默认值，于是 `cli dispatch --dry-run`
照样真写盘——dry-run 承诺「别动盘」，这一段不遵守。

本文件只守「透传」这一层：`dry_run=True` 进来，三个写手必须收到 `dry_run=True`。
"""

import json
from pathlib import Path

import ai_collab.cli._cli_main as cli


class _Spy:
    """记录三个写手收到的 dry_run 参数。"""

    def __init__(self) -> None:
        self.seen: dict[str, object] = {}

    def install(self, monkeypatch) -> None:
        def make(name: str, payload: dict) -> object:
            def _call(*args, **kwargs):
                self.seen[name] = kwargs.get("dry_run", "<未传>")
                return payload

            return _call

        monkeypatch.setattr(cli, "run_ack_remediation", make("remediation", {}))
        monkeypatch.setattr(cli, "run_missing_ack_monitor", make("missing_ack", {}))
        monkeypatch.setattr(cli, "run_terminal_result_consistency_audit", make("audit", {}))
        monkeypatch.setattr(cli, "run_ack_watchdog", make("watchdog", {}))
        monkeypatch.setattr(cli, "summarize_ack_bridge_state", lambda *a, **k: {})

        class _Stats:
            def get_summary(self):
                return {}

        monkeypatch.setattr(cli, "get_noop_pending_stats", lambda *a, **k: _Stats())


def test_dry_run_penetrates_to_all_three_writers(tmp_path: Path, monkeypatch):
    spy = _Spy()
    spy.install(monkeypatch)

    cli._generate_reports_and_summaries(workspace=str(tmp_path), dry_run=True)

    assert spy.seen["remediation"] is True, "ack_remediation 仍在 dry-run 下写回"
    assert spy.seen["missing_ack"] is True, "missing_ack_monitor 仍在 dry-run 下桥接"
    assert spy.seen["watchdog"] is True, "看门狗仍在 dry-run 下重派"


def test_apply_mode_still_writes(tmp_path: Path, monkeypatch):
    """反向守：不能为了 dry-run 把正常路径也变成不写。"""
    spy = _Spy()
    spy.install(monkeypatch)

    cli._generate_reports_and_summaries(workspace=str(tmp_path), dry_run=False)

    assert spy.seen["remediation"] is False
    assert spy.seen["missing_ack"] is False
    assert spy.seen["watchdog"] is False


def test_every_call_site_declares_dry_run(monkeypatch):
    """每个调用点都必须显式声明 dry_run，禁止再出现「静默默认不写/写」。

    `dry_run` 是必填关键字参数，忘记传会在运行期直接 TypeError；这里再静态确认
    四个命令都把 `args.dry_run` 透传进来（而不是写死常量）。
    """
    import inspect
    import textwrap

    source = textwrap.dedent(inspect.getsource(cli))
    call_snippets = []
    cursor = 0
    marker = "_generate_reports_and_summaries("
    while True:
        idx = source.find(marker, cursor)
        if idx == -1:
            break
        # 跳过函数定义本身
        head = source[max(0, idx - 4) : idx]
        snippet = source[idx : idx + 300]
        if not head.endswith("def "):
            call_snippets.append(snippet)
        cursor = idx + len(marker)

    assert len(call_snippets) == 4, f"调用点数量变了（现 {len(call_snippets)}），请同步核对 dry_run 透传"
    for snippet in call_snippets:
        assert "dry_run=" in snippet, f"调用点未声明 dry_run: {snippet[:80]}"


# ── 端到端（真模块、不打桩）：dry-run 不该留下 ACK 桥接写回 ────────────────


def _seed_completed_task_without_ack(workspace: Path) -> None:
    """造一个「completed 但没 ACK 桥接记录」的任务——monitor 会想补写桥接。"""
    result = workspace / "collaboration" / "results" / "RESULT_T-DRY.md"
    result.parent.mkdir(parents=True, exist_ok=True)
    result.write_text("# Result\n- **状态**: completed\n", encoding="utf-8")

    state = {
        "version": "2.0.0",
        "workspace": str(workspace),
        "last_updated": "2026-11-23T10:00:00",
        "tasks": {
            "T-DRY": {
                "task_id": "T-DRY",
                "ai_type": "claude_code",
                "assignee": "claude_code",
                "status": "completed",
                "updated_at": "2026-11-23T09:59:00",
                "result_file": "collaboration/results/RESULT_T-DRY.md",
            }
        },
        "patches": {},
        "active_tasks": [],
        "completed_tasks": ["T-DRY"],
        "conflicts": [],
        "file_status": {},
    }
    logs = workspace / "logs"
    logs.mkdir(parents=True, exist_ok=True)
    (logs / "collaboration_state.json").write_text(json.dumps(state, ensure_ascii=False), encoding="utf-8")


def _bridge_state_text(workspace: Path) -> str:
    path = workspace / "logs" / "agent_ack_bridge_state.json"
    return path.read_text(encoding="utf-8") if path.exists() else "<不存在>"


def test_dry_run_leaves_ack_bridge_untouched_end_to_end(tmp_path: Path):
    workspace = tmp_path / "ws"
    workspace.mkdir()
    _seed_completed_task_without_ack(workspace)
    before = _bridge_state_text(workspace)

    cli._generate_reports_and_summaries(workspace=str(workspace), dry_run=True)

    assert _bridge_state_text(workspace) == before, "dry-run 期间 ACK 桥接状态被改写了"


def test_apply_mode_does_write_ack_bridge_end_to_end(tmp_path: Path):
    """正向对照：同一份种子在非 dry-run 下必须真的写桥接。

    没有这条，上一条可能只是「桥接本来就不会发生」而假绿。
    """
    workspace = tmp_path / "ws"
    workspace.mkdir()
    _seed_completed_task_without_ack(workspace)

    cli._generate_reports_and_summaries(workspace=str(workspace), dry_run=False)

    assert _bridge_state_text(workspace) != "<不存在>", "非 dry-run 下也没写桥接，说明对照失效"

