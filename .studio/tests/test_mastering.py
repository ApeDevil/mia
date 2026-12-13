# SPDX-License-Identifier: GPL-3.0-or-later
"""Mastering and delivery measurement (Mia 0.10, T2).

Measurements are checked against the published K-weighting and against FFmpeg's independent ebur128 filter on
original synthetic signals. Signal-integrity conditions are kept apart: float overs are not clipping, and gain
normalization never adds dynamics processing to meet a target it cannot reach.
"""
import subprocess

import numpy as np
import pytest
import soundfile as sf

import legacy_equivalence as harness
from tools import mastering, paths, studio
from tools.mia_core import dispatch

PROJECT = harness.PROJECT
RATE = 48_000


def tone(seconds=20, rate=RATE):
    t = np.arange(int(seconds * rate)) / rate
    rng = np.random.default_rng(7)
    level = np.where(t < seconds / 2, .1, .4)
    left = level * np.sin(2 * np.pi * 997 * t) + .02 * rng.standard_normal(t.size)
    right = level * np.sin(2 * np.pi * 997 * t + .3)
    return np.stack([left, right]).astype(np.float32)


def ebur128(x, tmp_path):
    from legacy_equivalence import _locked_ffmpeg as get_ffmpeg_exe
    file = tmp_path / "x.wav"
    sf.write(file, x.T, RATE, subtype="FLOAT")
    text = subprocess.run([get_ffmpeg_exe(), "-nostats", "-i", str(file), "-af", "ebur128=peak=true", "-f", "null", "-"],
                          capture_output=True, text=True).stderr
    summary = text[text.rfind("Summary:"):]
    value = lambda label: float(summary.split(label, 1)[1].split()[0])
    return {"I": value("I:"), "LRA": value("LRA:"), "TP": value("Peak:")}


def test_k_weighting_matches_the_published_48_khz_coefficients():
    (b1, a1), (b2, a2) = mastering._k_weighting(48_000)
    assert np.allclose(b1, [1.53512485958697, -2.69169618940638, 1.19839281085285], atol=1e-12)
    assert np.allclose(a1, [1, -1.69065929318241, 0.73248077421585], atol=1e-12)
    assert np.allclose(b2, [1, -2, 1]) and np.allclose(a2, [1, -1.99004745483398, 0.99007225036621], atol=1e-12)


@pytest.mark.parametrize("rate", [44_100, 48_000])
def test_loudness_range_and_true_peak_agree_with_ffmpeg(tmp_path, rate):
    global RATE
    saved, RATE = RATE, rate
    try:
        x = tone(rate=rate)
        ours = mastering.measure(x, rate)
        theirs = ebur128(x, tmp_path)
    finally:
        RATE = saved
    assert abs(ours["integrated_lufs"] - theirs["I"]) <= .1
    assert abs(ours["loudness_range_lu"] - theirs["LRA"]) <= .2
    assert abs(ours["true_peak_dbtp"] - theirs["TP"]) <= .2
    assert ours["momentary_max_lufs"] >= ours["short_term_max_lufs"] - .05 >= ours["integrated_lufs"] - 10
    assert abs(ours["peak_to_loudness_ratio_db"] - (ours["true_peak_dbtp"] - ours["integrated_lufs"])) < 1e-6


def test_silence_is_unmeasurable_not_a_number():
    m = mastering.measure(np.zeros((2, RATE * 5), np.float32), RATE)
    assert m["integrated_lufs"] is None and m["true_peak_dbtp"] is None
    assert mastering.feasibility(m, {"target_lufs": -16, "max_true_peak": -1})["status"] == "unmeasurable"


def test_correlation_distinguishes_mono_wide_and_inverted_signals():
    x = tone()
    assert mastering.correlation(np.stack([x[1], x[1]]), RATE)["overall"] == pytest.approx(1, abs=1e-6)
    inverted = mastering.correlation(np.stack([x[1], -x[1]]), RATE)
    assert inverted["overall"] == pytest.approx(-1, abs=1e-6) and inverted["negative_fraction"] == 1
    rng = np.random.default_rng(3)
    noise = rng.standard_normal((2, RATE * 4)).astype(np.float32)
    assert abs(mastering.correlation(noise, RATE)["overall"]) < .05


def test_float_overs_are_not_clipping_but_flat_tops_and_delivery_overs_are_reported():
    t = np.arange(RATE * 4) / RATE
    over = np.stack([1.5 * np.sin(2 * np.pi * 100 * t)] * 2).astype(np.float32)
    m = mastering.measure(over, RATE, ceiling_dbtp=-1)
    integrity = m["integrity"]
    assert integrity["float_over_full_scale"]["present"] and not integrity["clipped_samples"]["present"]
    assert integrity["delivery_clipping"]["samples"] == integrity["float_over_full_scale"]["samples"] > 0
    assert integrity["insufficient_headroom"]["present"] and integrity["true_peak_violation"]["present"]
    clipped = np.clip(over, -1, 1)
    m = mastering.measure(clipped, RATE)
    assert m["integrity"]["clipped_samples"]["present"] and not m["integrity"]["float_over_full_scale"]["present"]
    # A quiet signal that stays well under full scale has none of the conditions.
    m = mastering.measure(.25 * over, RATE, ceiling_dbtp=-1)
    assert not any(row["present"] for row in m["integrity"].values())
    # Decoded fixed-point delivery: values held at full scale are clipping that already happened.
    fixed = np.clip(over, -mastering.PCM24_FULL_SCALE, mastering.PCM24_FULL_SCALE)
    m = mastering.measure(fixed, RATE, fixed_point=True)
    assert m["integrity"]["clipped_samples"]["present"] and not m["integrity"]["delivery_clipping"]["present"]


