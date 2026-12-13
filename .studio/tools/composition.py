# SPDX-License-Identifier: GPL-3.0-or-later
"""Versioned musical definitions, placements and pure execution projection."""
from collections import defaultdict
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import Field, StringConstraints, model_validator

from .annotation_model import Annotation, TrackContextEntry
from .audio_tracks import AudioClip, AudioExecutionTrack, AudioTrack, beat_frame
from .model import Note, Project, Strict, Track, TrackContext
from .musical_time import MeterText, MusicalTime, validate_against_project
from .performance import NEUTRAL, SELECTED, Performance, validate_performances
from .vocal import PerformedPhrase, VocalEnsemble, VocalLyrics, VocalTrack, Voice, resolve_phrase, validate_request
from .production import Production
from .timemap import synthesis_tempo

EntityId = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$")]
Beat = Annotated[float, Field(ge=0, strict=True)]
Span = Annotated[float, Field(gt=0, strict=True)]
Revision = Annotated[int, Field(ge=1, strict=True)]

# Material placed past the end: the arrangement grows only by an explicit Section (0.14 refusal wording).
EXTEND = "append a Section (section_append) to extend the arrangement, or place it earlier"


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
    """Return read-only per-track occurrences without quantizing authored beats.

    Overlapping equal-key events are rejected unless the Track's Instrument realizes them through
    execution lanes (capability-gated; see capabilities.LANE_ENGINES). Without instruments every
    overlap is rejected, as before 0.9."""
    from .capabilities import OVERLAP_ENGINES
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
            raise ValueError(f"Clip {clip.id} would end at beat {float(start + length):g}, after the end of the "
                             f"arrangement at beat {float(beat(duration)):g}: {EXTEND}")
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
        instrument = by_instrument.get(by_track[track].instrument)
        if instrument is not None and instrument.engine in OVERLAP_ENGINES:
            continue
        ends = defaultdict(lambda: Decimal(-1))
        for _, _, _, note in notes:
            if beat(note.beat) < ends[note.pitch]:
                raise ValueError(f"Overlapping equal-key events on track {track}, key {note.pitch}")
            ends[note.pitch] = beat(note.beat) + beat(note.duration)
    return occurrences


Sha = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]


class TakeSelection(Strict):
    """Which retained take realizes one phrase for one effective synthesis intent (Mia 0.10).

    The intent is computed by Mia from the phrase, its Voice and the selected Performance's realized sung
    expression; Performances that sing the phrase identically share the selection. The neutral (authored)
    intent is never listed here: it stays the phrase's own `retained_take`, so one intent has one authority."""
    phrase: EntityId
    intent: Sha
    take: Sha


class Journal(Strict):
    undo: list[Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]] = Field(default_factory=list, max_length=32)
    redo: list[Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]] = Field(default_factory=list, max_length=32)
    recent: list[str] = Field(default_factory=list, max_length=32)
    anchor: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")


class TimedProject(Project):
    """Engine input of a composition that authors musical time (never an on-disk v1 manifest)."""
    meter: MeterText = "4/4"
    time: MusicalTime | None = Field(default=None, exclude_if=lambda value: value is None)


