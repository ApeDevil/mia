# SPDX-License-Identifier: GPL-3.0-or-later
"""pattern_derive, composition_apply batches, annotations and Track context."""
import json

import pytest

from tools import composition_ops
from tools.composition import read_project
from tools.mia_core import dispatch

from tests.mi_support import MOTIF, PROJECT, install, manifest


@pytest.fixture
def workspace(tmp_path, monkeypatch):
    return install(tmp_path, monkeypatch)


def state():
    return dispatch("composition_inspect", {"project_id": PROJECT})


def call(operation, **args):
    return dispatch(operation, {"project_id": PROJECT, "revision": state()["revision"], **args})


def versions(value, pattern):
    return sorted(p["revision"] for p in value["patterns"] if p["id"] == pattern)


def derived(transpose=0, keep=True):
    return [{**({"id": f"m-{i}"} if keep else {}), "kind": "note", "beat": b, "duration": d, "key": k + transpose, "velocity": 90}
            for i, (b, d, k) in enumerate(MOTIF)]


def test_pattern_derive_revision_preserves_event_identities(workspace):
    events = derived(-12)
    events[4].pop("id")  # A replaced Event gets a new identity.
    result = call("pattern_derive", pattern_id="motif", mode="revision", events=events)
    pattern = result["changed"]
    assert pattern["revision"] == 2 and [e["id"] for e in pattern["events"][:4]] == ["m-0", "m-1", "m-2", "m-3"]
    assert pattern["events"][4]["id"] not in {f"m-{i}" for i in range(5)}
    assert pattern["derived_from"]["event_map"]["m-0"] == "m-0"
    assert versions(result["project"], "motif") == [1, 2]
    assert [d["type"] for d in result["diff"]].count("event_key_changed") == 4
    # Clips stay pinned until explicitly updated.
    assert {c["pattern_revision"] for c in result["project"]["clips"] if c["pattern"] == "motif"} == {1}


def test_pattern_derive_family_issues_new_identities(workspace):
    result = call("pattern_derive", pattern_id="motif", mode="family", events=derived(7), name="Motif up a fifth")
    pattern = result["changed"]
    assert pattern["id"] != "motif" and pattern["revision"] == 1 and pattern["name"] == "Motif up a fifth"
    assert not {e["id"] for e in pattern["events"]} & {f"m-{i}" for i in range(5)}
    assert set(pattern["derived_from"]["event_map"]) == {f"m-{i}" for i in range(5)}
    with pytest.raises(ValueError, match="belong to the source"):
        call("pattern_derive", pattern_id="motif", mode="revision", events=[{**derived()[0], "id": "x-0"}])
    with pytest.raises(ValueError, match="only once"):
        call("pattern_derive", pattern_id="motif", mode="revision", events=[derived()[0], derived()[0]])


def test_batch_is_one_revision_one_undo_and_one_diff(workspace):
    before = state()
    steps = [
        {"action": "pattern_derive", "args": {"pattern_id": "motif", "mode": "family", "events": derived(2), "name": "Sequence"}},
        {"action": "clip_place", "args": {"pattern": {"$ref": [0, "id"]}, "track": "keys", "start": 0}},
        {"action": "event_edit", "args": {"pattern_id": "motif", "event_id": "m-4", "changes": {"key": 70}}},
        # A second change to the same family amends the pending revision instead of allocating another.
        {"action": "event_edit", "args": {"pattern_id": "motif", "event_id": "m-3", "changes": {"velocity": 50}}},
        {"action": "clip_update_many", "args": {"clip_ids": ["c-motif-1", "c-motif-2"], "pattern_revision": 2}},
        # A family created in this batch is amended in place too.
        {"action": "event_edit", "args": {"pattern_id": {"$ref": [0, "id"]}, "event_id": {"$ref": [0, "events.0.id"]}, "changes": {"velocity": 30}}},
        {"action": "track_context_set", "args": {"track_id": "kit", "roles": ["percussion"], "pitchedness": "unpitched"}},
    ]
    result = dispatch("composition_apply", {"project_id": PROJECT, "revision": before["revision"], "steps": steps})
    project = result["project"]
    new = result["changed"][0]["id"]
    assert project["revision"] == before["project"]["revision"] + 1
    assert versions(project, "motif") == [1, 2] and versions(project, new) == [1]
    assert next(p for p in project["patterns"] if p["id"] == new)["events"][0]["velocity"] == 30
    motif = next(p for p in project["patterns"] if p["id"] == "motif" and p["revision"] == 2)
    assert [e["key"] for e in motif["events"]][4] == 70 and motif["events"][3]["velocity"] == 50
    assert project["track_context"] == [{"track": "kit", "roles": ["percussion"], "pitchedness": "unpitched"}]
    types = {d["type"] for d in result["diff"]}
    assert {"pattern_created", "clip_created", "event_key_changed", "clip_pattern_revision_changed", "track_context_created"} <= types
    assert project["journal"]["undo"] == [*before["project"]["journal"]["undo"], before["revision"]]
    assert "composition apply (7 steps)" in project["journal"]["recent"][-1]
    undone = call("composition_undo")
    assert undone["project"] == {**before["project"], "revision": undone["project"]["revision"], "journal": undone["project"]["journal"]}
    redone = call("composition_redo")
    assert {k: v for k, v in redone["project"].items() if k not in {"journal", "revision"}} == \
           {k: v for k, v in project.items() if k not in {"journal", "revision"}}


