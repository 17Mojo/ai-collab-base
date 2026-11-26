"""声明式配置的一致性守门

两类「文档说了但可能不是真的」的东西：
1. pyproject.toml 的 requires-python / classifiers / ruff target-version 三家口径
2. known_gaps.json 的台账格式——写下来却没人看的台账等于没写

这些检查故意不 import 第三方库：它们要在任何 Python 版本上都能跑。
"""

import json
import re
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
PYPROJECT = REPO_ROOT / "pyproject.toml"
KNOWN_GAPS = REPO_ROOT / "known_gaps.json"


def _read_pyproject_text() -> str:
    return PYPROJECT.read_text(encoding="utf-8")


# ---------------- pyproject 口径一致 ----------------


def _requires_python_tuple() -> tuple[int, int]:
    text = _read_pyproject_text()
    m = re.search(r'^requires-python\s*=\s*"[><=~!]*\s*(\d+)\.(\d+)"', text, re.MULTILINE)
    assert m, "pyproject.toml 里没找到 requires-python"
    return int(m.group(1)), int(m.group(2))


def test_requires_python_is_not_below_310():
    """代码用了 PEP 604（X | None），运行时至少要 3.10。

    历史：这里曾长期写 >=3.8，而 ai_collab/ 里有数百处 `str | None` 注解。
    py3.8/3.9 根本不认，装上去直接 syntax/TypeError——声明是假的。
    """
    major, minor = _requires_python_tuple()
    assert (major, minor) >= (3, 10), (
        f"requires-python 声明为 >={major}.{minor}，但代码使用 PEP 604 联合类型，需 >=3.10"
    )


def test_classifiers_do_not_claim_versions_below_requires_python():
    """classifiers 不许声称支持比 requires-python 更老的版本。"""
    text = _read_pyproject_text()
    major, minor = _requires_python_tuple()

    claimed = [(int(a), int(b)) for a, b in re.findall(r'"Programming Language :: Python :: (\d+)\.(\d+)"', text)]
    assert claimed, "pyproject.toml 未声明任何具体 Python 版本 classifier"

    too_old = [f"{a}.{b}" for a, b in claimed if (a, b) < (major, minor)]
    assert not too_old, f"classifiers 声称支持 {too_old}，低于 requires-python >={major}.{minor}"


def test_ruff_target_version_matches_requires_python():
    """ruff 的 target-version 应与 requires-python 对齐，否则 lint 放行/拦截口径不一致。"""
    text = _read_pyproject_text()
    major, minor = _requires_python_tuple()
    m = re.search(r'^target-version\s*=\s*"py(\d)(\d+)"', text, re.MULTILINE)
    assert m, "pyproject.toml 里没找到 ruff 的 target-version"
    assert (int(m.group(1)), int(m.group(2))) == (major, minor), (
        f"ruff target-version=py{m.group(1)}{m.group(2)} 与 requires-python >={major}.{minor} 不一致"
    )


# ---------------- known_gaps 台账格式 ----------------

REQUIRED_KEYS = {"id", "priority", "status", "title", "reader", "where", "detail", "fix"}
VALID_PRIORITIES = {"P0", "P1", "P2", "P3"}
VALID_STATUSES = {"open", "closed", "wontfix"}


@pytest.fixture(scope="module")
def gaps_doc():
    assert KNOWN_GAPS.exists(), f"缺少缺陷台账: {KNOWN_GAPS}"
    return json.loads(KNOWN_GAPS.read_text(encoding="utf-8"))


def test_known_gaps_has_conventions(gaps_doc):
    """台账必须自带命名口径，否则下一个人不知道该按什么规则加条目。"""
    assert gaps_doc.get("schema_version") == 1
    conventions = gaps_doc.get("conventions")
    assert isinstance(conventions, dict)
    for key in ("id", "priority", "reader", "where", "status"):
        assert key in conventions, f"conventions 缺 {key} 的说明"


def test_known_gaps_entries_are_well_formed(gaps_doc):
    gaps = gaps_doc.get("gaps")
    assert isinstance(gaps, list) and gaps, "gaps 必须是非空数组"

    problems = []
    for gap in gaps:
        missing = REQUIRED_KEYS - set(gap)
        if missing:
            problems.append(f"{gap.get('id', '?')} 缺字段 {sorted(missing)}")
            continue
        if gap["priority"] not in VALID_PRIORITIES:
            problems.append(f"{gap['id']} 优先级非法: {gap['priority']}")
        if gap["status"] not in VALID_STATUSES:
            problems.append(f"{gap['id']} 状态非法: {gap['status']}")
        if not isinstance(gap["where"], list) or not gap["where"]:
            problems.append(f"{gap['id']} where 必须是非空数组")
        if not str(gap["reader"]).strip():
            problems.append(f"{gap['id']} 未声明 reader")
        if gap["status"] == "closed" and not gap.get("closed_at"):
            problems.append(f"{gap['id']} 已关闭但没写 closed_at")

    assert not problems, "known_gaps.json 格式问题: " + "; ".join(problems)


def test_known_gaps_ids_are_unique(gaps_doc):
    ids = [g["id"] for g in gaps_doc["gaps"]]
    dupes = {i for i in ids if ids.count(i) > 1}
    assert not dupes, f"known_gaps.json 编号重复: {sorted(dupes)}"


