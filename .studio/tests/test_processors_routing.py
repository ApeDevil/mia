# SPDX-License-Identifier: GPL-3.0-or-later
"""Processor qualification and Production routing (Mia 0.10, M4)."""
import numpy as np
import pytest

import legacy_equivalence as harness
from tools import paths, processors, studio
from tools.composition import read_project
from tools.mia_core import dispatch
from tools.pcm import same

RATE = 48_000


def impulse(frames=RATE):
    x = np.zeros((2, frames), np.float32)
    x[:, 0] = 1
    return x


def burst(frames=RATE):
    t = np.arange(frames) / RATE
    x = (.25 * np.sin(2 * np.pi * 997 * t) * (t < .25)).astype(np.float32)
    return np.stack((x, .5 * x))


@pytest.mark.parametrize("name", sorted(processors.REGISTRY))
def test_every_processor_is_documented_causal_zero_latency_and_finite(name):
    spec = processors.REGISTRY[name].describe()
    assert spec["latency_samples"] == 0 and spec["tail"] and spec["state"] and spec["runtime"] == "pedalboard"
    for key, parameter in spec["parameters"].items():
        assert parameter["minimum"] <= parameter["default"] <= parameter["maximum"] and parameter["unit"], key
    engaged = {"gain": {"gain_db": -6}, "peak": {"gain_db": 6}, "low_shelf": {"gain_db": 6}, "high_shelf": {"gain_db": -6},
               "compressor": {"threshold_db": -40}, "limiter": {"threshold_db": -20}, "delay": {"mix": .5}}.get(name, {})
    for signal in (impulse(), burst()):
        out = processors.apply(name, engaged, signal.copy(), RATE)
        assert out.shape == signal.shape and out.dtype == np.float32 and np.isfinite(out).all()
    # Zero latency on an engaging impulse: the response starts at the input frame. A wet-only reverb has no
    # direct path; its first reflection is the room, not latency (its dry-plus-wet identity is tested below).
    if name == "reverb_wet":
        name, engaged = "reverb", {}
    out = processors.apply(name, engaged, impulse(), RATE)
    first = int(np.argmax(np.abs(out[0]) > 1e-6))
    assert first == 0, f"{name} responds {first} frames late"
    # Channels are processed independently: silence on one side stays silence.
    one_sided = burst()
    one_sided[1] = 0
    assert np.max(np.abs(processors.apply(name, engaged, one_sided, RATE)[1])) < 1e-6 or name.startswith("reverb") or name == "legacy.track_effects"


def test_values_outside_the_documented_range_are_refused_never_clamped():
    with pytest.raises(ValueError, match="does not clamp"):
        processors.resolve("compressor", {"ratio": 50})
    with pytest.raises(ValueError, match="no parameter"):
        processors.resolve("gain", {"gain": 1})
    with pytest.raises(ValueError, match="finite"):
        processors.resolve("gain", {"gain_db": float("nan")})


def test_unity_dry_insert_reverb_and_wet_only_return():
    x = burst()
    parameters = {"room_size": .6, "damping": .4, "width": 1, "wet_db": -6}
    insert = processors.apply("reverb", parameters, x.copy(), RATE)
    wet = processors.apply("reverb_wet", parameters, x.copy(), RATE)
    # The insert is exactly dry (unity) plus the wet return: the runtime's dry doubling is compensated.
    assert np.max(np.abs(insert - wet - x)) < 1e-5
    silent = processors.apply("reverb", {**parameters, "wet_db": -80}, x.copy(), RATE)
    assert abs(20 * np.log10(np.max(np.abs(silent)) / np.max(np.abs(x)))) < .01
    # Legacy reverb 0.1 keeps its documented +5.1 dB dry: frozen, not corrected.
    legacy = processors.apply("legacy.track_effects", {"highpass": 10, "lowpass": 20000, "reverb": 0, "room": .5}, x.copy(), RATE)
    assert 5.9 < 20 * np.log10(np.max(np.abs(legacy)) / np.max(np.abs(x))) < 6.1


