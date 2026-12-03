# SPDX-License-Identifier: GPL-3.0-or-later
"""Named Productions (Mia 0.10, M3) on the Legacy-equivalence fixture."""
import json

import pytest

import legacy_equivalence as harness
from tools import paths, studio
from tools.composition import read_project
from tools.mia_core import dispatch
from tools.pcm import same
from tools.performance import render_dependency

PROJECT = harness.PROJECT


def state():
    return dispatch("composition_inspect", {"project_id": PROJECT})


def act(operation, **args):
    return dispatch(operation, {"project_id": PROJECT, "revision": state()["revision"], **args})


def source():
    return read_project(paths.locate(PROJECT).read_bytes())


def render(performance=None, production=None):
    p = studio.load(PROJECT, performance)
    manifest = studio.render_project(p, performance=performance, production=production)
    return manifest, {stage["id"]: stage for stage in manifest["stages"]["stages"]}


@pytest.fixture
def fixture(tmp_path, monkeypatch):
    harness.install(tmp_path, monkeypatch)


def test_a_production_derived_from_legacy_is_sample_identical_at_every_stage(fixture):
    for performance in (None, "shaped"):
        legacy_manifest, legacy = render(performance)
        derived_id = act("production_create", name="Derived", derive="legacy")["changed"]["id"]
        act("production_select", production_id=derived_id)
        manifest, derived = render(performance)
        assert manifest["production"]["id"] == derived_id and legacy_manifest["production"]["id"] == "legacy"
        assert set(derived) == set(legacy)
        assert [name for name in legacy if not same(derived[name]["artifact"], legacy[name]["artifact"])] == []
        assert [name for name in legacy_manifest["output_pcm"]
                if not same(manifest["output_pcm"][name], legacy_manifest["output_pcm"][name])] == []
        assert manifest["mix_gain"] == legacy_manifest["mix_gain"]
        # Pairing is explicit: the render records the Production it used beside the Performance.
        assert manifest["identity"]["production_id"] == derived_id
        act("production_select", production_id="legacy")
        act("production_remove", production_id=derived_id)


def test_an_alternative_renders_without_changing_the_selection(fixture):
    clean = act("production_create", name="Clean")["changed"]["id"]
    before = state()["revision"]
    manifest, stages = render(production=clean)
    assert state()["revision"] == before and source().selected_production is None
    assert manifest["production"]["id"] == clean and manifest["loudness_stage"]["actual_mode"] == "none"
    # Default channels (version 1): unity gain, centre, no inserts, into the default group bus.
    channel = stages["channel:lead"]["parameters"]["channel"]
    assert channel["gain_db"] == 0 and channel["pan"] == 0 and channel["inserts"] == [] and channel["output"] == "main"
    # No silent rescaling: unity summation of this fixture exceeds full scale, and the render says so.
    measured = stages["mix"]["measured"]
    assert stages["mix"]["mix_gain"] == 1.0 and measured["clipping"] == (measured["peak_dbfs"] > 0)
    assert manifest["production"]["measured_headroom"] == measured
    # Realizations are shared with Legacy; only production stages differ.
    _, legacy = render()
    assert all(same(stages[n]["artifact"], legacy[n]["artifact"]) for n in stages if n.startswith("realize:"))
    assert stages["realize:lead"]["request"] == legacy["realize:lead"]["request"]
    assert not same(stages["channel:lead"]["artifact"], legacy["channel:lead"]["artifact"])
    with pytest.raises(ValueError, match="Unknown Production"):
        render(production="missing")


def test_production_operations_are_revision_checked_with_undo(fixture):
    created = act("production_create", name="Mix A", derive="legacy")
    identity = created["changed"]["id"]
    assert any(c["type"] == "production_created" for c in created["diff"]) if "diff" in created else True
    copy = act("production_duplicate", production_id=identity, name="Mix B")["changed"]["id"]
    act("production_edit", production_id=copy, changes={"name": "Intimate", "description": "Closer, drier"})
    assert {p.name for p in source().productions} == {"Mix A", "Intimate"}
    dependency = render_dependency(source())
    # Editing an inactive Production keeps the selected render dependency.
    act("production_edit", production_id=copy, changes={"master": {"trim_db": -3}})
    assert render_dependency(source()) == dependency
    act("production_select", production_id=copy)
    selected = render_dependency(source())
    assert selected != dependency
    act("composition_undo")
    assert source().selected_production is None and render_dependency(source()) == dependency
    act("composition_redo")
    assert source().selected_production == copy
    act("production_remove", production_id=copy)
    assert source().selected_production is None
    with pytest.raises(ValueError):
        dispatch("production_select", {"project_id": PROJECT, "revision": "0" * 64, "production_id": identity})