@pytest.mark.parametrize("steps, message", [
    ([{"action": "clip_move", "args": {"clip_id": {"$ref": [0, "id"]}, "changes": {"start": 1}}}], "earlier step"),
    ([{"action": "pattern_create", "args": {"name": "A", "duration": 4}},
      {"action": "clip_place", "args": {"pattern": {"$ref": [0, "nope"]}, "track": "lead", "start": 28}}], "Unresolved reference"),
    ([{"action": "pattern_create", "args": {"name": "A", "duration": 4}},
      {"action": "clip_place", "args": {"pattern": {"$ref": [5, "id"]}, "track": "lead", "start": 28}}], "earlier step"),
    ([{"action": "pattern_create", "args": {"name": "A", "duration": 4}},
      {"action": "clip_place", "args": {"pattern": {"$ref": [0, "events"]}, "track": "lead", "start": 28}}], "not an identity"),
    ([{"action": "composition_undo", "args": {}}], "Invalid arguments"),
    ([{"action": "clip_move", "args": {"clip_id": "c-other", "changes": {"start": 12}}},
      {"action": "clip_move", "args": {"clip_id": "missing", "changes": {"start": 1}}}], "Step 2 \\(clip_move\\)"),
    ([{"action": "clip_move", "args": {"clip_id": "c-other", "changes": {"start": 30}}}], "after the end of the arrangement"),
    ([{"action": "event_edit", "args": {"pattern_id": "motif", "event_id": "m-0", "changes": {"key": 63}}},
      {"action": "event_edit", "args": {"pattern_id": "motif", "pattern_revision": 1, "event_id": "m-1", "changes": {"key": 63}}}],
     "already has a new revision"),
    ([{"action": "clip_move", "args": {"clip_id": "c-other", "revision": "0" * 64, "changes": {"start": 12}}}], "Invalid arguments|without project_id"),
])
def test_invalid_batches_change_nothing(workspace, steps, message):
    spec = workspace / "Composition/project.json"
    raw = spec.read_bytes()
    history = sorted((workspace / "History").rglob("*")) if (workspace / "History").exists() else []
    with pytest.raises(ValueError, match=message):
        dispatch("composition_apply", {"project_id": PROJECT, "revision": state()["revision"], "steps": steps})
    assert spec.read_bytes() == raw
    assert (sorted((workspace / "History").rglob("*")) if (workspace / "History").exists() else []) == history


def test_batch_limits_are_explicit(workspace):
    step = {"action": "track_mix_edit", "args": {"track_id": "lead", "changes": {"gain_db": -1}}}
    with pytest.raises(ValueError, match="Invalid arguments"):
        dispatch("composition_apply", {"project_id": PROJECT, "revision": state()["revision"], "steps": [step] * 65})
    with pytest.raises(ValueError, match="Invalid arguments"):
        dispatch("composition_apply", {"project_id": PROJECT, "revision": state()["revision"], "steps": []})


