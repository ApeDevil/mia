# SPDX-License-Identifier: GPL-3.0-or-later
"""Reuse of analysis evidence, delivery and charts, and deferred charts (Mia 0.14.1, issue #20).

Equal requests must not recompute numeric analysis, master measurement, loudness/delivery encoding or identical
charts; changed audio, method or presentation must; corrupt entries are never used; and the audio, measurements
and report of a render are identical with and without reuse."""
import json
import threading
import time

import numpy as np
import pytest
import soundfile as sf

import legacy_equivalence as harness
from tools import evidence_store, mia_http, mia_review, paths, stage_store, studio
from tools.mia_core import dispatch
from tools.pcm import same

PROJECT = harness.PROJECT
STABLE = ("passed", "loudness_target", "files", "loudness", "sections", "musical", "stereo_correlation", "loudness_stage")


@pytest.fixture
def project(tmp_path, monkeypatch):
    harness.install(tmp_path, monkeypatch)


def act(operation, **args):
    revision = dispatch("composition_inspect", {"project_id": PROJECT})["revision"]
    return dispatch(operation, {"project_id": PROJECT, "revision": revision, **args})


def run(label, monkeypatch, charts=True, **options):
    monkeypatch.setattr(paths, "RUN", label)
    p = studio.load(PROJECT)
    manifest = studio.render_project(p, **options)
    analysis = studio.analyze(p, charts=charts)
    return p, manifest, analysis


def review(p, label, name):
    return mia_review.review_file(p, name, label)


def test_equal_requests_reuse_every_evidence_entry_with_identical_results(project, monkeypatch):
    p, first, a = run("first", monkeypatch)
    # Analysis reuses the render's master measurement instead of measuring the master again (#84).
    assert a["evidence_reuse"]["reused"] == ["master-measurement"] and "measure:premaster.wav" in a["evidence_reuse"]["computed"]
    assert first["evidence_reuse"]["computed"] == ["master-measurement"]
    assert {"loudness", "delivery:flac", "delivery:mp3"} <= set(first["stage_reuse"]["computed"])
    charts = json.loads(review(p, "first", "charts.json").read_text())
    assert charts["state"] == "available" and set(charts["evidence_reuse"]["computed"]) == {"chart:overview.png", "chart:piano-roll.png"}

    p, second, b = run("second", monkeypatch)
    assert b["evidence_reuse"]["computed"] == [] and b["evidence_reuse"]["reused"] == a["evidence_reuse"]["computed"] + ["master-measurement"]
    assert second["evidence_reuse"]["reused"] == ["master-measurement"]
    assert {"loudness", "delivery:flac", "delivery:mp3"} <= set(second["stage_reuse"]["reused"])
    assert json.loads(review(p, "second", "charts.json").read_text())["evidence_reuse"]["computed"] == []
    # Identical delivered audio and evidence; the reused delivery files are byte-identical copies.
    assert all(same(second["output_pcm"][n], first["output_pcm"][n]) for n in first["output_pcm"])
    for name in ("master.flac", "preview.mp3"):
        assert first["outputs"]["Masters/" + studio.audio_path(p, name).name] == second["outputs"]["Masters/" + studio.audio_path(p, name).name]
    assert second["loudness_stage"] == first["loudness_stage"] and second["master_measurement"] == first["master_measurement"]
    assert {k: b[k] for k in STABLE} == {k: a[k] for k in STABLE}
    for name in ("overview.png", "piano-roll.png"):
        assert review(p, "first", name).read_bytes() == review(p, "second", name).read_bytes()

    # Without reuse everything is computed again, and the results are the same.
    p, fresh, c = run("fresh", monkeypatch, reuse=False)
    assert {"loudness", "delivery:flac", "delivery:mp3"} <= set(fresh["stage_reuse"]["computed"])
    assert all(same(fresh["output_pcm"][n], first["output_pcm"][n]) for n in first["output_pcm"])
    assert fresh["master_measurement"] == first["master_measurement"] and {k: c[k] for k in STABLE} == {k: a[k] for k in STABLE}


def test_changed_audio_method_and_presentation_invalidate_only_what_they_change(project, monkeypatch):
    p, first, a = run("first", monkeypatch)
    act("track_mix_edit", track_id="kit", changes={"gain_db": -3})
    p, second, b = run("mix", monkeypatch)
    computed = set(b["evidence_reuse"]["computed"])
    assert "measure:kit.wav" in computed and "measure:premaster.wav" in computed and "master-measurement" in b["evidence_reuse"]["reused"]
    assert "measure:lead.wav" in b["evidence_reuse"]["reused"]                    # an unchanged stem is reused
    assert second["evidence_reuse"]["computed"] == ["master-measurement"]
    assert "delivery:mp3" in second["stage_reuse"]["computed"]
    charts = json.loads(review(p, "mix", "charts.json").read_text())["evidence_reuse"]
    assert charts["computed"] == ["chart:overview.png"] and charts["reused"] == ["chart:piano-roll.png"]   # notes unchanged

    # A method change misses every measurement and the master measurement.
    monkeypatch.setattr(studio, "ANALYSIS_METHOD", "test-changed")
    p, third, c = run("method", monkeypatch)
    assert c["evidence_reuse"]["reused"] == ["master-measurement"] and third["evidence_reuse"]["computed"] == ["master-measurement"]


