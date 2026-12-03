# SPDX-License-Identifier: GPL-3.0-or-later
"""The one conversion between musical beat time, absolute time and sample frames.

Mia 0.9 supports a single constant tempo and 4/4 meter. Every consumer that turns quarter-note beats
into seconds, frames or ticks asks a TimeMap, so a later variable tempo map changes one contract rather
than a dozen inline formulas.

Layers (see docs/architecture/performance.md):

    authored beat  --(Performance beat offsets, decimal)-->  performed beat
    performed beat --seconds()-->  absolute seconds  --(+ Performance millisecond offsets)-->  performed seconds
    performed seconds --frame policy at the execution boundary-->  sample frame or tick

Beat-relative deviations are applied before the beat-to-seconds conversion and millisecond-relative
deviations after it, so ornamental timing stays tempo-invariant when tempo maps arrive.

Rounding is not uniform across Mia's historical consumers, and existing renders depend on it. Each
execution boundary therefore names its policy explicitly instead of pretending one rounding exists:

* ``float_round``  sfizz scheduling, vocal phrase placement and render length: Python ``round`` of the
  binary-float product (half to even), evaluated as ``beat * 60 / tempo * rate``.
* ``decimal_half_up``  Audio Clip placement: exact decimal product, half away from zero.
* ``engine_seconds``  Faust and Surge: seconds handed to DawDreamer, which truncates to a frame.
* ``ticks``  MIDI export: ``round(beat * ppq)`` in beats, independent of tempo.

``seconds(beat)`` reproduces the historical expression ``beat * 60 / tempo`` operation by operation,
so routing a consumer through the TimeMap leaves its floating-point result bit-identical.
"""
from dataclasses import dataclass
from decimal import Decimal, ROUND_HALF_UP
import math

VERSION = 1


@dataclass(frozen=True)
class TimeMap:
    tempo: float
    sample_rate: int = 48000
    meter: str = "4/4"

    @classmethod
    def of(cls, project):
        return cls(project.tempo, project.sample_rate, project.meter)

    # Absolute time -------------------------------------------------------------------------------
    def seconds(self, beat):
        """Seconds of a (performed) beat position; identical to the historical inline formula."""
        return beat * 60 / self.tempo

    def beats(self, seconds):
        return seconds * self.tempo / 60

    def performed_seconds(self, beat, offset_ms=0):
        """Seconds after applying a millisecond deviation after the beat conversion."""
        value = self.seconds(beat)
        return value + offset_ms / 1000 if offset_ms else value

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

    @staticmethod
    def ticks(beat, ppq=960):
        return round(beat * ppq)

    def describe(self):
        return {"version": VERSION, "kind": "constant", "tempo": self.tempo, "meter": self.meter,
                "sample_rate": self.sample_rate,
                "boundaries": {"sfizz": "float_round", "vocal": "float_round", "audio_clip": "decimal_half_up",
                               "faust": "engine_seconds (DawDreamer truncates)",
                               "surge": "engine_seconds (DawDreamer truncates)", "midi": "ticks round(beat*960)"}}
