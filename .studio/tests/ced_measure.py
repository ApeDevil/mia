# SPDX-License-Identifier: GPL-3.0-or-later
"""Cost-Efficient Design measurement on an original synthetic project (issue #46).

Run in a disposable checkout or worktree; it creates Projects/RE-BENCH (the render-efficiency composition) and
refuses to overwrite it:
    cd .studio && mia shell /opt/mia/venv/bin/python tests/ced_measure.py [--requests N] [--out FILE]

Scenarios, each from an empty stage store:
  burst     N equal render requests in quick succession, the way repeated Render clicks or a CLI call during a
            Studio render arrive: workers started, wall time until all finish, worker CPU and peak memory
  storage   after the burst, bytes under the Mia cache against bytes the storage inventory reports
Worker CPU is the user+system time of reaped worker processes (RUSAGE_CHILDREN), peak memory their ru_maxrss."""
import argparse
import json
import resource
import shutil
import sys
import time
from pathlib import Path

studio_dir = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(studio_dir), str(studio_dir / "tests")]

from tools import mia_core, paths, stage_store  # noqa: E402
from tools.mia_core import dispatch  # noqa: E402
import render_efficiency_measure as bench  # noqa: E402


def size(folder):
    return sum(f.stat().st_size for f in folder.rglob("*") if f.is_file()) if folder.exists() else 0


def burst(requests):
    shutil.rmtree(stage_store.root(), ignore_errors=True)
    before = resource.getrusage(resource.RUSAGE_CHILDREN)
    start = time.perf_counter()
    started, refused = [], []
    for _ in range(requests):
        try:
            started.append(mia_core.run_job(bench.PROJECT)["id"])
        except ValueError as error:
            refused.append(str(error))
    jobs = sorted(set(started))
    while any(mia_core.job_status(j).get("state") == "running" or mia_core.job_status(j).get("charts") == "pending"
              for j in jobs):
        time.sleep(0.1)
    wall = time.perf_counter() - start
    time.sleep(0.5)   # let the reaping threads collect the workers
    after = resource.getrusage(resource.RUSAGE_CHILDREN)
    return {"requests": requests, "workers_started": len(jobs), "refused": len(refused),
            "states": [mia_core.job_status(j).get("state") for j in jobs], "wall_seconds": round(wall, 2),
            "worker_cpu_seconds": round(after.ru_utime + after.ru_stime - before.ru_utime - before.ru_stime, 2),
            "worker_peak_rss_mib": round(after.ru_maxrss / 1024, 1)}


def storage():
    base = paths.resolve("studio:.cache/mia")
    total = size(base)
    classes = dispatch("production_storage", {})["classes"]
    reported = sum(c["bytes"] for c in classes.values())
    areas = {f.name: size(f) for f in sorted(base.iterdir()) if f.is_dir()} if base.exists() else {}
    return {"cache_bytes": total, "reported_bytes": reported, "unreported_bytes": total - reported,
            "areas": areas, "classes": sorted(classes)}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--requests", type=int, default=3)
    parser.add_argument("--out", type=Path)
    options = parser.parse_args()
    bench.build()
    result = {"burst": burst(options.requests), "storage": storage()}
    text = json.dumps(result, indent=2)
    print(text)
    if options.out:
        options.out.write_text(text + "\n")


if __name__ == "__main__":
    main()
