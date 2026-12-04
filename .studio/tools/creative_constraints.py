# SPDX-License-Identifier: GPL-3.0-or-later
"""The shared constraint contract of Mia's creative Proposal generators (Mia 0.11).

One object for every generator that writes notes: `hard` constraints filter, `prefer` weights rank. A hard
constraint is checked on every alternative and reported with its outcome; an alternative that fails one is never
offered, and when no alternative satisfies them all the Proposal names the conflicting constraints instead of
relaxing any of them. Preferences are named, weighted cost terms a generator documents; they rank candidates and
never assert that one alternative is better music.

The motif-variation generator keeps its earlier `Constraints` arguments unchanged; its fields are the first members
of `Hard` here and are checked by the same code (`proposals.check_constraints`).
"""
from .composition import beat
from .intelligence_contracts import CreativeConstraints, Hard  # noqa: F401  (the contract lives with the other models)

PREFERENCES = {
    "stepwise": "Smaller melodic intervals in the generated line cost less.",
    "common_tones": "Chord changes that keep common tones between successive voicings cost less.",
    "contrary_motion": "Generated voices moving against the given melody cost less than parallel motion.",
    "smooth_bass": "Bass motion by step or to the nearest octave of the next root costs less.",
    "root_position": "Readings and voicings with the root in the bass cost less than inversions.",
    "contrast": "Rhythmic onsets that differ from the given melody cost less.",
    "simplicity": "Triads and diatonic chords cost less than sevenths, extensions and chromatic chords.",
    "convention": "Successions listed in the selected progression-preference collection cost less (a stylistic "
                  "heuristic of a named tradition, replaceable, never a rule).",
}


def weights(constraints, defaults):
    """The generator's documented defaults overridden by the request; each weight bounded to [0, 10]."""
    requested = (constraints or {}).get("prefer") or {}
    for name, value in requested.items():
        if name not in PREFERENCES or not 0 <= float(value) <= 10:
            raise ValueError(f"Preference {name} must be one of {sorted(PREFERENCES)} with a weight from 0 to 10")
    return {**defaults, **{k: float(v) for k, v in requested.items()}}


def check(events, original, hard):
    """Each declared hard constraint on generated events [{beat, duration, key}] with its outcome.

    `original` is the given material the shape constraints compare with (median, register)."""
    from .proposals import check_constraints
    hard = dict(hard or {})
    if not events:
        return [{"name": "events", "passed": False, "detail": "no notes generated"}]
    checks = check_constraints(original or events, events,
                               {k: hard[k] for k in ("scale", "key_range", "register_shift", "span", "event_count", "duration")
                                if hard.get(k) is not None})
    if hard.get("density") is not None:
        onsets = sorted({beat(e["beat"]) for e in events})
        extent = max(beat(e["beat"]) + beat(e["duration"]) for e in events) - onsets[0]
        worst = max(sum(1 for t in onsets if start <= t < start + 1) for start in onsets)
        checks.append({"name": "density", "passed": worst <= hard["density"],
                       "detail": f"at most {worst} onsets in any beat over {float(extent):g} beats (limit {hard['density']})"})
    return checks


def _played(manifest, tracks=None):
    """(clip, pinned pattern revision) per Clip, optionally of some Tracks: the material a Track plays."""
    patterns = {(p["id"], p["revision"]): p for p in manifest.get("patterns", [])}
    result = {}
    for clip in manifest.get("clips", []):
        if tracks is None or clip["track"] in tracks:
            result[clip["id"]] = (clip, patterns.get((clip["pattern"], clip["pattern_revision"])))
    return result


def preserved(before, after, preserve, melody=None):
    """Preserve checks against the predicted manifest. `melody` is [(pattern id, revision)] of the given material."""
    checks = []
    if "tracks" in (preserve or []):
        tracks = {t["id"] for t in before.get("tracks", [])}
        changed = sorted({clip["track"] for cid, (clip, pattern) in _played(before, tracks).items()
                          if _played(after, tracks).get(cid) != (clip, pattern)}
                         | {t["id"] for t in before.get("tracks", [])
                            if t not in after.get("tracks", [])})
        checks.append({"name": "preserve.tracks", "passed": not changed,
                       "detail": f"changed: {changed}" if changed else "existing Tracks and their Clips unchanged"})
    if melody and ({"melody", "rhythm"} & set(preserve or [])):
        old = {(p["id"], p["revision"]): p for p in before.get("patterns", [])}
        new = {(p["id"], p["revision"]): p for p in after.get("patterns", [])}
        for name, fields in (("melody", ("beat", "duration", "key")), ("rhythm", ("beat", "duration"))):
            if name not in preserve:
                continue
            same = all(new.get(ref) and [tuple(e.get(f) for f in fields) for e in new[ref]["events"]]
                       == [tuple(e.get(f) for f in fields) for e in old[ref]["events"]] for ref in melody if ref in old)
            checks.append({"name": f"preserve.{name}", "passed": same,
                           "detail": "given material unchanged" if same else "the given material would change"})
    return checks


def conflicts(candidates):
    """Hard constraints that every candidate failed: what a Proposal reports when it offers nothing."""
    failing = None
    for checks in candidates:
        failed = {c["name"] for c in checks if not c["passed"]}
        failing = failed if failing is None else failing & failed
    return sorted(failing or [])


def describe():
    return {"hard": {name: field.description or "" for name, field in Hard.model_fields.items()},
            "prefer": PREFERENCES,
            "rule": "Hard constraints filter and are reported on every alternative; when none can be met together the "
                    "Proposal names the conflict and offers nothing relaxed. Preferences only rank."}
