# SPDX-License-Identifier: GPL-3.0-or-later
"""Transcription Proposals (Mia 0.11, P2): estimated notes reach the score only through an explicit decision."""
import io
import json
import shutil
from pathlib import Path

import pytest

from tools import analysis, audio_assets, paths, proposals, studio, transcription_proposals
from tools.composition_ops import checksum

import acoustic_fixtures as fx

PROJECT = "TRANSCRIBE-FIXTURE"
# Played a little off the grid at 120 BPM: onsets in seconds, durations, keys.
PLAYED = [(.02, .23, 60), (.51, .2, 62), (1.03, .45, 64), (1.49, .22, 65), (2.0, .9, 67)]
DECISION = {"decided_by": "Test", "channel": "cli"}


@pytest.fixture
def project(tmp_path, monkeypatch):
    draft = tmp_path / "Projects" / PROJECT
    shutil.copytree(Path(__file__).parent / "fixtures/procedural-reference", draft)
    spec = draft / "Composition/project.json"
    value = json.loads(spec.read_text())
    value.update(id=PROJECT, schema_version=2, tracks=[], patterns=[], clips=[])
    spec.write_text(json.dumps(value))
    (tmp_path / ".studio").symlink_to(studio.STUDIO, target_is_directory=True)
    for module in (paths, studio):
        monkeypatch.setattr(paths, "WORKSPACE", tmp_path)
        monkeypatch.setattr(module, "STUDIO", tmp_path / ".studio")
        monkeypatch.setattr(paths, "CACHE", (tmp_path / ".studio") / ".cache")
    monkeypatch.setenv("MIA_RUNTIME_ROOT", str(tmp_path / "runtime"))
    return spec


def observe(notes=PLAYED):
    y, _ = fx.melody(notes, tail=.5)
    data = fx.wav(y)
    record = audio_assets.import_recording(PROJECT, "played.wav", io.BytesIO(data), len(data), fx.RIGHTS)
    result = analysis.run(PROJECT, "note-candidates", subject={"kind": "asset", "id": record["id"], "expected": record["sha256"]})
    assert result["observation"]["status"] == "ok"
    return result["observation"]


def revision(spec):
    return checksum(spec.read_bytes())


def generate(spec, observation, **kwargs):
    return transcription_proposals.generate(PROJECT, revision(spec), observation["id"], instrument_id="fixture-sine",
                                            grids=["1/8", "1/16"], **kwargs)


def test_generation_is_inert_and_offers_three_kinds(project):
    observation = observe()
    before = project.read_bytes()
    inspected = generate(project, observation)
    assert project.read_bytes() == before, "generating writes nothing to the score"
    proposal = inspected["proposal"]
    offered = {a["id"]: a for a in proposal["alternatives"] if a["status"] == "offered"}
    assert set(offered) == {"measured", "quantized-1-8", "quantized-1-16", "performed-1-8", "performed-1-16"}
    import re
    assert all(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}", a["id"]) for a in proposal["alternatives"]), "ids pass proposal_apply's contract"
    assert offered["measured"]["layers"] == ["composition"]
    assert offered["performed-1-16"]["layers"] == ["composition", "performance"]
    assert proposal["limits"] and proposal["scope"]["subject"]["kind"] == "asset"
    assert "unchanged" in " ".join(proposal["notes"])
    # The same request is the same Proposal.
    assert generate(project, observation)["proposal"]["id"] == proposal["id"]


def test_quantization_lists_each_displacement(project):
    proposal = generate(project, observe())["proposal"]
    quantized = next(a for a in proposal["alternatives"] if a["id"] == "quantized-1-8")
    written = [p["written_beat"] for p in quantized["placements"]]
    assert written == [0, 1, 2, 3, 4]
    second = quantized["placements"][1]   # Played 10 ms late (0.51 s at 120 BPM): moved earlier to the grid.
    assert second["displacement_beats"] < 0 and -60 < second["displacement_ms"] < 0
    measured = next(a for a in proposal["alternatives"] if a["id"] == "measured")
    assert all(p["displacement_beats"] == 0 for p in measured["placements"])
    keys = [p["key"] for p in measured["placements"]]
    assert keys == [k for _, _, k in PLAYED]


