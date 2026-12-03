# SPDX-License-Identifier: GPL-3.0-or-later
"""Preview storage: inventory, referenced status, explicit pruning, compaction, budget and reuse."""
import json

import pytest

from tools import paths, preview_storage, proposals
from tools.mia_core import dispatch

from tests.mi_support import PROJECT, install
from tests.test_proposals import HUMAN, generate

MIB = 1024 * 1024


@pytest.fixture
def workspace(tmp_path, monkeypatch):
    monkeypatch.delenv("MIA_PREVIEW_BUDGET_MIB", raising=False)
    return install(tmp_path, monkeypatch)


def revision():
    return dispatch("composition_inspect", {"project_id": PROJECT})["revision"]


def fake_render(proposal, alternative, state="rendered", size=MIB):
    """A rendered preview laid out like the detached worker's output, without running the renderer."""
    target = proposals.preview_root(proposal) / alternative
    run = target / f"workspace/Projects/{PROJECT}/Renders/Runs/preview-{alternative}"
    for name, length in [("Stems/lead.wav", size), ("Mixes/premaster.wav", size), ("Masters/fixture.mp3", size // 8)]:
        (run / name).parent.mkdir(parents=True, exist_ok=True)
        (run / name).write_bytes(b"\0" * length)
    review = target / f"workspace/Projects/{PROJECT}/Review/Runs/preview-{alternative}/render.json"
    review.parent.mkdir(parents=True, exist_ok=True)
    review.write_text("{}")
    preview_storage.record_owner(target.parent, PROJECT)
    (target / "started").touch()
    record = proposals.load(PROJECT, proposal)
    (target / "result.json").write_text(json.dumps(
        {"state": state, "alternative": alternative, "source_revision": record["source"]["revision"],
         "audio": str((run / "Masters/fixture.mp3").relative_to(target))}))
    return target


def by_key(report):
    return {(i["proposal_id"], i["alternative"]): i for i in report["previews"]}


def test_inventory_reports_consumption_and_what_is_still_referenced(workspace):
    applied = generate()["proposal"]["id"]
    for alternative in ("alt-1", "alt-2", "original"):
        fake_render(applied, alternative)
    dispatch("proposal_apply", {"project_id": PROJECT, "proposal_id": applied, "alternative_id": "alt-2",
                                "revision": revision(), "decision": HUMAN})
    fresh = generate(transformations=[{"kind": "retrograde"}])["proposal"]["id"]
    fake_render(fresh, "alt-1")
    fake_render(fresh, "original", state="failed")
    running = proposals.preview_root(fresh) / "alt-9"
    running.mkdir()
    (running / "started").touch()
    report = dispatch("proposal_preview_storage", {"project_id": PROJECT})
    items = by_key(report)
    assert items[(applied, "alt-2")]["reason"] == "decision-evidence" and items[(applied, "alt-2")]["referenced"]
    assert items[(applied, "original")]["referenced"]
    assert items[(applied, "alt-1")]["reason"] == "unchosen" and not items[(applied, "alt-1")]["referenced"]
    assert items[(fresh, "alt-1")]["reason"] == "open" and items[(fresh, "alt-1")]["referenced"]
    assert items[(fresh, "original")]["reason"] == "failed" and not items[(fresh, "original")]["referenced"]
    assert items[(fresh, "alt-9")]["reason"] == "running" and items[(fresh, "alt-9")]["referenced"]
    unit = items[(applied, "alt-1")]["unique_bytes"]
    assert 2 * MIB + MIB // 8 < unit < 2 * MIB + MIB // 8 + 1024 and items[(applied, "alt-1")]["intermediate_bytes"] == 2 * MIB
    assert report["reclaimable_unreferenced_bytes"] == unit + items[(fresh, "original")]["unique_bytes"]
    assert report["cache_bytes"] >= report["unique_bytes"] and not report["over_budget"]
    assert "Nothing is removed automatically" in report["policy"]


def test_prune_lists_first_and_never_removes_referenced_previews(workspace):
    applied = generate()["proposal"]["id"]
    for alternative in ("alt-1", "alt-2", "original"):
        fake_render(applied, alternative)
    dispatch("proposal_apply", {"project_id": PROJECT, "proposal_id": applied, "alternative_id": "alt-2",
                                "revision": revision(), "decision": HUMAN})
    stale = generate(transformations=[{"kind": "retrograde"}], pattern_id="answer")["proposal"]["id"]
    before = revision()
    dispatch("track_mix_edit", {"project_id": PROJECT, "revision": before, "track_id": "lead", "changes": {"gain_db": -1}})
    # A Proposal generated before the edit is stale now; generate it from the earlier revision explicitly.
    fake_render(stale, "alt-1")
    root = proposals.preview_root(applied).parent
    files = sorted(p for p in root.rglob("*") if p.is_file())
    plan = dispatch("proposal_preview_prune", {"project_id": PROJECT, "scope": "unreferenced"})
    assert not plan["confirmed"] and "removed" not in plan or plan["removed"] is None
    assert {(p["proposal_id"], p["alternative"], p["reason"]) for p in plan["would_remove"]} == \
           {(applied, "alt-1", "unchosen"), (stale, "alt-1", "stale")}
    assert sorted(p for p in root.rglob("*") if p.is_file()) == files  # Listing removes nothing.
    done = dispatch("proposal_preview_prune", {"project_id": PROJECT, "scope": "unreferenced", "confirm": True})
    assert done["bytes"] == plan["bytes"] and done["kept_referenced"] == 2
    assert not (root / applied / "alt-1").exists() and not (root / stale).exists()
    assert (root / applied / "alt-2/result.json").exists() and (root / applied / "original/result.json").exists()
    # The applied decision still resolves its listening evidence.
    assert proposals.preview_audio(PROJECT, applied, "alt-2").exists()


def test_compaction_keeps_listening_audio_and_review_reports(workspace):
    proposal = generate()["proposal"]["id"]
    target = fake_render(proposal, "alt-2")
    plan = dispatch("proposal_preview_prune", {"project_id": PROJECT, "scope": "intermediates"})
    assert plan["would_remove"][0]["bytes"] == 2 * MIB and plan["would_remove"][0]["reason"] == "open"
    dispatch("proposal_preview_prune", {"project_id": PROJECT, "scope": "intermediates", "confirm": True})
    assert proposals.preview_audio(PROJECT, proposal, "alt-2").stat().st_size == MIB // 8
    assert list(target.rglob("render.json")) and not list(target.rglob("*.wav"))
    item = by_key(dispatch("proposal_preview_storage", {"project_id": PROJECT}))[(proposal, "alt-2")]
    assert item["compacted"] and item["intermediate_bytes"] == 0 and item["referenced"]


def test_budget_refuses_new_previews_with_clear_feedback_and_never_evicts(workspace, monkeypatch):
    proposal = generate()["proposal"]["id"]
    fake_render(proposal, "alt-1", size=2 * MIB)
    monkeypatch.setenv("MIA_PREVIEW_BUDGET_MIB", "1")
    snapshot = sorted(p for p in proposals.preview_root(proposal).rglob("*"))
    with pytest.raises(ValueError, match="budget, so no new preview was started.*Nothing is removed automatically.*proposal_preview_prune"):
        dispatch("proposal_preview", {"project_id": PROJECT, "proposal_id": proposal, "alternative_id": "alt-2"})
    assert sorted(p for p in proposals.preview_root(proposal).rglob("*")) == snapshot
    # A preview that already exists is still served above the budget.
    assert dispatch("proposal_preview", {"project_id": PROJECT, "proposal_id": proposal, "alternative_id": "alt-1"})["state"] == "rendered"
    assert dispatch("proposal_preview_storage", {"project_id": PROJECT})["over_budget"]
    monkeypatch.setenv("MIA_PREVIEW_BUDGET_MIB", "lots")
    with pytest.raises(ValueError, match="whole number"):
        dispatch("proposal_preview_storage", {"project_id": PROJECT})


def test_original_of_the_same_source_revision_is_reused_across_proposals(workspace):
    first = generate()["proposal"]["id"]
    fake_render(first, "original")
    second = generate(transformations=[{"kind": "retrograde"}])["proposal"]["id"]
    reused = dispatch("proposal_preview", {"project_id": PROJECT, "proposal_id": second, "alternative_id": "original"})
    assert reused["state"] == "rendered" and reused["reused_from"] == first
    audio = proposals.preview_audio(PROJECT, second, "original")
    assert audio.stat().st_ino == proposals.preview_audio(PROJECT, first, "original").stat().st_ino


def test_other_projects_previews_are_invisible_and_untouched(workspace):
    proposal = generate()["proposal"]["id"]
    foreign = proposals.preview_root("f" * 64) / "alt-1"
    foreign.mkdir(parents=True)
    (foreign / "result.json").write_text(json.dumps({"state": "failed", "alternative": "alt-1"}))
    preview_storage.record_owner(foreign.parent, "OTHER-PROJECT")
    fake_render(proposal, "alt-1", state="failed")
    report = dispatch("proposal_preview_storage", {"project_id": PROJECT})
    assert {i["proposal_id"] for i in report["previews"]} == {proposal}
    dispatch("proposal_preview_prune", {"project_id": PROJECT, "scope": "unreferenced", "confirm": True})
    assert (foreign / "result.json").exists()


def test_real_preview_inventory_and_compaction(workspace):
    proposal = generate(transformations=[{"kind": "diatonic-transposition", "steps": 1}])["proposal"]["id"]
    assert proposals.preview_worker(PROJECT, proposal, "alt-1")["state"] == "rendered"
    item = by_key(dispatch("proposal_preview_storage", {"project_id": PROJECT}))[(proposal, "alt-1")]
    assert item["intermediate_bytes"] > 0.8 * item["unique_bytes"]  # Stems and mixes dominate a preview.
    dispatch("proposal_preview_prune", {"project_id": PROJECT, "scope": "intermediates", "confirm": True})
    after = by_key(dispatch("proposal_preview_storage", {"project_id": PROJECT}))[(proposal, "alt-1")]
    assert after["unique_bytes"] < 0.2 * item["unique_bytes"]
    assert proposals.preview_audio(PROJECT, proposal, "alt-1").stat().st_size > 1000
    assert (paths.STUDIO / "uv.lock").exists()  # The detached `.studio` link was not followed into the real tree.
