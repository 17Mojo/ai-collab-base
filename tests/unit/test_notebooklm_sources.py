"""深度研究取源：磁盘真值判定 + 折行 URL 解析 + 补源

本文件对应 N187 的根治。三件事：

1. **判成败用磁盘真值，不用命令输出**
   实测（2026-11-25）：`research import` 报 "The read operation timed out"，
   但 notebook 里 43 条源与 `research status --full` 的 Discovered Sources 清单
   逐条对账**完全一致（两向零差异）** —— 货一条不缺，只是命令报了错。

2. **折行 URL 必须按行拼接**
   把空白替换成空格再正则切，URL 会在换行处被截断。第一版就是这么错的，
   两边 URL 集合各差 27 条，看起来像数据丢了。

3. **缺源时用 `source add --url` 补**
   `research import` 单独重试 540s 仍读超时，批量导入这条路在本网络走不通；
   `source add` 每批几个 URL，请求小、可重试。
"""

from __future__ import annotations

import subprocess
from typing import Any

import pytest

from ai_collab.integrations import notebooklm_cli as nc


def fake_result(stdout: str = "", stderr: str = "", returncode: int = 0) -> subprocess.CompletedProcess:
    return subprocess.CompletedProcess(args=["nlm"], returncode=returncode, stdout=stdout, stderr=stderr)


NB = "661b5ca0-18ec-4d93-b02f-bf7578b78829"

IMPORT_ERROR_OUTPUT = (
    "✓ Created new notebook: 中国新能源汽车市场分析\n"
    "✓ Research started\n"
    f"  Notebook ID: {NB}\n"
    "  Task ID: ChBkMzIwMWZjYTI0NWU3MTBhEAgaAmIzKgNjdXM\n"
    "Research Status:\n  Status: completed\n  Sources found: 3\n"
    "Importing discovered sources...\n"
    "Error: Failed to import sources: The read operation timed out\n"
)

# Sources found 3 = 报告[0] + 源[1] + 源[2]
STATUS_FULL = (
    "Research Status:\n  Status: completed\n  Sources found: 3\n\n"
    "Discovered Sources:\n"
    "  [0] 中国新能源汽车市场深度分析报告\n"
    "  [1] Source A\n"
    "      https://example.com/a\n"
    "  [2] Source B\n"
    "      https://example.com/b\n"
)


