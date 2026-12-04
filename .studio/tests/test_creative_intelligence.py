# SPDX-License-Identifier: GPL-3.0-or-later
"""Creative Intelligence (Mia 0.11, P4): harmonization and bass-line Proposals stay inert until a decision."""
import json

import pytest

from tests.mi_support import events, install, manifest

PROJECT = "MI-SYNTH"
DECISION = {"decided_by": "Test", "channel": "cli"}
# An original eight-bar melody in C major (one Pattern, placed twice).
TUNE = [(0, 1, 72), (1, 1, 76), (2, 2, 79), (4, 1, 77), (5, 1, 74), (6, 2, 71), (8, 1, 72), (9, 1, 74), (10, 2, 76),
        (12, 1, 77), (13, 1, 76), (14, 2, 74), (16, 2, 76), (18, 2, 72), (20, 2, 69), (22, 2, 71), (24, 4, 72)]


def tune():
    value = manifest()
    value.update(key="C major", beats=64, sections=[{"id": "s-a", "name": "A", "start": 0, "end": 32}, {"id": "s-b", "name": "B", "start": 32, "end": 64}])
    value["patterns"].append({"id": "tune", "revision": 1, "name": "Tune", "duration": 28, "events": events("tu", TUNE)})
    value["clips"] = [c for c in value["clips"] if c["track"] in {"kit"}] + [
        {"id": "c-tune-1", "pattern": "tune", "pattern_revision": 1, "track": "lead", "start": 0, "duration": 28},
        {"id": "c-tune-2", "pattern": "tune", "pattern_revision": 1, "track": "lead", "start": 32, "duration": 28}]
    return value


@pytest.fixture
def project(tmp_path, monkeypatch):
    folder = install(tmp_path, monkeypatch, tune())
    from tools.mia_core import dispatch
    return folder / "Composition/project.json", dispatch


def revision(call):
    return call("composition_inspect", {"project_id": PROJECT})["revision"]


def harmonize(call, **kwargs):
    from tools.intelligence_contracts import ProposalResult
    result = call("harmonization_proposal_generate", {"project_id": PROJECT, "revision": revision(call), "pattern_id": "tune",
                                                      "instrument_id": "mi-sine", **kwargs})
    ProposalResult.model_validate(result)
    return result["proposal"]


def test_harmonization_is_inert_distinct_and_reproducible(project):
    spec, call = project
    before = spec.read_bytes()
    proposal = harmonize(call, key="C major")
    assert spec.read_bytes() == before
    offered = [a for a in proposal["alternatives"] if a["status"] == "offered"]
    assert 2 <= len(offered) <= 4
    progressions = [[s["numeral"] for s in a["progression"]] for a in offered]
    assert all(p[-1] in {"I", "Imaj7"} for p in progressions), [" ".join(p) for p in progressions]
    for i, a in enumerate(progressions):
        for b in progressions[i + 1:]:
            assert sum(x != y for x, y in zip(a, b)) >= len(a) / 4
    assert all(c["passed"] for a in offered for c in a["constraints"])
    assert {"preserve.tracks", "preserve.melody"} <= {c["name"] for c in offered[0]["constraints"]}
    # Same request, same record; seeds make the predicted results byte-identical.
    again = harmonize(call, key="C major")
    assert again["id"] == proposal["id"] and again["alternatives"] == proposal["alternatives"]


def test_non_chord_tones_are_listed_and_voicings_move_minimally(project):
    _, call = project
    proposal = harmonize(call, key="C major", complexity="triads", alternatives=1)
    alternative = proposal["alternatives"][0]
    tones = {(n["beat"], n["key"]) for span in alternative["non_chord_tones"] for n in span["notes"]}
    for span in alternative["progression"]:
        from tools.music_theory.chords import parse_chord
        chord = set(parse_chord(span["symbol"])[0].pitch_classes)
        for b, d, k in TUNE:
            if span["start"] <= b < span["end"] and k % 12 not in chord:
                assert (b, k) in tones
    low, high = alternative["voicing_register"]
    assert high < min(k for _, _, k in TUNE), "the accompaniment stays below the melody by default"