class ProjectV2(Project):
    schema_version: Literal[2]
    # Musical time (0.12): the header meter may be any meter; the optional Tempo and Meter Maps are omitted when absent.
    meter: MeterText = "4/4"
    time: MusicalTime | None = Field(default=None, exclude_if=lambda value: value is None)
    tracks: list[TrackContext]
    patterns: list[Pattern] = Field(default_factory=list)
    clips: list[Clip] = Field(default_factory=list)
    journal: Journal = Field(default_factory=Journal)
    voices: list[Voice] = Field(default_factory=list, max_length=32)
    vocal_tracks: list[VocalTrack] = Field(default_factory=list, max_length=32)
    vocal_lyrics: list[VocalLyrics] = Field(default_factory=list, max_length=128, exclude_if=lambda value: not value)
    vocal_ensembles: list[VocalEnsemble] = Field(default_factory=list, max_length=32, exclude_if=lambda value: not value)

    audio_tracks: list[AudioTrack] = Field(default_factory=list, max_length=32, exclude_if=lambda value: not value)
    audio_clips: list[AudioClip] = Field(default_factory=list, max_length=512, exclude_if=lambda value: not value)
    # Additive Musical Intelligence context (0.7): authored assertions, never engine input.
    track_context: list[TrackContextEntry] = Field(default_factory=list, max_length=128, exclude_if=lambda value: not value)
    annotations: list[Annotation] = Field(default_factory=list, max_length=2048, exclude_if=lambda value: not value)
    # Additive Performance layer (0.9): authored interpretations, omitted when empty.
    performances: list[Performance] = Field(default_factory=list, max_length=64, exclude_if=lambda value: not value)
    selected_performance: EntityId | None = Field(default=None, exclude_if=lambda value: value is None)
    # Additive realization selections (0.10): retained takes chosen for expressive intents, omitted when empty.
    take_selections: list[TakeSelection] = Field(default_factory=list, max_length=4096, exclude_if=lambda value: not value)
    # Additive named Productions (0.10): complete production configurations; none selected renders Legacy.
    productions: list[Production] = Field(default_factory=list, max_length=32, exclude_if=lambda value: not value)
    selected_production: EntityId | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def relationships(self, info):
        from .native_project import trusted
        if trusted(info):     # the native core already checked these rules (tools/native_project.py)
            return self
        self.validate_context()
        if self.time is not None:
            validate_against_project(self.time, self)
        validate_performances(self)
        if any(pattern.revision > self.revision for pattern in self.patterns):
            raise ValueError("Pattern revision exceeds project revision")
        project_events(self.patterns, self.clips, self.tracks, self.beats, self.instruments)
        ids = [self.id, self.work_id, self.arrangement_id, self.production_id]
        ids += [item.id for item in (*self.tracks, *self.instruments, *self.sections)]
        production_tracks = [*self.vocal_tracks, *self.audio_tracks]
        if any(t.id in ids or t.id.startswith("bus-") or t.id in {"master", "preview", "unmastered", "premaster"} for t in production_tracks):
            raise ValueError("Production track identity collides with another entity or render output")
        unique([t.id for t in production_tracks], "audio or vocal track")
        unique([clip.id for clip in self.audio_clips], "audio clip")
        if {c.id for c in self.audio_clips} & {c.id for c in self.clips}:
            raise ValueError("Audio clip identity collides with a Pattern clip")
        for track in self.audio_tracks:
            times = [point.beat for point in track.expression]
            if times != sorted(set(times)) or any(t > self.beats for t in times):
                raise ValueError("Invalid audio track automation timeline")
        audio_ids = {t.id for t in self.audio_tracks}
        from .timemap import TimeMap
        time_map = TimeMap.of(self)
        end = beat_frame(self.beats, time_map)
        for clip in self.audio_clips:
            start, frames = clip.placement(time_map)
            if clip.track not in audio_ids:
                raise ValueError(f"Audio clip {clip.id} refers to an unknown track")
            if start + frames > end:
                raise ValueError(f"Audio clip {clip.id} would end at beat {round(time_map.beats((start + frames) / time_map.sample_rate), 3):g}, "
                                 f"after the end of the arrangement at beat {self.beats:g}: {EXTEND}")
            if clip.fade_in + clip.fade_out > frames:
                raise ValueError("Audio clip fades overlap or exceed the rendered clip")
        unique([item.id for item in self.annotations], "annotation")
        unique([item.track for item in self.track_context], "track context")
        tracks = {t.id for t in (*self.tracks, *self.vocal_tracks, *self.audio_tracks)}
        if {item.track for item in self.track_context} - tracks:
            raise ValueError("Track context refers to an unknown track")
        unique([item.id for item in self.productions], "Production")
        if any(item.id == "legacy" for item in self.productions):
            raise ValueError("'legacy' names the built-in Legacy Production")
        if self.selected_production is not None and self.selected_production not in {p.id for p in self.productions}:
            raise ValueError("The selected Production does not exist")
        for item in self.productions:
            if {channel.track for channel in item.channels} - tracks:
                raise ValueError(f"Production {item.id} has a channel for an unknown Track")
        unique([(item.phrase, item.intent) for item in self.take_selections], "take selection")
        phrases = {phrase.id for track in self.vocal_tracks for phrase in track.phrases}
        if {item.phrase for item in self.take_selections} - phrases:
            raise ValueError("A take selection refers to an unknown vocal phrase")
        unique([v.id for v in self.voices], "voice")
        unique([phrase.id for t in self.vocal_tracks for phrase in t.phrases], "vocal phrase")
        unique([item.id for item in self.vocal_lyrics], "vocal lyric")
        unique([item.id for item in self.vocal_ensembles], "vocal ensemble")
        membership = [part.track for ensemble in self.vocal_ensembles for part in ensemble.parts]
        unique(membership, "vocal ensemble track assignment")
        if set(membership) - {track.id for track in self.vocal_tracks}:
            raise ValueError("Vocal ensemble references an unknown track")
        lyrics = {item.id: item for item in self.vocal_lyrics}
        voices = {v.id: v for v in self.voices}
        for track in self.vocal_tracks:
            voice = voices.get(track.voice)
            if voice is None:
                raise ValueError(f"Unknown voice: {track.voice}")
            times = [point.beat for point in track.expression]
            if times != sorted(set(times)) or any(t > self.beats for t in times):
                raise ValueError("Invalid vocal expression timeline")
            for phrase in track.phrases:
                if beat(phrase.start) + beat(phrase.duration) > beat(self.beats):
                    raise ValueError(f"Vocal phrase {phrase.id} would end at beat {float(beat(phrase.start) + beat(phrase.duration)):g}, "
                                     f"after the end of the arrangement at beat {self.beats:g}: {EXTEND}")
                if phrase.lyrics is not None:
                    lyric = lyrics.get(phrase.lyrics)
                    if lyric is None:
                        raise ValueError(f"Unknown vocal lyric: {phrase.lyrics}")
                    phrase = resolve_phrase(phrase, lyric)
                validate_request(voice, phrase)
        return self


