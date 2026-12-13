# SPDX-License-Identifier: GPL-3.0-or-later
"""Legacy-equivalence harness (Mia 0.10, M0).

One original synthetic v2 project exercises every Legacy production stage: Faust instrumental
realizations, a sung vocal (deterministic DiffSinger test double) inside an ensemble with a bus and gain
override, a recorded Audio Clip, Track effects, balance, Track automation, the Performance level curve and
sung expression, the two Legacy group buses, signal-dependent headroom, the master compressor, two-pass
loudness normalization and the delivery encodings.

Every stage is identified by its decoded PCM (``tools.pcm``), never by container bytes. The golden digests in
``fixtures/legacy-equivalence/goldens.json`` were produced by ``main`` at b8557a8 (Mia 0.9) before any 0.10
change. They are bound to an environment fingerprint (DSP wheels and the FFmpeg executable, by checksum); on another
environment the comparison reports itself unqualified instead of passing or failing silently.

Regenerate only on purpose:  mia shell /opt/mia/venv/bin/python -m tests.legacy_equivalence --write  (from .studio)
"""
import copy
import hashlib
import importlib.metadata
import io
import json
import shutil
from pathlib import Path

import numpy as np
import soundfile as sf

FIXTURE = Path(__file__).parent / "fixtures/procedural-reference"
GOLDENS = Path(__file__).parent / "fixtures/legacy-equivalence/goldens.json"
PROJECT = "LEGACY-EQ"
RIGHTS = {
    "creator": "Mia engineering fixture", "source": "Generated sine and cosine",
    "acquired": "2026-01-01", "method": "original", "evidence": "Analytic fixture in test source",
    "license": "CC0-1.0", "recording_rights": "Original procedural signal",
    "composition_rights": "Original procedural signal", "use": True, "modify": True,
    "commercial": True, "redistribute": True,
}
HUMAN = {"source": "human"}


def manifest():
    from mi_support import manifest as base, sung
    value = sung(base())
    value.update(id=PROJECT, title="Legacy equivalence fixture", revision=1)
    # Vary every Legacy mix control so each one is exercised.
    tracks = {t["id"]: t for t in value["tracks"]}
    tracks["lead"].update(gain_db=-4, pan=-.35, effects={"highpass": 60, "lowpass": 12000, "reverb": .2, "room": .5},
                          expression=[{"beat": 0, "value": .8}, {"beat": 8, "value": 1.2}, {"beat": 20, "value": 1}])
    tracks["alt"].update(pan=.5, effects={"reverb": .1})
    tracks["kit"].update(bus="electronic", gain_db=-9, pan=.2, effects={"highpass": 120, "reverb": 0})
    tracks["keys"].update(bus="electronic", effects={"reverb": .35, "room": .9})
    value["vocal_tracks"][0].update(pan=-.2, effects={"reverb": .15})
    value["vocal_ensembles"] = [{"id": "choir", "name": "Choir", "bus": "electronic", "gain_db": -2,
                                 "parts": [{"track": "voice-line", "role": "soprano"}]}]
    value["performances"] = [{
        "id": "shaped", "name": "Shaped", "directives": [
            {"id": "d-curve", "target": {"kind": "clip", "clip": "c-motif-1"}, "parameter": "dynamics.curve",
             "value": {"points": [{"beat": 0, "db": -9}, {"beat": 3, "db": 2}]}, "provenance": HUMAN},
            {"id": "d-breath", "target": {"kind": "vocal-phrase", "track": "voice-line", "phrase": "ph-1"},
             "parameter": "vocal.breathiness", "value": {"points": [{"beat": 0, "value": 30}]}, "provenance": HUMAN},
        ]}]
    return value


def double(monkeypatch):
    """The deterministic DiffSinger test double of test_vocal_expression (no runtime, no model)."""
    from tools import singing, vocal

    def render_native(request):
        score = singing.project_ustx(request["melody"], request["tempo"], request.get("expression"))
        tone = 200 + int(hashlib.sha256(score.encode()).hexdigest()[:4], 16) % 400
        t = np.arange(44100) / 44100
        out = io.BytesIO()
        sf.write(out, (.2 * np.sin(2 * np.pi * tone * t)).astype("float32"), 44100, format="WAV")
        return out.getvalue()
    engine = vocal.RENDERERS["diffsinger"]
    monkeypatch.setattr(engine, "fingerprint", lambda *_: {"engine": "diffsinger-test-double", "model": "chiaki-v1-6"})
    monkeypatch.setattr(engine, "render_native", render_native)


