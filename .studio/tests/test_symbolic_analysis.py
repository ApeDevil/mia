# SPDX-License-Identifier: GPL-3.0-or-later
"""Symbolic analysis and motif recognition against planted ground truth in original synthetic material."""
import json

import pytest

from tools import analysis
from tools.analysis_motif import Point, is_trivial
from tools.mia_core import dispatch
from tools.musical_view import build, select

from tests.mi_support import MOTIF, PROJECT, install, manifest, sung

QUERY = {"tracks": ["lead"], "beats": [0, 4]}


def view(value=None):
    return build(json.dumps(value or sung(manifest())).encode(), "0" * 64)


def compute(method, scope=None, value=None, **parameters):
    selected = analysis.get_method(method)
    material = view(value)
    return selected.compute(material, select(material, scope), selected.parameters.model_validate(parameters))


def matches(outcome):
    return {(m["relationship"], m["track"], m["start"]): m for m in outcome.result["matches"]}


def test_planted_motif_variants_are_found_and_classified():
    outcome = compute("motif-recurrence", QUERY)
    assert outcome.status == "ok"
    found = matches(outcome)
    assert set(found) == {("exact", "lead", 16), ("transposed", "lead", 4), ("augmentation", "lead", 20),
                          ("register-displacement", "alt", 4), ("rhythmic-variation", "alt", 8), ("partial", "alt", 12)}
    assert found[("exact", "lead", 16)]["reuse"] == "structural-reuse"
    assert found[("transposed", "lead", 4)]["transposition"] == 5 and found[("transposed", "lead", 4)]["reuse"] == "independent"
    assert found[("augmentation", "lead", 20)]["time_scale"] == 2
    assert found[("register-displacement", "alt", 4)]["pitch_class_shift"] == 0
    partial = found[("partial", "alt", 12)]
    assert (partial["matched"], partial["of"]) == (4, 5) and partial["occurrences"][-1] is None
    # Every occurrence ref points at the exact placed Event; the query itself is not a match.
    assert [ref["event"] for ref in found[("exact", "lead", 16)]["occurrences"]] == [f"m-{i}" for i in range(5)]
    assert {ref["clip"] for ref in found[("exact", "lead", 16)]["occurrences"]} == {"c-motif-2"}
    # The distractor at beat 8 shares only the first pitch and is not reported.
    assert not any(m["start"] == 8 and m["track"] == "lead" for m in outcome.result["matches"])


def test_diatonic_transposition_requires_an_explicit_scale():
    without = compute("motif-recurrence", QUERY)
    assert not any(m["relationship"] == "diatonic-transposition" for m in without.result["matches"])
    scaled = compute("motif-recurrence", QUERY, scale_context={"tonic_pitch_class": 2, "scale": "natural-minor"})
    diatonic = [m for m in scaled.result["matches"] if m["relationship"] == "diatonic-transposition"]
    assert [(m["track"], m["start"], m["scale_step_shift"]) for m in diatonic] == [("alt", 0, 1)]
    assert scaled.result["matches"][0]["relationship"] == "exact"


def test_tolerance_partial_threshold_and_bounds():
    value = manifest()
    answer = next(p for p in value["patterns"] if p["id"] == "answer")
    answer["events"][2]["beat"] = 1.05  # A late onset in the transposed answer.
    strict = matches(compute("motif-recurrence", QUERY, value))
    # Without tolerance the same interval sequence with one moved onset is an order-preserving rhythmic variation.
    assert ("rhythmic-variation", "lead", 4) in strict and ("transposed", "lead", 4) not in strict
    loose = matches(compute("motif-recurrence", QUERY, value, onset_tolerance=.1))
    assert ("transposed", "lead", 4) in loose
    whole = matches(compute("motif-recurrence", QUERY, partial_fraction=1))
    assert not any(kind == "partial" for kind, _, _ in whole)
    assert compute("motif-recurrence", QUERY, maximum_points=10).status == "unsupported"
    assert compute("motif-recurrence", {"tracks": ["lead"], "beats": [0, .6]}).status == "insufficient_evidence"
    narrow = compute("motif-recurrence", QUERY, search={"tracks": ["low"]})
    assert narrow.status == "no_qualifying_result" and narrow.result["matches"] == []
    with pytest.raises(ValueError):
        analysis.get_method("motif-recurrence").parameters.model_validate({"time_scales": [1]})


