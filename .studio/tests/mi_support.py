# SPDX-License-Identifier: GPL-3.0-or-later
"""Original synthetic material for Musical Intelligence tests.

Everything here was written for Mia's tests and is released with the software (GPL-3.0-or-later);
it contains no private project material. The motif is a short D minor figure; planted variants and
distractors are placed at known positions so that recognition can be checked against ground truth.
"""
import json
import shutil
from pathlib import Path

from tools import paths, studio

PROJECT = "MI-SYNTH"

# (beat, duration, key) of the planted motif: D4 F4 E4 D4 A4, 2.5 beats long.
MOTIF = [(0, .5, 62), (.5, .5, 65), (1, .5, 64), (1.5, .5, 62), (2, 1, 69)]


def events(prefix, rows, kind="note", velocity=90):
    return [{"id": f"{prefix}-{i}", "kind": kind, "beat": b, "duration": d, "key": k, "velocity": velocity}
            for i, (b, d, k) in enumerate(rows)]


def manifest():
    transposed = [(b, d, k + 5) for b, d, k in MOTIF]                 # Exact transposition up a fourth.
    augmented = [(b * 2, d * 2, k) for b, d, k in MOTIF]              # Rhythmic augmentation, same pitches.
    distractor = [(0, .5, 62), (.5, .5, 63), (1, .5, 70), (1.5, .5, 58), (2, 1, 66)]
    # Planted variants on their own Track: diatonic step up in D natural minor, register displacement,
    # order-preserving rhythmic variation and a partial match (last note replaced).
    variants = ([(b, d, k) for (b, d, _), k in zip(MOTIF, (64, 67, 65, 64, 70))]
                + [(b + 4, d, k) for (b, d, _), k in zip(MOTIF, (62, 77, 64, 62, 57))]
                + [(8 + b, d, k) for (b, d), (_, _, k) in zip(((0, 1), (1, .5), (1.5, .5), (2, 1), (3, .5)), MOTIF)]
                + [(b + 12, d, k) for (b, d, _), k in zip(MOTIF, (62, 65, 64, 62, 72))])
    bass = [(0, 4, 38), (4, 4, 43), (8, 4, 45), (12, 4, 38)]
    drums = [(b, .25, 36 if b % 2 == 0 else 38) for b in [x * .5 for x in range(32)]]
    pad = [(0, 8, 62), (0, 8, 65), (0, 8, 69), (8, 8, 67), (8, 8, 70), (8, 8, 62)]
    patterns = [
        {"id": "motif", "revision": 1, "name": "Motif", "duration": 4, "events": events("m", MOTIF)},
        {"id": "answer", "revision": 1, "name": "Answer", "duration": 4, "events": events("t", transposed)},
        {"id": "broad", "revision": 1, "name": "Broad", "duration": 8, "events": events("g", augmented)},
        {"id": "other", "revision": 1, "name": "Other", "duration": 4, "events": events("x", distractor)},
        {"id": "variants", "revision": 1, "name": "Variants", "duration": 16, "events": events("v", variants)},
        {"id": "bassline", "revision": 1, "name": "Bass line", "duration": 16, "events": events("b", bass)},
        {"id": "beat", "revision": 1, "name": "Beat", "duration": 16, "events": events("d", drums, "trigger")},
        {"id": "pad", "revision": 1, "name": "Pad", "duration": 16, "events": events("p", pad, velocity=60)},
    ]
    clips = [
        {"id": "c-motif-1", "pattern": "motif", "pattern_revision": 1, "track": "lead", "start": 0, "duration": 4},
        {"id": "c-motif-2", "pattern": "motif", "pattern_revision": 1, "track": "lead", "start": 16, "duration": 4},
        {"id": "c-answer", "pattern": "answer", "pattern_revision": 1, "track": "lead", "start": 4, "duration": 4},
        {"id": "c-other", "pattern": "other", "pattern_revision": 1, "track": "lead", "start": 8, "duration": 4},
        {"id": "c-broad", "pattern": "broad", "pattern_revision": 1, "track": "lead", "start": 20, "duration": 8},
        {"id": "c-variants", "pattern": "variants", "pattern_revision": 1, "track": "alt", "start": 0, "duration": 16},
        {"id": "c-bass", "pattern": "bassline", "pattern_revision": 1, "track": "low", "start": 0, "duration": 16},
        {"id": "c-bass-2", "pattern": "bassline", "pattern_revision": 1, "track": "low", "start": 16, "duration": 16},
        {"id": "c-beat", "pattern": "beat", "pattern_revision": 1, "track": "kit", "start": 0, "duration": 16},
        {"id": "c-pad", "pattern": "pad", "pattern_revision": 1, "track": "keys", "start": 16, "duration": 16},
    ]
    track = lambda tid, name, instrument: {"id": tid, "name": name, "instrument": instrument, "bus": "classical",
                                           "gain_db": -6, "pan": 0, "effects": {"reverb": 0}}
    return {
        "schema_version": 2, "id": PROJECT, "title": "Musical Intelligence synthetic fixture",
        "project_type": "test-fixture", "work_id": "mi-work", "arrangement_id": "mi-arrangement",
        "production_id": "mi-production", "revision": 1, "tempo": 120, "key": "D minor", "beats": 32,
        "tail_seconds": 2, "seed": 7,
        "sections": [{"id": "mi-a", "name": "A", "start": 0, "end": 16}, {"id": "mi-b", "name": "B", "start": 16, "end": 32}],
        "harmony": ["Dm", "Gm", "A7", "Dm", "Dm", "Gm", "A7", "Dm"],
        "instruments": [{"id": "mi-sine", "engine": "faust", "path": "project:Assets/sine.dsp", "voices": 4},
                        {"id": "mi-noise", "engine": "faust", "path": "project:Assets/noise.dsp", "voices": 4}],
        "tracks": [track("lead", "Lead", "mi-sine"), track("alt", "Alternate", "mi-sine"), track("low", "Low", "mi-sine"),
                   track("kit", "Kit", "mi-noise"), track("keys", "Keys", "mi-sine")],
        "patterns": patterns, "clips": clips,
        "journal": {"undo": [], "redo": [], "recent": [], "anchor": None},
        "voices": [], "vocal_tracks": [],
        "rights": "original-reference-pending-human-approval",
    }


