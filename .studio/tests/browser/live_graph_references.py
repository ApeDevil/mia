# SPDX-License-Identifier: GPL-3.0-or-later
"""Offline references for the live graph interpreter check (#59): verify-live-graph-dsp.mjs compares them.

For each original synthetic fixture graph (tests/native_fixtures.py) inside the live subset, this writes the live
program (tools/live_graph.py) and the offline realization through Faust (tools/native_instruments._execute) of a
gesture with overlapping notes, velocities and releases. Run inside the Mia container:
  python3 tools/launcher.py shell /opt/mia/venv/bin/python tests/browser/live_graph_references.py OUT_DIR
"""
import json
from pathlib import Path
import sys
import time

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from tools import live_graph  # noqa: E402
from tools.model import Instrument, Note  # noqa: E402
from tools.native_graph import resolve  # noqa: E402
from tools.native_instruments import _execute, effective_graph  # noqa: E402
from tools.timemap import TimeMap  # noqa: E402
from native_fixtures import g1_lead, g2_poly, g4_percussion, g5_modulation, probe_sine  # noqa: E402

RATE = 48000
# Notes in beats at 120 BPM (half a second per beat): overlapping, different velocities and releases.
GESTURE = [(0.0, 1.0, 57, 100), (0.5, 0.8, 64, 60), (1.2, 0.6, 72, 127), (1.25, 0.3, 45, 30)]


def instrument(graph, **binding):
    return Instrument.model_validate({"id": "probe", "engine": "graph", "path": "probe", "assets": [], "voices": 8,
                                      "native": {"graph": {"owner": None, "id": "probe", "revision": "0" * 64}, **binding}})


def case(name, graph, out, **binding):
    played = instrument(graph, **binding)
    program = live_graph.program_of(graph, played)
    notes = [Note(beat=b, duration=d, pitch=k, velocity=v) for b, d, k, v in GESTURE]
    resolved = resolve(effective_graph(graph, played))
    frames = round(3.5 * RATE)
    pcm, evidence = _execute(resolved, played, notes, frames, RATE, TimeMap(120.0, RATE), "reference", time.monotonic())
    np.asarray(pcm[0], np.float32).tofile(out / f"{name}.left.f32")
    np.asarray(pcm[1], np.float32).tofile(out / f"{name}.right.f32")
    (out / f"{name}.json").write_text(json.dumps({"program": program, "rate": RATE, "frames": frames,
                                                  "notes": [{"onset": b / 2, "off": (b + d) / 2, "key": k, "velocity": v}
                                                            for b, d, k, v in GESTURE],
                                                  "evidence": evidence}))
    return name


def main():
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    names = [case("probe-sine", probe_sine(), out), case("g1-lead", g1_lead(), out),
             case("g2-poly", g2_poly(), out), case("g4-percussion", g4_percussion(), out),
             case("g5-modulation", g5_modulation(), out, velocity_curve=2.0, expression=.3, tail_seconds=.1)]
    (out / "cases.json").write_text(json.dumps(names))
    print(json.dumps(names))


if __name__ == "__main__":
    main()
