# SPDX-License-Identifier: GPL-3.0-or-later
"""Chord symbols: parsing authored labels and naming pitch content with chord-quality templates."""
import re

from pydantic import BaseModel, ConfigDict

from .knowledge import entries
from .pitch import Spelling, parse_spelling

QUALITIES = "western-tonal-chord-qualities"
EXTENDED = "western-tonal-chord-qualities-extended"
INVERSIONS = ("root position", "first inversion", "second inversion", "third inversion", "fourth inversion")


class ChordSymbol(BaseModel):
    """A parsed chord label. The root and bass keep their written spelling."""
    model_config = ConfigDict(extra="forbid", frozen=True)
    text: str
    root: Spelling
    quality: str
    bass: Spelling | None = None

    @property
    def pitch_classes(self):
        steps = entries(QUALITIES)[self.quality].steps
        return sorted({(self.root.pitch_class + step) % 12 for step in steps})

    def describe(self):
        return {"text": self.text, "root": str(self.root), "root_pitch_class": self.root.pitch_class,
                "quality": self.quality, "bass": None if self.bass is None else str(self.bass),
                "pitch_classes": self.pitch_classes}


HARTE = re.compile(r"^([A-G](?:bb|b|##|#)?):([A-Za-z0-9]+)(?:/([A-G](?:bb|b|##|#)?))?$")
LEAD = re.compile(r"^([A-G](?:bb|b|##|#)?)([^/]*)(?:/([A-G](?:bb|b|##|#)?))?$")


def parse_chord(text):
    """Parse Harte syntax ('Bb:maj7', 'D:min/C') or a lead-sheet symbol ('Bbmaj7', 'Dm/C', 'A7').

    Returns (ChordSymbol, None) or (None, reason). Unknown or ambiguous labels are never guessed."""
    if not isinstance(text, str) or not text.strip():
        return None, "empty label"
    label = text.strip()
    table = entries(QUALITIES)
    match = HARTE.fullmatch(label)
    if match:
        quality = next((q.id for q in table.values() if q.harte == match[2]), None)
    else:
        match = LEAD.fullmatch(label)
        if not match:
            return None, "not a recognized chord symbol"
        quality = next((q.id for q in table.values() if match[2] in q.suffixes), None)
    if quality is None:
        return None, f"unknown chord quality '{match[2]}'"
    root = parse_spelling(match[1])
    bass = parse_spelling(match[3]) if match[3] else None
    return ChordSymbol(text=label, root=root, quality=quality, bass=bass), None


def bass_reading(root, quality_steps, bass_class):
    """How a sounding bass relates to a chord reading: root position, an inversion, or a bass outside the chord."""
    if bass_class is None:
        return None
    if bass_class == root:
        return {"bass_pitch_class": bass_class, "position": "root position"}
    tones = list(dict.fromkeys((root + s) % 12 for s in quality_steps))   # Chord tones from the root upward.
    if bass_class in tones:
        return {"bass_pitch_class": bass_class, "position": INVERSIONS[min(tones.index(bass_class), len(INVERSIONS) - 1)]}
    return {"bass_pitch_class": bass_class, "position": "bass outside the chord"}


def template_candidates(weights, lowest_class=None, top=5, collection=QUALITIES, inversions=False):
    """Rank (root, quality) templates against a duration-weighted pitch-class vector.

    Score = (weight on template tones - weight off template tones) / total weight
            - 0.15 per template tone with no weight - 0.02 per template tone, + 0.05 if the lowest
    sounding pitch class is the root. This follows the template idea of Pardo & Birmingham (2002) with
    Mia's own fixed constants; the score ranks candidates for one span only and is not a probability."""
    total = float(sum(weights))
    if total <= 0:
        return []
    from .pitch import CLASS_NAMES
    ranked = []
    for quality in entries(collection).values():
        for root in range(12):
            tones = {(root + step) % 12 for step in quality.steps}
            covered = sum(weights[c] for c in tones)
            missing = sum(1 for c in tones if weights[c] <= 0)
            score = (2 * covered - total) / total - .15 * missing - .02 * len(tones)
            if lowest_class is not None and lowest_class == root:
                score += .05
            ranked.append((round(score, 6), CLASS_NAMES[root], root, quality.id))
    ranked.sort(key=lambda item: (-item[0], item[2], item[3]))
    result = [{"root": name, "root_pitch_class": pc, "quality": quality, "score": score}
              for score, name, pc, quality in ranked[:top]]
    if inversions and lowest_class is not None:
        table = entries(collection)
        for item in result:
            reading = bass_reading(item["root_pitch_class"], table[item["quality"]].steps, lowest_class)
            suffix = table[item["quality"]].suffixes[0] if table[item["quality"]].suffixes else item["quality"]
            symbol = f"{item['root']}{suffix}"
            if reading["position"] != "root position":
                symbol += f"/{CLASS_NAMES[lowest_class]}"
            item.update(bass=reading, symbol=symbol)
    return result
