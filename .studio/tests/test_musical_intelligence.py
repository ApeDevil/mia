# SPDX-License-Identifier: GPL-3.0-or-later
"""Musical Intelligence foundation: operation catalogue, knowledge core, musical view and evidence."""
import json
import re
from pathlib import Path

import pytest

from tools import analysis, composition_ops, operations
from tools.mia_core import dispatch
from tools.music_theory import chords, interval, keys, knowledge, pcset, pitch
from tools.musical_view import build, inspect_view, select

from tests.mi_support import MOTIF, PROJECT, install, manifest, sung

# The 0.6.0-alpha dispatcher inventory. Every one of these names must stay callable.
LEGACY = set("""add_sound assets audio_clip_add audio_clip_duplicate audio_clip_edit audio_clip_remove audio_clip_split
audio_instrument_create audio_instrument_replace audio_list audio_measure audio_segments audio_segments_edit
audio_slice_sample audio_track_create audio_transform audio_waveform clip_duplicate clip_move clip_place clip_remove
clip_resize clip_unique clip_update clip_update_many composition_diff composition_inspect composition_migrate
composition_redo composition_undo coverage create event_add event_duplicate event_edit event_remove experiments
graph_compile graph_fork graph_inspect graph_instrument_create graph_instrument_replace graph_instrument_revisions
graph_list graph_preset_list graph_preset_save graph_registry graph_render graph_sample_assign graph_save
graph_sound_inspect graph_sound_preview graph_sound_save graph_sounds graph_sweep instrument_track_assign
instrument_track_create job jobs library library_summary masters pattern_create pattern_duplicate pattern_edit
pattern_inspect preview production_review profiles project project_catalog projects recent_sounds render sound
stem_monitor_manifest sweep track_mix_edit variant vocal_capabilities vocal_ensemble_add vocal_ensemble_edit
vocal_ensemble_remove vocal_lyrics_add vocal_lyrics_edit vocal_lyrics_remove vocal_note_add vocal_note_edit
vocal_note_remove vocal_part_create vocal_phrase_add vocal_phrase_audition vocal_phrase_duplicate vocal_phrase_edit
vocal_phrase_remove vocal_take_inspect vocal_take_retain vocal_take_select vocal_track_add vocal_track_edit
vocal_track_remove vocal_voice_assign voice_add voice_audition""".split())

INTELLIGENCE = {"operations", "operation_describe", "analysis_methods", "knowledge_collections", "musical_view",
                "analysis_run", "analysis_inspect", "analysis_pin", "composition_apply", "pattern_derive", "annotation_add",
                "annotation_edit", "annotation_remove", "track_context_set", "annotation_status", "proposal_generate",
                "proposal_list", "proposal_inspect", "proposal_preview", "proposal_apply", "proposal_reject"}


def test_operation_registry_matches_dispatcher_and_clients():
    table = operations.registry()
    assert len(LEGACY) == 104 and LEGACY <= set(table)
    assert set(composition_ops.OPERATIONS) <= set(table)
    assert composition_ops.EDIT_ACTIONS <= set(table)
    for operation in table.values():
        assert callable(operation.function()), operation.name
        assert operation.purpose.endswith(".") and operation.effect in operations.Effect
        if operation.bind:
            assert operation.target == "composition_ops:mutate"
            assert operation.name in composition_ops.OPERATIONS
    # Every operation name the browser sends must be registered.
    ui = Path(__file__).parents[1] / "mia-ui"
    sent = set()
    for file in ui.glob("*.js"):
        sent |= set(re.findall(r"""(?:call|op|operation|api)\(\s*['"]([a-z_]+)['"]""", file.read_text()))
    assert sent and sent <= set(table), sent - set(table)
    with pytest.raises(ValueError, match="Unknown Mia operation"):
        dispatch("no_such_operation", {})