def test_applying_the_performed_alternative_keeps_tempo_and_restores_timing(project):
    tempo = json.loads(project.read_bytes())["tempo"]
    proposal = generate(project, observe())["proposal"]
    result = proposals.apply(PROJECT, proposal["id"], "performed-1-16", revision(project), DECISION)
    assert result["decision"]["verified"] is True
    value = json.loads(project.read_bytes())
    assert value["tempo"] == tempo, "the project tempo never changes"
    pattern = value["patterns"][-1]
    assert all((e["beat"] * 4).is_integer() for e in pattern["events"]), "the written score stays on the grid"
    performance = next(p for p in value["performances"] if p["id"] == value["selected_performance"])
    onsets = [d for d in performance["directives"] if d["parameter"] == "timing.onset"]
    assert onsets and all(d["provenance"] == {"source": "proposal", "proposal": proposal["id"]} for d in onsets)
    assert len(value["tracks"]) == 1 and value["clips"][0]["track"] == value["tracks"][0]["id"]


def test_stale_or_unusable_observations_are_refused(project):
    observation = observe()
    with pytest.raises(ValueError, match="either an Instrument"):
        transcription_proposals.generate(PROJECT, revision(project), observation["id"])
    with pytest.raises(ValueError, match="note-candidates"):
        subject = observation["subject"]
        other = analysis.run(PROJECT, "onsets", subject={"kind": subject["kind"], "id": subject["id"], "expected": subject["file_sha256"]})
        transcription_proposals.generate(PROJECT, revision(project), other["observation"]["id"], instrument_id="fixture-sine")
    with pytest.raises(ValueError, match="Project changed"):
        transcription_proposals.generate(PROJECT, "0" * 64, observation["id"], instrument_id="fixture-sine")


def test_hard_constraints_exclude_and_report_conflicts(project):
    proposal = generate(project, observe(), constraints={"hard": {"key_range": [70, 90]}})["proposal"]
    assert not any(a["status"] == "offered" for a in proposal["alternatives"])
    assert any("key_range" in note for note in proposal["notes"])


def test_out_of_bounds_timing_is_reported_not_clamped(project):
    # A quarter grid at a slow interpretation tempo needs larger corrections than timing.onset allows.
    played = [(.0, .3, 60), (2.1, .3, 62), (4.2, .3, 64)]   # 1.4 beats at 40 BPM: 600 ms from the grid.
    proposal = transcription_proposals.generate(PROJECT, revision(project), observe(played)["id"], instrument_id="fixture-sine",
                                                grids=["1/4"], tempo=40, measured=False)["proposal"]
    performed = next(a for a in proposal["alternatives"] if a["id"] == "performed-1-4")
    assert performed["unrestored"] and all("±500 ms" in u["reason"] for u in performed["unrestored"] if u["parameter"] == "timing.onset")


def test_notes_after_the_end_of_the_arrangement_are_listed_not_written(project):
    # The fixture arrangement is 16 beats (8 s at 120 BPM); a render tail or a longer recording runs past it.
    played = [(.0, .4, 60), (7.6, .3, 62), (8.4, .4, 64), (9.0, .4, 65)]
    proposal = generate(project, observe(played))["proposal"]
    assert [n["pitch_midi"] for n in proposal["outside_arrangement"]] == [64, 65]
    assert any("after the end of the arrangement" in n for n in proposal["notes"])
    offered = [a for a in proposal["alternatives"] if a["status"] == "offered"]
    assert offered, [a.get("reason") for a in proposal["alternatives"]]
    for alternative in offered:
        assert all(p["key"] in {60, 62} for p in alternative["placements"])
    result = proposals.apply(PROJECT, proposal["id"], "quantized-1-16", revision(project), DECISION)
    pattern = json.loads(project.read_bytes())["patterns"][-1]
    assert max(e["beat"] + e["duration"] for e in pattern["events"]) <= 16 and pattern["duration"] <= 16
    assert result["decision"]["verified"] is True


def test_long_phrases_keep_the_performed_alternative(project):
    # 80 notes, each a little off the sixteenth grid: more directives than a batch has steps.
    played = [(.25 * i + (.02 if i % 2 else -.015) + .02, .16, 60 + (i % 5) * 2) for i in range(80)]
    value = json.loads(project.read_text())
    value["beats"] = 48
    value["sections"][-1]["end"] = 48
    project.write_text(json.dumps(value))
    proposal = generate(project, observe(played), measured=False)["proposal"]
    performed = next(a for a in proposal["alternatives"] if a["id"] == "performed-1-16")
    assert performed["status"] == "offered", performed.get("reason")
    assert len(performed["placements"]) > 64 and performed["directives"] > 0
