"""NotebookLM CLI 通路适配层测试

覆盖两类必须堵死的坑：
1. 代理故障会伪装成"未登录" —— 判定顺序错了就会引导用户做无意义的重登
2. 退出码只说"没成"、不说"为什么" —— 判不出该重登还是查网络，状态必须读输出文本

样本直接取自真机实测输出（2026-11-25，nlm 0.16.2）。

〔留档：一条被推翻的结论〕早期本文件写的是"`nlm` 失败时退出码仍是 0"。
那是测量错误——`nlm ... | head` 之后 `$?` 拿到的是管道末尾 `head` 的退出码。
去掉管道实测：`login --check` 返回 2、`notebook list` 返回 1。
`test_failure_text_wins_over_zero_returncode` 保留，但理由改成"文本优先"。
"""

from __future__ import annotations

import subprocess
from typing import Any

import pytest

from ai_collab.integrations import notebooklm_cli as nc


def fake_result(stdout: str = "", stderr: str = "", returncode: int = 0) -> subprocess.CompletedProcess:
    return subprocess.CompletedProcess(args=["nlm"], returncode=returncode, stdout=stdout, stderr=stderr)


# ---------------------------------------------------------------------------
# 真机实测输出样本
# ---------------------------------------------------------------------------

# 裸跑（继承了宿主沙箱代理 127.0.0.1:58796）——里面同时含 "Authentication failed"
# 与 "network_error"，若先判认证关键字就会被误判成凭据过期。
REAL_BAD_PROXY = (
    "✗ Authentication failed: Could not verify NotebookLM credentials: network_error:\n"
    "ProxyError: 502 Bad Gateway\n"
    "Check your connection and try again — your saved credentials may still be valid."
)

# 显式走 7890 代理——真正的状态
REAL_EXPIRED = "✗ Authentication failed: Credentials have expired.\nRun 'nlm login' to re-authenticate."

# 真实业务调用（列 notebook）
REAL_AUTH_ERROR = (
    "✗ Authentication Error\n"
    "  Authentication expired. Run 'nlm login' in your terminal to re-authenticate."
)

# 浏览器会话层面也没有登录
REAL_REFRESH_FAILED = "✗ Refresh failed: Saved browser profile 'default' is not signed in to NotebookLM"


class TestClassifyOutput:
    """判定顺序即正确性。"""

    def test_bad_proxy_is_network_not_expired(self):
        """最关键的回归：坏代理不得被判成凭据过期。"""
        assert nc.classify_output(REAL_BAD_PROXY, 0) == nc.LOGIN_NETWORK_ERROR

    def test_expired_credentials(self):
        assert nc.classify_output(REAL_EXPIRED, 0) == nc.LOGIN_EXPIRED

    def test_real_auth_error(self):
        assert nc.classify_output(REAL_AUTH_ERROR, 0) == nc.LOGIN_EXPIRED

    def test_browser_profile_not_signed_in(self):
        assert nc.classify_output(REAL_REFRESH_FAILED, 0) == nc.LOGIN_EXPIRED

    def test_success_shape(self):
        assert nc.classify_output("✓ Authentication valid", 0) == nc.LOGIN_AUTHENTICATED

    def test_real_returncode_expired_is_classified_expired(self):
        """实测 `nlm login --check` 凭据过期时返回码是 2（不是 0）。

        文本判定必须排在退出码之前：退出码只说"没成"，说不出是"该重登"还是"查网络"。
        """
        assert nc.classify_output(REAL_EXPIRED, 2) == nc.LOGIN_EXPIRED
        assert nc.classify_output(REAL_AUTH_ERROR, 1) == nc.LOGIN_EXPIRED

    def test_failure_text_wins_over_zero_returncode(self):
        """防御性：万一退出码没如实反映失败，文本仍能兜住。

        注：早期这里写的理由是"nlm 失败时退出码仍是 0"，那是测量错误
        （`nlm ... | head` 之后 `$?` 读到的是 head 的 0）。真实退出码是 1/2。
        这条用例保留，但理由改成"文本优先"而不是"退出码会骗人"。
        """
        assert nc.classify_output("✗ something failed", 0) != nc.LOGIN_AUTHENTICATED

    def test_nonzero_exit_without_known_marker_is_unknown(self):
        assert nc.classify_output("boom", 2) == nc.LOGIN_UNKNOWN

    @pytest.mark.parametrize(
        "marker",
        ["ProxyError", "network_error", "502 Bad Gateway", "Connection refused", "getaddrinfo"],
    )
    def test_network_markers_win_over_auth_markers(self, marker):
        text = f"✗ Authentication failed: Credentials have expired.\n{marker}"
        assert nc.classify_output(text, 0) == nc.LOGIN_NETWORK_ERROR


