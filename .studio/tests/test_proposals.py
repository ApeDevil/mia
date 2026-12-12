# SPDX-License-Identifier: GPL-3.0-or-later
"""Proposal loop: generation, detached preview, explicit decisions, atomic apply, recovery and undo."""
import json

import pytest

from tools import proposals
from tools.mia_core import dispatch

from tests.mi_support import MOTIF, PROJECT, install

HUMAN = {"decided_by": "fixture author", "channel": "cli", "human_confirmed": True, "statement": "Chosen by ear"}
TRANSFORMATIONS = [
    {"kind": "chromatic-transposition", "semitones": 5},
    {"kind": "diatonic-transposition", "steps": 1},
    {"kind": "inversion"},
    {"kind": "inversion", "mode": "diatonic"},
    {"kind": "retrograde"},
    {"kind": "augmentation", "factor": 2},
    {"kind": "diminution", "factor": 0.5},
    {"kind": "rhythmic-displacement", "beats": 0.5},
    {"kind": "chain", "steps": [{"kind": "retrograde"}, {"kind": "chromatic-transposition", "semitones": -12}]},
]
SCALE = {"tonic_pitch_class": 2, "scale": "natural-minor"}


@pytest.fixture
def workspace(tmp_path, monkeypatch):
    return install(tmp_path, monkeypatch)


def revision():
    return dispatch("composition_inspect", {"project_id": PROJECT})["revision"]


def generate(**overrides):
    args = {"project_id": PROJECT, "revision": revision(), "pattern_id": "motif", "transformations": TRANSFORMATIONS,
            "constraints": {"scale": SCALE}, "application": {"mode": "family", "placement": {"track": "keys", "start": 4}}}
    return dispatch("proposal_generate", {**args, **overrides})


def alternatives(result):
    return {a["id"]: a for a in result["proposal"]["alternatives"]}


def test_generation_is_inert_explained_and_constraint_checked(workspace):
    spec = workspace / "Composition/project.json"
    raw = spec.read_bytes()
    result = generate()
    assert spec.read_bytes() == raw
    record = result["proposal"]
    assert record["source"]["revision"] == revision() and record["generator"] == {"id": "motif-variation", "version": 1}
    assert "no claim" in record["rationale"] and result["applicability"]["state"] == "open"
    items = alternatives(result)
    keys = lambda alt: [e["key"] for e in items[alt]["events"]]
    original = [k for _, _, k in MOTIF]
    assert items["alt-1"]["evidence"]["recognized_as"] == "transposed" and items["alt-1"]["evidence"]["transposition"] == 5
    assert keys("alt-2") == [64, 67, 65, 64, 70] and items["alt-2"]["evidence"]["recognized_as"] == "diatonic-transposition"
    assert keys("alt-3") == [2 * 62 - k for k in original] or items["alt-3"]["status"] == "excluded"
    assert keys("alt-5") == list(reversed(original))
    assert [e["beat"] for e in items["alt-6"]["events"]] == [0, 1, 2, 3, 4]
    assert items["alt-6"]["evidence"]["recognized_as"] == "augmentation"
    assert [e["duration"] for e in items["alt-7"]["events"]] == [.25, .25, .25, .25, .5]
    assert items["alt-8"]["evidence"]["recognized_as"] == "exact"
    assert keys("alt-9") == [k - 12 for k in reversed(original)]
    for alt in items.values():
        if alt["status"] == "offered":
            assert alt["predicted"]["diff"] and len(alt["predicted"]["revision"]) == 64
            assert {c["name"] for c in alt["constraints"]} == {"scale"} and all(c["passed"] for c in alt["constraints"])
            assert alt["rationale"] and "better" not in alt["rationale"]
    # Identical requests are idempotent; the immutable record is not rewritten.
    assert generate()["proposal"] == record
    listed = dispatch("proposal_list", {"project_id": PROJECT})["proposals"]
    assert [p["id"] for p in listed] == [record["id"]] and listed[0]["offered"] == sum(a["status"] == "offered" for a in items.values())


