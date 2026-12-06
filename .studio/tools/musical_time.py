# SPDX-License-Identifier: GPL-3.0-or-later
"""Authored musical time (Mia 0.12): the optional Tempo Map and Meter Map of a v2 composition.

Canonical musical position stays the quarter-note beat. Bars, beats in a bar, subdivisions, MIDI ticks, seconds and
sample frames are projections of it through ``timemap.TimeMap``; none is stored for authored material.

* A tempo point states its value in a reference unit (``unit``, default the quarter note). Its tempo holds from its
  position until the next point (``transition: step``), or changes linearly *in musical position* until the next
  point's tempo (``transition: linear``). Linear in musical position is not linear in elapsed time: the elapsed time of
  a ramp is the closed-form integral ``60 L / (t1 - t0) * ln(t(b) / t0)``. The last point is always a step and its
  tempo holds after it. Ranges are checked on the quarter-note tempo, at both ends of a ramp.
* A meter point starts a bar. Meter changes sit on bar lines of the meter before them, so changing meter relabels
  bars but never moves material. ``grouping`` divides the bar into accent groups in denominator units (7/8 as 2+2+3);
  the first group is strong and the start of every other group is medium.
* ``pickup`` is an optional anacrusis of that many quarter notes before bar 1; it is numbered bar 0.

A composition without ``time`` keeps the header tempo and meter: constant tempo, no pickup, and the historical
arithmetic of TimeMap version 1. ``time`` is never written into a composition that does not author it.
"""
from fractions import Fraction
from typing import Annotated, Literal

from pydantic import Field, StringConstraints, model_validator

from .model import Strict

EntityId = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$")]
MeterText = Annotated[str, StringConstraints(pattern=r"^[1-9][0-9]?/(1|2|4|8|16|32)$")]

# A reference unit in quarter notes: a dotted quarter is 3/2 quarter notes, so 60 dotted quarters per minute is 90 BPM.
UNITS = {"1/2": Fraction(2), "3/4": Fraction(3), "1/4": Fraction(1), "3/8": Fraction(3, 2), "1/8": Fraction(1, 2),
         "3/16": Fraction(3, 4), "1/16": Fraction(1, 4)}
MINIMUM_BPM, MAXIMUM_BPM = 20.0, 300.0   # quarter notes per minute, exclusive as the historical header tempo


def exact(value):
    """The exact rational of an authored decimal (its shortest repr), never of its binary float."""
    return Fraction(repr(float(value))) if not isinstance(value, (int, Fraction)) else Fraction(value)


class TempoPoint(Strict):
    id: EntityId
    beat: float = Field(ge=0, strict=True)
    bpm: float = Field(gt=0, le=1200)
    unit: Literal["1/2", "3/4", "1/4", "3/8", "1/8", "3/16", "1/16"] = Field(default="1/4", exclude_if=lambda v: v == "1/4")
    transition: Literal["step", "linear"] = Field(default="step", exclude_if=lambda v: v == "step")

    @property
    def quarter_bpm(self):
        """The tempo in quarter notes per minute, exact."""
        return exact(self.bpm) * UNITS[self.unit]


