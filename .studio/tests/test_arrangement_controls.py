# SPDX-License-Identifier: GPL-3.0-or-later
"""Arrangement controls and track headers (issue 149).

The running Studio is checked at several window sizes by tests/browser/verify-arrangement-controls.cjs. These tests pin
the contract on the source: one grouped toolbar row, one entry per tool, quiet informational status, and a Track header
whose mix access edits through the existing revision-checked Track mix form.
"""
import re

from tools import mia_http, studio

UI = studio.STUDIO / "mia-ui"


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def test_the_toolbar_is_one_row_of_four_named_groups():
    composition = code("composition.js")
    toolbar = composition[composition.index("function toolbar(detail) {"):composition.index("function sectionMenu(detail) {")]
    order = [toolbar.index(f"group('{name}'") for name in ("Transport", "View", "Editing", "Project")]
    assert order == sorted(order)
    assert 'role="group"' in toolbar and 'role="toolbar"' in toolbar
    assert "sectionMenu(detail)" in toolbar
    assert "function progress(" not in composition and "composition.progress(" not in code("app.js")


def test_project_selectors_bring_no_divider_of_their_own():
    for name in ("performance-ui.js", "production-ui.js"):
        source = code(name)
        body = source[source.index("function toolbar(detail) {"):]
        assert not body.split("return `", 1)[1].startswith('<span class="toolbar-divider">'), name


def test_each_tool_has_one_name_and_one_switch():
    dock = code("creative-dock.js")
    assert "[['keyboard', 'LYNXtone', 'lynx'], ['microphone', 'Voice', 'microphone'], ['beats', 'Beat Maker', 'beats'], ['bass', 'Bass', 'waves']]" in dock
    actions = code("actions.js")
    assert "action('tool.keyboard', 'LYNXtone'" in actions and "action('tool.microphone', 'Voice'" in actions
    assert code("app.js").count("TOOL_TABS.map(") == 1
    assert "dock-action" in code("app.js") and "actions: () =>" not in dock


def test_informational_status_is_quiet_and_warnings_stay_words():
    playhead = code("playhead.js")
    assert "node.toggleAttribute('data-quiet', tone !== 'warning')" in playhead
    css = (UI / "style.css").read_text()
    assert ".playhead-status[data-quiet]" in css and "font-size:0" in css


def test_the_track_header_is_served_and_carries_mix_and_level():
    assert mia_http.STATIC["/track-header.js"] == "track-header.js"
    header = code("track-header.js")
    assert not re.search(r"\bop\(|fetch\(|localStorage", header)
    for marker in ('class="track-head"', 'class="track-mix" data-action="track-mix"', 'class="track-level" data-track-level=', 'aria-label="Mix of '):
        assert marker in header
    assert "trackHeaderMarkup(" in code("composition.js")


def test_mix_access_reuses_the_revision_checked_track_mix():
    composition = code("composition.js")
    mix = composition[composition.index("function trackMix("):composition.index("function inspector(detail) {")]
    assert "mixForm(track,group?.bus)" in mix and "selected_production" in mix and "'mixer-open'" in mix
    assert "export function mixForm(" in code("workspace.js")
    app = code("app.js")
    action = app[app.index("'track-mix':async id=>{"):app.index("'arrangement-create':")]
    assert "command:'track'" in action and "togglePanel('inspector')" in action
    assert not re.search(r"\bop\(", action)
    assert "op('track_mix_edit',{project_id:state.project,revision:state.detail.revision" in app


def test_docs_explain_the_new_controls():
    catalog = code("docs-catalog.js")
    for entry in ("'studio.arrangement-tools':", "'studio.track-mix':"):
        assert entry in catalog
    assert "['.track-mix, #track-mix', 'studio.track-mix']" in catalog
    assert "['.toolbar-group', 'studio.arrangement-tools']" in catalog
