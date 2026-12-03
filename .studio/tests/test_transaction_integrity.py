# SPDX-License-Identifier: GPL-3.0-or-later
"""Transaction integrity: concurrent writers, multi-Pattern derivation, undo bounds and Proposal recovery."""
import pytest

from tools import proposals
from tools.composition_ops import MAX_HISTORY, anchor, checksum
from tools.mia_core import dispatch

from tests.mi_support import MOTIF, PROJECT, install
from tests.test_proposals import HUMAN, alternatives, generate


@pytest.fixture
def workspace(tmp_path, monkeypatch):
    return install(tmp_path, monkeypatch)


def state():
    return dispatch("composition_inspect", {"project_id": PROJECT})


def gain(value, revision=None):
    return dispatch("track_mix_edit", {"project_id": PROJECT, "revision": revision or state()["revision"],
                                       "track_id": "lead", "changes": {"gain_db": value}})


def derive(pattern, transpose, name):
    source = next(p for p in state()["project"]["patterns"] if p["id"] == pattern)
    events = [{"kind": e["kind"], "beat": e["beat"], "duration": e["duration"], "key": e["key"] + transpose, "velocity": e["velocity"]}
              for e in source["events"]]
    return {"action": "pattern_derive", "args": {"pattern_id": pattern, "mode": "family", "events": events, "name": name}}


def test_concurrent_writers_from_one_revision_cannot_both_commit(workspace):
    spec = workspace / "Composition/project.json"
    shared = state()["revision"]
    first = gain(-3, shared)
    committed = spec.read_bytes()
    for operation, args in [("track_mix_edit", {"track_id": "lead", "changes": {"gain_db": -6}}),
                            ("composition_apply", {"steps": [derive("motif", 2, "Late")]}),
                            ("composition_undo", {})]:
        with pytest.raises(ValueError, match="(?i)revision|stale|changed"):
            dispatch(operation, {"project_id": PROJECT, "revision": shared, **args})
        assert spec.read_bytes() == committed
    assert state()["revision"] == first["revision"]


def test_several_derivations_and_patterns_in_one_batch_are_one_revision(workspace):
    before = state()
    steps = [derive("motif", 2, "Up"), derive("motif", -3, "Down"), derive("answer", 12, "High answer"),
             {"action": "clip_place", "args": {"pattern": {"$ref": [0, "id"]}, "track": "keys", "start": 0}},
             {"action": "clip_place", "args": {"pattern": {"$ref": [1, "id"]}, "track": "keys", "start": 4}},
             {"action": "clip_place", "args": {"pattern": {"$ref": [2, "id"]}, "track": "keys", "start": 8}}]
    result = dispatch("composition_apply", {"project_id": PROJECT, "revision": before["revision"], "steps": steps})
    project = result["project"]
    created = [c["id"] for c in result["changed"][:3]]
    assert len(set(created)) == 3 and project["revision"] == before["project"]["revision"] + 1
    assert {p["id"] for p in project["patterns"]} >= set(created)
    placed = {c["pattern"] for c in project["clips"] if c["track"] == "keys" and c["start"] in {0, 4, 8}}
    assert placed == set(created)
    # Family derivations do not touch their sources; the original Patterns keep their single revision.
    for source in ("motif", "answer"):
        assert [p["revision"] for p in project["patterns"] if p["id"] == source] == [1]
    assert project["journal"]["undo"][-1] == before["revision"]
    undone = dispatch("composition_undo", {"project_id": PROJECT, "revision": result["revision"]})
    assert not {p["id"] for p in undone["project"]["patterns"]} & set(created)
    assert not [c for c in undone["project"]["clips"] if c["pattern"] in created]  # No dangling Clip survives undo.
    from tools.composition import read_project
    read_project((workspace / "Composition/project.json").read_text())  # The undone manifest validates, references included.


