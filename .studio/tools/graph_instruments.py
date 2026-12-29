# SPDX-License-Identifier: GPL-3.0-or-later
"""Materialize immutable graph samples and bind them through v2 composition edits."""
import errno
import json
import os
from pathlib import Path
import shutil
import tempfile

from pydantic import TypeAdapter

from . import composition_ops, paths, studio
from .graph_kits import NATIVE, kit_members, materialize_kit
from .composition import ProjectV2, read_project
from .mia_sound import atomic_json, digest
from .model import SamplePitch, sampler_region
from .sound_graph_render import HASH, audio_file
from .sound_graph_resources import graph_sound_inspect
from .sound_shape import shaped_preview
from .sound_graph_store import graph_inspect


def checked_project(project_id, revision):
    raw = paths.locate(project_id).read_bytes()
    if composition_ops.checksum(raw) != revision:
        raise ValueError("Project changed; reload before saving")
    project = read_project(raw)
    composition_ops.assert_editable(project)
    if not isinstance(project, ProjectV2):
        raise ValueError("Use direct graph instrument operations in a v2 composition")
    return project


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def materialize(project, resource, mapping):
    take = resource["preview"]
    if take["state"] != "audio":
        raise ValueError("A silent graph cannot become a sample instrument")
    record = {
        "name": resource["name"], "category": "sample", "origin_kind": "graph-sound",
        "license": resource["rights"], "clearance": resource["origin"],
        "source": resource["resource_id"], "source_revision": resource["revision"],
        "sound_owner": resource["project_id"], "graph_id": resource["graph_id"],
        "graph_revision": resource["applied_graph_revision"], "execution_revision": take["revision"],
        "assignments": take["parameters"], "dsp_sha256": take["dsp_sha256"],
        "pcm_sha256": take["pcm_sha256"], "sha256": take["sha256"],
        "generation": take["source"], "engine": f"DawDreamer {take['dawdreamer']} / Faust",
        "sample_pitch": mapping.model_dump(),
        **{key: take[key] for key in ("shape", "shape_method", "shaped_from_sha256") if key in take},
    }
    asset_id = "graph-sample-" + digest(record)
    sample_ref = paths.graph_sample_reference(asset_id, "sound.wav")
    sfz_ref = paths.graph_sample_reference(asset_id, "sound.sfz")
    snapshot_ref = paths.graph_sample_reference(asset_id, "graph.json")
    folder = paths.resolve(paths.graph_sample_reference(asset_id, "asset.json"), project).parent
    if not folder.exists():
        folder.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=folder.parent, prefix=".pending-") as scratch:
            stage = Path(scratch)
            shutil.copyfile(audio_file(take["key"]), stage / "sound.wav")
            if studio.sha(stage / "sound.wav") != take["sha256"]:
                raise ValueError("Graph preview changed during sample registration")
            with (stage / "sound.wav").open("rb") as stream:
                os.fsync(stream.fileno())
            sfz = (sampler_region(mapping) + "\n").encode()
            with (stage / "sound.sfz").open("wb") as stream:
                stream.write(sfz)
                stream.flush()
                os.fsync(stream.fileno())
            atomic_json(stage / "graph.json", take["graph"])
            atomic_json(stage / "asset.json", {
                **record, "id": asset_id, "path": sample_ref, "graph_snapshot": snapshot_ref,
                "graph_snapshot_sha256": studio.sha(stage / "graph.json"),
            })
            sync_directory(stage)
            try:
                os.rename(stage, folder)
            except OSError as error:
                if error.errno not in {errno.EEXIST, errno.ENOTEMPTY}:
                    raise
            sync_directory(folder.parent)
    return {"engine": "sfizz", "path": sfz_ref, "assets": [asset_id], "sample_pitch": mapping.model_dump()}


def instrument_source(project, instrument):
    records = paths.registry(project)
    if len(instrument.assets) == 1 and instrument.engine == "sfizz":
        asset = records.get(instrument.assets[0])
        if asset and asset.get("origin_kind") == "graph-sound":
            return asset
    raise ValueError("Choose a graph sample instrument")


def resolve_sound(project, sound_id, owner_id, graph_revision):
    if owner_id is not None and owner_id != project.id:
        raise ValueError("Private graph Sound Objects stay within their owner project")
    return graph_sound_inspect(sound_id, owner_id, graph_revision=graph_revision)


def graph_instrument_create(project_id, revision, sound_id, sample_pitch, owner_id=None, graph_revision=None):
    project = checked_project(project_id, revision)
    mapping = TypeAdapter(SamplePitch).validate_python(sample_pitch)
    resource = resolve_sound(project, sound_id, owner_id, graph_revision)
    instrument = materialize(project, resource, mapping)
    return composition_ops.mutate(project_id, revision, "graph_instrument_create", instrument=instrument)