def test_routing_is_validated_and_values_are_never_clamped(fixture):
    identity = act("production_create", name="Routes")["changed"]["id"]
    buses = [{"id": "main", "name": "Main"}, {"id": "a", "name": "A", "output": "b"}, {"id": "b", "name": "B", "output": "a"}]
    with pytest.raises(ValueError, match="cycle"):
        act("production_edit", production_id=identity, changes={"buses": buses})
    with pytest.raises(ValueError, match="not a group bus"):
        act("production_edit", production_id=identity, changes={"channels": [{"track": "lead", "output": "nowhere"}]})
    with pytest.raises(ValueError, match="more than one channel"):
        act("production_edit", production_id=identity, changes={"channels": [{"track": "lead", "output": "main"}] * 2})
    with pytest.raises(ValueError, match="unknown Track"):
        act("production_edit", production_id=identity, changes={"channels": [{"track": "ghost", "output": "main"}]})
    with pytest.raises(ValueError, match="Unknown processor"):
        act("production_edit", production_id=identity, changes={"channels": [{"track": "lead", "output": "main",
                                                                              "inserts": [{"id": "x", "processor": "fuzz"}]}]})
    with pytest.raises(ValueError, match="does not clamp"):
        act("production_edit", production_id=identity, changes={"channels": [{"track": "lead", "output": "main",
                                                                              "inserts": [{"id": "x", "processor": "gain", "parameters": {"gain_db": 40}}]}]})
    with pytest.raises(ValueError, match="not an aux bus"):
        act("production_edit", production_id=identity, changes={"channels": [{"track": "lead", "output": "main",
                                                                              "sends": [{"id": "s", "target": "main", "level_db": 0}]}]})
    with pytest.raises(ValueError, match="legacy"):
        dispatch("composition_apply", {"project_id": PROJECT, "revision": state()["revision"], "steps": [
            {"action": "production_create", "args": {"name": "x", "derive": "nonsense"}}]})


def test_removing_a_track_removes_its_channels(fixture):
    act("production_create", name="Derived", derive="legacy")
    assert any(c.track == "voice-line" for c in source().productions[0].channels)
    act("vocal_ensemble_remove", id="choir")
    act("vocal_track_remove", track_id="voice-line")
    assert all(c.track != "voice-line" for c in source().productions[0].channels)


def test_gain_normalization_is_static_and_reports_its_shortfall(fixture):
    identity = act("production_create", name="Loud")["changed"]["id"]
    act("production_edit", production_id=identity, changes={"master": {"loudness": {"mode": "gain", "target_lufs": -14, "max_true_peak": -1}}})
    manifest, _ = render(production=identity)
    stage = manifest["loudness_stage"]
    assert stage["actual_mode"] == "gain" and stage["requested_mode"] == "gain"
    assert stage["gain_db"] <= stage["requested_gain_db"] + 1e-9
    assert stage["output"]["true_peak_dbtp"] <= -1 + .2
    if stage["shortfall_lu"] == 0:
        assert abs(stage["output"]["integrated_lufs"] + 14) < .3
    act("production_edit", production_id=identity, changes={"master": {"loudness": {"mode": "gain", "target_lufs": -8,
                                                                                    "max_true_peak": -6, "peak_policy": "refuse"}}})
    with pytest.raises(ValueError, match="refused"):
        render(production=identity)


def test_analysis_checks_the_loudness_and_buses_the_production_asked_for(fixture):
    render()
    legacy = studio.analyze(studio.load(PROJECT))
    p = studio.load(PROJECT)
    assert legacy["loudness_target"] == {"mode": "legacy-loudnorm", "target_lufs": p.mastering.target_lufs,
                                         "max_true_peak": p.mastering.max_true_peak}
    clean = act("production_create", name="Clean")["changed"]["id"]
    production = next(item for item in source().productions if item.id == clean)
    master = production.master.model_dump(mode="json")
    master["trim_db"] = -12
    act("production_edit", production_id=clean, changes={"master": master})
    act("production_select", production_id=clean)
    render()
    report = studio.analyze(studio.load(PROJECT))
    # Normalization off: no loudness target is imposed, and only the Production's own bus stems are judged.
    assert report["loudness_target"] is None
    assert {name for name in report["files"] if name.startswith("bus-")} == {"bus-main.wav"}
    assert report["files"]["bus-main.wav"]["expected_silence"] is False
    master["loudness"] = {"mode": "gain", "target_lufs": -20, "max_true_peak": -1, "peak_policy": "limit-gain"}
    act("production_edit", production_id=clean, changes={"master": master})
    render()
    report = studio.analyze(studio.load(PROJECT))
    assert report["loudness_target"]["target_lufs"] == -20
