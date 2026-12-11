# SPDX-License-Identifier: GPL-3.0-or-later
"""Performance: authored, sparse expressive interpretations of unchanged composition material.

A Performance is part of the v2 manifest and therefore of its exact-revision transactions, history,
undo and redo. It never contains notes. Each expression directive cites material by the identities the
composition already has (Pattern revision + Event, Clip + Event, Clip, Track span, Section, vocal phrase
and vocal note) and states one typed parameter from the versioned registry below.

``perform`` is the pure projection from (composition, Performance, Instrument capabilities) to the
performed event stream. The neutral interpretation (no Performance selected) reproduces the authored
Events exactly: authored timing, gate and velocity are the baseline and are never described as
quantized notation, whether or not a historical generator humanized them.

Resolution order (deterministic, documented in docs/architecture/performance.md):

    authored Event  ->  pattern-event  ->  section  ->  span  ->  clip  ->  occurrence

Within one level directives apply in their list order. Parameters combine by their registry rule:
onset offsets add (beats and milliseconds separately), gate factors multiply, dynamic marks replace the
baseline (last applicable wins), decibel and velocity-step changes add, and articulation is replaced
by the most specific directive. No value is clamped silently; a clamp is reported as an approximation
and an impossible timing is reported as invalid.
"""
from collections import defaultdict
from dataclasses import dataclass, field
from decimal import Decimal, ROUND_HALF_UP
from typing import Annotated, Any, Literal, Union

from pydantic import Field, StringConstraints, model_validator

from .model import ARTICULATIONS, Note, Strict, Track

EntityId = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$")]
Beat = Annotated[float, Field(ge=0, strict=True)]
Revision = Annotated[int, Field(ge=1, strict=True)]
Text = Annotated[str, StringConstraints(min_length=1, max_length=500)]

REGISTRY_VERSION = 1
NEUTRAL = "neutral"
SELECTED = object()
MARKS = {"ppp": 16, "pp": 33, "p": 49, "mp": 64, "mf": 80, "f": 96, "ff": 112, "fff": 127}


def D(value):
    return Decimal(str(value))


# Targets --------------------------------------------------------------------------------------------
class DirectivePatternEvent(Strict):
    kind: Literal["pattern-event"]
    pattern: EntityId
    pattern_revision: Revision
    event: EntityId


class DirectiveOccurrence(Strict):
    kind: Literal["occurrence"]
    clip: EntityId
    event: EntityId
    pattern_revision: Revision | None = Field(
        default=None, description="Pattern revision the Clip played when the directive was authored (filled in by Mia)")


class DirectiveClip(Strict):
    kind: Literal["clip"]
    clip: EntityId


class DirectiveSpan(Strict):
    kind: Literal["span"]
    tracks: list[EntityId] = Field(default_factory=list, max_length=64, description="Empty means every instrumental Track")
    start: Beat
    end: Beat

    @model_validator(mode="after")
    def ordered(self):
        if self.end <= self.start:
            raise ValueError("A span must end after it starts")
        return self


class DirectiveSection(Strict):
    kind: Literal["section"]
    section: EntityId
    tracks: list[EntityId] = Field(default_factory=list, max_length=64)


class DirectiveVocalPhrase(Strict):
    kind: Literal["vocal-phrase"]
    track: EntityId
    phrase: EntityId


class DirectiveVocalNote(Strict):
    kind: Literal["vocal-note"]
    track: EntityId
    phrase: EntityId
    note: EntityId


Target = Annotated[Union[DirectivePatternEvent, DirectiveOccurrence, DirectiveClip, DirectiveSpan, DirectiveSection,
                         DirectiveVocalPhrase, DirectiveVocalNote], Field(discriminator="kind")]
INSTRUMENTAL = ("pattern-event", "section", "span", "clip", "occurrence")
VOCAL = ("vocal-phrase", "vocal-note")
LEVEL = {"pattern-event": 0, "section": 1, "span": 2, "clip": 3, "occurrence": 4, "vocal-phrase": 1, "vocal-note": 4}


# Parameter values ------------------------------------------------------------------------------------
class OnsetValue(Strict):
    beats: float | None = Field(default=None, ge=-1, le=1, exclude_if=lambda v: v is None)
    ms: float | None = Field(default=None, ge=-500, le=500, exclude_if=lambda v: v is None)

    @model_validator(mode="after")
    def some(self):
        if self.beats is None and self.ms is None:
            raise ValueError("State an onset offset in beats, milliseconds or both")
        return self


class GateValue(Strict):
    factor: float = Field(ge=.05, le=4)


class DynamicsValue(Strict):
    mark: Literal[tuple(MARKS)] | None = Field(default=None, exclude_if=lambda v: v is None)
    db: float | None = Field(default=None, ge=-24, le=12, exclude_if=lambda v: v is None)
    steps: int | None = Field(default=None, strict=True, ge=-64, le=64, exclude_if=lambda v: v is None)

    @model_validator(mode="after")
    def one(self):
        if sum(v is not None for v in (self.mark, self.db, self.steps)) != 1:
            raise ValueError("State exactly one of mark, db or steps")
        return self


class ArticulationValue(Strict):
    name: Literal[ARTICULATIONS]


class CurvePoint(Strict):
    beat: float = Field(ge=0, le=100_000, description="Quarter-note beats from the start of the target")
    db: float = Field(ge=-36, le=12)