def test_editing_beyond_the_undo_bound_refuses_clearly_and_keeps_history(workspace):
    origin = state()
    for step in range(MAX_HISTORY + 3):
        gain(-(step + 1) * 0.25)
    project = state()["project"]
    assert len(project["journal"]["undo"]) == MAX_HISTORY
    for _ in range(MAX_HISTORY):
        dispatch("composition_undo", {"project_id": PROJECT, "revision": state()["revision"]})
    reached = state()["project"]
    # The oldest reachable state is three edits after the origin; the earlier ones are beyond the bound.
    assert next(t for t in reached["tracks"] if t["id"] == "lead")["gain_db"] == -0.75
    with pytest.raises(ValueError, match="No undo"):
        dispatch("composition_undo", {"project_id": PROJECT, "revision": state()["revision"]})
    # Every overwritten manifest is still retained in History, including those beyond the undo bound.
    assert (workspace / f"History/Composition/{origin['revision']}.json").exists()
    assert len(list((workspace / "History/Composition").glob("*.json"))) >= MAX_HISTORY + 3
    # Undo and redo are themselves new revisions; the revision number never decreases.
    assert reached["revision"] == origin["project"]["revision"] + 2 * MAX_HISTORY + 3


def crash_after_commit(monkeypatch, proposal, source):
    def crash(*args, **kwargs):
        raise RuntimeError("process stopped after the score transaction")
    with monkeypatch.context() as patch, pytest.raises(RuntimeError):
        patch.setattr(proposals, "_record_applied", crash)
        dispatch("proposal_apply", {"project_id": PROJECT, "proposal_id": proposal, "alternative_id": "alt-2",
                                    "revision": source, "decision": HUMAN})


def test_recovery_survives_later_unrelated_edits(workspace, monkeypatch):
    result = generate()
    proposal = result["proposal"]["id"]
    crash_after_commit(monkeypatch, proposal, state()["revision"])
    committed = state()["revision"]
    assert committed == alternatives(result)["alt-2"]["predicted"]["revision"]
    gain(-4)  # Another client edits before anyone looks at the Proposal again.
    inspected = dispatch("proposal_inspect", {"project_id": PROJECT, "proposal_id": proposal})
    decision = inspected["decisions"][0]
    assert decision["kind"] == "applied" and decision["recovered"] and decision["result_revision"] == committed
    assert inspected["applicability"]["state"] == "applied" and inspected["applicability"]["current"] is False
    with pytest.raises(ValueError, match="already applied"):  # Recognized from History; never applied a second time.
        dispatch("proposal_apply", {"project_id": PROJECT, "proposal_id": proposal, "alternative_id": "alt-2",
                                    "revision": state()["revision"], "decision": HUMAN})
    assert len([c for c in state()["project"]["clips"] if c["track"] == "keys" and c["start"] == 4]) == 1


def test_interrupted_and_never_applied_are_distinguished_after_unrelated_edits(workspace, monkeypatch):
    from tools import composition_ops
    original = composition_ops.apply_batch
    result = generate()
    proposal = result["proposal"]["id"]

    def fail(*args, **kwargs):
        if kwargs.get("dry_run"):
            return original(*args, **kwargs)
        raise RuntimeError("process stopped before the score transaction")

    with monkeypatch.context() as patch, pytest.raises(RuntimeError):
        patch.setattr(composition_ops, "apply_batch", fail)
        dispatch("proposal_apply", {"project_id": PROJECT, "proposal_id": proposal, "alternative_id": "alt-2",
                                    "revision": state()["revision"], "decision": HUMAN})
    gain(-4)
    untouched = generate()  # Generated, never applied: no intent and no decision.
    interrupted = dispatch("proposal_inspect", {"project_id": PROJECT, "proposal_id": proposal})
    assert [d["kind"] for d in interrupted["decisions"]] == ["apply-abandoned"]
    assert interrupted["applicability"]["state"] == "stale"
    never = dispatch("proposal_inspect", {"project_id": PROJECT, "proposal_id": untouched["proposal"]["id"]})
    assert never["decisions"] == [] and never["applicability"]["state"] == "open"
    assert not [c for c in state()["project"]["clips"] if c["track"] == "keys" and c["start"] == 4]


