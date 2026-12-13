# SPDX-License-Identifier: GPL-3.0-or-later
"""Honest render job states (#83): a FIFO queue of at most JOB_QUEUE_LIMIT, `queued` with a position while a job
waits for a worker or for the render lock, `running` only while it renders, and cancel before it starts."""
import subprocess
import sys
import time
from pathlib import Path

import pytest

import legacy_equivalence as harness
from tools import mia_core, operations

PROJECT = harness.PROJECT
FAKE = Path(__file__).with_name("fake_render_worker.py")


@pytest.fixture
def project(tmp_path, monkeypatch):
    harness.install(tmp_path, monkeypatch)


class Workers:
    """Replaces the worker command with the fake worker; remembers every process it started."""

    def __init__(self):
        self.started = []
        self.popen = subprocess.Popen

    def __call__(self, command, **options):
        job = command[3]
        process = self.popen([sys.executable, str(FAKE), str(mia_core.job_root()), job], **options)
        self.started.append((job, process))
        return process

    def release(self, job):
        (mia_core.job_root() / job / "release").touch()

    def stop(self):
        for _, process in self.started:
            if process.poll() is None:
                process.kill()
            process.wait()


@pytest.fixture
def workers(project, monkeypatch):
    fake = Workers()
    monkeypatch.setattr(mia_core.subprocess, "Popen", fake)
    monkeypatch.setenv("MIA_RENDER_JOBS", "2")
    yield fake
    fake.stop()


def until(job, *states, timeout=15):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        status = mia_core.job_status(job)
        if status["state"] in states:
            return status
        time.sleep(0.02)
    raise AssertionError(f"{job} stayed {mia_core.job_status(job)['state']}, expected {states}")


def passage(start):
    return {"start": start, "end": start + 4}


def test_waiting_jobs_report_queued_with_their_position_and_run_in_order(workers):
    first = mia_core.run_job(PROJECT)
    assert first["state"] in {"queued", "running"} and first.get("position") in {1, None}   # running has no position
    until(first["id"], "running")
    joined = mia_core.run_job(PROJECT)   # the same request while it is unfinished joins it
    assert joined["id"] == first["id"] and joined["joined"] is True and len(workers.started) == 1
    second = mia_core.run_job(PROJECT, audition=passage(0))   # its worker starts and waits for the render lock
    third = mia_core.run_job(PROJECT, audition=passage(4))    # no worker yet: one waiter is enough
    assert [job for job, _ in workers.started] == [first["id"], second["id"]]
    assert (second["state"], second["position"]) == ("queued", 1)
    assert (third["state"], third["position"]) == ("queued", 2)
    listed = {job["id"]: job for job in mia_core.jobs()}
    assert listed[first["id"]]["state"] == "running" and "position" not in listed[first["id"]]
    assert (listed[second["id"]]["position"], listed[third["id"]]["position"]) == (1, 2)
    workers.release(first["id"])
    assert until(first["id"], "passed")["state"] == "passed"
    until(second["id"], "running")
    assert mia_core.job_status(third["id"])["position"] == 1
    workers.release(second["id"])
    until(third["id"], "running")       # the finished worker's reaper started the next one
    workers.release(third["id"])
    until(third["id"], "passed")
    assert [job for job, _ in workers.started] == [first["id"], second["id"], third["id"]]


def test_cancel_a_queued_job_with_or_without_its_worker(workers):
    first = mia_core.run_job(PROJECT)
    until(first["id"], "running")
    second = mia_core.run_job(PROJECT, audition=passage(0))
    third = mia_core.run_job(PROJECT, audition=passage(4))
    cancelled = mia_core.dispatch("job_cancel", {"job": third["id"]})   # never had a worker
    assert cancelled["state"] == "cancelled" and len(workers.started) == 2
    operations.get("job_cancel").result.model_validate(cancelled)
    assert mia_core.job_status(second["id"])["position"] == 1
    process = dict(workers.started)[second["id"]]
    cancelled = mia_core.dispatch("job_cancel", {"job": second["id"]})  # its worker waited for the render lock
    assert cancelled["state"] == "cancelled"
    assert process.wait(10) is not None and not (mia_core.job_root() / second["id"] / "started.json").exists()
    with pytest.raises(ValueError, match="Only a queued job can be cancelled.*running"):
        mia_core.job_cancel(first["id"])
    assert mia_core.job_cancel(third["id"])["state"] == "cancelled"   # repeating it changes nothing
    again = mia_core.run_job(PROJECT, audition=passage(4))   # a cancelled job is never joined
    assert again["id"] != third["id"] and again["state"] == "queued"
    workers.release(first["id"])
    until(again["id"], "running")
    workers.release(again["id"])
    until(again["id"], "passed")


def test_the_queue_is_bounded(workers, monkeypatch):
    monkeypatch.setattr(mia_core, "JOB_QUEUE_LIMIT", 3)
    first = mia_core.run_job(PROJECT)
    mia_core.run_job(PROJECT, audition=passage(0))
    mia_core.run_job(PROJECT, audition=passage(4))
    with pytest.raises(ValueError, match="at most 3 wait at once"):
        mia_core.run_job(PROJECT, audition=passage(8))
    assert len(list(mia_core.job_root().glob("*/job.json"))) == 3   # refused before any record or work
    until(first["id"], "running")
    workers.release(first["id"])
    until(first["id"], "passed")
    assert mia_core.run_job(PROJECT, audition=passage(8))["state"] == "queued"   # a finished job frees a place


def test_a_lost_worker_is_failed_and_does_not_hold_the_queue(workers):
    first = mia_core.run_job(PROJECT)
    until(first["id"], "running")
    second = mia_core.run_job(PROJECT, audition=passage(0))
    dict(workers.started)[first["id"]].kill()
    status = until(first["id"], "failed")
    assert "Worker exited" in status["error"] or "without writing a result" in status["error"]
    until(second["id"], "running")
    workers.release(second["id"])
    until(second["id"], "passed")
