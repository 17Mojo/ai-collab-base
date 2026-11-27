"""Root conftest.py - ensure project root is on sys.path for all tests.

同时承担**全局状态文件的测试隔离**（2026-10-26 新增）。

背景：`StateManager._sync_to_global()` 会把每个工作区的状态写进
`~/.vscode/ai-collab/collaboration_state.json`（`os.path.expanduser` 跟随
`HOME`）。测试套件里全是临时工作区，于是**每跑一次测试就往开发机的真实
全局文件里塞一条条目**——2026-10-24 实测到 1589 条里 1587 条是这类泄漏。

产品侧的回收逻辑已修好（见
`collaboration/results/RESULT-P1-GLOBAL-STATE-GROWTH-2026-10-26.md`），
但回收只是**止血**：写进去这件事本身就不该发生。所以这里把整个套件的
`HOME` / `USERPROFILE` 指到临时目录——写进去的条目落在临时目录里，
连同临时目录一起消失，开发机的真实全局文件不再被测试碰过。

`os.path.expanduser` 在 POSIX 上跟随 `HOME`、在 Windows 上跟随
`USERPROFILE`，两者都要设——CI runner 是 Ubuntu、开发机是 macOS，
但同一份用例在两端跑，漏掉一个就会在另一端失效。

**为什么每个用例一个独立 HOME**：全局状态文件是跨用例共享状态，
共用一个目录就会出现「上一个用例写进去的条目影响下一个用例」的顺序依赖。
每个用例一个独立目录 ⇒ 全局文件对每个用例都是空的 ⇒ 无顺序依赖。
"""

import os
import sys
from pathlib import Path

import pytest

# 把项目根目录加入 sys.path（在 src/ 前面）
# 这样可以加载完整的 ai_collab/ 包，而不是精简版的 src/ai_collab/
project_root = str(Path(__file__).resolve().parent.parent)
if project_root not in sys.path:
    sys.path.insert(0, project_root)

# 真实 HOME 在**模块导入时**捕获（早于任何 fixture 生效）。
# 守护用例需要它来证明「测试套件没碰过开发机的真实全局文件」。
# 此时 os.environ 还是开发机原样——fixture 尚未把它改掉。
REAL_HOME = os.environ.get("HOME") or os.environ.get("USERPROFILE") or ""
REAL_GLOBAL_STATE_FILE = (
    str(Path(REAL_HOME) / ".vscode" / "ai-collab" / "collaboration_state.json") if REAL_HOME else ""
)


@pytest.fixture
def ambient_global_state_file() -> str:
    """开发机**真实**的全局状态文件路径（未受隔离影响）。

    守护用例拿它来对比：套件跑完之后，这个文件必须一个字节都没变。
    """
    return REAL_GLOBAL_STATE_FILE


# --------------------------------------------------------------------------- #
# N182：让「环境属性」变成用例里看得见的前提
# --------------------------------------------------------------------------- #
#
# 有 5 条用例（2 条工作区探测 + 3 条全局条目回收）**依赖的不是被测行为，而是
# 这台机器的环境**：
#
#   1. `get_workspace_path()` 从 cwd 逐级**向上**找 `.vscode` / `package.json`。
#      用例把 cwd 设成 `tmp_path`，注释写「tmp_path 里没有这两个标记」——
#      对，但**祖先目录里有**。开发机的 `~/.vscode` 存在 ⇒ 逐级上走到 HOME
#      就命中 ⇒ 返回 HOME 而不是 cwd。
#   2. `_is_under_temp_dir()` 拿 `tempfile.gettempdir()` 比对。默认 basetemp
#      在 `/var/folders/...` 下时成立；一旦 `--basetemp` 指到 `$HOME` 里
#      （本机沙箱下 `/var/folders` 不可写，必须这么指）就恒为假 ⇒ 三回收用例
#      断言的前提「这条路径本来就可回收」当场失效。
#
# 症状都一样：**红了，但与被测代码无关**。改代码的人第一反应是自己弄坏了什么，
# 于是要么去改产品、要么学会忽略这几条红 —— 两种结局都比这条缺陷本身更贵。
#
# 修法不是把断言放宽（那会让用例失去意义），而是把前提**显式注入**：


@pytest.fixture
def no_workspace_markers(monkeypatch: pytest.MonkeyPatch):
    """让 `get_workspace_path()` 的向上搜索在任何祖先目录都找不到工程标记。

    只拦 `.vscode` 与 `package.json` 这两个探测目标，其余 `os.path.exists`
    照常走真实实现 —— 用例里造的文件、写进去的状态仍然是真的。

    不这么做就得指望「这台机器的 / /Users 里恰好没有 .vscode」，而开发机几乎
    全都有（那是 VSCode 的配置目录本身）。
    """

    real_exists = os.path.exists
    markers = (os.sep + ".vscode", os.sep + "package.json")

    def fake_exists(path):
        if str(path).endswith(markers):
            return False
        return real_exists(path)

    monkeypatch.setattr(os.path, "exists", fake_exists)


@pytest.fixture
def tmp_path_is_system_temp(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """把「系统临时目录」指到当前的 `tmp_path`。

    `_is_under_temp_dir()` 的语义是「在系统临时目录下 ⇒ 可立即回收」。用例要验的
    就是这个分支，所以「哪个目录算临时目录」必须由用例决定，不能由 `--basetemp`
    决定。指到 `tmp_path` 之后，`tmp_path/xxx` 天然落在它下面。
    """
    import tempfile

    monkeypatch.setattr(tempfile, "gettempdir", lambda: str(tmp_path))
    return tmp_path


@pytest.fixture(autouse=True)
def isolated_home(
    request: pytest.FixtureRequest, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Path:
    """把 HOME / USERPROFILE 指向临时目录，隔离全局状态文件。

    隔离的是**路径解析**，不是产品行为：产品照常往「全局文件」写，只是
    那个文件落在临时目录里。这样既止住了对开发机真实文件的污染，
    又没有把「产品会写全局文件」这件事从测试里拿掉。

    目录名故意带 `conftest-` 前缀：`tests/unit/test_perf_isolation_guard.py`
    和 `tests/unit/test_ci_isolation_guard.py` 自己会在 `tmp_path/` 下造
    隔离环境（`fake-home` / `isolated-home` / `polluted-home`），重名会让
    它们 `mkdir` 时撞上「已存在」。
    """
    # 真机用例（`@pytest.mark.live`）必须用真实 HOME：CLI 把凭据存在
    # `~/.notebooklm-mcp-cli/profiles/default`，隔离后 `nlm` 看到的是空 HOME，
    # 7 种类型会在提交阶段一起报 `Profile 'default' not found`（2026-11-27 实测）。
    # 普通用例仍一律隔离 —— 这个例外只在显式标了 live 的用例上生效。
    if request.node.get_closest_marker("live") is not None:
        # nlm CLI 见到 PYTEST_CURRENT_TEST 会拒绝访问真实凭据存储
        # （credential_store.py:416），除非显式开这个开关。pytest 会把该变量
        # 传给子进程，所以这里必须主动放行；没有这行 live 用例会秒失败。
        # 只在显式标了 live 的用例上开，普通用例的护栏不受影响。
        monkeypatch.setenv("ALLOW_REAL_KEYSTORE", "1")
        return Path(os.environ.get("HOME") or str(Path.home()))

    fake_home = tmp_path / "conftest-isolated-home"
    fake_home.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("HOME", str(fake_home))
    monkeypatch.setenv("USERPROFILE", str(fake_home))
    return fake_home