class TestProbeLoginState:
    def test_authenticated(self):
        state = nc.probe_login_state(runner=lambda *a, **k: fake_result("✓ Authentication valid"))
        assert state["state"] == nc.LOGIN_AUTHENTICATED
        assert state["logged_in"] is True
        assert state["action"] == "none"

    def test_expired(self):
        state = nc.probe_login_state(runner=lambda *a, **k: fake_result(REAL_EXPIRED))
        assert state["state"] == nc.LOGIN_EXPIRED
        assert state["logged_in"] is False
        assert state["action"] == "relogin"

    def test_network_error_logged_in_is_none_not_false(self):
        """三值：不知道就是不知道，不能报成"没登录"。"""
        state = nc.probe_login_state(runner=lambda *a, **k: fake_result(REAL_BAD_PROXY))
        assert state["state"] == nc.LOGIN_NETWORK_ERROR
        assert state["logged_in"] is None
        assert state["action"] == "check_network"

    def test_missing_cli(self):
        def boom(cmd: list[str], **kwargs: Any):
            raise FileNotFoundError(cmd[0])

        state = nc.probe_login_state(runner=boom)
        assert state["state"] == nc.LOGIN_NO_CLI
        assert state["logged_in"] is None
        assert state["action"] == "install_cli"

    def test_timeout_is_its_own_state_not_network_error(self):
        """超时 ≠ 网络不通。把两者混在一起会让人去查错方向。"""

        def slow(cmd: list[str], **kwargs: Any):
            raise subprocess.TimeoutExpired(cmd=cmd, timeout=1)

        state = nc.probe_login_state(runner=slow)
        assert state["state"] == nc.LOGIN_TIMEOUT
        assert state["state"] != nc.LOGIN_NETWORK_ERROR
        assert state["logged_in"] is None
        assert state["action"] == "retry"

    def test_timeout_has_chinese_text(self):
        assert nc.LOGIN_STATE_TEXT[nc.LOGIN_TIMEOUT]

    def test_every_state_has_chinese_text(self):
        for state in (
            nc.LOGIN_AUTHENTICATED,
            nc.LOGIN_EXPIRED,
            nc.LOGIN_NETWORK_ERROR,
            nc.LOGIN_NO_CLI,
            nc.LOGIN_UNKNOWN,
        ):
            assert state in nc.LOGIN_STATE_TEXT


class TestHealthCheck:
    def test_true_only_when_authenticated(self):
        assert nc.health_check(runner=lambda *a, **k: fake_result("✓ Authentication valid")) is True

    def test_false_when_expired(self):
        assert nc.health_check(runner=lambda *a, **k: fake_result(REAL_EXPIRED)) is False

    def test_false_when_unknown(self):
        """不知道的时候不得报健康。"""
        assert nc.health_check(runner=lambda *a, **k: fake_result("???")) is False


class TestProxyEnv:
    def test_sets_both_cases_and_drops_no_proxy(self, monkeypatch):
        monkeypatch.setenv("NO_PROXY", "127.0.0.1")
        monkeypatch.setenv("no_proxy", "127.0.0.1")
        env = nc._build_env("http://127.0.0.1:7890")
        for key in ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"):
            assert env[key] == "http://127.0.0.1:7890"
        assert "NO_PROXY" not in env
        assert "no_proxy" not in env


