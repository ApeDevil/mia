# SPDX-License-Identifier: GPL-3.0-or-later
"""Content-addressed stage reuse, passage audition and storage (Mia 0.10, M5)."""
import json
import threading

import numpy as np
import pytest
import soundfile as sf

import legacy_equivalence as harness
from tools import paths, stage_store, stages, studio
from tools.mia_core import dispatch
from tools.pcm import identity, same

PROJECT = harness.PROJECT


@pytest.fixture
def project(tmp_path, monkeypatch):
    harness.install(tmp_path, monkeypatch)


def act(operation, **args):
    revision = dispatch("composition_inspect", {"project_id": PROJECT})["revision"]
    return dispatch(operation, {"project_id": PROJECT, "revision": revision, **args})


def render(**options):
    manifest = studio.render_project(studio.load(PROJECT), **options)
    return manifest, manifest["stage_reuse"]


def test_hits_partial_invalidation_and_identical_audio(project):
    first, reuse = render()
    assert reuse["reused"] == [] and "realize:lead" in reuse["computed"]
    second, reuse = render()
    assert {"realize:lead", "realize:kit", "channel:lead", "channel:kit"} <= set(reuse["reused"]) and reuse["bytes_reused"] > 0
    # A synthesized (stochastic-capable) realization is never reused from the stage store.
    assert "realize:voice-line" in reuse["computed"] and "channel:voice-line" in reuse["computed"]
    assert all(same(second["output_pcm"][name], first["output_pcm"][name]) for name in first["output_pcm"])
    # A mix edit recomputes only that channel; its realization is reused.
    act("track_mix_edit", track_id="kit", changes={"gain_db": -3})
    _, reuse = render()
    assert "realize:kit" in reuse["reused"] and "channel:kit" in reuse["computed"] and "channel:lead" in reuse["reused"]
    # Reuse can be switched off; the audio is the same.
    off, reuse = render(reuse=False)
    assert reuse["enabled"] is False and reuse["reused"] == []


def test_implementation_and_runtime_changes_miss(project, monkeypatch):
    render()
    monkeypatch.setitem(stages.IMPLEMENTATION, "channel", "changed")
    _, reuse = render()
    assert "realize:lead" in reuse["reused"] and "channel:lead" in reuse["computed"]
    original = stages.runtime
    monkeypatch.setattr(stages, "runtime", lambda ffmpeg=None: {**original(ffmpeg), "pedalboard": "0.0.0-test"})
    _, reuse = render()
    assert reuse["reused"] == []


def test_corrupt_missing_and_interrupted_artifacts_are_never_used(project):
    first, _ = render()
    store = stage_store.root()
    records = {json.loads(f.read_text())["artifact"]["sha256"]: f for f in (store / "records").glob("*.json")}
    # A reused channel stage is read only when a stage it feeds is computed (#81). The bus holding the
    # synthesized voice is computed on every render, so its reused channels are read each time; damage exactly
    # those. (Choosing by checksum order instead depended on the CPU's audio and could pick unread channels.)
    _, warm = render()
    stages = first["stages"]["stages"]
    fed = {name for stage in stages if stage["id"] in warm["computed"] for name in stage["inputs"]}
    read = sorted({stage["artifact"]["sha256"] for stage in stages
                   if stage["kind"] == "channel" and stage["id"] in warm["reused"] and stage["id"] in fed})
    assert len(read) >= 2
    victim = store / "pcm" / f"{read[0]}.f32"
    data = bytearray(victim.read_bytes())
    data[100] ^= 0xFF
    victim.write_bytes(bytes(data))
    missing = store / "pcm" / f"{read[1]}.f32"
    missing.unlink()
    (store / "pcm" / ".partial-interrupted").write_bytes(b"half")
    (store / "records" / ".partial-x").write_bytes(b"{")
    second, reuse = render()
    reasons = {item["reason"] for item in reuse["corrupt"]}
    assert "artifact does not match its digest" in reasons and "missing artifact" in reasons
    assert all(same(second["output_pcm"][n], first["output_pcm"][n]) for n in first["output_pcm"])
    # The corrupt file was replaced by a verified recomputation; a third render reuses again.
    _, reuse = render()
    assert reuse["corrupt"] == [] and reuse["reused"]
    assert records   # every reused artifact had a record
    planned = stage_store.prune("disposable")
    assert any(".partial-" in name for name in planned["would_remove"]) and not planned["confirmed"]


