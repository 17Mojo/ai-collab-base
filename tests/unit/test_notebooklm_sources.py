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

import json
import re
import subprocess
from typing import Any

import pytest

from ai_collab.integrations import notebooklm_cli as nc


@pytest.fixture(autouse=True)
def _no_sleep(monkeypatch):
    """重试退避不该真的睡 —— 单测里 3 次重试会白等 3 秒。"""
    monkeypatch.setattr(nc, "_sleep", lambda _s: None)


def fake_result(stdout: str = "", stderr: str = "", returncode: int = 0) -> subprocess.CompletedProcess:
    return subprocess.CompletedProcess(args=["nlm"], returncode=returncode, stdout=stdout, stderr=stderr)


def sources_json(*urls: str, extra_without_url: int = 0) -> str:
    """构造 `nlm source list --json` 的输出。

    真实形态（2026-11-25 实测）：数组元素是 `{id, title, type, url, status}`，
    `type` 有 `web_page` / `pdf` / `unknown`；**无 URL 的源也在数组里**，
    所以「JSON 条数」和「有 URL 的源数」不是一回事。
    """
    items = [
        {"id": f"s{i}", "title": f"Source {i}", "type": "web_page", "url": u, "status": 2}
        for i, u in enumerate(urls)
    ]
    for j in range(extra_without_url):
        items.append({"id": f"t{j}", "title": f"Text {j}", "type": "unknown", "url": "", "status": 2})
    return json.dumps(items, ensure_ascii=False)


