# SPDX-License-Identifier: GPL-3.0-or-later
"""The one conversion between musical position, elapsed time, sample frames, MIDI ticks and bars.

Canonical musical position is the quarter-note beat. Version 1 (Mia 0.9) supported a single constant tempo and 4/4;
version 2 (Mia 0.12) adds the authored Tempo Map and Meter Map of ``musical_time``. Every consumer that turns beats
into seconds, frames, ticks or bars asks a TimeMap, so no renderer, exporter or view keeps its own tempo formula.

Layers (see docs/architecture/performance.md):

    authored beat  --(Performance beat offsets, decimal)-->  performed beat
    performed beat --seconds()-->  absolute seconds  --(+ Performance millisecond offsets)-->  performed seconds
    performed seconds --frame policy at the execution boundary-->  sample frame or tick

Beat-relative deviations are applied before the beat-to-seconds conversion and millisecond-relative deviations after
it, so beat offsets follow the local tempo and millisecond offsets keep their elapsed-time meaning.

Rounding is not uniform across Mia's historical consumers, and existing renders depend on it. Each execution boundary
therefore names its policy explicitly instead of pretending one rounding exists:

* ``float_round``  sfizz scheduling, vocal phrase placement and render length: Python ``round`` of seconds times rate
  (half to even); for constant tempo exactly ``beat * 60 / tempo * rate`` as before.
* ``decimal_half_up``  Audio Clip placement: exact decimal product, half away from zero.
* ``engine_seconds``  Faust and Surge: seconds handed to DawDreamer, which truncates to a frame.
* ``ticks``  MIDI export: ``round(beat * ppq)`` in beats, independent of tempo.

``ConstantTimeMap`` (the class ``TimeMap`` of version 1) keeps every historical expression operation for operation,
so a composition without an authored Tempo Map stays bit-identical. ``PiecewiseTimeMap`` integrates the Tempo Map
exactly: step segments in rational arithmetic, linear ramps (linear in musical position) by their closed form with
``log1p``/``expm1``; segment start times accumulate as exact rationals, so there is no cumulative drift across segments.
Precision: a ramp's elapsed time carries one binary-float rounding (relative 1e-16); round trips
``beats(seconds(b))`` hold to 1e-9 beats for 20-300 BPM and positions up to 100,000 beats (tests/test_musical_time.py).
At a point's exact position the point's own tempo applies (segments are closed on the left).
"""
import bisect
import hashlib
import json
import math
from dataclasses import dataclass, field
from decimal import Decimal, ROUND_HALF_UP
from fractions import Fraction

VERSION = 2
PPQ = 960
STEP_TOLERANCE_SECONDS = 0.001   # D6: ramps exported as steps stay within 1 ms of the closed form


def exact(value):
    """Exact rational of an authored or computed position: its shortest decimal repr, never its binary expansion."""
    if isinstance(value, Fraction):
        return value
    if isinstance(value, int):
        return Fraction(value)
    if isinstance(value, Decimal):
        return Fraction(value)
    return Fraction(repr(float(value)))


def _decimal(value):
    return Decimal(value.numerator) / Decimal(value.denominator) if isinstance(value, Fraction) else Decimal(str(value))


# ---- Meter ----------------------------------------------------------------------------------------------------------

@dataclass(frozen=True)
class Meter:
    numerator: int
    denominator: int
    groups: tuple
    id: str | None = None

    @property
    def text(self):
        return f"{self.numerator}/{self.denominator}"

    @property
    def bar_beats(self):
        return Fraction(4 * self.numerator, self.denominator)

    @property
    def unit(self):
        """One denominator unit in quarter notes."""
        return Fraction(4, self.denominator)


def parse_meter(text, groups=None, identity=None):
    numerator, denominator = (int(part) for part in text.split("/"))
    from .musical_time import MeterPoint
    point = MeterPoint(id=identity or "m", beat=0, numerator=numerator, denominator=denominator, grouping=groups)
    return Meter(numerator, denominator, tuple(point.groups), identity)