class CurveValue(Strict):
    points: list[CurvePoint] = Field(min_length=1, max_length=64)

    @model_validator(mode="after")
    def ordered(self):
        beats = [p.beat for p in self.points]
        if beats != sorted(set(beats)):
            raise ValueError("Curve points need strictly increasing beats")
        return self


class VocalPoint(Strict):
    beat: float = Field(ge=0, le=100_000, description="Quarter-note beats from the start of the phrase or sung note")
    value: float = Field(ge=-100, le=100)


class VocalCurveValue(Strict):
    points: list[VocalPoint] = Field(min_length=1, max_length=64)

    @model_validator(mode="after")
    def ordered(self):
        beats = [p.beat for p in self.points]
        if beats != sorted(set(beats)):
            raise ValueError("Curve points need strictly increasing beats")
        return self


class VibratoValue(Strict):
    length_percent: float = Field(ge=0, le=100, description="0 removes vibrato from the note")
    period_ms: float = Field(default=175, ge=5, le=500)
    depth_cents: float = Field(default=25, ge=0, le=200)
    fade_in_percent: float = Field(default=20, ge=0, le=100)
    fade_out_percent: float = Field(default=20, ge=0, le=100)


class BendPoint(Strict):
    beat: float = Field(ge=0, le=100_000, description="Quarter-note beats from the start of the note or target")
    cents: float = Field(ge=-2400, le=2400)


class BendValue(Strict):
    points: list[BendPoint] = Field(min_length=1, max_length=64)

    @model_validator(mode="after")
    def ordered(self):
        beats = [p.beat for p in self.points]
        if beats != sorted(set(beats)):
            raise ValueError("Curve points need strictly increasing beats")
        return self


class ExpressionPoint(Strict):
    beat: float = Field(ge=0, le=100_000, description="Quarter-note beats from the start of the note or target")
    value: float = Field(ge=0, le=1)


class ExpressionValue(Strict):
    points: list[ExpressionPoint] = Field(min_length=1, max_length=64)

    @model_validator(mode="after")
    def ordered(self):
        beats = [p.beat for p in self.points]
        if beats != sorted(set(beats)):
            raise ValueError("Curve points need strictly increasing beats")
        return self


CURVE_TARGETS = ("clip", "span", "section")
NOTE_CURVES = ("pitch.bend", "pitch.vibrato", "expression.curve")   # realized per note by native Graph Instruments
CURVE_RAMP_SECONDS = 0.01


@dataclass(frozen=True)
class Parameter:
    id: str
    model: type
    meaning: str
    unit: str
    range: str
    targets: tuple
    combination: str
    realization: str
    interpolation: str = "none (per note)"
    scope: str = "per occurrence"
    capability: str = ""

    def describe(self):
        return {"id": self.id, "version": REGISTRY_VERSION, "meaning": self.meaning, "unit": self.unit,
                "range": self.range, "targets": list(self.targets), "scope": self.scope,
                "combination": self.combination, "interpolation": self.interpolation,
                "capability": self.capability, "realization": self.realization,
                "schema": self.model.model_json_schema()}


