# SPDX-License-Identifier: GPL-3.0-or-later
"""Benchmarks of native Graph Instrument realization on the synthetic fixtures G1–G5 (no private material).

    python -m tools.native_benchmark [--seconds 10] [--repeat 3]

Reports compile time, cold and warm render time, voice scaling, the worker's peak memory and a comparison with
rendering one v1 graph for a sampled Graph Instrument. Numbers describe the machine they ran on; they are evidence
for resource limits, not a promise of real-time behaviour."""
import argparse
import json
import platform
import resource
import statistics
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tests"))


def _notes(count, seconds, tempo=120.0, chord=1):
    from .model import Note
    beats = seconds * tempo / 60
    step = beats / count
    return [Note(beat=i * step, duration=min(step * 1.5, beats - i * step), pitch=48 + (i * 5 + c * 4) % 36, velocity=90)
            for i in range(count) for c in range(chord)]


def _measure(definition, notes, seconds, voices, policy="refuse", repeat=3):
    from .model import Instrument
    from .native_graph import resolve, voice_program
    from .native_instruments import _execute
    from .timemap import TimeMap
    resolved = resolve(definition)
    instrument = Instrument.model_validate({"id": "bench", "engine": "graph", "path": "bench", "voices": voices,
                                            "native": {"graph": {"owner": None, "id": "bench", "revision": "0" * 64},
                                                       "policy": policy}})
    started = time.perf_counter()
    voice_program(resolved, voices)
    generate = time.perf_counter() - started
    times, evidence = [], None
    for _ in range(repeat):
        before = resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss
        started = time.perf_counter()
        _, evidence = _execute(resolved, instrument, notes, round((seconds + 2) * 48000), 48000, TimeMap(120.0, 48000),
                               "bench", time.monotonic())
        times.append(time.perf_counter() - started)
    peak = resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss
    return {"voices": voices, "notes": len(notes), "slots": evidence["slots"], "groups": evidence["groups"],
            "program_generation_s": round(generate, 4), "first_s": round(times[0], 3),
            "repeat_median_s": round(statistics.median(times[1:] or times), 3),
            "realtime_factor": round((seconds + 2) / statistics.median(times[1:] or times), 1),
            "worker_peak_rss_mib": round(max(before, peak) / 1024, 1)}


def run(seconds=10.0, repeat=3):
    from native_fixtures import FIXTURES
    results = {"machine": {"python": platform.python_version(), "processor": platform.machine(),
                           "system": platform.system()}, "seconds": seconds, "fixtures": {}, "scaling": []}
    for name, factory in FIXTURES.items():
        voices = 1 if name == "g1-lead" else 8
        results["fixtures"][name] = _measure(factory(), _notes(16, seconds, chord=1 if voices == 1 else 3), seconds,
                                             voices, "legato" if voices == 1 else "steal", repeat)
    from .model import Note
    for voices in (1, 8, 32, 64):             # `voices` notes held together for the whole duration
        held = [Note(beat=0, duration=seconds * 2, pitch=36 + k, velocity=90) for k in range(voices)]
        results["scaling"].append(_measure(FIXTURES["g2-poly"](), held, seconds, voices, "refuse", repeat))
    results["sampled_comparison"] = _sampled(repeat)
    return results


def _sampled(repeat):
    """Rendering the v1 fixture graph once, the work a sampled Graph Instrument does before sfizz plays it."""
    from .sound_graph_compile import compile_graph
    definition = json.loads((ROOT / "tests/fixtures/sound-graph/graph.json").read_text())
    compiled = compile_graph(definition)
    import dawdreamer as daw
    from .studio import render_frames
    times = []
    for _ in range(repeat):
        started = time.perf_counter()
        engine = daw.RenderEngine(48000, 512)
        processor = engine.make_faust_processor("graph")
        processor.set_dsp_string(compiled["source"])
        engine.load_graph([(processor, [])])
        render_frames(engine, definition["duration"], 48000)
        times.append(time.perf_counter() - started)
    return {"graph_seconds": definition["duration"], "compile_and_render_median_s": round(statistics.median(times), 3),
            "note": "a sampled Instrument renders its graph once; sfizz then plays the sample for every note"}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--seconds", type=float, default=10.0)
    parser.add_argument("--repeat", type=int, default=3)
    args = parser.parse_args(argv)
    print(json.dumps(run(args.seconds, args.repeat), indent=2))


if __name__ == "__main__":
    main()
