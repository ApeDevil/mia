# SPDX-License-Identifier: GPL-3.0-or-later
"""Responsive and resizable Studio panels (issue 148).

The proportions are a pure browser module checked by tests/browser/verify-studio-layout.mjs; the running Studio at
several window sizes by tests/browser/verify-studio-layout.cjs. These tests pin the contract on the source: one module
owns the proportions, every separator is a keyboard-operable window splitter, proportions are browser preferences and
nothing reaches Core.
"""
import re

from tools import mia_http, studio

UI = studio.STUDIO / "mia-ui"


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def test_the_layout_is_served_and_pure():
    assert mia_http.STATIC["/studio-layout.js"] == "studio-layout.js"
    layout = code("studio-layout.js")
    assert "import " not in layout
    assert not re.search(r"\bop\(|fetch\(|localStorage|sessionStorage|document\.|window\.", layout)


def test_the_tool_shares_follow_the_brief():
    layout = code("studio-layout.js")
    assert "TOOL_SHARES = Object.freeze({keyboard: 0.35, microphone: 0.5, beats: 0.4, bass: 0.4})" in layout


def test_every_separator_comes_from_one_helper():
    for name in ("app.js", "sample-lab.js", "creative-dock.js"):
        assert 'class="resize-handle"' not in code(name), name
    for name in ("app.js", "sample-lab.js"):
        assert "resizeHandle(" in code(name), name
    assert "resizeHandle(" not in code("creative-dock.js")
    assert "return (shown?resizeHandle(TAB_SEPARATOR[shown]):'')+tabs;" in code("app.js")
    helper = code("ui.js")
    assert 'role="separator" tabindex="0"' in helper and "aria-orientation" in helper and "aria-controls" in helper


def test_proportions_are_browser_preferences_only():
    app = code("app.js")
    assert "remember('studio-layout',layout)" in app
    assert "creative-dock-height" not in app and "DOCK_LIMITS" not in app
    assert "DOCK_LIMITS" not in code("creative-dock.js")
    layout_code = app[app.index("function fitStudioTool(){"):app.index("new ResizeObserver(")]
    assert not re.search(r"\bop\(|runCommand\(", layout_code)


def test_focus_has_an_action_and_docs():
    assert "action('tool.focus', 'Focus the tool', 'focus', 'studio', ['Shift+F']" in code("actions.js")
    dock = code("creative-dock.js")
    assert 'data-dock="focus" data-shortcut="tool.focus"' in dock and 'data-dock="reset-size"' in dock
    catalog = (UI / "docs-catalog.js").read_text()
    assert "'dock.layout'" in catalog and "'[data-dock=focus], [data-dock=reset-size], [data-resize]', 'dock.layout'" in catalog
    architecture = (studio.STUDIO / "docs" / "architecture" / "creative-workspace.md").read_text()
    assert "## Panels and proportions" in architecture and "| Shift+F |" in architecture


def test_the_checks_exist():
    for name in ("verify-studio-layout.mjs", "verify-studio-layout.cjs"):
        assert (studio.STUDIO / "tests" / "browser" / name).is_file()