PARAMETERS = {p.id: p for p in [
    Parameter("timing.onset", OnsetValue, "Play earlier (negative) or later than the authored onset.",
              "quarter-note beats and/or milliseconds", "beats -1..1, ms -500..500", INSTRUMENTAL + VOCAL,
              "sum per unit; beats before the beat-to-seconds conversion, milliseconds after it",
              "Shifts note-on and note-off together. Instrumental: applied at sample resolution. "
              "DiffSinger: approximated on the 480-tick grid.", capability="timing.onset"),
    Parameter("timing.gate", GateValue, "Hold shorter or longer than the authored gate.", "factor of the authored gate",
              "0.05..4", INSTRUMENTAL + VOCAL, "product of factors",
              "Moves note-off. A shorter gate is not a staccato sample; see articulation. DiffSinger: the sung note "
              "length on the 480-tick grid; a melisma must stay joined.", capability="timing.gate"),
    Parameter("dynamics.level", DynamicsValue, "Change the dynamic of the authored baseline.",
              "symbolic mark, decibels or MIDI velocity steps", "marks ppp..fff, db -24..12, steps -64..64",
              INSTRUMENTAL, "the last applicable mark replaces the authored velocity; db and steps add; clamp reported",
              "Marks map to fixed velocities (ppp 16 ... fff 127). Decibels are converted to velocity through the "
              "Instrument's velocity law and are approximated: velocity layers and timbre do not scale like gain.",
              capability="dynamics"),
    Parameter("dynamics.curve", CurveValue, "Shape the level of Tracks over time: swells, fades and accents of a passage.",
              "decibels at beats relative to the target start", "points 1..64, db -36..12", CURVE_TARGETS + VOCAL,
              "decibels add where curves overlap; independent of velocity directives",
              "Applied as a gain envelope after the Instrument and before Track effects, so reverb follows it. "
              "Level only: velocity layers and timbre do not change. Not exported to MIDI. DiffSinger: the USTX "
              "dyn curve, which OpenUtau applies as gain to the synthesized phrase (0.1 dB steps, -23.9..12 dB).",
              interpolation="linear in decibels between points; held before the first and after the last point; 0 dB "
                            "outside the target with a 10 ms ramp at each target boundary",
              scope="Track time window", capability="dynamics.curve"),
    Parameter("vocal.breathiness", VocalCurveValue, "Sing with more (positive) or less (negative) breath.",
              "renderer amount -100..100 at beats relative to the phrase or note", "points 1..64, value -100..100", VOCAL,
              "amounts add where curves overlap",
              "DiffSinger: the USTX brec curve. OpenUtau adds amount x 0.12 dB to the breath energy the variance "
              "model predicts and keeps the result at or below 0 dB. Needs a voicebank with a breathiness embedding.",
              interpolation="linear between points; held before the first and after the last point; 0 outside a sung "
                            "note target with a 10-tick ramp", scope="vocal phrase or sung note",
              capability="vocal.breathiness"),
    Parameter("vocal.tension", VocalCurveValue, "Sing with more (positive) or less (negative) vocal tension.",
              "renderer amount -100..100 at beats relative to the phrase or note", "points 1..64, value -100..100", VOCAL,
              "amounts add where curves overlap",
              "DiffSinger: the USTX tenc curve. OpenUtau adds amount / 20 to the predicted tension and keeps it "
              "within -10..10. Needs a voicebank with a tension embedding.",
              interpolation="linear between points; held before the first and after the last point; 0 outside a sung "
                            "note target with a 10-tick ramp", scope="vocal phrase or sung note",
              capability="vocal.tension"),
    Parameter("pitch.vibrato", VibratoValue, "Shape the vibrato of sung or played notes.", "percent of note, ms, cents",
              "length 0..100, period 5..500 ms, depth 0..200 cents", VOCAL + INSTRUMENTAL,
              "the most specific (then latest) directive replaces the authored vibrato",
              "DiffSinger: the OpenUtau note vibrato (length, period, depth, fade in and out). Native Graph "
              "Instruments: a sinusoidal pitch deviation of each note over the last length percent of its authored "
              "gate, period in elapsed milliseconds, with linear fades; other engines: unsupported.",
              scope="per sung or played note", capability="pitch.vibrato"),
    Parameter("pitch.bend", BendValue, "Bend the pitch of notes over time.", "cents at beats relative to the note or "
              "target start", "points 1..64, cents -2400..2400", INSTRUMENTAL,
              "cents add where directives overlap",
              "Native Graph Instruments: each note's own pitch deviation (per voice, so overlapping notes bend "
              "independently), evaluated through the TimeMap at control rate. A clip, span or section curve shapes "
              "every note that starts in it for that note's whole sound. Other engines: unsupported.",
              interpolation="linear in cents between points; held before the first and after the last point",
              scope="per note", capability="pitch.bend"),
    Parameter("expression.curve", ExpressionValue, "Shape the timbre expression of notes over time.",
              "Note expression 0..1 at beats relative to the note or target start", "points 1..64, value 0..1",
              INSTRUMENTAL, "the most specific (then latest) directive replaces the Instrument's resting value",
              "Native Graph Instruments whose graph reads Note expression: the value the graph receives per voice, "
              "so what it changes (filter, mix, modulation depth) is the graph's design. Other engines: unsupported.",
              interpolation="linear between points; held before the first and after the last point",
              scope="per note", capability="expression.curve"),
    Parameter("articulation", ArticulationValue, "Play with a musical articulation.", "articulation name",
              ", ".join(ARTICULATIONS), INSTRUMENTAL, "the most specific (then latest) directive replaces",
              "Applied through an Instrument keyswitch when one is declared and present in the SFZ; otherwise "
              "approximated with a declared gate and velocity mapping.", capability="articulations"),
]}


class DirectiveProvenance(Strict):
    source: Literal["human", "agent", "proposal"]
    agent: Annotated[str, StringConstraints(min_length=1, max_length=80)] | None = Field(default=None, exclude_if=lambda v: v is None)
    proposal: EntityId | None = Field(default=None, exclude_if=lambda v: v is None)
    note: Text | None = Field(default=None, exclude_if=lambda v: v is None)

    @model_validator(mode="after")
    def evidence(self):
        if self.source == "agent" and self.agent is None:
            raise ValueError("An agent directive names its agent")
        if self.source == "human" and self.agent is not None:
            raise ValueError("A human directive does not name an agent")
        if (self.source == "proposal") != (self.proposal is not None):
            raise ValueError("A directive applied from a Proposal cites that Proposal")
        return self


class Directive(Strict):
    id: EntityId
    target: Target
    parameter: Literal[tuple(PARAMETERS)]
    value: dict[str, Any]
    provenance: DirectiveProvenance
    note: Text | None = Field(default=None, exclude_if=lambda v: v is None)

    @model_validator(mode="after")
    def typed(self):
        spec = PARAMETERS[self.parameter]
        if self.target.kind not in spec.targets:
            raise ValueError(f"{self.parameter} cannot target {self.target.kind}")
        self.value = spec.model.model_validate(self.value).model_dump()
        return self


class Performance(Strict):
    id: EntityId
    name: Annotated[str, StringConstraints(min_length=1, max_length=100)]
    description: Annotated[str, StringConstraints(max_length=1000)] | None = Field(default=None, exclude_if=lambda v: v is None)
    directives: list[Directive] = Field(default_factory=list, max_length=4096)

    @model_validator(mode="after")
    def reserved(self):
        if self.id == NEUTRAL:
            raise ValueError("'neutral' names the authored interpretation and cannot be a Performance identity")
        return self


def validate_performances(project):
    ids = [p.id for p in project.performances]
    if len(ids) != len(set(ids)):
        raise ValueError("Duplicate Performance identity")
    directives = [d.id for p in project.performances for d in p.directives]
    if len(directives) != len(set(directives)):
        raise ValueError("Duplicate expression directive identity")
    if project.selected_performance is not None and project.selected_performance not in ids:
        raise ValueError("The selected Performance does not exist")