def test_seeded_identities_are_deterministic(workspace):
    steps = [{"action": "pattern_derive", "args": {"pattern_id": "motif", "mode": "family", "events": derived(3)}}]
    revision = state()["revision"]
    first = dispatch("composition_apply", {"project_id": PROJECT, "revision": revision, "steps": steps, "identity_seed": "a" * 64})
    call("composition_undo")
    again = dispatch("composition_apply", {"project_id": PROJECT, "revision": state()["revision"], "steps": steps, "identity_seed": "a" * 64})
    assert first["changed"][0]["id"] == again["changed"][0]["id"]
    assert [e["id"] for e in first["changed"][0]["events"]] == [e["id"] for e in again["changed"][0]["events"]]


def test_empty_fields_are_omitted_and_protected_projects_stay_read_only(workspace):
    spec = workspace / "Composition/project.json"
    value = json.loads(spec.read_bytes())
    assert "annotations" not in value and "track_context" not in value  # Existing bytes and anchors are unchanged.
    value["id"] = "MP-002"
    spec.write_text(json.dumps(value))
    raw = spec.read_bytes()
    revision = composition_ops.checksum(raw)
    step = {"action": "track_context_set", "args": {"track_id": "kit", "pitchedness": "unpitched"}}
    with pytest.raises(ValueError, match="read-only"):
        dispatch("composition_apply", {"project_id": "MP-002", "revision": revision, "steps": [step]})
    preview = dispatch("annotation_migrate_legacy", {"project_id": "MP-002", "revision": revision})
    assert preview["proposed"]
    with pytest.raises(ValueError, match="read-only"):
        dispatch("annotation_migrate_legacy", {"project_id": "MP-002", "revision": revision, "apply": True,
                                               "preview_token": preview["preview_token"]})
    assert spec.read_bytes() == raw


def occurrence(clip, event):
    return {"kind": "pattern-event", "clip": clip, "event": event}


def test_annotations_cite_material_and_report_changes(workspace):
    added = call("annotation_add", annotation={
        "kind": "motif", "target": {"type": "occurrences", "occurrences": [occurrence("c-motif-1", f"m-{i}") for i in range(5)]},
        "value": {"label": "Opening figure"}, "provenance": {"source": "human"}})
    annotation = added["changed"]
    stored = next(a for a in added["project"]["annotations"] if a["id"] == annotation["id"])
    assert len(stored["target"]["fingerprint"]) == 64 and stored["provenance"] == {"source": "human"}
    assert added["diff"][0]["type"] == "annotation_created"
    status = lambda: {a["id"]: a for a in dispatch("annotation_status", {"project_id": PROJECT})["annotations"]}
    assert status()[annotation["id"]]["status"] == "current"
    # Annotations are not engine input: the projection used for rendering is unchanged.
    from tools.composition import execution
    from tools import studio
    assert execution(studio.load_source(PROJECT)).model_dump() == studio.load(PROJECT).model_dump()
    # Changing the cited material marks it changed; it is never retargeted.
    result = call("event_edit", pattern_id="motif", event_id="m-2", changes={"key": 65})
    call("clip_update", clip_id="c-motif-1", pattern_revision=max(p["revision"] for p in result["project"]["patterns"] if p["id"] == "motif"))
    assert status()[annotation["id"]]["status"] == "changed"
    call("annotation_edit", annotation_id=annotation["id"], changes={"reconfirm": True})
    assert status()[annotation["id"]]["status"] == "current"
    call("clip_remove", clip_id="c-motif-1")
    unresolved = status()[annotation["id"]]
    assert unresolved["status"] == "unresolved" and "c-motif-1" in unresolved["reason"]
    kept = next(a for a in state()["project"]["annotations"] if a["id"] == annotation["id"])
    assert kept["target"]["occurrences"][0]["clip"] == "c-motif-1"
    with pytest.raises(ValueError, match="no longer exists|does not exist"):
        call("annotation_add", annotation={"kind": "comment", "target": {"type": "occurrences", "occurrences": [occurrence("c-motif-1", "m-0")]},
                                           "value": {"text": "gone"}, "provenance": {"source": "human"}})
    with pytest.raises(ValueError, match="parseable symbol"):
        call("annotation_add", annotation={"kind": "chord", "target": {"type": "section", "section": "mi-a"}, "value": {"symbol": "DmC"}, "provenance": {"source": "human"}})
    with pytest.raises(ValueError, match="must cite its Observation"):
        call("annotation_add", annotation={"kind": "key", "target": {"type": "section", "section": "mi-a"},
                                           "value": {"tonic": "D", "mode": "minor"}, "provenance": {"source": "accepted-observation"}})
    confirmed = call("annotation_add", annotation={"kind": "key", "target": {"type": "section", "section": "mi-a"},
                                                   "value": {"tonic": "D", "mode": "minor"},
                                                   "provenance": {"source": "accepted-observation", "observation": "b" * 64}})
    assert confirmed["changed"]["provenance"]["observation"] == "b" * 64
    removed = call("annotation_remove", annotation_id=annotation["id"])
    assert removed["diff"][0]["type"] == "annotation_removed"


