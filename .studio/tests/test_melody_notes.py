# SPDX-License-Identifier: GPL-3.0-or-later
"""Melody to notes (#30): the Core boundary the browser uses, on synthetic material.

Transcription itself runs on the device in the browser (mia-ui/melody-transcriber.js, qualified by
tests/browser/verify-melody-transcriber.mjs). What reaches the Core is ordinary: positions converted through the
Composition's TimeMap (time_convert, optional time_snap) at an exact revision, then one composition_apply of existing
actions (section_append, instrument_track_create, pattern_create, clip_place). These tests pin that boundary: the
performed timing round-trips through a Tempo Map, the batch is one revision and one undo step, a stale revision writes
nothing, and the analyzer module stays free of network and project code."""
import re

import pytest

from tools import mia_http, paths, studio
from tools.mia_core import dispatch

from native_fixtures import g1_lead

PROJECT = "MELODY-SYNTH"
# Proposed notes as the analyzer reports them: seconds after the start of the selection.
NOTES = [{"onset": 0.02, "offset": 0.32, "key": 84, "velocity": 96}, {"onset": 0.42, "offset": 0.71, "key": 88, "velocity": 90},
         {"onset": 0.82, "offset": 1.12, "key": 91, "velocity": 101}, {"onset": 1.6, "offset": 2.35, "key": 84, "velocity": 96}]


@pytest.fixture
def draft(tmp_path, monkeypatch):
    (tmp_path / ".studio").symlink_to(studio.STUDIO, target_is_directory=True)
    for module in (paths, studio):
        monkeypatch.setattr(paths, "WORKSPACE", tmp_path)
    monkeypatch.setattr(paths, "STUDIO", tmp_path / "isolated-cache")
    monkeypatch.setattr(paths, "CACHE", (tmp_path / "isolated-cache") / ".cache")
    monkeypatch.setattr(studio, "STUDIO", tmp_path / ".studio")
    monkeypatch.setenv("MIA_RUNTIME_ROOT", str(tmp_path / "runtime"))
    dispatch("create", {"id": PROJECT, "title": "Melody synthetic", "kind": "composition", "schema_version": 2})
    dispatch("graph_save", {"project_id": PROJECT, "graph_id": "lead", "name": "Lead", "graph": g1_lead()})
    instrument = act("native_instrument_create", graph_id="lead", owner_id=PROJECT, name="Lead", voices=1,
                     binding={"policy": "legato"})["changed"]["id"]
    track = act("instrument_track_create", instrument_id=instrument, changes={"name": "Lead"})["changed"]["id"]
    act("section_append", name="Room", duration=8)
    act("tempo_point_set", beat=4, bpm=150)       # seconds and beats diverge inside the melody
    return {"instrument": instrument, "track": track}


def inspect():
    return dispatch("composition_inspect", {"project_id": PROJECT})


def act(operation, **args):
    return dispatch(operation, {"project_id": PROJECT, "revision": inspect()["revision"], **args})


def converted(revision, anchor, notes=NOTES):
    """What the browser asks the Core for: the anchor's seconds, then every note's start and end in beats."""
    origin = dispatch("time_convert", {"project_id": PROJECT, "revision": revision, "positions": [{"beat": anchor}]})["positions"][0]
    positions = [{"seconds": origin["seconds"] + n[edge]} for n in notes for edge in ("onset", "offset")]
    beats = [p["beat"] for p in dispatch("time_convert", {"project_id": PROJECT, "revision": revision, "positions": positions})["positions"]]
    return origin, [(beats[2 * i], beats[2 * i + 1]) for i in range(len(notes))]


def batch(pairs, anchor, track=None, instrument=None, extend=0):
    events = [{"kind": "note", "beat": round(a - anchor, 6), "duration": round(b - a, 6), "key": n["key"], "velocity": n["velocity"]}
              for n, (a, b) in zip(NOTES, pairs)]
    steps = [{"action": "section_append", "args": {"name": "Melody", "duration": extend}}] if extend else []
    if instrument:
        steps.append({"action": "instrument_track_create", "args": {"instrument_id": instrument, "changes": {"name": "Melody"}}})
        track = {"$ref": [len(steps) - 1, "id"]}
    steps.append({"action": "pattern_create", "args": {"name": "Melody", "duration": 8, "events": events,
                                                       "description": "Melody transcribed on this device from a synthetic fixture; performed timing kept."}})
    steps.append({"action": "clip_place", "args": {"pattern": {"$ref": [len(steps) - 1, "id"]}, "pattern_revision": 1, "track": track, "start": anchor}})
    return steps, events


def test_performed_timing_round_trips_through_the_tempo_map(draft):
    revision = inspect()["revision"]
    origin, pairs = converted(revision, anchor=2)
    assert origin["seconds"] == pytest.approx(2 * 60 / 96)            # the draft's tempo before the change at beat 4
    back = dispatch("time_convert", {"project_id": PROJECT, "revision": revision,
                                     "positions": [{"beat": b} for pair in pairs for b in pair]})["positions"]
    measured = [origin["seconds"] + n[edge] for n in NOTES for edge in ("onset", "offset")]
    assert max(abs(p["seconds"] - s) for p, s in zip(back, measured)) < 1e-6
    # The last note lies after beat 4 and is written at 150 BPM, not at the header tempo.
    last = NOTES[-1]
    assert pairs[-1][0] > 4
    assert pairs[-1][1] - pairs[-1][0] == pytest.approx((last["offset"] - last["onset"]) * 150 / 60)