# Notes handed to engines -------------------------------------------------------------------------------
class PerformedNote(Note):
    """Engine input for a note whose realization needs more than the legacy Note fields."""
    offset_ms: float = 0
    velocity_hd: float | None = None
    lane: int = 0
    keyswitch: int | None = None
    # Per-note expression for native Graph Instruments (0.13): bend [[beat, cents]], vibrato, expression [[beat, v]],
    # beats relative to the performed note start.
    expression: dict | None = None


class PerformedTrack(Track):
    """Engine input for a Track that a Performance shapes with a level curve (beats, dB breakpoints)."""
    gain_curve: list[tuple[float, float]] = []


# Projection ---------------------------------------------------------------------------------------
@dataclass
class Occurrence:
    index: int
    track: str
    clip: str
    pattern: str
    pattern_revision: int
    event: str
    kind: str
    key: int
    beat: Decimal
    duration: Decimal
    velocity: int
    directives: list = field(default_factory=list)


def place(project):
    """Placed Pattern occurrences in projection order, with authored decimal beats."""
    from .composition import project_events
    clips = {c.id: c for c in project.clips}
    rows, index = [], 0
    placed = project_events(project.patterns, project.clips, project.tracks, project.beats, project.instruments)
    for track in project.tracks:
        for clip_id, event_id, kind, note in placed[track.id]:
            clip = clips[clip_id]
            rows.append(Occurrence(index, track.id, clip_id, clip.pattern, clip.pattern_revision, event_id, kind,
                                   note.pitch, D(note.beat), D(note.duration), note.velocity))
            index += 1
    return rows


def find(project, performance_id):
    if performance_id is SELECTED:
        performance_id = getattr(project, "selected_performance", None)
    if performance_id in (None, NEUTRAL):
        return None
    for performance in getattr(project, "performances", []):
        if performance.id == performance_id:
            return performance
    raise ValueError(f"Unknown Performance: {performance_id}")


def _applicability(project, directive, rows, by_revision, clips, sections):
    """Return (state, matched rows, detail) for one directive against the current composition."""
    target = directive.target
    kind = target.kind
    if kind == "pattern-event":
        pattern = by_revision.get((target.pattern, target.pattern_revision))
        if pattern is None or target.event not in {e.id for e in pattern.events}:
            return "unresolved", [], "The Pattern revision or its Event no longer exists"
        matched = [r for r in rows if (r.pattern, r.pattern_revision, r.event) == (target.pattern, target.pattern_revision, target.event)]
        return ("current" if matched else "historical"), matched, None if matched else "That revision's Event is not placed"
    if kind == "occurrence":
        clip = clips.get(target.clip)
        if clip is None:
            return "unresolved", [], "The Clip no longer exists"
        matched = [r for r in rows if r.clip == target.clip and r.event == target.event]
        current = by_revision.get((clip.pattern, clip.pattern_revision))
        event = next((e for e in current.events if e.id == target.event), None) if current else None
        if event is None:
            return "unresolved", [], "The Clip's current Pattern revision has no such Event"
        if not matched:
            return "historical", [], "The Event lies outside the Clip's window"
        if target.pattern_revision in (None, clip.pattern_revision):
            return "current", matched, None
        basis = by_revision.get((clip.pattern, target.pattern_revision))
        before = next((e for e in basis.events if e.id == target.event), None) if basis else None
        if before is not None and (before.kind, before.key, D(before.beat)) == (event.kind, event.key, D(event.beat)):
            return "followed", matched, f"The Clip now plays revision {clip.pattern_revision}; the Event's onset and key are unchanged"
        return "changed", [], (f"The Event changed between revisions {target.pattern_revision} and {clip.pattern_revision}; "
                               "the directive is retained but not applied until it is re-confirmed")
    if kind == "clip":
        if target.clip not in clips:
            return "unresolved", [], "The Clip no longer exists"
        return "current", [r for r in rows if r.clip == target.clip], None
    if kind in {"span", "section"}:
        tracks = {t.id for t in project.tracks}
        missing = set(target.tracks) - tracks
        if missing:
            return "unresolved", [], f"Unknown Tracks: {', '.join(sorted(missing))}"
        if kind == "section":
            section = sections.get(target.section)
            if section is None:
                return "unresolved", [], "The Section no longer exists"
            low, high = D(section.start), D(section.end)
        else:
            low, high = D(target.start), D(target.end)
        wanted = set(target.tracks) or tracks
        return "current", [r for r in rows if r.track in wanted and low <= r.beat < high], None
    # Vocal targets resolve against the authored phrases; their realization is reported by perform_vocals.
    track = next((t for t in getattr(project, "vocal_tracks", []) if t.id == target.track), None)
    phrase = next((p for p in track.phrases if p.id == target.phrase), None) if track else None
    if phrase is None:
        return "unresolved", [], "The vocal Track or phrase no longer exists"
    if kind == "vocal-note":
        notes = phrase.melody.notes if phrase.melody is not None else []
        if target.note not in {n.id for n in notes}:
            return "unresolved", [], "The sung note no longer exists"
    return "current", [], None