class TestFailureState:
    """只判「有没有失败」，用于输出本身就是结果的命令。"""

    def test_plain_url_list_has_no_failure(self):
        assert nc.failure_state("s1: https://example.com/a", 0) is None

    def test_expired_detected(self):
        assert nc.failure_state(REAL_EXPIRED, 0) == nc.LOGIN_EXPIRED

    def test_network_detected(self):
        assert nc.failure_state(REAL_BAD_PROXY, 0) == nc.LOGIN_NETWORK_ERROR

    def test_unrecognized_failure(self):
        assert nc.failure_state("✗ something odd", 0) == nc.LOGIN_UNKNOWN


class TestListSourceUrls:
    def test_accepts_output_without_success_marker(self):
        """`source list --url` 的产出是 URL 本身，不该要求它带 ✓ 才算成功。"""
        def runner(cmd: list[str], **kwargs: Any):
            return fake_result("s1: https://example.com/a\n")

        got = nc.list_source_urls("nb-1", runner=runner)
        assert got == [{"id": "s1", "url": "https://example.com/a"}]

    def test_raises_when_expired(self):
        def runner(cmd: list[str], **kwargs: Any):
            return fake_result(REAL_AUTH_ERROR)

        with pytest.raises(nc.NotebookLMCliError) as exc:
            nc.list_source_urls("nb-1", runner=runner)
        assert exc.value.state == nc.LOGIN_EXPIRED


class TestParseSourceUrls:
    def test_id_colon_url_lines(self):
        text = "abc123: https://example.com/a\nxyz789: https://example.com/b"
        got = nc._parse_source_urls(text)
        assert got == [
            {"id": "abc123", "url": "https://example.com/a"},
            {"id": "xyz789", "url": "https://example.com/b"},
        ]

    def test_bare_urls(self):
        got = nc._parse_source_urls("see https://example.com/x for details")
        assert got == [{"id": "", "url": "https://example.com/x"}]

    def test_json_shape(self):
        text = '[{"id": "s1", "url": "https://example.com/1"}]'
        assert nc._parse_source_urls(text) == [{"id": "s1", "url": "https://example.com/1"}]

    def test_empty(self):
        assert nc._parse_source_urls("") == []


