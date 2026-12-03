# SPDX-License-Identifier: GPL-3.0-or-later
"""Observation identity and currency across method implementation changes, pinned evidence and legacy records."""
import json

import pytest

from tools import analysis
from tools.mia_core import dispatch

from tests.mi_support import PROJECT, install


@pytest.fixture
def workspace(tmp_path, monkeypatch):
    return install(tmp_path, monkeypatch)


def run(method="key-candidates"):
    return dispatch("analysis_run", {"project_id": PROJECT, "method": method})


def inspect(observation_id):
    return dispatch("analysis_inspect", {"project_id": PROJECT, "observation_id": observation_id})


def change_code(monkeypatch, file_name="analysis_symbolic.py"):
    """Simulate a corrected implementation of one declared source file without a composition edit."""
    original = analysis._implementation
    monkeypatch.setattr(analysis, "_implementation", lambda source: "changed" if str(source).endswith(file_name) else original(source))


def test_ordinary_analysis_never_serves_a_result_of_earlier_code(workspace, monkeypatch):
    first = run()
    assert first["observation"]["dependencies"]["implementation"]
    assert run()["cache"] == "hit"
    change_code(monkeypatch)
    again = run()
    assert again["cache"] == "miss" and again["observation"]["id"] != first["observation"]["id"]
    assert again["observation"]["dependencies"]["implementation"] != first["observation"]["dependencies"]["implementation"]
    assert again["currency"]["status"] == "current"


def test_implementation_change_without_a_composition_edit_makes_earlier_results_stale(workspace, monkeypatch):
    spec = workspace / "Composition/project.json"
    raw = spec.read_bytes()
    first = run()["observation"]
    assert inspect(first["id"])["currency"]["status"] == "current"
    change_code(monkeypatch)
    currency = inspect(first["id"])["currency"]
    assert currency["status"] == "stale" and currency["changed"] == ["implementation"] and "historical evidence" in currency["reason"]
    assert spec.read_bytes() == raw


def test_helper_module_changes_invalidate_dependent_methods(workspace, monkeypatch):
    keys, motif = run()["observation"], run("motif-discovery")["observation"]
    with monkeypatch.context() as patch:
        change_code(patch, "keys.py")  # A shared music-theory helper.
        assert inspect(keys["id"])["currency"]["changed"] == ["implementation"]
    assert inspect(motif["id"])["currency"]["status"] == "current"
    with monkeypatch.context() as patch:
        change_code(patch, "analysis_symbolic.py")  # Motif methods declare their tonal helper module.
        assert inspect(motif["id"])["currency"]["changed"] == ["implementation"]


def test_pinned_observation_stays_intact_and_is_reported_as_historical(workspace, monkeypatch):
    observation = run()["observation"]
    dispatch("analysis_pin", {"project_id": PROJECT, "observation_id": observation["id"]})
    pinned = workspace / f"Review/Analysis/{observation['id']}.json"
    retained = pinned.read_bytes()
    change_code(monkeypatch)
    inspected = inspect(observation["id"])
    assert inspected["cache"] == "pinned" and inspected["currency"]["status"] == "stale"
    assert inspected["observation"] == json.loads(retained)
    run()  # A new current result is computed beside it.
    assert pinned.read_bytes() == retained
    evidence = dispatch("analysis_evidence", {"project_id": PROJECT})["evidence"]
    assert [(e["id"], e["currency"]["status"], e["has_implementation_digest"]) for e in evidence] == [(observation["id"], "stale", True)]


def test_records_from_before_implementation_digests_remain_readable_and_unverified(workspace):
    observation = run()["observation"]
    dispatch("analysis_pin", {"project_id": PROJECT, "observation_id": observation["id"]})
    pinned = workspace / f"Review/Analysis/{observation['id']}.json"
    legacy = json.loads(pinned.read_bytes())
    del legacy["dependencies"]["implementation"]
    pinned.write_text(json.dumps(legacy))
    (analysis.cache_file(observation["id"])).unlink()
    inspected = inspect(observation["id"])
    assert inspected["observation"]["dependencies"].get("implementation") is None
    assert inspected["currency"]["status"] == "unverified" and "cannot be verified" in inspected["currency"]["reason"]
    # A change to the musical inputs still reports the changed facets first.
    revision = dispatch("composition_inspect", {"project_id": PROJECT})["revision"]
    dispatch("track_context_set", {"project_id": PROJECT, "revision": revision, "track_id": "kit", "pitchedness": "unpitched"})
    after = inspect(observation["id"])["currency"]
    assert after["status"] == "stale" and after["changed"] == ["track_context"]


def test_identical_inputs_in_two_projects_are_separate_observations(workspace):
    first = run("harmonic-rhythm")
    spec = json.loads((workspace / "Composition/project.json").read_text())
    spec["id"] = "MI-TWIN"
    twin = workspace.parent / "MI-TWIN"
    (twin / "Composition").mkdir(parents=True)
    (twin / "Composition/project.json").write_text(json.dumps(spec, indent=2) + "\n")
    second = dispatch("analysis_run", {"project_id": "MI-TWIN", "method": "harmonic-rhythm"})
    assert second["cache"] == "miss" and second["observation"]["id"] != first["observation"]["id"]
    assert second["observation"]["source"]["project_id"] == "MI-TWIN"
    dispatch("analysis_pin", {"project_id": "MI-TWIN", "observation_id": second["observation"]["id"]})


def test_chord_segmentation_inputs_make_chord_results_stale(workspace):
    from tests.test_transactions import call
    first = dispatch("analysis_run", {"project_id": PROJECT, "method": "chord-candidates", "parameters": {"segmentation": "annotations"}})
    call("annotation_add", annotation={"kind": "chord", "target": {"type": "span", "start": 0, "end": 2, "tracks": []},
                                       "value": {"symbol": "Dm"}, "provenance": {"source": "human"}})
    changed = inspect(first["observation"]["id"])["currency"]
    assert changed["status"] == "stale" and "annotations" in changed["changed"]
    again = dispatch("analysis_run", {"project_id": PROJECT, "method": "chord-candidates", "parameters": {"segmentation": "annotations"}})
    assert again["cache"] == "miss"
