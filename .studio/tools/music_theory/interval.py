# SPDX-License-Identifier: GPL-3.0-or-later
"""Interval size (semitones) and interval spelling (generic number with quality) as distinct concepts."""
from pydantic import BaseModel, ConfigDict

from .pitch import LETTERS, Spelling

# Simple interval sizes, in semitones, of the perfect or major form of each generic number (unison..seventh).
PERFECT_OR_MAJOR = (0, 2, 4, 5, 7, 9, 11)
PERFECT_NUMBERS = {1, 4, 5}


class IntervalSize(BaseModel):
    """A directed distance between two pitch numbers, independent of notation."""
    model_config = ConfigDict(extra="forbid", frozen=True)
    semitones: int

    @property
    def direction(self) -> str:
        return "up" if self.semitones > 0 else "down" if self.semitones < 0 else "unison"

    @property
    def interval_class(self) -> int:
        """Unordered pitch-class interval 0..6 (octave and inversion equivalent)."""
        value = abs(self.semitones) % 12
        return min(value, 12 - value)

    @property
    def compound(self) -> bool:
        return abs(self.semitones) > 12

    def describe(self):
        return {"semitones": self.semitones, "direction": self.direction, "interval_class": self.interval_class,
                "simple_semitones": abs(self.semitones) % 12 if abs(self.semitones) != 12 else 12,
                "compound": self.compound}


def spelled_interval(lower: Spelling, upper: Spelling) -> str | None:
    """Name the interval between two spelled pitches with octaves, e.g. 'M3', 'P5', 'A4', 'd5', 'm10'.

    Two pitches with the same semitone distance can have different spelled intervals (A4 and d5)."""
    if lower.midi is None or upper.midi is None or upper.midi < lower.midi:
        return None
    steps = (upper.octave * 7 + LETTERS.index(upper.letter)) - (lower.octave * 7 + LETTERS.index(lower.letter))
    if steps < 0:
        return None
    number = steps + 1
    simple = steps % 7
    expected = PERFECT_OR_MAJOR[simple] + 12 * (steps // 7)
    deviation = (upper.midi - lower.midi) - expected
    if simple + 1 in PERFECT_NUMBERS:
        quality = {-2: "dd", -1: "d", 0: "P", 1: "A", 2: "AA"}.get(deviation)
    else:
        quality = {-3: "dd", -2: "d", -1: "m", 0: "M", 1: "A", 2: "AA"}.get(deviation)
    return None if quality is None else f"{quality}{number}"


def contour(pitches) -> str:
    """Parsons code of successive pitch movements: U (up), D (down), R (repeat)."""
    return "".join("U" if b > a else "D" if b < a else "R" for a, b in zip(pitches, pitches[1:]))
