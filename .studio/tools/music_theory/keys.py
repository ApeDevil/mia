# SPDX-License-Identifier: GPL-3.0-or-later
"""Key candidates by correlating pitch-class distributions with published key profiles."""
import numpy as np

from .knowledge import entries, reference
from .pitch import CLASS_NAMES

PROFILES = "key-profiles"


def key_candidates(weights, profile="krumhansl-kessler-1982", top=24):
    """Pearson correlation of the distribution with all 24 rotations of a major/minor profile.

    The result ranks keys for this input and profile only; correlations are not probabilities.
    A flat or empty distribution has no defined correlation and returns no candidates."""
    vector = np.asarray(weights, dtype=float)
    if vector.sum() <= 0 or np.ptp(vector) == 0:
        return []
    table = entries(PROFILES)[profile]
    ranked = []
    for mode in ("major", "minor"):
        base = np.asarray(getattr(table, mode))
        for tonic in range(12):
            r = float(np.corrcoef(vector, np.roll(base, tonic))[0, 1])
            ranked.append((round(r, 6), tonic, mode))
    ranked.sort(key=lambda item: (-item[0], item[2], item[1]))
    return [{"key": f"{CLASS_NAMES[t]} {m}", "tonic_pitch_class": t, "mode": m, "correlation": r}
            for r, t, m in ranked[:top]]


def profile_ids():
    return list(entries(PROFILES))


def knowledge_reference():
    return reference(PROFILES)


def parse_key(text):
    """Parse an authored key label such as 'D minor', 'Bb major', 'F#m' or 'c minor'.

    Returns ({tonic, tonic_pitch_class, mode}, None) or (None, reason). Labels with extra words
    ('D dorian-ish', 'test') are reported as unparsed and left intact."""
    import re
    from .pitch import parse_spelling
    if not isinstance(text, str):
        return None, "not text"
    match = re.fullmatch(r"\s*([A-Ga-g](?:bb|b|##|#)?)\s*(major|minor|maj|min|m|M)?\s*", text)
    if not match:
        return None, "not a recognized key label"
    letter = match[1][0].upper() + match[1][1:]
    word = match[2]
    if word is None:
        mode = "minor" if match[1][0].islower() else "major"
    else:
        mode = "minor" if word in {"minor", "min", "m"} else "major"
    spelling = parse_spelling(letter)
    return {"tonic": str(spelling), "tonic_pitch_class": spelling.pitch_class, "mode": mode}, None
