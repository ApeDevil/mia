# SPDX-License-Identifier: GPL-3.0-or-later
"""Track mixing in the headers and the full Mixer in the Arrangement (issue 154).

What a header control may do is a pure browser module checked by tests/browser/verify-mixing-model.mjs; the running
Studio with a rendered synthetic song at several window sizes by tests/browser/verify-track-mixing.cjs. These tests pin
the contract on the source: temporary monitoring never reaches Core, arming never records, the Mixer opens in the
Arrangement and the header controls are documented.
"""
import re

from tools import mia_http, studio

UI = studio.STUDIO / "mia-ui"


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def between(source, start, end):
    return source[source.index(start):source.index(end, source.index(start))]


def test_the_model_is_served_and_pure():
    assert mia_http.STATIC["/mixing-model.js"] == "mixing-model.js"
    model = code("mixing-model.js")
    assert "import " not in model
    assert not re.search(r"\bop\(|fetch\(|localStorage|document\.|window\.", model)


def test_every_header_carries_mute_solo_arm_and_a_level():
    header = code("track-header.js")
    for marker in ('data-action="track-monitor"', 'data-action="track-arm"', 'data-track-level=', "['mute', 'M', 'Mute'], ['solo', 'S', 'Solo']"):
        assert marker in header
    assert header.count('aria-disabled="true"') == 2
    assert not re.search(r"\bop\(|fetch\(|localStorage", header)


def test_header_monitoring_and_arming_write_nothing():
    app = code("app.js")
    for start, end in (("'track-monitor':async", "'track-arm':async"), ("'track-arm':async", "'mixer-monitor':async"),
                       ("function paintTrackControls(){", "function setMonitor("), ("function setMonitor(", "function updateMonitorMeters(")):
        body = between(app, start, end)
        assert not re.search(r"\bop\(|runCommand\(|composition\.command\(", body), start
    arm = between(app, "'track-arm':async", "'mixer-monitor':async")
    assert "dock.begin({tool,beat:dock.anchor,target:targets[tool]})" in arm and "startCapture" not in arm
    assert "deck?.controls(id,{[control]:value})" in between(app, "function setMonitor(", "function updateMonitorMeters(")


def test_the_mixer_opens_in_the_arrangement_and_shares_the_space_under_the_song():
    app = code("app.js")
    frame = between(app, "function studioFrame(", "function rememberStudioScroll(")
    row = between(app, "function toolRowMarkup(){", "function paintToolRow(){")
    assert 'id="${tab.id}-toggle" data-action="panel" data-value="${tab.id}"${tab.id===\'mixer\'?\' data-shortcut="mixer.toggle"\':\'\'}' in row
    assert "panels.mixer&&production?mixerPanel(detail,production):''" in frame
    assert "${toolRowMarkup()}" in frame and "data-action=\"mixer-expand\"" in frame
    assert "mixer: 'mixer'" in code("studio-model.js")
    toggle = between(app, "function togglePanel(key) {", "function studioCentre(){")
    assert "for(const other of PANEL_TABS)if(other!==key&&panels[other])" in toggle and "toolShown?dock.close():renderWorkspace('Studio')" in toggle
    assert "if(panels.mixer)togglePanel('mixer');" in app
    assert "'mixer-open'" in code("composition.js") and "studio-mode" not in code("composition.js")
    assert "action('mixer.toggle', 'Mixer', 'mixer', 'studio', ['X']" in code("actions.js")


def test_the_mixer_panel_repaints_in_place():
    app = code("app.js")
    refresh = between(app, "const refreshStudio=kind=>{", "function repaintMixer(){")
    assert "kind==='production'&&$('mixer-dock')" in refresh


def test_docs_explain_the_header_controls_and_the_mixer():
    catalog = code("docs-catalog.js")
    for entry in ("'studio.track-monitor':", "'studio.track-arm':", "'studio.track-level':", "'studio.mixer':"):
        assert entry in catalog
    architecture = (studio.STUDIO / "docs" / "architecture" / "creative-workspace.md").read_text()
    assert "## Track mixing and the Mixer" in architecture and "| X | Open or close the Mixer" in architecture


def test_the_checks_exist():
    for name in ("verify-mixing-model.mjs", "verify-track-mixing.cjs"):
        assert (studio.STUDIO / "tests" / "browser" / name).is_file()