def test_delay_time_is_frame_exact():
    out = processors.apply("delay", {"time_ms": 10, "feedback": 0, "mix": 1}, impulse(), RATE)
    assert int(np.argmax(np.abs(out[0]))) == processors.delay_frames(10, RATE) == 480


def test_bypass_is_bit_exact():
    from tools.production import Insert, run_inserts
    x = burst()
    inserts = [Insert(id="a", processor="compressor", parameters={"threshold_db": -40}, bypass=True),
               Insert(id="b", processor="reverb", bypass=True)]
    assert np.array_equal(run_inserts(inserts, x.copy(), RATE), x)


@pytest.fixture
def project(tmp_path, monkeypatch):
    harness.install(tmp_path, monkeypatch)


def act(operation, **args):
    revision = dispatch("composition_inspect", {"project_id": harness.PROJECT})["revision"]
    return dispatch(operation, {"project_id": harness.PROJECT, "revision": revision, **args})


def render(production):
    p = studio.load(harness.PROJECT)
    manifest = studio.render_project(p, production=production)
    return manifest, {stage["id"]: stage for stage in manifest["stages"]["stages"]}


def test_groups_aux_sends_and_tap_positions(project):
    identity = act("production_create", name="Routed")["changed"]["id"]
    buses = [{"id": "main", "name": "Main", "gain_db": -6},
             {"id": "drums", "name": "Drums", "output": "main", "inserts": [{"id": "glue", "processor": "compressor"}]},
             {"id": "hall", "name": "Hall", "kind": "aux", "inserts": [{"id": "hall-verb", "processor": "reverb_wet"}]}]
    channels = [{"track": "kit", "output": "drums", "gain_db": -3},
                {"track": "lead", "output": "main", "gain_db": -6, "sends": [{"id": "s1", "target": "hall", "level_db": -12, "tap": "pre-fader"}]},
                {"track": "alt", "output": "main", "sends": [{"id": "s2", "target": "hall", "level_db": -12}]}]
    act("production_edit", production_id=identity, changes={"buses": buses, "channels": channels,
                                                           "master": {"trim_db": -12, "inserts": [{"id": "ceiling", "processor": "limiter"}]}})
    manifest, stages = render(identity)
    assert stages["bus:drums"]["inputs"] == ["channel:kit"]
    assert "bus:drums" in stages["bus:main"]["inputs"] and stages["bus:hall"]["inputs"] == ["send:lead:s1", "send:alt:s2"]
    assert stages["mix"]["inputs"] == ["bus:main", "bus:hall"]
    assert {"Stems/bus-main.wav", "Stems/bus-drums.wav", "Stems/bus-hall.wav"} <= set(manifest["outputs"])
    # Pre-fader sends ignore the channel fader; post-fader sends follow it.
    act("production_edit", production_id=identity, changes={"channels": [
        {**channels[0]}, {**channels[1], "gain_db": -20}, {**channels[2], "gain_db": -20}]})
    _, again = render(identity)
    assert same(again["send:lead:s1"]["artifact"], stages["send:lead:s1"]["artifact"])
    assert not same(again["send:alt:s2"]["artifact"], stages["send:alt:s2"]["artifact"])
    assert again["realize:lead"]["request"] == stages["realize:lead"]["request"]


def test_summation_follows_persistent_channel_order(project):
    identity = act("production_create", name="Ordered", derive="legacy")["changed"]["id"]
    _, first = render(identity)
    production = read_project(paths.locate(harness.PROJECT).read_bytes()).productions[0]
    channels = [c.model_dump(mode="json") for c in production.channels]
    act("production_edit", production_id=identity, changes={"channels": list(reversed(channels))})
    _, second = render(identity)
    group = "bus:electronic"
    assert second[group]["inputs"] == list(reversed(first[group]["inputs"]))
    # Reordering is an authored change with its own identity; floating-point sums may then differ in the last bit.
    assert second[group]["request"] != first[group]["request"]