class TestDeepResearch:
    NOTEBOOK = "d2b04caa-257a-4aad-82b0-f58c28e0dad5"

    def test_refuses_to_start_when_not_authenticated(self):
        """未登录时不该假装跑了研究。"""
        calls: list[list[str]] = []

        def runner(cmd: list[str], **kwargs: Any):
            calls.append(cmd)
            return fake_result(REAL_EXPIRED)

        with pytest.raises(nc.NotebookLMCliError) as exc:
            nc.deep_research("中国新能源汽车市场分析", notebook_id=self.NOTEBOOK, runner=runner)

        assert exc.value.state == nc.LOGIN_EXPIRED
        # 只跑了一次 login --check，没有真的去起研究任务
        assert len(calls) == 1
        assert "login" in calls[0]

    def test_happy_path_returns_real_source_urls(self):
        def runner(cmd: list[str], **kwargs: Any):
            args = cmd[1:]
            if args[:2] == ["login", "--check"]:
                return fake_result("✓ Authentication valid")
            if args[:2] == ["research", "start"]:
                return fake_result(f"✓ Research completed. Notebook: {self.NOTEBOOK}")
            if args[:2] == ["source", "list"]:
                return fake_result(
                    "s1: https://example.com/ev-market-2025\n"
                    "s2: https://example.com/nev-policy\n"
                )
            return fake_result("", "unexpected", 1)

        result = nc.deep_research("中国新能源汽车市场分析", notebook_id=self.NOTEBOOK, runner=runner)

        assert result["source_count"] == 2
        assert result["sources"][0]["url"] == "https://example.com/ev-market-2025"
        assert result["notebook_id"] == self.NOTEBOOK
        assert result["mode"] == "deep"

    def test_resolves_notebook_id_from_output_when_absent(self):
        def runner(cmd: list[str], **kwargs: Any):
            args = cmd[1:]
            if args[:2] == ["login", "--check"]:
                return fake_result("✓ Authentication valid")
            if args[:2] == ["research", "start"]:
                return fake_result("✓ Research completed. Notebook: 11111111-2222-3333-4444-555555555555")
            if args[:2] == ["source", "list"]:
                return fake_result("s1: https://example.com/x")
            return fake_result("", "", 1)

        result = nc.deep_research("topic", runner=runner)
        assert result["notebook_id"] == "11111111-2222-3333-4444-555555555555"

    def test_passes_deep_mode_and_auto_import(self):
        seen: list[list[str]] = []

        def runner(cmd: list[str], **kwargs: Any):
            seen.append(cmd[1:])
            if cmd[1:3] == ["login", "--check"]:
                return fake_result("✓ Authentication valid")
            if cmd[1:3] == ["research", "start"]:
                return fake_result("✓ ok")
            return fake_result("s1: https://example.com/x")

        nc.deep_research("q", notebook_id=self.NOTEBOOK, runner=runner)
        research_call = next(c for c in seen if c[:2] == ["research", "start"])
        assert "-m" in research_call and "deep" in research_call
        assert "--auto-import" in research_call
        assert self.NOTEBOOK in research_call

    def test_falls_back_to_urls_in_research_output(self):
        def runner(cmd: list[str], **kwargs: Any):
            args = cmd[1:]
            if args[:2] == ["login", "--check"]:
                return fake_result("✓ Authentication valid")
            if args[:2] == ["research", "start"]:
                return fake_result("✓ done, found https://example.com/only-here")
            if args[:2] == ["source", "list"]:
                return fake_result("✗ no sources")
            return fake_result("")

        result = nc.deep_research("q", notebook_id=self.NOTEBOOK, runner=runner)
        assert [s["url"] for s in result["sources"]] == ["https://example.com/only-here"]


