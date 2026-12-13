# SPDX-License-Identifier: GPL-3.0-or-later
"""Musical keyboard controller (#37): the Core boundary the browser uses, on synthetic material.

Playing, auditioning and capturing run in the browser (mia-ui/keyboard-*.js, qualified by
tests/browser/verify-keyboard-model.mjs and verify-keyboard.cjs) and make no request. What reaches the Core is
ordinary: the scale collection read through `knowledge_scales`, positions converted through the Composition's TimeMap
(time_convert, optional time_snap) at an exact revision, and one composition_apply of existing actions. These tests
pin that boundary: scales come from the knowledge collection, a polyphonic capture (chords, overlaps, rests) is one
revision and one undo step, a stale revision writes nothing, and the controller modules stay local."""
import json
import re

import pytest

from tools import mia_http, paths, studio
from tools.mia_core import dispatch
from tools.music_theory import knowledge

from native_fixtures import g1_lead

PROJECT = "KEYS-SYNTH"
# A captured idea as the recorder reports it: seconds after the start of the capture. A C major chord (performed
# within 3 ms) lengthened by sustain, a rest, then a melody that overlaps the chord's tail.
NOTES = [{"onset": 0.100, "offset": 1.200, "key": 60, "velocity": 80}, {"onset": 0.101, "offset": 1.200, "key": 64, "velocity": 80},
         {"onset": 0.103, "offset": 1.200, "key": 67, "velocity": 80}, {"onset": 1.000, "offset": 1.300, "key": 72, "velocity": 96},
         {"onset": 1.600, "offset": 1.900, "key": 74, "velocity": 96}]


@pytest.fixture
def draft(tmp_path, monkeypatch):
    (tmp_path / ".studio").symlink_to(studio.STUDIO, target_is_directory=True)
    monkeypatch.setattr(paths, "WORKSPACE", tmp_path)
    monkeypatch.setattr(paths, "STUDIO", tmp_path / "isolated-cache")
    monkeypatch.setattr(paths, "CACHE", (tmp_path / "isolated-cache") / ".cache")
    monkeypatch.setattr(studio, "STUDIO", tmp_path / ".studio")
    monkeypatch.setenv("MIA_RUNTIME_ROOT", str(tmp_path / "runtime"))
    dispatch("create", {"id": PROJECT, "title": "Keyboard synthetic", "kind": "composition", "schema_version": 2})
    dispatch("graph_save", {"project_id": PROJECT, "graph_id": "lead", "name": "Lead", "graph": g1_lead()})
    instrument = act("native_instrument_create", graph_id="lead", owner_id=PROJECT, name="Lead", voices=4,
                     binding={"policy": "steal"})["changed"]["id"]
    track = act("instrument_track_create", instrument_id=instrument, changes={"name": "Keys"})["changed"]["id"]
    act("section_append", name="Room", duration=8)
    act("tempo_point_set", beat=4, bpm=150)
    return {"instrument": instrument, "track": track}


def inspect():
    return dispatch("composition_inspect", {"project_id": PROJECT})


def act(operation, **args):
    return dispatch(operation, {"project_id": PROJECT, "revision": inspect()["revision"], **args})


def converted(revision, anchor):
    origin = dispatch("time_convert", {"project_id": PROJECT, "revision": revision, "positions": [{"beat": anchor}]})["positions"][0]
    positions = [{"seconds": origin["seconds"] + n[edge]} for n in NOTES for edge in ("onset", "offset")]
    beats = [p["beat"] for p in dispatch("time_convert", {"project_id": PROJECT, "revision": revision, "positions": positions})["positions"]]
    return [(beats[2 * i], beats[2 * i + 1]) for i in range(len(NOTES))]