def proxy_error() -> subprocess.CompletedProcess:
    """真实的失败形态：httpx 的 ProxyError 打穿成 traceback，退出码 1。"""
    return fake_result(
        "",
        "ProxyError: 502 Bad Gateway\n",
        returncode=1,
    )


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
    def _runner(
        self,
        *,
        initial: tuple[str, ...] = ("https://example.com/a",),
        after_add: tuple[str, ...] | None = None,
        list_fails: bool = False,
        reread_fails: bool = False,
    ):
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
                if state["added"] and reread_fails:
                    return proxy_error()
                if state["added"] and after_add is not None:
                    return fake_result(sources_json(*after_add))
                if list_fails:
                    return proxy_error()
                return fake_result(sources_json(*initial))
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
        runner = self._runner(
            initial=("https://example.com/a",),
            after_add=("https://example.com/a", "https://example.com/b"),
        )

        result = nc.deep_research("中国新能源汽车市场分析", notebook_id=None, runner=runner)

        assert result["topped_up"] == ["https://example.com/b"]
        assert result["still_missing"] == []
        assert result["source_count"] == 2
        assert result["import_verified"] is True
        assert any(c[:2] == ["source", "add"] for c in runner.calls)

    def test_source_add_uses_url_flags(self):
        captured: list[list[str]] = []
        runner = self._runner(
            initial=("https://example.com/a",),
            after_add=("https://example.com/a", "https://example.com/b"),
        )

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
        """确认盘上一条都没有、补也补不上 → 如实报错，不把空列表当成功。"""
        runner = self._runner(initial=(), after_add=())

        with pytest.raises(nc.NotebookLMCliError) as ei:
            nc.deep_research("中国新能源汽车市场分析", notebook_id=None, runner=runner)
        assert "确认不到任何源" in str(ei.value)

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
                return fake_result(sources_json("https://example.com/a", "https://example.com/b"))
            if args[:2] == ["notebook", "list"]:
                return fake_result("[]")
            return fake_result("", "", 1)

        result = nc.deep_research("q", notebook_id=None, runner=runner)
        assert result["import_verified"] is True
        assert result["command_error"] is None
        assert result["topped_up"] == []

    def test_read_failure_is_not_treated_as_empty(self):
        """读盘失败（502）≠ 盘上为空：必须报错，且**不许**去补源。

        这是本轮发现的真缺陷：旧写法把「读不到」压成 `[]`，差集于是等于整份清单，
        会在状态不明时把 43 条源重补一遍，在盘上造一堆重复。
        """
        runner = self._runner(list_fails=True)

        with pytest.raises(nc.NotebookLMCliError) as ei:
            nc.deep_research("q", notebook_id=None, runner=runner)

        assert "拒绝在状态不明时补源" in str(ei.value)
        assert not any(c[:2] == ["source", "add"] for c in runner.calls), "读不到就不该补源"

    def test_retries_read_before_giving_up(self):
        """代理抖动是间歇性的：前两次失败、第三次成功 → 应当拿到源而不是报错。"""
        state = {"n": 0}

        def runner(cmd: list[str], **kwargs: Any):
            args = cmd[1:]
            if args[:2] == ["login", "--check"]:
                return fake_result("✓ Authentication valid")
            if args[:2] == ["research", "start"]:
                return fake_result(f"✓ Research completed. Notebook: {NB}")
            if args[:2] == ["research", "status"]:
                return fake_result(STATUS_FULL)
            if args[:2] == ["source", "list"]:
                state["n"] += 1
                if state["n"] == 1:
                    return proxy_error()
                return fake_result(sources_json("https://example.com/a", "https://example.com/b"))
            if args[:2] == ["notebook", "list"]:
                return fake_result("[]")
            return fake_result("", "", 1)

        result = nc.deep_research("q", notebook_id=None, runner=runner)
        assert result["source_count"] == 2
        assert result["import_verified"] is True
        assert state["n"] >= 2

    def test_post_topup_reread_failure_does_not_claim_verified(self):
        """补完复查读不到 → 无法确认，不许报 import_verified=True。"""
        runner = self._runner(
            initial=("https://example.com/a",),
            after_add=("https://example.com/a", "https://example.com/b"),
            reread_fails=True,
        )

        result = nc.deep_research("中国新能源汽车市场分析", notebook_id=None, runner=runner)

        assert result["import_verified"] is False
        assert result["still_missing"], "无法确认时应保守记为仍缺失"
        # 复查读不到 → 不能声称补上了（早先是按回执填 topped_up，等于替命令背书）
        assert result["topped_up"] == []

    def test_source_list_reads_json_not_text(self):
        """读盘走 `--json`：空 notebook 的 JSON 是合法 `[]`，与失败天然可分。"""
        seen: list[list[str]] = []

        def runner(cmd: list[str], **kwargs: Any):
            args = cmd[1:]
            if args[:2] == ["login", "--check"]:
                return fake_result("✓ Authentication valid")
            if args[:2] == ["research", "start"]:
                return fake_result(f"✓ Research completed. Notebook: {NB}")
            if args[:2] == ["research", "status"]:
                return fake_result(STATUS_FULL)
            if args[:2] == ["source", "list"]:
                seen.append(args)
                return fake_result(sources_json("https://example.com/a", "https://example.com/b"))
            if args[:2] == ["notebook", "list"]:
                return fake_result("[]")
            return fake_result("", "", 1)

        nc.deep_research("q", notebook_id=None, runner=runner)
        assert seen and "--json" in seen[0]


class TestReadSourcesTriState:
    """`read_sources` 的三个状态：读到了 / 确认空 / 读不到。"""

    def test_ok_with_sources(self):
        def runner(cmd: list[str], **kw: Any):
            return fake_result(sources_json("https://a.com", "https://b.com"))

        got = nc.read_sources("nb", runner=runner)
        assert got["ok"] is True
        assert [s["url"] for s in got["sources"]] == ["https://a.com", "https://b.com"]
        assert got["error"] is None

    def test_ok_but_empty(self):
        got = nc.read_sources("nb", runner=lambda cmd, **kw: fake_result("[]"))
        assert got["ok"] is True
        assert got["sources"] == []

    def test_failure_is_not_empty(self):
        got = nc.read_sources("nb", runner=lambda cmd, **kw: proxy_error())
        assert got["ok"] is False
        assert got["sources"] == []
        assert got["error"]

    def test_unparsable_output_is_unknown_not_empty(self):
        got = nc.read_sources("nb", runner=lambda cmd, **kw: fake_result("not json at all"))
        assert got["ok"] is False
        assert "JSON" in got["error"]

    def test_keeps_sources_without_url(self):
        """无 URL 的源（文本/unknown 类）要保留，别当成不存在。"""

        def runner(cmd: list[str], **kw: Any):
            return fake_result(sources_json("https://a.com", extra_without_url=2))

        got = nc.read_sources("nb", runner=runner)
        assert got["ok"] is True
        assert len(got["sources"]) == 3
        assert sum(1 for s in got["sources"] if not s["url"]) == 2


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


