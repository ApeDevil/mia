# SPDX-License-Identifier: GPL-3.0-or-later
"""Bounded per-track worker processes for one render (#101).

A Track's realization and its channel (Performance level curve, inserts, fader) depend on that Track alone, so a
render hands those two stages of the Tracks it has to compute to a small pool of worker processes. Everything that
combines Tracks (sends, buses, mix, master, loudness, delivery, stems and records) stays in the rendering process,
which takes the results in the Production's fixed summation order. Each worker runs the same `processed_track`
with the same stage requests and store, so samples, stage records and request keys are those of a serial render.

Bounds (Cost-Efficient Design): workers × max(MIA_RENDER_JOBS, 2) ≤ usable cores, so the admitted render jobs
together never ask for more cores than the machine offers and one render never takes more than half of them; MIA_RENDER_WORKERS overrides the count (1 renders every Track in
process). At most `workers + 1` Tracks are in flight and results are taken in order, so audio that finished early
but is not yet summed stays bounded too. Workers are spawned: never forked from a process that has already run a
native engine or holds threads (DawDreamer, engine owner thread), and they need no socket in the temporary folder."""
import contextlib
import multiprocessing
import os
import sys
import types
from concurrent.futures import ProcessPoolExecutor

ENVIRONMENT = "MIA_RENDER_WORKERS"


def cores():
    """Cores this process may run on (a container's CPU set, not the host's count)."""
    try:
        return len(os.sched_getaffinity(0))
    except AttributeError:   # not Linux
        return os.cpu_count() or 1


def worker_count():
    value = os.environ.get(ENVIRONMENT, "").strip()
    if value:
        try:
            count = int(value)
        except ValueError:
            raise ValueError(f"{ENVIRONMENT} must be a whole number of track worker processes") from None
        if count < 1:
            raise ValueError(f"{ENVIRONMENT} must be at least 1")
        return count
    from .mia_core import render_job_limit
    # At most half the cores per render, even when one job runs at a time (#122): on PB-8X5 (130 s, 10 Tracks,
    # 4 vCPU) four workers rendered no faster than two (13.3-14.2 s against 13.9 s) and held 0.3 GiB more, past
    # the laptop budget of 1.0 GiB.
    return max(1, cores() // max(render_job_limit(), 2))


# Locations a rendering process may have set after start (a job's run, a disposable workspace): a worker uses the
# rendering process's, not those it would derive itself.
LOCATIONS = ("STUDIO", "WORKSPACE", "CACHE", "STATE_ROOT", "STATE", "RUNTIME", "RUN", "OUTPUT")


def worker_context():
    """What a worker takes from the rendering process besides its arguments."""
    from . import paths, stages
    return {"paths": {name: getattr(paths, name) for name in LOCATIONS}, "implementation": dict(stages.IMPLEMENTATION)}


def _adopt(state):
    from . import paths, stages, studio
    for name, value in state["paths"].items():
        setattr(paths, name, value)
    studio.STUDIO = paths.STUDIO
    stages.IMPLEMENTATION.clear()
    stages.IMPLEMENTATION.update(state["implementation"])


def realize_and_channel(state, p, track_id, duration, code, runtime, reuse, channel, lanes):
    """One Track's realization and channel stage in a worker: the stage records, the store's account of them,
    the realization evidence, the channel output and its strip meter."""
    from . import mastering, stage_store, stages, studio
    _adopt(state)
    track = next(t for t in p.tracks if t.id == track_id)
    recorder = stages.Recorder(p, code, runtime, store=stage_store.Store(enabled=reuse))
    vocals, lane_evidence = {}, {}
    x = studio.processed_track(p, track, duration, vocal_evidence=vocals, lane_evidence=lane_evidence,
                               recorder=recorder, channel=channel, lanes=lanes)
    return {"stages": recorder.stages, "store": recorder.store.report(), "vocals": vocals.get(track_id),
            "lanes": lane_evidence.get(track_id), "signal": x, "meter": mastering.meter(x, p.sample_rate)}


@contextlib.contextmanager
def _without_main():
    """A worker needs only Mia's modules. While workers start, the starting script is hidden from multiprocessing,
    so a worker never imports or re-runs it (a script without a __main__ guard would render again)."""
    main = sys.modules.get("__main__")
    sys.modules["__main__"] = types.ModuleType("__main__")
    try:
        yield
    finally:
        sys.modules["__main__"] = main


class TrackPool:
    """Submits Tracks in summation order and hands back their results in that order, with a bounded window."""

    def __init__(self, jobs, workers):
        self.workers = min(workers, len(jobs))
        self.executor = ProcessPoolExecutor(max_workers=self.workers, mp_context=multiprocessing.get_context("spawn"))
        self.state = worker_context()
        self.waiting = list(jobs)          # (track_id, arguments) not yet submitted
        self.tracks = {track_id for track_id, _ in jobs}
        self.running = {}
        try:
            self._fill()
        except BaseException:
            self.close()
            raise

    def _fill(self):
        with _without_main():
            self._submit()

    def _submit(self):
        while self.waiting and len(self.running) < self.workers + 1:
            track_id, arguments = self.waiting.pop(0)
            self.running[track_id] = self.executor.submit(realize_and_channel, self.state, *arguments)

    def __contains__(self, track_id):
        return track_id in self.tracks

    def result(self, track_id):
        """The result of a Track (taken in submission order); a worker's error is raised here unchanged."""
        future = self.running.pop(track_id)
        self.tracks.discard(track_id)
        try:
            return future.result()
        finally:
            self._fill()

    def close(self):
        self.executor.shutdown(wait=True, cancel_futures=True)