def test_snapping_is_optional_and_uses_the_meter_grid(draft):
    revision = inspect()["revision"]
    _, pairs = converted(revision, anchor=0)
    flat = [b for pair in pairs for b in pair]
    free = dispatch("time_snap", {"project_id": PROJECT, "revision": revision, "positions": flat, "mode": "free"})["positions"]
    assert free == flat
    snapped = dispatch("time_snap", {"project_id": PROJECT, "revision": revision, "positions": flat, "division": "1/16"})["positions"]
    assert all(abs(b * 4 - round(b * 4)) < 1e-9 for b in snapped)


def test_the_melody_is_one_revision_of_ordinary_notes_with_undo(draft):
    before = inspect()
    _, pairs = converted(before["revision"], anchor=2)
    steps, events = batch(pairs, 2, track=draft["track"], extend=4)
    result = dispatch("composition_apply", {"project_id": PROJECT, "revision": before["revision"], "steps": steps})
    project = inspect()["project"]
    pattern = next(p for p in project["patterns"] if p["name"] == "Melody")
    clip = next(c for c in project["clips"] if c["pattern"] == pattern["id"])
    assert result["revision"] == inspect()["revision"] != before["revision"]
    assert [(e["beat"], e["duration"], e["key"], e["velocity"]) for e in pattern["events"]] == \
        [(e["beat"], e["duration"], e["key"], e["velocity"]) for e in events]
    assert clip["track"] == draft["track"] and clip["start"] == 2
    assert project["beats"] == before["project"]["beats"] + 4
    assert "transcribed on this device" in pattern["description"]
    # The notes are ordinary editable Events: a single Event edit is an ordinary revision.
    act("event_edit", pattern_id=pattern["id"], event_id=pattern["events"][0]["id"], changes={"key": 86})
    act("composition_undo")
    undone = act("composition_undo")
    assert not undone["project"]["patterns"] and not undone["project"]["clips"]
    assert undone["project"]["beats"] == before["project"]["beats"]


def test_a_new_track_plays_the_melody_on_an_existing_instrument(draft):
    before = inspect()
    _, pairs = converted(before["revision"], anchor=0)
    steps, _ = batch(pairs, 0, instrument=draft["instrument"], extend=4)
    dispatch("composition_apply", {"project_id": PROJECT, "revision": before["revision"], "steps": steps})
    project = inspect()["project"]
    added = next(t for t in project["tracks"] if t["name"] == "Melody")
    assert added["instrument"] == draft["instrument"] and len(project["instruments"]) == 1
    assert project["clips"][0]["track"] == added["id"]


def test_a_stale_revision_writes_nothing(draft):
    prepared = inspect()["revision"]
    _, pairs = converted(prepared, anchor=0)
    steps, _ = batch(pairs, 0, track=draft["track"], extend=4)
    act("section_append", name="Elsewhere", duration=4)          # another edit after the notes were prepared
    current = inspect()
    with pytest.raises(ValueError):
        dispatch("composition_apply", {"project_id": PROJECT, "revision": prepared, "steps": steps})
    assert inspect()["revision"] == current["revision"] and not inspect()["project"]["patterns"]
    # A conversion against the stale revision is refused too, instead of silently using the current map.
    with pytest.raises(ValueError):
        dispatch("time_convert", {"project_id": PROJECT, "revision": "0" * 64, "positions": [{"beat": 0}]})


def test_the_browser_serves_the_melody_modules_and_the_analyzer_stays_local():
    for name in ("melody-notes.js", "melody-plan.js", "melody-transcriber.js", "melody-worker.js"):
        assert mia_http.STATIC[f"/{name}"] == name
        assert (studio.STUDIO / "mia-ui" / name).is_file()
    # Workers come from the page's own origin ('self' through default-src); no other source is allowed.
    assert "default-src 'self'" in mia_http.CSP and "worker-src" not in mia_http.CSP
    source = (studio.STUDIO / "mia-ui" / "melody-transcriber.js").read_text()
    assert not re.search(r"\b(fetch|XMLHttpRequest|WebSocket|importScripts|localStorage|indexedDB)\b|^\s*import\b", source, re.M)
    worker = (studio.STUDIO / "mia-ui" / "melody-worker.js").read_text()
    assert re.findall(r'^import .* from "(.*)";', worker, re.M) == ["/melody-transcriber.js"]
    assert not re.search(r"\b(fetch|XMLHttpRequest|WebSocket)\b", worker)
    # Sample Lab imports only the panel; the analyzer and the plan builder load on request.
    lab = (studio.STUDIO / "mia-ui" / "sample-lab.js").read_text()
    assert 'from "/melody-notes.js"' in lab and "melody-transcriber" not in lab
    panel = (studio.STUDIO / "mia-ui" / "melody-notes.js").read_text()
    assert not re.search(r'^import .*melody-(transcriber|plan)', panel, re.M)
