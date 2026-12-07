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
# What kind of statement an entry makes (Mia 0.11). A convention or heuristic is reported as "differs from
# convention X of tradition Y", never as an error; only mathematical claims are true by construction.
ClaimKind = Literal["mathematical", "terminology", "convention", "historical-theory", "stylistic-heuristic", "preference"]
Claims = tuple[ClaimKind, ...] | None


class Source(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: Literal["scientific", "documentation", "software", "data"]
    citation: str


class ScaleEntry(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    claims: Claims = None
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
    claims: Claims = None
    id: str
    name: str
    harte: str
    suffixes: tuple[str, ...]
    steps: tuple[int, ...] = Field(min_length=2, max_length=7)


class KeyProfileEntry(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    claims: Claims = None
    id: str
    name: str
    basis: str
    major: tuple[float, ...] = Field(min_length=12, max_length=12)
    minor: tuple[float, ...] = Field(min_length=12, max_length=12)


class IntervalEntry(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    claims: Claims = None
    id: str
    name: str
    semitones: int = Field(ge=0, le=24)
    number: int = Field(ge=1, le=15, description="Generic interval size (unison 1, second 2, ...)")
    quality: Literal["perfect", "major", "minor", "augmented", "diminished"]
    consonance: Literal["perfect-consonance", "imperfect-consonance", "dissonance", "contextual"]


class FunctionEntry(BaseModel):
    """A Roman-numeral reading: a chord quality on a root a number of semitones above the tonic of a mode."""
    model_config = ConfigDict(extra="forbid", frozen=True)
    claims: Claims = None
    id: str
    numeral: str
    mode: Literal["major", "minor"]
    root: int = Field(ge=0, le=11, description="Root in semitones above the tonic")
    quality: str = Field(description="Entry id in the chord-qualities collection")
    function: Literal["tonic", "predominant", "dominant"]
    kind: Literal["diatonic", "secondary", "mixture", "chromatic"] = "diatonic"
    target: str | None = Field(default=None, description="Numeral a secondary function points to")


class CadenceEntry(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    claims: Claims = None
    id: str
    name: str
    penultimate: tuple[str, ...] = Field(description="Functions or numerals before the arrival ('*' any)")
    final: tuple[str, ...]
    final_bass_degree: int | None = Field(default=None, ge=0, le=11, description="Required bass in semitones above tonic")
    description: str


class PreferenceEntry(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    claims: Claims = None
    id: str
    source: str = Field(description="Function of the first chord")
    target: str = Field(description="Function of the following chord")
    cost: float = Field(ge=0, le=10, description="Added ranking cost; lower is more usual in the tradition")


class VoiceLeadingEntry(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    claims: Claims = None
    id: str
    name: str
    check: Literal["parallel", "hidden", "crossing", "overlap", "spacing", "leap", "unresolved-leading-tone"]
    intervals: tuple[int, ...] = Field(default=(), description="Interval classes (semitones mod 12) the check concerns")
    limit: int | None = Field(default=None, description="Semitone limit for spacing and leap checks")
    description: str


class InstrumentRangeEntry(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    claims: Claims = None
    id: str
    name: str
    practical: tuple[int, int] = Field(description="Comfortable sounding range as MIDI keys")
    extreme: tuple[int, int] = Field(description="Sounding range at the instrument's limits as MIDI keys")
    roles: tuple[str, ...] = ()

    @model_validator(mode="after")
    def nested(self):
        if not (self.extreme[0] <= self.practical[0] <= self.practical[1] <= self.extreme[1]):
            raise ValueError(f"Range {self.id}: the practical range must lie inside the extreme range")
        return self


ENTRY = {"scales": ScaleEntry, "chord-qualities": ChordQualityEntry, "key-profiles": KeyProfileEntry,
         "intervals": IntervalEntry, "harmonic-functions": FunctionEntry, "cadence-patterns": CadenceEntry,
         "progression-preferences": PreferenceEntry, "voice-leading-conventions": VoiceLeadingEntry,
         "instrument-ranges": InstrumentRangeEntry}


class Collection(BaseModel):
    model_config = ConfigDict(extra="forbid")
    schema_version: Literal[1]
    id: str
    version: Version = Field(pattern=r"^\d+\.\d+\.\d+$")
    kind: Literal["scales", "chord-qualities", "key-profiles", "intervals", "harmonic-functions", "cadence-patterns",
                  "progression-preferences", "voice-leading-conventions", "instrument-ranges"]
    title: str
    tradition: str
    assumptions: list[str]
    purpose: str
    license: str
    sources: list[Source] = Field(min_length=1)
    verification: str | None = None
    claims: tuple[ClaimKind, ...] | None = Field(default=None, description="Claim kinds of every entry unless an entry states its own")
    depends_on: tuple[str, ...] | None = Field(default=None, description="Collections whose entry ids this one references")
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
    if collection.kind == "harmonic-functions":
        qualities = set().union(*(entries(other) for other in collection.depends_on or ()))
        unknown = sorted({item.quality for item in collection.typed()} - qualities)
        if unknown:
            raise ValueError(f"{collection.id} names chord qualities its dependencies do not define: {unknown}")
    return collection, canonical_digest(value)


def reference(collection_id):
    """The dependency identity an analysis records: id, version and content digest."""
    collection, digest = load(collection_id)
    return {"id": collection.id, "version": collection.version, "digest": digest}


def entries(collection_id):
    return {item.id: item for item in load(collection_id)[0].typed()}


def scales(collection_id="western-tonal-scales"):
    """Scale membership as semitone steps above the tonic, for degree mapping in clients such as the musical
    keyboard (#37). Read-only: the collection stays the single owner of the definitions."""
    collection, digest = load(collection_id)
    if collection.kind != "scales":
        raise ValueError(f"{collection_id} is not a scale collection")
    return {"collection": collection.id, "version": collection.version, "digest": digest,
            "scales": [{"id": item.id, "name": item.name, "steps": list(item.steps)} for item in collection.typed()]}


def collections():
    result = []
    for file in sorted(FOLDER.glob("*.json")):
        collection, digest = load(file.stem)
        hidden = {"entries", "schema_version"} | {k for k in ("claims", "depends_on") if getattr(collection, k) is None}
        result.append({**collection.model_dump(mode="json", exclude=hidden),
                       "digest": digest, "entries": [item["id"] for item in collection.entries]})
    return {"collections": result}