class MeterMap:
    """Bars from meter points on bar lines, with an optional pickup bar numbered 0."""

    def __init__(self, points, pickup=0):
        # points: [(beat, Meter)], the first at beat 0.
        self.pickup = exact(pickup)
        self.segments = []   # (start beat, meter, number of the bar starting there)
        origin, number = (self.pickup, 1)
        first = points[0][1]
        self.segments.append((origin, first, number))
        for position, meter in points[1:]:
            position = exact(position)
            previous_start, previous, previous_number = self.segments[-1]
            number = previous_number + int((position - previous_start) / previous.bar_beats)
            if position == previous_start:     # a change right after the pickup replaces the first segment's meter
                self.segments[-1] = (position, meter, previous_number)
                continue
            self.segments.append((position, meter, number))
        self.starts = [s for s, _, _ in self.segments]

    @classmethod
    def constant(cls, text="4/4"):
        return cls([(0, parse_meter(text))])

    def meter_at(self, beat):
        b = exact(beat)
        if b < self.pickup:
            return self.segments[0][1]
        return self.segments[max(0, bisect.bisect_right(self.starts, b) - 1)][1]

    def bar_of(self, beat):
        """(bar number, bar start beat, bar length, offset in the bar) of a position; the pickup is bar 0, whose pulses
        align to its end as the last part of a full bar."""
        b = exact(beat)
        if b < self.pickup:
            meter = self.segments[0][1]
            return 0, Fraction(0), self.pickup, b + meter.bar_beats - self.pickup, meter
        start, meter, number = self.segments[max(0, bisect.bisect_right(self.starts, b) - 1)]
        index = int((b - start) // meter.bar_beats)
        bar_start = start + index * meter.bar_beats
        return number + index, bar_start, meter.bar_beats, b - bar_start, meter

    def position(self, bar, offset=0):
        """The beat of an offset (quarter notes) into a bar; bar 0 is the pickup."""
        offset = exact(offset)
        if bar == 0:
            if not self.pickup:
                raise ValueError("This composition has no pickup bar")
            meter = self.segments[0][1]
            return offset - (meter.bar_beats - self.pickup)
        for start, meter, number in reversed(self.segments):
            if bar >= number:
                return start + (bar - number) * meter.bar_beats + offset
        raise ValueError(f"Bar {bar} does not exist")

    def bar_lines(self, start, end):
        """Bar start positions in [start, end]."""
        lo, hi = exact(start), exact(end)
        lines = [Fraction(0)] if self.pickup and lo <= 0 <= hi else []
        for i, (segment, meter, _) in enumerate(self.segments):
            stop = self.segments[i + 1][0] if i + 1 < len(self.segments) else None
            position = segment
            if position < lo:
                position += math.ceil((lo - position) / meter.bar_beats) * meter.bar_beats
            while position <= hi and (stop is None or position < stop):
                lines.append(position)
                position += meter.bar_beats
        return sorted(set(lines))

    def grid(self, start, end, division):
        """Grid positions in [start, end): "bar", "beat" (denominator units), "group" (accent groups) or a step in
        quarter notes (1/2 for eighths, 1/3 for eighth triplets), counted from each bar's start; a pickup bar aligns
        to its end as the last part of a full bar. A grid is a reference for editing, never authored material."""
        lo, hi = exact(start), exact(end)
        out = set()
        bars = self.bar_lines(max(Fraction(0), lo - 512), hi)
        for bar_start in bars:
            number, first, length, _, meter = self.bar_of(bar_start)
            if first + length <= lo or first >= hi:
                continue
            virtual = first + length - meter.bar_beats      # equals first except in a pickup
            if division in ("bar", "beat", "group"):
                steps = ([meter.bar_beats] if division == "bar" else [meter.unit] * meter.numerator if division == "beat"
                         else [g * meter.unit for g in meter.groups])
                position, positions = virtual, []
                for step in steps:
                    positions.append(position)
                    position += step
            else:
                step = exact(division)
                if step <= 0:
                    raise ValueError("A grid step must be positive")
                positions = [virtual + k * step for k in range(int(math.ceil(meter.bar_beats / step)))]
            out.update(p for p in positions if first <= p < first + length and lo <= p < hi)
        return sorted(out)

    def accents(self, start, end):
        """(beat, "strong" | "medium") at every group start in [start, end): the bar's first group is strong."""
        out = []
        for position in self.grid(start, end, "group"):
            _, bar_start, length, _, meter = self.bar_of(position)
            out.append((position, "strong" if position == bar_start + length - meter.bar_beats else "medium"))
        return out

    def label(self, beat):
        """Bar.beat.subdivision text (1-based beat in denominator units). Display rounding never shows a full beat as a
        remainder: a position that rounds up to the next beat is labelled as that beat, whose bar, meter or pickup
        boundary then applies. The canonical position is unchanged."""
        b = exact(beat)
        number, _, _, offset, meter = self.bar_of(b)
        index = offset / meter.unit
        whole = int(index)
        rest = Fraction(index - whole)
        # A musical subdivision (down to 1/64 or a triplet of 1/32) when the offset lies on one, else three decimals.
        musical = next((r for r in (Fraction(round(rest * d), d) for d in (64, 96)) if abs(r - rest) < Fraction(1, 10**6)), None)
        shown = musical if musical is not None else Fraction(round(rest * 1000), 1000)
        if shown >= 1:
            return self.label(b + (whole + 1 - index) * meter.unit)
        if musical is None:
            text = f"{float(shown):.3f}".lstrip("0")
            return f"{number}.{whole + 1}" + (f"+{text}" if shown else "")
        return f"{number}.{whole + 1}" + (f"+{musical}" if musical else "")

    def describe(self):
        return {"pickup": str(self.pickup), "meters": [{"beat": str(s), "meter": m.text, "groups": list(m.groups),
                                                        "first_bar": n, "id": m.id} for s, m, n in self.segments]}


# ---- Constant tempo (version 1 arithmetic) ---------------------------------------------------------------------------

@dataclass(frozen=True)
class TimeMap:
    """Constant tempo. Every expression is the historical one, so constant compositions stay bit-identical."""
    tempo: float
    sample_rate: int = 48000
    meter: str = "4/4"
    meters: MeterMap | None = field(default=None, compare=False)

    def __post_init__(self):
        if self.meters is None:
            object.__setattr__(self, "meters", MeterMap.constant(self.meter))

    constant_tempo = True

    @classmethod
    def of(cls, project, sample_rate=None):
        """The composition's TimeMap: constant unless it authors a non-constant Tempo Map."""
        rate = sample_rate or getattr(project, "sample_rate", 48000)
        time = getattr(project, "time", None)
        if time is None:
            return cls(project.tempo, rate, getattr(project, "meter", "4/4"))
        meters = MeterMap([(p.beat, Meter(p.numerator, p.denominator, tuple(p.groups), p.id)) for p in time.meter], time.pickup)
        if len(time.tempo) == 1:
            return cls(project.tempo, rate, project.meter, meters)
        return PiecewiseTimeMap.build(time, rate, project.meter, meters)

    def with_rate(self, rate):
        import dataclasses
        return self if rate == self.sample_rate else dataclasses.replace(self, sample_rate=rate)

    # Absolute time -------------------------------------------------------------------------------
    def seconds(self, beat):
        """Seconds of a (performed) beat position; identical to the historical inline formula."""
        return beat * 60 / self.tempo

    def beats(self, seconds):
        return seconds * self.tempo / 60

    def seconds_decimal(self, beat):
        """Exact decimal seconds (Performance projection), as Decimal(beat) * 60 / Decimal(tempo)."""
        return Decimal(str(beat)) * 60 / Decimal(str(self.tempo))

    def beats_decimal(self, seconds):
        return Decimal(str(seconds)) * Decimal(str(self.tempo)) / 60

    def duration_seconds(self, beat, duration):
        """Elapsed seconds of a musical interval starting at ``beat``."""
        return duration * 60 / self.tempo

    def interval_beats(self, beat, seconds):
        """The musical length that ``seconds`` of elapsed time covers from ``beat``."""
        return seconds * self.tempo / 60

    def performed_seconds(self, beat, offset_ms=0):
        """Seconds after applying a millisecond deviation after the beat conversion."""
        value = self.seconds(beat)
        return value + offset_ms / 1000 if offset_ms else value

    def tempo_at(self, beat):
        return float(self.tempo)

    def beats_of_frames(self, frames, rate=None):
        """Musical position of each sample frame (automation evaluation)."""
        import numpy as np
        return np.arange(frames, dtype=np.float64) / (rate or self.sample_rate) * self.tempo / 60

    # Execution boundaries -----------------------------------------------------------------------
    def frame_float_round(self, beat, offset_ms=0):
        """sfizz and vocal placement: round(beat * 60 / tempo * rate), half to even."""
        if offset_ms:
            return round(self.performed_seconds(beat, offset_ms) * self.sample_rate)
        return round(beat * 60 / self.tempo * self.sample_rate)

    def frame_decimal_half_up(self, beat):
        """Audio Clip placement with exact decimal arithmetic, half away from zero."""
        frame = Decimal(str(beat)) * 60 * self.sample_rate / Decimal(str(self.tempo))
        return int(frame.to_integral_value(rounding=ROUND_HALF_UP))

    def engine_frame(self, seconds):
        """The frame DawDreamer schedules a MIDI event at: it truncates seconds times rate."""
        return math.floor(seconds * self.sample_rate)

    def length_frames(self, seconds):
        """Render length in frames (historical round of float seconds)."""
        return round(seconds * self.sample_rate)

    def beat_of_frame(self, frame):
        return self.beats(frame / self.sample_rate)

    @staticmethod
    def ticks(beat, ppq=PPQ):
        return round(beat * ppq)

    # Meter ----------------------------------------------------------------------------------------
    def meter_at(self, beat):
        return self.meters.meter_at(beat)

    def bar_of(self, beat):
        number, start, length, offset, meter = self.meters.bar_of(beat)
        return {"bar": number, "bar_start": float(start), "bar_beats": float(length), "offset": float(offset),
                "meter": meter.text, "label": self.meters.label(beat)}

    def position(self, bar, offset=0):
        return float(self.meters.position(bar, offset))

    def grid(self, start, end, division):
        return [float(b) for b in self.meters.grid(start, end, division)]

    def bar_lines(self, start, end):
        return [float(b) for b in self.meters.bar_lines(start, end)]

    # Tempo segments and identity ------------------------------------------------------------------
    def segments(self, start=0, end=None):
        return [{"start": float(start), "end": None if end is None else float(end), "bpm": float(self.tempo), "end_bpm": None}]

    def tempo_slice(self, start, end):
        """The tempo over [start, end), rebased to 0: what a locally synthesised phrase depends on."""
        return [{"beat": "0", "bpm": repr(float(self.tempo))}]

    def tempo_identity(self):
        """None for constant tempo: stage identities keep the historical ``tempo`` key."""
        return None

    def tempo_steps(self, start, end, ppq=PPQ, tolerance=STEP_TOLERANCE_SECONDS):
        """Step tempos for a consumer without ramps (MIDI, USTX): ([(tick from start, quarter BPM)], max error s)."""
        return [(0, float(self.tempo))], 0.0

    def describe(self):
        return {"version": VERSION, "kind": "constant", "tempo": self.tempo, "meter": self.meter,
                "sample_rate": self.sample_rate, "meters": self.meters.describe(),
                "boundaries": {"sfizz": "float_round", "vocal": "float_round", "audio_clip": "decimal_half_up",
                               "faust": "engine_seconds (DawDreamer truncates)",
                               "surge": "engine_seconds (DawDreamer truncates)", "midi": f"ticks round(beat*{PPQ})"}}


ConstantTimeMap = TimeMap


# ---- Variable tempo -----------------------------------------------------------------------------------------------------

@dataclass(frozen=True)
class Segment:
    start: Fraction          # beat
    end: Fraction | None     # beat (None: holds to the end)
    tempo: Fraction          # quarter BPM at start
    end_tempo: Fraction | None   # quarter BPM at end for a linear ramp, else None
    seconds: Fraction        # elapsed seconds at start (exact sum of earlier segments)

    @property
    def slope(self):
        """Tempo change per beat (BPM per quarter note) of a ramp, else 0."""
        return 0 if self.end_tempo is None else (self.end_tempo - self.tempo) / (self.end - self.start)

    def elapsed(self, beats):
        """Seconds from the segment start to ``beats`` (Fraction) into it."""
        if self.end_tempo is None or self.slope == 0:
            return beats * 60 / self.tempo
        k = float(self.slope)
        return Fraction(60 / k * math.log1p(k * float(beats) / float(self.tempo)))

    def covered(self, seconds):
        """Beats into the segment reached after ``seconds`` (float) of elapsed time."""
        if self.end_tempo is None or self.slope == 0:
            return exact(seconds) * self.tempo / 60
        k = float(self.slope)
        return Fraction(float(self.tempo) / k * math.expm1(k * float(seconds) / 60))

    def tempo_at(self, beats):
        return self.tempo + self.slope * beats


@dataclass(frozen=True)
class PiecewiseTimeMap(TimeMap):
    """A Tempo Map with steps and linear ramps. ``tempo`` is the initial (header) tempo."""
    parts: tuple = ()
    points: tuple = ()

    constant_tempo = False

    @classmethod
    def build(cls, time, rate, meter, meters):
        parts, elapsed = [], Fraction(0)
        for point, following in zip(time.tempo, [*time.tempo[1:], None]):
            start = exact(point.beat)
            end = None if following is None else exact(following.beat)
            ramp = following.quarter_bpm if (following is not None and point.transition == "linear") else None
            segment = Segment(start, end, point.quarter_bpm, ramp, elapsed)
            parts.append(segment)
            if end is not None:
                elapsed += segment.elapsed(end - start)
        canonical = tuple((p.id, repr(float(exact(p.beat))), repr(float(p.quarter_bpm)), p.transition) for p in time.tempo)
        return cls(float(time.tempo[0].quarter_bpm), rate, meter, meters, tuple(parts), canonical)

    def __post_init__(self):
        super().__post_init__()
        object.__setattr__(self, "_starts", [p.start for p in self.parts])
        object.__setattr__(self, "_times", [p.seconds for p in self.parts])

    def _segment_at_beat(self, b):
        return self.parts[max(0, bisect.bisect_right(self._starts, b) - 1)]

    def _segment_at_seconds(self, s):
        return self.parts[max(0, bisect.bisect_right(self._times, s) - 1)]

    def seconds_exact(self, beat):
        b = exact(beat)
        if b < 0:   # before the arrangement: the first tempo extends backwards (offsets before beat 0)
            return b * 60 / self.parts[0].tempo
        segment = self._segment_at_beat(b)
        return segment.seconds + segment.elapsed(b - segment.start)

    def seconds(self, beat):
        return float(self.seconds_exact(beat))

    def beats_exact(self, seconds):
        s = exact(seconds)
        if s < 0:
            return s * self.parts[0].tempo / 60
        segment = self._segment_at_seconds(s)
        return segment.start + segment.covered(s - segment.seconds)

    def beats(self, seconds):
        return float(self.beats_exact(seconds))

    def seconds_decimal(self, beat):
        return _decimal(self.seconds_exact(beat))

    def beats_decimal(self, seconds):
        return _decimal(self.beats_exact(seconds))

    def duration_seconds(self, beat, duration):
        start = exact(beat)
        return float(self.seconds_exact(start + exact(duration)) - self.seconds_exact(start))

    def interval_beats(self, beat, seconds):
        start = exact(beat)
        return float(self.beats_exact(self.seconds_exact(start) + exact(seconds)) - start)

    def tempo_at(self, beat):
        b = exact(beat)
        segment = self._segment_at_beat(max(b, Fraction(0)))
        return float(segment.tempo_at(max(b, Fraction(0)) - segment.start))

    def beats_of_frames(self, frames, rate=None):
        import numpy as np
        rate = rate or self.sample_rate
        seconds = np.arange(frames, dtype=np.float64) / rate
        out = np.empty(frames, dtype=np.float64)
        times = np.array([float(p.seconds) for p in self.parts])
        # Frames are in time order: each segment owns one contiguous slice (O(frames + segments)).
        edges = np.searchsorted(seconds, times[1:], side="left")
        bounds = np.concatenate([[0], edges, [frames]])
        for segment, lo, hi in zip(self.parts, bounds[:-1], bounds[1:]):
            if hi <= lo:
                continue
            local = seconds[lo:hi] - float(segment.seconds)
            if segment.end_tempo is None or segment.slope == 0:
                out[lo:hi] = float(segment.start) + local * float(segment.tempo) / 60
            else:
                k = float(segment.slope)
                out[lo:hi] = float(segment.start) + float(segment.tempo) / k * np.expm1(k * local / 60)
        return out

    def frame_float_round(self, beat, offset_ms=0):
        return round(self.performed_seconds(beat, offset_ms) * self.sample_rate)

    def frame_decimal_half_up(self, beat):
        frame = self.seconds_decimal(beat) * self.sample_rate
        return int(frame.to_integral_value(rounding=ROUND_HALF_UP))

    def segments(self, start=0, end=None):
        lo, hi = exact(start), None if end is None else exact(end)
        out = []
        for p in self.parts:
            if (p.end is not None and p.end <= lo) or (hi is not None and p.start >= hi):
                continue
            out.append({"start": float(p.start), "end": None if p.end is None else float(p.end),
                        "bpm": float(p.tempo), "end_bpm": None if p.end_tempo is None else float(p.end_tempo)})
        return out

    def tempo_slice(self, start, end):
        """The tempo over [start, end) rebased to 0. Equal slices mean equal local timing, wherever the span lies."""
        lo, hi = exact(start), exact(end)
        rows = []
        for p in self.parts:
            if (p.end is not None and p.end <= lo) or p.start >= hi:
                continue
            at = max(p.start, lo)
            row = {"beat": str(at - lo), "bpm": repr(float(p.tempo_at(at - p.start)))}
            if p.end_tempo is not None:
                row["slope"] = repr(float(p.slope))
            rows.append(row)
        return rows

    def tempo_steps(self, start, end, ppq=PPQ, tolerance=STEP_TOLERANCE_SECONDS):
        """Steps for a consumer that only has step tempos (MIDI, OpenUtau USTX), relative to ``start``.

        A ramp is divided at tick boundaries into equal parts, doubling the count until the largest timing error of
        the step model against the closed form is below ``tolerance`` (or every part is one tick). Each step tempo is
        chosen so that its part takes exactly the ramp's elapsed time, so part boundaries carry no error and nothing
        accumulates. Returns the rows and the measured maximum error in seconds."""
        lo, hi = exact(start), exact(end)
        tick = Fraction(1, ppq)
        snap = lambda b: lo + Fraction(round((b - lo) * ppq), ppq)
        rows, worst = [], 0.0
        for p in self.parts:
            if (p.end is not None and p.end <= lo) or p.start >= hi:
                continue
            a, b = max(p.start, lo), hi if p.end is None else min(p.end, hi)
            if p.end_tempo is None or p.slope == 0:
                rows.append((round((a - lo) * ppq), float(p.tempo_at(a - p.start))))
                continue
            count = 1
            while True:
                edges = sorted({snap(a + (b - a) * i / count) for i in range(count)} | {b})
                parts, error = [], 0.0
                for x, y in zip(edges, edges[1:]):
                    if y <= x:
                        continue
                    t0 = self.seconds_exact(x)
                    bpm = 60 * (y - x) / (self.seconds_exact(y) - t0)
                    for f in (Fraction(1, 4), Fraction(1, 2), Fraction(3, 4)):
                        at = x + (y - x) * f
                        error = max(error, abs(float(t0 + (at - x) * 60 / bpm - self.seconds_exact(at))))
                    parts.append((round((x - lo) * ppq), float(bpm)))
                if error < tolerance or (b - a) / count <= tick:
                    break
                count *= 2
            rows.extend(parts)
            worst = max(worst, error)
        merged = []
        for row in rows:
            if not merged or merged[-1][1] != row[1]:
                merged.append(row)
        return merged, worst

    def tempo_identity(self):
        return hashlib.sha256(json.dumps(self.points, separators=(",", ":")).encode()).hexdigest()

    def describe(self):
        value = super().describe()
        value.update(kind="piecewise", tempo_points=[{"id": i, "beat": b, "quarter_bpm": t, "transition": tr}
                                                      for i, b, t, tr in self.points],
                     segments=self.segments(), tempo_identity=self.tempo_identity())
        return value


def frame_beats(frames, rate, tempo):
    """Musical position of each sample frame. ``tempo`` is a TimeMap or (historical callers) a constant BPM."""
    if isinstance(tempo, TimeMap):
        return tempo.beats_of_frames(frames, rate)
    import numpy as np
    return np.arange(frames, dtype=np.float64) / rate * tempo / 60


def synthesis_tempo(project):
    """What a vocal renderer receives as ``tempo``: the header BPM under constant tempo (the historical request and
    take identity), otherwise the TimeMap, from which a sung phrase takes its own rebased tempo slice."""
    time_map = TimeMap.of(project)
    return time_map.tempo if time_map.constant_tempo else time_map


def performed_beat(time_map, beat, offset_ms):
    """Musical position after a millisecond deviation (applied in elapsed time, after the beat conversion)."""
    if not offset_ms:
        return beat
    if time_map.constant_tempo:
        return beat + time_map.beats(offset_ms / 1000)       # historical expression
    return time_map.beats(time_map.seconds(beat) + offset_ms / 1000)


def _signature(quarters):
    """A MIDI time signature (numerator, denominator) for a bar of ``quarters`` quarter notes."""
    for denominator in (4, 8, 16, 32):
        numerator = quarters * denominator / 4
        if numerator.denominator == 1 and 1 <= numerator <= 255:
            return int(numerator), denominator
    raise ValueError(f"A bar of {quarters} quarter notes has no MIDI time signature")


def midi_meta(time_map, end, ppq=PPQ):
    """Tempo and time-signature meta events for a MIDI projection, with what was approximated.

    Returns (events, report): events are (tick, "set_tempo", microseconds) and (tick, "time_signature", (n, d)),
    in tick order. Constant tempo in 4/4 without a pickup gives exactly the historical pair at tick 0. Ramps
    become steps (D6); each step's integer microseconds are chosen against the accumulated MIDI time, so rounding
    never drifts. The report holds the measured largest timing error against the closed form."""
    events, limitations = [], []
    if time_map.constant_tempo:
        import mido
        events.append((0, "set_tempo", mido.bpm2tempo(time_map.tempo)))
        error = 0.0
    else:
        steps, _ = time_map.tempo_steps(0, end, ppq)
        boundaries = [tick for tick, _ in steps] + [round(exact(end) * ppq)]
        midi_time, error = Fraction(0), 0.0
        for (tick, _), following in zip(steps, boundaries[1:]):
            quarters = Fraction(following - tick, ppq)
            target = time_map.seconds_exact(Fraction(following, ppq))
            micro = max(1, round((target - midi_time) * 1_000_000 / quarters)) if quarters else round(60_000_000 / time_map.tempo_at(tick / ppq))
            micro = min(micro, 0xFFFFFF)
            events.append((tick, "set_tempo", micro))
            for f in (0, Fraction(1, 4), Fraction(1, 2), Fraction(3, 4)):
                at = Fraction(tick, ppq) + quarters * f
                modelled = midi_time + quarters * f * micro / 1_000_000
                error = max(error, abs(float(modelled - time_map.seconds_exact(at))))
            midi_time += quarters * micro / 1_000_000
        if any(s["end_bpm"] is not None for s in time_map.segments()):
            limitations.append(f"Tempo ramps are written as {len(steps)} MIDI tempo steps; the largest measured timing "
                               f"difference from the authored ramp is {error * 1000:.3f} ms")
    meters = time_map.meters
    pickup = meters.pickup
    for index, (start, meter, _) in enumerate(meters.segments):
        if index == 0 and pickup:
            n, d = _signature(pickup)
            events.append((0, "time_signature", (n, d)))
            limitations.append(f"The {float(pickup):g}-quarter pickup is written as a bar of {n}/{d} before bar 1; "
                               "MIDI has no pickup, so other software numbers it as bar 1")
            start = pickup
        if meter.denominator not in (1, 2, 4, 8, 16, 32):
            raise ValueError(f"MIDI cannot represent the meter {meter.text}")
        events.append((round(start * ppq), "time_signature", (meter.numerator, meter.denominator)))
    if any(len(set(m.groups)) > 1 for _, m, _ in meters.segments):
        limitations.append("Irregular accent groupings (such as 2+2+3) are not represented in MIDI time signatures")
    order = {"set_tempo": 0, "time_signature": 1}
    events.sort(key=lambda e: (e[0], order[e[1]]))
    return events, {"max_timing_error_seconds": error, "limitations": limitations}


def of_value(value):
    """The TimeMap of a serialized composition (a dict), as composition operations hold it."""
    from types import SimpleNamespace
    from .musical_time import MusicalTime
    time = MusicalTime.model_validate(value["time"]) if value.get("time") else None
    return TimeMap.of(SimpleNamespace(tempo=value["tempo"], meter=value.get("meter", "4/4"), time=time,
                                      sample_rate=value.get("sample_rate", 48000)))


def of_view(view, sample_rate=48000):
    """The TimeMap of a musical view (``musical_view.view``): its header tempo and meter and, if any, its ``time``."""
    from types import SimpleNamespace
    from .musical_time import MusicalTime
    time = MusicalTime.model_validate(view["time"]) if view.get("time") else None
    return TimeMap.of(SimpleNamespace(tempo=view["tempo"], meter=view.get("meter", "4/4"), time=time,
                                      sample_rate=sample_rate))
