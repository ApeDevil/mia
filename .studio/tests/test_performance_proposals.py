# SPDX-License-Identifier: GPL-3.0-or-later
"""Performance Proposals through the existing Proposal loop: inert generation, prediction, provenance,
explicit decisions, no Pattern revisions and undo."""
import pytest

from tools.mia_core import dispatch
from tools.performance import perform
from tools.composition import read_project

from tests.mi_support import PROJECT, install, manifest, sung

HUMAN = {"decided_by": "fixture author", "channel": "cli", "human_confirmed": True, "statement": "Chosen by ear"}
AGENT = {"decided_by": "test-agent", "channel": "agent", "human_confirmed": False}


@pytest.fixture
def workspace(tmp_path, monkeypatch):
    return install(tmp_path, monkeypatch, sung(manifest()))


def state():
    return dispatch("composition_inspect", {"project_id": PROJECT})


def generate(target, **args):
    return dispatch("performance_proposal_generate", {"project_id": PROJECT, "revision": state()["revision"], "target": target, **args})


def first_clip():
    return state()["project"]["clips"][0]["id"]


def test_generation_is_inert_and_offers_only_directives(workspace):
    before = state()
    inspected = generate({"kind": "clip", "clip": first_clip()})
    record = inspected["proposal"]
    assert state()["revision"] == before["revision"]   # inert
    assert record["generator"] == {"id": "performance-shaping", "version": 1}
    assert inspected["applicability"]["state"] == "open"
    offered = [a for a in record["alternatives"] if a["status"] == "offered"]
    assert [a["style"] for a in offered] == ["swell", "fade", "arch", "lay-back", "detached", "softer"]
    # Pushing the first Clip ahead would start before the arrangement: excluded with the Core's reason.
    push = next(a for a in record["alternatives"] if a["style"] == "push")
    assert push["status"] == "excluded" and "before the arrangement" in push["reason"]
    for alternative in offered:
        actions = {step["action"] for step in alternative["steps"]}
        assert actions <= {"performance_create", "directive_add", "performance_select"}
        assert all(d["provenance"] == {"source": "proposal", "proposal": record["id"]} for d in alternative["directives"])
        assert {change["type"] for change in alternative["predicted"]["diff"]} == {"performance_created", "performance_selected"}
    # The same request returns the same immutable Proposal.
    assert generate({"kind": "clip", "clip": first_clip()})["proposal"]["id"] == record["id"]


def test_apply_writes_cited_directives_without_pattern_revisions_and_undo_restores(workspace):
    before = state()
    patterns = [(p["id"], p["revision"]) for p in before["project"]["patterns"]]
    section = before["project"]["sections"][0]["id"]
    record = generate({"kind": "section", "section": section}, styles=["arch", "push"], name="Shaped")["proposal"]
    applied = dispatch("proposal_apply", {"project_id": PROJECT, "proposal_id": record["id"], "alternative_id": "alt-1",
                                          "revision": before["revision"], "decision": HUMAN})
    assert applied["decision"]["verified"] is True
    project = applied["project"]
    assert [(p["id"], p["revision"]) for p in project["patterns"]] == patterns
    assert project["clips"] == before["project"]["clips"]
    shaped = next(p for p in project["performances"] if p["name"] == "Shaped")
    assert project["selected_performance"] == shaped["id"]
    assert [d["provenance"] for d in shaped["directives"]] == [{"source": "proposal", "proposal": record["id"]}]
    status = dispatch("performance_status", {"project_id": PROJECT})
    assert status["directives"][0]["outcome"] == "applied"
    # Applied at most once; a second alternative is refused.
    with pytest.raises(ValueError, match="already applied"):
        dispatch("proposal_apply", {"project_id": PROJECT, "proposal_id": record["id"], "alternative_id": "alt-2",
                                    "revision": applied["revision"], "decision": HUMAN})
    undone = dispatch("composition_undo", {"project_id": PROJECT, "revision": applied["revision"]})
    assert undone["project"].get("performances", []) == before["project"].get("performances", [])
    inspected = dispatch("proposal_inspect", {"project_id": PROJECT, "proposal_id": record["id"]})
    assert inspected["applicability"] == {**inspected["applicability"], "state": "applied", "current": False}