def velocity_for(law, velocity, db):
    """Velocity whose response under `law` changes level by `db`, unclamped (float)."""
    if not db:
        return float(velocity)
    gain = 10 ** (db / 20)
    if law["kind"] == "linear-gain":
        return velocity * gain
    if law["kind"] == "sfizz-veltrack":
        track = law["veltrack"]
        if track <= 0:
            return float(velocity)
        level = (1 - track) + track * (velocity / 127) ** 2
        target = level * gain
        inner = (target - (1 - track)) / track
        return 127 * inner ** .5 if inner > 0 else 0.0
    return velocity * gain ** .5


@dataclass
class Performed:
    performance: Any
    occurrences: list
    statuses: dict
    lanes: dict
    errors: list
    vocal: dict = field(default_factory=dict)
    gain: dict = field(default_factory=dict)   # track -> [[beat, db], ...] gain-curve breakpoints

    def digest(self):
        from .mia_sound import digest
        rows = [[o["track"], o["clip"], o["event"], o["beat"], o["duration"], o["offset_ms"], o["velocity"],
                 o["articulation"], o["keyswitch"], o["lane"]] for o in self.occurrences]
        value = {"registry": REGISTRY_VERSION, "occurrences": rows, "vocal": self.vocal}
        expression = {f"{o['track']}/{o['clip']}/{o['event']}": o["expression"] for o in self.occurrences if o.get("expression")}
        if expression:
            value["expression"] = expression   # Absent without note curves, so earlier digests are unchanged.
        if self.gain:
            value["gain"] = self.gain   # Absent when empty, so digests without curves are unchanged.
        return digest(value)


def _curve_window(project, target, clips, sections):
    """(start beat, end beat, tracks) of a curve target."""
    instrumental = [t.id for t in project.tracks]
    if target.kind == "clip":
        clip = clips[target.clip]
        return D(clip.start), D(clip.start) + D(clip.duration), [clip.track]
    if target.kind == "section":
        section = sections[target.section]
        return D(section.start), D(section.end), list(target.tracks) or instrumental
    return D(target.start), D(target.end), list(target.tracks) or instrumental


def _curves(project, directives, statuses, errors, clips, sections):
    """Combine the current dynamics curves of a Performance into gain breakpoints per Track (beats, dB)."""
    import numpy as np
    from .timemap import TimeMap
    time_map = TimeMap.of(project)
    ramp = D(CURVE_RAMP_SECONDS) * D(project.tempo) / 60
    shapes = defaultdict(list)
    for directive in directives:
        status = statuses[directive.id]
        low, high, tracks = _curve_window(project, directive.target, clips, sections)
        points = directive.value["points"]
        if D(points[-1]["beat"]) > high - low:
            status["outcomes"]["invalid"] += 1
            status["reasons"].add("A curve point lies after the end of its target")
            errors.append(f"Curve directive {directive.id} has a point after the end of its {directive.target.kind}")
            continue
        if not time_map.constant_tempo:
            # The boundary ramps last CURVE_RAMP_SECONDS of elapsed time wherever the target lies in the Tempo Map.
            head = D(time_map.interval_beats(float(low), CURVE_RAMP_SECONDS))
            tail = high - D(time_map.beats(time_map.seconds(float(high)) - CURVE_RAMP_SECONDS))
        else:
            head = tail = ramp
        if high - low <= head + tail:
            status["outcomes"]["invalid"] += 1
            status["reasons"].add("The target is too short for a curve")
            errors.append(f"Curve directive {directive.id} targets a window shorter than its boundary ramps")
            continue
        beats = [float(low + D(p["beat"])) for p in points]
        dbs = [p["db"] for p in points]
        inner = lambda b: float(np.interp(b, beats, dbs))
        start, stop = float(low + head), float(high - tail)
        knots = [(float(low), 0.0), (start, inner(start))]
        knots += [(b, d) for b, d in zip(beats, dbs) if start < b < stop]
        knots += [(stop, inner(stop)), (float(high), 0.0)]
        for track in tracks:
            shapes[track].append(knots)
        status["occurrences"] = len(tracks)
        status["outcomes"]["applied"] += len(tracks)
        status["reasons"].add("gain envelope before Track effects, level only")
    gain = {}
    for track, items in shapes.items():
        grid = sorted({b for knots in items for b, _ in knots})
        values = [sum(float(np.interp(b, [k[0] for k in knots], [k[1] for k in knots], left=0.0, right=0.0)) for knots in items)
                  for b in grid]
        gain[track] = [[b, round(v, 9)] for b, v in zip(grid, values)]
    return dict(sorted(gain.items()))


def _note_curves(project, directives, capability, note_beat, clips, sections):
    """Per-note expression (beats relative to the performed note start) and each directive's outcome. Bends add;
    vibrato and expression curves take the most specific (then latest) directive."""
    import numpy as np
    outcomes, result = {}, {}
    supported = {name: str(capability.get("continuous", {}).get(name, "unsupported")) for name in NOTE_CURVES}

    def shift(directive, points, field):
        if directive.target.kind in {"pattern-event", "occurrence"}:
            start = note_beat
        else:
            start = float(_curve_window(project, directive.target, clips, sections)[0])
        return [[p["beat"] + start - note_beat, p[field]] for p in points]

    chosen = {}
    bends = []
    for directive in directives:
        state = supported[directive.parameter]
        if not state.startswith("applied"):
            outcomes[directive.id] = ("unsupported", state)
            continue
        if directive.parameter == "pitch.bend":
            bends.append(shift(directive, directive.value["points"], "cents"))
            outcomes[directive.id] = ("applied", "per-note pitch deviation, control rate")
        else:
            previous = chosen.get(directive.parameter)
            if previous is not None:
                outcomes[previous.id] = ("superseded", "a more specific directive applies")
            chosen[directive.parameter] = directive
            outcomes[directive.id] = ("applied", "per note, control rate")
    if bends:
        grid = sorted({b for curve in bends for b, _ in curve})
        total = [sum(float(np.interp(b, [k[0] for k in c], [k[1] for k in c])) for c in bends) for b in grid]
        result["bend"] = [[b, round(v, 9)] for b, v in zip(grid, total)]
    if "pitch.vibrato" in chosen:
        result["vibrato"] = dict(chosen["pitch.vibrato"].value)
    if "expression.curve" in chosen:
        result["expression"] = shift(chosen["expression.curve"], chosen["expression.curve"].value["points"], "value")
    return result, outcomes


