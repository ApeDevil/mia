# SPDX-License-Identifier: GPL-3.0-or-later
"""The Beat Maker (issues 134 and 135): a circular rhythm editor, loop audition and its rhythm in the arrangement.

The rhythm is page-local until Add or Update, which write it only through revision-checked operations (the beat's
kit Instrument, `graph_kit_create`, then one composition_apply; a rhythm placed before kits keeps its graph sample
Instrument per sound);
the loop plays on the page's one AudioContext as a deck of the shared transport, alone or over the current render.
Its model is checked without a browser by tests/browser/verify-beat-maker-model.mjs and its behaviour by
tests/browser/verify-beat-maker.cjs and tests/browser/verify-beat-maker-arrangement.cjs."""
import re

from tools import mia_http, studio

UI = studio.STUDIO / "mia-ui"
MODULES = ("beat-maker.js", "beat-maker-model.js", "beat-maker-audio.js")


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def test_the_modules_are_served():
    for name in MODULES:
        assert mia_http.STATIC[f"/{name}"] == name


def test_the_model_is_pure_and_bounded():
    model = code("beat-maker-model.js")
    assert re.findall(r"^\s*import\b.*from '(.*)';", model, re.M) == ["./beat-shape.js"]
    model += code("beat-shape.js")
    assert not re.search(r"^\s*import\b", code("beat-shape.js"), re.M)
    assert not re.search(r"\b(fetch|document|window\.|AudioContext|setInterval|requestAnimationFrame)", model)
    for bound in ("rings: 4", "maxSteps: 24", "maxBars: 4", "window: 512"):
        assert bound in model


def test_the_beat_maker_writes_only_through_existing_revision_checked_operations():
    editor = code("beat-maker.js")
    assert set(re.findall(r"op\('([a-z_]+)'", editor)) == {
        "library", "sound", "graph_sound_preview",
        "composition_inspect", "graph_instrument_create", "graph_kit_create", "composition_apply", "composition_undo",
        "presentation_inspect", "presentation_edit"}
    # Every write carries the exact revision it was prepared against.
    for call in ("op('graph_instrument_create', {project_id: current.project.id, revision: current.revision",
                 "op('graph_kit_create', {project_id: current.project.id, revision: current.revision, members",
                 "op('composition_apply', {project_id: project, revision: current.revision, steps: plan.steps})",
                 "op('composition_undo', {project_id: added.project, revision: added.revision})",
                 "op('presentation_edit', {project_id: project, revision: state.revision, tracks})"):
        assert call in editor
    sources = "".join(code(name) for name in MODULES)
    # Rendering stays the app's own action (a button with data-action="render-project"); nothing here starts one.
    assert not re.search(r"op\('render|XMLHttpRequest|WebSocket|sendBeacon|EventSource|localStorage", sources)
    assert len(re.findall(r"\bfetch\(", sources)) == 0
    assert "fetchDecoded('/audio?' + new URLSearchParams(preview.audio || {preview: preview.key}), {sha256: preview.sha256" in editor
    # The song under the loop is the live song: the loop is one of its layers, so no render is fetched.
    assert "live.addLayer(layer)" in editor and "current_candidate" not in editor


def test_the_rhythm_becomes_trigger_patterns_on_percussion_tracks():
    model = code("beat-maker-model.js")
    for action in ("'instrument_track_create'", "'instrument_track_assign'", "'track_context_set'", "'pattern_create'", "'clip_place'", "'section_append'",
                   "'pattern_derive'", "'clip_update'", "'clip_update_many'"):
        assert action in model
    assert "kind: 'trigger'" in model
    assert "roles: ['percussion'], pitchedness: 'unpitched'" in model
    assert "sample_pitch: {mode: 'native'}" in code("beat-maker.js")


def test_the_loop_uses_the_page_clock_and_the_shared_transport():
    sources = "".join(code(name) for name in MODULES)
    assert "AudioContext(" not in sources
    assert "createBeatPlayer({context: pageContext" in code("beat-maker.js")
    assert "transport.loadDeck(player.deck" in code("beat-maker.js")
    audio = code("beat-maker-audio.js")
    assert "requestAnimationFrame" not in audio and "scheduleWindow(" in audio


def test_the_dock_and_the_arrangement_choice_offer_the_beat_maker():
    dock = code("creative-dock.js")
    assert "['beats', 'Beat Maker', 'beats']" in dock
    assert "createBeatMaker({op, transport, live, anchor: () => anchor(), refresh:" in dock
    assert dock.count("beats.unmount()") >= 3
    assert "beatsBlock(" in dock
    create = code("arrangement-create.js")
    assert "id: 'beats', label: 'Beat Maker'" in create


def test_the_beat_maker_is_documented_for_docs_mode():
    catalog = (UI / "docs-catalog.js").read_text()
    for entry in ("'dock.beats'", "'beats.circle'", "'beats.stroke'", "'beats.rings'", "'beats.play'", "'beats.bars'", "'beats.presets'",
                  "'beats.song'", "'beats.add'", "'beats.edit'"):
        assert entry in catalog
    editor = (UI / "beat-maker.js").read_text()
    assert "Shift: Hold" not in editor and "Left and Right move along a Ring" not in editor
    for name in ("verify-beat-maker-model.mjs", "verify-beat-maker.cjs", "verify-beat-maker-arrangement.cjs"):
        assert (studio.STUDIO / "tests" / "browser" / name).is_file()


def test_add_extends_the_song_in_the_same_revision_and_waits_for_placeable_sounds():
    """Issue 172: no Extend choice; the plan always may append the Section, the panel previews the new end, and a Ring
    on the click or an audition-only sound blocks Add with an offer instead of failing after the click."""
    editor = code("beat-maker.js")
    assert "beat-extend" not in editor and "extend = false" not in editor
    assert "arrangement: current.project.beats, repeats, extend: true, songEnd: songEndOf(current.project), targets:" in editor
    assert "placementReach({beats: c.beats, anchor: start, arrangement: detail.project.beats" in editor
    for marker in ("data-beat-reach", "data-beat-state", "data-beat-missing", "data-beat-blocked", "data-beat=\"use-sound\"", "data-beat=\"choose-sound\""):
        assert marker in editor
    assert "busy || !rings.length || blocked ? 'disabled' : ''" in editor
    model = code("beat-maker-model.js")
    assert "export function placementReach(" in model and "export function suggestSound(" in model
    catalog = (UI / "docs-catalog.js").read_text()
    assert "[name=beat-extend]" not in catalog and "[data-beat-reach]" in catalog
    assert (studio.STUDIO / "tests" / "browser" / "verify-beat-placement.cjs").is_file()
