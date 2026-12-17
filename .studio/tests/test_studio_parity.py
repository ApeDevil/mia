# SPDX-License-Identifier: GPL-3.0-or-later
"""Studio without secondary views (issue 156, piece P13 of the Unified Studio program).

The Editor, Keyboard, Mixer and Review views are retired: their addresses and links arrive at the place in the
Arrangement that took their workflow over. tests/browser/verify-studio-parity.cjs checks this in the running Studio
at the program's window sizes; these tests pin the contract on the source.
"""
import re

from tools import studio

UI = studio.STUDIO / "mia-ui"


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def between(text, start, end):
    return text[text.index(start):text.index(end, text.index(start))]


def test_studio_has_no_row_of_views():
    app = code("app.js")
    frame = between(app, "function studioFrame(", "function fullMixer(")
    assert "viewTabs(" not in frame and "Studio views" not in app
    for name in UI.glob("*.js"):
        assert not re.search(r"['\"]studio-mode['\"]|data-action=studio-mode", name.read_text()), name.name
    assert "STUDIO_VIEWS" not in code("studio-model.js") and "state.mode" not in app


def test_every_retired_view_arrives_at_its_place_in_the_arrangement():
    model = code("studio-model.js")
    assert "RETIRED_VIEWS = Object.freeze({Editor: 'editor', Keyboard: 'keyboard', Mixer: 'mixer', Review: 'review'})" in model
    app = code("app.js")
    route = between(app, "function readRoute(){", "function navigate(")
    assert "if(args.has('view')&&args.get('view')!=='Arrangement')history.replaceState(" in route and "arrive(studio.arrival)" in route
    arrive = between(app, "async function arrive(arrival){", "function toolChanged(){")
    for arrival, place in (("keyboard", "fullKeyboard()"), ("mixer", "togglePanel('mixer')"),
                           ("review", "showStudioInspector('review')")):
        assert f"arrival==='{arrival}'" in arrive and place in arrive
    assert "if(arrival!=='editor')return;" in arrive and "togglePanel('resources')" in arrive and "actions['open-detail']()" in arrive
    assert "'studio-open':arrival=>navigate('Studio').then(()=>arrive(arrival))" in app
    assert "'studio-open','review'" in app and "'studio-open','review'" in code("workspace.js")


def test_the_editor_view_work_has_a_home_in_the_detail_editor():
    app = code("app.js")
    content = between(app, "function detailContent(detail){", "function studioFrame(")
    for part in ("composition.editor(detail)", "studioInstruments(detail)", "vocalWorkbench(detail,state.vocalVoices,composition.selection)"):
        assert part in content
    assert app.count("detailContent(") == 3
    assert "'open-vocal-editor':()=>openDetail('.vocal-authoring')" in app
    assert "openDetail('.graph-instruments')" in between(app, "'manage-instrument':", "'graph-library':")
    assert "data-action=\"open-instruments\"" in code("keyboard-panel.js")


def test_the_keyboard_profile_moves_to_the_inspector():
    panel = code("keyboard-panel.js")
    assert "async mount(element, next, {dock = false} = {})" in panel
    assert "inspect," in panel and "resizeHandle" not in panel
    app = code("app.js")
    inspector = between(app, "function studioInspector(detail){", "let inspectorShows=")
    assert "['keyboard','Keyboard','lynx']" in inspector and 'id="keyboard-inspector"' in inspector
    assert "keyboardPanel.inspect(keyboard)" in app
    assert "revealInspector:()=>showStudioInspector('keyboard',{focus:false})" in app
    assert "export const INSPECTOR_VIEWS = ['selection', 'review', 'keyboard'];" in code("review-model.js")
    full = between(app, "async function fullKeyboard(){", "async function openDetail(")
    assert "focusTool('keyboard',true)" in full and "showStudioInspector('keyboard'" in full


def test_review_keeps_every_delivery_measurement():
    workspace = code("workspace.js")
    assert "reviewMarkup" not in workspace
    facts = between(workspace, "const facts=`", "const play=")
    for value in ("integrated_lufs", "true_peak_dbtp", "loudness_range_lu", "peak_to_loudness_ratio_db", "correlation"):
        assert value in facts


def test_docs_explain_the_new_places():
    catalog = code("docs-catalog.js")
    for entry in ("'keyboard.profile':", "'dock.full-keyboard':", "['#keyboard-inspector', 'keyboard.profile']",
                  "['.facts .measured', 'review.measurements']"):
        assert entry in catalog
    assert "Editor, Mixer and Review views" not in catalog
    architecture = (studio.STUDIO / "docs" / "architecture" / "creative-workspace.md").read_text()
    assert "## Retired Studio views" in architecture and "verify-studio-parity.cjs" in architecture
    assert "until P13" not in architecture
