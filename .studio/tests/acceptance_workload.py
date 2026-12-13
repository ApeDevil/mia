# SPDX-License-Identifier: GPL-3.0-or-later
"""The clean-install acceptance workload (#122), run inside the Mia container by tools/clean_install.py.

Not a test module (pytest does not collect it). It works in the active workspace, which the acceptance creates
fresh and throws away, and uses only original synthetic material written for Mia's tests:

- `offline`: the container's network namespace reaches nothing (no route, no name resolution).
- `serve PORT`: Mia's server (service front and Python server) starts in this container and answers
  /api/session on its loopback; startup time and idle memory and CPU are measured, then it is stopped.
- `render`: PB-8X5, the laptop budget workload of #72/#101 (MI-SYNTH repeated 8 times with 5 extra Faust Tracks:
  10 Tracks, about 130 s), is installed in the workspace and rendered and analysed as one cold render job; wall
  time, peak memory (the largest process and the sum over the job's processes) and the master PCM digest are
  recorded.

Prints one JSON object.
"""
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import threading
import time

STUDIO = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(STUDIO), str(STUDIO / "tests")]
PROJECT = "PB-8X5"


def offline():
    """Whether this namespace can reach the outside: a TCP connection and a name lookup must both fail."""
    attempts = {}
    for label, attempt in (("tcp 1.1.1.1:443", lambda: socket.create_connection(("1.1.1.1", 443), timeout=3).close()),
                           ("dns github.com", lambda: socket.getaddrinfo("github.com", 443))):
        try:
            attempt()
            attempts[label] = "reachable"
        except OSError as error:
            attempts[label] = f"refused: {type(error).__name__}"
    interfaces = sorted(os.listdir("/sys/class/net")) if os.path.isdir("/sys/class/net") else []
    return {"offline": all(v.startswith("refused") for v in attempts.values()), "attempts": attempts,
            "interfaces": interfaces}


def _tree(root):
    """PIDs of `root` and all its descendants."""
    children = {}
    for entry in os.listdir("/proc"):
        if entry.isdigit():
            try:
                fields = Path(f"/proc/{entry}/stat").read_text().rsplit(")", 1)[1].split()
            except OSError:
                continue
            children.setdefault(int(fields[1]), []).append(int(entry))
    result, stack = [], [root]
    while stack:
        pid = stack.pop()
        result.append(pid)
        stack.extend(children.get(pid, []))
    return result


def _usage(pids):
    """(resident bytes, CPU seconds) summed over the given processes."""
    rss = cpu = 0
    ticks, page = os.sysconf("SC_CLK_TCK"), os.sysconf("SC_PAGE_SIZE")
    for pid in pids:
        try:
            fields = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()
            rss += int(Path(f"/proc/{pid}/statm").read_text().split()[1]) * page
        except (OSError, IndexError):
            continue
        cpu += (int(fields[11]) + int(fields[12])) / ticks
    return rss, cpu


class Sampler(threading.Thread):
    """The peak of the summed resident memory of a process tree, sampled every 50 ms."""

    def __init__(self, root):
        super().__init__(daemon=True)
        self.root, self.peak, self.largest, self.done = root, 0, 0, threading.Event()

    def run(self):
        while not self.done.is_set():
            pids = [pid for pid in _tree(self.root) if pid != self.root]   # the job's processes, not this driver
            self.peak = max(self.peak, _usage(pids)[0])
            self.largest = max([self.largest] + [_usage([pid])[0] for pid in pids if pid != self.root])
            self.done.wait(.05)


def serve(port, settle=10.0, window=30.0):
    from urllib.request import urlopen
    entry = STUDIO.parent / "music"
    started = time.monotonic()
    server = subprocess.Popen([str(entry), "ui", "--port", str(port)], stdout=subprocess.DEVNULL,
                              stderr=subprocess.PIPE, start_new_session=True)
    ready = None
    try:
        while time.monotonic() - started < 60 and server.poll() is None:
            try:
                with urlopen(f"http://127.0.0.1:{port}/api/session", timeout=.5) as response:
                    if response.status == 200 and json.loads(response.read(8192)).get("pid"):
                        ready = time.monotonic() - started
                        break
            except OSError:
                time.sleep(.1)
        if ready is None:
            return {"ready": False, "error": (server.stderr.read(4000) if server.poll() is not None else b"timeout").decode(errors="replace")}
        time.sleep(settle)
        rss0, cpu0 = _usage(_tree(server.pid))
        t0 = time.monotonic()
        time.sleep(window)
        pids = _tree(server.pid)
        rss1, cpu1 = _usage(pids)
        elapsed = time.monotonic() - t0
        return {"ready": True, "startup_seconds": round(ready, 2), "processes": len(pids),
                "idle_rss_mib": round(max(rss0, rss1) / 2**20, 1),
                "idle_cpu_percent_of_one_core": round(100 * (cpu1 - cpu0) / elapsed, 3),
                "idle_window_seconds": round(elapsed, 1)}
    finally:
        os.killpg(server.pid, 15)
        try:
            server.wait(10)
        except subprocess.TimeoutExpired:
            os.killpg(server.pid, 9)


