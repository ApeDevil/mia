# SPDX-License-Identifier: GPL-3.0-or-later
"""Reuse of bus, mix and master stages and pooled render outputs (Mia Engine P1, issue #81).

A repeated render reuses every stage by request key and places its output files from the project pool as hard
links instead of writing them; an edit recomputes only the stages it reaches; altered pooled files are never
placed; and the audio, identities and analysis are the same with and without reuse."""
import json

import numpy as np
import pytest
import soundfile as sf

import mi_support
from tools import output_pool, paths, studio
from tools.mia_core import dispatch
from tools.pcm import same

PROJECT = mi_support.PROJECT
MIX_STAGES = {"bus:classical", "bus:electronic", "mix", "master"}


@pytest.fixture
def project(tmp_path, monkeypatch):
    mi_support.install(tmp_path, monkeypatch)
    monkeypatch.setattr(paths, "RUN", None)


def act(operation, **args):
    revision = dispatch("composition_inspect", {"project_id": PROJECT})["revision"]
    return dispatch(operation, {"project_id": PROJECT, "revision": revision, **args})


def run(label, monkeypatch, **options):
    monkeypatch.setattr(paths, "RUN", label)
    p = studio.load(PROJECT)
    manifest = studio.render_project(p, **options)
    return p, manifest


def inode(path):
    status = path.stat()
    return status.st_dev, status.st_ino


def test_repeated_render_reuses_every_stage_and_links_every_output(project, monkeypatch):
    p, first = run("first", monkeypatch)
    reuse = first["stage_reuse"]
    assert MIX_STAGES <= set(reuse["computed"]) and not set(reuse["reused"]) & MIX_STAGES
    assert first["output_placement"]["placed"] == [] and first["output_placement"]["written"]

    p, second = run("second", monkeypatch)
    reuse = second["stage_reuse"]
    assert MIX_STAGES <= set(reuse["reused"]) and reuse["computed"] == [] and reuse["corrupt"] == []
    assert {s["id"] for s in second["stages"]["stages"] if s["kind"] == "realize"} <= set(reuse["reused"])
    placement = second["output_placement"]
    assert placement["written"] == [] and placement["bytes_written"] == 0 and placement["methods"] == {"hardlink": len(placement["placed"])}
    assert second["outputs"] == first["outputs"] and second["output_pcm"] == first["output_pcm"]
    assert set(second["written"]) == set(second["outputs"])
    for name in first["outputs"]:
        a = paths.project_dir(p) / "Renders/Runs/first" / name
        b = paths.project_dir(p) / "Renders/Runs/second" / name
        assert inode(a) == inode(b) and studio.sha(b) == second["outputs"][name]
    stages = lambda m: {s["id"]: (s["request"], s["artifact"]["sha256"]) for s in m["stages"]["stages"]}
    assert stages(second) == stages(first)
    assert second["mix_gain"] == first["mix_gain"] and second["master_measurement"] == first["master_measurement"]
    mix = lambda m: next(s for s in m["stages"]["stages"] if s["id"] == "mix")
    assert mix(second)["measured"] == mix(first)["measured"] and mix(second)["mix_gain"] == mix(first)["mix_gain"]

    # Without reuse everything is computed and written again, with the same audio.
    p, fresh = run("fresh", monkeypatch, reuse=False)
    assert MIX_STAGES <= set(fresh["stage_reuse"]["computed"]) and fresh["output_placement"]["placed"] == []
    assert all(same(fresh["output_pcm"][n], first["output_pcm"][n]) for n in first["output_pcm"])
    assert stages(fresh) == stages(first)

    # Analysis binds each file to the identity the render recorded and gives the same result.
    a = studio.analyze(p, charts=False)
    monkeypatch.setattr(paths, "RUN", "second")
    b = studio.analyze(studio.load(PROJECT), charts=False)
    assert a["analyzed_pcm"] == b["analyzed_pcm"] and a["files"] == b["files"] and a["loudness"] == b["loudness"]