def test_concurrent_writers_leave_one_complete_entry(project):
    signal = np.random.default_rng(1).standard_normal((2, 4800)).astype(np.float32)
    artifact = identity(signal.T, 48_000)
    request = "a" * 64

    def write():
        stage_store.Store().save("channel:x", request, signal, artifact, realization="deterministic")
    threads = [threading.Thread(target=write) for _ in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    hit = stage_store.Store().lookup("channel:x", request, expected_class="deterministic")
    assert hit is not None and np.array_equal(hit[0], signal)
    assert not list(stage_store.root().rglob(".partial-*"))


def test_retained_takes_make_vocal_realizations_reusable(project):
    first, _ = render()
    record = json.loads((paths.repdir(studio.load(PROJECT)) / "render.json").read_text())
    row = record["vocals"]["voice-line"][0]
    revision = dispatch("composition_inspect", {"project_id": PROJECT})["revision"]
    take = dispatch("vocal_take_retain", {"project_id": PROJECT, "revision": revision, "phrase_id": row["phrase"],
                                          "wav_sha256": row["wav_sha256"]})["id"]
    act("vocal_take_select", phrase_id=row["phrase"], take=take)
    render()
    second, reuse = render()
    assert "realize:voice-line" in reuse["reused"]
    assert second["vocals"]["voice-line"][0]["retained_take"] == take   # evidence restored with the reuse


def test_passage_is_exact_absolute_and_unfaded(project):
    manifest, _ = render()
    result = dispatch("production_passage", {"project_id": PROJECT, "start": 4, "end": 8})
    p = studio.load(PROJECT)
    full, rate = sf.read(paths.outdir(p) / "Mixes/premaster.wav", dtype="float32", always_2d=True)
    excerpt, _ = sf.read(result["file"], dtype="float32", always_2d=True)
    assert result["start_frame"] == 4 * 60 / p.tempo * rate and result["fades"] == "none"
    assert np.array_equal(excerpt, full[result["start_frame"]:result["end_frame"]])
    assert result["source_artifact"]["sha256"] == next(s for s in manifest["stages"]["stages"] if s["id"] == "master")["artifact"]["sha256"]
    act("track_mix_edit", track_id="kit", changes={"gain_db": -3})
    with pytest.raises(ValueError, match="no current render"):
        dispatch("production_passage", {"project_id": PROJECT, "start": 4, "end": 8})


def test_storage_classes_and_explicit_prune(project):
    render()
    report = dispatch("production_storage", {"project_id": PROJECT})
    assert report["classes"]["reusable"]["bytes"] > 0 and report["classes"]["retained"]["removable"] is False
    history = sorted(p.name for p in (paths.project_dir(paths.locate(PROJECT)) / "History").rglob("*"))
    planned = dispatch("production_storage_prune", {"scope": "reusable"})
    assert planned["would_remove"] and not planned["confirmed"]
    assert dispatch("production_storage", {})["classes"]["reusable"]["bytes"] == report["classes"]["reusable"]["bytes"]
    done = dispatch("production_storage_prune", {"scope": "reusable", "confirm": True})
    assert done["confirmed"] and dispatch("production_storage", {})["classes"]["reusable"]["bytes"] == 0
    assert sorted(p.name for p in (paths.project_dir(paths.locate(PROJECT)) / "History").rglob("*")) == history
    with pytest.raises(ValueError):
        dispatch("production_storage_prune", {"scope": "retained", "confirm": True})
    _, reuse = render()
    assert reuse["reused"] == []   # pruned stages are simply computed again


def test_audition_of_an_edited_production_is_exact_and_writes_no_render(project):
    """Auditioning an edit reuses stored realizations, renders only to the master stage and leaves Renders and
    Review untouched; the full render of the same revision then has the identical master-stage passage."""
    from tools import mia_core
    identity_of = lambda folder: sorted((f.relative_to(folder).as_posix(), f.stat().st_mtime_ns) for f in folder.rglob("*") if f.is_file())
    render()
    created = act("production_create", name="Edit", derive="legacy")["changed"]["id"]
    if dispatch("composition_inspect", {"project_id": PROJECT})["project"].get("selected_production") != created:
        act("production_select", production_id=created)
    item = next(p for p in dispatch("composition_inspect", {"project_id": PROJECT})["project"]["productions"] if p["id"] == created)
    item["channels"][0]["gain_db"] -= 1.5
    act("production_edit", production_id=created, changes={"channels": item["channels"]})
    p = studio.load(PROJECT)
    folder = paths.project_dir(paths.locate(PROJECT))
    before = identity_of(folder / "Renders"), identity_of(folder / "Review")
    record = {"id": "mia-0123456789abcdef", "audition": {"start": 4, "end": 8}}
    result = mia_core.audition(p, record, None)["audition"]
    assert (identity_of(folder / "Renders"), identity_of(folder / "Review")) == before
    assert paths.OUTPUT is None and result["stage_reuse"]["reused"] > 0
    assert result["fades"] == "none" and "loudness normalization (whole-program)" in result["not_included"]
    manifest, _ = render()
    master = next(s for s in manifest["stages"]["stages"] if s["id"] == "master")
    assert master["request"] == result["master_request"]
    full = dispatch("production_passage", {"project_id": PROJECT, "start": 4, "end": 8})
    assert full["pcm"]["sha256"] == result["pcm"]["sha256"] and full["start_frame"] == result["start_frame"]
    with pytest.raises(ValueError, match="start < end"):
        mia_core.run_job(PROJECT, audition={"start": 8, "end": 4})