def workload_manifest(repeats=8, extra_tracks=5):
    """MI-SYNTH (5 Faust Tracks, 32 beats at 120 bpm) repeated, plus extra Faust Tracks reusing its Patterns."""
    import mi_support
    value = mi_support.manifest()
    value.update(id=PROJECT, title="Acceptance PB-8X5", beats=32 * repeats)
    clips = [{**c, "id": f"{c['id']}-r{r}", "start": c["start"] + 32 * r} for r in range(repeats) for c in value["clips"]]
    tracks = list(value["tracks"])
    for n in range(extra_tracks):
        source = tracks[n % 5]
        track = f"x{n}"
        tracks.append({**source, "id": track, "name": f"Extra {n}", "pan": round(-.6 + .3 * (n % 5), 2)})
        clips += [{**c, "id": f"{c['id']}-{track}", "track": track} for c in clips if c["track"] == source["id"]]
    value.update(tracks=tracks, clips=clips, harmony=value["harmony"] * repeats,
                 sections=[{"id": f"s{r}", "name": f"S{r}", "start": 32 * r, "end": 32 * (r + 1)} for r in range(repeats)])
    return value


def render():
    os.chdir(STUDIO)
    import resource
    from tools import mia_core, paths, track_workers
    from tools.composition import ProjectV2
    from tools.composition_ops import anchor
    from tools.mia_core import dispatch
    folder = paths.WORKSPACE / "Projects" / PROJECT
    if folder.exists():
        raise SystemExit(f"{folder} exists: the acceptance needs a fresh workspace")
    (folder / "Composition").mkdir(parents=True)
    shutil.copytree(STUDIO / "tests/fixtures/procedural-reference/Assets", folder / "Assets")
    project = ProjectV2.model_validate(workload_manifest()).model_dump()
    project["journal"]["anchor"] = anchor(project)
    (folder / "Composition/project.json").write_text(json.dumps(project, indent=2) + "\n")

    def act(operation, **args):
        revision = dispatch("composition_inspect", {"project_id": PROJECT})["revision"]
        return dispatch(operation, {"project_id": PROJECT, "revision": revision, **args})
    production = act("production_create", name="Acceptance", derive="legacy")["changed"]["id"]
    act("production_select", production_id=production)
    sampler = Sampler(os.getpid())
    sampler.start()
    started = time.perf_counter()
    status = mia_core.run_job(PROJECT, wait=True)
    wall = time.perf_counter() - started
    sampler.done.set()
    sampler.join()
    if status.get("state") not in ("passed", "review"):
        return {"ok": False, "state": status.get("state"), "error": status.get("error")}
    review = paths.project_dir(PROJECT) / "Review/Runs" / status["id"]
    record = json.loads((review / "render.json").read_text())
    analysis = json.loads((review / "analysis.json").read_text())
    masters = {k: v["sha256"] for k, v in record["output_pcm"].items() if k.startswith("Masters/")}
    loudness = {key: analysis.get(key) for key in ("integrated_lufs", "true_peak_dbtp", "lufs", "true_peak")
                if key in analysis}
    return {"ok": True, "state": status["state"], "job": status["id"], "wall_seconds": round(wall, 2),
            "render_seconds": round(record["render_seconds"], 2), "audio_seconds": round(record["duration"], 2),
            "tracks": len(project["tracks"]), "cores": track_workers.cores(),
            "render_jobs": mia_core.render_job_limit(), "track_workers": track_workers.worker_count(),
            "peak_largest_process_mib": round(max(resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss * 1024,
                                                  sampler.largest) / 2**20, 1),
            "peak_sum_mib": round(sampler.peak / 2**20, 1),
            "driver_rss_mib": round(_usage([os.getpid()])[0] / 2**20, 1), "master_pcm": masters, "loudness": loudness,
            "analysis": sorted(analysis)[:40]}


def main(argv):
    if not argv or argv[0] not in ("offline", "serve", "render"):
        raise SystemExit("usage: acceptance_workload.py offline | serve PORT | render")
    result = offline() if argv[0] == "offline" else serve(int(argv[1])) if argv[0] == "serve" else render()
    print(json.dumps(result, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
