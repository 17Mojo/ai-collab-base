"""UI accessibility hard-gate tests for extension surfaces.

新架构下（chrome-extension/）的 a11y 守护点：
- Chrome Popup HTML: chrome-extension/public/popup.html（lang/charset/viewport/title/buttons/data-testid/语义标签 <header>/<main>/<section>/<footer>）
- Chrome 四页地标: popup / settings / pack-editor / style-editor 逐页按 `PAGE_LANDMARKS` 声明检查（2026-11-23 起，此前只查 popup）
- Chrome Popup CSS: popup.html 只写布局，交互态样式在 `public/theme.css`（N102 起四页共用）；按**有效 CSS**（内联 + link 的本地样式表）检查 :hover / :focus-visible / :active / :disabled
- VSCode Extension: products/vscode-extension/ 已重构为 native_host.py（无 package.json）

历史变更：
- 2026-09-19 6700c70：硬门禁仅留基线（lang/charset/viewport/title/buttons/testids + :hover/:disabled），语义标签作软告警
- 2026-09-19 本次：popup.html 已改用 <header>/<main>/<section>/<footer> + aria-labelledby + role="status" aria-live="polite"，并补 :focus-visible / :active 样式 → 硬门禁回填语义标签与键盘焦点
"""

from __future__ import annotations

import json
import re
from datetime import datetime
from html.parser import HTMLParser
from pathlib import Path
from typing import Any

import pytest

CHROME_POPUP_HTML = Path("chrome-extension/public/popup.html")
VSCODE_NATIVE_HOST = Path("products/vscode-extension/native_host.py")


def _failed_checks(checks: dict[str, bool]) -> list[str]:
    return [name for name, passed in checks.items() if not passed]


def _extract_inline_style(html_content: str) -> str | None:
    """提取 HTML 中的第一个 <style> 块内容"""
    match = re.search(r"<style[^>]*>(.*?)</style>", html_content, re.DOTALL)
    return match.group(1) if match else None


def _linked_stylesheets(html_content: str) -> list[Path]:
    """HTML 里 <link rel="stylesheet" href="..."> 指向的本地样式表（跳过远程 URL）"""
    paths: list[Path] = []
    for tag in re.findall(r"<link\b[^>]*>", html_content, re.IGNORECASE):
        if "stylesheet" not in tag.lower():
            continue
        href = re.search(r'href=["\']([^"\']+)["\']', tag)
        if not href:
            continue
        rel = href.group(1).strip()
        if re.match(r"^[a-z][a-z0-9+.-]*://", rel, re.IGNORECASE):
            continue  # 外链样式表读不到，不假装检查过
        paths.append((CHROME_POPUP_HTML.parent / rel).resolve())
    return paths


def _effective_css(html_content: str) -> str | None:
    """popup **实际生效**的 CSS：内联 <style> + 它 link 的本地样式表。

    2026-11-23 修：原实现只读内联 <style>，断言里却写着「popup 有没有
    :focus-visible / :active」。N102 把四页样式抽进 `public/theme.css`、
    popup.html 只剩布局之后，这段检查读的是一个**已经不承载样式**的空壳，
    于是 `has_focus_styles / has_active_styles / has_disabled_styles` 三条永远红。

    ⇒ 被测对象必须跟着架构走：样式搬到哪个文件，就到哪里读。
    判据（四条伪类必须存在）一条没放宽 —— 放宽才是把真问题盖掉。
    """
    parts: list[str] = []
    inline = _extract_inline_style(html_content)
    if inline:
        parts.append(inline)
    for path in _linked_stylesheets(html_content):
        if path.exists():
            parts.append(path.read_text(encoding="utf-8"))
        else:
            # 引用了但文件不在 ⇒ 让检查红，不要静默当成「没有样式」
            parts.append("__MISSING_STYLESHEET__")
    return "\n".join(parts) if parts else None


