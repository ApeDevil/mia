# SPDX-License-Identifier: GPL-3.0-or-later
"""Project presentation: authored visual organization that travels with a project but is not music.

The file Presentation/presentation.json beside Composition holds, for example, a user's organizational
Track colours keyed by stable Track identity. It is deliberately outside the score: writing it never
changes the composition digest, never adds a composition journal entry, and is never read by rendering,
analysis or production dependencies. It has its own small revision counter for optimistic concurrency.
References to Tracks that no longer exist are kept and reported as unresolved, never retargeted.
"""
import json
import os
import tempfile
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, StrictInt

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


class PresentationArguments(_Strict):
    project_id: str = Field(min_length=1, max_length=128)


class PresentationEditArguments(_Strict):
    project_id: str = Field(min_length=1, max_length=128)
    revision: StrictInt = Field(ge=0, description="The presentation revision this edit was based on.")
    tracks: dict[str, TrackPresentation] = Field(max_length=128,
                                                 description="Track id to presentation; a null colour clears it.")


class PresentationState(_Strict):
    project_id: str
    schema_: str = Field(alias="schema")
    revision: StrictInt
    palette: list[str]
    tracks: dict[str, TrackPresentation]
    unresolved: list[str] = Field(description="Stored Track ids absent from the current score; kept, not retargeted.")
    protected: bool


def _file(project_id):
    return paths.project_dir(project_id) / "Presentation" / "presentation.json"


def _track_ids(project_id):
    project = read_project(paths.locate(project_id).read_bytes())
    ids = [t.id for t in project.tracks]
    for name in ("vocal_tracks", "audio_tracks"):
        ids += [t.id for t in getattr(project, name, None) or []]
    return project.id, set(ids)


def _load(project_id):
    file = _file(project_id)
    if not file.exists():
        return {"schema": SCHEMA, "revision": 0, "tracks": {}}
    data = json.loads(file.read_text())
    if data.get("schema") != SCHEMA:
        raise ValueError(f"Unsupported presentation schema {data.get('schema')!r}")
    return data


def _state(project_id, data, identity, ids):
    tracks = {key: TrackPresentation.model_validate(value).model_dump() for key, value in data["tracks"].items()}
    return {"project_id": identity, "schema": SCHEMA, "revision": data["revision"], "palette": list(TRACK_COLORS),
            "tracks": tracks, "unresolved": sorted(key for key in tracks if key not in ids),
            "protected": identity in PROTECTED}


def presentation_inspect(project_id):
    identity, ids = _track_ids(project_id)
    return _state(project_id, _load(project_id), identity, ids)


def presentation_edit(project_id, revision, tracks):
    identity, ids = _track_ids(project_id)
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
    data = {"schema": SCHEMA, "revision": data["revision"] + 1, "tracks": dict(sorted(stored.items()))}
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
    return _state(project_id, data, identity, ids)