class TestKvHelper:
    """`_kv` 不能跨行取值。

    实测（2026-11-25）：`Research Status:\\n  Status: completed` 用 `\\s*` 会匹配成
    `"Status: completed"` —— 把标签本身吃进了值里，因为 `\\s` 包含换行。
    """

    def test_does_not_cross_newline(self):
        text = "Research Status:\n  Status: completed\n  Sources found: 44\n"
        assert nc._kv(text, "Status") == "completed"

    def test_still_reads_plain_lines(self):
        text = "  Sources found: 44\n"
        assert nc._kv(text, "Sources found") == "44"

    def test_takes_last_occurrence(self):
        text = "Notebook ID: aaa\nNotebook ID: bbb\n"
        assert nc._kv(text, "Notebook ID") == "bbb"


class TestTopUpReceiptIsNotTrusted:
    """补源回执**双向不可信**，一律以盘为准。

    实测（2026-11-25，notebook 88246df8）两个方向都出现过：
    - 报成功但没落盘：yunshuren / ne-time / sohu 三条在批次里回执 OK，盘上没有；
    - 报错但落了盘：ofweek 那条回执 Error，单独重试后其实已经写进去了。
    """

    def test_batch_failure_falls_back_to_per_url(self):
        """一批 5 条里一条坏 URL 不该连坐其他 4 条。"""
        calls: list[list[str]] = []

        def runner(cmd: list[str], **kwargs: Any):
            args = cmd[1:]
            if args[:2] == ["source", "add"]:
                calls.append(args)
                urls = [a for a in args if a.startswith("http")]
                # 含 bad 的批量请求一律报错；单条好 URL 成功
                if any("bad" in u for u in urls):
                    return fake_result("Error: Could not add url source.", returncode=1)
                return fake_result("✓ Added")
            return fake_result("", "", 1)

        got = nc.add_sources_by_url(
            "nb",
            ["https://ok1.com", "https://bad.com", "https://ok2.com"],
            batch_size=3,
            retries=0,
            runner=runner,
        )

        assert "https://bad.com" in got["failed"]
        assert set(got["added"]) == {"https://ok1.com", "https://ok2.com"}
        # 先整批一次，失败后逐条各一次
        assert len(calls) == 4

    def test_receipt_says_added_but_disk_disagrees(self):
        """回执说加成功、盘上没有 → still_missing 以盘为准，topped_up 不认。"""
        state = {"added": False}

        def runner(cmd: list[str], **kwargs: Any):
            args = cmd[1:]
            if args[:2] == ["login", "--check"]:
                return fake_result("✓ Authentication valid")
            if args[:2] == ["research", "start"]:
                return fake_result(IMPORT_ERROR_OUTPUT, returncode=1)
            if args[:2] == ["research", "status"]:
                return fake_result(STATUS_FULL)
            if args[:2] == ["source", "add"]:
                state["added"] = True
                return fake_result("✓ Added sources")  # 回执成功
            if args[:2] == ["source", "list"]:
                # …但盘上始终只有 a
                return fake_result(sources_json("https://example.com/a"))
            if args[:2] == ["notebook", "list"]:
                return fake_result("[]")
            return fake_result("", "", 1)

        result = nc.deep_research("q", notebook_id=None, runner=runner)

        assert state["added"] is True
        assert result["topped_up"] == [], "回执说加了，不等于加上了"
        assert result["still_missing"] == ["https://example.com/b"]
        assert result["import_verified"] is False

    def test_receipt_says_error_but_disk_has_it(self):
        """回执报错、盘上其实有 → 记为补上了（ofweek 那条的真实形态）。"""
        state = {"tried": False}

        def runner(cmd: list[str], **kwargs: Any):
            args = cmd[1:]
            if args[:2] == ["login", "--check"]:
                return fake_result("✓ Authentication valid")
            if args[:2] == ["research", "start"]:
                return fake_result(IMPORT_ERROR_OUTPUT, returncode=1)
            if args[:2] == ["research", "status"]:
                return fake_result(STATUS_FULL)
            if args[:2] == ["source", "add"]:
                state["tried"] = True
                return fake_result("Error: Could not add url source.", returncode=1)
            if args[:2] == ["source", "list"]:
                if state["tried"]:
                    return fake_result(
                        sources_json("https://example.com/a", "https://example.com/b")
                    )
                return fake_result(sources_json("https://example.com/a"))
            if args[:2] == ["notebook", "list"]:
                return fake_result("[]")
            return fake_result("", "", 1)

        result = nc.deep_research("q", notebook_id=None, runner=runner)

        assert result["topped_up"] == ["https://example.com/b"]
        assert result["still_missing"] == []
        assert result["import_verified"] is True