def test_constraints_exclude_and_triggers_are_refused(workspace):
    result = generate(transformations=[{"kind": "chromatic-transposition", "semitones": 12}],
                      constraints={"key_range": [55, 72], "span": 12, "register_shift": 6})
    item = alternatives(result)["alt-1"]
    assert item["status"] == "excluded" and "key_range" in item["reason"] and "register_shift" in item["reason"]
    assert [c["name"] for c in item["constraints"] if not c["passed"]] == ["key_range", "register_shift"]
    chromatic = generate(transformations=[{"kind": "chromatic-transposition", "semitones": 1}], constraints={"scale": SCALE})
    assert "scale" in alternatives(chromatic)["alt-1"]["reason"]  # Eb and F# are outside D natural minor.
    no_scale = generate(transformations=[{"kind": "diatonic-transposition", "steps": 1}], constraints={})
    assert "needs a key or scale" in alternatives(no_scale)["alt-1"]["reason"]
    with pytest.raises(ValueError, match="triggers"):
        generate(pattern_id="beat")
    with pytest.raises(ValueError, match="Invalid arguments"):
        generate(transformations=[{"kind": "inversion", "mode": "sideways"}])


def test_apply_matches_prediction_and_undo_keeps_decision_history(workspace):
    result = generate()
    proposal = result["proposal"]["id"]
    alternative = alternatives(result)["alt-2"]
    source = revision()
    applied = dispatch("proposal_apply", {"project_id": PROJECT, "proposal_id": proposal, "alternative_id": "alt-2",
                                          "revision": source, "decision": HUMAN})
    assert applied["decision"]["verified"] is True and not applied["already_applied"]
    assert applied["diff"] == alternative["predicted"]["diff"] and applied["revision"] == alternative["predicted"]["revision"]
    assert applied["decision"]["authentication"].startswith("none") and applied["decision"]["human_confirmed"]
    placed = [c for c in applied["project"]["clips"] if c["track"] == "keys" and c["start"] == 4]
    assert len(placed) == 1 and applied["project"]["journal"]["undo"][-1] == source
    # Retrying the same decision is idempotent; nothing is applied twice.
    again = dispatch("proposal_apply", {"project_id": PROJECT, "proposal_id": proposal, "alternative_id": "alt-2",
                                        "revision": revision(), "decision": HUMAN})
    assert again["already_applied"] and again["revision"] == applied["revision"]
    with pytest.raises(ValueError, match="already applied"):
        dispatch("proposal_apply", {"project_id": PROJECT, "proposal_id": proposal, "alternative_id": "alt-5",
                                    "revision": revision(), "decision": HUMAN})
    # Undo is one step and leaves the decision intact.
    undone = dispatch("composition_undo", {"project_id": PROJECT, "revision": revision()})
    assert undone["project"]["clips"] == dispatch("composition_inspect", {"project_id": PROJECT})["project"]["clips"]
    assert not [c for c in undone["project"]["clips"] if c["track"] == "keys" and c["start"] == 4]
    inspected = dispatch("proposal_inspect", {"project_id": PROJECT, "proposal_id": proposal})
    assert [d["kind"] for d in inspected["decisions"]] == ["applied"]
    assert inspected["applicability"] == {**inspected["applicability"], "state": "applied", "current": False}
    with pytest.raises(ValueError, match="already applied"):
        dispatch("proposal_apply", {"project_id": PROJECT, "proposal_id": proposal, "alternative_id": "alt-2",
                                    "revision": revision(), "decision": HUMAN})
    redone = dispatch("composition_redo", {"project_id": PROJECT, "revision": revision()})
    from tools.composition_ops import anchor
    assert anchor(redone["project"]) == applied["decision"]["result_anchor"]  # Redo is a new revision of the same content.
    assert dispatch("proposal_inspect", {"project_id": PROJECT, "proposal_id": proposal})["applicability"]["current"]