class TestDiskTruthOverCommandOutput:
    def _runner(self, *, sources_after_add: str | None = None, initial_sources: str = "s1: https://example.com/a\n"):
        calls: list[list[str]] = []
        state = {"added": False}

        def runner(cmd: list[str], **kwargs: Any):
            args = cmd[1:]
            calls.append(args)
            if args[:2] == ["login", "--check"]:
                return fake_result("✓ Authentication valid")
            if args[:2] == ["research", "start"]:
                return fake_result(IMPORT_ERROR_OUTPUT, returncode=1)
            if args[:2] == ["research", "status"]:
                return fake_result(STATUS_FULL)
            if args[:2] == ["source", "add"]:
                state["added"] = True
                return fake_result("✓ Added sources")
            if args[:2] == ["source", "list"]:
                if state["added"] and sources_after_add is not None:
                    return fake_result(sources_after_add)
                return fake_result(initial_sources)
            if args[:2] == ["notebook", "list"]:
                return fake_result("[]")
            return fake_result("", "", 1)

        runner.calls = calls  # type: ignore[attr-defined]
        return runner

    def test_returns_sources_despite_import_error(self):
        """导入报错但源已在盘上 → 返回源，command_error 如实标注。"""
        result = nc.deep_research("中国新能源汽车市场分析", notebook_id=None, runner=self._runner())

        assert result["source_count"] == 1
        assert result["notebook_id"] == NB
        assert result["command_error"] is not None

    def test_tops_up_missing_sources_via_source_add(self):
        """清单 2 条、盘上 1 条 → 用 source add 补第 2 条，补完 import_verified。"""
        runner = self._runner(sources_after_add="s1: https://example.com/a\ns2: https://example.com/b\n")

        result = nc.deep_research("中国新能源汽车市场分析", notebook_id=None, runner=runner)

        assert result["topped_up"] == ["https://example.com/b"]
        assert result["still_missing"] == []
        assert result["source_count"] == 2
        assert result["import_verified"] is True
        assert any(c[:2] == ["source", "add"] for c in runner.calls)

    def test_source_add_uses_url_flags(self):
        captured: list[list[str]] = []
        runner = self._runner(sources_after_add="s1: https://example.com/a\ns2: https://example.com/b\n")

        original = runner

        def spy(cmd: list[str], **kwargs: Any):
            if cmd[1:3] == ["source", "add"]:
                captured.append(cmd)
            return original(cmd, **kwargs)

        nc.deep_research("中国新能源汽车市场分析", notebook_id=None, runner=spy)

        assert captured, "应当调用过 source add"
        assert "--url" in captured[0]
        assert "https://example.com/b" in captured[0]
        # 不该把清单里已有的 a 再补一次
        assert "https://example.com/a" not in captured[0]

    def test_raises_when_no_sources_at_all(self):
        """一条都没有且补不上 → 如实报错，不把空列表当成功。"""

        def runner(cmd: list[str], **kwargs: Any):
            args = cmd[1:]
            if args[:2] == ["login", "--check"]:
                return fake_result("✓ Authentication valid")
            if args[:2] == ["research", "start"]:
                return fake_result(IMPORT_ERROR_OUTPUT, returncode=1)
            if args[:2] == ["research", "status"]:
                return fake_result(STATUS_FULL)
            if args[:2] == ["source", "list"]:
                return fake_result("✗ no sources")
            if args[:2] == ["notebook", "list"]:
                return fake_result("[]")
            return fake_result("", "", 1)

        with pytest.raises(nc.NotebookLMCliError):
            nc.deep_research("中国新能源汽车市场分析", notebook_id=None, runner=runner)

    def test_normal_success_marks_import_verified(self):
        def runner(cmd: list[str], **kwargs: Any):
            args = cmd[1:]
            if args[:2] == ["login", "--check"]:
                return fake_result("✓ Authentication valid")
            if args[:2] == ["research", "start"]:
                return fake_result(f"✓ Research completed. Notebook: {NB}")
            if args[:2] == ["research", "status"]:
                return fake_result(STATUS_FULL)
            if args[:2] == ["source", "list"]:
                return fake_result("s1: https://example.com/a\ns2: https://example.com/b\n")
            if args[:2] == ["notebook", "list"]:
                return fake_result("[]")
            return fake_result("", "", 1)

        result = nc.deep_research("q", notebook_id=None, runner=runner)
        assert result["import_verified"] is True
        assert result["command_error"] is None
        assert result["topped_up"] == []


class TestDiscoveredSourcesParser:
    """URL 在终端里会折行；按行拼不含空白的片段，别把空白换成空格。"""

    def test_unwraps_line_wrapped_urls(self):
        text = (
            "Discovered Sources:\n"
            "  [0] 报告标题\n"
            "  [1] Source A\n"
            "      https://example.com/very/long/path/that/wraps\n"
            "across-lines/\n"
            "  [2] Source B\n"
            "      https://example.com/b\n"
        )
        got = nc._parse_discovered_sources(text)
        assert [g["url"] for g in got] == [
            "https://example.com/very/long/path/that/wrapsacross-lines/",
            "https://example.com/b",
        ]

    def test_ignores_trailing_prose_after_last_url(self):
        text = (
            "Discovered Sources:\n"
            "  [1] Source A\n"
            "      https://example.com/a\n"
            "\n"
            "Run 'nlm research import x y' to import sources.\n"
        )
        assert [g["url"] for g in nc._parse_discovered_sources(text)] == ["https://example.com/a"]

    def test_keeps_wrapped_title_out_of_url(self):
        text = (
            "Discovered Sources:\n"
            "  [1] A very long source title that\n"
            "wraps onto the next line\n"
            "      https://example.com/a\n"
        )
        got = nc._parse_discovered_sources(text)
        assert got[0]["url"] == "https://example.com/a"
        assert "wraps onto the next line" in got[0]["title"]

    def test_empty_when_no_section(self):
        assert nc._parse_discovered_sources("no list here") == []

    def test_sources_found_counts_report_too(self):
        """`Sources found: 44` 里的第 44 条是报告本身，清单里是 `[0]`。

        这条约束很重要：曾经按「落盘 43 vs 自报 44」判成丢了 1 条源，
        实际两边逐条一致。别再把差额当成缺失。
        """
        st = nc.research_status  # noqa: F841  (仅说明用途)
        parsed = nc._parse_discovered_sources(STATUS_FULL)
        assert len(parsed) == 2  # [1] 和 [2]，不含 [0] 报告
