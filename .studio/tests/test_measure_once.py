# SPDX-License-Identifier: GPL-3.0-or-later
"""Measure once (issue #84, owner decision D1): analysis method 2.

Every file reports its sample peak; true peak and loudness are measured once per distinct deliverable PCM
(premaster and master) by the master measurement, and normalize (gain mode), render.json and analysis share that
one measurement. The FFmpeg loudnorm pass analysis used before stays here as an independent oracle."""
import numpy as np
import pytest
import soundfile as sf

import legacy_equivalence as harness
from tools import mastering, paths, studio
from tools.mia_core import dispatch

PROJECT = harness.PROJECT


@pytest.fixture
def project(tmp_path, monkeypatch):
    harness.install(tmp_path, monkeypatch)


def act(operation, **args):
    revision = dispatch("composition_inspect", {"project_id": PROJECT})["revision"]
    return dispatch(operation, {"project_id": PROJECT, "revision": revision, **args})


def run(label, monkeypatch, production=None):
    monkeypatch.setattr(paths, "RUN", label)
    p = studio.load(PROJECT)
    manifest = studio.render_project(p, production=production)
    return p, manifest, studio.analyze(p, charts=False)


def test_stems_report_sample_peak_and_deliverables_share_one_true_peak(project, monkeypatch):
    p, manifest, analysis = run("once", monkeypatch)
    measured = manifest["master_measurement"]
    assert studio.ANALYSIS_METHOD == "2"
    deliverables = {paths.audio_path(p, name).name for name in studio.DELIVERABLES}
    assert len(analysis["files"]) > len(deliverables) and deliverables <= set(analysis["files"])
    for name, result in analysis["files"].items():
        assert "true_peak_4x_dbtp" not in result and result["peak_dbfs"] is not None
        if name not in deliverables:
            assert "true_peak_dbtp" not in result, name          # a stem: sample peak only
    assert analysis["files"]["premaster.wav"]["true_peak_dbtp"] == measured["premaster"]["true_peak_dbtp"]
    master = paths.audio_path(p, "master.wav").name
    assert analysis["files"][master]["true_peak_dbtp"] == measured["delivery"]["true_peak_dbtp"]
    # The master's loudness is the render's measurement of the same PCM, reused rather than measured again.
    assert analysis["loudness"]["integrated_lufs"] == measured["delivery"]["integrated_lufs"]
    assert analysis["loudness"]["true_peak_dbtp"] == measured["delivery"]["true_peak_dbtp"]
    assert analysis["loudness"]["input_i"] == measured["delivery"]["integrated_lufs"]
    assert analysis["evidence_reuse"]["reused"] == ["master-measurement"]
    assert not any(label.startswith("loudness:") for label in analysis["evidence_reuse"]["computed"])

    # Oracles: the measurement equals a direct computation on the delivered file, and agrees with the FFmpeg
    # loudnorm pass analysis method 1 used, within the documented independent-implementation tolerance.
    delivered, rate = sf.read(paths.audio_path(p, "master.wav"), dtype="float32", always_2d=True)
    direct = mastering.measure(delivered.T, rate, ceiling_dbtp=measured["declared"]["max_true_peak"], fixed_point=True)
    assert direct["integrated_lufs"] == measured["delivery"]["integrated_lufs"]
    assert direct["true_peak_dbtp"] == measured["delivery"]["true_peak_dbtp"]
    ffmpeg = studio.loudness(paths.audio_path(p, "master.wav"))
    # (FFmpeg's loudnorm print differs most on short programs: 0.3 LU on this 11 s fixture, 0.05 LU on #72's 130 s PB-8X5.)
    assert abs(float(ffmpeg["input_i"]) - analysis["loudness"]["integrated_lufs"]) <= .5
    assert abs(float(ffmpeg["input_tp"]) - analysis["loudness"]["true_peak_dbtp"]) <= .2


def test_sample_peak_measure_is_bound_to_the_samples(project, monkeypatch):
    rate = 48000
    x = np.zeros((rate * 2, 2), dtype=np.float32)
    x[1000, 0] = .5
    x[2000, 1] = -.25
    result = studio._file_measure(x, rate)
    assert result["peak_dbfs"] == pytest.approx(20 * np.log10(.5))
    assert result["clipped_samples"] == 0 and result["non_silent"] and result["finite"]
    assert set(result) == {"sample_rate", "channels", "frames", "seconds", "finite", "peak_dbfs", "rms_dbfs",
                           "non_silent", "clipped_samples", "first_20ms_peak", "last_1s_rms_dbfs"}


def test_gain_normalization_reports_its_output_from_the_shared_measurement(project, monkeypatch):
    identity = act("production_create", name="Loud")["changed"]["id"]
    act("production_edit", production_id=identity,
        changes={"master": {"loudness": {"mode": "gain", "target_lufs": -18, "max_true_peak": -1}}})
    p, manifest, analysis = run("gain", monkeypatch, production=identity)
    stage, measured = manifest["loudness_stage"], manifest["master_measurement"]["delivery"]
    assert stage["output"]["integrated_lufs"] == measured["integrated_lufs"]
    assert stage["output"]["true_peak_dbtp"] == measured["true_peak_dbtp"]
    assert manifest["evidence_reuse"]["computed"] == ["master-measurement"]   # measured once in the render
    assert analysis["loudness"]["integrated_lufs"] == measured["integrated_lufs"]


def test_blockwise_true_peak_equals_the_whole_signal_oracle(monkeypatch):
    from scipy import signal as sps
    rng = np.random.default_rng(84)
    x = (rng.standard_normal((2, 30011)) * .3).astype(np.float32)
    x[1, 12345] = .99                                    # an isolated peak whose overshoot sits between samples
    monkeypatch.setattr(mastering, "TRUE_PEAK_BLOCK", 1000)
    whole = sps.resample_poly(x.astype(np.float64), 4, 1, axis=-1, window=("kaiser", 8.0))
    blocks = []
    for start in range(0, x.shape[1], 1000):
        end = min(x.shape[1], start + 1000)
        lo, hi = max(0, start - mastering.TRUE_PEAK_MARGIN), min(x.shape[1], end + mastering.TRUE_PEAK_MARGIN)
        up = sps.resample_poly(x[:, lo:hi].astype(np.float64), 4, 1, axis=-1, window=("kaiser", 8.0))
        blocks.append(up[:, 4 * (start - lo):4 * (end - lo)])
    assert np.array_equal(np.concatenate(blocks, axis=1), whole)   # every oversampled value, bit for bit
    assert mastering.true_peak(x) == mastering.true_peak_whole(x)
    assert mastering.true_peak(x[0]) == mastering.true_peak_whole(x[0])
    assert mastering.true_peak(np.zeros((2, 0))) is None