class TestTimeoutRecovery:
    """实测教训（2026-11-25）：本地等待超时，服务端活已经干完了。

    真实现场：`research start -m deep --auto-import` 在 540s 处被本地超时打断，
    报成 network-error、0 条源；而事后 `notebook list` 显示 notebook 已建、
    50 条源已导入。把「等不及」误报成「没做成」，会让一次成功被记成失败。
    """

    TITLE = "中国新能源汽车市场分析"
    NB = "e6f9d046-27f6-44c5-b399-8f7afabf3053"

    def _runner(self, *, before_json: str, after_json: str, sources_out: str):
        """第一次 notebook list 返回「开跑前」的快照，第二次返回「超时后」的快照。

        这个区别是必要的：恢复逻辑会排除开跑前就存在的 notebook，
        否则同名主题复跑会认领上一轮的旧 notebook。
        """
        state = {"lists": 0}

        def runner(cmd: list[str], **kwargs: Any):
            args = cmd[1:]
            if args[:2] == ["login", "--check"]:
                return fake_result("✓ Authentication valid")
            if args[:2] == ["research", "start"]:
                raise subprocess.TimeoutExpired(cmd=cmd, timeout=1)
            if args[:2] == ["notebook", "list"]:
                state["lists"] += 1
                return fake_result(before_json if state["lists"] == 1 else after_json)
            if args[:2] == ["source", "list"]:
                return fake_result(sources_out)
            return fake_result("", "", 1)

        return runner

    def test_recovers_sources_after_timeout(self):
        runner = self._runner(
            before_json='[{"id": "other-id", "title": "别的笔记本", "source_count": 1}]',
            after_json=(
                '[{"id": "other-id", "title": "别的笔记本", "source_count": 1},'
                f'{{"id": "{self.NB}", "title": "{self.TITLE}", "source_count": 50}}]'
            ),
            sources_out="s1: https://example.com/cada\ns2: https://example.com/dfcfw\n",
        )

        result = nc.deep_research(self.TITLE, notebook_id=None, runner=runner)

        assert result["notebook_id"] == self.NB
        assert result["source_count"] == 2
        assert result["recovered_from_timeout"] is True
        assert [s["url"] for s in result["sources"]] == [
            "https://example.com/cada",
            "https://example.com/dfcfw",
        ]

    def test_raises_when_title_cannot_be_found(self):
        """找不回 notebook 就如实抛超时，不假装成功。"""
        runner = self._runner(
            before_json='[{"id": "x", "title": "完全不相干"}]',
            after_json='[{"id": "x", "title": "完全不相干"}]',
            sources_out="",
        )

        with pytest.raises(nc.NotebookLMCliError) as exc:
            nc.deep_research(self.TITLE, notebook_id=None, runner=runner)
        assert exc.value.state == nc.LOGIN_TIMEOUT

    def test_explicit_notebook_id_does_not_attempt_recovery(self):
        """显式指定 notebook 时不按标题猜，直接抛错——猜错比报错更坏。"""
        calls: list[list[str]] = []

        def runner(cmd: list[str], **kwargs: Any):
            args = cmd[1:]
            calls.append(args)
            if args[:2] == ["login", "--check"]:
                return fake_result("✓ Authentication valid")
            if args[:2] == ["research", "start"]:
                raise subprocess.TimeoutExpired(cmd=cmd, timeout=1)
            return fake_result("")

        with pytest.raises(nc.NotebookLMCliError) as exc:
            nc.deep_research("q", notebook_id="given-id", runner=runner)

        assert exc.value.state == nc.LOGIN_TIMEOUT
        assert not any(c[:2] == ["notebook", "list"] for c in calls)

    def test_find_notebook_by_title_exact_match_only(self):
        def runner(cmd: list[str], **kwargs: Any):
            return fake_result(
                '[{"id": "a", "title": "前缀匹配误导项"},'
                ' {"id": "b", "title": "目标标题"}]'
            )

        assert nc._find_notebook_by_title("目标标题", runner=runner) == "b"
        assert nc._find_notebook_by_title("目标", runner=runner) is None


