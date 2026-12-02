# SPDX-License-Identifier: GPL-3.0-or-later
"""Project-owned source-frame markers and reusable slice definitions."""
import fcntl
import json
from uuid import uuid4

from pydantic import Field

from . import paths
from .audio_assets import owned_project, verified
from .audio_recipes import interval, materialize_audio
from .mia_sound import atomic_json, digest
from .model import Strict


class Marker(Strict):
    id: str
    frame: int = Field(strict=True, ge=0)
    name: str = Field(max_length=120)


class Slice(Strict):
    id: str
    name: str = Field(min_length=1, max_length=120)
    start: int = Field(strict=True, ge=0)
    end: int = Field(strict=True, gt=0)
    predecessor: str | None = None


class Segments(Strict):
    asset: str
    sha256: str
    markers: list[Marker] = Field(default_factory=list, max_length=128)
    slices: list[Slice] = Field(default_factory=list, max_length=128)
    confirmed_tempo: float | None = Field(default=None, ge=20, le=400)


def source(project_id, asset_id, expected, *, editable=False):
    if not isinstance(expected, str) or len(expected) != 64:
        raise ValueError("Provide the exact source SHA-256")
    project = owned_project(project_id, editable=editable)
    record, _ = verified(project, asset_id, expected, permission="use")
    file = paths.resolve(f"project:Assets/Audio/Segments/{record['id']}.json", project)
    return project, record, file


def read(file, record):
    if file.exists():
        state = Segments.model_validate_json(file.read_bytes())
        if state.asset != record["id"] or state.sha256 != record["sha256"]:
            raise ValueError("Marker and slice source identity differs from the registered asset")
    else:
        state = Segments(asset=record["id"], sha256=record["sha256"])
    data = state.model_dump()
    return {**data, "revision": digest(data)}


def audio_segments(project_id, asset_id, expected):
    _, record, file = source(project_id, asset_id, expected)
    return read(file, record)


def audio_segments_edit(project_id, asset_id, expected, revision, action, changes):
    project, record, file = source(project_id, asset_id, expected, editable=True)
    spec = paths.locate(project.id)
    with (spec.parent / ".mia-edit.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        data = read(file, record)
        if data.pop("revision") != revision:
            raise ValueError("Markers or slices changed; reload the source before editing")
        markers, slices = data["markers"], data["slices"]
        if action == "marker_add":
            marker = Marker(id=uuid4().hex, frame=changes["frame"], name=changes.get("name", ""))
            markers.append(marker.model_dump())
        elif action in {"marker_edit", "marker_remove"}:
            marker = next((item for item in markers if item["id"] == changes["id"]), None)
            if marker is None:
                raise ValueError("Unknown marker")
            if action == "marker_remove":
                markers.remove(marker)
            else:
                marker.update(frame=changes["frame"], name=changes.get("name", marker["name"]))
        elif action == "slice_save":
            region = Slice(id=uuid4().hex, **changes)
            if region.predecessor and all(row["id"] != region.predecessor for row in slices):
                raise ValueError("Unknown parent slice")
            interval(region.start, region.end, record["frames"])
            slices.append(region.model_dump())
        elif action == "confirm_tempo":
            data["confirmed_tempo"] = changes["tempo"]
        else:
            raise ValueError("Unknown marker or slice operation")
        state = Segments.model_validate(data)
        if any(marker.frame > record["frames"] for marker in state.markers):
            raise ValueError("Marker exceeds the source frame count")
        data = state.model_dump()
        file.parent.mkdir(parents=True, exist_ok=True)
        atomic_json(file, data, replace=True)
        return {**data, "revision": digest(data)}


def audio_slice_sample(project_id, asset_id, expected, slice_id, name=None):
    state = audio_segments(project_id, asset_id, expected)
    region = next((item for item in state["slices"] if item["id"] == slice_id), None)
    if region is None:
        raise ValueError("Unknown retained slice")
    return materialize_audio(project_id, asset_id, expected,
                             {"start": region["start"], "end": region["end"]},
                             name if name is not None else region["name"])
