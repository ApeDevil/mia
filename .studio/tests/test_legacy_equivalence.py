# SPDX-License-Identifier: GPL-3.0-or-later
"""Legacy production stays sample-identical to Mia 0.9 at every stage (see legacy_equivalence.py)."""
import json

import pytest

import legacy_equivalence as harness
from tools.pcm import same


def test_legacy_production_is_sample_identical_to_the_0_9_baseline(tmp_path, monkeypatch):
    golden = json.loads(harness.GOLDENS.read_text())
    if harness.fingerprint() != golden["environment"]:
        pytest.skip(f"Unqualified environment for the 0.9 goldens: {harness.fingerprint()} != {golden['environment']}")
    measured = harness.run(tmp_path, monkeypatch)
    for case, stages in golden["cases"].items():
        assert set(measured[case]) == set(stages), case
        differing = [name for name, expected in stages.items()
                     if (measured[case][name] != expected if name == "mix_gain" else not same(measured[case][name], expected))]
        assert not differing, f"{case}: Legacy stages changed: {differing}"
    # M0 evidence: the render records loudnorm's actual mode and decoded PCM identities.
    from tools import paths, studio
    record = json.loads((paths.repdir(studio.load(harness.PROJECT)) / "render.json").read_text())
    assert record["loudness_stage"]["requested_mode"] == "linear"
    assert record["loudness_stage"]["actual_mode"] in {"linear", "dynamic"}
    assert same(record["output_pcm"]["Mixes/unmastered.wav"], measured["shaped"]["Mixes/unmastered.wav"])   # last render


def test_goldens_cover_every_legacy_stage_and_the_performance_reaches_only_its_targets():
    cases = json.loads(harness.GOLDENS.read_text())["cases"]
    neutral, shaped = cases["neutral"], cases["shaped"]
    for kind in ("raw/", "Stems/", "Mixes/unmastered", "Mixes/premaster", "Masters/"):
        assert any(name.startswith(kind) for name in neutral), kind
    assert {"Stems/bus-classical.wav", "Stems/bus-electronic.wav", "raw/recorded-lane", "raw/voice-line"} <= set(neutral)
    # The level curve acts after realization; sung expression changes the realization itself.
    assert neutral["raw/lead"]["sha256"] == shaped["raw/lead"]["sha256"]
    assert neutral["Stems/lead.wav"]["sha256"] != shaped["Stems/lead.wav"]["sha256"]
    assert neutral["raw/voice-line"]["sha256"] != shaped["raw/voice-line"]["sha256"]
    for track in ("alt", "low", "kit", "keys", "recorded-lane"):
        assert neutral[f"Stems/{track}.wav"]["sha256"] == shaped[f"Stems/{track}.wav"]["sha256"], track