def test_corrupt_entries_are_reported_and_recomputed(project, monkeypatch):
    p, first, a = run("first", monkeypatch)
    folder = evidence_store.root()
    values = [f for f in folder.glob("*.json") if json.loads(f.read_text())["kind"] == "value"]
    record = json.loads(values[0].read_text())
    record["value"] = {"tampered": True}
    values[0].write_text(json.dumps(record))
    png = next(folder.glob("*.png"))
    png.write_bytes(png.read_bytes()[:-10])
    p, second, b = run("second", monkeypatch)
    charts = json.loads(review(p, "second", "charts.json").read_text())["evidence_reuse"]
    reasons = {c["reason"] for c in b["evidence_reuse"]["corrupt"] + second["evidence_reuse"]["corrupt"] + charts["corrupt"]
               + second["output_placement"]["corrupt"] + second["meter_reuse"]["corrupt"]}   # evidence values too (#81)
    assert "value does not match its digest" in reasons and "payload does not match its digest" in reasons
    assert {k: b[k] for k in STABLE} == {k: a[k] for k in STABLE} and second["master_measurement"] == first["master_measurement"]
    p, _, c = run("third", monkeypatch)
    assert c["evidence_reuse"]["corrupt"] == [] and c["evidence_reuse"]["computed"] == []


def test_deferred_charts_are_pending_then_available_and_retryable(project, monkeypatch):
    p, _, _ = run("job", monkeypatch, charts="defer")
    studio.report(p)
    assert studio.chart_state(p, "job")["state"] == "pending"
    assert not review(p, "job", "overview.png").exists()
    page = mia_http.project_review(p, "job").decode()
    assert "being drawn" in page and "overview.png" not in page
    rows = {r["run"]: r for r in dispatch("production_review", {"project_id": PROJECT})["renders"]}
    assert rows["job"]["charts"] == "pending" and rows["job"]["validation"] is not None   # evidence confirmed
    # The worker that recorded the request is gone: pending becomes an error, and a retry draws them.
    record = json.loads(review(p, "job", "charts.json").read_text())
    record["worker"] = {"pid": 999_999_999, "start": "0"}
    review(p, "job", "charts.json").write_text(json.dumps(record))
    assert studio.chart_state(p, "job")["state"] == "error"
    monkeypatch.setattr(paths, "RUN", None)
    drawn = dispatch("production_charts", {"project_id": PROJECT, "run": "job"})
    assert drawn["state"] == "available" and review(p, "job", "overview.png").is_file()
    assert "overview.png" in mia_http.project_review(p, "job").decode()


def test_charts_refuse_audio_that_differs_from_the_analyzed_master(project, monkeypatch):
    p, _, _ = run("job", monkeypatch, charts="defer")
    master = studio.audio_path(p, "master.wav")
    data, rate = sf.read(master, always_2d=True)
    sf.write(master, data * .5, rate, subtype="PCM_24")
    state = studio.draw_charts(p, "job")
    assert state["state"] == "error" and "differs from the analyzed audio" in state["error"]
    assert not review(p, "job", "overview.png").exists()


def test_historical_reviews_without_chart_records_keep_their_images(project, monkeypatch):
    p, _, _ = run("old", monkeypatch)
    review(p, "old", "charts.json").unlink()
    assert studio.chart_state(p, "old")["state"] == "available"
    review(p, "old", "overview.png").unlink()
    assert studio.chart_state(p, "old")["state"] == "unavailable"


def test_concurrent_requests_compute_an_entry_once(project):
    calls = []

    def compute():
        calls.append(1)
        time.sleep(.3)
        return {"value": 1}

    entry = evidence_store.key("test", {"code": "x"}, {"input": 1})
    results = []
    threads = [threading.Thread(target=lambda: results.append(studio._reuse(evidence_store.Ledger(), "t", entry, compute)))
               for _ in range(3)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert len(calls) == 1 and results == [{"value": 1}] * 3


def test_evidence_is_reusable_storage_and_pruned_explicitly(project, monkeypatch):
    run("first", monkeypatch)
    assert any(evidence_store.root().glob("*.png"))
    planned = stage_store.prune("reusable")
    assert any(name.startswith("stages/evidence/") for name in planned["would_remove"]) and not planned["confirmed"]
    stage_store.prune("reusable", confirm=True)
    assert not list(evidence_store.root().glob("*.json")) and not list(evidence_store.root().glob("*.png"))
