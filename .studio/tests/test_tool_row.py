# SPDX-License-Identifier: GPL-3.0-or-later
"""The Studio Tools row above the bottom panel (issue 209).

The tabs and the shown, held and maximized tab are a pure browser module checked by tests/browser/verify-tool-row.mjs;
the running Studio by tests/browser/verify-tool-row.cjs. These tests pin the contract on the source: one row between
the Timeline and the bottom panel, the header keeps no tool switch, existing entry points keep their ids and actions,
Sample Lab opens in Studio with the same module as in Lab, and nothing reaches Core.
"""
import re
import shutil
import subprocess

import pytest

from tools import studio

UI = studio.STUDIO / "mia-ui"
BROWSER = studio.STUDIO / "tests" / "browser"


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def between(text, start, end):
    return text[text.index(start):text.index(end, text.index(start))]


def test_the_row_sits_between_the_timeline_and_the_bottom_panel():
    frame = between(code("app.js"), "function studioFrame(", "function fullMixer(")
    order = ["${composition.arrange(detail)}", 'id="tool-row"', 'id="detail-dock"', "mixerPanel(detail,production)", 'id="sample-dock"', "creative-dock-slot"]
    places = [frame.index(marker) for marker in order]
    assert places == sorted(places)
    header = between(frame, "const heading=", "return heading+")
    assert "creative-dock" not in header and "editor-toggle" not in header and "mixer-toggle" not in header
    assert "resources-toggle" in header and "review-toggle" in header and "projectSelect(" in header


def test_the_tabs_keep_the_existing_entry_points():
    model = code("studio-model.js")
    assert re.findall(r"id: '(\w+)', label: '([^']+)'", model) == [
        ("keyboard", "LYNXtone"), ("microphone", "Voice"), ("beats", "Beat Maker"),
        ("editor", "Clip Editor"), ("sample", "Sample Lab"), ("mixer", "Mixer")]
    row = between(code("app.js"), "function toolRowMarkup(){", "function paintToolRow(){")
    assert 'data-action="creative-dock" data-value="${tab.id}" data-shortcut="tool.${tab.id}"' in row
    assert 'id="${tab.id}-toggle" data-action="panel" data-value="${tab.id}"' in row
    assert 'data-area="${tab.area}"' in row and "tabAttributes(tabState(tab,now))" in row
    assert "'aria-expanded':String(open)" in code("app.js")
    assert '<span class="toolbar-divider" aria-hidden="true"></span>' in row


def test_tabs_open_collapse_maximize_and_escape():
    app = code("app.js")
    tab = between(app, "function toolTab(id,event){", "async function openToolTab(id){")
    assert "if(event?.detail>=2)return toggleMaximized(id);" in tab and "setTimeout(" in tab and "DOUBLE_CLICK_MS" in tab and "if(event?.detail!==1)return act();" in tab
    maximize = between(app, "async function toggleMaximized(id){", "function shownPanelOf(target){")
    assert "focusTool(id,layout.focused!==id)" in maximize and "actions['mixer-expand']()" in maximize
    assert "remember('panel-maximized',panels.maximized)" in maximize
    assert "event.key==='Enter'&&event.shiftKey" in app
    assert "if(event.key!=='Escape'||event.shiftKey)return;" in app and "event.defaultPrevented" in between(app, "function shownPanelOf(target){", "let sampleOwnsInspector")


def test_sample_lab_in_studio_is_the_lab_module_and_owns_the_inspector_while_open():
    app = code("app.js")
    mount = between(app, "async function mountStudioSampleLab(){", "document.addEventListener('change',event=>{\n  if(!event.target.matches?.('#sample-dock")
    assert "await mountSampleLab(host,{" in mount and "sampleOwnsInspector=sampleClaims" in mount and "op(" not in mount
    assert "if(sampleOwnsInspector&&panels.sample&&$('sample-dock'))return;" in between(app, "function paintStudioInspector(detail){", "async function showStudioInspector(")
    assert "async function showStudioInspector(name,{focus=true}={}){\n  releaseSampleLab();" in app
    assert "sample: Object.freeze({min: 200, max: 900, default: 380})" in code("studio-layout.js")
    assert "sample: ['horizontal', 'Sample Lab height', 'sample-dock']" in code("ui.js")


def test_the_row_survives_focus_and_takes_its_panel_tone():
    css = (UI / "style.css").read_text()
    assert ":not(.creative-dock):not(.song-transport):not(.tool-row) { display:none }" in css
    assert ".tool-tab[aria-expanded=true] {" in css and "background:var(--area-base)" in css.split(".tool-tab[aria-expanded=true] {", 1)[1].split("}", 1)[0]
    tokens = (UI / "tokens.css").read_text()
    assert tokens.count("--area-sample:") == 2 and "[data-area=sample] { --area-base:var(--area-sample); }" in tokens


def test_docs_explain_the_row():
    catalog = code("docs-catalog.js")
    assert "'studio.tools': {title: 'Tools'" in catalog and "['#tool-row', 'studio.tools']" in catalog
    assert "['#sample-toggle, #sample-dock', 'studio.sample-lab']" in catalog
    architecture = (studio.STUDIO / "docs" / "architecture" / "creative-workspace.md").read_text()
    assert "## Tools row" in architecture and "verify-tool-row.cjs" in architecture


def test_the_checks_exist():
    for name in ("verify-tool-row.mjs", "verify-tool-row.cjs"):
        assert (BROWSER / name).is_file()


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_the_model_check_passes():
    result = subprocess.run(["node", str(BROWSER / "verify-tool-row.mjs")], capture_output=True, text=True, timeout=60)
    assert result.returncode == 0, result.stdout + result.stderr
