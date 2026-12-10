# SPDX-License-Identifier: GPL-3.0-or-later
"""Resource-consumption contracts (Cost-Efficient Design, docs/architecture/cost-efficient-design.md).

Each contract is a declaration next to the code and a check here that fails when the code stops honouring it:
every cache area is declared and reported, and render workers are bounded and coalesced."""
import re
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


class Sleeper:
    """A stand-in render worker: a real process that lives until it is stopped."""

    def __init__(self):
        self.started = []
        self.popen = subprocess.Popen   # the real one; the test replaces the module attribute

    def __call__(self, command, **options):
        process = self.popen(["sleep", "60"], **options)
        self.started.append(process)
        return process

    def stop(self):
        for process in self.started:
            process.kill()
            process.wait()


def test_render_jobs_coalesce_equal_requests_and_refuse_past_the_limit(project, monkeypatch):
    sleeper = Sleeper()
    monkeypatch.setattr(mia_core.subprocess, "Popen", sleeper)
    monkeypatch.setenv("MIA_RENDER_JOBS", "2")
    try:
        first = mia_core.run_job(PROJECT)
        assert first["state"] == "running" and len(sleeper.started) == 1
        again = mia_core.run_job(PROJECT)   # the same request while it runs joins it: no second worker
        assert again["id"] == first["id"] and again["joined"] is True and len(sleeper.started) == 1
        passage = mia_core.run_job(PROJECT, audition={"start": 0, "end": 4})   # a different request
        assert passage["id"] != first["id"] and len(sleeper.started) == 2
        with pytest.raises(ValueError, match="at most 2 run at once"):
            mia_core.run_job(PROJECT, audition={"start": 4, "end": 8})
        assert len(sleeper.started) == 2   # refused before any work
        sleeper.stop()
        after = mia_core.run_job(PROJECT)   # a finished worker frees its place and is never joined
        assert after["id"] not in {first["id"], passage["id"]} and len(sleeper.started) == 3
    finally:
        sleeper.stop()


def test_render_job_limit_is_validated(monkeypatch):
    monkeypatch.setenv("MIA_RENDER_JOBS", "0")
    with pytest.raises(ValueError, match="at least 1"):
        mia_core.render_job_limit()
    monkeypatch.setenv("MIA_RENDER_JOBS", "many")
    with pytest.raises(ValueError, match="whole number"):
        mia_core.render_job_limit()
    monkeypatch.delenv("MIA_RENDER_JOBS")
    assert mia_core.render_job_limit() == mia_core.DEFAULT_RENDER_JOBS
