# SPDX-License-Identifier: GPL-3.0-or-later
"""Acoustic Intelligence (Mia 0.11, P1): analysis of recordings without a score, qualified on original synthetic audio."""
import io
import json
import shutil
from pathlib import Path

import numpy as np
import pytest

from tools import analysis, audio_assets, paths, studio

import acoustic_fixtures as fx

PROJECT = "ACOUSTIC-FIXTURE"


@pytest.fixture
def project(tmp_path, monkeypatch):
    draft = tmp_path / "Projects" / PROJECT
    shutil.copytree(Path(__file__).parent / "fixtures/procedural-reference", draft)
    spec = draft / "Composition/project.json"
    value = json.loads(spec.read_text())
    value.update(id=PROJECT, schema_version=2, tracks=[], instruments=[], patterns=[], clips=[])
    spec.write_text(json.dumps(value))
    (tmp_path / ".studio").symlink_to(studio.STUDIO, target_is_directory=True)
    for module in (paths, studio):
        monkeypatch.setattr(paths, "WORKSPACE", tmp_path)
        monkeypatch.setattr(module, "STUDIO", tmp_path / ".studio")
        monkeypatch.setattr(paths, "CACHE", (tmp_path / ".studio") / ".cache")
    monkeypatch.setenv("MIA_RUNTIME_ROOT", str(tmp_path / "runtime"))
    return spec


def imported(name, y):
    data = fx.wav(y)
    return audio_assets.import_recording(PROJECT, f"{name}.wav", io.BytesIO(data), len(data), fx.RIGHTS)


def run(method, record, parameters=None, **subject):
    return analysis.run(PROJECT, method, parameters=parameters or {},
                        subject={"kind": "asset", "id": record["id"], "expected": record["sha256"], **subject})


def notes_of(result):
    observation = result["observation"]
    return observation["status"], observation["result"]["notes"] if observation["result"] else []


@pytest.mark.parametrize("name,kwargs,reference", [
    ("line", {}, fx.LINE),
    ("line-sharp", {"cents": 35}, fx.LINE),
    ("line-flat", {"cents": -40}, fx.LINE),
    ("line-vibrato", {"vibrato": (5.2, 60)}, fx.LINE),
    ("line-noise", {"noise": .006}, fx.LINE),
    ("bass", {}, fx.BASS),
    ("high", {}, fx.HIGH),
])
def test_monophonic_note_candidates_on_held_out_material(project, name, kwargs, reference):
    y, truth = fx.melody(reference, **kwargs)
    status, notes = notes_of(run("note-candidates", imported(name, y)))
    precision, recall, f1 = fx.note_f1(truth, notes)
    assert status == "ok"
    assert f1 >= .9, (name, precision, recall, [(n["onset"], n["pitch_midi"]) for n in notes])
    if kwargs.get("cents"):
        stable = [n["deviation_cents"] for n in notes]
        assert abs(np.median(stable) - kwargs["cents"]) <= 6


def test_vibrato_is_reported_inside_notes_not_split(project):
    y, truth = fx.melody([(.2, 1.2, 64), (1.5, 1.2, 67)], vibrato=(5.5, 70))
    status, notes = notes_of(run("note-candidates", imported("vibrato", y)))
    assert status == "ok" and len(notes) == 2
    assert all(4.5 <= n["vibrato"]["rate_hz"] <= 6.5 for n in notes)


@pytest.mark.parametrize("name,signal,expected", [
    ("silence", np.zeros(fx.RATE * 2, np.float32), "no_qualifying_result"),
    ("noise", (.08 * np.random.default_rng(4).standard_normal(fx.RATE * 3)).astype(np.float32), "insufficient_evidence"),
    ("dyad", fx.chords([[60, 64]], seconds=1.5, repeats=1), "unsupported"),
    ("glide", (.3 * fx.tone(fx.hz(np.linspace(55, 67, int(1.6 * fx.RATE))))).astype(np.float32), "ambiguous"),
])
def test_pitch_methods_abstain_outside_their_scope(project, name, signal, expected):
    result = run("note-candidates", imported(name, signal))
    observation = result["observation"]
    assert observation["status"] == expected, (observation["status"], observation["reason"], observation["result"])
    assert not (observation["result"] or {}).get("notes")
    assert observation["reason"]


def test_pitch_contour_measures_tuning_and_range(project):
    y, _ = fx.melody(fx.LINE, cents=20)
    observation = run("pitch-contour", imported("contour", y))["observation"]
    assert observation["category"] == "measured" and observation["status"] == "ok"
    result = observation["result"]
    assert abs(result["tuning_offset_cents"] - 20) <= 6
    assert 56.5 <= result["pitch_range_midi"][0] <= 57.5 and 68.5 <= result["pitch_range_midi"][1] <= 69.6
    assert result["voiced_intervals"] and len(result["contour"]["points"]) <= 4000


@pytest.mark.parametrize("bpm", [72, 96, 128, 165])
def test_true_tempo_is_among_candidates(project, bpm):
    observation = run("tempo-candidates", imported(f"clicks-{bpm}", fx.clicks(bpm)))["observation"]
    assert observation["status"] == "ok", observation["reason"]
    bpms = [c["bpm"] for c in observation["result"]["candidates"] if c["consistent"]]
    assert any(abs(b - bpm) / bpm <= .02 for b in bpms), bpms


def test_metrical_level_ambiguity_is_reported(project):
    observation = run("tempo-candidates", imported("eighths", fx.clicks(66, subdivide=2)))["observation"]
    result = observation["result"]
    assert observation["status"] == "ok" and result["metrical_level_ambiguous"] is True
    bpms = [c["bpm"] for c in result["candidates"] if c["consistent"]]
    assert any(abs(b - 66) / 66 <= .02 for b in bpms) and any(abs(b - 132) / 132 <= .02 for b in bpms)
    assert "accent_periodicity" in result and result["beat_candidates"]["seconds"]