class TestTimeoutRecovery:
    """实测教训（2026-11-25）：本地等待超时，服务端活已经干完了。

    真实现场：`research start -m deep --auto-import` 在 540s 处被本地超时打断，
    报成 network-error、0 条源；而事后 `notebook list` 显示 notebook 已建、
    50 条源已导入。把「等不及」误报成「没做成」，会让一次成功被记成失败。
    """

    TITLE = "中国新能源汽车市场分析"
    NB = "e6f9d046-27f6-44c5-b399-8f7afabf3053"

    def _runner(self, *, before_json: str, after_json: str, sources_out: str):
        """第一次 notebook list 返回「开跑前」的快照，第二次返回「超时后」的快照。

        这个区别是必要的：恢复逻辑会排除开跑前就存在的 notebook，
        否则同名主题复跑会认领上一轮的旧 notebook。
        """
        state = {"lists": 0}

        def runner(cmd: list[str], **kwargs: Any):
            args = cmd[1:]
            if args[:2] == ["login", "--check"]:
                return fake_result("✓ Authentication valid")
            if args[:2] == ["research", "start"]:
                raise subprocess.TimeoutExpired(cmd=cmd, timeout=1)
            if args[:2] == ["notebook", "list"]:
                state["lists"] += 1
                return fake_result(before_json if state["lists"] == 1 else after_json)
            if args[:2] == ["source", "list"]:
                return fake_result(sources_out)
            return fake_result("", "", 1)

        return runner

    def test_recovers_sources_after_timeout(self):
        runner = self._runner(
            before_json='[{"id": "other-id", "title": "别的笔记本", "source_count": 1}]',
            after_json=(
                '[{"id": "other-id", "title": "别的笔记本", "source_count": 1},'
                f'{{"id": "{self.NB}", "title": "{self.TITLE}", "source_count": 50}}]'
            ),
            sources_out="s1: https://example.com/cada\ns2: https://example.com/dfcfw\n",
        )

        result = nc.deep_research(self.TITLE, notebook_id=None, runner=runner)

        assert result["notebook_id"] == self.NB
        assert result["source_count"] == 2
        assert result["recovered_from_timeout"] is True
        assert [s["url"] for s in result["sources"]] == [
            "https://example.com/cada",
            "https://example.com/dfcfw",
        ]

    def test_raises_when_title_cannot_be_found(self):
        """找不回 notebook 就如实抛超时，不假装成功。"""
        runner = self._runner(
            before_json='[{"id": "x", "title": "完全不相干"}]',
            after_json='[{"id": "x", "title": "完全不相干"}]',
            sources_out="",
        )

        with pytest.raises(nc.NotebookLMCliError) as exc:
            nc.deep_research(self.TITLE, notebook_id=None, runner=runner)
        assert exc.value.state == nc.LOGIN_TIMEOUT

    def test_explicit_notebook_id_does_not_attempt_recovery(self):
        """显式指定 notebook 时不按标题猜，直接抛错——猜错比报错更坏。"""
        calls: list[list[str]] = []

        def runner(cmd: list[str], **kwargs: Any):
            args = cmd[1:]
            calls.append(args)
            if args[:2] == ["login", "--check"]:
                return fake_result("✓ Authentication valid")
            if args[:2] == ["research", "start"]:
                raise subprocess.TimeoutExpired(cmd=cmd, timeout=1)
            return fake_result("")

        with pytest.raises(nc.NotebookLMCliError) as exc:
            nc.deep_research("q", notebook_id="given-id", runner=runner)

        assert exc.value.state == nc.LOGIN_TIMEOUT
        assert not any(c[:2] == ["notebook", "list"] for c in calls)

    def test_find_notebook_by_title_exact_match_only(self):
        def runner(cmd: list[str], **kwargs: Any):
            return fake_result(
                '[{"id": "a", "title": "前缀匹配误导项"},'
                ' {"id": "b", "title": "目标标题"}]'
            )

        assert nc._find_notebook_by_title("目标标题", runner=runner) == "b"
        assert nc._find_notebook_by_title("目标", runner=runner) is None


class TestTitleCollisionGuard:
    """同名主题复跑时，不得认领上一轮的旧 notebook。

    没有这道闸，一次超时就会把旧 notebook 的源当成本次结果，
    等于用旧成功伪造新取证 —— 比直接报错坏得多。
    """

    TITLE = "中国新能源汽车市场分析"
    OLD = "old-notebook-id"

    def test_old_notebook_with_same_title_is_not_claimed(self):
        same = f'[{{"id": "{self.OLD}", "title": "{self.TITLE}", "source_count": 50}}]'

        def runner(cmd: list[str], **kwargs: Any):
            args = cmd[1:]
            if args[:2] == ["login", "--check"]:
                return fake_result("✓ Authentication valid")
            if args[:2] == ["research", "start"]:
                raise subprocess.TimeoutExpired(cmd=cmd, timeout=1)
            if args[:2] == ["notebook", "list"]:
                return fake_result(same)  # 前后都一样：没有新 notebook 出现
            return fake_result("s1: https://example.com/old\n")

        with pytest.raises(nc.NotebookLMCliError) as exc:
            nc.deep_research(self.TITLE, notebook_id=None, runner=runner)
        assert exc.value.state == nc.LOGIN_TIMEOUT

    def test_find_notebook_by_title_respects_exclude(self):
        def runner(cmd: list[str], **kwargs: Any):
            return fake_result(
                f'[{{"id": "{self.OLD}", "title": "{self.TITLE}"}},'
                ' {"id": "new-id", "title": "' + self.TITLE + '"}]'
            )

        assert nc._find_notebook_by_title(self.TITLE, runner=runner) == self.OLD
        assert nc._find_notebook_by_title(
            self.TITLE, exclude_ids={self.OLD}, runner=runner
        ) == "new-id"