def repeated_line():
    value = manifest()
    line = [(i * .5, .5, 62 if i % 2 == 0 else 64) for i in range(8)]
    value["patterns"].append({"id": "trill", "revision": 1, "name": "Trill", "duration": 4,
                              "events": [{"id": f"r-{i}", "kind": "note", "beat": b, "duration": d, "key": k, "velocity": 80}
                                         for i, (b, d, k) in enumerate(line)]})
    value["tracks"].append({**value["tracks"][0], "id": "trill-track", "name": "Trill"})
    value["clips"].append({"id": "c-trill", "pattern": "trill", "pattern_revision": 1, "track": "trill-track", "start": 28, "duration": 4})
    return value


def test_trivial_and_self_overlapping_queries_are_flagged():
    value = repeated_line()
    outcome = compute("motif-recurrence", {"tracks": ["trill-track"], "beats": [28, 30]}, value)
    assert outcome.result["query"]["trivial"] and any("trivial" in a for a in outcome.assumptions)
    exact = [m for m in outcome.result["matches"] if m["relationship"] == "exact"]
    assert [m["start"] for m in exact] == [29, 30] and [m["overlaps_query"] for m in exact] == [True, False]
    discovery = compute("motif-discovery", None, value)
    assert discovery.result["excluded_trivial"] > 0
    assert all(p["track"] != "trill-track" for p in discovery.result["patterns"])
    rows = select(view(value), {"tracks": ["lead"], "beats": [0, 4]})
    assert not is_trivial([Point(r) for r in rows])


def test_bounded_discovery_finds_the_planted_motif_and_reports_reuse():
    outcome = compute("motif-discovery")
    first = outcome.result["patterns"][0]
    assert outcome.status == "ok" and first["track"] == "lead" and first["points"] == len(MOTIF)
    assert first["shape"] == [[b - MOTIF[0][0], k - MOTIF[0][2]] for b, _, k in MOTIF]
    assert [(o["start"], o["transposition"], o["reuse"]) for o in first["occurrences"]] == [
        (0, 0, "first"), (4, 5, "independent"), (16, 0, "structural-reuse")]
    truncated = compute("motif-discovery", maximum_pairs=50, window=64, maximum_gap=16, maximum_span=32)
    assert truncated.result["truncated"] and any("incomplete" in a for a in truncated.assumptions)


def test_chords_and_authored_harmony_disagreements_keep_evidence():
    chords = compute("chord-candidates", {"tracks": ["keys"]})
    named = [(s["start"], s["candidates"][0]["root"], s["candidates"][0]["quality"]) for s in chords.result["spans"] if s["status"] == "ok"]
    assert named == [(16, "D", "min"), (20, "D", "min"), (24, "G", "min"), (28, "G", "min")]
    assert all(s["status"] == "no-material" for s in chords.result["spans"] if s["start"] < 16)
    value = manifest()
    value["harmony"][4] = "DmC"
    comparison = compute("harmony-comparison", None, value)
    spans = comparison.result["spans"]
    assert [s["authored"] for s in spans] == value["harmony"]  # Labels are never rewritten.
    assert spans[4]["comparison"] == "unparsed" and spans[4]["reason"]
    differs = [s for s in spans if s["comparison"] == "differs"]
    assert differs and all({"estimate", "authored_rank", "chord_tone_weight", "missing_chord_tones"} <= set(s) for s in differs)
    assert any("aligned to equal spans" in a for a in comparison.assumptions)
    rhythm = compute("harmonic-rhythm")
    assert rhythm.result["changes"] == [4, 8, 12, 20, 24, 28]
    assert [s["changes"] for s in rhythm.result["sections"]] == [3, 3]