def test_track_context_drives_tonal_inclusion_and_staleness(workspace):
    run = lambda: dispatch("analysis_run", {"project_id": PROJECT, "method": "key-candidates", "scope": {}})["observation"]
    before = run()
    assert any("Track kit" not in a and "no authored pitchedness" in a for a in before["assumptions"])
    call("track_context_set", track_id="keys", roles=["pad", "harmony"], pitchedness="pitched")
    current = dispatch("analysis_inspect", {"project_id": PROJECT, "observation_id": before["id"]})["currency"]
    assert current["status"] == "stale" and current["changed"] == ["track_context"]
    after = run()
    assert not any("Track keys" in a for a in after["assumptions"])
    call("track_context_set", track_id="low", pitchedness="unpitched")
    excluded = run()
    assert any("Track low is authored as unpitched" in a for a in excluded["assumptions"])
    with pytest.raises(ValueError, match="unknown track"):
        call("track_context_set", track_id="nobody", pitchedness="pitched")
    cleared = call("track_context_set", track_id="keys", roles=[], pitchedness="unknown")
    assert [item["track"] for item in cleared["project"]["track_context"]] == ["low"]


def test_legacy_migration_is_previewed_and_keeps_text(workspace):
    value = manifest()
    value["harmony"][2] = "DmC"
    from tools.composition import ProjectV2
    from tools.composition_ops import anchor
    project = ProjectV2.model_validate(value).model_dump()
    project["journal"]["anchor"] = anchor(project)
    (workspace / "Composition/project.json").write_text(json.dumps(project))
    revision = state()["revision"]
    preview = dispatch("annotation_migrate_legacy", {"project_id": PROJECT, "revision": revision})
    assert state()["revision"] == revision
    assert [p["kind"] for p in preview["proposed"]].count("chord") == 7 and preview["proposed"][0]["kind"] == "key"
    assert preview["kept_as_text"] == [{"field": "harmony", "index": 2, "text": "DmC", "reason": "unknown chord quality 'mC'"}]
    with pytest.raises(ValueError, match="preview token"):
        dispatch("annotation_migrate_legacy", {"project_id": PROJECT, "revision": revision, "apply": True, "preview_token": "0" * 64})
    applied = dispatch("annotation_migrate_legacy", {"project_id": PROJECT, "revision": revision, "apply": True,
                                                     "preview_token": preview["preview_token"]})
    project = applied["project"]
    assert project["key"] == "D minor" and project["harmony"] == value["harmony"]
    assert len(project["annotations"]) == 8 and project["journal"]["undo"][-1] == revision
    chord = next(a for a in project["annotations"] if a["kind"] == "chord")
    assert chord["provenance"]["legacy"] == {"field": "harmony", "index": 0, "text": "Dm"}
    again = dispatch("annotation_migrate_legacy", {"project_id": PROJECT, "revision": applied["revision"]})
    assert again["proposed"] == [] and again["already_migrated"] == 8
    # The legacy-key and typed annotations both participate in dependencies of tonal analyses.
    undone = call("composition_undo")
    assert "annotations" not in undone["project"]


def test_typed_annotations_feed_harmony_and_key_comparison(workspace):
    preview = dispatch("annotation_migrate_legacy", {"project_id": PROJECT, "revision": state()["revision"]})
    dispatch("annotation_migrate_legacy", {"project_id": PROJECT, "revision": state()["revision"], "apply": True,
                                           "preview_token": preview["preview_token"]})
    run = lambda method, **p: dispatch("analysis_run", {"project_id": PROJECT, "method": method, "parameters": p})["observation"]
    typed = run("harmony-comparison")
    legacy = run("harmony-comparison", source="legacy")
    assert typed["result"]["source"] == "annotations" and legacy["result"]["source"] == "legacy"
    assert [s["authored"] for s in typed["result"]["spans"]] == [s["authored"] for s in legacy["result"]["spans"]]
    key = run("key-candidates")
    assert key["result"]["annotations"][0]["key"] == "D minor" and key["result"]["annotations"][0]["rank"] == 1