def test_catalogue_reports_contract_coverage_honestly():
    result = dispatch("operations", {})
    assert result["count"] == len(operations.registry())
    assert sum(result["coverage"].values()) == result["count"]
    by_name = {item["name"]: item for item in result["operations"]}
    for name in INTELLIGENCE:
        assert by_name[name]["contract"] == "complete", name
    for name in ("pattern_create", "event_edit", "clip_place", "composition_undo", "composition_inspect"):
        assert by_name[name]["contract"] == "complete"
    assert by_name["render"]["contract"] == "untyped"  # Incomplete coverage is visible, not hidden.
    assert by_name["voice_audition"]["availability"] == "optional-voice-runtime"
    described = dispatch("operation_describe", {"name": "analysis_run"})
    assert described["arguments_schema"]["properties"]["method"] and described["result_schema"]
    mutating = dispatch("operations", {"effect": "mutate"})
    assert mutating["count"] and all(item["effect"] == "mutate" for item in mutating["operations"])
    with pytest.raises(ValueError, match="Invalid arguments"):
        dispatch("operations", {"effect": "explode"})


def test_contract_gate_rejects_before_the_transaction(tmp_path, monkeypatch):
    folder = install(tmp_path, monkeypatch)
    spec = folder / "Composition/project.json"
    before = spec.read_bytes()
    revision = dispatch("composition_inspect", {"project_id": PROJECT})["revision"]
    with pytest.raises(ValueError, match="Invalid arguments for event_edit"):
        dispatch("event_edit", {"project_id": PROJECT, "revision": revision, "pattern_id": "motif",
                                "event_id": "m-0", "changes": {"key": "62"}})
    with pytest.raises(ValueError, match="Invalid arguments for clip_move"):
        dispatch("clip_move", {"project_id": PROJECT, "revision": revision, "clip_id": "c-other",
                               "changes": {"start": 4}, "unexpected": True})
    assert spec.read_bytes() == before
    state = dispatch("event_edit", {"project_id": PROJECT, "revision": revision, "pattern_id": "motif",
                                    "event_id": "m-0", "changes": {"velocity": 70}})
    from tools.composition_contracts import CompositionState
    CompositionState.model_validate(state)


def test_knowledge_collections_are_versioned_with_sources():
    catalog = dispatch("knowledge_collections", {})["collections"]
    assert {"key-profiles", "western-tonal-chord-qualities", "western-tonal-scales"} <= {c["id"] for c in catalog}
    # The 0.7 collections keep their exact content (and so their digests) when 0.11 collections are added.
    assert knowledge.reference("western-tonal-chord-qualities")["version"] == "1.0.0"
    for item in catalog:
        assert re.fullmatch(r"\d+\.\d+\.\d+", item["version"]) and item["sources"] and item["tradition"]
        assert item["digest"] == knowledge.reference(item["id"])["digest"]
    scales = knowledge.entries("western-tonal-scales")
    assert scales["major"].steps == (0, 2, 4, 5, 7, 9, 11)
    assert scales["harmonic-minor"].steps == (0, 2, 3, 5, 7, 8, 11)
    profiles = knowledge.entries("key-profiles")
    assert profiles["krumhansl-kessler-1982"].major[0] == 6.35
    assert set(profiles) == {"krumhansl-kessler-1982", "temperley-kostka-payne-2007"}


def test_pitch_interval_and_set_concepts_stay_distinct():
    assert pitch.nominal_frequency(69) == 440 and round(pitch.nominal_frequency(60), 2) == 261.63
    assert round(pitch.cents_between(446.0, 440), 1) == 23.4
    fsharp, gflat = pitch.parse_spelling("F#4"), pitch.parse_spelling("Gb4")
    assert fsharp.midi == gflat.midi == 66 and str(fsharp) != str(gflat)
    c4 = pitch.parse_spelling("C4")
    assert interval.spelled_interval(c4, fsharp) == "A4" and interval.spelled_interval(c4, gflat) == "d5"
    assert interval.IntervalSize(semitones=-7).interval_class == 5
    assert interval.contour([60, 62, 62, 59]) == "URD"
    assert str(pitch.spell_in_scale(61, pitch.parse_spelling("D"), (0, 2, 3, 5, 7, 8, 11))) == "C#4"
    assert str(pitch.spell_in_scale(70, pitch.parse_spelling("D"), (0, 2, 3, 5, 7, 8, 10))) == "Bb4"
    assert pcset.prime_form([0, 4, 7]) == pcset.prime_form([2, 5, 9]) == [0, 3, 7]
    assert pcset.prime_form([0, 1, 4, 6]) == [0, 1, 4, 6] and pcset.prime_form([0, 1, 3, 7]) == [0, 1, 3, 7]
    assert pcset.interval_vector([0, 4, 7]) == [0, 0, 1, 1, 1, 0]


