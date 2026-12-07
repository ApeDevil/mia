# SPDX-License-Identifier: GPL-3.0-or-later
"""Native Graph Instruments in a synthetic v2 project: exact pins, explicit replacement and forking, production
rendering, undo reproduction, capabilities and offline auditions."""
from copy import deepcopy
import json
from pathlib import Path
import shutil

import numpy as np
import pytest
import soundfile as sf

from tools import capabilities, mia_core, native_instruments, operations, paths, studio
from tools.sound_graph_store import graph_save

from native_fixtures import g1_lead, g2_poly

FIXTURES = Path(__file__).parent / "fixtures"
PROJECT = "NATIVE-V2"


@pytest.fixture
def native_v2(tmp_path, monkeypatch):
    draft = tmp_path / f"Projects/{PROJECT}"
    shutil.copytree(FIXTURES / "procedural-reference", draft)
    spec = draft / "Composition/project.json"
    data = json.loads(spec.read_text())
    data.update(id=PROJECT, schema_version=2, patterns=[], clips=[])
    for track in data["tracks"]:
        identity = track["id"]
        events = [{**note, "key": note["pitch"], "kind": "note", "id": f"{identity}-{i}"}
                  for i, note in enumerate(track.pop("notes"))]
        for event in events:
            event.pop("pitch")
        data["patterns"].append({"id": f"{identity}-pattern", "duration": 16, "events": events})
        data["clips"].append({"id": f"{identity}-clip", "pattern": f"{identity}-pattern", "pattern_revision": 1,
                              "track": identity, "start": 0, "duration": 16})
    (tmp_path / ".studio").symlink_to(studio.STUDIO, target_is_directory=True)
    monkeypatch.setattr(paths, "WORKSPACE", tmp_path)
    monkeypatch.setattr(paths, "STUDIO", tmp_path / "isolated-cache")
    monkeypatch.setattr(paths, "CACHE", (tmp_path / "isolated-cache") / ".cache")
    monkeypatch.setattr(paths, "WORKSPACE", tmp_path)
    monkeypatch.setattr(studio, "STUDIO", tmp_path / ".studio")
    spec.write_text(json.dumps(data))
    return {"lead": graph_save(PROJECT, "lead", "Lead", g1_lead()), "poly": graph_save(PROJECT, "poly", "Poly", g2_poly())}


def perform(operation, **args):
    result = mia_core.dispatch(operation, {"project_id": PROJECT, "revision": studio.sha(paths.locate(PROJECT)), **args})
    if operation.startswith("native_"):              # the declared result contract describes the real result
        operations.get(operation).result.model_validate(result)
    return result


def render(monkeypatch, label, tracks=("tone", "pulse")):
    monkeypatch.setattr(paths, "RUN", label)
    production = studio.load(PROJECT)
    studio.render_project(production)
    return [sf.read(paths.audio_path(production, name + ".wav"), always_2d=True)[0] for name in tracks]


def native(project, identity):
    return next(item for item in project.instruments if item.id == identity)


def test_create_pins_the_exact_revision_and_keeps_the_score(native_v2):
    original = studio.load_source(PROJECT)
    created = perform("native_instrument_create", graph_id="lead", owner_id=PROJECT, name="Lead", voices=1,
                      binding={"policy": "legato"}, assign_track="tone")
    project = studio.load_source(PROJECT)
    instrument = native(project, created["changed"]["id"])
    assert instrument.engine == "graph" and instrument.native.graph.revision == native_v2["lead"]["revision"]
    assert instrument.native.graph.owner == PROJECT and instrument.native.policy == "legato"
    record = paths.registry(project)[instrument.assets[0]]
    assert record["origin_kind"] == "graph-instrument" and record["graph_revision"] == native_v2["lead"]["revision"]
    assert project.patterns == original.patterns and project.clips == original.clips
    assert next(t for t in project.tracks if t.id == "tone").instrument == instrument.id


def test_invalid_bindings_are_refused(native_v2):
    with pytest.raises(ValueError, match="stealing"):
        perform("native_instrument_create", graph_id="lead", owner_id=PROJECT, binding={"stealing": True})
    with pytest.raises(ValueError, match="exactly 1 voice"):
        perform("native_instrument_create", graph_id="lead", owner_id=PROJECT, voices=2, binding={"policy": "legato"})


