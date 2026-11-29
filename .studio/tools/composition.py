# SPDX-License-Identifier: GPL-3.0-or-later
"""Versioned musical definitions, placements and pure execution projection."""
from collections import defaultdict
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import Field, StringConstraints, model_validator

from .model import Note, Project, Strict, TrackContext

EntityId = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$")]
Beat = Annotated[float, Field(ge=0, strict=True)]
Span = Annotated[float, Field(gt=0, strict=True)]
Revision = Annotated[int, Field(ge=1, strict=True)]


def beat(value):
    """Calculate authored beat arithmetic without adding binary float drift."""
    return Decimal(str(value))


class Event(Strict):
    id: EntityId
    kind: Literal["note", "trigger"]
    beat: Beat
    duration: Span
    key: int = Field(strict=True, ge=0, le=127)
    velocity: int = Field(strict=True, ge=1, le=127)


class Pattern(Strict):
    id: EntityId
    revision: Revision = 1
    name: str | None = Field(default=None, min_length=1, max_length=100)
    duration: Span
    events: list[Event] = Field(default_factory=list)
    description: str | None = Field(default=None, max_length=1000)

    @model_validator(mode="after")
    def event_extent(self):
        unique([event.id for event in self.events], "event")
        if any(beat(event.beat) + beat(event.duration) > beat(self.duration) for event in self.events):
            raise ValueError("Event exceeds pattern duration")
        return self


class Clip(Strict):
    id: EntityId
    pattern: EntityId
    pattern_revision: Revision
    track: EntityId
    start: Beat
    source_start: Beat = 0
    duration: Span


def unique(values, label):
    if len(set(values)) != len(values):
        raise ValueError(f"Duplicate {label} identity")


def project_events(patterns, clips, tracks, duration, instruments=()):
    """Return read-only per-track occurrences without quantizing authored beats."""
    by_revision = {(p.id, p.revision): p for p in patterns}
    unique([(p.id, p.revision) for p in patterns], "pattern revision")
    unique([c.id for c in clips], "clip")
    owners = {}
    for pattern in patterns:
        for event in pattern.events:
            owner = owners.setdefault(event.id, pattern.id)
            if owner != pattern.id:
                raise ValueError("Duplicate event identity across patterns")
    by_track = {track.id: track for track in tracks}
    by_instrument = {instrument.id: instrument for instrument in instruments}
    occurrences = {track.id: [] for track in tracks}
    for clip in clips:
        if clip.track not in by_track:
            raise ValueError(f"Clip {clip.id} references unknown track")
        pattern = by_revision.get((clip.pattern, clip.pattern_revision))
        if pattern is None:
            raise ValueError(f"Clip {clip.id} references unknown pattern revision")
        offset, length, start = map(beat, (clip.source_start, clip.duration, clip.start))
        if offset + length > beat(pattern.duration):
            raise ValueError(f"Clip {clip.id} exceeds pattern source window")
        if start + length > beat(duration):
            raise ValueError(f"Clip {clip.id} exceeds arrangement extent")
        instrument = by_instrument.get(by_track[clip.track].instrument)
        mapping = instrument.sample_pitch if instrument else None
        for event in pattern.events:
            onset, gate = beat(event.beat), beat(event.duration)
            if onset >= offset + length or onset + gate <= offset:
                continue
            if onset < offset or onset + gate > offset + length:
                raise ValueError(f"Clip {clip.id} trims sustained event {event.id}")
            if mapping and ((mapping.mode == "native") != (event.kind == "trigger")):
                raise ValueError(f"Clip {clip.id} has an incompatible sampler pitch mode")
            note = Note(beat=float(start+onset-offset), duration=event.duration, pitch=event.key, velocity=event.velocity)
            occurrences[clip.track].append((clip.id, event.id, event.kind, note))
    for track, notes in occurrences.items():
        notes.sort(key=lambda item: item[3].beat)  # Stable placement and event list order on ties.
        ends = defaultdict(lambda: Decimal(-1))
        for _, _, _, note in notes:
            if beat(note.beat) < ends[note.pitch]:
                raise ValueError(f"Overlapping equal-key events on track {track}, key {note.pitch}")
            ends[note.pitch] = beat(note.beat) + beat(note.duration)
    return occurrences