def graph_kit_create(project_id, revision, members, name=None, track_id=None):
    """One sampler Instrument that plays several graph Sound Objects, each at native speed on its own trigger key
    and in its own shape, so a whole beat sounds from one Track. track_id: an existing Track that changes to the kit."""
    project = checked_project(project_id, revision)
    mapping = TypeAdapter(SamplePitch).validate_python(NATIVE)
    placed = []
    for member in kit_members(members):
        resource = resolve_sound(project, member.get("sound_id"), member.get("owner_id"), member.get("graph_revision"))
        resource["preview"] = shaped_preview(resource["preview"], member.get("shape"))
        placed.append({"key": member["key"], "asset": materialize(project, resource, mapping)["assets"][0]})
    instrument = materialize_kit(project, placed)
    if name is not None:
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 120:
            raise ValueError("Enter a kit name between 1 and 120 characters")
        instrument["name"] = name.strip()
    same = next((item for item in project.instruments if track_id is None and item.path == instrument["path"]
                 and item.assets == instrument["assets"] and item.model_dump().get("sample_pitch") == NATIVE), None)
    if same is not None:
        return {**composition_ops.inspect(project_id), "changed": same.model_dump(), "diff": [], "reused": True}
    return composition_ops.mutate(project_id, revision, "graph_instrument_create", instrument=instrument, assign_track=track_id)


def graph_instrument_replace(project_id, revision, instrument_id, scope, track_id=None,
                             sound_id=None, owner_id=None, graph_revision=None, sample_pitch=None):
    project = checked_project(project_id, revision)
    if scope not in {"shared", "track"} or (scope == "track") != (track_id is not None):
        raise ValueError("Choose shared scope or provide one track for an independent variation")
    instrument = next((item for item in project.instruments if item.id == instrument_id), None)
    if instrument is None:
        raise ValueError("Unknown instrument")
    source = instrument_source(project, instrument)
    if scope == "track" and not any(track.id == track_id and track.instrument == instrument_id for track in project.tracks):
        raise ValueError("The chosen track does not use this instrument")
    if sound_id is None:
        if graph_revision is None or "sound_owner" not in source:
            raise ValueError("Select a Sound Object or an exact revision of the instrument source")
        sound_id, owner_id = source["source"], source["sound_owner"]
    if sample_pitch is None:
        if instrument.sample_pitch is None:
            raise ValueError("Select an explicit sample pitch mapping")
        mapping = instrument.sample_pitch
    else:
        mapping = TypeAdapter(SamplePitch).validate_python(sample_pitch)
    resource = resolve_sound(project, sound_id, owner_id, graph_revision)
    replacement = materialize(project, resource, mapping)
    return composition_ops.mutate(project_id, revision, "graph_instrument_replace", instrument_id=instrument_id,
                                  instrument=replacement, track_id=track_id)


def graph_instrument_revisions(project_id, instrument_id):
    project = studio.load_source(project_id)
    instrument = next((item for item in project.instruments if item.id == instrument_id), None)
    if instrument is None:
        raise ValueError("Unknown instrument")
    asset = instrument_source(project, instrument)
    versions = []
    if "sound_owner" in asset:
        graph_id = asset["graph_id"]
        owner = asset["sound_owner"]
        if owner is not None:
            versions = graph_inspect(owner, graph_id)["history"]
        else:
            versions = sorted(file.stem for file in paths.shared_listing(f"shared:Synthesis/Graphs/{graph_id}", "*.json")
                              if HASH.fullmatch(file.stem))
    return {"current": asset["graph_revision"], "revisions": versions}


def edit_instruments(value, action, args):
    instruments, tracks = value["instruments"], value["tracks"]
    one = composition_ops.one
    new_id = composition_ops.entity_id
    if action == "graph_instrument_create":
        instrument = {"id": new_id(), **args["instrument"]}
        instruments.append(instrument)
        if args.get("assign_track") is not None:
            track = one(tracks, args["assign_track"], "instrumental track")
            track["instrument"] = instrument["id"]
        return instrument
    instrument = one(instruments, args["instrument_id"], "instrument")
    if action == "instrument_track_assign":
        track = one(tracks, args["track_id"], "instrumental track")
        track["instrument"] = instrument["id"]
        return track
    if action == "instrument_track_create":
        settings = composition_ops.choose_fields(args.get("changes", {}), ["name", "bus"])
        if not isinstance(settings.get("name"), str) or not 1 <= len(settings["name"].strip()) <= 80:
            raise ValueError("Enter a track name between 1 and 80 characters")
        track = {"id": new_id(), "instrument": instrument["id"], "bus": "electronic",
                 "gain_db": -4, "pan": 0, **settings}
        tracks.append(track)
        return track
    track_id = args["track_id"]
    affected = [track for track in tracks if track["instrument"] == instrument["id"]]
    if track_id is not None:
        track = one(affected, track_id, "track using this instrument")
        replacement = {**instrument, **args["instrument"], "id": new_id()}
        instruments.append(replacement)
        track["instrument"] = replacement["id"]
        return {"instrument": replacement, "track_ids": [track_id]}
    instrument.update(args["instrument"])
    return {"instrument": instrument, "track_ids": [track["id"] for track in affected]}