def test_concurrent_proposals_from_one_revision_apply_at_most_once(workspace):
    first = generate()
    assert generate()["proposal"]["id"] == first["proposal"]["id"]  # An identical request is the same content-addressed Proposal.
    second = generate(application={"mode": "family", "placement": {"track": "keys", "start": 8}})
    assert second["proposal"]["id"] != first["proposal"]["id"]
    source = state()["revision"]
    dispatch("proposal_apply", {"project_id": PROJECT, "proposal_id": first["proposal"]["id"], "alternative_id": "alt-2",
                                "revision": source, "decision": HUMAN})
    spec = (workspace / "Composition/project.json").read_bytes()
    with pytest.raises(ValueError, match="Stale proposal"):
        dispatch("proposal_apply", {"project_id": PROJECT, "proposal_id": second["proposal"]["id"], "alternative_id": "alt-2",
                                    "revision": source, "decision": HUMAN})
    with pytest.raises(ValueError, match="Stale proposal"):
        dispatch("proposal_apply", {"project_id": PROJECT, "proposal_id": second["proposal"]["id"], "alternative_id": "alt-2",
                                    "revision": state()["revision"], "decision": HUMAN})
    assert (workspace / "Composition/project.json").read_bytes() == spec
    assert not (workspace / f"Experiments/Proposals/{second['proposal']['id']}/intents").exists()


def test_undo_of_an_applied_proposal_restores_unrelated_material_exactly(workspace):
    gain(-2)
    before = state()
    result = generate()
    applied = dispatch("proposal_apply", {"project_id": PROJECT, "proposal_id": result["proposal"]["id"], "alternative_id": "alt-2",
                                          "revision": before["revision"], "decision": HUMAN})
    untouched = lambda p: {k: v for k, v in p.items() if k not in {"revision", "journal", "patterns", "clips"}}
    assert untouched(applied["project"]) == untouched(before["project"])
    assert [c for c in applied["project"]["clips"] if c["track"] != "keys"] == [c for c in before["project"]["clips"] if c["track"] != "keys"]
    undone = dispatch("composition_undo", {"project_id": PROJECT, "revision": applied["revision"]})
    assert anchor(undone["project"]) == anchor(before["project"])


def test_diff_of_a_revision_compares_with_the_revision_its_clips_played(workspace):
    # A later revision exists that no Clip plays.
    dispatch("event_edit", {"project_id": PROJECT, "revision": state()["revision"], "pattern_id": "motif",
                            "pattern_revision": 1, "event_id": "m-0", "changes": {"key": 50}})
    project = state()["project"]
    pins = {c["id"]: c["pattern_revision"] for c in project["clips"] if c["pattern"] == "motif"}
    latest = max(p["revision"] for p in project["patterns"] if p["id"] == "motif")
    if set(pins.values()) != {1}:  # The edit re-pinned the Clips; pin them back to revision 1.
        dispatch("clip_update_many", {"project_id": PROJECT, "revision": state()["revision"], "clip_ids": list(pins), "pattern_revision": 1})
    source = next(p for p in state()["project"]["patterns"] if p["id"] == "motif" and p["revision"] == 1)
    events = [{**e, "key": 71} if e["id"] == "m-4" else e for e in source["events"]]
    result = dispatch("composition_apply", {"project_id": PROJECT, "revision": state()["revision"], "steps": [
        {"action": "pattern_derive", "args": {"pattern_id": "motif", "pattern_revision": 1, "mode": "revision", "events": events}},
        {"action": "clip_update_many", "args": {"clip_ids": list(pins), "pattern_revision": latest + 1}}]})
    keyed = [d for d in result["diff"] if d["type"].startswith("event_")]
    assert keyed == [{"type": "event_key_changed", "id": "m-4", "before": MOTIF[4][2], "after": 71}], keyed
