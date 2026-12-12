# SPDX-License-Identifier: GPL-3.0-or-later
"""Versioned sound definitions, Faust rendering and measured profiles."""
import hashlib
import importlib.metadata
import json
import math
import os
import tempfile
from pathlib import Path
from typing import Literal

import numpy as np
import soundfile as sf
from pydantic import Field

from . import identity, paths
from .engine_executor import owned
from .model import Strict

RATE = 48000
METHOD = "mia-power-v2"
BANDS = [20, 60, 250, 500, 2000, 4000, 8000, 20000]


class Sound(Strict):
    schema_version: Literal[1] = 1
    id: str = Field(pattern=r'^[a-z][a-z0-9-]{0,63}$')
    name: str = Field(min_length=1, max_length=100)
    primitive: str
    morphology: Literal["impulse", "attack-decay", "sustained", "pulsating", "swelling", "evolving"]
    tags: list[str] = Field(default_factory=list)
    parameters: dict[str, float]
    parent: str | None = None
    parent_revision: str | None = None
    origin: Literal["original-procedural"] = "original-procedural"
    rights: Literal["original-workspace-use"] = "original-workspace-use"


def canonical(value):
    """Canonical JSON (sorted keys, compact, no NaN), native or Python behind MIA_NATIVE_IDENTITY."""
    return identity.canonical(value)


def digest(value):
    return identity.digest(value)


def primitives():
    return json.loads(paths.resolve("shared:Primitives/palette.json").read_text())


def sounds(palette=None):
    # Factory reference sounds, then the workspace's own variants (Shared layers, see tools.paths).
    files = [paths.resolve("shared:Sounds/reference.json"), *paths.shared_listing("shared:Sounds", "variant-*.json")]
    result = {}
    palette = palette or primitives()
    for file in files:
        for item in json.loads(file.read_text()):
            sound = Sound.model_validate(item)
            parameters(sound, {}, palette)
            if sound.id in result:
                raise ValueError(f"Duplicate sound {sound.id}")
            if sound.parent and sound.parent not in result and not sound.parent_revision:
                raise ValueError(f"Missing parent revision for {sound.id}")
            result[sound.id] = sound
    if any(s.parent and s.parent not in result for s in result.values()):
        raise ValueError("Dangling sound parent")
    return result


def get_sound(sound_id):
    found = sounds().get(sound_id)
    if found is None:
        raise ValueError(f"Unknown sound {sound_id}")
    return found


def parameters(sound, changes, palette=None):
    palette = palette or primitives()
    if sound.primitive not in palette["generators"]:
        raise ValueError("Unknown primitive")
    schema = palette["parameters"]
    values = {key: item["default"] for key, item in schema.items()}
    values.update(sound.parameters)
    values.update(changes)
    for key, value in values.items():
        if key not in schema or type(value) not in (int, float) or not math.isfinite(value):
            raise ValueError(f"Invalid parameter {key}")
        rule = schema[key]
        if not rule["min"] <= value <= rule["max"]:
            raise ValueError(f"{key} must be between {rule['min']} and {rule['max']} {rule['unit']}")
        if rule["type"] == "integer" and int(value) != value:
            raise ValueError(f"{key} requires an integer")
    if values["attack"] + values["release"] > values["duration"] + 1e-9:
        raise ValueError("Attack plus release must fit within duration")
    return values


def source(sound, values, palette=None):
    template = (palette or primitives())["generators"][sound.primitive]["expression"]
    noise = ("no.noise_env(int(seed)).noise" if "random" in template
             else "no.noise : de.delay(65536,int(seed))")
    constants = "\n".join(f"{k} = {float(v):.12f};" for k, v in values.items())
    return f'''import("stdfaust.lib");
{constants}
t = float(ba.time)/ma.SR;
progress = min(1.0,t/duration);
freq = min(19000.0, frequency * pow(endratio, progress));
level = pow(10.0,gain/20.0);
env = max(0.0,min(1.0,min(t/attack,(duration-t)/release)));
random = {noise};
osc = {template};
process = osc : fi.lowpass(2,cutoff) : *(env*level*(1.0-depth + depth*(0.5+0.5*os.osc(rate))));
'''