# ---------------- 台账引用：机器能验的那一半 ----------------
#
# `where` 里全是 `文件:行号`。台账自己的 conventions 写明「行号会随提交漂移，
# 引用前请重新核对」—— 也就是说**漂移是预期内的**，问题在于没人核。
#
# 2026-11-26 实测：10 条条目里 22 处引用，修完 9 条 P3 之后有 2 处指向不存在的
# 文件（把 traceback 里的 `pytest_asyncio/plugin.py:936` 当成了仓库路径）、
# 另有 5 处行号指到了别的语句上（同一轮我在这几个文件里插了代码）。
#
# 这里只验**机器能诚实判断的那一半**：路径存在、行号不越界。
# **它不能证明那一行「说的是同一件事」** —— 那需要人看一眼。写清楚这一点比
# 多加一条假阳性断言重要：一条会绿的假判据，比没有判据更坏。

# 只认「看起来像仓库相对路径」的引用：带扩展名，可选的目录前缀。
# 绝对路径（如应用包内的 shim）也支持 —— 存在性一样能验。
# 绝对路径必须优先匹配：否则 `/Applications/x.app/…/a.py:12` 会被侧重从
# `Applications/` 起算，于是「文件不存在」——2026-11-26 第一版就踩了这个假阳性
# （N75 被误报）。**提取器的假阳性与台账漂移看起来一模一样**，所以单独一组用例
# 钉住「绝对路径不许被截掉前导斜杠」。
_CITATION_RE = re.compile(
    # 两条硬性要求，都是被自己的假阳性教出来的：
    #   ① 扩展名必须在 `path` 组**内**（否则 `a/b.js:12` 截成 `a/b`）；
    #   ② 绝对路径分支也必须**要求**扩展名（否则 `chrome-extension/.gitignore:83`
    #      会从中间的斜杠起算，变成 `/`.gitignore` —— 文件不存在，纯属自己造的）。
    r"(?P<path>("
    r"(?:/[A-Za-z0-9_.\-]+)+"                    # 绝对路径
    r"|"
    r"(?:[A-Za-z0-9_.\-]+/)*[A-Za-z0-9_.\-]+"   # 相对路径：可带目录前缀
    r")"
    r"\.(?:js|mjs|cjs|py|json|md|html|css|txt|toml|yml|yaml)"
    r")"
    r":(?P<line>\d+)"
)


def _iter_citations(gaps_doc, missonly=False):
    for gap in gaps_doc["gaps"]:
        for text in gap.get("where") or []:
            for m in _CITATION_RE.finditer(str(text)):
                yield gap["id"], m.group("path"), int(m.group("line")), str(text)


def test_where_citations_point_into_existing_files(gaps_doc):
    """`where` 里的 `文件:行号` 必须指进真实存在的文件、且行号不越界。

    反例（真发生过）：把 traceback 里的 `_pytest/fixtures.py:1290` 抄进台账 ——
    读的人会去仓库里找这个文件，找不到，于是不再相信台账里任何一行引用。
    """
    problems = []
    for gap_id, path, line, text in _iter_citations(gaps_doc):
        target = Path(path)
        if not target.is_absolute():
            target = REPO_ROOT / path
        if not target.exists():
            problems.append(f"{gap_id}: 文件不存在 {path}（引用：{text[:60]}…）")
            continue
        try:
            total = sum(1 for _ in target.open(encoding="utf-8", errors="replace"))
        except OSError as exc:  # 二进制 / 权限
            problems.append(f"{gap_id}: 读不了 {path}（{exc}）")
            continue
        if line > total:
            problems.append(f"{gap_id}: {path}:{line} 越界（文件共 {total} 行）")

    assert not problems, "台账里的引用指不到实处：\n  " + "\n  ".join(problems)


def test_extractor_keeps_absolute_path_intact():
    """绝对路径不许被截掉前导 `/` —— 否则「文件不存在」是自己的尺子造出来的。"""
    fake = {"gaps": [{"id": "N0", "where": ["/Applications/X.app/a/b.py:7 某处"]}]}
    got = [(p, l) for _, p, l, _ in _iter_citations(fake)]
    assert got == [("/Applications/X.app/a/b.py", 7)], got


def test_extractor_does_not_start_mid_path_on_slash():
    """不许从路径**中间**的斜杠起算。

    `chrome-extension/.gitignore:83` 曾在第一版被读成 `/.gitignore` —— 因为绝对
    路径分支没要求扩展名，`/.gitignore` 就"成立"了。症状与真漂移一模一样。
    """
    fake = {"gaps": [{"id": "N0", "where": ["chrome-extension/.gitignore:83（整目录忽略）"]}]}
    got = [(p, l) for _, p, l, _ in _iter_citations(fake)]
    assert got == [], f"不该把 .gitignore 当源码引用；实际 {got}"


def test_extractor_keeps_extension_in_the_path():
    """扩展名必须留在 path 里 —— 第一版把它写在命名组外，`a/b.js:12` 被截成 `a/b`。"""
    fake = {"gaps": [{"id": "N0", "where": ["chrome-extension/public/pack-editor.js:526"]}]}
    got = [(p, l) for _, p, l, _ in _iter_citations(fake)]
    assert got == [("chrome-extension/public/pack-editor.js", 526)], got


def test_where_citation_extractor_actually_extracts():
    """阳性对照：剥不出引用时上面那条会永远绿。

    「一条永远绿的断言」是本仓反复吃亏的形态（见 N121 / N198）。这里塞两条
    已知引用，要求提取器都能抓到 —— 抓不到说明正则坏了，而不是台账干净。
    """
    fake = {
        "gaps": [
            {
                "id": "N0",
                "where": ["chrome-extension/public/pack-editor.js:140 某个锚点", "a/b/c.py:12"],
            }
        ]
    }
    got = {(p, l) for _, p, l, _ in _iter_citations(fake)}
    assert ("chrome-extension/public/pack-editor.js", 140) in got, got
    assert ("a/b/c.py", 12) in got, got