def test_an_edit_recomputes_only_the_stages_it_reaches(project, monkeypatch):
    p, first = run("first", monkeypatch)
    lead = next(t for t in p.tracks if t.id == "lead")
    act("track_mix_edit", track_id="lead", changes={"gain_db": -4})
    p, edited = run("edited", monkeypatch)
    reuse = edited["stage_reuse"]
    assert {"channel:lead", "bus:" + lead.bus, "mix", "master"} <= set(reuse["computed"])
    other = ({"classical", "electronic"} - {lead.bus}).pop()
    assert "bus:" + other in reuse["reused"] and "realize:lead" in reuse["reused"]
    unchanged = [n for n in first["outputs"] if n.startswith("Stems/") and "lead" not in n and "bus-" not in n]
    assert unchanged and all(n.split("/")[-1] in edited["output_placement"]["placed"] for n in unchanged)
    assert edited["outputs"]["Stems/lead.wav"] != first["outputs"]["Stems/lead.wav"]


def test_altered_pooled_files_are_never_placed_and_folders_never_share_a_write(project, monkeypatch):
    # Two renders into the same folder: the second writes new files, never into the pooled ones of the first.
    p, first = studio.load(PROJECT), studio.render_project(studio.load(PROJECT))
    pool = output_pool.root(p)
    pooled = {f.name: studio.sha(f) for f in pool.iterdir()}
    assert pooled and all(f.stem == digest for f, digest in ((pool / n, d) for n, d in pooled.items()))
    act("track_mix_edit", track_id="lead", changes={"gain_db": -4})
    studio.render_project(studio.load(PROJECT))
    assert all(studio.sha(pool / name) == digest for name, digest in pooled.items())   # the first render's files

    # An altered pooled file is removed and the output written again from its stage.
    p, a = run("a", monkeypatch)
    victim = pool / f"{a['outputs']['Stems/low.wav']}.wav"
    data = bytearray(victim.read_bytes())
    data[-4] ^= 0xFF
    victim.unlink()
    victim.write_bytes(bytes(data))   # a new file: the run folder keeps its own link to the original bytes
    p, b = run("b", monkeypatch)
    assert {"file": "low.wav", "reason": "pooled file does not match its digest"} in b["output_placement"]["corrupt"]
    assert "low.wav" in b["output_placement"]["written"] and b["output_pcm"]["Stems/low.wav"] == a["output_pcm"]["Stems/low.wav"]   # a float WAV's PEAK chunk dates it
    x, _ = sf.read(paths.project_dir(p) / "Renders/Runs/b/Stems/low.wav", dtype="float32")
    y, _ = sf.read(paths.project_dir(p) / "Renders/Runs/a/Stems/low.wav", dtype="float32")
    assert np.array_equal(x, y)


def test_storage_counts_a_shared_output_once(project, monkeypatch):
    run("first", monkeypatch)
    once = dispatch("production_storage", {"project_id": PROJECT})["classes"]["render"]["bytes"]
    run("second", monkeypatch)
    twice = dispatch("production_storage", {"project_id": PROJECT})["classes"]["render"]["bytes"]
    assert twice - once < 2 * 1024 * 1024   # Review records and MIDI only; the audio is shared


def test_missing_stored_audio_under_a_recomputed_bus_is_recomputed_exactly(project, monkeypatch):
    from tools import stage_store
    created = act("production_create", name="Bus", derive="legacy")["changed"]["id"]
    act("production_select", production_id=created)
    p, first = run("first", monkeypatch)
    for pcm in (stage_store.root() / "pcm").glob("*.f32"):
        pcm.unlink()   # every record stays; no stored audio can be read
    item = next(x for x in dispatch("composition_inspect", {"project_id": PROJECT})["project"]["productions"] if x["id"] == created)
    buses = [{**b, "gain_db": -2.0} if b["id"] == "classical" else b for b in item["buses"]]
    act("production_edit", production_id=created, changes={"buses": buses})
    p, edited = run("edited", monkeypatch)
    reuse = edited["stage_reuse"]
    assert "bus:classical" in reuse["computed"] and {"channel:lead", "bus:electronic"} <= set(reuse["reused"])
    assert {item["reason"] for item in reuse["corrupt"]} == {"missing artifact"}
    channels = lambda m: {s["id"]: s["artifact"]["sha256"] for s in m["stages"]["stages"] if s["kind"] == "channel"}
    assert channels(edited) == channels(first)
    p, fresh = run("fresh", monkeypatch, reuse=False)
    assert fresh["output_pcm"] == edited["output_pcm"]