class TestPostFailureSalvage:
    """最后一公里失败不该毁掉整趟活。

    真实现场（2026-11-25 第二轮）：
        ✓ Research started  Notebook ID: 661b5ca0-18ec-4d93-b02f-bf7578b78829
        Research Status: Status: completed, Sources found: 57
        Importing discovered sources...
        Error: Failed to import sources: The read operation timed out
    研究找到 57 条源，只在导入那步读超时；源其实已落进 notebook。
    旧行为：判 network-error、返回 0 条。
    """

    NB = "661b5ca0-18ec-4d93-b02f-bf7578b78829"

    IMPORT_TIMEOUT_OUTPUT = (
        "✓ Created new notebook: 中国新能源汽车市场分析\n"
        "✓ Research started\n"
        f"  Notebook ID: {NB}\n"
        "  Task ID: 389e2990-cfa3-4a6e-8ebf-10ef9d0d8f9a\n"
        "Waiting for research to complete...\n"
        "Research Status:\n  Status: completed\n  Sources found: 57\n"
        "Importing discovered sources...\n"
        "Error: Failed to import sources: The read operation timed out\n"
    )

    def _runner(self, *, sources_out: str):
        def runner(cmd: list[str], **kwargs: Any):
            args = cmd[1:]
            if args[:2] == ["login", "--check"]:
                return fake_result("✓ Authentication valid")
            if args[:2] == ["research", "start"]:
                return fake_result(self.IMPORT_TIMEOUT_OUTPUT, returncode=1)
            if args[:2] == ["notebook", "list"]:
                return fake_result("[]")
            if args[:2] == ["source", "list"]:
                return fake_result(sources_out)
            return fake_result("", "", 1)

        return runner

    def test_salvages_sources_when_import_times_out(self):
        runner = self._runner(
            sources_out="s1: https://example.com/a\ns2: https://example.com/b\n"
        )
        result = nc.deep_research("中国新能源汽车市场分析", notebook_id=None, runner=runner)

        assert result["salvaged"] is True
        assert result["notebook_id"] == self.NB
        assert result["source_count"] == 2
        assert "timed out" in result["salvage_reason"]

    def test_still_raises_when_nothing_can_be_salvaged(self):
        """救不回来就如实报错，不把空列表当成功。"""
        runner = self._runner(sources_out="✗ no sources")

        with pytest.raises(nc.NotebookLMCliError):
            nc.deep_research("中国新能源汽车市场分析", notebook_id=None, runner=runner)

    def test_normal_success_is_not_marked_salvaged(self):
        def runner(cmd: list[str], **kwargs: Any):
            args = cmd[1:]
            if args[:2] == ["login", "--check"]:
                return fake_result("✓ Authentication valid")
            if args[:2] == ["research", "start"]:
                return fake_result(f"✓ Research completed. Notebook: {self.NB}")
            if args[:2] == ["source", "list"]:
                return fake_result("s1: https://example.com/a\n")
            return fake_result("[]")

        result = nc.deep_research("q", notebook_id=None, runner=runner)
        assert result["salvaged"] is False
        assert result["recovered_from_timeout"] is False


class TestUuidExtraction:
    """不能「取最后一个 UUID」——真实输出里最后一个 UUID 是 Task ID。

    旧实现取最后一个，结果拿 Task ID 去列源，必然失败。这是被测试抓出来的。
    """

    def test_prefers_labeled_notebook_id(self):
        text = (
            "  Notebook ID: 11111111-2222-3333-4444-555555555555\n"
            "  Task ID: 99999999-8888-7777-6666-555555555555\n"
        )
        assert nc._uuid_in(text) == "11111111-2222-3333-4444-555555555555"

    def test_falls_back_to_first_uuid(self):
        assert nc._uuid_in("x 99999999-8888-7777-6666-555555555555 y") == (
            "99999999-8888-7777-6666-555555555555"
        )

    def test_none_when_absent(self):
        assert nc._uuid_in("no id here") is None
