# SPDX-License-Identifier: GPL-3.0-or-later
"""Symbolic analysis methods over the identity-preserving musical view.

Methods read authored beat time and authored keys only. They never correct the score: where an
estimate disagrees with authored context, both are reported with their evidence.
"""
from collections import Counter, defaultdict
from statistics import median
from typing import Literal

from pydantic import Field

from .analysis import Method, Outcome, Parameters, register
from .composition import beat
from .music_theory.interval import IntervalSize
from .music_theory.keys import key_candidates, parse_key, profile_ids
from .music_theory.pitch import CLASS_NAMES


class Tonal(Parameters):
    exclude_tracks: list[str] = Field(default_factory=list, max_length=64)
    unknown_pitchedness: Literal["include", "exclude"] = Field(
        default="include", description="How note events on Tracks without authored pitchedness are treated")


def tonal_rows(view, rows, parameters):
    """Pitched material for tonal methods, with every inclusion assumption made explicit.

    Trigger events are never tonal. Tracks authored as unpitched are excluded; mixed and undeclared
    Tracks follow the parameters and are recorded as assumptions, never inferred from instrument names."""
    contexts = {t["id"]: t["context"] for t in view["tracks"]}
    assumptions, kept = [], []
    triggers = sum(r["kind"] == "trigger" for r in rows)
    if triggers:
        assumptions.append(f"{triggers} trigger events are not pitched material and were excluded")
    by_track = defaultdict(list)
    for row in rows:
        if row["kind"] != "trigger":
            by_track[row["ref"]["track"]].append(row)
    for track, items in sorted(by_track.items()):
        pitchedness = contexts[track]["pitchedness"]
        if track in parameters.exclude_tracks:
            assumptions.append(f"Track {track} excluded by parameter")
        elif pitchedness == "unpitched":
            assumptions.append(f"Track {track} is authored as unpitched and was excluded")
        elif pitchedness == "unknown" and parameters.unknown_pitchedness == "exclude":
            assumptions.append(f"Track {track} has no authored pitchedness and was excluded")
        else:
            if pitchedness == "unknown":
                assumptions.append(f"Track {track} has no authored pitchedness; its {len(items)} note events were treated as pitched")
            elif pitchedness == "mixed":
                assumptions.append(f"Track {track} is authored as mixed; its note events were treated as pitched")
            kept.extend(items)
    kept.sort(key=lambda r: (beat(r["beat"]), r["ref"]["track"], r["key"]))
    return kept, assumptions


def distribution(rows):
    weights, counts = [0.0] * 12, [0] * 12
    for row in rows:
        weights[row["key"] % 12] += float(row["duration"])
        counts[row["key"] % 12] += 1
    return [round(w, 9) for w in weights], counts


def compute_distribution(view, rows, parameters):
    rows, assumptions = tonal_rows(view, rows, parameters)
    if not rows:
        return Outcome("not_applicable", None, assumptions, "No pitched material in scope")
    weights, counts = distribution(rows)
    return Outcome("ok", {"pitch_classes": CLASS_NAMES, "duration_weights": weights, "counts": counts,
                          "occurrences": len(rows), "tracks": sorted({r["ref"]["track"] for r in rows})}, assumptions)


register(Method(
    id="pitch-class-distribution", version=1, category="derived", level="meso",
    purpose="Duration-weighted and counted pitch-class content of the selected pitched material.",
    facets=("selection", "pitch", "timing", "track_context"), compute=compute_distribution, parameters=Tonal,
    applicability="Pitched note events and sung vocal notes; triggers and unpitched tracks are excluded."))


class KeyParameters(Tonal):
    profile: str = Field(default="krumhansl-kessler-1982", description="A key-profiles collection entry")
    minimum_occurrences: int = Field(default=8, ge=1, le=10_000)
    ambiguity_margin: float = Field(default=.02, ge=0, le=1,
                                    description="Correlation difference below which the top keys are reported as ambiguous")
    top: int = Field(default=6, ge=1, le=24)


def compute_keys(view, rows, parameters):
    if parameters.profile not in profile_ids():
        return Outcome("unsupported", None, [], f"Unknown key profile {parameters.profile}")
    rows, assumptions = tonal_rows(view, rows, parameters)
    authored_text = view["authored_context"]["key"]
    authored, unparsed = parse_key(authored_text)
    comparison = {"text": authored_text, "parsed": authored, "unparsed_reason": unparsed}
    weights, _ = distribution(rows)
    if len(rows) < parameters.minimum_occurrences or sum(w > 0 for w in weights) < 3:
        return Outcome("insufficient_evidence", {"authored": comparison, "candidates": []}, assumptions,
                       f"{len(rows)} pitched events and {sum(w > 0 for w in weights)} pitch classes are below the minimum")
    ranked = key_candidates(weights, parameters.profile)
    if authored:
        position = next(i for i, c in enumerate(ranked) if c["tonic_pitch_class"] == authored["tonic_pitch_class"]
                        and c["mode"] == authored["mode"])
        comparison.update(rank=position + 1, correlation=ranked[position]["correlation"],
                          agrees_with_top=position == 0)
    margin = round(ranked[0]["correlation"] - ranked[1]["correlation"], 6)
    result = {"candidates": ranked[:parameters.top], "margin": margin, "authored": comparison,
              "weights": weights}
    if margin < parameters.ambiguity_margin:
        return Outcome("ambiguous", result, assumptions,
                       f"The top two keys differ by {margin} correlation, below the margin {parameters.ambiguity_margin}")
    return Outcome("ok", result, assumptions)


