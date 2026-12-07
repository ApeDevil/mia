# SPDX-License-Identifier: GPL-3.0-or-later
"""Render-job latency on an original synthetic project (Mia 0.14.1, issue #20).

Run in a disposable checkout or worktree; it creates Projects/RE-BENCH and refuses to overwrite it:
    cd .studio && mia shell /opt/mia/venv/bin/python tests/render_efficiency_measure.py [--repeat N] [--out FILE]

Each job runs the way Studio and the CLI start one (`run_job`: a separate worker process, so process start and
imports count), and wall time is taken around it. Scenarios, in order:
  cold      the stage store is empty: every realization and stage is computed
  reused    the same request again: every stage is reusable
  partial   one channel's gain changes: realizations are reused, that channel and what follows are computed
  fresh     the stage store is emptied again after the others, so every stage is computed with warm OS caches
The worker's own phase timings are reported when the worker records them (`timings` in the job result).
Peak memory is the worker's maximum resident set (ru_maxrss of reaped children, a high-water mark)."""
import argparse
import json
import os
import resource
import shutil
import statistics
import sys
import time
from pathlib import Path

studio_dir = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(studio_dir), str(studio_dir / "tests")]

from tools import mia_core, paths, stage_store, studio  # noqa: E402
from tools.mia_core import dispatch  # noqa: E402
from native_fixtures import g1_lead, g2_poly  # noqa: E402

PROJECT = "RE-BENCH"
AGENT = {"source": "agent", "agent": "render-efficiency-measure"}
MELODY = [{"kind": "note", "beat": b, "duration": .9, "key": k, "velocity": 90}
          for b, k in enumerate([60, 62, 64, 67, 69, 67, 64, 62])]
CHORDS = [{"kind": "note", "beat": b, "duration": 4, "key": k, "velocity": 70}
          for b, keys in ((0, (48, 55, 64)), (4, (53, 57, 65))) for k in keys]


def act(operation, **args):
    revision = dispatch("composition_inspect", {"project_id": PROJECT})["revision"]
    return dispatch(operation, {"project_id": PROJECT, "revision": revision, **args})


def build():
    """The 0.14 workflow composition: a legato lead and a 6-voice pad, a tempo ramp, a meter change, a
    Performance and a selected Production."""
    if (paths.WORKSPACE / "Projects" / PROJECT).exists():
        sys.exit(f"Projects/{PROJECT} exists; use a fresh disposable checkout")
    dispatch("create", {"id": PROJECT, "title": "Render efficiency synthetic", "kind": "composition", "schema_version": 2})
    dispatch("graph_save", {"project_id": PROJECT, "graph_id": "lead", "name": "Lead", "graph": g1_lead()})
    dispatch("graph_save", {"project_id": PROJECT, "graph_id": "poly", "name": "Poly", "graph": g2_poly()})
    lead = act("native_instrument_create", graph_id="lead", owner_id=PROJECT, name="Lead", voices=1,
               binding={"policy": "legato"})["changed"]["id"]
    pads = act("native_instrument_create", graph_id="poly", owner_id=PROJECT, name="Pads", voices=6)["changed"]["id"]
    lead_track = act("instrument_track_create", instrument_id=lead, changes={"name": "Lead"})["changed"]["id"]
    pad_track = act("instrument_track_create", instrument_id=pads, changes={"name": "Pads"})["changed"]["id"]
    motif = act("pattern_create", name="Motif", duration=8, events=MELODY)["changed"]["id"]
    chords = act("pattern_create", name="Chords", duration=8, events=CHORDS)["changed"]["id"]
    act("section_append", name="A", duration=12)
    act("section_append", name="B", duration=16)
    first = act("clip_place", pattern=motif, track=lead_track, start=0)["changed"]["id"]
    for start in (8, 16, 24):
        act("clip_place", pattern=motif, track=lead_track, start=start)
    for start in (0, 8, 16, 24):
        act("clip_place", pattern=chords, track=pad_track, start=start)
    act("tempo_point_set", beat=16, bpm=120)
    act("tempo_point_set", beat=8, bpm=104, transition="linear")
    act("meter_point_set", beat=16, numerator=3, denominator=4)
    performance = act("performance_create", name="Gentle")["changed"]["id"]
    act("directive_add", performance_id=performance, directive={
        "target": {"kind": "clip", "clip": first}, "parameter": "dynamics.level", "value": {"mark": "pp"},
        "provenance": AGENT})
    production = act("production_create", name="Wide", derive="legacy")["changed"]["id"]
    act("production_select", production_id=production)
    act("performance_select", performance_id=performance)
    return {"lead": lead_track, "pads": pad_track, "production": production}


def job(label):
    start = time.perf_counter()
    status = mia_core.run_job(PROJECT, wait=True)
    wall = time.perf_counter() - start
    if status.get("state") not in ("passed", "review"):
        raise SystemExit(f"{label}: job {status.get('id')} {status.get('state')}: {status.get('error')}")
    folder = paths.project_dir(PROJECT) / "Review/Runs" / status["id"]
    render = json.loads((folder / "render.json").read_text())
    reuse = render.get("stage_reuse") or {}
    return {"scenario": label, "job": status["id"], "state": status["state"], "wall_seconds": round(wall, 3),
            "render_seconds": round(render["render_seconds"], 3), "timings": status.get("timings"),
            "stages": {k: len(reuse.get(k) or []) for k in ("reused", "computed", "corrupt")},
            "peak_rss_mib": round(resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss / 1024, 1),
            "master_pcm": next(v["sha256"] for k, v in render["output_pcm"].items()
                                      if k.startswith("Masters/") and k.endswith(".wav"))}


def disk(path):
    return sum(f.stat().st_size for f in Path(path).rglob("*") if f.is_file()) if Path(path).exists() else 0


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--repeat", type=int, default=3)
    parser.add_argument("--out")
    args = parser.parse_args()
    shutil.rmtree(stage_store.root(), ignore_errors=True)   # this disposable checkout's own store
    ids = build()
    rows = [job("cold")]
    rows += [job("reused") for _ in range(args.repeat)]
    for n in range(args.repeat):
        gain = -1.0 - n
        production = next(x for x in dispatch("composition_inspect", {"project_id": PROJECT})["project"]["productions"]
                          if x["id"] == ids["production"])
        channels = [{**c, "gain_db": gain} if c["track"] == ids["lead"] else c for c in production["channels"]]
        act("production_edit", production_id=ids["production"], changes={"channels": channels})
        rows.append(job("partial"))
    shutil.rmtree(stage_store.root(), ignore_errors=True)   # an explicit regeneration: nothing to reuse
    rows.append(job("fresh"))
    summary = {}
    for label in ("cold", "reused", "partial", "fresh"):
        walls = [r["wall_seconds"] for r in rows if r["scenario"] == label]
        summary[label] = {"n": len(walls), "median_wall_seconds": statistics.median(walls),
                          "min": min(walls), "max": max(walls)}
    project = studio.load(PROJECT)
    result = {"rows": rows, "summary": summary, "cpu_count": os.cpu_count(),
              "disk_bytes": {"stage_store": disk(stage_store.root()), "review_runs": disk(paths.project_dir(project) / "Review/Runs"),
                             "render_runs": disk(paths.project_dir(project) / "Renders/Runs"),
                             "cache_root": disk(paths.resolve("studio:.cache/mia"))}}
    text = json.dumps(result, indent=2)
    print(text)
    if args.out:
        Path(args.out).write_text(text + "\n")


if __name__ == "__main__":
    main()