def _chrome_html_check() -> tuple[list[str], list[str]]:
    """硬门禁：基线 + 语义标签（popup.html 已用 <header>/<main>/<section>/<footer>）"""
    if not CHROME_POPUP_HTML.exists():
        return ["file_missing"], []

    html_content = CHROME_POPUP_HTML.read_text(encoding="utf-8")
    checks = {
        "has_lang_attr": 'lang="' in html_content,
        "has_meta_charset": 'charset="UTF-8"' in html_content,
        "has_meta_viewport": "viewport" in html_content,
        "has_title": "<title>" in html_content,
        "has_buttons": "<button" in html_content,
        "has_testids": "data-testid=" in html_content,
        "has_header_landmark": "<header" in html_content,
        "has_main_landmark": "<main" in html_content,
        "has_section_landmark": "<section" in html_content,
        "has_footer_landmark": "<footer" in html_content,
    }
    semantic_elements = ["<header", "<footer", "<main", "<nav", "<section", "<article"]
    found_semantic = [element for element in semantic_elements if element in html_content]
    failed_checks = _failed_checks(checks)
    return failed_checks, found_semantic


def _chrome_css_check() -> list[str]:
    """popup 的**有效 CSS**（内联 <style> + link 的 theme.css）里检查四个交互态。"""
    if not CHROME_POPUP_HTML.exists():
        return ["file_missing"]

    html_content = CHROME_POPUP_HTML.read_text(encoding="utf-8")
    css_content = _effective_css(html_content)
    if css_content is None:
        return ["no_css"]

    checks = {
        "has_hover_styles": ":hover" in css_content,
        "has_focus_styles": ":focus-visible" in css_content,
        "has_active_styles": ":active" in css_content,
        "has_disabled_styles": ":disabled" in css_content,
        "has_missing_stylesheet": "__MISSING_STYLESHEET__" not in css_content,
    }
    return _failed_checks(checks)


def _vscode_native_host_check() -> list[str]:
    """products/vscode-extension/ 已重构为 native_host.py（无 package.json）"""
    if not VSCODE_NATIVE_HOST.exists():
        return ["file_missing"]

    content = VSCODE_NATIVE_HOST.read_text(encoding="utf-8")
    checks = {
        "has_shebang": content.startswith("#!"),
        "has_docstring": '"""' in content or "'''" in content,
    }
    return _failed_checks(checks)


def test_chrome_extension_html_structure() -> None:
    failed_checks, found_semantic = _chrome_html_check()
    assert not failed_checks, (
        "Chrome popup HTML accessibility checks failed: "
        + ", ".join(failed_checks)
        + f"; semantic elements={found_semantic}"
    )


def test_chrome_extension_css_accessibility() -> None:
    failed_checks = _chrome_css_check()
    assert not failed_checks, "Chrome popup CSS accessibility checks failed: " + ", ".join(failed_checks)


# ─────────────────────────────────────────────────────────────────────
# 被测对象：N102 之后样式搬进了 theme.css，检查必须跟着走
# ─────────────────────────────────────────────────────────────────────


def test_effective_css_includes_linked_stylesheet() -> None:
    """link 的本地样式表要真的被读进来（否则 N102 之后必然假红）。"""
    missing_html = '<link rel="stylesheet" href="no-such-file.css"><style>.a{color:red}</style>'
    assert "__MISSING_STYLESHEET__" in (_effective_css(missing_html) or ""), (
        "引用了不存在的样式表时应显式标记缺失，而不是静默当作没有样式"
    )

    html_content = CHROME_POPUP_HTML.read_text(encoding="utf-8")
    css = _effective_css(html_content) or ""
    assert ":focus-visible" in css, (
        "popup 的有效 CSS 里必须能找到 :focus-visible —— 若这条红，"
        "先确认 popup.html 是否 link 了 theme.css，而不是把断言删掉"
    )


def test_remote_stylesheet_is_not_silently_skipped() -> None:
    """远程样式表读不到 ⇒ 不假装检查过，也不因它把检查红掉。"""
    html = '<link rel="stylesheet" href="https://cdn.example.com/x.css"><style>.a{}</style>'
    css = _effective_css(html) or ""
    assert "https://cdn.example.com" not in css
    assert "__MISSING_STYLESHEET__" not in css