def test_into_an_existing_performance_and_stale_rejection(workspace):
    created = dispatch("performance_create", {"project_id": PROJECT, "revision": state()["revision"], "name": "Mine"})
    mine = created["changed"]["id"]
    record = generate({"kind": "clip", "clip": first_clip()}, performance_id=mine, styles=["softer"])["proposal"]
    steps = record["alternatives"][0]["steps"]
    assert [s["action"] for s in steps] == ["directive_add", "performance_select"]
    assert [c["type"] for c in record["alternatives"][0]["predicted"]["diff"]] == ["directive_created", "performance_selected"]
    # The project changes: the Proposal is stale and is never rebased.
    dispatch("performance_select", {"project_id": PROJECT, "revision": state()["revision"], "performance_id": mine})
    with pytest.raises(ValueError, match="Stale"):
        dispatch("proposal_apply", {"project_id": PROJECT, "proposal_id": record["id"], "alternative_id": "alt-1",
                                    "revision": state()["revision"], "decision": HUMAN})
    with pytest.raises(ValueError, match="Neutral"):
        generate({"kind": "clip", "clip": first_clip()}, performance_id="neutral")


def test_vocal_styles_and_attribution_rules(workspace):
    record = generate({"kind": "vocal-phrase", "track": "voice-line", "phrase": "ph-1"})["proposal"]
    assert [a["style"] for a in record["alternatives"]] == ["breathy", "intense", "gentle", "vibrato", "swell"]
    assert all(a["status"] == "offered" for a in record["alternatives"])
    # Nobody writes a Proposal-cited directive outside the Proposal's own apply.
    performance = dispatch("performance_create", {"project_id": PROJECT, "revision": state()["revision"], "name": "X"})["changed"]["id"]
    with pytest.raises(ValueError, match="only by applying a Proposal"):
        dispatch("directive_add", {"project_id": PROJECT, "revision": state()["revision"], "performance_id": performance,
                                   "directive": record["alternatives"][0]["directives"][0]})
    with pytest.raises(ValueError, match="only by applying a Proposal"):
        dispatch("composition_apply", {"project_id": PROJECT, "revision": state()["revision"],
                                       "steps": [{"action": "directive_add", "args": {"performance_id": performance,
                                                  "directive": record["alternatives"][0]["directives"][0]}}]})
    # An agent may apply only with its own, non-human attestation; the record says so.
    fresh = generate({"kind": "vocal-phrase", "track": "voice-line", "phrase": "ph-1"}, styles=["breathy"])["proposal"]
    applied = dispatch("proposal_apply", {"project_id": PROJECT, "proposal_id": fresh["id"], "alternative_id": "alt-1",
                                          "revision": state()["revision"], "decision": AGENT})
    assert applied["decision"]["channel"] == "agent" and applied["decision"]["human_confirmed"] is False
    with pytest.raises(ValueError, match="agent cannot record a human confirmation"):
        dispatch("proposal_reject", {"project_id": PROJECT, "proposal_id": record["id"],
                                     "decision": {**AGENT, "human_confirmed": True}})
    project = read_project(__import__("tools.musical_view", fromlist=["x"]).source_bytes(PROJECT)[0])
    assert perform(project).vocal["voice-line"]["ph-1"]["curves"]["brec"] == [[0, 40], [1920, 40]]


def test_styles_catalog_is_an_operation(workspace):
    catalog = dispatch("performance_proposal_styles", {})
    assert set(catalog["vocal"]) == {"breathy", "intense", "gentle", "vibrato", "swell"}
    assert "swell" in catalog["instrumental"] and catalog["generator"]["version"] == 1