def test_render_reproduces_and_a_new_graph_head_changes_nothing_until_selected(native_v2, monkeypatch):
    created = perform("native_instrument_create", graph_id="poly", owner_id=PROJECT, voices=4, assign_track="tone")
    identity = created["changed"]["id"]
    first = render(monkeypatch, "first")
    assert first[0].shape[1] == 2 and np.isfinite(first[0]).all() and np.abs(first[0]).max() > 1e-3
    again = render(monkeypatch, "again")
    np.testing.assert_array_equal(first[0], again[0])
    revised = deepcopy(native_v2["poly"]["graph"])
    next(n for n in revised["nodes"] if n["id"] == "b")["parameters"]["ratio"] = 3
    head = graph_save(PROJECT, "poly", "Poly", revised, native_v2["poly"]["edit_token"])
    unchanged = render(monkeypatch, "independent-edit")
    np.testing.assert_array_equal(first[0], unchanged[0])
    revisions = mia_core.dispatch("native_instrument_revisions", {"project_id": PROJECT, "instrument_id": identity})
    operations.get("native_instrument_revisions").result.model_validate(revisions)
    assert revisions["current"] == native_v2["poly"]["revision"] and revisions["head"] == head["revision"]
    assert {r["revision"] for r in revisions["revisions"]} >= {head["revision"], revisions["current"]}
    perform("native_instrument_edit", instrument_id=identity, graph_revision=head["revision"])
    replaced = render(monkeypatch, "replacement")
    assert not np.array_equal(first[0], replaced[0])
    np.testing.assert_array_equal(first[1], replaced[1])          # the other Track is untouched
    perform("composition_undo")
    np.testing.assert_array_equal(first[0], render(monkeypatch, "undo")[0])


def test_track_scope_forks_and_duplicate_is_independent(native_v2):
    created = perform("native_instrument_create", graph_id="poly", owner_id=PROJECT, voices=4, assign_track="tone")
    identity = created["changed"]["id"]
    perform("instrument_track_assign", instrument_id=identity, track_id="pulse")
    forked = perform("native_instrument_edit", instrument_id=identity, scope="track", track_id="pulse",
                     binding={"velocity_curve": 2})
    project = studio.load_source(PROJECT)
    tracks = {t.id: t.instrument for t in project.tracks}
    assert tracks["tone"] == identity and tracks["pulse"] != identity
    assert native(project, identity).native.velocity_curve == 1 and native(project, tracks["pulse"]).native.velocity_curve == 2
    duplicate = perform("native_instrument_duplicate", instrument_id=identity, name="Copy")
    copy = native(studio.load_source(PROJECT), duplicate["changed"]["id"])
    assert copy.id != identity and copy.native == native(project, identity).native and copy.name == "Copy"
    assert forked["changed"]["instrument"]["id"] == tracks["pulse"]


def test_program_identity_follows_what_the_realization_reads(native_v2):
    created = perform("native_instrument_create", graph_id="lead", owner_id=PROJECT, voices=1, name="A",
                      parameters={"brightness": 2})
    identity = created["changed"]["id"]
    project = studio.load_source(PROJECT)
    before = native_instruments.program_identity(project, native(project, identity))
    perform("native_instrument_edit", instrument_id=identity, name="Renamed")
    project = studio.load_source(PROJECT)
    assert native_instruments.program_identity(project, native(project, identity)) == before   # names are not acoustic
    perform("native_instrument_edit", instrument_id=identity, parameters={"brightness": 3})
    project = studio.load_source(PROJECT)
    changed = native_instruments.program_identity(project, native(project, identity))
    assert changed["dsp_sha256"] != before["dsp_sha256"] and changed["pinned_revision"] == before["pinned_revision"]


def test_capabilities_report_native_expression_honestly(native_v2):
    created = perform("native_instrument_create", graph_id="lead", owner_id=PROJECT, voices=1, binding={"policy": "legato"})
    project = studio.load_source(PROJECT)
    report = capabilities.instrument_capability(project, native(project, created["changed"]["id"]))
    assert report["continuous"]["pitch.bend"].startswith("applied")
    assert report["continuous"]["expression.curve"].startswith("unavailable")      # G1 does not read expression
    assert report["native"]["playable_keys"][1] < 120 and report["native"]["policy"] == "legato"
    other = capabilities.instrument_capability(project, native(project, "fixture-sine"))
    assert other["continuous"]["pitch.bend"].startswith("unsupported")


