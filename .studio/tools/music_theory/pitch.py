# SPDX-License-Identifier: GPL-3.0-or-later
"""Pitch numbers, pitch classes, spellings and nominal frequencies."""
import re
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

Letter = Literal["C", "D", "E", "F", "G", "A", "B"]
LETTERS: tuple[str, ...] = ("C", "D", "E", "F", "G", "A", "B")
NATURAL_CLASS = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}
ACCIDENTALS = {"bb": -2, "b": -1, "": 0, "#": 1, "##": 2}
# Neutral display names for pitch classes when no spelling has been authored or derived from a key.
CLASS_NAMES = ("C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B")


def pitch_class(midi: int) -> int:
    """Pitch class of a MIDI note number under octave equivalence (0 = C)."""
    return midi % 12


def nominal_frequency(midi: float, reference_hz: float = 440.0) -> float:
    """Frequency that a MIDI note number denotes in 12-tone equal temperament with A4 (MIDI 69) at the reference.

    This is the intended frequency of an authored pitch, not a measurement of any audio."""
    return reference_hz * 2 ** ((midi - 69) / 12)


def cents_between(frequency: float, reference: float) -> float:
    import math
    return 1200 * math.log2(frequency / reference)


class Spelling(BaseModel):
    """A notated pitch name: letter, chromatic alteration and optional octave (scientific pitch notation)."""
    model_config = ConfigDict(extra="forbid", frozen=True)
    letter: Letter
    alter: int = Field(default=0, ge=-2, le=2)
    octave: int | None = None

    @property
    def pitch_class(self) -> int:
        return (NATURAL_CLASS[self.letter] + self.alter) % 12

    @property
    def midi(self) -> int | None:
        if self.octave is None:
            return None
        return 12 * (self.octave + 1) + NATURAL_CLASS[self.letter] + self.alter

    def __str__(self):
        sign = {-2: "bb", -1: "b", 0: "", 1: "#", 2: "##"}[self.alter]
        return f"{self.letter}{sign}{'' if self.octave is None else self.octave}"


SPELLING = re.compile(r"^([A-Ga-g])(bb|b|##|#)?(-?\d+)?$")


def parse_spelling(text: str) -> Spelling | None:
    """Parse names such as 'Bb', 'F#4' or 'C##3'. Returns None for anything else."""
    match = SPELLING.fullmatch(text.strip()) if isinstance(text, str) else None
    if not match:
        return None
    return Spelling(letter=match[1].upper(), alter=ACCIDENTALS[match[2] or ""],
                    octave=int(match[3]) if match[3] is not None else None)


def spell_in_scale(midi: int, tonic: Spelling, scale_steps: tuple[int, ...]) -> Spelling | None:
    """Spell a MIDI pitch as a degree of a seven-step scale on the tonic, if it is a scale member.

    Each scale degree takes the next letter name after the tonic, which is the conventional diatonic
    spelling. Chromatic pitches outside the scale return None rather than an arbitrary enharmonic."""
    if len(scale_steps) != 7:
        return None
    offset = (midi - tonic.pitch_class) % 12
    if offset not in scale_steps:
        return None
    degree = scale_steps.index(offset)
    letter = LETTERS[(LETTERS.index(tonic.letter) + degree) % 7]
    target = (tonic.pitch_class + offset) % 12
    alter = (target - NATURAL_CLASS[letter] + 6) % 12 - 6
    if not -2 <= alter <= 2:
        return None
    octave = (midi - NATURAL_CLASS[letter] - alter) // 12 - 1
    return Spelling(letter=letter, alter=alter, octave=octave)