@pytest.mark.parametrize("label, root, quality, bass, classes", [
    ("Dm", "D", "min", None, [2, 5, 9]), ("Bbmaj7", "Bb", "maj7", None, [2, 5, 9, 10]),
    ("A7", "A", "7", None, [1, 4, 7, 9]), ("Dm/C", "D", "min", "C", [2, 5, 9]),
    ("F#m7b5", "F#", "hdim7", None, [0, 4, 6, 9]), ("D:min/C", "D", "min", "C", [2, 5, 9]),
    ("Bb:maj7", "Bb", "maj7", None, [2, 5, 9, 10]), ("C", "C", "maj", None, [0, 4, 7])])
def test_chord_symbols_parse_harte_and_lead_sheet(label, root, quality, bass, classes):
    parsed, reason = chords.parse_chord(label)
    assert reason is None
    assert (str(parsed.root), parsed.quality, parsed.bass and str(parsed.bass), parsed.pitch_classes) == (root, quality, bass, classes)


@pytest.mark.parametrize("label", ["DmC", "Xx", "", "H7", "C(add9)?"])
def test_unparseable_chord_labels_are_reported_not_guessed(label):
    parsed, reason = chords.parse_chord(label)
    assert parsed is None and reason


def test_key_profiles_rank_scales_and_report_ambiguity():
    major = [0] * 12
    for step in (0, 2, 4, 5, 7, 9, 11):
        major[step] = 1
    major[0] = major[7] = 2
    for profile in keys.profile_ids():
        top = keys.key_candidates(major, profile)[0]
        assert (top["key"], top["mode"]) == ("C major", "major")
    assert keys.key_candidates([1] * 12) == [] and keys.key_candidates([0] * 12) == []
    assert keys.parse_key("D minor")[0] == {"tonic": "D", "tonic_pitch_class": 2, "mode": "minor"}
    assert keys.parse_key("f#m")[0]["tonic_pitch_class"] == 6 and keys.parse_key("test")[0] is None


def test_musical_view_preserves_every_source_identity(tmp_path, monkeypatch):
    install(tmp_path, monkeypatch, sung(manifest()))
    view = inspect_view(PROJECT)
    rows = view["occurrences"]
    motif = [r for r in rows if r["ref"].get("pattern") == "motif"]
    # One Pattern Event placed twice keeps one Event identity and two occurrence identities.
    assert {r["ref"]["clip"] for r in motif} == {"c-motif-1", "c-motif-2"}
    assert sorted(r["ref"]["event"] for r in motif) == sorted([f"m-{i}" for i in range(5)] * 2)
    assert {r["beat"] for r in motif if r["ref"]["event"] == "m-4"} == {2, 18}
    sung_rows = [r for r in rows if r["ref"]["kind"] == "vocal-note"]
    assert [(r["ref"]["note"], r["ref"]["syllable"], r["beat"], r["key"]) for r in sung_rows] == [("v1", "s1", 24, 62), ("v2", "s2", 25, 65)]
    assert all(r["kind"] == "trigger" for r in rows if r["ref"]["track"] == "kit")
    assert view["authored_context"] == {"key": "D minor", "harmony": manifest()["harmony"], "annotations": []}
    assert {t["id"]: t["context"]["pitchedness"] for t in view["tracks"]}["kit"] == "unknown"
    assert not any(t["context"]["declared"] for t in view["tracks"])
    section = inspect_view(PROJECT, scope={"section": "mi-a", "tracks": ["lead"]})
    assert {r["ref"]["clip"] for r in section["occurrences"]} == {"c-motif-1", "c-answer", "c-other"}
    with pytest.raises(ValueError, match="Unknown section"):
        inspect_view(PROJECT, scope={"section": "nope"})