def perform(project, performance_id=SELECTED, *, strict=True, capabilities=None):
    """Project composition + one Performance into performed occurrences, outcomes and lanes."""
    from .capabilities import FALLBACK, MAX_LANES, OVERLAP_ENGINES, instrument_capability
    from .timemap import TimeMap

    performance = find(project, performance_id)
    rows = place(project)
    by_revision = {(p.id, p.revision): p for p in project.patterns}
    clips = {c.id: c for c in project.clips}
    sections = {s.id: s for s in project.sections}
    instruments = {i.id: i for i in project.instruments}
    track_instrument = {t.id: instruments[t.instrument] for t in project.tracks}
    caps = capabilities or {}
    for instrument in {i.id: i for i in track_instrument.values()}.values():
        if instrument.id not in caps:
            caps[instrument.id] = instrument_capability(project, instrument)
    statuses, errors = {}, []
    directives = performance.directives if performance else []
    curves = []
    for order, directive in enumerate(directives):
        state, matched, detail = _applicability(project, directive, rows, by_revision, clips, sections)
        statuses[directive.id] = {"directive": directive.id, "parameter": directive.parameter,
                                  "target": directive.target.kind, "applicability": state, "detail": detail,
                                  "occurrences": len(matched), "outcomes": defaultdict(int), "reasons": set()}
        if directive.target.kind in VOCAL:
            continue  # Realized against the phrase by the vocal expression package.
        if directive.parameter == "dynamics.curve":
            if state == "current":
                curves.append(directive)
            continue
        for row in matched:
            row.directives.append((LEVEL[directive.target.kind], order, directive))
    timemap = TimeMap.of(project)
    tempo = D(project.tempo)
    if timemap.constant_tempo:
        seconds_of = lambda beat: beat * 60 / tempo
    else:
        seconds_of = timemap.seconds_decimal
    end_seconds = seconds_of(D(project.beats)) + D(project.tail_seconds)
    out = []
    for row in rows:
        capability = caps[track_instrument[row.track].id]
        beats_offset, ms, gate, db, steps = Decimal(0), Decimal(0), Decimal(1), 0.0, 0
        base, articulation, used, note_curves = row.velocity, None, [], []
        for _, _, directive in sorted(row.directives, key=lambda item: (item[0], item[1])):
            value = directive.value
            used.append(directive.id)
            if directive.parameter == "timing.onset":
                beats_offset += D(value.get("beats", 0))
                ms += D(value.get("ms", 0))
            elif directive.parameter == "timing.gate":
                gate *= D(value["factor"])
            elif directive.parameter == "dynamics.level":
                if "mark" in value:
                    base = MARKS[value["mark"]]
                elif "db" in value:
                    db += value["db"]
                else:
                    steps += value["steps"]
            elif directive.parameter == "articulation":
                articulation = (directive.id, value["name"])
            elif directive.parameter in NOTE_CURVES:
                note_curves.append(directive)
        notes = {}
        keyswitch = None
        if articulation is not None:
            mapping = capability["articulations"][articulation[1]]
            if mapping["mode"] == "keyswitch":
                keyswitch = mapping["key"]
                notes[articulation[0]] = ("applied", f"keyswitch {keyswitch}")
            else:
                fallback = FALLBACK[articulation[1]]
                gate *= D(fallback["gate"])
                db += fallback["db"]
                notes[articulation[0]] = ("approximated", fallback["detail"])
        law = capability["dynamics"]["velocity_law"]
        velocity = velocity_for(law, base, db) + steps
        hd = capability["dynamics"]["high_resolution_velocity"] == "applied"
        clamped = min(127.0, max(1.0, velocity))
        rounded = int(D(clamped).to_integral_value(rounding=ROUND_HALF_UP))
        performed_beat = row.beat + beats_offset
        performed_duration = row.duration * gate
        note_expression, curve_outcomes = _note_curves(project, note_curves, capability, float(performed_beat),
                                                       clips, sections)
        start = seconds_of(performed_beat) + ms / 1000
        stop = seconds_of(performed_beat + performed_duration) + ms / 1000
        problems = []
        if start < 0:
            problems.append(f"starts {float(-start)*1000:.1f} ms before the arrangement")
        if stop > end_seconds:
            problems.append("ends after the render's tail")
        for _, _, directive in row.directives:
            status = statuses[directive.id]
            parameter = directive.parameter
            if problems and parameter in {"timing.onset", "timing.gate", "articulation"}:
                status["outcomes"]["invalid"] += 1
                status["reasons"].add(f"Occurrence {row.clip}/{row.event} " + " and ".join(problems))
                continue
            if parameter in NOTE_CURVES:
                outcome, reason = curve_outcomes.get(directive.id, ("superseded", "a more specific directive applies"))
            elif parameter == "articulation":
                outcome, reason = notes.get(directive.id, ("superseded", "a more specific articulation applies"))
            elif parameter == "dynamics.level" and str(capability["dynamics"].get("velocity", "")).startswith("unavailable"):
                outcome, reason = "unsupported", "the Instrument does not read Note velocity"
            elif parameter == "dynamics.level":
                if "db" in directive.value:
                    outcome, reason = "approximated", f"decibels through the velocity law ({law['kind']})"
                else:
                    outcome, reason = "applied", "velocity"
                if clamped != velocity:
                    outcome, reason = "approximated", "clamped to the MIDI velocity range 1..127"
                elif not hd and rounded != velocity:
                    outcome, reason = "approximated", "rounded to integer MIDI velocity"
            else:
                outcome, reason = "applied", "sample-accurate" if capability["engine"] == "sfizz" else "engine frame"
            status["outcomes"][outcome] += 1
            status["reasons"].add(reason)
        if problems:
            errors.append(f"Track {row.track}, Clip {row.clip}, Event {row.event} " + " and ".join(problems)
                          + (f" (directives {', '.join(used)})" if used else ""))
        out.append({"track": row.track, "clip": row.clip, "pattern": row.pattern, "pattern_revision": row.pattern_revision,
                    "event": row.event, "kind": row.kind, "key": row.key, "order": row.index,
                    "authored": {"beat": float(row.beat), "duration": float(row.duration), "velocity": row.velocity},
                    "beat": float(performed_beat), "duration": float(performed_duration), "offset_ms": float(ms),
                    "start_seconds": start, "stop_seconds": stop,
                    "velocity": rounded, "velocity_hd": clamped if hd and clamped != rounded else None,
                    "articulation": articulation[1] if articulation else None, "keyswitch": keyswitch,
                    "lane": 0, "directives": used, **({"expression": note_expression} if note_expression else {})})
    lanes = {}
    by_track = defaultdict(list)
    for item in out:
        by_track[item["track"]].append(item)
    for track, items in by_track.items():
        instrument = track_instrument[track]
        ends = {}
        count = 1
        for item in sorted(items, key=lambda o: (o["start_seconds"], o["order"])):
            lane = 0
            while ends.get((item["key"], lane), Decimal(-1)) > item["start_seconds"]:
                lane += 1
            ends[(item["key"], lane)] = item["stop_seconds"]
            item["lane"] = lane
            count = max(count, lane + 1)
        if count > 1 and instrument.engine not in OVERLAP_ENGINES:
            culprits = sorted({d for item in items if item["lane"] for d in item["directives"]})
            errors.append(f"Track {track}: equal-key notes overlap, which its {instrument.engine} Instrument cannot realize"
                          + (f" (caused by directives {', '.join(culprits)})" if culprits else ""))
            for identity in culprits:
                statuses[identity]["outcomes"]["invalid"] += 1
                statuses[identity]["reasons"].add("creates an equal-key overlap on an engine without lanes")
        if count > MAX_LANES and instrument.engine != "graph":   # native voices need no execution lanes
            errors.append(f"Track {track} needs {count} execution lanes; at most {MAX_LANES} are allowed")
        lanes[track] = {"lanes": count, "engine": instrument.engine,
                        "notes_per_lane": [sum(i["lane"] == k for i in items) for k in range(count)]}
    gain = _curves(project, curves, statuses, errors, clips, sections)
    for status in statuses.values():
        status["outcomes"] = dict(status["outcomes"])
        status["reasons"] = sorted(status["reasons"])
        status["outcome"] = summarize(status)
    vocal = perform_vocals(project, performance, statuses, errors)
    if strict and errors:
        raise ValueError("Performance cannot be realized: " + "; ".join(errors[:6]) + (" …" if len(errors) > 6 else ""))
    out.sort(key=lambda o: (o["track"], o["start_seconds"], o["order"]))
    for item in out:
        item["start_seconds"] = float(item["start_seconds"])
        item["stop_seconds"] = float(item["stop_seconds"])
    return Performed(performance, out, statuses, lanes, errors, vocal, gain)


