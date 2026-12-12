# SPDX-License-Identifier: GPL-3.0-or-later
"""Bounded offline transformations on exact owner-managed audio."""
from importlib.metadata import version
import json
from math import gcd
import os
from pathlib import Path
import tempfile
from typing import Annotated, Literal

import numpy as np
from pydantic import Field
import soundfile as sf

from . import paths, studio
from .audio_assets import audio_folder, check_size, owned_project, register, verified
from .mia_sound import atomic_json, digest
from .model import Strict

METHOD = "mia-audio-recipe-v1"
Frame = Annotated[int, Field(strict=True,ge=0)]


class Reverse(Strict):
    op: Literal["reverse"]


class Gain(Strict):
    op: Literal["gain"]
    db: float = Field(ge=-90,le=24,strict=True)


class Fade(Strict):
    op: Literal["fade-in","fade-out"]
    frames: int = Field(strict=True,ge=2)


class Resample(Strict):
    op: Literal["resample"]
    rate: int = Field(strict=True,ge=8000,le=96000)


class Channels(Strict):
    op: Literal["channels"]
    channels: Literal[1,2]


class Repeat(Strict):
    op: Literal["repeat"]
    count: int = Field(strict=True,ge=2,le=32)
    crossfade_frames: Frame = 0


class Trim(Strict):
    op: Literal["trim"]
    start: Frame
    end: Frame


class PitchShift(Strict):
    op: Literal["pitch-shift"]
    semitones: float = Field(ge=-12, le=12, strict=True)


class TimeStretch(Strict):
    op: Literal["time-stretch"]
    speed: float = Field(ge=0.5, le=2, strict=True)


class Placement(Strict):
    start: Frame
    end: Frame
    at: Frame


class Sequence(Strict):
    """An edited single-lane sequence of regions of the current signal (the Audio Editor, #33).

    Each placement copies the half-open interval start..end to output frame `at`. Gaps are silence; overlaps are
    refused. The output ends with the last placement. Each edge gets a linear fade of `fade_frames` (at most half the
    region), except where a placement continues the preceding one seamlessly in both source and sequence."""
    op: Literal["sequence"]
    placements: list[Placement] = Field(min_length=1, max_length=64)
    fade_frames: int = Field(default=0, strict=True, ge=0, le=9600)


Step = Annotated[Reverse|Gain|Fade|Resample|Channels|Repeat|Trim|PitchShift|TimeStretch|Sequence,
                 Field(discriminator="op")]


class Recipe(Strict):
    start: Frame
    end: Frame
    steps: list[Step] = Field(default_factory=list,max_length=12)


def interval(start,end,length):
    if not 0 <= start < end <= length:
        raise ValueError(f"Choose a nonempty half-open source interval within {length} frames")