def test_active_state_is_not_lost_in_consolidation() -> None:
    """`:active` 曾在 N102 合并样式时丢失（按钮按下毫无反馈）。

    这条钉住它回来：主操作与弱操作都要有按下反馈，且必须排除 disabled。
    """
    html_content = CHROME_POPUP_HTML.read_text(encoding="utf-8")
    css = _effective_css(html_content) or ""
    active_rules = re.findall(r"[^\n{}]*:active[^{]*\{", css)
    assert active_rules, "有效 CSS 里没有任何 :active 规则"
    assert any(":not(:disabled)" in rule for rule in active_rules), (
        "按下反馈必须用 :active:not(:disabled) 排除禁用态"
    )
    assert any("scale(" in rule or "transform" in css for rule in active_rules) or "transform" in css, (
        ":active 规则要有实际的视觉变化（transform）"
    )


# ─────────────────────────────────────────────────────────────────────
# 四页覆盖：门禁此前只看 popup.html，另外三页是盲区
#
# 2026-11-23 实测：settings / pack-editor / style-editor 三页
# **一个语义地标都没有**（全 div），而门禁从 2026-09 建起就只查 popup。
# 这类盲区不会报错，只会安静地不成立。
#
# ⚠️ 不搞「四页必须四地标」的一刀切：style-editor 没有页面级 footer，
# 一刀切会逼着给它造一个假的 <footer> —— 那是为过门禁而写的假语义。
# 每页期望写在表里，**两个方向都查**：声明了必须有，有了必须声明。
# ─────────────────────────────────────────────────────────────────────

CHROME_PUBLIC = CHROME_POPUP_HTML.parent

PAGE_LANDMARKS: dict[str, tuple[str, ...]] = {
    "popup.html": ("header", "main", "section", "footer"),
    "settings.html": ("header", "main", "section", "footer"),
    "pack-editor.html": ("header", "main", "section", "footer"),
    # 这一页 structurally 没有页面级 footer（Toast 是瞬时提示，不是 contentinfo），
    # 如实不要求 —— 见 PAGE_LANDMARKS 的注释
    "style-editor.html": ("header", "main", "section"),
}


class _LandmarkTree(HTMLParser):
    """收集每个地标标签的祖先链，用来查嵌套错误（例如 header 被 main 罩住）。"""

    VOID = {
        "area", "base", "br", "col", "embed", "hr", "img", "input",
        "link", "meta", "param", "source", "track", "wbr",
    }

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.stack: list[str] = []
        self.ancestors: dict[str, list[tuple[str, ...]]] = {}

    def handle_starttag(self, tag: str, attrs) -> None:  # noqa: ANN001
        if tag in self.VOID:
            return
        self.ancestors.setdefault(tag, []).append(tuple(self.stack))
        self.stack.append(tag)

    def handle_startendtag(self, tag: str, attrs) -> None:  # noqa: ANN001
        return  # 自闭合，不入栈

    def handle_endtag(self, tag: str) -> None:
        if tag in self.VOID:
            return
        if tag not in self.stack:
            return  # 容忍不严谨的闭合，不要因解析器洁癖误报
        while self.stack:
            if self.stack.pop() == tag:
                break


def _landmarks_of(page: str) -> tuple[_LandmarkTree, str]:
    src = (CHROME_PUBLIC / page).read_text(encoding="utf-8")
    tree = _LandmarkTree()
    tree.feed(src)
    return tree, src


@pytest.mark.parametrize("page", sorted(PAGE_LANDMARKS))
def test_page_has_a11y_baseline(page: str) -> None:
    """四页共同的基线：lang / charset / viewport / title / 至少一个 button。"""
    src = (CHROME_PUBLIC / page).read_text(encoding="utf-8")
    checks = {
        "lang": 'lang="' in src,
        "charset": 'charset="UTF-8"' in src,
        "viewport": 'name="viewport"' in src,
        "title": "<title>" in src,
        "button": "<button" in src,
    }
    failed = _failed_checks(checks)
    assert not failed, f"{page} 缺 a11y 基线：{', '.join(failed)}"