def summarize(status):
    if status["applicability"] in {"unresolved", "changed"}:
        return "unresolved"
    if status["applicability"] == "historical":
        return "unresolved"
    outcomes = status["outcomes"]
    for name in ("invalid", "unsupported", "approximated", "unqualified"):
        if outcomes.get(name):
            return name
    if outcomes.get("applied"):
        return "applied"
    if outcomes.get("superseded"):
        return "superseded"
    return "unsupported" if status["target"] in VOCAL else "unresolved"


def perform_vocals(project, performance, statuses, errors=None):
    """Vocal directives are realized per sung phrase by the vocal expression package."""
    from . import vocal_expression
    return vocal_expression.resolve(project, performance, statuses, errors)


def notes_for(performed, track_id):
    """Engine notes for one Track: plain Notes when nothing beyond the legacy contract is needed."""
    notes = []
    for item in performed.occurrences:
        if item["track"] != track_id:
            continue
        plain = (not item["offset_ms"] and item["velocity_hd"] is None and not item["lane"] and item["keyswitch"] is None
                 and not item.get("expression"))
        values = dict(beat=item["beat"], duration=item["duration"], pitch=item["key"], velocity=item["velocity"])
        if plain:
            notes.append(Note(**values))
        else:
            extra = {"expression": item["expression"]} if item.get("expression") else {}
            notes.append(PerformedNote(**values, offset_ms=item["offset_ms"], velocity_hd=item["velocity_hd"],
                                       lane=item["lane"], keyswitch=item["keyswitch"], **extra))
    return notes


