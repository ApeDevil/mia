# SPDX-License-Identifier: GPL-3.0-or-later
"""Project presentation: authored visual organization that travels with a project but is not music.

The file Presentation/presentation.json beside Composition holds, for example, a user's organizational
Track colours keyed by stable Track identity, and Clip groups (material selected and moved together) keyed
by stable material identity. It is deliberately outside the score: writing it never changes the composition
digest, never adds a composition journal entry, and is never read by rendering, analysis or production
dependencies. It has its own small revision counter for optimistic concurrency.
References to Tracks or material that no longer exist are kept and reported as unresolved, never retargeted.
"""
import json
import os
import tempfile
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictInt, StringConstraints

from . import paths
from .composition_ops import read_project

SCHEMA = "mia.presentation/1"
# Organizational colours are named swatches resolved by the active theme (tokens.css --tag-*), so a
# project never stores raw colour values and stays readable in every appearance.
TRACK_COLORS = ("red", "orange", "yellow", "lime", "cyan", "blue", "purple", "pink", "grey")
TrackColor = Literal["red", "orange", "yellow", "lime", "cyan", "blue", "purple", "pink", "grey"]
PROTECTED = {"MP-001", "MP-002"}


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class TrackPresentation(_Strict):
    color: TrackColor | None = None


MemberRef = Annotated[str, StringConstraints(pattern=r"^(clip|audio|phrase):[^\s]{1,128}$")]
GroupId = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{1,64}$")]


class ClipGroup(_Strict):
    members: list[MemberRef] = Field(min_length=2, max_length=256,
                                     description="Material that is selected and moved together, as kind:id.")


class PresentationArguments(_Strict):
    project_id: str = Field(min_length=1, max_length=128)


class PresentationEditArguments(_Strict):
    project_id: str = Field(min_length=1, max_length=128)
    revision: StrictInt = Field(ge=0, description="The presentation revision this edit was based on.")
    tracks: dict[str, TrackPresentation] = Field(default_factory=dict, max_length=128,
                                                 description="Track id to presentation; a null colour clears it.")
    groups: dict[GroupId, ClipGroup | None] = Field(default_factory=dict, max_length=64, description=(
        "Group id to its members; null ungroups. A member joining a group leaves its earlier group, "
        "and a group left with fewer than two members is dissolved."))


class PresentationState(_Strict):
    project_id: str
    schema_: str = Field(alias="schema")
    revision: StrictInt
    palette: list[str]
    tracks: dict[str, TrackPresentation]
    unresolved: list[str] = Field(description="Stored Track ids absent from the current score; kept, not retargeted.")
    groups: dict[str, ClipGroup] = Field(default_factory=dict)
    unresolved_members: list[str] = Field(default_factory=list,
                                          description="Stored group members absent from the current score; kept, not retargeted.")
    protected: bool


def _file(project_id):
    return paths.project_dir(project_id) / "Presentation" / "presentation.json"


def _identities(project_id):
    project = read_project(paths.locate(project_id).read_bytes())
    ids = [t.id for t in project.tracks]
    for name in ("vocal_tracks", "audio_tracks"):
        ids += [t.id for t in getattr(project, name, None) or []]
    material = {f"clip:{c.id}" for c in getattr(project, "clips", None) or []}
    material |= {f"audio:{c.id}" for c in getattr(project, "audio_clips", None) or []}
    material |= {f"phrase:{p.id}" for t in getattr(project, "vocal_tracks", None) or [] for p in t.phrases}
    return project.id, set(ids), material


def _load(project_id):
    file = _file(project_id)
    if not file.exists():
        return {"schema": SCHEMA, "revision": 0, "tracks": {}}
    data = json.loads(file.read_text())
    if data.get("schema") != SCHEMA:
        raise ValueError(f"Unsupported presentation schema {data.get('schema')!r}")
    return data


def _state(project_id, data, identity, ids, material):
    tracks = {key: TrackPresentation.model_validate(value).model_dump() for key, value in data["tracks"].items()}
    groups = {key: ClipGroup.model_validate(value).model_dump() for key, value in data.get("groups", {}).items()}
    members = {member for group in groups.values() for member in group["members"]}
    return {"project_id": identity, "schema": SCHEMA, "revision": data["revision"], "palette": list(TRACK_COLORS),
            "tracks": tracks, "unresolved": sorted(key for key in tracks if key not in ids),
            "groups": groups, "unresolved_members": sorted(members - material),
            "protected": identity in PROTECTED}


def presentation_inspect(project_id):
    identity, ids, material = _identities(project_id)
    return _state(project_id, _load(project_id), identity, ids, material)


def _regroup(stored, groups, material):
    unknown = sorted({m for group in groups.values() if group for m in ClipGroup.model_validate(group).members} - material)
    if unknown:
        raise ValueError("Unknown material: " + ", ".join(unknown))
    result = {key: list(value["members"]) for key, value in stored.items()}
    for key, group in groups.items():
        result.pop(key, None)
        if group is None:
            continue
        members = list(dict.fromkeys(ClipGroup.model_validate(group).members))
        for other in result.values():
            other[:] = [m for m in other if m not in members]
        result[key] = members
    return {key: {"members": members} for key, members in sorted(result.items()) if len(members) >= 2}


def presentation_edit(project_id, revision, tracks=None, groups=None):
    tracks, groups = tracks or {}, groups or {}
    identity, ids, material = _identities(project_id)
    if identity in PROTECTED:
        raise ValueError("This reference project is protected; its presentation is read-only")
    data = _load(project_id)
    if revision != data["revision"]:
        raise ValueError(f"Presentation changed (revision {data['revision']}, edit based on {revision}); reload and retry")
    unknown = sorted(set(tracks) - ids)
    if unknown:
        raise ValueError("Unknown Track: " + ", ".join(unknown))
    stored = dict(data["tracks"])
    for track_id, value in tracks.items():
        value = TrackPresentation.model_validate(value)
        if value.color is None:
            stored.pop(track_id, None)
        else:
            stored[track_id] = value.model_dump()
    grouped = _regroup(data.get("groups", {}), groups, material)
    data = {"schema": SCHEMA, "revision": data["revision"] + 1, "tracks": dict(sorted(stored.items()))}
    if grouped:
        data["groups"] = grouped
    file = _file(project_id)
    file.parent.mkdir(exist_ok=True)
    handle, temporary = tempfile.mkstemp(dir=file.parent, prefix=".presentation-", suffix=".json")
    try:
        with os.fdopen(handle, "w") as stream:
            stream.write(json.dumps(data, indent=2) + "\n")
        os.replace(temporary, file)
    except BaseException:
        if os.path.exists(temporary):
            os.unlink(temporary)
        raise
    return _state(project_id, data, identity, ids, material)
