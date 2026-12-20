# SPDX-License-Identifier: GPL-3.0-or-later
"""Graph kits: one native-speed sampler Instrument whose trigger keys play several immutable graph samples."""
import errno
import hashlib
import json
import os
from pathlib import Path
import tempfile

from . import paths
from .identity import digest

KIT_LIMITS = {"members": 16}
NATIVE = {"mode": "native"}


def kit_definition(members):
    """One native-speed region per key, each playing its member's immutable graph sample in place."""
    return "".join(f"<region> key={member['key']} pitch_keytrack=0 sample=../../GraphSamples/{member['asset']}/sound.wav\n"
                   for member in members)


def kit_members(members):
    if not isinstance(members, list) or not 1 <= len(members) <= KIT_LIMITS["members"]:
        raise ValueError(f"A kit plays 1 to {KIT_LIMITS['members']} sounds")
    keys = [member.get("key") if isinstance(member, dict) else None for member in members]
    if any(type(key) is not int or not 0 <= key <= 127 for key in keys) or len(set(keys)) != len(keys):
        raise ValueError("Give every kit sound its own trigger key from 0 to 127")
    return sorted(members, key=lambda member: member["key"])


def materialize_kit(project, members):
    """The immutable kit bundle at project:Assets/GraphKits/<kit-id>/: its SFZ and the record naming each member's
    key, graph sample and sample checksum. Identical members give the same bundle."""
    records = {record["id"]: record for record in _bundle_records(project, members)}
    record = {"category": "sample-kit", "origin_kind": "graph-kit", "sample_pitch": NATIVE,
              "members": [{"key": member["key"], "asset": member["asset"], "sha256": records[member["asset"]]["sha256"]}
                          for member in members]}
    kit_id = "graph-kit-" + digest(record)
    definition = kit_definition(members).encode()
    from .graph_instruments import sync_directory
    from .mia_sound import atomic_json
    folder = paths.resolve(paths.graph_kit_reference(kit_id, "asset.json"), project).parent
    if not folder.exists():
        folder.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=folder.parent, prefix=".pending-") as scratch:
            stage = Path(scratch)
            with (stage / "kit.sfz").open("wb") as stream:
                stream.write(definition)
                stream.flush()
                os.fsync(stream.fileno())
            atomic_json(stage / "asset.json", {**record, "id": kit_id, "path": paths.graph_kit_reference(kit_id, "kit.sfz"),
                                               "sha256": _sha(stage / "kit.sfz")})
            sync_directory(stage)
            try:
                os.rename(stage, folder)
            except OSError as error:
                if error.errno not in {errno.EEXIST, errno.ENOTEMPTY}:
                    raise
            sync_directory(folder.parent)
    return {"engine": "sfizz", "path": paths.graph_kit_reference(kit_id, "kit.sfz"),
            "assets": sorted({member["asset"] for member in members}), "sample_pitch": NATIVE}


def _bundle_records(project, members):
    for member in members:
        file = paths.resolve(paths.graph_sample_reference(member["asset"], "asset.json"), project)
        yield json.loads(file.read_text())


def kit_dependencies(project, instrument, definition):
    """The checked files of a kit Instrument: its bundle record, SFZ and members, which must be exactly the
    Instrument's assets at native speed."""
    kit_id = definition.parent.name
    record_ref = paths.graph_kit_reference(kit_id, "asset.json")
    try:
        record = json.loads(paths.resolve(record_ref, project).read_text())
    except FileNotFoundError as error:
        raise ValueError(f"Missing kit bundle for {kit_id}; restore its retained bundle") from error
    identity = {key: value for key, value in record.items() if key not in {"id", "path", "sha256"}}
    members = record.get("members") or []
    if (record.get("id") != kit_id or record.get("origin_kind") != "graph-kit" or digest(identity) != kit_id.removeprefix("graph-kit-")
            or record.get("path") != instrument.path or record.get("sample_pitch") != NATIVE):
        raise ValueError(f"Kit registration differs for {kit_id}")
    if instrument.sample_pitch is None or instrument.sample_pitch.model_dump() != NATIVE:
        raise ValueError(f"Kit {kit_id} plays its sounds at native speed")
    if definition.read_bytes() != kit_definition(kit_members(members)).encode() or _sha(definition) != record.get("sha256"):
        raise ValueError(f"Kit mapping differs for {kit_id}")
    if sorted({member["asset"] for member in members}) != sorted(instrument.assets):
        raise ValueError(f"Kit {kit_id} and the Instrument's assets differ")
    return {record_ref: _sha(paths.resolve(record_ref, project))}


def is_kit(instrument):
    return instrument.engine == "sfizz" and instrument.path.startswith("project:Assets/GraphKits/")


def _sha(file):
    return hashlib.sha256(Path(file).read_bytes()).hexdigest()