def test_annotation_attribution_is_explicit_and_never_becomes_human(workspace):
    section = {"type": "section", "section": "mi-a"}
    with pytest.raises(ValueError, match="Nothing is assumed"):
        call("annotation_add", annotation={"kind": "comment", "target": section, "value": {"text": "no source"}})
    with pytest.raises(ValueError, match="names its agent"):
        call("annotation_add", annotation={"kind": "comment", "target": section, "value": {"text": "x"}, "provenance": {"source": "agent"}})
    with pytest.raises(ValueError, match="names its agent"):
        call("annotation_add", annotation={"kind": "comment", "target": section, "value": {"text": "x"},
                                           "provenance": {"source": "human", "agent": "Someone"}})
    added = call("annotation_add", annotation={"kind": "key", "target": section, "value": {"tonic": "D", "mode": "minor"},
                                               "provenance": {"source": "agent", "agent": "Test agent", "observation": "c" * 64}})
    annotation = added["changed"]
    assert annotation["provenance"] == {"source": "agent", "agent": "Test agent", "observation": "c" * 64}
    reported = next(a for a in dispatch("annotation_status", {"project_id": PROJECT})["annotations"] if a["id"] == annotation["id"])
    assert reported["source"] == "agent" and reported["agent"] == "Test agent"
    # Attribution cannot be rewritten into a human assertion, or to another agent.
    for provenance in ({"source": "human"}, {"source": "accepted-observation", "observation": "c" * 64},
                       {"source": "agent", "agent": "Other agent"}):
        with pytest.raises(ValueError, match="attribution cannot be changed"):
            call("annotation_edit", annotation_id=annotation["id"], changes={"provenance": provenance})
    edited = call("annotation_edit", annotation_id=annotation["id"], changes={"value": {"tonic": "F", "mode": "major"}})
    assert edited["changed"]["provenance"]["source"] == "agent"


def test_annotation_status_distinguishes_active_historical_changed_and_unresolved(workspace):
    def status(identifier):
        return next(a for a in dispatch("annotation_status", {"project_id": PROJECT})["annotations"] if a["id"] == identifier)
    pinned = next(c["pattern_revision"] for c in state()["project"]["clips"] if c["id"] == "c-motif-1")
    human = {"source": "human"}
    on_pattern = call("annotation_add", annotation={"kind": "motif", "target": {"type": "pattern", "pattern": "motif", "pattern_revision": pinned},
                                                    "value": {"label": "Figure"}, "provenance": human})["changed"]
    on_events = call("annotation_add", annotation={"kind": "motif", "target": {"type": "occurrences",
                     "occurrences": [occurrence("c-motif-1", "m-0"), occurrence("c-motif-1", "m-1")]},
                                                   "value": {"label": "Head"}, "provenance": human})["changed"]
    assert status(on_pattern["id"])["status"] == "current" and status(on_pattern["id"])["occurrences"]
    # A new Pattern revision that every Clip now plays leaves the cited revision valid but unplaced.
    result = call("event_edit", pattern_id="motif", event_id="m-0", changes={"key": 61})
    newest = max(p["revision"] for p in result["project"]["patterns"] if p["id"] == "motif")
    for clip in [c["id"] for c in state()["project"]["clips"] if c["pattern"] == "motif" and c["pattern_revision"] == pinned]:
        call("clip_update", clip_id=clip, pattern_revision=newest)
    historical = status(on_pattern["id"])
    assert historical["status"] == "historical" and "no current Clip" in historical["reason"] and historical["occurrences"] == []
    assert status(on_events["id"])["status"] == "changed"
    kept = next(a for a in state()["project"]["annotations"] if a["id"] == on_pattern["id"])
    assert kept["target"]["pattern_revision"] == pinned  # never retargeted
    # Placing the cited revision again makes it active again.
    call("clip_update", clip_id="c-motif-1", pattern_revision=pinned)
    assert status(on_pattern["id"])["status"] == "current"
    call("clip_remove", clip_id="c-motif-1")
    assert status(on_events["id"])["status"] == "unresolved"
