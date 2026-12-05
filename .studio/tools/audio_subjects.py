# SPDX-License-Identifier: GPL-3.0-or-later
"""Audio subjects (Mia 0.11): the exact audio an acoustic Observation analyses, without requiring a score.

A subject names one owner-scoped audio resource and an exact frame interval of it:

- ``asset``: a project recording or a derived Sample in the project audio registry (its canonical ``audio.wav``,
  verified with its lineage and recorded rights; the original bytes of a recording stay verified too);
- ``vocal-take``: a retained vocal take in ``History/VocalTakes`` by its WAV checksum;
- ``render``: audio indexed by a render manifest (``Stems/<track>.wav``, ``Mixes/premaster.wav``, a master),
  verified against the checksum the manifest recorded.

The Observation depends on the decoded PCM of exactly that interval and channel selection (``pcm.identity``), not on
the composition, so a score edit never makes recording evidence stale. A subject that no longer resolves or no
longer verifies is ``unresolved``. Analysis reads audio and never writes it.
"""
import hashlib
from typing import Literal

import numpy as np
from pydantic import Field, StrictInt, StrictStr

from . import paths, pcm
from .composition_contracts import Arguments, Sha256

MAX_SECONDS = 3600


class SubjectRequest(Arguments):
    """Which audio to analyse. Frames are source frames, end exclusive; omit for the whole resource."""
    kind: Literal["asset", "vocal-take", "render"]
    id: StrictStr = Field(min_length=1, max_length=200, description=(
        "asset: the registered audio asset id; vocal-take: the take's WAV SHA-256; render: the manifest-relative path "
        "such as Stems/<track>.wav or Mixes/premaster.wav"))
    expected: Sha256 | None = Field(default=None, description="The file checksum the caller expects; refused when it differs")
    run: StrictStr | None = Field(default=None, pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]*$", description="render only: the render job")
    frames: tuple[StrictInt, StrictInt] | None = None
    channel: Literal["mix"] | StrictInt = Field(default="mix", description="'mix' averages the channels; an index selects one")


def _sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def locate(project_id, request):
    """Resolve and verify a subject request: (path, file checksum, provenance dict). Raises ValueError."""
    from . import audio_assets, mia_review, studio
    request = SubjectRequest.model_validate(request)
    if request.kind == "asset":
        project = audio_assets.owned_project(project_id)
        record, path = audio_assets.verified(project, request.id, request.expected, permission="use")
        provenance = {"origin_kind": record.get("origin_kind"), "license": record.get("license")}
        if record.get("origin_kind") == "recording":
            provenance["original_sha256"] = record.get("original_sha256")
        return request, path, record["sha256"], provenance
    if request.kind == "vocal-take":
        from . import vocal_takes
        project = studio.load(project_id)
        path = paths.resolve(vocal_takes.reference(request.id, "wav"), project)
        if not path.is_file() or _sha(path) != request.id:
            raise ValueError("The retained vocal take is missing or has changed")
        if request.expected not in (None, request.id):
            raise ValueError("Pinned audio dependency has a different checksum")
        return request, path, request.id, {}
    project = studio.load(project_id)
    record = mia_review.manifest(project, request.run)
    if not record:
        raise ValueError("No finished render to analyse")
    group, _, name = request.id.partition("/")
    path = mia_review.archived_audio(project, request.run, group, name, record=record)
    if "written" in record and request.id not in record["written"]:
        raise ValueError(f"{request.id} was not written by this render; it is left over from an earlier render")
    recorded = (record.get("outputs") or {}).get(request.id)
    actual = _sha(path)
    if recorded != actual or request.expected not in (None, actual):
        raise ValueError("The rendered audio differs from its render manifest or the expected checksum")
    return request, path, actual, {}


def read(path, request):
    """Decoded float32 frames (frames, channels) of the requested interval, and the source sample rate."""
    import soundfile as sf
    with sf.SoundFile(path) as stream:
        total, rate, channels = stream.frames, stream.samplerate, stream.channels
        start, end = request.frames or (0, total)
        if not 0 <= start < end <= total:
            raise ValueError(f"Frames must satisfy 0 <= start < end <= {total}")
        if (end - start) / rate > MAX_SECONDS:
            raise ValueError(f"Analyse at most {MAX_SECONDS} s of audio at once")
        if request.channel != "mix" and not 0 <= request.channel < channels:
            raise ValueError(f"Channel must be 'mix' or 0 to {channels - 1}")
        stream.seek(start)
        data = stream.read(end - start, dtype="float32", always_2d=True)
    return data, rate, (start, end), total


def resolve(project_id, request):
    """The subject record an Observation stores, and the mono signal at the source rate."""
    request, path, checksum, provenance = locate(project_id, request)
    data, rate, (start, end), total = read(path, request)
    selected = data.mean(axis=1, dtype=np.float64).astype(np.float32) if request.channel == "mix" else data[:, request.channel].copy()
    identity = pcm.identity(np.ascontiguousarray(data), rate)
    subject = {"kind": request.kind, "id": request.id, "run": request.run, "file_sha256": checksum,
               "frames": [start, end], "total_frames": total, "sample_rate": rate, "channels": int(data.shape[1]),
               "channel": request.channel, "pcm_sha256": identity["sha256"], **({"provenance": provenance} if provenance else {})}
    return subject, selected, rate


def dependency(subject):
    """The facet-like dependency of an audio Observation: decoded PCM of the interval plus the channel policy."""
    from .mia_sound import digest
    return {"audio": digest({"pcm": subject["pcm_sha256"], "frames": subject["frames"], "channel": subject["channel"],
                             "rate": subject["sample_rate"]})}


def request_of(subject):
    """The request that re-resolves a stored subject (for currency)."""
    return {"kind": subject["kind"], "id": subject["id"], "run": subject.get("run"),
            "frames": tuple(subject["frames"]), "channel": subject["channel"]}