def test_revision_mode_updates_clips_and_preserves_event_ids(workspace):
    result = generate(transformations=[{"kind": "chromatic-transposition", "semitones": -2}], constraints={},
                      application={"mode": "revision"})
    item = alternatives(result)["alt-1"]
    assert item["steps"][1]["args"]["clip_ids"] == ["c-motif-1", "c-motif-2"]
    applied = dispatch("proposal_apply", {"project_id": PROJECT, "proposal_id": result["proposal"]["id"], "alternative_id": "alt-1",
                                          "revision": revision(), "decision": HUMAN})
    motif = max((p for p in applied["project"]["patterns"] if p["id"] == "motif"), key=lambda p: p["revision"])
    assert [e["id"] for e in motif["events"]] == [f"m-{i}" for i in range(5)]
    assert [e["key"] for e in motif["events"]] == [k - 2 for _, _, k in MOTIF]
    assert {c["pattern_revision"] for c in applied["project"]["clips"] if c["pattern"] == "motif"} == {motif["revision"]}


def test_stale_rejected_and_explicit_decisions(workspace):
    result = generate()
    proposal = result["proposal"]["id"]
    for bad, message in [({**HUMAN, "decided_by": " "}, "Invalid arguments|who decided"),
                         ({**HUMAN, "channel": "agent", "human_confirmed": True}, "agent cannot"),
                         ({"decided_by": "x"}, "Invalid arguments")]:
        with pytest.raises(ValueError, match=message):
            dispatch("proposal_apply", {"project_id": PROJECT, "proposal_id": proposal, "alternative_id": "alt-2",
                                        "revision": revision(), "decision": bad})
    with pytest.raises(ValueError, match="offered alternative"):
        dispatch("proposal_apply", {"project_id": PROJECT, "proposal_id": proposal, "alternative_id": "alt-99",
                                    "revision": revision(), "decision": HUMAN})
    dispatch("track_mix_edit", {"project_id": PROJECT, "revision": revision(), "track_id": "lead", "changes": {"gain_db": -2}})
    with pytest.raises(ValueError, match="Stale proposal"):
        dispatch("proposal_apply", {"project_id": PROJECT, "proposal_id": proposal, "alternative_id": "alt-2",
                                    "revision": revision(), "decision": HUMAN})
    assert dispatch("proposal_inspect", {"project_id": PROJECT, "proposal_id": proposal})["applicability"]["state"] == "stale"
    fresh = generate()
    rejected = dispatch("proposal_reject", {"project_id": PROJECT, "proposal_id": fresh["proposal"]["id"],
                                            "decision": {"decided_by": "assistant", "channel": "agent"}, "reason": "Not needed"})
    assert rejected["decisions"][0]["kind"] == "rejected" and rejected["decisions"][0]["human_confirmed"] is False
    with pytest.raises(ValueError, match="rejected or withdrawn"):
        dispatch("proposal_apply", {"project_id": PROJECT, "proposal_id": fresh["proposal"]["id"], "alternative_id": "alt-2",
                                    "revision": revision(), "decision": HUMAN})
    with pytest.raises(ValueError, match="already closed"):
        dispatch("proposal_reject", {"project_id": PROJECT, "proposal_id": fresh["proposal"]["id"], "decision": HUMAN})


def test_failure_between_commit_and_decision_is_recovered(workspace, monkeypatch):
    result = generate()
    proposal = result["proposal"]["id"]
    source = revision()

    def crash(*args, **kwargs):
        raise RuntimeError("process stopped after the score transaction")

    with monkeypatch.context() as patch, pytest.raises(RuntimeError):
        patch.setattr(proposals, "_record_applied", crash)
        dispatch("proposal_apply", {"project_id": PROJECT, "proposal_id": proposal, "alternative_id": "alt-2",
                                    "revision": source, "decision": HUMAN})
    assert revision() == alternatives(result)["alt-2"]["predicted"]["revision"]  # The score committed.
    inspected = dispatch("proposal_inspect", {"project_id": PROJECT, "proposal_id": proposal})
    decision = inspected["decisions"][0]
    assert decision["kind"] == "applied" and decision["recovered"] and decision["decided_by"] == HUMAN["decided_by"]
    retry = dispatch("proposal_apply", {"project_id": PROJECT, "proposal_id": proposal, "alternative_id": "alt-2",
                                        "revision": revision(), "decision": HUMAN})
    assert retry["already_applied"]
    project = dispatch("composition_inspect", {"project_id": PROJECT})["project"]
    assert len([c for c in project["clips"] if c["track"] == "keys" and c["start"] == 4]) == 1


