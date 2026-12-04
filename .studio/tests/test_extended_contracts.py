# SPDX-License-Identifier: GPL-3.0-or-later
"""Shared contracts of Mia 0.11: knowledge claims, the creative constraint contract and operation discovery."""
import pytest

from tools import creative_constraints, operations
from tools.intelligence_contracts import CreativeConstraints, OperationDescription, SearchResult
from tools.music_theory import knowledge

NEW_COLLECTIONS = {
    "western-tonal-intervals": "intervals",
    "western-tonal-chord-qualities-extended": "chord-qualities",
    "harmonic-functions-common-practice": "harmonic-functions",
    "cadence-patterns-common-practice": "cadence-patterns",
    "progression-preferences-common-practice": "progression-preferences",
    "voice-leading-conventions-common-practice": "voice-leading-conventions",
    "instrument-ranges": "instrument-ranges",
}


def test_new_collections_state_their_claims_and_sources():
    catalog = {c["id"]: c for c in knowledge.collections()["collections"]}
    for collection, kind in NEW_COLLECTIONS.items():
        item = catalog[collection]
        assert item["kind"] == kind and item["claims"] and item["sources"] and item["assumptions"]
        assert "no table is copied" in item["license"] or collection.startswith("western-tonal-chord")
    # Heuristics say they are heuristics; only interval arithmetic is mathematical.
    assert catalog["progression-preferences-common-practice"]["claims"] == ["stylistic-heuristic"]
    assert "mathematical" not in catalog["voice-leading-conventions-common-practice"]["claims"]
    # The 0.7 collections are byte-identical, so existing Observations stay current.
    for old in ("key-profiles", "western-tonal-chord-qualities", "western-tonal-scales"):
        assert "claims" not in catalog[old]


def test_collection_entries_are_consistent():
    intervals = knowledge.entries("western-tonal-intervals")
    assert intervals["P5"].semitones == 7 and intervals["P5"].consonance == "perfect-consonance"
    assert intervals["P4"].consonance == "contextual"
    qualities = knowledge.entries("western-tonal-chord-qualities-extended")
    assert set(knowledge.entries("western-tonal-chord-qualities")) < set(qualities)
    functions = knowledge.entries("harmonic-functions-common-practice")
    assert functions["major:V7"].root == 7 and functions["major:V7"].function == "dominant"
    assert functions["major:V7/V"].kind == "secondary" and functions["major:V7/V"].target == "V"
    assert all(f.quality in qualities for f in functions.values())
    ranges = knowledge.entries("instrument-ranges")
    assert ranges["double-bass"].practical[0] == 28 and ranges["violin"].extreme[0] == 55


def test_collection_validation_refuses_inconsistent_entries():
    with pytest.raises(ValueError):
        knowledge.InstrumentRangeEntry(id="x", name="x", practical=(20, 90), extreme=(30, 80))
    with pytest.raises(ValueError):
        knowledge.Collection.model_validate({"schema_version": 1, "id": "x", "version": "1.0.0", "kind": "intervals",
                                             "title": "x", "tradition": "x", "assumptions": [], "purpose": "x",
                                             "license": "x", "sources": [{"role": "data", "citation": "x"}],
                                             "entries": [{"id": "a", "name": "a", "semitones": 0, "number": 1,
                                                          "quality": "perfect", "consonance": "ugly"}]})


def test_hard_constraints_filter_and_report_conflicts():
    notes = [{"beat": 0, "duration": 1, "key": 40}, {"beat": .25, "duration": .5, "key": 47}, {"beat": .5, "duration": 1, "key": 52}]
    checks = creative_constraints.check(notes, None, {"key_range": [28, 55], "density": 2,
                                                      "scale": {"tonic_pitch_class": 4, "scale": "major"}})
    outcome = {c["name"]: c["passed"] for c in checks}
    assert outcome == {"key_range": True, "density": False, "scale": True}
    other = creative_constraints.check(notes, None, {"key_range": [60, 72], "density": 2})
    assert creative_constraints.conflicts([checks, other]) == ["density"]
    assert creative_constraints.check([], None, {})[0]["passed"] is False


def test_preferences_are_named_and_bounded():
    assert creative_constraints.weights({"prefer": {"stepwise": 3}}, {"stepwise": 1, "smooth_bass": 2}) == {"stepwise": 3.0, "smooth_bass": 2}
    with pytest.raises(ValueError):
        creative_constraints.weights({"prefer": {"stepwise": 11}}, {})
    with pytest.raises(ValueError):
        CreativeConstraints.model_validate({"prefer": {"beauty": 1}})
    assert CreativeConstraints.model_validate({}).hard.preserve == ["tracks"]


def test_preserve_checks_compare_the_predicted_manifest():
    pattern = {"id": "p", "revision": 1, "events": [{"id": "e", "beat": 0, "duration": 1, "key": 60}]}
    before = {"tracks": [{"id": "t"}], "clips": [{"id": "c", "track": "t", "pattern": "p", "pattern_revision": 1}], "patterns": [pattern]}
    added = {**before, "tracks": [{"id": "t"}, {"id": "new"}],
             "clips": before["clips"] + [{"id": "c2", "track": "new", "pattern": "q", "pattern_revision": 1}]}
    assert all(c["passed"] for c in creative_constraints.preserved(before, added, ["tracks", "melody"], [("p", 1)]))
    moved = {**before, "clips": [{"id": "c", "track": "t", "pattern": "p", "pattern_revision": 1, "start": 4}]}
    assert not creative_constraints.preserved(before, moved, ["tracks"])[0]["passed"]


def test_every_operation_describes_resources_and_failures():
    for name in operations.registry():
        description = OperationDescription.model_validate(operations.describe(name))
        assert description.resources["execution"] in {"inline", "worker"} and description.resources["bound"]
        assert all(f.meaning for f in description.failures)
    mutate = operations.describe("event_edit")
    assert {"stale-revision", "read-only-project"} <= {f["kind"] for f in mutate["failures"]}
    assert operations.describe("analysis_run")["resources"]["cost"] == "bounded"


@pytest.mark.parametrize("query,operation,method", [
    ("BPM", "analysis_run", "tempo-candidates"), ("detect key", "analysis_run", "key-candidates"),
    ("Audio to MIDI", "analysis_run", "note-candidates"), ("pitch tracking", "analysis_run", "pitch-contour"),
    ("what is the LUFS", "analysis_run", "production-mix"), ("onset detection", "analysis_run", "onsets"),
])
def test_operation_search_resolves_aliases_to_canonical_names(query, operation, method):
    result = SearchResult.model_validate(operations.search(query)).model_dump()
    assert any(r["operation"] == operation and r.get("method") == method and r["match"] == "alias" for r in result["results"])
    assert all(r["operation"] in operations.registry() for r in result["results"])


def test_search_falls_back_to_purpose_words_and_needs_text():
    result = operations.search("render stems")["results"]
    assert result and all(r["match"] == "text" for r in result)
    with pytest.raises(ValueError):
        operations.search("  ")


def test_every_alias_points_to_an_existing_operation_or_method():
    from tools.analysis import registry as methods
    for alias, targets in operations.ALIASES.items():
        for name, method in targets:
            assert name in operations.registry(), alias
            assert method is None or method in methods(), alias