# Identity ------------------------------------------------------------------------------------------
MIX_FIELDS = ("gain_db", "pan", "bus", "effects", "expression")


def identities(project, raw=None, production_id=None):
    """Separate digests for the authored layers of one manifest. See docs/architecture/performance.md."""
    import hashlib
    from .mia_sound import digest

    value = project.model_dump()
    v2 = value.get("schema_version") == 2
    tracks = value.get("tracks", [])
    composition = {
        "tempo": value["tempo"], "meter": value["meter"], "beats": value["beats"], "key": value["key"],
        "harmony": value["harmony"], "sections": [{k: s[k] for k in ("id", "start", "end")} for s in value["sections"]],
        "tracks": [t["id"] for t in tracks],
        "patterns": value.get("patterns", []), "clips": value.get("clips", []),
        "notes": {t["id"]: t["notes"] for t in tracks if "notes" in t},
        "vocal_lyrics": value.get("vocal_lyrics", []),
        "vocal": [{"id": t["id"], "phrases": [{k: v for k, v in p.items() if k != "retained_take"} for p in t["phrases"]]}
                  for t in value.get("vocal_tracks", [])],
        "vocal_ensembles": [{"id": e["id"], "parts": e["parts"]} for e in value.get("vocal_ensembles", [])],
        "audio": [{k: v for k, v in c.items() if k not in {"gain_db", "fade_in", "fade_out"}} for c in value.get("audio_clips", [])],
    }
    # The Tempo Map moves every event in time, so a render made before a tempo edit is not current (#66: playing along
    # must never present old timing as current). Meter and pickup only number bars and stay out; a composition that
    # authors no Tempo Map keeps its earlier digest.
    if value.get("time"):
        composition["tempo_map"] = value["time"]["tempo"]
    production = {
        "tracks": [{"id": t["id"], **{k: t[k] for k in MIX_FIELDS if k in t}}
                   for t in [*tracks, *value.get("vocal_tracks", []), *value.get("audio_tracks", [])]],
        "audio_clips": [{k: c[k] for k in ("id", "gain_db", "fade_in", "fade_out") if k in c} for c in value.get("audio_clips", [])],
        "vocal_ensembles": [{k: e[k] for k in ("id", "bus", "gain_db") if k in e} for e in value.get("vocal_ensembles", [])],
        "mastering": value["mastering"], "tail_seconds": value["tail_seconds"],
    }
    # Mia 0.10: the production identity is that of the Production a render uses: the selected (or named) one, or
    # Legacy (the Track mix fields, ensemble overrides and mastering above, digest unchanged from 0.9).
    from .production import find as find_production
    chosen_production = find_production(project, production_id)
    if chosen_production is not None:
        production = {"production": chosen_production.model_dump(mode="json"), "audio_clips": production["audio_clips"],
                      "tail_seconds": production["tail_seconds"]}
    instrumentation = {
        "instruments": value["instruments"], "sample_rate": value["sample_rate"], "seed": value["seed"],
        "track_instruments": {t["id"]: t["instrument"] for t in tracks},
        "voices": value.get("voices", []),
        "vocal_voices": {t["id"]: t["voice"] for t in value.get("vocal_tracks", [])},
        "retained_takes": {p["id"]: p.get("retained_take") for t in value.get("vocal_tracks", []) for p in t["phrases"]},
    }
    context = {"title": value["title"], "annotations": value.get("annotations", []),
               "track_context": value.get("track_context", []),
               "names": {t["id"]: t["name"] for t in [*tracks, *value.get("vocal_tracks", []), *value.get("audio_tracks", [])]}}
    result = {
        "manifest": hashlib.sha256(raw).hexdigest() if raw is not None else None,
        "composition": digest(composition), "production": digest(production),
        "instrumentation": digest(instrumentation), "context": digest(context),
        "performances": {p["id"]: digest(p) for p in value.get("performances", [])},
        "selected_performance": value.get("selected_performance") or NEUTRAL,
    }
    if value.get("productions"):
        result["productions"] = {p["id"]: digest(p) for p in value["productions"]}
    result["selected_production"] = chosen_production.id if chosen_production is not None else "legacy"
    return result


def render_dependency(project, performance_id=SELECTED, production_id=None):
    """Digest of exactly what an audio render of one Performance through one Production (the selected one by
    default) depends on in the manifest."""
    from .mia_sound import digest
    ids = identities(project, production_id=production_id)
    resolved = None
    if getattr(project, "schema_version", 1) == 2:
        resolved = perform(project, performance_id, strict=False).digest()
    performance = find(project, performance_id) if getattr(project, "schema_version", 1) == 2 else None
    dependency = {"composition": ids["composition"], "production": ids["production"],
                  "instrumentation": ids["instrumentation"], "performance": performance.id if performance else NEUTRAL,
                  "resolved": resolved}
    if getattr(project, "take_selections", None):
        # Only the takes this render actually selects (0.10): other intents' selections do not outdate it.
        from .composition import execution
        projected = execution(project, performance.id if performance else NEUTRAL)
        takes = sorted((phrase.id, phrase.retained_take) for track in projected.tracks
                       for phrase in getattr(track, "phrases", ()) if getattr(phrase, "expression", None) and phrase.retained_take)
        if takes:
            dependency["expressive_takes"] = takes
    return digest(dependency)