def sung(value):
    """Add a German sung phrase whose vocal notes double the motif (an original two-word text)."""
    value["voices"] = [{"id": "singer", "name": "Singer", "renderer": "diffsinger", "profile": "chiaki-v1-6"}]
    value["vocal_tracks"] = [{
        "id": "voice-line", "name": "Voice", "voice": "singer", "bus": "classical", "gain_db": -6, "pan": 0,
        "phrases": [{"id": "ph-1", "start": 24, "duration": 4, "language": "de", "text": "Weg geh",
                     "delivery": "sung", "melody": {
                         "syllables": [{"id": "s1", "text": "Weg", "ipa": ["v", "eː", "k"]},
                                       {"id": "s2", "text": "geh", "ipa": ["ɡ", "eː"]}],
                         "notes": [{"id": "v1", "syllable": "s1", "beat": 0, "duration": 1, "pitch": 62},
                                   {"id": "v2", "syllable": "s2", "beat": 1, "duration": 1, "pitch": 65}]}}]}]
    return value


def install(tmp_path, monkeypatch, value=None):
    temp = tmp_path / ".studio"
    temp.mkdir(exist_ok=True)
    shutil.copy2(paths.STUDIO / "uv.lock", temp)
    folder = tmp_path / "Projects" / PROJECT
    (folder / "Composition").mkdir(parents=True)
    shutil.copytree(Path(__file__).parent / "fixtures/procedural-reference/Assets", folder / "Assets")
    for module in (paths, studio):
        monkeypatch.setattr(paths, "WORKSPACE", tmp_path)
        monkeypatch.setattr(module, "STUDIO", temp)
        monkeypatch.setattr(paths, "CACHE", (temp) / ".cache")
    from tools.composition import ProjectV2
    from tools.composition_ops import anchor
    project = ProjectV2.model_validate(value or manifest()).model_dump()
    project["journal"]["anchor"] = anchor(project)
    (folder / "Composition/project.json").write_text(json.dumps(project, indent=2) + "\n")
    return folder