def read_project(data):
    import json

    from .native_project import validate

    value = json.loads(data)
    if not isinstance(value, dict):
        raise ValueError("Project manifest must be an object")
    return validate(ProjectV2 if value.get("schema_version") == 2 else Project, value, data=data)


class ProductionExecution(TimedProject):
    """Derived engine input and never an on-disk manifest schema."""
    tracks: list[Track | VocalTrack | AudioExecutionTrack]
    voices: list[Voice]
    vocal_ensembles: list[VocalEnsemble]
    take_selections: list[TakeSelection] = Field(default_factory=list)

    @model_validator(mode="after")
    def relationships(self):
        # Construction follows v2 validation and normal instrumental projection.
        return self


def execution(project, performance=SELECTED):
    """Adapt authoritative v2 to the legacy engine contract, ignoring empty lanes.

    `performance` is the selected Performance by default, `None`/"neutral" for the authored
    interpretation, or a Performance identity. The neutral interpretation of a score without
    equal-key overlaps takes the historical path unchanged."""
    if not isinstance(project, ProjectV2):
        return project
    from .performance import PerformedTrack, find, notes_for, perform
    chosen = find(project, performance)
    notes = project_events(project.patterns, project.clips, project.tracks, project.beats, project.instruments)
    performed = None
    if chosen is not None or any(_overlaps(rows) for rows in notes.values()):
        performed = perform(project, chosen.id if chosen else NEUTRAL)
    payload = project.model_dump(exclude={"patterns", "clips", "journal", "voices", "vocal_tracks", "vocal_lyrics", "vocal_ensembles",
                                          "audio_tracks", "audio_clips", "track_context", "annotations",
                                          "performances", "selected_performance", "take_selections",
                                          "productions", "selected_production"})
    payload["schema_version"] = 1
    payload["tracks"] = [
        {**track.model_dump(), "notes": notes_for(performed, track.id) if performed else [item[3] for item in notes[track.id]]}
        for track in project.tracks if notes[track.id]
    ]
    if performed is not None and performed.gain:
        # A level curve travels with the Track as engine input only; the manifest schema is unchanged.
        payload["tracks"] = [PerformedTrack(**{**item, "notes": item["notes"]}, gain_curve=[tuple(k) for k in performed.gain[item["id"]]])
                             if item["id"] in performed.gain else item for item in payload["tracks"]]
    instrumental = (TimedProject if project.time is not None or project.meter != "4/4" else Project).model_validate(payload)
    if not (project.vocal_tracks or project.audio_clips):
        return instrumental
    lyrics = {item.id: item for item in project.vocal_lyrics}
    groups = {part.track: ensemble for ensemble in project.vocal_ensembles for part in ensemble.parts}
    vocals = []
    for track in project.vocal_tracks:
        phrases = [resolve_phrase(phrase, lyrics[phrase.lyrics]) if phrase.lyrics else phrase
                   for phrase in track.phrases]
        expression = performed.vocal.get(track.id, {}) if performed is not None else {}
        if expression:
            # Realized vocal expression travels with the phrase as engine input; the score is unchanged. The take
            # selected for the phrase's effective intent (if any) replaces the authored phrase's own take.
            voice = next(v for v in project.voices if v.id == track.voice)
            phrases = [performed_phrase(phrase, expression[phrase.id], voice, project)
                       if phrase.id in expression else phrase for phrase in phrases]
        group = groups.get(track.id)
        mix = {"bus": group.bus, "gain_db": track.gain_db + group.gain_db} if group else {}
        vocals.append(track.model_copy(update={"phrases": phrases, **mix}))
    clips = defaultdict(list)
    for clip in project.audio_clips:
        clips[clip.track].append(clip)
    audio = [AudioExecutionTrack(**track.model_dump(), clips=clips[track.id])
             for track in project.audio_tracks if clips[track.id]]
    return ProductionExecution.model_construct(
        **{**instrumental.__dict__, "tracks": [*instrumental.tracks, *vocals, *audio],
           "voices": project.voices, "vocal_ensembles": project.vocal_ensembles,
           "take_selections": project.take_selections}
    )