class TestPlaceholderSources:
    """抓取失败的源是「占位条目」：`url=""`、URL 落在 title 里、type=unknown。

    实测（2026-11-25，notebook 88246df8）：清单里 5 条被判「缺失」的源其实都以
    占位形式在册。只按 `url` 字段做差集 → 每次运行都重复补 → 占位越堆越多
    （该 notebook 一天内从 92 条涨到 110 条，唯一 URL 只从 59 到 61）。
    """

    def test_title_url_is_promoted_and_flagged(self):
        payload = json.dumps(
            [{"id": "x", "title": "https://a.com/p", "type": "unknown", "url": "", "status": 2}]
        )
        got = nc.read_sources("nb", runner=lambda cmd, **kw: fake_result(payload))
        assert got["ok"] is True
        assert got["sources"][0]["url"] == "https://a.com/p"
        assert got["sources"][0]["placeholder"] is True

    def test_placeholder_counts_as_present_in_deep_research(self):
        """占位算在册 → 不再被反复重补，但要报进 unfetched。"""
        payload_ok = json.dumps(
            [
                {"id": "a", "title": "A", "type": "web_page", "url": "https://example.com/a", "status": 2},
                {"id": "b", "title": "https://example.com/b", "type": "unknown", "url": "", "status": 2},
            ]
        )
        calls: list[list[str]] = []

        def runner(cmd: list[str], **kwargs: Any):
            args = cmd[1:]
            calls.append(args)
            if args[:2] == ["login", "--check"]:
                return fake_result("✓ Authentication valid")
            if args[:2] == ["research", "start"]:
                return fake_result(IMPORT_ERROR_OUTPUT, returncode=1)
            if args[:2] == ["research", "status"]:
                return fake_result(STATUS_FULL)
            if args[:2] == ["source", "list"]:
                return fake_result(payload_ok)
            if args[:2] == ["notebook", "list"]:
                return fake_result("[]")
            return fake_result("", "", 1)

        result = nc.deep_research("q", notebook_id=None, runner=runner)

        assert result["still_missing"] == []
        assert result["import_verified"] is True
        assert result["unfetched"] == ["https://example.com/b"]
        # 占位算在册 → 清单两条都在，不该触发任何补源
        assert not any(c[:2] == ["source", "add"] for c in calls)