class MeterPoint(Strict):
    id: EntityId
    beat: float = Field(ge=0, strict=True)
    numerator: int = Field(strict=True, ge=1, le=64)
    denominator: Literal[1, 2, 4, 8, 16, 32]
    grouping: list[int] | None = Field(default=None, min_length=1, max_length=64, exclude_if=lambda v: v is None)

    @model_validator(mode="after")
    def grouping_fills_the_bar(self):
        if self.grouping is not None and (sum(self.grouping) != self.numerator or min(self.grouping) < 1):
            raise ValueError(f"The grouping of {self.text} must add up to {self.numerator}")
        return self

    @property
    def text(self):
        return f"{self.numerator}/{self.denominator}"

    @property
    def bar_beats(self):
        """Bar length in quarter notes, exact."""
        return Fraction(4 * self.numerator, self.denominator)

    @property
    def groups(self):
        """Accent groups in denominator units: authored, or the conventional default for the meter."""
        if self.grouping is not None:
            return list(self.grouping)
        n = self.numerator
        if self.denominator >= 8 and n % 3 == 0 and n > 3:
            return [3] * (n // 3)                       # compound: 6/8, 9/8, 12/8
        if self.denominator >= 8 and n in (5, 7, 11, 13):
            return [2] * ((n - 3) // 2) + [3]           # asymmetric default 2+...+3; author 3+2+2 explicitly
        return [1] * n                                  # simple: every beat its own group


class MusicalTime(Strict):
    tempo: list[TempoPoint] = Field(min_length=1, max_length=4096)
    meter: list[MeterPoint] = Field(min_length=1, max_length=1024)
    pickup: float = Field(default=0, ge=0, strict=True, exclude_if=lambda v: v == 0)

    @model_validator(mode="after")
    def coherent(self):
        identities = [p.id for p in self.tempo] + [p.id for p in self.meter]
        if len(identities) != len(set(identities)):
            raise ValueError("Duplicate tempo or meter point identity")
        if self.tempo[0].beat != 0 or self.meter[0].beat != 0:
            raise ValueError("The first tempo point and the first meter point lie at beat 0")
        for kind, points in (("tempo", self.tempo), ("meter", self.meter)):
            if any(b.beat <= a.beat for a, b in zip(points, points[1:])):
                raise ValueError(f"{kind.capitalize()} points must lie at strictly increasing positions")
        for point in self.tempo:
            if not MINIMUM_BPM < point.quarter_bpm < MAXIMUM_BPM:
                raise ValueError(f"Tempo point {point.id} is {float(point.quarter_bpm):g} quarter notes per minute; "
                                 f"the range is {MINIMUM_BPM:g} to {MAXIMUM_BPM:g} (exclusive)")
        if self.tempo[-1].transition != "step":
            raise ValueError("The last tempo point cannot start a transition: its tempo holds to the end. Set the tempo point where the ramp arrives first")
        pickup = exact(self.pickup)
        if pickup and pickup >= self.meter[0].bar_beats:
            raise ValueError("A pickup must be shorter than a bar of the first meter")
        # Meter changes lie on bar lines of the meter before them, counted from the pickup.
        origin = pickup
        for previous, point in zip(self.meter, self.meter[1:]):
            offset = exact(point.beat) - origin
            at_pickup_end = offset == 0 and previous is self.meter[0] and pickup
            if (offset <= 0 and not at_pickup_end) or offset % previous.bar_beats:
                raise ValueError(f"Meter change {point.id} at beat {point.beat:g} does not lie on a bar line of {previous.text}")
            origin = exact(point.beat)
        return self

    def constant_equivalent(self, tempo, meter):
        """Whether this map says nothing beyond the header's constant tempo, meter and no pickup."""
        return (len(self.tempo) == 1 and self.tempo[0].unit == "1/4" and float(self.tempo[0].quarter_bpm) == float(tempo)
                and len(self.meter) == 1
                and self.meter[0].text == meter and self.meter[0].grouping is None and not self.pickup)


def validate_against_project(time, project):
    """Header agreement and arrangement bounds; called by the v2 composition validator."""
    first = time.tempo[0]
    if float(first.quarter_bpm) != float(project.tempo):
        raise ValueError("The first tempo point must equal the header tempo (quarter notes per minute)")
    if time.meter[0].text != project.meter:
        raise ValueError("The first meter point must equal the header meter")
    end = exact(project.beats)
    for point in [*time.tempo[1:], *time.meter[1:]]:
        if exact(point.beat) >= end:
            raise ValueError(f"Point {point.id} lies at or after the end of the arrangement (beat {project.beats:g})")
    if exact(time.pickup) >= end:
        raise ValueError("The pickup is longer than the arrangement")