def test_legacy_scores_are_viewed_without_migration():
    raw = (Path(__file__).parent / "fixtures/procedural-reference/Composition/project.json").read_bytes()
    view = build(raw, "0" * 64)
    assert view["source"]["schema_version"] == 1
    assert {r["ref"]["kind"] for r in view["occurrences"]} == {"legacy-note"}
    assert view["authored_context"]["key"] == "test"


def run(method, scope=None, **parameters):
    return dispatch("analysis_run", {"project_id": PROJECT, "method": method, "scope": scope or {}, "parameters": parameters})


def test_observations_carry_category_status_and_assumptions(tmp_path, monkeypatch):
    install(tmp_path, monkeypatch)
    catalog = {m["id"]: m for m in dispatch("analysis_methods", {})["methods"]}
    assert catalog["key-candidates"]["category"] == "estimated"
    assert catalog["key-candidates"]["score"]["probability"] is False
    assert catalog["melodic-intervals"]["category"] == "derived"
    result = run("key-candidates")
    observation = result["observation"]
    assert observation["category"] == "estimated" and observation["status"] == "ok"
    top = observation["result"]["candidates"][0]
    assert top["key"] == "D minor" and observation["result"]["authored"]["agrees_with_top"]
    assert any("trigger events are not pitched" in a for a in observation["assumptions"])
    assert any("no authored pitchedness" in a for a in observation["assumptions"])
    assert observation["dependencies"]["knowledge"][0]["id"] == "key-profiles"
    assert result["cache"] == "miss" and run("key-candidates")["cache"] == "hit"
    short = run("key-candidates", {"occurrences": [{"kind": "pattern-event", "track": "lead", "clip": "c-motif-1",
                                                     "pattern": "motif", "pattern_revision": 1, "event": "m-0"}]})
    assert short["observation"]["status"] == "insufficient_evidence" and short["observation"]["result"]["candidates"] == []
    drums = run("melodic-intervals", {"tracks": ["kit"]})
    assert drums["observation"]["status"] == "not_applicable"
    excluded = run("register", {"tracks": ["lead"]}, unknown_pitchedness="exclude")
    assert excluded["observation"]["status"] == "not_applicable"
    intervals = run("melodic-intervals", {"tracks": ["lead"], "beats": [0, 4]})["observation"]
    steps = intervals["result"]["tracks"]["lead"]["steps"]
    assert [s["semitones"] for s in steps] == [b - a for (_, _, a), (_, _, b) in zip(MOTIF, MOTIF[1:])]
    assert steps[0]["from"]["event"] == "m-0" and intervals["result"]["tracks"]["lead"]["contour"] == "UDDU"
    with pytest.raises(ValueError, match="Invalid parameters"):
        run("key-candidates", profile=3)
    with pytest.raises(ValueError, match="Unknown analysis method"):
        run("nothing")
    assert run("key-candidates", profile="no-profile")["observation"]["status"] == "unsupported"


def revision():
    return dispatch("composition_inspect", {"project_id": PROJECT})["revision"]


def latest(state, pattern):
    return max(p["revision"] for p in state["project"]["patterns"] if p["id"] == pattern)


def currency(observation_id):
    return dispatch("analysis_inspect", {"project_id": PROJECT, "observation_id": observation_id})["currency"]