def test_failure_before_commit_is_abandoned_and_retry_applies_once(workspace, monkeypatch):
    result = generate()
    proposal = result["proposal"]["id"]
    source = revision()
    from tools import composition_ops
    original = composition_ops.apply_batch

    def fail(*args, **kwargs):
        if kwargs.get("dry_run"):
            return original(*args, **kwargs)
        raise RuntimeError("process stopped before the score transaction")

    with monkeypatch.context() as patch, pytest.raises(RuntimeError):
        patch.setattr(composition_ops, "apply_batch", fail)
        dispatch("proposal_apply", {"project_id": PROJECT, "proposal_id": proposal, "alternative_id": "alt-2",
                                    "revision": source, "decision": HUMAN})
    assert revision() == source
    applied = dispatch("proposal_apply", {"project_id": PROJECT, "proposal_id": proposal, "alternative_id": "alt-2",
                                          "revision": source, "decision": HUMAN})
    kinds = [d["kind"] for d in applied["proposal"]["decisions"]]
    assert kinds == ["apply-abandoned", "applied"] and applied["decision"]["verified"]
    files = sorted((workspace / f"Experiments/Proposals/{proposal}/decisions").iterdir())
    assert [f.name.split("-", 1)[1] for f in files] == ["apply-abandoned.json", "applied.json"]


def test_detached_preview_renders_without_touching_the_project(workspace):
    result = generate(transformations=[{"kind": "diatonic-transposition", "steps": 1}])
    proposal = result["proposal"]["id"]
    spec = workspace / "Composition/project.json"
    raw = spec.read_bytes()
    from tools import paths
    preview = proposals.preview_worker(PROJECT, proposal, "alt-1")
    assert preview["state"] == "rendered", preview
    assert preview["manifest_revision"] == alternatives(result)["alt-1"]["predicted"]["revision"]
    folder = paths.resolve(f"studio:.cache/mia/proposal-previews/{proposal}/alt-1")
    assert (folder / preview["audio"]).stat().st_size > 1000
    assert spec.read_bytes() == raw and not (workspace / "Renders").exists()
    assert proposals.preview_worker(PROJECT, proposal, "original")["state"] == "rendered"
    # The loopback adapter serves only the rendered preview of an alternative of this project's Proposal.
    assert proposals.preview_audio(PROJECT, proposal, "alt-1") == (folder / preview["audio"]).resolve()
    with pytest.raises(ValueError):
        proposals.preview_audio(PROJECT, proposal, "alt-9")
    (folder.parent / "original/result.json").unlink()  # A started preview without a result is still running.
    (folder.parent / "original/started").touch()
    assert dispatch("proposal_inspect", {"project_id": PROJECT, "proposal_id": proposal})["previews"]["original"]["state"] == "running"
    with pytest.raises(FileNotFoundError):
        proposals.preview_audio(PROJECT, proposal, "original")
    with pytest.raises(ValueError, match="offered alternative"):
        dispatch("proposal_preview", {"project_id": PROJECT, "proposal_id": proposal, "alternative_id": "alt-9"})


def test_decision_channel_must_match_the_observed_transport(workspace):
    """A caller cannot claim a browser decision, or a human confirmation as an agent, by labelling it so."""
    from tools.operations import TRANSPORT
    proposal = generate()["proposal"]["id"]
    args = {"project_id": PROJECT, "proposal_id": proposal, "alternative_id": "alt-2", "revision": revision()}
    browser = {"decided_by": "someone", "channel": "browser", "human_confirmed": True}
    for transport, decision in [("in-process", browser), ("cli", browser),
                                ("browser", HUMAN), ("cli", {**HUMAN, "channel": "agent"})]:
        token = TRANSPORT.set(transport)
        try:
            with pytest.raises(ValueError, match="transport|agent cannot"):
                dispatch("proposal_apply", {**args, "decision": decision})
        finally:
            TRANSPORT.reset(token)
    token = TRANSPORT.set("browser")
    try:
        applied = dispatch("proposal_apply", {**args, "decision": browser})
    finally:
        TRANSPORT.reset(token)
    record = applied["decision"]
    assert record["channel"] == record["transport"] == "browser" and record["human_confirmed"] is True
    assert record["identity"] == "claimed, not verified" and record["authentication"].startswith("none")
    # Undo creates a new revision; the decision history is immutable and stays.
    dispatch("composition_undo", {"project_id": PROJECT, "revision": revision()})
    history = dispatch("proposal_inspect", {"project_id": PROJECT, "proposal_id": proposal})["decisions"]
    assert [d["kind"] for d in history] == ["applied"] and history[0]["transport"] == "browser"
    schema = dispatch("operation_describe", {"name": "proposal_apply"})["arguments_schema"]
    assert "transport" in schema["properties"]["decision"]["description"]


