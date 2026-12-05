# SPDX-License-Identifier: GPL-3.0-or-later
"""Resource and accuracy measurements of the Musical Time projection on synthetic maps (Mia 0.12).

    python -m tests.musical_time_measure    (from .studio)
"""
import json
import time
import tracemalloc
from types import SimpleNamespace

import numpy as np

from tools.musical_time import MusicalTime
from tools.timemap import TimeMap, midi_meta


def build(points, ramps):
    tempo = [{"id": f"t{i}", "beat": float(i * 4), "bpm": 90 + 40 * ((i * 7) % 5) / 4,
              **({"transition": "linear"} if ramps and i % 2 == 0 and i < points - 1 else {})} for i in range(points)]
    time = MusicalTime.model_validate({"tempo": tempo, "meter": [{"id": "m", "beat": 0, "numerator": 4, "denominator": 4}]})
    return TimeMap.of(SimpleNamespace(tempo=float(time.tempo[0].quarter_bpm), meter="4/4", time=time, sample_rate=48000))


def clock(function, repeat):
    start = time.perf_counter()
    for _ in range(repeat):
        function()
    return (time.perf_counter() - start) / repeat


def measure():
    out = {}
    constant = TimeMap(120.0)
    out["constant_seconds_us"] = clock(lambda: constant.seconds(123.456), 20000) * 1e6
    for points in (2, 64, 4096):
        m = build(points, ramps=True)
        end = points * 4.0
        positions = np.linspace(0, end, 2001)
        tracemalloc.start()
        built = clock(lambda: build(points, True), 3)
        _, peak = tracemalloc.get_traced_memory()
        tracemalloc.stop()
        roundtrip = max(abs(m.beats(m.seconds(b)) - b) for b in positions)
        frames = int(min(m.seconds(end), 600) * 48000)
        started = time.perf_counter()
        m.beats_of_frames(frames)
        vector = time.perf_counter() - started
        started = time.perf_counter()
        events, report = midi_meta(m, end)
        midi = time.perf_counter() - started
        out[f"map_{points}"] = {
            "build_ms": built * 1e3, "build_peak_kib": peak / 1024,
            "seconds_us": clock(lambda: m.seconds(end * .61), 2000) * 1e6,
            "beats_us": clock(lambda: m.beats(m.seconds(end) * .61), 2000) * 1e6,
            "roundtrip_max_beats": roundtrip,
            "beats_of_frames_ms_per_minute": vector * 1e3 / (frames / 48000 / 60),
            "midi_meta_ms": midi * 1e3, "midi_tempo_events": sum(1 for e in events if e[1] == "set_tempo"),
            "midi_max_error_ms": report["max_timing_error_seconds"] * 1e3}
    return out


if __name__ == "__main__":
    print(json.dumps(measure(), indent=1))
