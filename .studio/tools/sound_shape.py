# SPDX-License-Identifier: GPL-3.0-or-later
"""Shaped sounds: a graph Sound Object's preview made longer or shorter, higher or lower, softer at its start or faded
earlier. The Sound Object stays as it is; the shaped audio is a preview of its own, addressed by its source and its
shape, so what the Beat Maker auditions is byte for byte what a kit plays."""
import json
import math
import os
from pathlib import Path
import tempfile

import numpy as np

from .composition_contracts import SoundShape
from .mia_sound import atomic_json, digest

SHAPE_METHOD = "mia-sound-shape-v1"
NEUTRAL = SoundShape().model_dump()
INAUDIBLE = 10 ** (-72 / 20)
SINC_HALF_WIDTH = 32
WINDOW_SECONDS = .04
SEARCH_SECONDS = .012
ATTACK_SECONDS = .025
DECLICK_SECONDS = .002


def shape_values(shape):
    """The validated shape, or None when it leaves the sound as it is."""
    values = SoundShape.model_validate(shape or {}).model_dump()
    return None if values == NEUTRAL else values


def audible(pcm):
    """The sound up to its last sample above -72 dB of its peak."""
    level = np.max(np.abs(pcm), axis=1)
    heard = np.flatnonzero(level > level.max() * INAUDIBLE)
    return pcm[:heard[-1] + 1] if len(heard) else pcm


def repitch(pcm, semitones):
    """Plays the sound at another speed: higher and shorter, or lower and longer."""
    if not semitones:
        return pcm
    speed = 2 ** (semitones / 12)
    cutoff = min(1., 1 / speed)
    reach = math.ceil(SINC_HALF_WIDTH / cutoff)
    padded = np.pad(pcm, ((reach, reach + 1), (0, 0)))
    around = np.arange(-reach + 1, reach + 1)
    out = np.empty((max(1, round(len(pcm) / speed)), pcm.shape[1]))
    for first in range(0, len(out), 8192):
        at = np.arange(first, min(first + 8192, len(out))) * speed
        whole = np.floor(at).astype(np.int64)
        distance = (at - whole)[:, None] - around
        weights = cutoff * np.sinc(cutoff * distance) * np.cos(np.clip(distance / reach, -1, 1) * np.pi / 2) ** 2
        frames = padded[np.minimum(whole[:, None] + around + reach, len(padded) - 1)]
        out[first:first + len(at)] = np.einsum("nk,nkc->nc", weights, frames)
    return out


def stretch(pcm, frames, rate):
    """The sound over `frames` frames at the same pitch: its attack is kept as it is, and what follows is overlapped
    from the source at the offsets that continue the wave best."""
    if frames == len(pcm):
        return pcm
    hop = round(WINDOW_SECONDS * rate / 2)
    search = round(SEARCH_SECONDS * rate)
    kept = min(round(ATTACK_SECONDS * rate), len(pcm) // 4, frames // 4)
    window = np.sin(np.pi * (np.arange(2 * hop) + .5) / (2 * hop)) ** 2
    source = np.pad(pcm, ((0, 4 * hop + 2 * search), (0, 0)))
    mono = source.sum(axis=1)
    out = np.zeros((frames + 2 * hop, pcm.shape[1]))
    out[:hop] = source[:hop]
    taken, last = 0, max(0, len(pcm) - 2 * hop)
    for at in range(0, frames, hop):
        if at:
            wanted = at if at <= kept else kept + (at - kept) * (len(pcm) - kept) / (frames - kept)
            first = min(max(0, round(wanted) - search), last)
            candidates = mono[first:min(first + 2 * search, last) + 2 * hop]
            natural = mono[taken + hop:taken + 3 * hop]
            energy = np.convolve(candidates ** 2, np.ones(2 * hop), "valid")
            match = np.correlate(candidates, natural, "valid") / np.sqrt(energy + 1e-12)
            taken = first + int(np.argmax(match))
            out[at:at + hop] += source[taken:taken + hop] * window[:hop, None]
        out[at + hop:at + 2 * hop] = source[taken + hop:taken + 2 * hop] * window[hop:, None]
    return out[:frames]


def contour(pcm, attack_ms, fade_percent, rate):
    gain = np.ones(len(pcm))
    attack = min(round(attack_ms / 1000 * rate), len(pcm))
    if attack:
        gain[:attack] *= np.sin(np.pi / 2 * np.arange(attack) / attack) ** 2
    fade = round(len(pcm) * fade_percent / 100)
    if fade:
        gain[-fade:] *= (1 - np.arange(1, fade + 1) / fade) ** 2
    declick = min(round(DECLICK_SECONDS * rate), len(pcm))
    gain[-declick:] *= 1 - np.arange(1, declick + 1) / declick
    return pcm * gain[:, None]


def shaped(pcm, rate, values):
    """The shaped sound, never louder at its peak than the source. pcm: frames by channels."""
    source = audible(np.asarray(pcm, dtype=np.float64))
    out = repitch(source, values["pitch"])
    out = stretch(out, max(1, round(len(source) * values["length"] / 100)), rate)
    out = contour(out, values["attack"], values["fade"], rate)
    peak = np.max(np.abs(out))
    return out * min(1., np.max(np.abs(source)) / peak) if peak else out


def shaped_preview(take, shape):
    """The preview of `take` in `shape`, kept in the graph preview cache; a neutral shape is the take itself."""
    import soundfile as sf
    from .sound_graph_render import audio_file, cached, checksum, preview_folder
    values = shape_values(shape)
    if values is None:
        return take
    if take["state"] != "audio":
        raise ValueError("A silent sound has no wave to shape")
    key = digest({"method": SHAPE_METHOD, "shape": values, "sha256": take["sha256"], "execution": take["revision"]})
    folder = preview_folder(key)
    result = cached(folder)
    if result is None:
        original = audio_file(take["key"])
        pcm, rate = sf.read(original, dtype="float64", always_2d=True)
        out = shaped(pcm, rate, values)
        folder.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=folder.parent) as temp:
            wav = Path(temp) / "audio.wav"
            sf.write(wav, out, rate, subtype="PCM_24")
            data, _ = sf.read(wav, dtype="int32", always_2d=out.shape[1] > 1)
            result = {"key": key, "state": "audio", "shape": values, "shape_method": SHAPE_METHOD,
                      "shaped_from_sha256": take["sha256"], "revision": take["revision"], "source": take["source"],
                      "graph": take["graph"], "dawdreamer": take["dawdreamer"], "dsp_sha256": take["dsp_sha256"],
                      "duration": len(out) / rate, "peak": float(np.max(np.abs(out))),
                      "sha256": checksum(wav.read_bytes()),
                      "pcm_sha256": checksum(data.astype("<i4", copy=False).tobytes()), "audio": {"graph_preview": key}}
            (Path(temp) / "graph.dsp").write_bytes((original.parent / "graph.dsp").read_bytes())
            for name in ("audio.wav", "graph.dsp"):
                os.replace(Path(temp) / name, folder / name)
            atomic_json(folder / "render.json", result, replace=True)
        result = json.loads((folder / "render.json").read_text())
    return {**result, "parameters": take["parameters"]}