def test_offline_audition_is_measured_and_labelled_not_realtime(native_v2):
    created = perform("native_instrument_create", graph_id="poly", owner_id=PROJECT, voices=8)
    result = mia_core.dispatch("native_audition", {"project_id": PROJECT, "instrument_id": created["changed"]["id"],
                                                   "kind": "chord", "key": 60, "seconds": .5})
    operations.get("native_audition").result.model_validate(result)
    assert result["realtime"] is False and result["evidence"]["notes"] == 3 and result["layout"] == "mono"
    assert result["mono"]["peak"] > 1e-3 and len(result["notes"]) == 3
    with pytest.raises(ValueError, match="voices"):
        mia_core.dispatch("native_audition", {"project_id": PROJECT, "instrument_id": created["changed"]["id"],
                                              "kind": "polyphony", "overrides": {"voices": 2}})


def test_project_validation_checks_the_bundle(native_v2):
    created = perform("native_instrument_create", graph_id="lead", owner_id=PROJECT, voices=1, binding={"policy": "legato"})
    project = studio.load_source(PROJECT)
    asset = paths.registry(project)[native(project, created["changed"]["id"]).assets[0]]
    bundle = paths.resolve(asset["path"], project)
    bundle.write_text(bundle.read_text().replace('"duration"', '"duration" ', 1))
    with pytest.raises(ValueError):
        native_instruments.bundle(project, native(project, created["changed"]["id"]))


def test_performance_bend_reaches_native_voices_and_is_unsupported_elsewhere(native_v2, monkeypatch):
    created = perform("native_instrument_create", graph_id="poly", owner_id=PROJECT, voices=4, assign_track="tone")
    plain = render(monkeypatch, "plain")
    performance = perform("performance_create", name="Bent")
    identity = performance["changed"]["id"]
    for clip in ("tone-clip", "pulse-clip"):
        perform("directive_add", performance_id=identity,
                directive={"target": {"kind": "clip", "clip": clip}, "parameter": "pitch.bend",
                           "value": {"points": [{"beat": 0, "cents": 0}, {"beat": .5, "cents": 100}]},
                           "provenance": {"source": "human"}})
    perform("performance_select", performance_id=identity)
    status = mia_core.dispatch("performance_status", {"project_id": PROJECT, "performance_id": identity})
    outcomes = {d["target"]["clip"]: d["outcome"] for d in status["directives"]}
    assert outcomes == {"tone-clip": "applied", "pulse-clip": "unsupported"}
    bent = render(monkeypatch, "bent")
    assert not np.array_equal(plain[0], bent[0])
    np.testing.assert_array_equal(plain[1], bent[1])           # the Faust Track is unchanged and says so
    assert created["changed"]["id"]


def test_auditions_keep_beat_releases_and_velocity_is_reported_unsupported_when_unread(native_v2, monkeypatch):
    slow = deepcopy(native_v2["poly"]["graph"])
    env = next(n for n in slow["nodes"] if n["id"] == "env")
    env.update(primitive="adsr-beats", parameters={"attack": .01, "decay": .1, "sustain": .5, "release": 2})
    saved = graph_save(PROJECT, "slow", "Slow", slow)
    created = perform("native_instrument_create", graph_id="slow", owner_id=PROJECT, voices=2)
    result = mia_core.dispatch("native_audition", {"project_id": PROJECT, "instrument_id": created["changed"]["id"],
                                                   "kind": "note", "seconds": 1})
    assert result["duration"] >= 1 + 1.0 + .05 and saved["revision"]   # two beats of release at 120 BPM, then tail
    # A graph without Note velocity: velocity directives cannot change its sound and say so.
    deaf = deepcopy(native_v2["poly"]["graph"])
    deaf["nodes"] = [n for n in deaf["nodes"] if n["id"] != "velocity"]
    deaf["connections"] = [w for w in deaf["connections"] if w["source"]["node"] != "velocity"]
    next(n for n in deaf["nodes"] if n["id"] == "dynamics")["primitive"] = "gain"
    graph_save(PROJECT, "deaf", "Deaf", deaf)
    perform("native_instrument_create", graph_id="deaf", owner_id=PROJECT, voices=4, assign_track="tone")
    performance = perform("performance_create", name="Loud")["changed"]["id"]
    perform("directive_add", performance_id=performance,
            directive={"target": {"kind": "clip", "clip": "tone-clip"}, "parameter": "dynamics.level",
                       "value": {"mark": "ff"}, "provenance": {"source": "human"}})
    status = mia_core.dispatch("performance_status", {"project_id": PROJECT, "performance_id": performance})
    assert [d["outcome"] for d in status["directives"]] == ["unsupported"]
