# SPDX-License-Identifier: GPL-3.0-or-later
"""Owner-scoped recording intake and immutable, registered audio resources."""
from datetime import date
import fcntl
import json
import os
from pathlib import Path
import shutil
import tempfile
from typing import Literal

import numpy as np
from pydantic import Field, model_validator
import soundfile as sf

from . import paths, studio
from .mia_sound import atomic_json, digest
from .model import Strict

MAX_FILE_BYTES = 48 * 1024**2
MAX_SECONDS = 120
MAX_VALUES = 12_000_000
BLOCK = 65536
AUDIO_KIND = {"recording", "audio-recipe"}
NOT_DECLARED = "Not declared"


class AudioRights(Strict):
    creator: str = Field(min_length=1, max_length=180)
    source: str = Field(min_length=1, max_length=500)
    acquired: date
    method: Literal["original", "authorized-local-file", "authorized-local-render"]
    evidence: str = Field(min_length=3, max_length=1000)
    license: str = Field(min_length=1, max_length=120)
    recording_rights: str = Field(min_length=1, max_length=300)
    composition_rights: str = Field(min_length=1, max_length=300)
    attribution: str = Field(default="", max_length=300)
    review_status: Literal["user-attested"] = "user-attested"
    use: bool = Field(strict=True)
    modify: bool = Field(strict=True)
    commercial: bool = Field(strict=True)
    redistribute: bool = Field(strict=True)


class DeferredTakeRights(Strict):
    """A microphone take kept without declarations: it claims no authorship, performance, ownership or permission
    beyond use in its own project, so its credits and permissions stay unresolved until a person settles them.
    ``external`` marks material the person did not create, which creator defaults never claim."""
    review_status: Literal["deferred"]
    creator: Literal[""] = ""
    source: str = Field(min_length=1, max_length=500)
    acquired: date
    method: Literal["original", "external"]
    evidence: str = Field(min_length=3, max_length=1000)
    license: Literal[NOT_DECLARED] = NOT_DECLARED
    recording_rights: Literal[NOT_DECLARED] = NOT_DECLARED
    composition_rights: Literal[NOT_DECLARED] = NOT_DECLARED
    attribution: str = Field(default="", max_length=300)
    use: bool = Field(default=True, strict=True)
    modify: bool = Field(default=True, strict=True)
    commercial: bool = Field(default=False, strict=True)
    redistribute: bool = Field(default=False, strict=True)

    @model_validator(mode="after")
    def claims_nothing(self):
        if not (self.use and self.modify) or self.commercial or self.redistribute:
            raise ValueError("A take kept without declarations allows use and modification in its project, nothing more")
        return self


def declared_rights(rights):
    model = DeferredTakeRights if isinstance(rights, dict) and rights.get("review_status") == "deferred" else AudioRights
    return model.model_validate(rights).model_dump(mode="json")


def owned_project(project_id, *, editable=False):
    project = studio.load_source(project_id)
    if editable and project.id in {"MP-001", "MP-002"}:
        raise ValueError("This reference project is protected")
    return project


def audio_folder(project):
    return paths.resolve("project:Assets/Audio", project)