def test_staleness_follows_only_relevant_inputs(tmp_path, monkeypatch):
    install(tmp_path, monkeypatch)
    key = run("key-candidates")["observation"]["id"]
    steps = run("melodic-intervals", {"tracks": ["lead"]})["observation"]["id"]
    register = run("register", {"tracks": ["low"]})["observation"]["id"]
    # A mix edit changes no symbolic input.
    dispatch("track_mix_edit", {"project_id": PROJECT, "revision": revision(), "track_id": "lead", "changes": {"gain_db": -9}})
    assert currency(key)["status"] == currency(steps)["status"] == "current"
    # A velocity edit changes neither duration-weighted key estimation nor intervals.
    state = dispatch("event_edit", {"project_id": PROJECT, "revision": revision(), "pattern_id": "motif",
                                    "event_id": "m-1", "changes": {"velocity": 40}})
    dispatch("clip_update_many", {"project_id": PROJECT, "revision": state["revision"], "clip_ids": ["c-motif-1", "c-motif-2"],
                                  "pattern_revision": latest(state, "motif")})
    assert currency(key)["status"] == "current" and currency(steps)["status"] == "current"
    assert run("key-candidates")["cache"] == "hit"  # Same identity although the revision changed.
    # A pitch edit invalidates interval analysis and the key estimate, not the untouched bass register.
    state = dispatch("event_edit", {"project_id": PROJECT, "revision": revision(), "pattern_id": "motif",
                                    "event_id": "m-1", "changes": {"key": 66}})
    dispatch("clip_update_many", {"project_id": PROJECT, "revision": state["revision"], "clip_ids": ["c-motif-1", "c-motif-2"],
                                  "pattern_revision": latest(state, "motif")})
    stale = currency(steps)
    assert stale["status"] == "stale" and "pitch" in stale["changed"] and "timing" not in stale["changed"]
    assert currency(key)["status"] == "stale" and currency(register)["status"] == "current"
    # Undo restores the inputs, so the original observations are current again.
    dispatch("composition_undo", {"project_id": PROJECT, "revision": revision()})
    assert currency(steps)["status"] == "current"
    # Removing material in an explicit occurrence scope leaves the observation unresolved, not retargeted.
    ref = {"kind": "pattern-event", "track": "lead", "clip": "c-other", "pattern": "other", "pattern_revision": 1, "event": "x-0"}
    pointed = run("register", {"occurrences": [ref]})["observation"]["id"]
    dispatch("clip_remove", {"project_id": PROJECT, "revision": revision(), "clip_id": "c-other"})
    assert currency(pointed)["status"] == "unresolved"


def test_knowledge_change_invalidates_dependent_methods(tmp_path, monkeypatch):
    install(tmp_path, monkeypatch)
    key = run("key-candidates")["observation"]["id"]
    steps = run("melodic-intervals")["observation"]["id"]
    original = knowledge.reference
    monkeypatch.setattr(knowledge, "reference", lambda cid: {**original(cid), "digest": "f" * 64} if cid == "key-profiles" else original(cid))
    assert currency(key) == {**currency(key), "status": "stale", "changed": ["knowledge:key-profiles"]}
    assert currency(steps)["status"] == "current"


def test_historical_revision_and_pinning_do_not_touch_the_score(tmp_path, monkeypatch):
    folder = install(tmp_path, monkeypatch)
    first = revision()
    dispatch("clip_move", {"project_id": PROJECT, "revision": first, "clip_id": "c-other", "changes": {"start": 12}})
    old = dispatch("musical_view", {"project_id": PROJECT, "revision": first, "include_occurrences": False})
    assert old["source"]["revision"] == first and old["source"]["project_revision"] == 1
    with pytest.raises(ValueError, match="Unknown composition revision"):
        dispatch("musical_view", {"project_id": PROJECT, "revision": "a" * 64})
    observation = run("key-candidates")["observation"]
    spec = folder / "Composition/project.json"
    before = spec.read_bytes()
    pinned = dispatch("analysis_pin", {"project_id": PROJECT, "observation_id": observation["id"]})
    assert pinned["pinned"] and spec.read_bytes() == before
    retained = folder / f"Review/Analysis/{observation['id']}.json"
    assert json.loads(retained.read_text()) == observation
    assert dispatch("analysis_pin", {"project_id": PROJECT, "observation_id": observation["id"]})["pinned"]
    for cached in (tmp_path / ".studio/.cache/mia/observations").iterdir():
        cached.unlink()
    assert dispatch("analysis_inspect", {"project_id": PROJECT, "observation_id": observation["id"]})["cache"] == "pinned"


