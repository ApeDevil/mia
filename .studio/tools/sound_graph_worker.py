# SPDX-License-Identifier: GPL-3.0-or-later
"""Bounded subprocess that executes a compiled graph and returns measured audio."""
import json
from math import inf, nextafter
from pathlib import Path
import resource
import sys


def main():
    scratch = Path(sys.argv[1])
    resource.setrlimit(resource.RLIMIT_AS, (2 * 1024**3, 2 * 1024**3))
    resource.setrlimit(resource.RLIMIT_CPU, (12, 13))
    resource.setrlimit(resource.RLIMIT_FSIZE, (4 * 1024**2, 4 * 1024**2))
    from .sound_graph import SAMPLE_RATE
    from .mia_sound import characterize
    import dawdreamer as daw
    import numpy as np
    import soundfile as sf

    frames = int(sys.argv[2])
    engine = daw.RenderEngine(SAMPLE_RATE, 512)
    processor = engine.make_faust_processor("mia_graph")
    processor.set_dsp_string((scratch / "graph.dsp").read_text())
    engine.load_graph([(processor, [])])
    # DawDreamer truncates duration to frames; round toward the first representable value above the boundary.
    if not engine.render(nextafter(frames / SAMPLE_RATE, inf)):
        raise ValueError("Faust graph rendering failed")
    audio = engine.get_audio()
    if audio.shape != (1, frames):
        raise ValueError("The graph must render exactly the requested mono frames")
    pcm = audio[0].astype(np.float64)
    if not np.isfinite(pcm).all():
        raise ValueError("The graph produced a non-finite signal")
    peak = float(np.max(np.abs(pcm)))
    if peak >= .8:
        raise ValueError("The graph exceeds the audition ceiling (0.8 peak). Reduce its output gain.")
    rms = float(np.sqrt(np.mean(pcm**2)))
    dc = float(pcm.mean())
    if abs(dc) > .1 and abs(dc) > .75 * rms:
        raise ValueError("The graph produced excessive DC. Check its output routing.")
    state = "silent" if peak <= .00001 else "audio"
    sf.write(scratch / "audio.wav", pcm, SAMPLE_RATE, subtype="PCM_24")
    data, _ = sf.read(scratch / "audio.wav")
    profile = characterize(data) if state == "audio" else None
    (scratch / "analysis.json").write_text(json.dumps({
        "state": state, "profile": profile, "peak": peak, "rms": rms, "dc": dc,
    }, allow_nan=False))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, RuntimeError) as error:
        sys.exit(str(error))
