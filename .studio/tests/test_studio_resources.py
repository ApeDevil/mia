# SPDX-License-Identifier: GPL-3.0-or-later
"""Studio Resources on the left and Review in the Inspector (issue 210).

What Resources lists, which Tracks accept a drop and the edit a drop sends are a pure browser module checked by
tests/browser/verify-studio-resources.mjs; the running Studio by tests/browser/verify-studio-resources.cjs. These
tests pin the contract on the source: Resources is the left side area of Studio, every placement is one
exact-revision Core operation that a test can name, the redundant tool buttons are gone, and Selection and Review
stay together in the Inspector, also beside Sample Lab.
"""
import re
from tools import mia_http, studio

UI = studio.STUDIO / "mia-ui"


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def between(text, start, end):
    return text[text.index(start):text.index(end, text.index(start))]


def test_resources_are_the_left_side_area_of_studio():
    frame = between(code("app.js"), "function studioFrame(", "function fullMixer(")
    assert frame.index('id="resource-panel"') < frame.index('class="studio-center"')
    panel = between(frame, 'id="resource-panel"', "</aside>")
    assert '<div id="resource-content">${resourceContent(detail)}</div>' in panel
    for gone in ("'Open Library'", "'Open voices'", "'Vocal authoring'"):
        assert gone not in panel
    assert "voices:()=>{state.kind='voice'" not in code("app.js")
    assert mia_http.STATIC["/studio-resources.js"] == "studio-resources.js"


def test_every_placement_is_one_named_core_operation_at_the_current_revision():
    model = code("studio-resources.js")
    assert set(re.findall(r"operation: '(\w+)'", model)) == {
        "instrument_track_create", "instrument_track_assign", "clip_place", "composition_apply"}
    assert "action: 'audio_clip_add'" in model and "action: 'section_append'" in model
    assert not re.search(r"\b(fetch|op)\(", model)
    place = between(code("app.js"), "async function placeResource(", "function detailContent(")
    assert "if(!detail||detail.protected)return;" in place and "if(plan.refused)throw new Error(plan.refused);" in place
    assert "op(plan.operation,{project_id:detail.project.id,revision:detail.revision,...plan.args})" in place


def test_drags_share_the_musical_drag_layer_and_mark_their_destinations():
    gestures = code("studio-gestures.js")
    assert "'#resource-panel [data-resource][data-draggable]'" in gestures
    assert "acceptsDrop(drag.kind" in gestures and "lane.dataset.drop=" in gestures
    assert "if(type==='resource')return placeResource(drag.kind,drag.resource,change);" in gestures
    drag = code("musical-edit.js")
    assert "started=()=>{}, ended=()=>{}, missed=()=>{}" in drag and "if(!proposal){missed(current,event);return;}" in drag


def test_selection_and_review_stay_together_in_the_inspector():
    app = code("app.js")
    inspector = between(app, "function studioInspector(detail){", "let inspectorShows=")
    assert "[['selection','Selection','inspect'],['review','Review','review']" in inspector
    mount = between(app, "async function mountStudioSampleLab(){", "document.addEventListener('change',event=>{")
    assert "[['selection','Selection','inspect'],['review','Review','review'],['sample','Sample Lab','audio']],'sample','inspector-view'" in mount
    assert "'inspector-view':value=>value==='sample'?undefined:showStudioInspector(value)," in app
    assert "${resizeHandle('inspector')}${inspectorViews()}" in code("sample-lab.js")
    header = between(between(app, "function studioFrame(", "function fullMixer("), "const heading=", "return heading+")
    assert 'id="resources-toggle"' in header and 'id="review-toggle"' in header
