# SPDX-License-Identifier: GPL-3.0-or-later
"""Ardour projection of a Production (Mia 0.10, T4). The native load-and-verify check needs Ardour 9's
luasession and is skipped without it; the projection plan, stems and summation are checked everywhere."""
import json

import numpy as np
import pytest

import legacy_equivalence as harness
from tools import paths, session, studio
from tools.mia_core import dispatch
from tools.pcm import identity


@pytest.fixture
def project(tmp_path, monkeypatch):
    harness.install(tmp_path, monkeypatch)


def act(operation, **args):
    revision = dispatch("composition_inspect", {"project_id": harness.PROJECT})["revision"]
    return dispatch(operation, {"project_id": harness.PROJECT, "revision": revision, **args})


def project_plan(production=None):
    p = studio.load(harness.PROJECT)
    captured = {}
    studio.render_project(p, production=production, until="master", capture=captured)
    return p, captured, session.plan(p, captured)


def routed():
    identity = act("production_create", name="Routed")["changed"]["id"]
    buses = [{"id": "main", "name": "Main", "gain_db": -6},
             {"id": "strings", "name": "Strings", "output": "main", "gain_db": 2},
             {"id": "drums", "name": "Drums", "output": "main", "inserts": [{"id": "glue", "processor": "compressor"}]},
             {"id": "hall", "name": "Hall", "kind": "aux", "inserts": [{"id": "hall-verb", "processor": "reverb_wet"}]}]
    channels = [{"track": "kit", "output": "drums", "gain_db": -3},
                {"track": "lead", "output": "strings", "gain_db": -6, "pan": -.4,
                 "sends": [{"id": "s1", "target": "hall", "level_db": -12, "tap": "pre-fader"}]},
                {"track": "alt", "output": "main", "sends": [{"id": "s2", "target": "hall", "level_db": -12}]}]
    act("production_edit", production_id=identity, changes={"buses": buses, "channels": channels,
                                                           "master": {"trim_db": -3, "inserts": [{"id": "ceiling", "processor": "limiter"}]}})
    return identity


def test_routing_is_projected_without_applying_gain_twice(project):
    identity = routed()
    p, captured, projection = project_plan(identity)
    routes = {r["name"]: r for r in projection["routes"]}
    # Channels carry post-fader stems: the Ardour fader stays at unity and the Mia fader is only recorded.
    lead = routes["Lead"]
    assert lead["kind"] == "track" and lead["fader"] == 1 and lead["active"] and lead["output"] == "Strings"
    assert "-6.00 dB" in lead["comment"] and "unity" in lead["comment"]
    assert np.array_equal(session.stem(lead, projection), captured["channels"]["lead"])
    # A plain group stays an editable Ardour bus with its fader; nested editable groups route into each other.
    assert routes["Main"]["kind"] == "bus" and routes["Main"]["fader"] == pytest.approx(10 ** (-6 / 20))
    assert routes["Strings"]["kind"] == "bus" and routes["Strings"]["output"] == "Main"
    # A bus with inserts and every aux return are baked tracks; what feeds a baked group is reference only.
    assert routes["Drums"]["kind"] == "track" and routes["Drums"]["role"] == "baked-group" and routes["Drums"]["output"] == "Main"
    assert routes["Kit"]["role"] == "reference" and not routes["Kit"]["active"] and routes["Kit"]["output"] is None
    assert routes["Hall"]["role"] == "baked-aux" and routes["Hall"]["output"] == "Master"
    # The static master trim is the master fader; master inserts and loudness are recorded as not included.
    assert projection["master"]["fader"] == pytest.approx(10 ** (-3 / 20)) and projection["stem_gain"] is None
    assert any("limiter" in item for item in projection["master"]["not_included"])
    # Summing the projection as Ardour does reproduces the Mia mix stage.
    assert np.max(np.abs(session.simulate(projection) - captured["mix"])) < 1e-5


def test_legacy_projection_keeps_the_two_groups_and_its_headroom(project):
    p, captured, projection = project_plan("legacy")
    buses = [r for r in projection["routes"] if r["kind"] == "bus"]
    assert {r["name"] for r in buses} == {"Classical", "Electronic"}
    assert projection["master"]["fader"] == pytest.approx(captured["mix_gain"]) and captured["mix_gain"] <= 1
    assert all(r["fader"] == 1 for r in projection["routes"] if r["kind"] == "track")
    assert np.max(np.abs(session.simulate(projection) - captured["mix"])) < 1e-5


def test_lanes_and_out_of_range_gain_are_baked(project):
    identity = routed()
    act("production_edit", production_id=identity, changes={"automation": [
        {"id": "trim-ride", "target": {"kind": "master", "parameter": "trim_db"}, "points": [{"beat": 0, "value": -6}, {"beat": 4, "value": 0}]},
        {"id": "main-ride", "target": {"kind": "bus", "bus": "main", "parameter": "gain_db"}, "points": [{"beat": 0, "value": -6}, {"beat": 2, "value": -3}]}]})
    p, captured, projection = project_plan(identity)
    routes = {r["name"]: r for r in projection["routes"]}
    # An automated group is baked, and so is every group inside it; the trim lane is baked into every stem.
    assert routes["Main"]["kind"] == "track" and "automated fader" in routes["Main"]["baked"]
    assert routes["Strings"]["role"] == "reference" and routes["Lead"]["role"] == "reference"
    assert projection["master"]["fader"] == 1 and "lane" in projection["master"]["baked"]
    assert {lane["id"] for lane in projection["automation"]} == {"trim-ride", "main-ride"}
    assert np.max(np.abs(session.simulate(projection) - captured["mix"])) < 1e-5
    act("production_edit", production_id=identity, changes={"automation": [], "master": {"trim_db": 12}})
    _, captured, projection = project_plan(identity)
    assert projection["master"]["fader"] == 1 and "range" in projection["master"]["baked"]
    assert np.max(np.abs(session.simulate(projection) - captured["mix"])) < 1e-4


def test_the_projection_never_touches_the_current_render(project):
    p = studio.load(harness.PROJECT)
    studio.render_project(p)
    record = paths.repdir(p) / "render.json"
    before = record.read_bytes()
    master = identity(paths.audio_path(p, "master.wav"))
    routed_id = routed()
    p = studio.load(harness.PROJECT)
    studio.render_project(p, production=routed_id, until="master", capture={})
    assert record.read_bytes() == before and identity(paths.audio_path(p, "master.wav")) == master


def test_export_refuses_without_ardour_and_writes_nothing(project, monkeypatch):
    monkeypatch.setattr(session, "LUASESSION", paths.STUDIO / "missing-luasession")
    p = studio.load(harness.PROJECT)
    with pytest.raises(RuntimeError, match="luasession"):
        session.export(p)
    assert not paths.session_dir(p).exists()


@pytest.mark.skipif(session.luasession() is None, reason="Ardour 9 luasession is installed only on the workstation")
def test_native_ardour_loads_and_keeps_the_projection(project):
    identity_ = routed()
    p = studio.load(harness.PROJECT)
    result = session.export(p, identity_)
    assert result["summation_check"]["max_abs_deviation"] < 1e-5
    saved = json.loads((paths.session_dir(p).parent / f"{paths.session_dir(p).name}-{identity_}" / "mia-projection.json").read_text())
    assert saved["production"]["id"] == identity_
    with pytest.raises(ValueError, match="already exists"):
        session.export(p, identity_)