def convert_rate(signal, rate, target):
    if rate==target:
        return signal
    factor=gcd(rate,target)
    from scipy.signal import resample_poly   # loaded only to resample (#94: segment reads stay light)
    return resample_poly(signal,target//factor,rate//factor,axis=0)



def phase_transform(signal, rate, step):
    from librosa.effects import pitch_shift, time_stretch

    if not 2048 <= len(signal) <= 20 * rate:
        raise ValueError("Pitch and time transformations require 2048 frames to 20 seconds")
    if isinstance(step, PitchShift):
        return pitch_shift(signal.T, sr=rate, n_steps=step.semitones, res_type="soxr_hq").T
    return time_stretch(signal.T, rate=step.speed).T


def arrange(signal, rate, step):
    order = sorted(step.placements, key=lambda item: (item.at, item.start))
    for item in order:
        interval(item.start, item.end, len(signal))
    for previous, item in zip(order, order[1:]):
        if item.at < previous.at + previous.end - previous.start:
            raise ValueError("Sequence placements overlap; move one so that each starts after the previous ends")
    length = max(item.at + item.end - item.start for item in order)
    check_size(length, rate, signal.shape[1])
    out = np.zeros((length, signal.shape[1]), dtype=np.float64)
    for index, item in enumerate(order):
        piece = signal[item.start:item.end].astype(np.float64, copy=True)
        size = len(piece)
        fade = min(step.fade_frames, size // 2)
        before = order[index - 1] if index else None
        after = order[index + 1] if index + 1 < len(order) else None
        joined_before = before is not None and before.at + before.end - before.start == item.at and before.end == item.start
        joined_after = after is not None and item.at + size == after.at and item.end == after.start
        if fade and not joined_before:
            piece[:fade] *= (np.arange(fade) / fade)[:, None]
        if fade and not joined_after:
            piece[size - fade:] *= (np.arange(fade - 1, -1, -1) / fade)[:, None]
        out[item.at:item.at + size] = piece
    return out


def execute(signal, rate, steps):
    for step in steps:
        if isinstance(step,Trim):
            interval(step.start,step.end,len(signal))
            signal=signal[step.start:step.end]
        elif isinstance(step,Reverse):
            signal=signal[::-1]
        elif isinstance(step,Gain):
            signal=signal*10**(step.db/20)
        elif isinstance(step,Fade):
            if step.frames>len(signal):
                raise ValueError("Fade exceeds the current interval")
            signal=signal.copy()
            ramp=np.linspace(0,1,step.frames)[:,None]
            if step.op=="fade-in":
                signal[:step.frames]*=ramp
            else:
                signal[-step.frames:]*=ramp[::-1]
        elif isinstance(step,Channels) and step.channels!=signal.shape[1]:
            signal=signal.mean(axis=1,keepdims=True) if step.channels==1 else np.repeat(signal,2,axis=1)
        elif isinstance(step,Resample):
            check_size((len(signal)*step.rate+rate-1)//rate,step.rate,signal.shape[1])
            signal=convert_rate(signal,rate,step.rate)
            rate=step.rate
        elif isinstance(step, (PitchShift, TimeStretch)):
            signal = phase_transform(signal, rate, step)
        elif isinstance(step, Sequence):
            signal = arrange(signal, rate, step)
        elif isinstance(step,Repeat):
            frames=len(signal)
            overlap=step.crossfade_frames
            if overlap==1 or overlap*2>=frames:
                raise ValueError("Crossfade must be zero or at least two frames and shorter than half the loop")
            length=step.count*frames-(step.count-1)*overlap
            check_size(length,rate,signal.shape[1])
            if not overlap:
                signal=np.tile(signal,(step.count,1))
            else:
                repeated=np.empty((length,signal.shape[1]),dtype=signal.dtype)
                repeated[:frames]=signal
                fade=np.linspace(0,1,overlap)[:,None]
                for i in range(1,step.count):
                    start=i*(frames-overlap)
                    repeated[start:start+overlap]=repeated[start:start+overlap]*(1-fade)+signal[:overlap]*fade
                    repeated[start+overlap:start+frames]=signal[overlap:]
                signal=repeated
        check_size(len(signal),rate,signal.shape[1])
    if not np.isfinite(signal).all() or np.max(np.abs(signal))>1:
        raise ValueError("Transformation exceeds full scale or is nonfinite. Reduce gain explicitly.")
    return signal,rate


def process_region(source, path, recipe):
    interval(recipe.start, recipe.end, source["frames"])
    with sf.SoundFile(path) as wav:
        if (wav.frames,wav.samplerate,wav.channels)!=(source["frames"],source["sample_rate"],source["channels"]):
            raise ValueError("Registered audio properties do not match its file")
        wav.seek(recipe.start)
        signal=wav.read(recipe.end-recipe.start,dtype="float64",always_2d=True)
    signal,rate=execute(signal,source["sample_rate"],recipe.steps)
    return signal, rate


def materialize_audio(project_id, asset_id, expected, recipe, name=None):
    project = owned_project(project_id, editable=name is not None)
    if name is not None and (not isinstance(name, str) or not name.strip() or len(name) > 120):
        raise ValueError("Provide a derivative name of at most 120 characters")
    if not isinstance(expected, str) or len(expected) != 64:
        raise ValueError("Provide the exact SHA-256 of the registered source")
    recipe = Recipe.model_validate(recipe)
    permission = "modify" if name is not None or recipe.steps else "use"
    source, source_path = verified(project, asset_id, expected, permission=permission)
    if not source["rights"]["use"]:
        raise ValueError("Recorded permission does not allow use")
    metadata = {"source_asset": asset_id, "source_sha256": expected, "recipe": recipe.model_dump(),
                "method": METHOD, "dependencies": {key: version(key) for key in ("numpy", "scipy", "soundfile")},
                "libsndfile": sf.__libsndfile_version__}
    if any(isinstance(step, (PitchShift, TimeStretch)) for step in recipe.steps):
        metadata["method"] = "mia-audio-recipe-v1/librosa-phase-vocoder-v1"
        metadata["dependencies"].update({key: version(key) for key in ("librosa", "soxr", "numba")})
    if any(isinstance(step, Sequence) for step in recipe.steps):
        metadata["method"] += "/sequence-v1"
    if name is None:
        key = digest([project.id, metadata])
        folder = preview_folder(key)
        try:
            cached = json.loads((folder / "preview.json").read_text())
            if (cached.get("project_id") == project.id and cached.get("preview_key") == key
                    and all(cached.get(field) == value for field, value in metadata.items())
                    and studio.sha(folder / "preview.wav") == cached.get("sha256")):
                return cached
        except (FileNotFoundError, ValueError):
            pass
    signal, rate = process_region(source, source_path, recipe)
    metadata.update(frames=len(signal), sample_rate=rate, channels=signal.shape[1])
    if name is None:
        folder.mkdir(parents=True,exist_ok=True)
        with tempfile.TemporaryDirectory(dir=folder) as temp:
            path=Path(temp)/"preview.wav"
            sf.write(path,signal,metadata["sample_rate"],subtype="PCM_24")
            result={**metadata,"sha256":studio.sha(path),"preview_key":key,"peak":float(np.max(np.abs(signal))),
                    "audio":{"audio_preview":key,"project":project.id},"project_id":project.id}
            os.replace(path,folder/"preview.wav")
            atomic_json(folder/"preview.json",result,replace=True)
        return result
    directory=audio_folder(project)
    with tempfile.TemporaryDirectory(dir=directory,prefix=".derive-") as temp:
        path=Path(temp)/"audio.wav"
        sf.write(path,signal,metadata["sample_rate"],subtype="PCM_24")
        pcm_sha = studio.sha(path)
        identity="sample-"+digest([name.strip(),metadata,source["rights"],pcm_sha])
        record={**metadata,"id":identity,"name":name.strip(),"origin_kind":"audio-recipe",
                "category":"sample","path":f"project:Assets/Audio/{identity}/audio.wav",
                "rights":source["rights"],"license":source["license"],"clearance":"private-use-review",
                "sha256":pcm_sha}
        return register(project,identity,record,Path(temp))


def preview_folder(key):
    if not isinstance(key,str) or len(key)!=64 or any(c not in "0123456789abcdef" for c in key):
        raise ValueError("Invalid preview identity")
    return paths.resolve(f"studio:.cache/mia/audio-previews/{key}")


def preview_file(project_id,key):
    project=owned_project(project_id)
    folder=preview_folder(key)
    record=json.loads((folder/"preview.json").read_text())
    path=folder/"preview.wav"
    if record["project_id"]!=project.id or studio.sha(path)!=record["sha256"]:
        raise ValueError("Preview is unavailable or damaged")
    verified(project,record["source_asset"],record["source_sha256"],permission="use")
    return path