def batch(pairs, anchor, track):
    """The batch keyboard-capture.js buildCapturePlan builds: one Pattern with every note, one Clip at the anchor."""
    events = [{"kind": "note", "beat": round(a - anchor, 6), "duration": round(b - a, 6), "key": n["key"], "velocity": n["velocity"]}
              for n, (a, b) in zip(NOTES, pairs)]
    return [{"action": "pattern_create", "args": {"name": "Keyboard idea", "duration": 8, "events": events,
                                                  "description": "Performed on a synthetic profile; performed timing kept."}},
            {"action": "clip_place", "args": {"pattern": {"$ref": [0, "id"]}, "pattern_revision": 1, "track": track, "start": anchor}}], events


def test_scales_come_from_the_knowledge_collection():
    result = dispatch("knowledge_scales", {})
    catalog = next(c for c in dispatch("knowledge_collections", {})["collections"] if c["id"] == "western-tonal-scales")
    assert result["collection"] == "western-tonal-scales" and result["digest"] == catalog["digest"] and result["version"] == catalog["version"]
    assert [s["id"] for s in result["scales"]] == catalog["entries"]
    major = next(s for s in result["scales"] if s["id"] == "major")
    assert major["steps"] == [0, 2, 4, 5, 7, 9, 11]
    assert all(s["steps"][0] == 0 and s["steps"] == sorted(set(s["steps"])) for s in result["scales"])
    with pytest.raises(ValueError, match="not a scale collection"):
        knowledge.scales("key-profiles")


def test_a_captured_idea_is_one_revision_of_overlapping_notes_with_undo(draft):
    before = inspect()
    pairs = converted(before["revision"], anchor=2)
    steps, events = batch(pairs, 2, draft["track"])
    result = dispatch("composition_apply", {"project_id": PROJECT, "revision": before["revision"], "steps": steps})
    project = inspect()["project"]
    pattern = next(p for p in project["patterns"] if p["name"] == "Keyboard idea")
    assert result["revision"] == inspect()["revision"] != before["revision"]
    assert [(e["beat"], e["duration"], e["key"]) for e in pattern["events"]] == [(e["beat"], e["duration"], e["key"]) for e in events]
    # The chord overlaps the melody note that starts before the sustained chord ends: polyphony is kept as authored.
    chord_end = pattern["events"][0]["beat"] + pattern["events"][0]["duration"]
    assert pattern["events"][3]["beat"] < chord_end
    # The rest between the melody notes survives the conversion through the tempo change at beat 4.
    assert pattern["events"][4]["beat"] > pattern["events"][3]["beat"] + pattern["events"][3]["duration"]
    assert pairs[-1][1] - pairs[-1][0] == pytest.approx(0.3 * 150 / 60)
    undone = act("composition_undo")
    assert not undone["project"]["patterns"] and not undone["project"]["clips"]


def test_a_stale_capture_writes_nothing(draft):
    prepared = inspect()["revision"]
    steps, _ = batch(converted(prepared, anchor=0), 0, draft["track"])
    act("section_append", name="Elsewhere", duration=4)
    current = inspect()
    with pytest.raises(ValueError):
        dispatch("composition_apply", {"project_id": PROJECT, "revision": prepared, "steps": steps})
    assert inspect()["revision"] == current["revision"] and not inspect()["project"]["patterns"]