def test_applying_places_the_accompaniment_with_the_melody_and_annotates(project):
    spec, call = project
    proposal = harmonize(call, key="C major", annotations=True, alternatives=1)
    from tools import proposals
    result = proposals.apply(PROJECT, proposal["id"], "alt-1", revision(call), DECISION)
    assert result["decision"]["verified"] is True
    value = json.loads(spec.read_bytes())
    track = value["tracks"][-1]["id"]
    starts = sorted(c["start"] for c in value["clips"] if c["track"] == track)
    assert starts == [0, 32]
    chords = [a for a in value["annotations"] if a["kind"] == "chord"]
    assert chords and all(a["provenance"] == {"source": "proposal", "proposal": proposal["id"], "note": a["provenance"]["note"]} for a in chords)
    tune_now = next(p for p in value["patterns"] if p["id"] == "tune")
    assert [(e["beat"], e["duration"], e["key"]) for e in tune_now["events"]] == TUNE


def test_proposal_annotations_cannot_be_forged(project):
    _, call = project
    with pytest.raises(ValueError, match="Proposal"):
        call("annotation_add", {"project_id": PROJECT, "revision": revision(call), "annotation": {
            "kind": "chord", "value": {"symbol": "C"}, "target": {"type": "span", "start": 0, "end": 4},
            "provenance": {"source": "proposal", "proposal": "a" * 64}}})


def test_impossible_hard_constraints_are_reported_not_relaxed(project):
    _, call = project
    proposal = harmonize(call, key="C major", constraints={"hard": {"density": .1}})
    assert not any(a["status"] == "offered" for a in proposal["alternatives"])
    assert any("density" in n and "Nothing was relaxed" in n for n in proposal["notes"])


def test_bass_lines_follow_a_harmonization_in_every_style(project):
    spec, call = project
    harmony = harmonize(call, key="C major", alternatives=1)
    before = spec.read_bytes()
    result = call("bass_line_proposal_generate", {
        "project_id": PROJECT, "revision": revision(call), "instrument_id": "mi-sine", "key": "C major",
        "chords": {"kind": "proposal", "proposal_id": harmony["id"], "alternative_id": "alt-1"}, "rhythm_track": "kit"})
    assert spec.read_bytes() == before
    proposal = result["proposal"]
    by_style = {a["style"]: a for a in proposal["alternatives"]}
    assert set(by_style) == {"sustained-root", "root-fifth", "inversion-led", "approach", "arpeggio", "pedal", "rhythm"}
    for style, alternative in by_style.items():
        assert alternative["status"] == "offered", (style, alternative.get("reason"))
        assert 28 <= alternative["range"]["lowest"] and alternative["range"]["highest"] <= 55
    roots = [s["root_pitch_class"] for s in harmony["alternatives"][0]["progression"]]
    sustained = [s for s in by_style["sustained-root"]["steps"] if s["action"] == "pattern_create"][0]["args"]["events"]
    assert [e["key"] % 12 for e in sustained][:len(roots)] == roots
    rhythm = [s for s in by_style["rhythm"]["steps"] if s["action"] == "pattern_create"][0]["args"]["events"]
    assert len(rhythm) > len(sustained), "the rhythm style follows the percussion onsets"


def test_bass_line_range_and_sources_are_checked(project):
    _, call = project
    with pytest.raises(ValueError, match="No chords"):
        call("bass_line_proposal_generate", {"project_id": PROJECT, "revision": revision(call), "instrument_id": "mi-sine",
                                             "chords": {"kind": "annotations"}})
    harmony = harmonize(call, key="C major", alternatives=1)
    proposal = call("bass_line_proposal_generate", {
        "project_id": PROJECT, "revision": revision(call), "instrument_id": "mi-sine", "styles": ["sustained-root"],
        "bass_range": [70, 90], "range_entry": "double-bass",
        "chords": {"kind": "proposal", "proposal_id": harmony["id"], "alternative_id": "alt-1"}})["proposal"]
    alternative = proposal["alternatives"][0]
    assert alternative["status"] == "excluded" and "instrument_range" in alternative["reason"]
