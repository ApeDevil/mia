# SPDX-License-Identifier: GPL-3.0-or-later
"""Versioned musical knowledge collections owned by Shared/Knowledge/collections."""
import json
from functools import cache
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from .. import paths

# Knowledge collections are versioned, published source data (like schemas), so they resolve from the
# software checkout rather than from a relocated workspace root.
FOLDER = Path(__file__).resolve().parents[3] / "Shared/Knowledge/collections"
Version = str


class Source(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: Literal["scientific", "documentation", "software", "data"]
    citation: str


class ScaleEntry(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    id: str
    name: str
    steps: tuple[int, ...] = Field(min_length=1, max_length=12)

    @model_validator(mode="after")
    def ascending(self):
        if self.steps[0] != 0 or list(self.steps) != sorted(set(self.steps)) or self.steps[-1] > 11:
            raise ValueError(f"Scale {self.id} must list ascending semitone offsets from 0 to 11")
        return self


class ChordQualityEntry(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    id: str
    name: str
    harte: str
    suffixes: tuple[str, ...]
    steps: tuple[int, ...] = Field(min_length=2, max_length=7)


class KeyProfileEntry(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    id: str
    name: str
    basis: str
    major: tuple[float, ...] = Field(min_length=12, max_length=12)
    minor: tuple[float, ...] = Field(min_length=12, max_length=12)


ENTRY = {"scales": ScaleEntry, "chord-qualities": ChordQualityEntry, "key-profiles": KeyProfileEntry}


class Collection(BaseModel):
    model_config = ConfigDict(extra="forbid")
    schema_version: Literal[1]
    id: str
    version: Version = Field(pattern=r"^\d+\.\d+\.\d+$")
    kind: Literal["scales", "chord-qualities", "key-profiles"]
    title: str
    tradition: str
    assumptions: list[str]
    purpose: str
    license: str
    sources: list[Source] = Field(min_length=1)
    verification: str | None = None
    entries: list[dict]

    @model_validator(mode="after")
    def typed_entries(self):
        model = ENTRY[self.kind]
        parsed = [model.model_validate(item) for item in self.entries]
        if len({item.id for item in parsed}) != len(parsed):
            raise ValueError(f"Duplicate entry identity in knowledge collection {self.id}")
        return self

    def typed(self):
        return [ENTRY[self.kind].model_validate(item) for item in self.entries]


def canonical_digest(value):
    from ..mia_sound import digest
    return digest(value)


@cache
def load(collection_id):
    file = FOLDER / f"{paths.identifier(collection_id)}.json"
    if not file.is_file():
        raise ValueError(f"Unknown knowledge collection: {collection_id}")
    value = json.loads(file.read_text())
    collection = Collection.model_validate(value)
    if collection.id != collection_id:
        raise ValueError(f"Knowledge collection file {file.name} declares {collection.id}")
    return collection, canonical_digest(value)


def reference(collection_id):
    """The dependency identity an analysis records: id, version and content digest."""
    collection, digest = load(collection_id)
    return {"id": collection.id, "version": collection.version, "digest": digest}


def entries(collection_id):
    return {item.id: item for item in load(collection_id)[0].typed()}


def collections():
    result = []
    for file in sorted(FOLDER.glob("*.json")):
        collection, digest = load(file.stem)
        result.append({**collection.model_dump(exclude={"entries", "schema_version"}),
                       "digest": digest, "entries": [item["id"] for item in collection.entries]})
    return {"collections": result}