class TestCountsAreNotInterchangeable:
    """N190 / N196：「在册」「唯一 URL」「正文取到」是三件事，不许用一个数糊过去。

    这三条钉的不是算术，是**读法**：
    - `source_count` 是时点行数（notebook 在命令返回后仍在异步写入，实测同一
      条 notebook 几小时内 43 → 54 → 86，而唯一 URL 只从 43 涨到 43）；
    - `unique_url_count` 才是可复核的口径；
    - `import_verified` 只说「清单里的 URL 盘上都有」，占位源也算有 ——
      `content_verified` 才回答「正文取到了吗」。
    """

    def _runner_with(self, payload: str):
        def runner(cmd: list[str], **kwargs: Any):
            args = cmd[1:]
            if args[:2] == ["login", "--check"]:
                return fake_result("✓ Authentication valid")
            if args[:2] == ["research", "start"]:
                return fake_result(IMPORT_ERROR_OUTPUT, returncode=1)
            if args[:2] == ["research", "status"]:
                return fake_result(STATUS_FULL)
            if args[:2] == ["source", "list"]:
                return fake_result(payload)
            if args[:2] == ["notebook", "list"]:
                return fake_result("[]")
            return fake_result("", "", 1)

        return runner

    def test_placeholder_makes_content_verified_false(self):
        """在册但正文没取到 —— `import_verified` 为真时这个词最容易被读成「内容有了」。"""
        payload = json.dumps(
            [
                {"id": "a", "title": "A", "type": "web_page", "url": "https://example.com/a", "status": 2},
                {"id": "b", "title": "https://example.com/b", "type": "unknown", "url": "", "status": 2},
            ]
        )
        result = nc.deep_research("q", notebook_id=None, runner=self._runner_with(payload))

        assert result["import_verified"] is True, "前置条件：条目确实都在册"
        assert result["unfetched_count"] == 1
        assert result["content_verified"] is False, (
            "有一条源只有标题没有正文，`content_verified` 不许为真 —— "
            "否则下游拿它当「全量可用」，摘要里那条等于没读到"
        )

    def test_all_fetched_makes_content_verified_true(self):
        # 两条都取到了才叫「正文全量可用」—— 只给一条会被判「其余未落盘」，
        # 走补源分支，于是验的就不是 content_verified 了。
        payload = json.dumps(
            [
                {"id": "a", "title": "A", "type": "web_page", "url": "https://example.com/a", "status": 2},
                {"id": "b", "title": "B", "type": "web_page", "url": "https://example.com/b", "status": 2},
            ]
        )
        result = nc.deep_research("q", notebook_id=None, runner=self._runner_with(payload))

        assert result["unfetched_count"] == 0
        assert result["content_verified"] is True

    def test_duplicate_rows_do_not_inflate_unique_url_count(self):
        """同一个 URL 在 notebook 里出现两次（实测存在 11 条重复）⇒ 只算一个。

        这条就是「比集合不比数字」的可执行版本：复核者按 URL 去重能复现
        `unique_url_count`，但永远复现不了 `source_count`。
        """
        payload = json.dumps(
            [
                {"id": "a1", "title": "A", "type": "web_page", "url": "https://example.com/a", "status": 2},
                {"id": "a2", "title": "A again", "type": "web_page", "url": "https://example.com/a/", "status": 2},
                {"id": "b", "title": "B", "type": "web_page", "url": "https://example.com/b", "status": 2},
            ]
        )
        result = nc.deep_research("q", notebook_id=None, runner=self._runner_with(payload))

        assert result["source_count"] == 3, "行数就是 3 —— 这里不粉饰"
        assert result["unique_url_count"] == 2, (
            "尾斜杠没归一 ⇒ 同一个页面被算成两个源，集合口径失效（实际是 "
            f"{result['unique_url_count']}）"
        )

    def test_observed_at_is_recorded_so_the_number_carries_its_own_expiry(self):
        """时点值必须自带「什么时候读的」，否则复核者只有一个孤零零的数字。"""
        payload = json.dumps(
            [
                {"id": "a", "title": "A", "type": "web_page", "url": "https://example.com/a", "status": 2},
                {"id": "b", "title": "B", "type": "web_page", "url": "https://example.com/b", "status": 2},
            ]
        )
        result = nc.deep_research("q", notebook_id=None, runner=self._runner_with(payload))

        stamp = result.get("observed_at")
        assert stamp, "`source_count` 是时点值，必须带 `observed_at`"
        assert re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z", stamp), (
            f"时间戳格式要能被机器解析（UTC ISO8601），实际「{stamp}」"
        )