NEW = INTELLIGENCE | {"annotation_migrate_legacy", "realization", "proposal_preview_storage", "proposal_preview_prune", "analysis_evidence"}
# Creative Experience (0.8): presentation metadata that never enters the score.
NEW |= {"presentation_inspect", "presentation_edit"}
# Musical Expression (0.9): Performances, capabilities and layered identities.
NEW |= {"performance_parameters", "performance_list", "performance_status", "performance_view", "instrument_capabilities",
        "project_identity", "performance_create", "performance_edit", "performance_duplicate", "performance_remove",
        "performance_select", "directive_add", "directive_edit", "directive_remove"}
# Section Append, ported from the workstation's local additions in 0.9.
NEW |= {"section_append", "performance_proposal_generate", "performance_proposal_styles"}
# Production architecture (0.10): intent-keyed expressive take selection.
NEW |= {"vocal_take_unselect", "production_create", "production_edit", "production_duplicate", "production_remove",
        "production_select", "production_processors", "production_storage", "production_storage_prune", "production_passage",
        "production_processor_response"}
# Mastering (T2) and Production automation (T1).
NEW |= {"production_master_report", "production_master_references", "production_automation_parameters", "production_audition"}
# Production Intelligence (T3).
NEW |= {"production_proposal_generate", "production_proposal_kinds", "production_proposal_verify"}
# Extended Intelligence (0.11).
NEW |= {"operation_search", "transcription_proposal_generate", "harmonization_proposal_generate",
        "bass_line_proposal_generate", "creative_proposal_styles", "directives_add"}
# Musical Time (0.12).
NEW |= {"time_describe", "time_convert", "time_grid", "time_snap", "time_preview", "tempo_point_set", "tempo_point_remove",
        "meter_point_set", "meter_point_remove", "pickup_set"}
# Native Graph Instruments (0.13).
NEW |= {"native_instrument_create", "native_instrument_edit", "native_instrument_duplicate", "native_instrument_revisions",
        "native_audition"}
# Render & Analysis Efficiency (0.14.1).
NEW |= {"production_charts"}
# Interactive Playhead (0.15).
NEW |= {"playback_timing"}
# Musical keyboard controller (#37).
NEW |= {"knowledge_scales"}
# Sample Lab monitoring (#43): actual Instruments for an extracted melody, realized offline.
NEW |= {"melody_instruments", "melody_audition"}
# Live Instruments in the Keyboard (#58): the live capability of pitched Instruments and a prepared sampled program.
NEW |= {"live_instruments", "live_instrument_prepare"}
# Honest job states (#83): cancel a queued render.
NEW |= {"job_cancel"}
# Deferred attribution (#194): creator profile, project credit defaults and confirmed credits outside the score.
NEW |= {"creator_profile_inspect", "creator_profile_edit", "credits_inspect", "credit_settings_edit", "credits_confirm"}
# Credits in Review (#197): the credits of one render's material and bulk exceptions for a selection.
NEW |= {"output_credits", "credit_exceptions_edit"}
# Final credits (#198): one confirmation of a render's original credits and the checks of its intended output.
NEW |= {"output_finalize", "output_credits_confirm"}
# One Beat Track per beat (2026-12-20): a kit Instrument plays several graph Sound Objects, one per trigger key.
NEW |= {"graph_kit_create"}


def test_every_new_operation_has_a_complete_contract():
    """Incremental typing: every operation added since 0.6.0-alpha declares arguments and results."""
    assert len(NEW) == 102 and not (NEW & LEGACY)
    assert {name for name in NEW if operations.get(name).contract != "complete"} == set()
    assert set(operations.registry()) == LEGACY | NEW


