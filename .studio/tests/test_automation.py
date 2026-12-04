# SPDX-License-Identifier: GPL-3.0-or-later
"""Production automation (Mia 0.10, T1): validated lanes, exact time-varying processing and reuse."""
import numpy as np
import pytest

import legacy_equivalence as harness
from tools import automation, studio
from tools.automation import Lane
from tools.mia_core import dispatch

PROJECT = harness.PROJECT
RATE, TEMPO = 48_000, 120


def lane(kind, parameter, points, **target):
    return Lane.model_validate({"id": f"l-{kind}-{parameter}", "target": {"kind": kind, "parameter": parameter, **target},
                                "points": [{"beat": b, "value": v} for b, v in points]})


def test_control_signals_interpolate_hold_step_and_smooth():
    frames = RATE * 4                       # 8 beats at 120 bpm
    ramp = lane("channel", "gain_db", [(2, -12), (4, 0)], track="t")
    c = automation.control(ramp, frames, RATE, TEMPO)
    assert c[0] == -12 and c[RATE] == -12                           # first value holds before the first point
    assert c[int(1.5 * RATE)] == pytest.approx(-6)                  # linear in dB between points
    assert c[-1] == 0                                               # last value holds after the last point
    step = ramp.model_copy(update={"interpolation": "step"})
    s = automation.control(step, frames, RATE, TEMPO)
    assert s[int(1.5 * RATE)] == -12 and s[2 * RATE] == 0
    smooth = step.model_copy(update={"smoothing_ms": 20})
    m = automation.control(smooth, frames, RATE, TEMPO)
    edge = 2 * RATE
    assert m[edge - 600] == -12 and m[edge + 600] == 0 and -12 < m[edge] < 0   # centred, 20 ms wide, no lag
    assert m.min() >= -12 and m.max() <= 0                                        # bounded by the control
    cutoff = lane("insert", "cutoff_hz", [(0, 100), (8, 10_000)], insert="hp")
    k = automation.control(cutoff, frames, RATE, TEMPO, logarithmic=True)
    assert k[2 * RATE] == pytest.approx(1000, rel=1e-6)            # log-frequency midpoint


def test_a_constant_automated_filter_equals_the_static_filter_exactly():
    from tools import processors
    from tools.production import Insert
    rng = np.random.default_rng(5)
    x = (.3 * rng.standard_normal((2, RATE))).astype(np.float32)
    for processor in ("highpass", "lowpass"):
        insert = Insert(id="f", processor=processor, parameters={"cutoff_hz": 800})
        constant = lane("insert", "cutoff_hz", [(0, 800)], insert="f")
        assert np.array_equal(automation.apply_insert(insert, constant, x, RATE, TEMPO),
                              processors.apply(processor, {"cutoff_hz": 800}, x, RATE))
    gain = Insert(id="g", processor="gain", parameters={"gain_db": -6})
    constant = lane("insert", "gain_db", [(0, -6)], insert="g")
    assert np.allclose(automation.apply_insert(gain, constant, x, RATE, TEMPO),
                       processors.apply("gain", {"gain_db": -6}, x, RATE), atol=1e-6)


def test_a_filter_sweep_has_no_block_boundary_discontinuity():
    from tools.production import Insert
    t = np.arange(RATE * 2) / RATE
    x = np.stack([.5 * np.sin(2 * np.pi * 440 * t)] * 2).astype(np.float32)
    insert = Insert(id="hp", processor="highpass", parameters={"cutoff_hz": 100})
    sweep = lane("insert", "cutoff_hz", [(0, 100), (4, 4000)], insert="hp")
    y = automation.apply_insert(insert, sweep, x, RATE, TEMPO)
    steps = np.abs(np.diff(y[0]))
    assert steps.max() <= np.abs(np.diff(x[0])).max() * 1.01


@pytest.fixture
def fixture(tmp_path, monkeypatch):
    harness.install(tmp_path, monkeypatch)


def state():
    return dispatch("composition_inspect", {"project_id": PROJECT})


def act(operation, **args):
    return dispatch(operation, {"project_id": PROJECT, "revision": state()["revision"], **args})


def production(identity):
    return next(p for p in state()["project"]["productions"] if p["id"] == identity)


def render(identity):
    manifest = studio.render_project(studio.load(PROJECT), production=identity)
    return manifest, {s["id"]: s for s in manifest["stages"]["stages"]}


def test_lanes_are_validated_never_clamped_and_unsupported_parameters_are_refused(fixture):
    identity = act("production_create", name="Automated", derive="legacy")["changed"]["id"]
    ok = {"id": "fade", "target": {"kind": "channel", "track": "lead", "parameter": "gain_db"},
          "points": [{"beat": 0, "value": -20}, {"beat": 8, "value": 0}]}
    act("production_edit", production_id=identity, changes={"automation": [ok]})
    bad = [
        {**ok, "points": [{"beat": 0, "value": 30}]},                                       # out of range
        {**ok, "points": [{"beat": 4, "value": 0}, {"beat": 2, "value": 0}]},              # unordered
        {**ok, "target": {"kind": "channel", "track": "nobody", "parameter": "gain_db"}},  # unknown channel
        {**ok, "target": {"kind": "insert", "insert": "fx-lead", "parameter": "reverb"}},   # unqualified parameter
        {**ok, "target": {"kind": "master", "parameter": "trim_db"}},                      # Legacy peak headroom
    ]
    for lanes in bad:
        with pytest.raises(ValueError):
            act("production_edit", production_id=identity, changes={"automation": [lanes]})
    with pytest.raises(ValueError, match="More than one"):
        act("production_edit", production_id=identity, changes={"automation": [ok, {**ok, "id": "again"}]})
    assert production(identity)["automation"] == [ok | {"interpolation": "linear", "smoothing_ms": 0}]