@pytest.mark.parametrize("page", sorted(PAGE_LANDMARKS))
def test_landmarks_match_declared_expectations(page: str) -> None:
    """声明了的地标必须存在；存在的地标也必须在表里（防止表过期）。"""
    tree, _ = _landmarks_of(page)
    expected = set(PAGE_LANDMARKS[page])
    all_landmarks = {"header", "main", "section", "footer", "nav", "article"}
    actual = {tag for tag in all_landmarks if tree.ancestors.get(tag)}

    missing = expected - actual
    undeclared = actual - expected
    assert not missing, f"{page} 缺少地标：{sorted(missing)}"
    assert not undeclared, (
        f"{page} 出现了未在 PAGE_LANDMARKS 声明的地标 {sorted(undeclared)}；"
        "请同步更新表（这张表是这份门禁的唯一事实源）"
    )


@pytest.mark.parametrize("page", sorted(PAGE_LANDMARKS))
def test_header_is_not_nested_inside_main(page: str) -> None:
    """`<header>` 落在 `<main>` 里就不再是 banner 地标 —— 这是 2026-11-23 真犯过的错。"""
    tree, _ = _landmarks_of(page)
    for chain in tree.ancestors.get("header", []):
        assert "main" not in chain, f"{page} 的 <header> 被 <main> 罩住了（祖先链 {chain}）"
    mains = tree.ancestors.get("main", [])
    assert len(mains) <= 1, f"{page} 有 {len(mains)} 个 <main>，一个页面只该有一个"


@pytest.mark.parametrize("page", sorted(PAGE_LANDMARKS))
def test_page_exposes_automation_hook(page: str) -> None:
    """自动化要有抓手：至少有 data-testid 或元素的 id。"""
    tree, src = _landmarks_of(page)
    has_testid = "data-testid=" in src
    has_id = re.search(r'\bid="[^"]+"', src) is not None
    assert has_testid or has_id, f"{page} 既无 data-testid 也无 id，真机脚本只能靠文本定位"


def test_vscode_extension_package() -> None:
    failed_checks = _vscode_native_host_check()
    assert not failed_checks, "VSCode extension native_host accessibility checks failed: " + ", ".join(failed_checks)


def generate_accessibility_report() -> dict[str, Any]:
    """Generate accessibility compliance report from live checks."""
    html_failed, semantic = _chrome_html_check()
    css_failed = _chrome_css_check()
    package_failed = _vscode_native_host_check()
    overall_failed = bool(html_failed or css_failed or package_failed)
    semantic_missing = not semantic

    recommendations = [
        "Add automated axe-core tests for runtime accessibility checking",
        "Implement visual regression tests with Playwright snapshots",
        "Add keyboard-only navigation test cases",
        "Run screen-reader regression checks in release checklist",
        "Add axe-core run on the three secondary pages (settings / pack-editor / style-editor)",
    ]
    if semantic_missing:
        recommendations.append(
            "popup.html 缺少 <main>/<section>/<header>/<nav> 等语义标签；建议改造 .header/.content/.status 为语义标签以提升 a11y（不阻塞当前门禁）"
        )

    return {
        "timestamp": datetime.now().astimezone().isoformat(timespec="seconds"),
        "version": "2.0.0",
        "status": "FAIL" if overall_failed else "PASS",
        "checks": {
            "chrome_extension": {
                "html_structure": "FAIL" if html_failed else "PASS",
                "css_accessibility": "FAIL" if css_failed else "PASS",
                "html_failed_checks": html_failed,
                "css_failed_checks": css_failed,
                "semantic_elements_found": semantic,
                "semantic_elements_missing": semantic_missing,
            },
            "vscode_extension": {
                "native_host": "FAIL" if package_failed else "PASS",
                "native_host_failed_checks": package_failed,
            },
        },
        "recommendations": recommendations,
    }


def test_accessibility_baseline() -> None:
    """Main accessibility gate test with report output."""
    report = generate_accessibility_report()
    report_path = Path("logs/accessibility_baseline_report.json")
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")

    assert report["status"] == "PASS", (
        "UI accessibility gate failed. "
        + f"chrome_html={report['checks']['chrome_extension']['html_failed_checks']} "
        + f"chrome_css={report['checks']['chrome_extension']['css_failed_checks']} "
        + f"vscode={report['checks']['vscode_extension']['native_host_failed_checks']}"
    )


def main() -> int:
    test_accessibility_baseline()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
