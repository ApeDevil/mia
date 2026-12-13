# SPDX-License-Identifier: GPL-3.0-or-later
"""Bounded per-track worker processes and streaming summation (#101): a render with workers equals one without."""
import pytest

import mi_support
from tools import paths, stage_store, studio, track_workers
from tools.mia_core import dispatch
from tools.pcm import same

PROJECT = mi_support.PROJECT


@pytest.fixture
def project(tmp_path, monkeypatch):
    mi_support.install(tmp_path, monkeypatch)
    monkeypatch.setattr(paths, "RUN", None)


def act(operation, **args):
    revision = dispatch("composition_inspect", {"project_id": PROJECT})["revision"]
    return dispatch(operation, {"project_id": PROJECT, "revision": revision, **args})


def routed():
    """Groups, a post-fader and a pre-fader send, and a master insert over the five synthetic Faust Tracks."""
    identity = act("production_create", name="Routed")["changed"]["id"]
    buses = [{"id": "main", "name": "Main", "gain_db": -6},
             {"id": "drums", "name": "Drums", "output": "main", "inserts": [{"id": "glue", "processor": "compressor"}]},
             {"id": "hall", "name": "Hall", "kind": "aux", "inserts": [{"id": "hall-verb", "processor": "reverb_wet"}]}]
    channels = [{"track": "kit", "output": "drums", "gain_db": -3},
                {"track": "lead", "output": "main", "gain_db": -6, "sends": [{"id": "s1", "target": "hall", "level_db": -12, "tap": "pre-fader"}]},
                {"track": "alt", "output": "main", "sends": [{"id": "s2", "target": "hall", "level_db": -12}]},
                {"track": "low", "output": "main"}, {"track": "keys", "output": "drums", "pan": .4}]
    act("production_edit", production_id=identity, changes={"buses": buses, "channels": channels,
                                                           "master": {"trim_db": -12, "inserts": [{"id": "ceiling", "processor": "limiter"}]}})
    return identity


def render(monkeypatch, workers, **options):
    monkeypatch.setenv("MIA_RENDER_WORKERS", str(workers))
    manifest = studio.render_project(studio.load(PROJECT), **options)
    return manifest, {stage["id"]: stage for stage in manifest["stages"]["stages"]}


def test_workers_render_the_serial_samples_records_and_requests(project, monkeypatch):
    identity = routed()
    serial, serial_stages = render(monkeypatch, 1, production=identity, reuse=False)
    parallel, parallel_stages = render(monkeypatch, 3, production=identity, reuse=False)
    assert list(parallel_stages) == list(serial_stages)
    for stage_id, stage in serial_stages.items():
        assert parallel_stages[stage_id]["request"] == stage["request"], stage_id
        assert same(parallel_stages[stage_id]["artifact"], stage["artifact"]), stage_id
    assert set(parallel["output_pcm"]) == set(serial["output_pcm"])
    assert all(same(parallel["output_pcm"][name], pcm) for name, pcm in serial["output_pcm"].items())
    assert parallel["meters"] == serial["meters"]
    assert parallel["stage_reuse"]["computed"] == serial["stage_reuse"]["computed"]


def test_workers_fill_the_store_reuse_it_and_recompute_one_edited_channel(project, monkeypatch):
    identity = routed()
    cold, _ = render(monkeypatch, 2, production=identity)
    assert {"realize:alt", "channel:alt", "realize:kit"} <= set(cold["stage_reuse"]["computed"])
    reused, _ = render(monkeypatch, 2, production=identity)
    assert {"realize:alt", "channel:alt", "bus:main", "master"} <= set(reused["stage_reuse"]["reused"])
    production = dispatch("composition_inspect", {"project_id": PROJECT})["project"]["productions"]
    channels = [{**c, "gain_db": -9.0} if c["track"] == "low" else c for c in next(x for x in production if x["id"] == identity)["channels"]]
    act("production_edit", production_id=identity, changes={"channels": channels})
    partial, stages = render(monkeypatch, 2, production=identity)
    assert "channel:low" in partial["stage_reuse"]["computed"] and "realize:low" in partial["stage_reuse"]["reused"]
    assert "channel:alt" in partial["stage_reuse"]["reused"]
    # The same edit rendered entirely in process gives the same master.
    _, serial = render(monkeypatch, 1, production=identity, reuse=False)
    assert same(stages["master"]["artifact"], serial["master"]["artifact"])
    assert stage_store.root().exists()


def test_worker_bound_counts_admitted_render_jobs(monkeypatch):
    monkeypatch.delenv("MIA_RENDER_WORKERS")
    monkeypatch.setattr(track_workers, "cores", lambda: 8)
    monkeypatch.setenv("MIA_RENDER_JOBS", "2")
    assert track_workers.worker_count() == 4
    monkeypatch.setenv("MIA_RENDER_JOBS", "3")
    assert track_workers.worker_count() == 2
    monkeypatch.setattr(track_workers, "cores", lambda: 1)
    assert track_workers.worker_count() == 1
    # One job at a time still leaves a render half the cores (#122 laptop memory budget).
    monkeypatch.setattr(track_workers, "cores", lambda: 4)
    monkeypatch.setenv("MIA_RENDER_JOBS", "1")
    assert track_workers.worker_count() == 2
    monkeypatch.setenv("MIA_RENDER_WORKERS", "6")
    assert track_workers.worker_count() == 6
    for wrong in ("0", "two"):
        monkeypatch.setenv("MIA_RENDER_WORKERS", wrong)
        with pytest.raises(ValueError, match="MIA_RENDER_WORKERS"):
            track_workers.worker_count()


def test_a_worker_error_is_the_render_error(project, monkeypatch):
    p = studio.load(PROJECT)
    lead = next(t for t in p.tracks if t.id == "lead")
    instrument = next(i for i in p.instruments if i.id == lead.instrument)
    first = min(n.beat for n in lead.notes)
    crowd = [n.model_copy(update={"beat": first}) for n in lead.notes[:1]] * (instrument.voices + 1)
    lead.notes[:] = [*crowd, *lead.notes]
    monkeypatch.setenv("MIA_RENDER_WORKERS", "2")
    with pytest.raises(ValueError, match="start together"):
        studio.render_project(p, reuse=False)