def test_the_controller_modules_are_served_and_stay_local():
    names = ("keyboard-model.js", "keyboard-audition.js", "keyboard-capture.js", "keyboard-take.js", "keyboard-take-view.js", "keyboard-panel.js",
             "keyboard-surface.js", "lynx-v4-layout.js")
    for name in names:
        assert mia_http.STATIC[f"/{name}"] == name
        assert (studio.STUDIO / "mia-ui" / name).is_file()
    ui = studio.STUDIO / "mia-ui"

    def code(name):        # the module without its comments
        return re.sub(r"^\s*//.*$", "", (ui / name).read_text(), flags=re.M)
    for name in names:
        source = code(name)
        # Playing never makes a request: no network API, and only the panel reaches the Core through the app's op().
        # The one exception is the panel reading an offline Instrument variation's realized audio (#60), after an
        # explicit Render, from the audition cache Core named.
        if name == "keyboard-panel.js":
            assert len(re.findall(r"\bfetch\(", source)) == 1 and "fetch('/audio?' + new URLSearchParams(result.audio))" in source
            source = source.replace("fetch(", "")
        assert not re.search(r"\b(fetch|XMLHttpRequest|WebSocket|sendBeacon|EventSource)\b", source), name
    for name in ("keyboard-model.js", "keyboard-capture.js", "keyboard-audition.js", "keyboard-take.js", "keyboard-take-view.js"):
        assert not re.search(r"\bop\(|composition_apply|localStorage", code(name)), name
    # The model, the capture planner and the take's edit model are pure modules without imports.
    for name in ("keyboard-model.js", "keyboard-capture.js", "keyboard-take.js"):
        assert not re.search(r"^\s*import\b", code(name), re.M), name
    panel = (ui / "keyboard-panel.js").read_text()
    assert re.findall(r"op\('([a-z_]+)'", panel) and set(re.findall(r"op\('([a-z_]+)'", panel)) <= {
        "knowledge_scales", "composition_inspect", "time_convert", "time_snap", "composition_apply", "composition_undo",
        "live_instruments", "melody_audition"}
    # Instrument variations (#60): the offline bounds the editor states are Core's melody audition bounds.
    from tools import melody_audition
    variations = re.search(r"offline: Object\.freeze\(\{notes: (\d+), seconds: (\d+)\}\)", code("keyboard-take.js"))
    assert variations and (int(variations[1]), float(variations[2])) == (melody_audition.LIMITS["notes"], melody_audition.LIMITS["seconds"])
    # Live Instruments (#58): the only network use is preparing a chosen Instrument (its program and its checksummed
    # samples), never a key press; the audition host plays whatever prepared sound it is given.
    live = code("live-instrument.js")
    assert mia_http.STATIC["/live-instrument.js"] == "live-instrument.js"
    assert set(re.findall(r"op\('([a-z_]+)'", live)) == {"live_instrument_prepare"}
    # Besides preparing, the page fetches the compiled live graph DSP once (#92), when a graph sound is first attached
    # to an audio context, and caches it for the page.
    assert len(re.findall(r"\bfetch\(", live)) == 2 and "async function prepare" in live
    dsp = live.split("export function liveGraphDsp()", 1)[1].split("\n}\n", 1)[0]
    assert "compiled = fetch(LIVE_GRAPH_WASM)" in dsp and "if (!compiled)" in dsp
    assert not re.search(r"XMLHttpRequest|WebSocket|sendBeacon|EventSource|localStorage|composition_apply", live)
    # The shared Track chooser loads lazily, so opening the app does not fetch Sample Lab's melody modules.
    assert not re.search(r"^import .*melody-", panel, re.M)
    app = (ui / "app.js").read_text()
    assert 'from "/keyboard-panel.js"' in app and "'Keyboard'" in app


def test_the_built_in_lynx_v4_layout_carries_geometry_cells_and_lynxgram_codes():
    # Published by the owner (2026-12-08): the Vial layout view of the LYNX v4 with the LYNXgram layer 0 codes.
    # The artist's own Vial keymap (Import Vial keymap) or calibration overrides them.
    source = (studio.STUDIO / "mia-ui" / "lynx-v4-layout.js").read_text()
    layout = json.loads(re.search(r"validateLayout\((\{.*\})\);", source).group(1))
    assert layout["id"] == "lynx-v4" and layout["kind"] == "device" and not layout.get("private")
    assert len(layout["keys"]) == 64 and len({tuple(k["cell"]) for k in layout["keys"]}) == 64
    assert not any("comfort" in k for k in layout["keys"])
    assert all(("code" in k) != ("emits" in k) for k in layout["keys"])
