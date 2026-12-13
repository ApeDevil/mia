# SPDX-License-Identifier: GPL-3.0-or-later
"""Resource-consumption contracts (Cost-Efficient Design, docs/architecture/cost-efficient-design.md).

Each contract is a declaration next to the code and a check here that fails when the code stops honouring it:
every cache area is declared and reported, and render workers are bounded and coalesced."""
import os
import re
import signal
import subprocess
from pathlib import Path

import pytest

import legacy_equivalence as harness
from tools import mia_core, operations, stage_store
from tools.mia_core import dispatch

PROJECT = harness.PROJECT
TOOLS = Path(__file__).resolve().parents[1] / "tools"


@pytest.fixture
def project(tmp_path, monkeypatch):
    harness.install(tmp_path, monkeypatch)


def test_every_cache_area_written_by_code_is_declared():
    used = set()
    for file in TOOLS.rglob("*.py"):
        used |= set(re.findall(r"\.cache/mia/([a-z0-9-]+)", file.read_text()))
    assert used, "the scan found no cache area; the pattern no longer matches the code"
    assert used <= set(stage_store.CACHE_AREAS), f"undeclared cache areas: {sorted(used - set(stage_store.CACHE_AREAS))}"
    for area, declared in stage_store.CACHE_AREAS.items():
        assert declared["meaning"] and (declared["prune"] is None or declared["prune"] in operations.registry()), area


def test_storage_reports_every_cache_area_and_undeclared_bytes(project):
    base = stage_store.cache_root()
    (base / "graph-previews" / "a").mkdir(parents=True)
    (base / "graph-previews" / "a" / "audio.wav").write_bytes(b"x" * 1000)
    (base / "somebody-else").mkdir()
    (base / "somebody-else" / "blob").write_bytes(b"y" * 300)
    classes = dispatch("production_storage", {})["classes"]
    assert classes["cache:graph-previews"]["bytes"] == 1000 and classes["cache:graph-previews"]["removable"] is False
    assert classes["undeclared:somebody-else"] == {"bytes": 300, "files": 1, "removable": False,
                                                   "meaning": classes["undeclared:somebody-else"]["meaning"]}
    assert "cache:vocals" not in classes   # an empty area is not listed


def test_render_jobs_coalesce_equal_requests_and_queue_past_the_worker_limit(project, monkeypatch):
    """A waiting job costs a record, not a process: workers stay within MIA_RENDER_JOBS (#46, #83)."""
    started, popen = [], subprocess.Popen
    monkeypatch.setattr(mia_core.subprocess, "Popen", lambda command, **options: started.append(command) or
                        popen(["sleep", "60"], **options))
    monkeypatch.setenv("MIA_RENDER_JOBS", "1")
    try:
        first = mia_core.run_job(PROJECT)
        again = mia_core.run_job(PROJECT)   # the same request while it is unfinished joins it: no second worker
        assert again["id"] == first["id"] and again["joined"] is True and len(started) == 1
        passage = mia_core.run_job(PROJECT, audition={"start": 0, "end": 4})   # a different request waits
        assert passage["state"] == "queued" and len(started) == 1
        assert len(mia_core._active_jobs()) == 1
    finally:
        for record in mia_core._active_jobs():
            os.kill(record["worker_pid"], signal.SIGKILL)


def test_render_job_limit_is_validated(monkeypatch):
    monkeypatch.setenv("MIA_RENDER_JOBS", "0")
    with pytest.raises(ValueError, match="at least 1"):
        mia_core.render_job_limit()
    monkeypatch.setenv("MIA_RENDER_JOBS", "many")
    with pytest.raises(ValueError, match="whole number"):
        mia_core.render_job_limit()
    monkeypatch.delenv("MIA_RENDER_JOBS")
    # One job at a time on a laptop-sized machine (#122), two on larger ones.
    from tools import track_workers
    monkeypatch.setattr(track_workers, "cores", lambda: 4)
    assert mia_core.render_job_limit() == 1
    monkeypatch.setattr(track_workers, "cores", lambda: 8)
    assert mia_core.render_job_limit() == mia_core.DEFAULT_RENDER_JOBS == 2
