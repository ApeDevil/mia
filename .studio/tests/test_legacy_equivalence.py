# SPDX-License-Identifier: GPL-3.0-or-later
"""Legacy production stays sample-identical to Mia 0.9 at every stage (see legacy_equivalence.py)."""
import json

import pytest

import legacy_equivalence as harness
from tools.pcm import same


def test_legacy_production_is_sample_identical_to_the_0_9_baseline(tmp_path, monkeypatch):
    """Two checks, never skipped: (1) on every machine, every stage after realization equals the frozen 0.9 path
    (legacy_reference) run from the same realizations, whose code is unchanged since 0.9; (2) on the qualified
    CPU class and DSP runtime, every stage, realizations included, equals the 0.9 golden digests."""
    import legacy_reference
    assert legacy_reference.realization_source_digest() == legacy_reference.REALIZATION_SOURCE
    golden = json.loads(harness.GOLDENS.read_text())
    measured = harness.run(tmp_path, monkeypatch, reference=True)
    for case, (stages, expected, audio) in measured.items():
        assert set(expected) == set(audio), case
        differing = [name for name, value in expected.items()
                     if (audio[name] != value if name == "mix_gain" else not same(audio[name], value))]
        assert not differing, f"{case}: stages differ from the frozen 0.9 path: {differing}"
    qualified = harness.fingerprint() == golden["environment"]
    if qualified:
        for case, stages in golden["cases"].items():
            current = measured[case][0]
            assert set(current) == set(stages), case
            differing = [name for name, expected in stages.items()
                         if (current[name] != expected if name == "mix_gain" else not same(current[name], expected))]
            assert not differing, f"{case}: Legacy stages changed: {differing}"
    print(f"0.9 goldens {'compared' if qualified else 'not applicable on this CPU class or runtime: ' + json.dumps(harness.fingerprint())}")
    # M0 evidence: the render records loudnorm's actual mode and decoded PCM identities.
    from tools import paths, studio
    record = json.loads((paths.repdir(studio.load(harness.PROJECT)) / "render.json").read_text())
    assert record["loudness_stage"]["requested_mode"] == "linear"
    assert record["loudness_stage"]["actual_mode"] in {"linear", "dynamic"}
    assert same(record["output_pcm"]["Mixes/unmastered.wav"], measured["shaped"][0]["Mixes/unmastered.wav"])   # last render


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
