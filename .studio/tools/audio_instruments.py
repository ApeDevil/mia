# SPDX-License-Identifier: GPL-3.0-or-later
"""Bind a pinned recorded sample to the existing single-sample SFZ instrument."""
import errno
import os
from pathlib import Path
import shutil
import tempfile

from pydantic import TypeAdapter

from . import composition_ops, paths, studio
from .audio_assets import lineage, verified
from .graph_instruments import checked_project, sync_directory
from .mia_sound import atomic_json, digest
from .model import SamplePitch, sampler_region


def materialize(project, asset_id, expected, mapping):
    source, path = verified(project, asset_id, expected, permission="use")
    record = {
        "category": "sample", "origin_kind": "recorded-sampler", "name": source["name"],
        "source_asset": asset_id, "source_sha256": expected,
        "sample_pitch": mapping.model_dump(), "sha256": source["sha256"],
        "license": source["license"], "clearance": source["clearance"], "rights": source["rights"],
    }
    identity = "audio-sampler-" + digest(record)
    reference = paths.recorded_sample_reference
    path_ref = reference(identity, "sound.sfz")
    folder = paths.resolve(reference(identity, "asset.json"), project).parent
    if not folder.exists():
        folder.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=folder.parent, prefix=".pending-") as work:
            stage = Path(work)
            shutil.copyfile(path, stage / "sound.wav")
            if studio.sha(stage / "sound.wav") != expected:
                raise ValueError("Recording changed during sampler registration")
            (stage / "sound.sfz").write_text(sampler_region(mapping) + "\n")
            for file in stage.iterdir():
                with file.open("rb") as stream:
                    os.fsync(stream.fileno())
            atomic_json(stage / "asset.json", {**record, "id": identity, "path": reference(identity, "sound.wav")})
            sync_directory(stage)
            try:
                os.rename(stage, folder)
            except OSError as error:
                if error.errno not in {errno.EEXIST, errno.ENOTEMPTY}:
                    raise
            sync_directory(folder.parent)
    return {"engine": "sfizz", "path": path_ref, "assets": [identity], "sample_pitch": mapping.model_dump()}


def audio_instrument_create(project_id, revision, asset_id, expected, sample_pitch, name=None, track_id=None):
    project = checked_project(project_id, revision)
    instrument = materialize(project, asset_id, expected, TypeAdapter(SamplePitch).validate_python(sample_pitch))
    if name is not None:
        instrument["name"] = name
    return composition_ops.mutate(project_id, revision, "graph_instrument_create",
                                  instrument=instrument, assign_track=track_id)



def audio_instrument_replace(project_id, revision, instrument_id, asset_id, expected, scope,
                             track_id=None, sample_pitch=None):
    project = checked_project(project_id, revision)
    if scope not in {"shared", "track"} or (scope == "track") != (track_id is not None):
        raise ValueError("Choose shared scope or provide one track for an independent variation")
    present = next((item for item in project.instruments if item.id == instrument_id), None)
    if present is None or present.engine != "sfizz" or len(present.assets) != 1 or present.sample_pitch is None:
        raise ValueError("Choose a single-sample Instrument with an explicit pitch mapping")
    if track_id is not None and not any(track.id == track_id and track.instrument == instrument_id for track in project.tracks):
        raise ValueError("The chosen track does not use this instrument")
    mapping = present.sample_pitch if sample_pitch is None else TypeAdapter(SamplePitch).validate_python(sample_pitch)
    candidate = materialize(project, asset_id, expected, mapping)
    return composition_ops.mutate(project_id, revision, "graph_instrument_replace",
                                  instrument_id=instrument_id, instrument=candidate, track_id=track_id)


def dependencies(project, instrument, record):
    identity = record["id"]
    ref = paths.recorded_sample_reference
    if (digest({key: value for key, value in record.items() if key not in {"id", "path"}})
            != identity.removeprefix("audio-sampler-")
            or instrument.path != ref(identity, "sound.sfz")
            or instrument.sample_pitch is None or instrument.sample_pitch.model_dump() != record["sample_pitch"]
            or record["sha256"] != record["source_sha256"]):
        raise ValueError("Recorded sampler mapping or registration has changed")
    chain = list(lineage(project, record["source_asset"], record["source_sha256"], permission="use"))
    evidence = {ref(identity, "asset.json"): studio.sha(paths.resolve(ref(identity, "asset.json"), project))}
    for source, _ in chain:
        evidence[source["path"]] = source["sha256"]
        if "original" in source:
            evidence[source["original"]] = source["original_sha256"]
    return evidence