def test_micro_and_macro_profiles():
    kit = compute("rhythm-profile", {"tracks": ["kit"]}).result["tracks"]["kit"]
    assert kit["metric_positions"] == {"beat": 12, "downbeat": 4, "eighth-offbeat": 16}
    assert compute("rhythm-profile", {"tracks": ["kit"]}, include_triggers=False).status == "not_applicable"
    dynamics = compute("dynamics").result
    assert dynamics["tracks"]["keys"]["highest"] == 60 and "voice-line" not in dynamics["tracks"]
    sections = compute("section-profile").result["sections"]
    assert [s["section"] for s in sections] == ["mi-a", "mi-b"]
    assert sections[0]["triggers"] == 32 and sections[1]["triggers"] == 0
    assert sections[1]["peak_sounding_pitched"] > sections[0]["peak_sounding_pitched"]
    pair = compute("section-similarity").result["pairs"][0]
    assert pair["sections"] == ["mi-a", "mi-b"] and 0 <= pair["pitch_class_cosine"] <= 1
    assert pair["shared_pattern_families"] == pytest.approx(2 / 8)
    sung_register = compute("register", {"tracks": ["voice-line"]}).result["tracks"]["voice-line"]
    assert (sung_register["lowest"], sung_register["highest"]) == (62, 65)


def test_unpitched_material_and_ambiguous_tonality():
    keys = compute("key-candidates", {"tracks": ["keys"]}, minimum_occurrences=3)
    assert keys.status == "ok" and keys.result["candidates"][0]["key"] == "D minor"
    forced = compute("key-candidates", {"tracks": ["keys"]}, minimum_occurrences=3, ambiguity_margin=1)
    assert forced.status == "ambiguous" and forced.result["candidates"] and forced.reason
    value = manifest()
    # An evenly spread chromatic line gives no meaningful key ranking.
    value["patterns"].append({"id": "chromatic", "revision": 1, "name": "Chromatic", "duration": 12, "events": [
        {"id": f"c-{i}", "kind": "note", "beat": i, "duration": 1, "key": 60 + i, "velocity": 80} for i in range(12)]})
    value["tracks"].append({**value["tracks"][0], "id": "chroma", "name": "Chromatic"})
    value["clips"].append({"id": "c-chroma", "pattern": "chromatic", "pattern_revision": 1, "track": "chroma", "start": 0, "duration": 12})
    flat = compute("key-candidates", {"tracks": ["chroma"]}, value)
    assert flat.status == "insufficient_evidence" and flat.result["candidates"] == []
    assert compute("chord-candidates", {"tracks": ["kit"]}).status == "not_applicable"


def test_symbolic_methods_run_through_core_with_typed_observations(tmp_path, monkeypatch):
    install(tmp_path, monkeypatch, sung(manifest()))
    from tools.intelligence_contracts import ObservationResult
    # Audio-subject methods (0.11) read recordings, not the score; tests/test_acoustic_intelligence.py runs them.
    for method in [m["id"] for m in dispatch("analysis_methods", {})["methods"] if m["subject"] == "score"]:
        result = dispatch("analysis_run", {"project_id": PROJECT, "method": method, "scope": QUERY if method == "motif-recurrence" else {}})
        ObservationResult.model_validate(result)
        expected = {"unavailable"} if method in {"realization", "production-mix"} else {"ok", "no_qualifying_result", "not_applicable"}
        assert result["observation"]["status"] in expected, method  # No render exists for the acoustic method.
    # The search space is a dependency: changing material outside the query makes a recurrence stale.
    observation = dispatch("analysis_run", {"project_id": PROJECT, "method": "motif-recurrence", "scope": QUERY})["observation"]
    revision = dispatch("composition_inspect", {"project_id": PROJECT})["revision"]
    dispatch("clip_move", {"project_id": PROJECT, "revision": revision, "clip_id": "c-answer", "changes": {"start": 12}})
    currency = dispatch("analysis_inspect", {"project_id": PROJECT, "observation_id": observation["id"]})["currency"]
    assert currency["status"] == "stale" and "timing" in currency["changed"]


def test_legacy_harmony_off_the_bar_grid_is_insufficient_evidence(tmp_path, monkeypatch):
    from tests.mi_support import install, manifest
    value = manifest()
    value["harmony"] = ["Dm", "Gm", "A", "Dm", "C"]  # Five labels over 32 beats: 6.4 beats each.
    install(tmp_path, monkeypatch, value)
    from tools.mia_core import dispatch
    observation = dispatch("analysis_run", {"project_id": "MI-SYNTH", "method": "harmony-comparison"})["observation"]
    assert observation["status"] == "insufficient_evidence" and "whole bars" in observation["reason"]
    assert observation["result"]["spans"]  # The per-span comparison is still shown.
