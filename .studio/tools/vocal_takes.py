# SPDX-License-Identifier: GPL-3.0-or-later
"""Project-owned, immutable audio and provenance for selected vocal takes."""
import hashlib
import json
import os
import re
import tempfile

from . import paths

SHA = re.compile(r"^[a-f0-9]{64}$")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def reference(checksum, suffix):
    if not isinstance(checksum, str) or not SHA.fullmatch(checksum):
        raise ValueError("Expected a SHA-256 vocal take checksum")
    return f"project:History/VocalTakes/{checksum}.{suffix}"


def put(file, data):
    paths.guard_write(file)
    file.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=file.parent) as staged:
        staged.write(data)
        staged.flush()
        os.fsync(staged.fileno())
        try:
            os.link(staged.name, file)
        except FileExistsError:
            if file.read_bytes() != data:
                raise ValueError("Retained vocal take content changed on disk")


def cache_path(key):
    if not isinstance(key, str) or not SHA.fullmatch(key):
        raise ValueError("Invalid vocal cache key")
    return paths.resolve(f"studio:.cache/mia/vocals/{key}.wav")


def retain(project, record, wav_sha256, *, source_revision=None, settings=None, provenance=None):
    if record.get("wav_sha256") != wav_sha256:
        raise ValueError("Selected checksum does not match the rendered vocal take")
    try:
        wav = cache_path(record["cache_key"]).read_bytes()
    except FileNotFoundError as exc:
        raise ValueError("The selected take is no longer in the synthesis cache") from exc
    if digest(wav) != wav_sha256:
        raise ValueError("The selected take is no longer the cached audio")
    fields = ("intent_sha256", "wav_sha256", "audio_sha256", "renderer", "cache_key")
    if any(not record.get(field) for field in fields):
        raise ValueError("Render the current phrase before retaining its take")
    metadata = {field: record[field] for field in fields}
    metadata["format"] = 1
    if source_revision is not None:
        if not isinstance(source_revision, str) or not SHA.fullmatch(source_revision):
            raise ValueError("Invalid source revision for the retained performance")
        metadata["source_revision"] = source_revision
    if settings:
        metadata["settings"] = settings
    if provenance:
        # Evidence only (0.10): the phrase and, for an expressive take, the Performance and directives it was sung
        # with. The intent above is what binds the take; renaming or removing a Performance changes nothing here.
        metadata["provenance"] = provenance
    encoded = canonical(metadata)
    identity = digest(encoded)
    put(paths.resolve(reference(wav_sha256, "wav"), project), wav)
    put(paths.resolve(reference(identity, "json"), project), encoded)
    return {"id": identity, **metadata}


def metadata(project, take):
    encoded = paths.resolve(reference(take, "json"), project).read_bytes()
    if digest(encoded) != take:
        raise ValueError("Retained vocal take metadata checksum mismatch")
    info = json.loads(encoded)
    if not isinstance(info, dict) or info.get("format") != 1:
        raise ValueError("Unknown retained vocal take format")
    return info


def load(project, take, intent):
    if project is None:
        raise ValueError("A retained vocal take requires project context")
    metadata_ref = reference(take, "json")
    info = metadata(project, take)
    if info.get("intent_sha256") != intent:
        raise ValueError("Retained vocal take does not match the current voice, words or performance")
    audio_ref = reference(info["wav_sha256"], "wav")
    wav = paths.resolve(audio_ref, project).read_bytes()
    if digest(wav) != info["wav_sha256"]:
        raise ValueError("Retained vocal take WAV checksum mismatch")
    return wav, info, {metadata_ref: take, audio_ref: info["wav_sha256"]}
