# SPDX-License-Identifier: GPL-3.0-or-later
"""Native-versus-container acoustic comparison on original synthetic material.

Prints one JSON record of decoded-PCM identities (tools.pcm): every Legacy-equivalence stage (Faust
realizations, the DiffSinger test double, a recorded Audio Clip, channel and group stems, unmastered and
master audio, lossless deliveries) for the neutral and the shaped Performance, rendered once with the locked
FFmpeg and once with the environment's default FFmpeg; and a synthetic sfizz render through the loaded library.
Run it in each environment from .studio and compare the records:

    <native python> -m tests.container_equivalence > native.json
    mia shell /opt/mia/venv/bin/python -m tests.container_equivalence > container.json
    python3 -m tests.container_equivalence --compare native.json container.json
"""
import hashlib
import json
import sys
import tempfile
from pathlib import Path


def legacy(default_ffmpeg):
    import pytest
    import legacy_equivalence as fixture
    from tools import studio
    with tempfile.TemporaryDirectory() as folder, pytest.MonkeyPatch.context() as monkeypatch:
        original = studio.ffmpeg
        fixture.install(Path(folder), monkeypatch)
        if default_ffmpeg:
            monkeypatch.setattr(studio, "ffmpeg", original)
        cases = {"neutral": fixture.measure(None), "shaped": fixture.measure("shaped")}
        return {"ffmpeg": str(studio.ffmpeg()), "cases": cases}


def sfizz_render():
    import numpy as np
    import soundfile as sf
    from tools import sfizz
    from tools.model import Note
    if sfizz.library_path() is None:
        return None
    with tempfile.TemporaryDirectory() as name:
        folder = Path(name)
        t = np.arange(48000 * 2) / 48000
        sf.write(folder / "sine.wav", (0.4 * np.sin(2 * np.pi * 220 * t)).astype("float32"), 48000, subtype="FLOAT")
        noise = np.random.default_rng(7).standard_normal(24000) * np.exp(-np.arange(24000) / 4000)
        sf.write(folder / "noise.wav", (0.2 * noise).astype("float32"), 48000, subtype="FLOAT")
        (folder / "kit.sfz").write_text("<region> sample=sine.wav pitch_keycenter=57 lokey=40 hikey=80 ampeg_release=0.3\n"
                                        "<region> sample=noise.wav key=36 ampeg_release=0.05\n")
        notes = [Note(beat=b, duration=d, pitch=p, velocity=v) for b, d, p, v in
                 [(0, 1.5, 57, 80), (0.5, 0.25, 64, 100), (1, 1, 69, 60), (1, 1, 69, 90), (2.25, 0.5, 36, 127),
                  (3, 0.75, 45, 70)]]
        audio = np.ascontiguousarray(np.asarray(sfizz.render(folder / "kit.sfz", notes, tempo=120, sr=48000, duration=4),
                                                dtype="<f4"))
    return {"library_sha256": hashlib.sha256(Path(sfizz.library_path()).read_bytes()).hexdigest(),
            "shape": list(audio.shape), "pcm_sha256": hashlib.sha256(audio.tobytes()).hexdigest()}


def measure():
    sys.path[:0] = [str(Path(__file__).resolve().parents[1]), str(Path(__file__).resolve().parent)]
    from tools.runtime_identity import environment
    import legacy_equivalence as fixture
    return {"runtime": environment(), "fingerprint": fixture.fingerprint(),
            "legacy_locked_ffmpeg": legacy(False), "legacy_default_ffmpeg": legacy(True), "sfizz": sfizz_render()}


def compare(first, second):
    a, b = (json.loads(Path(name).read_text().splitlines()[-1]) for name in (first, second))
    differences = 0
    for key in ("legacy_locked_ffmpeg", "legacy_default_ffmpeg"):
        for case in a[key]["cases"]:
            stages = sorted(set(a[key]["cases"][case]) | set(b[key]["cases"][case]))
            differ = [s for s in stages if a[key]["cases"][case].get(s) != b[key]["cases"][case].get(s)]
            differences += len(differ)
            print(f"{key} {case}: {len(stages)} stages, {len(differ)} differ {differ}")
    if a["sfizz"] is None or b["sfizz"] is None:
        same_sfizz = False
        print("sfizz: unavailable in " + " and ".join(n for n, r in (("the first", a), ("the second", b)) if r["sfizz"] is None))
    else:
        same_sfizz = a["sfizz"]["pcm_sha256"] == b["sfizz"]["pcm_sha256"]
        print(f"sfizz: {'identical PCM' if same_sfizz else 'DIFFERENT PCM'} (libraries "
              f"{'identical' if a['sfizz']['library_sha256'] == b['sfizz']['library_sha256'] else 'differ'})")
    print(f"fingerprints {'equal' if a['fingerprint'] == b['fingerprint'] else 'differ'}; CPU {a['runtime']['cpu']} vs {b['runtime']['cpu']}")
    return 1 if differences or not same_sfizz else 0


if __name__ == "__main__":
    if sys.argv[1:2] == ["--compare"]:
        sys.exit(compare(sys.argv[2], sys.argv[3]))
    print(json.dumps(measure(), sort_keys=True))