def test_feasibility_reports_infeasible_targets_instead_of_adding_dynamics():
    x = tone()
    m = mastering.measure(x, RATE)
    plr = m["peak_to_loudness_ratio_db"]
    reachable = {"target_lufs": round(-1 - plr - 1, 1), "max_true_peak": -1}
    assert mastering.feasibility(m, reachable)["status"] == "feasible"
    impossible = {"target_lufs": -1 - plr + 3, "max_true_peak": -1}
    result = mastering.feasibility(m, impossible)
    assert result["status"] == "infeasible-without-dynamics" and result["shortfall_lu"] == pytest.approx(3, abs=1e-3)
    assert any("dynamic" in option for option in result["options"])


@pytest.fixture
def fixture(tmp_path, monkeypatch):
    harness.install(tmp_path, monkeypatch)


def act(operation, **args):
    revision = dispatch("composition_inspect", {"project_id": PROJECT})["revision"]
    return dispatch(operation, {"project_id": PROJECT, "revision": revision, **args})


def test_every_render_records_master_measurement_and_compliance(fixture):
    manifest = studio.render_project(studio.load(PROJECT))
    measured = manifest["master_measurement"]
    assert measured["declared"]["mode"] == "legacy-loudnorm"
    assert measured["delivery"]["integrity"]["delivery_clipping"]["present"] is False
    assert {row["target"] for row in measured["compliance"]["rows"]} == {"integrated_lufs", "true_peak_dbtp"}
    report = dispatch("production_master_report", {"project_id": PROJECT})
    assert report["available"] and report["current"] and report["production"] == "legacy"
    assert len(dispatch("production_master_references", {})["references"]) >= 3


def test_gain_only_never_adds_dynamics_and_reports_an_infeasible_target(fixture):
    loud = act("production_create", name="Loud")["changed"]["id"]
    act("production_edit", production_id=loud, changes={"master": {"loudness": {
        "mode": "gain", "target_lufs": -8, "max_true_peak": -3, "peak_policy": "limit-gain"}}})
    manifest = studio.render_project(studio.load(PROJECT), production=loud)
    measured = manifest["master_measurement"]
    assert manifest["loudness_stage"]["actual_mode"] == "gain"
    assert measured["feasibility"]["status"] == "infeasible-without-dynamics"
    rows = {row["target"]: row for row in measured["compliance"]["rows"]}
    assert rows["integrated_lufs"]["met"] is False and rows["true_peak_dbtp"]["met"] is True
    # Gain only moves loudness and peak together: the delivered PLR equals the master stage's.
    assert measured["delivery"]["peak_to_loudness_ratio_db"] == pytest.approx(measured["premaster"]["peak_to_loudness_ratio_db"], abs=.15)


def test_dynamic_normalization_is_explicit_and_recorded(fixture):
    dynamic = act("production_create", name="Dynamic")["changed"]["id"]
    act("production_edit", production_id=dynamic, changes={"master": {"loudness": {
        "mode": "loudnorm-dynamic", "target_lufs": -14, "max_true_peak": -1}}})
    manifest = studio.render_project(studio.load(PROJECT), production=dynamic)
    stage = manifest["loudness_stage"]
    assert stage["requested_mode"] == "dynamic" and stage["dynamic_processing"] is True
    assert stage["actual_mode"] in {"dynamic", "linear"}
    none = act("production_create", name="Unchanged")["changed"]["id"]
    manifest = studio.render_project(studio.load(PROJECT), production=none)
    assert manifest["master_measurement"]["feasibility"] == {"status": "not-requested"}
    assert "dynamic_processing" not in manifest["loudness_stage"]


def test_strip_meters_are_measured_from_the_rendered_strips(fixture):
    loud = act("production_create", name="Metered")["changed"]["id"]
    manifest = studio.render_project(studio.load(PROJECT), production=loud)
    strips = manifest["meters"]["strips"]
    assert {"mix", "master"} <= set(strips) and any(key.startswith("channel:") for key in strips)
    for meter in strips.values():
        assert len(meter["peak_dbfs"]) == 2 and meter["silent"] == all(v is None for v in meter["peak_dbfs"])
    assert mastering.meter(np.full((2, RATE), 1.5, np.float32), RATE)["over_full_scale"] is True
    review = dispatch("production_review", {"project_id": PROJECT})
    rendered = next(r for r in review["renders"] if r["production"]["id"] == loud)
    assert rendered["meters"] == strips and rendered["master_measurement"]["integrated_lufs"] is not None