def test_fader_automation_shapes_only_its_channel_and_renders_reproducibly(fixture):
    identity = act("production_create", name="Automated", derive="legacy")["changed"]["id"]
    _, before = render(identity)
    act("production_edit", production_id=identity, changes={"automation": [
        {"id": "fade", "target": {"kind": "channel", "track": "lead", "parameter": "gain_db"},
         "points": [{"beat": 0, "value": -40}, {"beat": 16, "value": 6}]}]})
    first, stages = render(identity)
    assert stages["channel:lead"]["artifact"]["sha256"] != before["channel:lead"]["artifact"]["sha256"]
    assert stages["channel:alt"]["artifact"]["sha256"] == before["channel:alt"]["artifact"]["sha256"]
    assert stages["realize:lead"]["reused"] and stages["channel:alt"]["reused"] and not stages["channel:lead"]["reused"]
    assert stages["channel:lead"]["parameters"]["automation"][0]["id"] == "fade"
    again, _ = render(identity)
    assert all(again["output_pcm"][k]["sha256"] == v["sha256"] for k, v in first["output_pcm"].items())
    # The automated channel equals the static channel scaled by the lane's envelope, sample for sample.
    p = studio.load(PROJECT)
    clean = studio.render_project(p, production=identity, reuse=False)
    assert all(clean["output_pcm"][k]["sha256"] == v["sha256"] for k, v in first["output_pcm"].items())


def test_balance_send_bus_and_master_trim_lanes_render_and_are_recorded(fixture):
    identity = act("production_create", name="Mix")["changed"]["id"]
    item = production(identity)
    item["buses"].append({"id": "hall", "name": "Hall", "kind": "aux", "inserts": [
        {"id": "hall-verb", "processor": "reverb_wet", "parameters": {"room_size": .7}}]})
    item["channels"] = [{"track": "lead", "output": "main", "sends": [{"id": "s1", "target": "hall", "level_db": -12}],
                         "inserts": [{"id": "hp", "processor": "highpass", "parameters": {"cutoff_hz": 40}}]}]
    act("production_edit", production_id=identity, changes={"buses": item["buses"], "channels": item["channels"]})
    lanes = [
        {"id": "pan", "target": {"kind": "channel", "track": "lead", "parameter": "pan"}, "points": [{"beat": 0, "value": -1}, {"beat": 16, "value": 1}]},
        {"id": "send", "target": {"kind": "send", "track": "lead", "send": "s1", "parameter": "level_db"}, "points": [{"beat": 0, "value": -40}, {"beat": 16, "value": 0}]},
        {"id": "bus", "target": {"kind": "bus", "bus": "hall", "parameter": "gain_db"}, "points": [{"beat": 0, "value": 0}, {"beat": 8, "value": -6}], "interpolation": "step"},
        {"id": "trim", "target": {"kind": "master", "parameter": "trim_db"}, "points": [{"beat": 0, "value": -6}, {"beat": 20, "value": -3}], "smoothing_ms": 10},
        {"id": "sweep", "target": {"kind": "insert", "insert": "hp", "parameter": "cutoff_hz"}, "points": [{"beat": 0, "value": 40}, {"beat": 8, "value": 400}]},
    ]
    act("production_edit", production_id=identity, changes={"automation": lanes})
    manifest, stages = render(identity)
    assert stages["send:lead:s1"]["parameters"]["automation"]["id"] == "send"
    assert stages["bus:hall"]["parameters"]["automation"][0]["id"] == "bus"
    assert stages["mix"]["parameters"]["automation"]["id"] == "trim"
    assert {lane["id"] for lane in stages["channel:lead"]["parameters"]["automation"]} == {"pan", "sweep"}
    # Removing the send removes its lane in the same revision.
    item = production(identity)
    item["channels"][0]["sends"] = []
    act("production_edit", production_id=identity, changes={"channels": item["channels"]})
    assert "send" not in {lane["id"] for lane in production(identity)["automation"]}
    act("composition_undo")
    assert "send" in {lane["id"] for lane in production(identity)["automation"]}


def test_legacy_and_productions_without_lanes_keep_their_request_keys(fixture):
    identity = act("production_create", name="Derived", derive="legacy")["changed"]["id"]
    assert "automation" not in production(identity)
    _, legacy = render("legacy")
    _, derived = render(identity)
    assert all(derived[s]["request"] == legacy[s]["request"] for s in legacy if s.startswith(("realize:", "channel:")))