def register(project, identity, record, stage):
    """Publish immutable files first. The atomic owner registry is the discovery boundary."""
    spec = paths.locate(project.id)
    registry = paths.resolve("project:Assets/Audio/registry.json", project)
    with (spec.parent / ".mia-edit.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        known = paths.registry(project)
        if identity in known:
            if known[identity] != record:
                raise ValueError("Audio asset identity already has different provenance")
            verified(project, identity)
            return known[identity]
        destination = audio_folder(project) / identity
        if destination.exists():
            if not destination.is_dir() or any(
                not (destination / file.name).is_file()
                or studio.sha(destination / file.name) != studio.sha(file) for file in stage.iterdir()
            ):
                raise ValueError("Existing audio files are inconsistent with the proposed asset")
        else:
            os.rename(stage, destination)
        local = json.loads(registry.read_text()) if registry.is_file() else []
        atomic_json(registry, [*local, record], replace=True)
    return record


def import_recording(project_id, filename, stream, size, rights, name=None):
    project = owned_project(project_id, editable=True)
    label = filename if name is None else name
    if (not isinstance(filename, str) or not filename or len(filename) > 160
            or any(c in filename for c in "/\\") or any(ord(c)<32 for c in filename)
            or not isinstance(label,str) or not label.strip() or len(label)>120):
        raise ValueError("Supply a local filename and a name of at most 120 characters")
    if type(size) is not int or not 0 < size <= MAX_FILE_BYTES:
        raise ValueError("Audio import accepts files of at most 48 MiB")
    permission = declared_rights(rights)
    folder = audio_folder(project)
    folder.mkdir(parents=True, exist_ok=True)
    if shutil.disk_usage(folder).free < size + 72*1024**2:
        raise ValueError("Allow another 72 MiB of space for decoded audio and import staging")
    with tempfile.TemporaryDirectory(dir=folder, prefix=".ingest-") as work:
        stage = Path(work)
        original = stage / "original"
        with original.open("wb") as target:
            remaining = size
            while remaining:
                chunk = stream.read(min(BLOCK,remaining))
                if not chunk:
                    raise ValueError("Audio import ended before its declared byte count")
                target.write(chunk)
                remaining -= len(chunk)
            target.flush()
            os.fsync(target.fileno())
        metadata = decode(original, stage / "audio.wav")
        original_sha = studio.sha(original)
        if metadata["format"] in {"WAV", "WAVEX"}:
            with original.open("rb") as source:
                header=source.read(12)
            if header[:4] != b"RIFF" or int.from_bytes(header[4:8],"little")+8 > size:
                raise ValueError("Invalid or truncated RIFF/WAV container")
        evidence = {"name":label.strip(),"filename":filename,"original_sha256":original_sha,
                    "rights":permission, **metadata, "sha256":studio.sha(stage/"audio.wav")}
        identity = "recording-"+digest(evidence)
        prefix=f"project:Assets/Audio/{identity}"
        record = {"id":identity,"category":"recording","path":prefix+"/audio.wav",
                  "original":prefix+"/original","origin_kind":"recording",
                  "license":permission["license"],"clearance":"private-use-review",**evidence}
        return register(project,identity,record,stage)


def decode(source, target):
    total = 0
    try:
        with sf.SoundFile(source) as incoming:
            if incoming.format not in {"WAV","WAVEX","FLAC","MP3"}:
                raise ValueError("Choose a WAV, FLAC or MP3 recording")
            channels, rate, frames = incoming.channels,incoming.samplerate,incoming.frames
            check_size(frames,rate,channels)
            with sf.SoundFile(target,"w",samplerate=rate,channels=channels,format="WAV",subtype="PCM_24") as decoded:
                for block in incoming.blocks(blocksize=BLOCK,dtype="float64",always_2d=True):
                    total += len(block)
                    check_size(total,rate,channels)
                    if not np.isfinite(block).all() or np.max(np.abs(block))>1:
                        raise ValueError("Source has nonfinite or above-full-scale samples")
                    decoded.write(block)
            if total != frames:
                raise ValueError("The decoder did not produce the declared frame count")
            return {"frames":total,"sample_rate":rate,"channels":channels,
                    "format":incoming.format,"source_encoding":incoming.subtype,
                    "canonical_encoding":"PCM_24","decoder":sf.__libsndfile_version__}
    except sf.LibsndfileError as error:
        raise ValueError("Audio could not be decoded completely") from error


def check_size(frames, rate, channels):
    if (channels not in (1,2) or not 8000 <= rate <= 96000 or not 0 < frames <= rate*MAX_SECONDS
            or frames*channels>MAX_VALUES):
        raise ValueError("Use mono or stereo at 8–96 kHz, at most 120 seconds and 12 million sample values")


def lineage(project, asset_id, expected=None, *, permission=None):
    records=paths.registry(project)
    seen=set()
    while asset_id:
        if asset_id in seen or len(seen)>=16:
            raise ValueError("Invalid audio derivative lineage")
        seen.add(asset_id)
        record=records.get(asset_id)
        if record is None or record.get("origin_kind") not in AUDIO_KIND:
            raise ValueError("Unknown project recording or derivative")
        kind = record["origin_kind"]
        identity_fields = {"id", "category", "path", "original", "origin_kind", "license", "clearance"}
        if kind == "recording":
            identity = "recording-" + digest({key: value for key, value in record.items() if key not in identity_fields})
        else:
            metadata = {key: value for key, value in record.items()
                        if key not in identity_fields | {"name", "rights", "sha256"}}
            identity = "sample-" + digest([record["name"], metadata, record["rights"], record["sha256"]])
        prefix = f"project:Assets/Audio/{identity}"
        if (identity != asset_id or record["id"] != asset_id or record["path"] != prefix + "/audio.wav"
                or record["license"] != record["rights"]["license"]
                or kind == "recording" and record["original"] != prefix + "/original"):
            raise ValueError("Registered audio provenance differs from its immutable identity")
        if permission and not record["rights"][permission]:
            raise ValueError(f"Recorded permission does not allow {permission}")
        path=paths.resolve(record["path"],project)
        if expected is not None and record["sha256"] != expected:
            raise ValueError("Pinned audio dependency has a different checksum")
        if not path.is_file() or studio.sha(path)!=record["sha256"]:
            raise ValueError("Registered audio file is missing or has changed")
        if record["origin_kind"]=="recording":
            original=paths.resolve(record["original"],project)
            if not original.is_file() or studio.sha(original)!=record["original_sha256"]:
                raise ValueError("Original recording is missing or has changed")
            yield record,path
            return
        yield record,path
        asset_id,expected=record.get("source_asset"),record.get("source_sha256")
        if not asset_id or not expected:
            raise ValueError("Missing derivative provenance")


def verified(project, asset_id, expected=None, *, permission=None):
    chain=list(lineage(project,asset_id,expected,permission=permission))
    if not chain:
        raise ValueError("Missing audio resource identity")
    return chain[0]


def list_audio(project_id):
    return [record for record in paths.registry(owned_project(project_id)).values()
            if record.get("origin_kind") in AUDIO_KIND]
