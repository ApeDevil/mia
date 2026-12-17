# SPDX-License-Identifier: GPL-3.0-or-later
"""Review in the Arrangement (issue 155).

The render state, the transport's offer and the render level are a pure browser module checked by
tests/browser/verify-review-model.mjs; the running Studio with a rendered synthetic song at several window sizes by
tests/browser/verify-review-integration.cjs. These tests pin the contract on the source: rendering sits in the project
controls, the transport plays the render, the level is drawn only for verified timing, Review moves to the inspector
without losing a P0 section; the Review view was retired in P13 (issue 156).
"""
import re

from tools import mia_http, studio

UI = studio.STUDIO / "mia-ui"


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def between(source, start, end):
    return source[source.index(start):source.index(end, source.index(start))]


def test_the_model_is_served_and_pure():
    assert mia_http.STATIC["/review-model.js"] == "review-model.js"
    model = code("review-model.js")
    assert "import " not in model
    assert not re.search(r"\bop\(|fetch\(|localStorage|document\.|window\.", model)


def test_rendering_sits_in_the_project_controls():
    toolbar = between(code("composition.js"), "function toolbar(detail) {", "function sectionMenu(detail) {")
    assert 'id=\\"render-control\\"' in toolbar or 'id="render-control"' in toolbar
    assert "renderControl?.(detail)" in toolbar
    app = code("app.js")
    context = between(app, "function contextBar(){", "function renderControl(detail){")
    assert "renderBadge" not in app and "paintRenderControl();" in context
    assert "renderState(detail,state.jobs||[])" in between(app, "function renderControl(detail){", "function paintRenderControl(){")


def test_the_transport_offers_the_render_and_writes_nothing():
    transport = code("transport.js")
    assert "function offer(entry,start)" in transport and "cued.start();" in transport
    app = code("app.js")
    offer = between(app, "function offerRender(){", "const levels=new Map();")
    assert "transportCue(state.detail)" in offer and "cueRender(0)" in offer
    assert not re.search(r"\bop\(", offer)
    frame = between(app, "function studioFrame(", "function fullMixer(")
    assert "render-media" not in frame


def test_the_level_is_drawn_only_for_verified_timing_and_writes_nothing():
    app = code("app.js")
    level = between(app, "function renderLevelRow(detail){", "function jobRows(")
    assert "playhead.timing(detail,cue.source)" in level and "levelRow({cue,alignment" in level
    assert "decoded?.release()" in level and not re.search(r"\bop\(", level)
    assert "timing(current, source)" in code("playhead.js")
    assert "understanding?.overlay?renderLevel?.(detail)" in code("composition.js")


def test_review_moves_to_the_inspector_with_every_p0_section():
    inspector = between(code("workspace.js"), "export function reviewInspector(", "export const projectSelect")
    for key in ("'render'", "'renders'", "'activity'", "'performances'", "'analysis'", "'sessions'"):
        assert f"section({key}," in inspector
    for action in ("render-media", "ab-pick", "run-monitor", "draw-charts", "choose-take", "unchoose-take", "retained-play", "take-details"):
        assert action in code("workspace.js")
    assert "abMarkup(ab)" in inspector and 'id="jobs"' in inspector
    app = code("app.js")
    assert "understanding.realization(detail)+understanding.evidencePanel(detail)" in between(app, "function studioInspector(detail){", "let inspectorShows=")
    assert "reviewMarkup" not in app and "reviewMarkup" not in code("workspace.js")
    assert "if(arrival==='review')return showStudioInspector('review');" in app
    assert "action('review.toggle', 'Review', 'review', 'studio', ['V']" in code("actions.js")


def test_docs_explain_review_in_the_arrangement():
    catalog = code("docs-catalog.js")
    for entry in ("'studio.review':", "'studio.inspector-view':", "'studio.render-level':", "'studio.render-state':"):
        assert entry in catalog
    architecture = (studio.STUDIO / "docs" / "architecture" / "creative-workspace.md").read_text()
    assert "## Review in the Arrangement" in architecture and "| V | Show Review in the inspector" in architecture


def test_the_checks_exist():
    for name in ("verify-review-model.mjs", "verify-review-integration.cjs"):
        assert (studio.STUDIO / "tests" / "browser" / name).is_file()
