# SPDX-License-Identifier: GPL-3.0-or-later
"""Authored musical annotations and Track context in composition schema v2.

Both are additive v2 fields that are omitted when empty, so existing manifests, their bytes and
their history anchors are unchanged. Annotations are authored assertions about existing material:
they cite occurrences, Pattern Events, spans or sections and never contain a second copy of notes.
A reference that no longer resolves is kept as written and reported as unresolved; Mia never
retargets it. Track context records musical roles and pitchedness separately; neither is inferred
from instrument or Track names.
"""
from typing import Annotated, Literal, Union

from pydantic import Field, StringConstraints, model_validator

from .model import Strict

EntityId = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$")]
Sha256 = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]
Text = Annotated[str, StringConstraints(min_length=1, max_length=500)]
Beat = Annotated[float, Field(ge=0, strict=True)]

ROLES = ("melody", "bass", "harmony", "percussion", "rhythm", "pad", "texture", "countermelody",
         "accompaniment", "lead", "effect", "other")
PITCHEDNESS = ("pitched", "unpitched", "mixed", "unknown")


class TrackContextEntry(Strict):
    track: EntityId
    roles: list[Literal[ROLES]] = Field(default_factory=list, max_length=6)
    pitchedness: Literal[PITCHEDNESS] = "unknown"
    note: Text | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def distinct(self):
        if len(set(self.roles)) != len(self.roles):
            raise ValueError("Track roles must be distinct")
        return self


class PatternEventRef(Strict):
    kind: Literal["pattern-event"]
    clip: EntityId
    event: EntityId


class VocalNoteRef(Strict):
    kind: Literal["vocal-note"]
    phrase: EntityId
    note: EntityId


class AudioClipRef(Strict):
    kind: Literal["audio-clip"]
    clip: EntityId


OccurrenceRef = Annotated[Union[PatternEventRef, VocalNoteRef, AudioClipRef], Field(discriminator="kind")]


class OccurrenceTarget(Strict):
    """Placed material. `fingerprint` is the digest of the cited material when it was asserted."""
    type: Literal["occurrences"]
    occurrences: list[OccurrenceRef] = Field(min_length=1, max_length=256)
    fingerprint: Sha256 | None = None


class PatternTarget(Strict):
    """Material of one immutable Pattern revision, wherever it is placed."""
    type: Literal["pattern"]
    pattern: EntityId
    pattern_revision: int = Field(ge=1, strict=True)
    events: list[EntityId] = Field(default_factory=list, max_length=256)


class SpanTarget(Strict):
    type: Literal["span"]
    start: Beat
    end: Beat
    tracks: list[EntityId] = Field(default_factory=list, max_length=64)

    @model_validator(mode="after")
    def ordered(self):
        if self.end <= self.start:
            raise ValueError("An annotation span must end after it starts")
        return self


class SectionTarget(Strict):
    type: Literal["section"]
    section: EntityId


Target = Annotated[Union[OccurrenceTarget, PatternTarget, SpanTarget, SectionTarget], Field(discriminator="type")]


class LegacySource(Strict):
    field: Literal["key", "harmony"]
    index: int | None = Field(default=None, ge=0, strict=True)
    text: str = Field(max_length=200)


class Provenance(Strict):
    """How the assertion came to exist. A confirmed interpretation keeps the Observation it came from.

    `human` and `accepted-observation` are a person's own assertion or acceptance; `agent` is an assertion an
    agent recorded, which is never a human decision. `proposal` (0.11) labels material an applied Proposal wrote, such
    as the chords of a harmonization; it cites that Proposal and can only be written by the Proposal's own batch. The
    source is stated by the caller and is not authenticated.
    """
    source: Literal["human", "legacy-migration", "accepted-observation", "agent", "proposal"]
    agent: Annotated[str, StringConstraints(min_length=1, max_length=80)] | None = Field(
        default=None, exclude_if=lambda value: value is None, description="Name of the agent that recorded an agent assertion")
    observation: Sha256 | None = Field(default=None, exclude_if=lambda value: value is None)
    proposal: Sha256 | None = Field(default=None, exclude_if=lambda value: value is None,
                                    description="The applied Proposal whose material the annotation labels")
    legacy: LegacySource | None = Field(default=None, exclude_if=lambda value: value is None)
    revision: Sha256 | None = Field(default=None, exclude_if=lambda value: value is None,
                                    description="Composition revision the assertion was made against")
    note: Text | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def evidence(self):
        if self.source == "accepted-observation" and self.observation is None:
            raise ValueError("An accepted observation must cite its Observation")
        if self.source == "legacy-migration" and self.legacy is None:
            raise ValueError("A migrated annotation must cite its legacy text")
        if (self.source == "agent") != (self.agent is not None):
            raise ValueError("An agent assertion names its agent, and only an agent assertion does")
        if (self.source == "proposal") != (self.proposal is not None):
            raise ValueError("A Proposal annotation cites its Proposal, and only a Proposal annotation does")
        return self


class KeyValue(Strict):
    tonic: Annotated[str, StringConstraints(pattern=r"^[A-G](bb|b|##|#)?$")]
    mode: Literal["major", "minor", "dorian", "phrygian", "lydian", "mixolydian", "locrian"]


class ChordValue(Strict):
    symbol: Annotated[str, StringConstraints(min_length=1, max_length=40)]


class LabelValue(Strict):
    label: Annotated[str, StringConstraints(min_length=1, max_length=120)]


class CommentValue(Strict):
    text: Text


KINDS = {"key": KeyValue, "chord": ChordValue, "motif": LabelValue, "phrase": LabelValue, "cadence": LabelValue,
         "form": LabelValue, "comment": CommentValue}


class Annotation(Strict):
    id: EntityId
    kind: Literal[tuple(KINDS)]
    target: Target
    value: dict
    provenance: Provenance

    @model_validator(mode="after")
    def typed_value(self):
        self.value = KINDS[self.kind].model_validate(self.value).model_dump()
        if self.kind == "chord":
            from .music_theory.chords import parse_chord
            parsed, reason = parse_chord(self.value["symbol"])
            if parsed is None:
                raise ValueError(f"Chord annotation needs a parseable symbol ({reason}); keep other text as a comment")
        return self