def test_cli_transport_is_observed_by_the_adapter(workspace, capsys):
    from tools import mia_cli
    from tools.operations import TRANSPORT
    proposal = generate()["proposal"]["id"]
    token = TRANSPORT.set("in-process")
    try:
        mia_cli.run(["mia", "proposal_reject", json.dumps({"project_id": PROJECT, "proposal_id": proposal,
                                                             "decision": {"decided_by": "cli user", "channel": "cli"}})])
    finally:
        TRANSPORT.reset(token)
    record = json.loads(capsys.readouterr().out)["decisions"][0]
    assert record["transport"] == "cli" and record["channel"] == "cli"


def test_original_failing_a_constraint_is_explained_and_invalid_results_are_readable(workspace):
    result = generate(transformations=[{"kind": "retrograde"}, {"kind": "rhythmic-displacement", "beats": 3.5}],
                      constraints={"scale": {"tonic_pitch_class": 7, "scale": "major"}}, application={"mode": "revision"})
    record = result["proposal"]
    assert [c["name"] for c in record["original_constraints"] if not c["passed"]] == ["scale"]
    assert "original selection itself fails scale" in record["notes"][0]
    assert all("The original itself fails scale" in a["reason"] for a in record["alternatives"])
    fitted = generate(transformations=[{"kind": "rhythmic-displacement", "beats": 3.5}], constraints={}, application={"mode": "revision"})
    reason = fitted["proposal"]["alternatives"][0]["reason"]
    assert "Event exceeds pattern duration" in reason and "validation error" not in reason, reason   # plain words since 0.14


def test_detached_preview_includes_retained_vocal_takes(workspace, monkeypatch):
    from tools import studio
    takes = workspace / "History/VocalTakes"
    takes.mkdir(parents=True)
    (takes / ("a" * 64 + ".wav")).write_bytes(b"RIFF")
    result = generate(transformations=[{"kind": "diatonic-transposition", "steps": 1}])
    seen = {}

    def render(project, **options):   # options: production, pool (#81)
        seen["take"] = (paths.project_dir(PROJECT) / "History/VocalTakes" / ("a" * 64 + ".wav")).exists()
        raise RuntimeError("stop after inspecting the detached copy")

    monkeypatch.setattr(studio, "render_project", render)
    from tools import paths
    assert proposals.preview_worker(PROJECT, result["proposal"]["id"], "alt-1")["state"] == "failed"
    assert seen == {"take": True}


def test_family_derivation_keeps_rhythmic_displacement(workspace):
    later = alternatives(generate(transformations=[{"kind": "rhythmic-displacement", "beats": 0.5}], constraints={}))["alt-1"]
    derived = later["steps"][0]["args"]
    assert [e["beat"] for e in derived["events"]] == [b + .5 for b, _, _ in MOTIF]
    assert later["steps"][1]["args"]["start"] == 4
    # An earlier onset moves the Pattern origin and its placement together, so placed onsets match the offer.
    earlier = alternatives(generate(transformations=[{"kind": "rhythmic-displacement", "beats": -0.5}], constraints={},
                                    event_ids=["m-1", "m-2", "m-3", "m-4"]))["alt-1"]
    assert [e["beat"] for e in earlier["steps"][0]["args"]["events"]] == [b - .5 for b, _, _ in MOTIF[1:]]
    assert earlier["steps"][1]["args"]["start"] == 3.5
