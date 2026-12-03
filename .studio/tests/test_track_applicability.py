# SPDX-License-Identifier: GPL-3.0-or-later
"""Track context applicability on realistic mixtures: percussion as MIDI notes, pitched percussion,
mixed and undeclared Tracks, triggers, vocal and audio lanes. Nothing is classified by name."""
import pytest

from tools.mia_core import dispatch

from tests.mi_support import PROJECT, events, install, manifest, sung

# Faust percussion authored as MIDI notes (kick 36, snare 38, hat 42) on a Track named "Drums".
KIT_NOTES = [(b * .5, .25, (36, 42, 38, 42)[b % 4]) for b in range(32)]
# Tuned percussion: a marimba-like figure in D minor, authored as pitched with a percussion role.
MALLETS = [(b, .5, k) for b, k in zip(range(0, 16, 2), (62, 65, 69, 74, 69, 65, 62, 57))]


@pytest.fixture
def workspace(tmp_path, monkeypatch):
    value = sung(manifest())
    value["patterns"] += [{"id": "kit-notes", "revision": 1, "name": "Kit notes", "duration": 16, "events": events("k", KIT_NOTES)},
                          {"id": "mallets", "revision": 1, "name": "Mallets", "duration": 16, "events": events("ml", MALLETS)}]
    base = next(t for t in value["tracks"] if t["id"] == "kit")
    value["tracks"] += [{**base, "id": "drum-notes", "name": "Drums"}, {**base, "id": "marimba", "name": "Marimba", "instrument": "mi-sine"}]
    value["clips"] += [{"id": "c-kit-notes", "pattern": "kit-notes", "pattern_revision": 1, "track": "drum-notes", "start": 0, "duration": 16},
                       {"id": "c-mallets", "pattern": "mallets", "pattern_revision": 1, "track": "marimba", "start": 16, "duration": 16}]
    return install(tmp_path, monkeypatch, value)


def run(method="key-candidates", **parameters):
    return dispatch("analysis_run", {"project_id": PROJECT, "method": method, "parameters": parameters})["observation"]


def revision():
    return dispatch("composition_inspect", {"project_id": PROJECT})["revision"]


def context(track, **fields):
    return dispatch("track_context_set", {"project_id": PROJECT, "revision": revision(), "track_id": track, **fields})


def test_names_never_classify_and_undeclared_tracks_are_visible_assumptions(workspace):
    view = dispatch("musical_view", {"project_id": PROJECT, "include_occurrences": False})
    tracks = {t["id"]: t for t in view["tracks"]}
    assert tracks["drum-notes"]["context"] == {"track": "drum-notes", "declared": False, "roles": [], "pitchedness": "unknown", "note": None}
    assert tracks["marimba"]["context"]["pitchedness"] == "unknown"
    observation = run()
    assert any("Track drum-notes has no authored pitchedness; its 32 note events were treated as pitched" in a for a in observation["assumptions"])
    assert any("trigger events are not pitched material" in a for a in observation["assumptions"])


def test_comparison_with_and_without_uncertain_tracks(workspace):
    for track in ("lead", "alt", "low", "keys"):
        context(track, pitchedness="pitched")
    spec = workspace / "Composition/project.json"
    raw = spec.read_bytes()
    included, excluded = run(), run(unknown_pitchedness="exclude")
    assert included["id"] != excluded["id"]  # Two distinct, cached Observations that can be compared side by side.
    assert any("drum-notes has no authored pitchedness and was excluded" in a for a in excluded["assumptions"])
    top = lambda o: o["result"]["candidates"][0]
    assert top(excluded)["key"] == top(included)["key"] == "D minor"  # Short drum gates barely move the duration-weighted profile.
    assert top(included)["correlation"] != top(excluded)["correlation"]
    assert spec.read_bytes() == raw  # Analysis never writes historical metadata.


def test_authoring_context_changes_inclusion_without_renaming(workspace):
    context("drum-notes", roles=["percussion"], pitchedness="unpitched", note="Faust kit played by MIDI key")
    context("marimba", roles=["percussion", "melody"], pitchedness="pitched")
    context("alt", pitchedness="mixed")
    observation = run()
    assumptions = " ".join(observation["assumptions"])
    assert "Track drum-notes is authored as unpitched and was excluded" in assumptions
    assert "Track marimba" not in assumptions  # Pitched percussion is ordinary pitched material.
    assert "Track alt is authored as mixed" in assumptions
    names = {t["id"]: t["name"] for t in dispatch("composition_inspect", {"project_id": PROJECT})["project"]["tracks"]}
    assert names["drum-notes"] == "Drums" and names["marimba"] == "Marimba"


def test_vocal_notes_are_pitched_material_and_audio_is_named_not_analysed(workspace):
    observation = run(method="pitch-class-distribution")
    refs = {r["kind"] for r in dispatch("musical_view", {"project_id": PROJECT})["occurrences"]}
    assert "vocal-note" in refs
    exclude_voice = run(method="pitch-class-distribution", exclude_tracks=["voice-line"])
    assert observation["result"] != exclude_voice["result"]
    assert any("Track voice-line excluded by parameter" in a for a in exclude_voice["assumptions"])


def test_audio_clips_are_reported_as_outside_symbolic_analysis():
    from tools.analysis_symbolic import tonal_rows
    view = {"tracks": [], "audio_clips": [{"ref": {"kind": "audio-clip", "track": "room", "clip": "a1", "asset": "x"}}]}
    rows, assumptions = tonal_rows(view, [], _parameters())
    assert rows == [] and any("1 Audio Clips on room are recorded audio and are not part of symbolic analysis" in a for a in assumptions)


def _parameters():
    from tools import analysis_symbolic
    for value in vars(analysis_symbolic).values():
        if isinstance(value, type) and "unknown_pitchedness" in getattr(value, "model_fields", {}):
            return value()
    raise AssertionError("no tonal parameter model")