def install(root, monkeypatch):
    """Create the fixture project under a disposable root; returns the project file."""
    from mi_support import install as base
    from tools import audio_assets, mia_core, paths, studio
    import mi_support
    monkeypatch.setattr(mi_support, "PROJECT", PROJECT)
    folder = base(root, monkeypatch, manifest())
    monkeypatch.setattr(studio, "ffmpeg", _locked_ffmpeg)
    double(monkeypatch)
    monkeypatch.setattr(paths, "RUN", None)
    t = np.arange(96_000) / 48_000
    pcm = np.stack((.35 * np.sin(2 * np.pi * 233 * t), .19 * np.cos(2 * np.pi * 377 * t)), axis=1)
    stream = io.BytesIO()
    sf.write(stream, pcm, 48_000, format="WAV", subtype="PCM_24")
    data = stream.getvalue()
    record = audio_assets.import_recording(PROJECT, "engineering.wav", io.BytesIO(data), len(data), RIGHTS)
    spec = folder / "Composition/project.json"
    mia_core.dispatch("audio_clip_add", {
        "project_id": PROJECT, "revision": studio.sha(spec), "new_track": "Recorded lane", "asset": record["id"],
        "sha256": record["sha256"], "source_rate": record["sample_rate"], "source_start": 0,
        "source_end": 60_000, "start": 6, "repeats": 2})
    return spec


def _locked_ffmpeg():
    """The FFmpeg the goldens are bound to: the image's pinned /usr/bin/ffmpeg (system-packages.txt), the one
    production uses. Outside the container, whatever FFmpeg tools.studio would use; the fingerprint then names it."""
    import shutil
    found = shutil.which("ffmpeg")
    if found:
        return found
    from imageio_ffmpeg import get_ffmpeg_exe
    return get_ffmpeg_exe()


def dsp_target():
    """The CPU class Faust's LLVM JIT compiles for: vendor and the vector extensions it can use."""
    from tools.stages import dsp_target as target
    return target()


def fingerprint():
    from tools import studio
    versions = {name: importlib.metadata.version(name)
                for name in ("dawdreamer", "pedalboard", "numpy", "scipy", "soundfile")}
    return {"versions": versions, "ffmpeg_sha256": studio.sha(Path(_locked_ffmpeg())), "dsp_target": dsp_target()}


def measure(performance=None, reference=None):
    """Render both stage views of the fixture with the current code and return PCM identities. With a
    `reference` folder, also render the frozen 0.9 path from the same realizations (legacy_reference)."""
    from tools import paths, studio
    from tools.pcm import identity
    result = {}
    p = studio.load(PROJECT, performance)
    duration = p.beats * 60 / p.tempo + p.tail_seconds
    raws = {}
    for track in p.tracks:
        raws[track.id] = studio.raw_track(p, track, duration)
        result[f"raw/{track.id}"] = identity(raws[track.id].T, p.sample_rate)
    if reference is not None:
        import legacy_reference
        frozen = legacy_reference.render(p, raws, reference)
    manifest = studio.render_project(p, performance=performance)
    for name in sorted(manifest["outputs"]):
        file = paths.outdir(p) / name
        if file.suffix == ".mp3":
            continue   # lossy delivery: decoder-dependent; its container checksum stays in the render manifest
        result[name] = identity(file, None)
    # The Audio Track's identity is generated when it is created; name it by role so goldens are stable.
    from tools.audio_tracks import AudioExecutionTrack
    for track in p.tracks:
        if isinstance(track, AudioExecutionTrack):
            result = {key.replace(track.id, "recorded-lane"): value for key, value in result.items()}
    result["mix_gain"] = manifest["mix_gain"]
    if reference is not None:
        master = next(name for name in result if name.startswith("Masters/") and name.endswith(".wav"))
        names = {"Masters/master.wav": master, "Masters/master.flac": master[:-4] + ".flac"}
        audio = {name: value for name, value in result.items() if not name.startswith("raw/")}
        for name, track in {t.id: t for t in p.tracks}.items():
            if isinstance(track, AudioExecutionTrack):
                frozen[f"Stems/recorded-lane.wav"] = frozen.pop(f"Stems/{name}.wav")
        expected = {names.get(name, name): value for name, value in frozen.items()}
        return result, expected, audio
    return result


def run(root, monkeypatch, reference=False):
    install(root, monkeypatch)
    if reference:
        return {case: measure(performance, root / f"reference-{case}")
                for case, performance in (("neutral", None), ("shaped", "shaped"))}
    return {"neutral": measure(None), "shaped": measure("shaped")}


def main():
    import argparse
    import tempfile
    import pytest
    parser = argparse.ArgumentParser()
    parser.add_argument("--write", action="store_true")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as folder, pytest.MonkeyPatch.context() as monkeypatch:
        measured = run(Path(folder), monkeypatch)
    record = {"baseline": "b8557a8462e6cf1f4ff75d6903bd90ce55aad81c", "environment": fingerprint(), "cases": measured}
    if args.write:
        GOLDENS.parent.mkdir(parents=True, exist_ok=True)
        GOLDENS.write_text(json.dumps(record, indent=1, sort_keys=True) + "\n")
    print(json.dumps(record, indent=1, sort_keys=True)[:2000])


if __name__ == "__main__":
    main()