def test_actual_results_match_their_declared_contracts(tmp_path, monkeypatch):
    """The declared result schemas describe what the executable operations really return."""
    install(tmp_path, monkeypatch)

    def call(name, args):
        result = dispatch(name, args)
        operations.get(name).result.model_validate(result)
        return result

    rev = lambda: dispatch("composition_inspect", {"project_id": PROJECT})["revision"]
    call("operations", {})
    call("operation_describe", {"name": "proposal_apply"})
    call("analysis_methods", {})
    call("knowledge_collections", {})
    call("musical_view", {"project_id": PROJECT})
    observation = call("analysis_run", {"project_id": PROJECT, "method": "key-candidates"})["observation"]
    call("analysis_inspect", {"project_id": PROJECT, "observation_id": observation["id"]})
    call("analysis_pin", {"project_id": PROJECT, "observation_id": observation["id"]})
    call("analysis_evidence", {"project_id": PROJECT})
    call("realization", {"project_id": PROJECT})  # Unavailable without a render; still the declared shape.
    call("track_context_set", {"project_id": PROJECT, "revision": rev(), "track_id": "kit", "pitchedness": "unpitched"})
    added = call("annotation_add", {"project_id": PROJECT, "revision": rev(), "annotation": {
        "kind": "comment", "target": {"type": "section", "section": "mi-a"}, "value": {"text": "Opening statement"},
        "provenance": {"source": "agent", "agent": "Contract test"}}})
    call("annotation_edit", {"project_id": PROJECT, "revision": rev(), "annotation_id": added["changed"]["id"],
                             "changes": {"value": {"text": "Opening"}}})
    call("annotation_status", {"project_id": PROJECT})
    call("annotation_remove", {"project_id": PROJECT, "revision": rev(), "annotation_id": added["changed"]["id"]})
    preview = call("annotation_migrate_legacy", {"project_id": PROJECT, "revision": rev()})
    call("annotation_migrate_legacy", {"project_id": PROJECT, "revision": rev(), "apply": True,
                                       "preview_token": preview["preview_token"]})
    call("pattern_derive", {"project_id": PROJECT, "revision": rev(), "pattern_id": "motif", "mode": "family",
                            "events": [{"kind": "note", "beat": 0, "duration": 1, "key": 62, "velocity": 80}]})
    call("composition_apply", {"project_id": PROJECT, "revision": rev(), "steps": [
        {"action": "pattern_create", "args": {"name": "Contract", "duration": 4}}]})
    generated = call("proposal_generate", {"project_id": PROJECT, "revision": rev(), "pattern_id": "motif",
                                           "transformations": [{"kind": "retrograde"}]})
    proposal = generated["proposal"]["id"]
    call("proposal_list", {"project_id": PROJECT})
    call("proposal_inspect", {"project_id": PROJECT, "proposal_id": proposal})
    decision = {"decided_by": "contract test", "channel": "cli"}
    call("proposal_apply", {"project_id": PROJECT, "proposal_id": proposal, "alternative_id": "alt-1",
                            "revision": rev(), "decision": decision})
    second = call("proposal_generate", {"project_id": PROJECT, "revision": rev(), "pattern_id": "answer",
                                        "transformations": [{"kind": "inversion"}]})
    call("proposal_reject", {"project_id": PROJECT, "proposal_id": second["proposal"]["id"], "decision": decision})
    call("proposal_preview_storage", {"project_id": PROJECT})
    call("proposal_preview_prune", {"project_id": PROJECT, "scope": "unreferenced"})


def test_changed_implementation_never_serves_an_older_cached_result(tmp_path, monkeypatch):
    install(tmp_path, monkeypatch)
    from tools import analysis
    first = dispatch("analysis_run", {"project_id": PROJECT, "method": "key-candidates"})
    assert dispatch("analysis_run", {"project_id": PROJECT, "method": "key-candidates"})["cache"] == "hit"
    monkeypatch.setattr(analysis, "_implementation", lambda source: "changed code")
    again = dispatch("analysis_run", {"project_id": PROJECT, "method": "key-candidates"})
    assert again["cache"] == "miss" and again["observation"]["id"] != first["observation"]["id"]