def characterize(signal):
    from scipy.signal import periodogram, find_peaks, spectrogram

    rms = float(np.sqrt(np.mean(signal ** 2)))
    peak = float(np.max(np.abs(signal)))
    if not np.isfinite(signal).all() or not 0.00001 < peak < 0.8:
        raise ValueError("Preview is silent, nonfinite or above the safety ceiling")
    frequency, power = periodogram(signal, RATE, window="hann")
    weights = power / power.sum()
    centroid = float(frequency @ weights)
    envelope = np.asarray([np.sqrt(np.mean(chunk ** 2)) for chunk in np.array_split(signal, max(1, len(signal)//240))])
    active = np.flatnonzero(envelope >= envelope.max() * 0.1)
    peaks = find_peaks(power)[0]
    peaks = peaks[np.argsort(power[peaks])[-5:]][::-1]
    durations = len(signal) / RATE
    waveform = [[float(c.min()), float(c.max())] for c in np.array_split(signal, 128)]
    edges = np.geomspace(20, 20000, 97)
    spectrum = [float(weights[(frequency >= a) & (frequency < b)].sum()) for a, b in zip(edges, edges[1:])]
    energy = [float(weights[(frequency >= a) & (frequency < b)].sum()) for a, b in zip(BANDS, BANDS[1:])]
    window = min(1024, len(signal))
    _, _, tiles = spectrogram(signal, RATE, nperseg=window, noverlap=window//2)
    tile_rows = np.array_split(tiles, 24, axis=0)
    tile_grid = np.array([[part.max() for part in np.array_split(row, min(48, row.shape[1]), axis=1)]
                          for row in tile_rows])
    tile_db = np.clip(10*np.log10(np.maximum(tile_grid, 1e-30)/max(tile_grid.max(), 1e-30)), -65, 0)
    return {
        "spectrogram_db": np.round(tile_db, 1).tolist(),
        "method": METHOD, "sample_rate": RATE, "duration": durations,
        "centroid": centroid, "bandwidth": float(np.sqrt((frequency-centroid)**2 @ weights)),
        "rolloff": float(frequency[np.searchsorted(weights.cumsum(), .85)]),
        "flatness": float(np.exp(np.log(power + 1e-30).mean()) / (power+1e-30).mean()),
        "peak": peak, "rms": rms, "crest_db": 20*math.log10(peak/rms),
        "attack": float(max(0, envelope.argmax()-active[0])*durations/len(envelope)),
        "persistence": float(len(active)/len(envelope)),
        "dominant_hz": frequency[peaks].tolist(), "band_edges_hz": BANDS,
        "band_energy": energy, "fundamental_hz": None, "integrated_lufs": None,
        "waveform": waveform, "spectrum": spectrum,
    }


def atomic_json(file, value, *, replace=False):
    paths.guard_write(file)
    file.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(dir=file.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(canonical(value) + b"\n")
            stream.flush()
            os.fsync(stream.fileno())
        if replace:
            os.replace(name, file)
        else:
            os.link(name, file)
    finally:
        Path(name).unlink(missing_ok=True)


def cache_location(key):
    if len(key) != 64 or any(c not in "0123456789abcdef" for c in key):
        raise ValueError("Invalid preview id")
    return paths.resolve(f"studio:.cache/mia/previews/{key}")


def preview_versions():
    return importlib.metadata.version("dawdreamer"), importlib.metadata.version("scipy")


@owned("preview")
def render_faust(dsp, duration):
    """The native part of a preview: one Faust program through DawDreamer, on the engine owner thread."""
    import dawdreamer as daw

    engine = daw.RenderEngine(RATE, 512)
    generator = engine.make_faust_processor("mia")
    generator.set_dsp_string(dsp)
    engine.load_graph([(generator, [])])
    if not engine.render(duration):
        raise ValueError("Faust preview render failed")
    return engine.get_audio()[0]


def preview(sound, changes=None, *, render=True, palette=None, versions=None):
    palette = palette or primitives()
    values = parameters(sound, changes or {}, palette)
    dsp = source(sound, values, palette)
    version, scipy_version = versions or preview_versions()
    key = digest([dsp, RATE, METHOD, version, np.__version__, scipy_version])
    folder = cache_location(key)
    profile = folder / "profile.json"
    if profile.is_file() and (folder / "audio.wav").is_file():
        return json.loads(profile.read_text())
    if not render:
        return None

    pcm = render_faust(dsp, values["duration"])
    folder.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=folder, suffix=".wav") as target:
        sf.write(target.name, pcm, RATE, subtype="PCM_24")
        data = Path(target.name).read_bytes()
        analysis = characterize(sf.read(target.name)[0])
        # Stage audio in the same directory for atomic replacement.
        fd, staged = tempfile.mkstemp(dir=folder)
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
        os.replace(staged, folder / "audio.wav")
    result = {"key": key, "parameters": values, "engine": f"DawDreamer {version} / Faust",
              "sha256": hashlib.sha256(data).hexdigest(), "source": dsp, "profile": analysis,
              "perceptual_estimates": {}, "human_annotations": [], "ai_classifications": []}
    atomic_json(profile, result, replace=True)
    return result


def variant(sound, name, changes, revision):
    current = sound.model_dump()
    if revision != digest(current):
        raise ValueError("Sound revision changed. Reload the source.")
    values = parameters(sound, changes)
    identifier = "variant-" + digest([current, name, values])[:20]
    child = Sound.model_validate({**current, "id": identifier, "name": name, "parameters": values,
                                  "parent": sound.id, "parent_revision": revision})
    preview(child)
    atomic_json(paths.resolve(f"shared:Sounds/{identifier}.json"), [child.model_dump()])
    return child
