# SPDX-License-Identifier: GPL-3.0-or-later
"""Production Intelligence (Mia 0.10, T3): measured Production evidence and bounded Production Proposals that
reuse the Observation and Proposal architecture: inert, evidence-cited, explicit decision, verified consequences."""
import pytest

import legacy_equivalence as harness
from tools import studio
from tools.mia_core import dispatch

PROJECT = harness.PROJECT
DECISION = {"decided_by": "test-agent", "channel": "agent", "human_confirmed": False}


@pytest.fixture
def project(tmp_path, monkeypatch):
    harness.install(tmp_path, monkeypatch)


def revision():
    return dispatch("composition_inspect", {"project_id": PROJECT})["revision"]


def act(operation, **args):
    return dispatch(operation, {"project_id": PROJECT, "revision": revision(), **args})


def render(production):
    studio.render_project(studio.load(PROJECT), production=production)


def plain():
    """A Production without nonlinear processors: one group, default channels, a static trim."""
    identity = act("production_create", name="Plain")["changed"]["id"]
    act("production_edit", production_id=identity, changes={"master": {"trim_db": -2}})
    return identity


def generate(identity, **args):
    return dispatch("production_proposal_generate", {"project_id": PROJECT, "revision": revision(), "production_id": identity, **args})


def apply(record, alternative):
    return dispatch("proposal_apply", {"project_id": PROJECT, "proposal_id": record["proposal"]["id"],
                                       "alternative_id": alternative, "revision": revision(), "decision": DECISION})


def verify(record, alternative):
    return dispatch("production_proposal_verify", {"project_id": PROJECT, "proposal_id": record["proposal"]["id"],
                                                   "alternative_id": alternative})


def test_production_measurements_are_observations_of_one_render(project):
    identity = plain()
    missing = dispatch("analysis_run", {"project_id": PROJECT, "method": "production-mix"})["observation"]
    assert missing["status"] == "unavailable" and missing["category"] == "measured"
    render(identity)
    observed = dispatch("analysis_run", {"project_id": PROJECT, "method": "production-mix"})["observation"]
    assert observed["status"] == "ok" and observed["score"]["probability"] is False
    result = observed["result"]
    assert result["production"]["id"] == identity
    strips = {row["strip"]: row for row in result["gain_staging"]}
    assert {"channel:lead", "bus:main", "mix", "master"} <= set(strips)
    assert strips["mix"]["headroom_db"] == pytest.approx(-strips["mix"]["peak_dbfs"])
    assert abs(sum(band["power_share"] for band in result["spectrum"]["bands"]) - 1) < 0.05
    assert result["loudness"]["delivery"]["integrated_lufs"] is not None
    assert set(result["clipping"]["premaster"]) >= {"float_over_full_scale", "clipped_samples", "true_peak_violation"}
    assert abs(sum(row["power_share"] for row in result["balance"]) - 1) < 1e-3
    # A mix edit after the render makes the measurement unavailable for the new revision, never silently stale.
    act("production_edit", production_id=identity, changes={"master": {"trim_db": -3}})
    after = dispatch("analysis_run", {"project_id": PROJECT, "method": "production-mix"})["observation"]
    assert after["status"] == "unavailable"


def test_proposals_need_a_current_render_of_a_named_production(project):
    identity = plain()
    with pytest.raises(ValueError, match="No measured render"):
        generate(identity)
    render(None)
    with pytest.raises(ValueError, match="Legacy is frozen"):
        generate("legacy")
    with pytest.raises(ValueError, match="render .* first"):
        generate(identity)
    render(identity)
    with pytest.raises(ValueError, match="never clamped"):
        generate(identity, peak_dbfs=3)


def test_master_trim_is_inert_until_applied_and_its_consequence_is_verified(project):
    identity = plain()
    render(identity)
    before = revision()
    record = generate(identity, kinds=["master-trim"], peak_dbfs=-9)
    assert revision() == before and record["applicability"]["state"] == "open"
    alternative = record["proposal"]["alternatives"][0]
    assert alternative["status"] == "offered" and record["proposal"]["scope"]["evidence"]
    assert alternative["steps"][0]["action"] == "production_edit"
    applied = apply(record, "alt-1")
    assert applied["decision"]["verified"] is True and applied["decision"]["human_confirmed"] is False
    pending = verify(record, "alt-1")
    assert pending["render_current"] is False and pending["met"] is False
    render(identity)
    checked = verify(record, "alt-1")
    assert checked["met"], checked["rows"]
    # Undo is a new validated revision; the Proposal is never applied twice.
    dispatch("composition_undo", {"project_id": PROJECT, "revision": revision()})
    assert dispatch("proposal_inspect", {"project_id": PROJECT, "proposal_id": record["proposal"]["id"]})["applicability"]["current"] is False
    with pytest.raises(ValueError, match="already applied"):
        apply(record, "alt-1")


def test_gain_staging_keeps_a_linear_mix_and_balance_reference_meets_its_levels(project):
    identity = plain()
    render(identity)
    record = generate(identity, kinds=["gain-staging", "balance-reference"], peak_dbfs=-24)
    staged, balanced = record["proposal"]["alternatives"]
    assert staged["status"] == "offered", staged.get("reason")
    assert any(row["strip"] == "mix" for row in staged["expected"]) and not staged["not_predicted"]
    apply(record, "alt-1")
    render(identity)
    checked = verify(record, "alt-1")
    assert checked["met"], checked["rows"]
    # A Proposal is applied at most once; its other alternative needs a fresh Proposal from the new render.
    with pytest.raises(ValueError, match="already applied"):
        apply(record, "alt-2")
    fresh = generate(identity, kinds=["balance-reference"])
    apply(fresh, "alt-1")
    render(identity)
    assert verify(fresh, "alt-1")["met"]


def test_an_unreachable_loudness_target_is_reported_not_forced(project):
    identity = plain()
    render(identity)
    record = generate(identity, kinds=["loudness-target", "master-trim"], target_lufs=-8, max_true_peak=-6)
    loudness = record["proposal"]["alternatives"][0]
    assert loudness["status"] == "excluded" and "never adds dynamics" in loudness["reason"]
    reachable = generate(identity, kinds=["loudness-target"], target_lufs=-20, max_true_peak=-1)
    assert reachable["proposal"]["alternatives"][0]["status"] == "offered"
    apply(reachable, "alt-1")
    render(identity)
    assert verify(reachable, "alt-1")["met"]


def test_a_preview_is_heard_through_the_proposed_production(project):
    identity = plain()
    render(identity)
    record = generate(identity, kinds=["master-trim"], peak_dbfs=-12)
    from tools import proposals
    preview = proposals.preview_worker(PROJECT, record["proposal"]["id"], "alt-1")
    assert preview["state"] == "rendered" and preview["production"] == identity