def effective_intent(voice, phrase, tempo):
    """The synthesis intent of a phrase as it will be sung (authored or performed)."""
    from .vocal import performance_intent, renderer
    return performance_intent(voice, renderer(voice).settings(voice, phrase, tempo=tempo))


def performed_phrase(phrase, expression, voice, project):
    performed = PerformedPhrase(**{**phrase.model_dump(), "retained_take": None}, expression=expression,
                                neutral_take=phrase.retained_take)
    intent = effective_intent(voice, performed, synthesis_tempo(project))
    take = next((item.take for item in project.take_selections if item.phrase == phrase.id and item.intent == intent), None)
    return performed.model_copy(update={"retained_take": take}) if take else performed


def _overlaps(rows):
    ends = defaultdict(lambda: Decimal(-1))
    for _, _, _, note in rows:
        if beat(note.beat) < ends[note.pitch]:
            return True
        ends[note.pitch] = max(ends[note.pitch], beat(note.beat) + beat(note.duration))
    return False


def migrate_projection(legacy, revision):
    """Propose deterministic IDs and prove event parity without writing."""
    from uuid import NAMESPACE_URL, uuid5

    def identity(*parts):
        return uuid5(NAMESPACE_URL, "/".join(["mia-composition-v2", revision, *map(str, parts)])).hex

    value = legacy.model_dump()
    value.update(schema_version=2, patterns=[], clips=[])
    instruments = {i.id: i for i in legacy.instruments}
    for track in value["tracks"]:
        notes = track.pop("notes")
        mapping = instruments[track["instrument"]].sample_pitch
        kind = "trigger" if mapping and mapping.mode == "native" else "note"
        pattern_id = identity(track["id"], "pattern")
        value["patterns"].append(dict(id=pattern_id, name=track["name"], duration=legacy.beats, events=[
            dict(id=identity(track["id"], idx), kind=kind, beat=n["beat"],
                 duration=n["duration"], key=n["pitch"], velocity=n["velocity"])
            for idx, n in enumerate(notes)
        ]))
        value["clips"].append(dict(id=identity(track["id"], "clip"), pattern=pattern_id,
                                   pattern_revision=1, track=track["id"], start=0, duration=legacy.beats))
    for track in legacy.tracks:
        rows = [(None, None, None, n) for n in sorted(track.notes, key=lambda n: n.beat)]
        if _overlaps(rows):
            raise ValueError(f"Overlapping equal-key events on track {track.id}; v1 execution cut them, so lanes would change its sound")
    result = ProjectV2.model_validate(value)
    if execution(result) != legacy:
        raise ValueError("Legacy event ordering differs from projection; migration refused")
    return result