register(Method(
    id="key-candidates", version=1, category="estimated", level="meso",
    purpose="Rank the 24 major and minor keys by correlating duration-weighted pitch-class content with a published key profile, and compare with the authored key text.",
    facets=("selection", "pitch", "timing", "track_context", "legacy_tonal"), compute=compute_keys,
    parameters=KeyParameters, knowledge=lambda p: ("key-profiles",),
    applicability="Tonal material in the major/minor system; modal, atonal or very short material gives weak or ambiguous rankings.",
    score={"name": "correlation", "range": [-1, 1], "probability": False,
           "meaning": "Pearson correlation between the scope's pitch-class weights and a rotated profile",
           "comparable": "Only among candidates of one observation; not across scopes, profiles or projects"}))


def lines(rows):
    by_track = defaultdict(list)
    for row in rows:
        by_track[row["ref"]["track"]].append(row)
    return by_track


def compute_intervals(view, rows, parameters):
    rows, assumptions = tonal_rows(view, rows, parameters)
    if not rows:
        return Outcome("not_applicable", None, assumptions, "No pitched material in scope")
    tracks = {}
    for track, items in sorted(lines(rows).items()):
        onsets = defaultdict(list)
        for row in items:
            onsets[beat(row["beat"])].append(row)
        ordered = sorted(onsets.items())
        steps, simultaneities = [], 0
        for (_, left), (_, right) in zip(ordered, ordered[1:]):
            if len(left) > 1 or len(right) > 1:
                simultaneities += 1
                continue
            a, b = left[0], right[0]
            size = IntervalSize(semitones=b["key"] - a["key"])
            steps.append({"from": a["ref"], "to": b["ref"], "semitones": size.semitones,
                          "interval_class": size.interval_class, "direction": size.direction,
                          "onset_gap": float(beat(b["beat"]) - beat(a["beat"])),
                          "rest": float(beat(b["beat"]) - beat(a["beat"]) - beat(a["duration"])) > 0})
        histogram = Counter(abs(s["semitones"]) for s in steps)
        tracks[track] = {"steps": steps, "skipped_simultaneities": simultaneities,
                         "contour": "".join({"up": "U", "down": "D", "unison": "R"}[s["direction"]] for s in steps),
                         "size_histogram": {str(k): v for k, v in sorted(histogram.items())},
                         "conjunct": sum(abs(s["semitones"]) <= 2 for s in steps),
                         "disjunct": sum(abs(s["semitones"]) > 2 for s in steps)}
        if simultaneities:
            assumptions.append(f"Track {track}: {simultaneities} successions involving simultaneous onsets were skipped; no voice separation is attempted")
    if not any(t["steps"] for t in tracks.values()):
        return Outcome("no_qualifying_result", {"tracks": tracks}, assumptions, "No successive single-note onsets in scope")
    return Outcome("ok", {"tracks": tracks}, assumptions)


register(Method(
    id="melodic-intervals", version=1, category="derived", level="micro",
    purpose="Successive melodic intervals, contour and conjunct/disjunct motion per Track.",
    facets=("selection", "pitch", "timing", "track_context"), compute=compute_intervals, parameters=Tonal,
    applicability="Monophonic successions per Track; successions touching simultaneous onsets are skipped and counted."))


def compute_register(view, rows, parameters):
    rows, assumptions = tonal_rows(view, rows, parameters)
    if not rows:
        return Outcome("not_applicable", None, assumptions, "No pitched material in scope")
    result = {}
    for track, items in sorted(lines(rows).items()):
        keys = [r["key"] for r in items]
        octaves = Counter(k // 12 - 1 for k in keys)
        result[track] = {"lowest": min(keys), "highest": max(keys), "span": max(keys) - min(keys),
                         "median": median(keys), "octaves": {str(k): v for k, v in sorted(octaves.items())}}
    keys = [r["key"] for r in rows]
    return Outcome("ok", {"tracks": result, "overall": {"lowest": min(keys), "highest": max(keys),
                                                        "median": median(keys)}}, assumptions)


register(Method(
    id="register", version=1, category="derived", level="micro",
    purpose="Lowest, highest, median and octave distribution of pitched material per Track (MIDI keys; octave 4 contains key 60).",
    facets=("selection", "pitch", "track_context"), compute=compute_register, parameters=Tonal,
    applicability="Pitched note events and sung vocal notes."))