def test_swing_and_dense_subdivisions_keep_their_pulse(project):
    for name, y, bpm in (("swing", fx.clicks(112, subdivide=2, swing=.33), 112), ("sixteenths", fx.clicks(92, subdivide=4), 92)):
        observation = run("tempo-candidates", imported(name, y))["observation"]
        assert observation["status"] == "ok", (name, observation["reason"], observation["result"])
        bpms = [c["bpm"] for c in observation["result"]["candidates"] if c["consistent"]]
        assert any(abs(b / bpm - r) <= .02 * r for b in bpms for r in (1, 2)), (name, bpms)


@pytest.mark.parametrize("name,signal", [
    ("rubato", fx.melody([(t, .3, 60 + i % 5) for i, t in enumerate(np.cumsum(np.random.default_rng(9).uniform(.22, .95, 14)))])[0]),
    ("drone", fx.melody([(.1, 7.5, 45)])[0]),
    ("noise", (.08 * np.random.default_rng(2).standard_normal(fx.RATE * 8)).astype(np.float32)),
])
def test_tempo_abstains_without_a_steady_pulse(project, name, signal):
    observation = run("tempo-candidates", imported(f"t-{name}", signal))["observation"]
    assert observation["status"] == "insufficient_evidence", (name, observation["result"])


C, F, G, Am, Dm, E, Bb = [48, 52, 55, 60], [53, 57, 60, 65], [55, 59, 62, 67], [57, 60, 64, 69], [50, 53, 57, 62], [52, 56, 59, 64], [58, 62, 65, 70]


@pytest.mark.parametrize("name,progression,tonic,mode", [
    ("c-major", [C, F, G, C], "C", "major"), ("a-minor", [Am, Dm, E, Am], "A", "minor"), ("f-major", [F, Bb, C, F], "F", "major")])
def test_key_candidates_on_controlled_progressions(project, name, progression, tonic, mode):
    observation = run("tonal-candidates", imported(name, fx.chords(progression)), {"chord_segment_seconds": 1.0})["observation"]
    first = observation["result"]["candidates"][0]
    assert observation["status"] == "ok" and (first["tonic"], first["mode"]) == (tonic, mode)
    labels = [s["candidates"][0]["label"] for s in observation["result"]["chords"]["segments"]]
    assert labels[0].startswith(fx_name(progression[0]))
    assert observation["score"]["kind"] == "similarity"


def fx_name(chord):
    return ("C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B")[chord[0] % 12]


def test_non_tonal_material_gives_no_key_reading(project):
    observation = run("tonal-candidates", imported("whole-tone", fx.chords([[48, 50, 52, 54, 56, 58]])))["observation"]
    assert observation["status"] in {"no_qualifying_result", "ambiguous"}
    assert observation["reason"]


def test_audio_observations_follow_the_audio_not_the_score(project):
    y, _ = fx.melody(fx.LINE)
    record = imported("currency", y)
    before = project.read_bytes()
    first = run("onsets", record)
    assert project.read_bytes() == before, "analysis must not write the score"
    observation = first["observation"]
    assert observation["subject"]["kind"] == "asset" and observation["subject"]["pcm_sha256"]
    assert observation["scope"] == {} and observation["cost"]["audio_seconds"] > 4
    assert run("onsets", record)["cache"] == "hit"
    # An unrelated score edit leaves recording evidence current.
    spec = json.loads(project.read_bytes())
    spec["tempo"] = spec["tempo"] + 1
    project.write_text(json.dumps(spec))
    assert analysis.inspect(PROJECT, observation["id"])["currency"]["status"] == "current"
    # A different interval is a different Observation; the subject records the exact frames.
    part = run("onsets", record, frames=(0, fx.RATE))["observation"]
    assert part["id"] != observation["id"] and part["subject"]["frames"] == [0, fx.RATE]


def test_missing_audio_is_unresolved_and_pinned_evidence_stays(project):
    y, _ = fx.melody(fx.BASS)
    record = imported("vanishing", y)
    observation = run("pitch-contour", record)["observation"]
    analysis.pin(PROJECT, observation["id"])
    paths.resolve(record["path"], studio.load(PROJECT)).unlink()
    evidence = analysis.evidence(PROJECT)["evidence"]
    item = next(i for i in evidence if i["id"] == observation["id"])
    assert item["currency"]["status"] == "unresolved" and item["subject"]["id"] == record["id"]


def test_subject_and_scope_are_not_confused(project):
    y, _ = fx.melody(fx.LINE)
    record = imported("guard", y)
    with pytest.raises(ValueError, match="audio subject"):
        analysis.run(PROJECT, "note-candidates")
    with pytest.raises(ValueError, match="reads the score"):
        analysis.run(PROJECT, "register", subject={"kind": "asset", "id": record["id"]})
    with pytest.raises(ValueError, match="checksum"):
        run("onsets", {**record, "sha256": "0" * 64})


def test_score_observations_keep_their_earlier_shape(project):
    from tools.intelligence_contracts import Observation
    observation = Observation.model_validate({
        "id": "a" * 64, "method": {"id": "register", "version": 1}, "category": "derived", "status": "ok", "scope": {},
        "parameters": {}, "source": {"project_id": "X", "revision": "b" * 64, "project_revision": 1},
        "dependencies": {"facets": {}}, "assumptions": [], "result": None})
    assert "subject" not in observation.model_dump(mode="json") and "cost" not in observation.model_dump(mode="json")
