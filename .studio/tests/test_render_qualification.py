# SPDX-License-Identifier: GPL-3.0-or-later
"""Acoustic methods qualified on Mia's own render (Mia 0.11, P1): the authored score is the reference.

The CC0 sine fixture is rendered through the production pipeline (Faust, CPU, no models); note, onset, tempo and key
candidates of the rendered stem are compared with the Events that produced it. A rendered sine is easy material: this
qualifies the measurement chain and render subjects, not transcription of recorded performances."""
import pytest

from tests.mi_support import PROJECT, events, install, manifest
from tools import analysis, studio

# An original legato phrase in C major at 120 BPM (each release overlaps the next attack).
PHRASE = [(0, 1, 60), (1, 1, 62), (2, 1, 64), (3, 1, 65), (4, 1, 67), (5, 1, 65), (6, 1, 64), (7, 1, 62),
          (8, 1, 60), (9, 1, 64), (10, 1, 67), (11, 1, 72), (12, 2, 67), (14, 2, 60)]
SECONDS_PER_BEAT = .5


def phrase():
    value = manifest()
    value.update(key="C major", beats=16, harmony=[], sections=[{"id": "s", "name": "A", "start": 0, "end": 16}])
    value["tracks"] = [t for t in value["tracks"] if t["id"] == "lead"]
    value["patterns"] = [{"id": "phrase", "revision": 1, "name": "Phrase", "duration": 16, "events": events("ph", PHRASE)}]
    value["clips"] = [{"id": "c-phrase", "pattern": "phrase", "pattern_revision": 1, "track": "lead", "start": 0, "duration": 16}]
    return value


@pytest.fixture(scope="module")
def rendered(tmp_path_factory):
    monkeypatch = pytest.MonkeyPatch()
    try:
        install(tmp_path_factory.mktemp("render"), monkeypatch, phrase())
        record = studio.render_project(studio.load(PROJECT))
        stem = next(name for name in record["outputs"] if name.startswith("Stems/") and "lead" in name.lower() and name.endswith(".wav"))
        yield {"kind": "render", "id": stem, "expected": record["outputs"][stem]}
    finally:
        monkeypatch.undo()


def run(subject, method, **parameters):
    result = analysis.run(PROJECT, method, subject=subject, parameters=parameters)
    return result["observation"]


def test_note_candidates_recover_the_authored_pitches_and_onsets(rendered):
    observation = run(rendered, "note-candidates")
    assert observation["status"] == "ok" and observation["category"] == "estimated"
    notes = observation["result"]["notes"]
    assert [n["pitch_midi"] for n in notes] == [k for _, _, k in PHRASE]
    for note, (beat, _, _) in zip(notes, PHRASE):
        # Measured on this render: note onsets land within 30 ms of the authored attacks.
        assert abs(note["onset"] - beat * SECONDS_PER_BEAT) < .03, (note, beat)
    assert all(abs(n["deviation_cents"]) < 15 for n in notes), "an equal-tempered synthesizer renders in tune"


def test_onsets_match_the_authored_attacks(rendered):
    expected = [b * SECONDS_PER_BEAT for b, _, _ in PHRASE]
    recall = lambda found: sum(any(abs(f - e) < .03 for f in found) for e in expected) / len(expected)
    default = run(rendered, "onsets")
    assert default["category"] == "measured"
    found = [o["seconds"] for o in default["result"]["onsets"]]
    # The first attack at the very start of the file has no preceding frame to rise from, so it may be absent.
    assert recall(found) >= 13 / 14, found
    # Measured limit: each settling attack of this synthetic legato line also gives a second peak 45-110 ms later,
    # so the default reports roughly two onsets per note. A longer minimum interval removes them.
    spaced = [o["seconds"] for o in run(rendered, "onsets", minimum_interval_seconds=.12)["result"]["onsets"]]
    assert recall(spaced) >= 13 / 14 and len(spaced) <= len(expected), spaced


def test_project_tempo_is_among_tempo_candidates(rendered):
    observation = run(rendered, "tempo-candidates")
    assert observation["status"] in {"ok", "ambiguous"}
    bpms = [c["bpm"] for c in observation["result"]["candidates"]]
    assert any(abs(b - 120) / 120 < .04 or abs(b - 60) / 60 < .04 or abs(b - 240) / 240 < .04 for b in bpms[:3]), bpms


def test_key_candidates_name_the_authored_key(rendered):
    observation = run(rendered, "tonal-candidates")
    top = observation["result"]["candidates"][:2]
    assert any(c["tonic"] == "C" and c["mode"] == "major" for c in top), top


def test_render_observations_cite_the_exact_render(rendered):
    observation = run(rendered, "pitch-contour")
    subject = observation["subject"]
    assert subject["kind"] == "render" and subject["file_sha256"] == rendered["expected"]
    with pytest.raises(ValueError, match="checksum"):
        run({**rendered, "expected": "0" * 64}, "onsets")


def test_files_left_by_an_earlier_render_are_not_analysed(rendered):
    from tools import paths
    project = studio.load(PROJECT)
    leftover = paths.outdir(project) / "Stems" / "removed-track.wav"
    leftover.write_bytes((paths.outdir(project) / rendered["id"]).read_bytes())
    try:
        record = studio.render_project(project)
        assert "Stems/removed-track.wav" in record["outputs"] and "Stems/removed-track.wav" not in record["written"]
        assert rendered["id"] in record["written"]
        with pytest.raises(ValueError, match="left over"):
            run({"kind": "render", "id": "Stems/removed-track.wav"}, "onsets")
    finally:
        leftover.unlink()
        studio.render_project(project)
