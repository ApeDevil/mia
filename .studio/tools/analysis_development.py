# SPDX-License-Identifier: GPL-3.0-or-later
"""Motif development and section contrast (Mia 0.11).

`motif-development` relates a selected motif (the scope) to melodic material elsewhere by development relations that
`motif-recurrence` does not cover: sequence, fragmentation, expansion, contraction, interval substitution and
embellishment. Each relation is a deterministic consequence of authored pitches and onsets (derived); a relation
states similarity, never the composer's intent.

`section-contrast` reports, for each pair of consecutive sections, how density, register, texture, instrumentation
and estimated harmonic rhythm change, each factor separately. There is no tension or quality score.
"""
from collections import Counter, defaultdict
from decimal import Decimal

from pydantic import Field

from .analysis import Method, Outcome, register
from .analysis_motif import RecurrenceParameters, search_rows
from .analysis_symbolic import ChordParameters, Tonal, _n, chord_spans, polyphony, section_rows, tonal_rows
from .composition import beat
from .musical_view import ref_key

RELATIONS = ("sequence", "fragmentation", "expansion", "contraction", "interval-substitution", "embellishment")


class DevelopmentParameters(RecurrenceParameters):
    minimum_fragment: int = Field(default=3, ge=2, le=32, description="Fewest notes of a fragment")
    substitutions: int = Field(default=1, ge=1, le=8, description="Most changed intervals of an interval substitution")
    embellishment_ratio: float = Field(default=2, ge=1.1, le=4, description="Most notes of an embellished statement per query note")
    rhythm_scales: list[float] = Field(default=[.5, 1, 2], max_length=6, description="Allowed ratios of onset spacing")


def _line(rows):
    """A melodic line: the highest note at each onset (stated as an assumption)."""
    top = {}
    for r in rows:
        t = beat(r["beat"])
        if t not in top or r["key"] > top[t]["key"]:
            top[t] = r
    return [top[t] for t in sorted(top)]


def _shape(notes):
    keys = [n["key"] for n in notes]
    times = [beat(n["beat"]) for n in notes]
    return [b - a for a, b in zip(keys, keys[1:])], [b - a for a, b in zip(times, times[1:])]


def _sign(x):
    return (x > 0) - (x < 0)


def _proportional(a, b, scales):
    if len(a) != len(b) or not a:
        return None
    for s in scales:
        factor = Decimal(str(s))
        if all(y == x * factor for x, y in zip(a, b)):
            return float(factor)
    return None


def _relation(query_i, query_r, window, scales, substitutions):
    """Classify a same-length window with proportional rhythm against the query, or None."""
    intervals, rhythm = _shape(window)
    factor = _proportional(query_r, rhythm, scales)
    if factor is None or intervals == query_i:
        return None
    changed = sum(x != y for x, y in zip(intervals, query_i))
    if changed <= substitutions and changed < len(query_i):
        return "interval-substitution", {"changed_intervals": changed, "time_scale": factor}
    if [_sign(x) for x in intervals] != [_sign(x) for x in query_i]:
        return None   # A different contour with many changed intervals is not a development of this motif.
    bigger = all(abs(y) >= abs(x) for x, y in zip(query_i, intervals))
    smaller = all(abs(y) <= abs(x) for x, y in zip(query_i, intervals))
    detail = {"intervals": intervals, "query_intervals": query_i, "time_scale": factor}
    if bigger and not smaller:
        return "expansion", detail
    if smaller and not bigger:
        return "contraction", detail
    return None


def _embellished(query, window):
    """The query's notes (transposed) at their own relative onsets inside a longer window, with added notes between
    them: the structural notes keep their positions and the window ends on the query's last note."""
    shift = window[0]["key"] - query[0]["key"]
    if window[-1]["key"] - query[-1]["key"] != shift:
        return None
    origin, query_origin = beat(window[0]["beat"]), beat(query[0]["beat"])
    position, kept = 0, []
    for index, note in enumerate(window):
        if position < len(query) and note["key"] - query[position]["key"] == shift \
                and beat(note["beat"]) - origin == beat(query[position]["beat"]) - query_origin:
            kept.append(index)
            position += 1
    if position != len(query) or kept[-1] != len(window) - 1:
        return None
    return {"transposition": shift, "added_notes": len(window) - len(query)}


def compute_development(view, rows, parameters):
    query_rows, assumptions = tonal_rows(view, rows, parameters)
    material, more = tonal_rows(view, search_rows(view, parameters), parameters)
    assumptions += [a for a in more if a not in assumptions]
    query = _line(query_rows)
    n = len(query)
    if n < max(3, parameters.minimum_points):
        return Outcome("insufficient_evidence", None, assumptions, f"The query has {n} melodic notes; at least 3 are required")
    if n > 64:
        return Outcome("unsupported", None, assumptions, "Queries are limited to 64 notes")
    if len(material) > parameters.maximum_points:
        return Outcome("unsupported", None, assumptions, f"The search space has {len(material)} points, above maximum_points")
    query_i, query_r = _shape(query)
    query_keys = {ref_key(r["ref"]) for r in query_rows}
    by_track = defaultdict(list)
    for r in material:
        by_track[r["ref"]["track"]].append(r)
    found, statements = [], defaultdict(list)

    def add(relation, track, notes, detail):
        if relation != "sequence" and {ref_key(x["ref"]) for x in notes} & query_keys:
            return
        found.append({"relation": relation, "track": track, "start": float(beat(notes[0]["beat"])),
                      "end": float(beat(notes[-1]["beat"]) + beat(notes[-1]["duration"])), "notes": len(notes),
                      "occurrences": [x["ref"] for x in notes], "detail": detail})

    for track, items in sorted(by_track.items()):
        line = _line(items)
        for j in range(len(line) - n + 1):
            window = line[j:j + n]
            if _shape(window) == (query_i, query_r):
                statements[track].append((beat(window[0]["beat"]), window[0]["key"] - query[0]["key"], window))
        stated = {ref_key(x["ref"]) for _, _, w in statements[track] for x in w}
        for j in range(len(line)):
            window = line[j:j + n]
            if len(window) == n and not ({ref_key(x["ref"]) for x in window} & stated):
                relation = _relation(query_i, query_r, window, parameters.rhythm_scales, parameters.substitutions)
                if relation:
                    add(relation[0], track, window, relation[1])
                    continue
            for m in range(n + 1, int(n * parameters.embellishment_ratio) + 1):
                longer = line[j:j + m]
                if len(longer) < m:
                    break
                detail = _embellished(query, longer)
                if detail:
                    add("embellishment", track, longer, detail)
                    break
        # Fragments: a contiguous part of the query, transposed, that is not inside a full statement.
        covered = {ref_key(x["ref"]) for _, _, w in statements[track] for x in w} | {
            ref_key(ref) for f in found if f["track"] == track for ref in f["occurrences"]}
        for k in range(n - 1, parameters.minimum_fragment - 1, -1):
            for offset in range(0, n - k + 1):
                fi, fr = query_i[offset:offset + k - 1], query_r[offset:offset + k - 1]
                for j in range(len(line) - k + 1):
                    window = line[j:j + k]
                    if {ref_key(x["ref"]) for x in window} & covered:
                        continue
                    intervals, rhythm = _shape(window)
                    if intervals == fi and rhythm == fr:
                        add("fragmentation", track, window, {"query_notes": [offset, offset + k], "transposition": window[0]["key"] - query[offset]["key"]})
                        covered |= {ref_key(x["ref"]) for x in window}
    # Sequences: two or more successive statements on one Track a constant, non-zero transposition apart. The selected
    # motif itself may open the sequence.
    query_span = beat(query[-1]["beat"]) - beat(query[0]["beat"])
    for track, items in sorted(statements.items()):
        items.sort(key=lambda s: s[0])
        chain = []
        for current in items + [None]:
            if current is not None and chain:
                step = current[1] - chain[-1][1]
                close = current[0] - chain[-1][0] <= query_span * 2 + 4
                same = len(chain) < 2 or step == chain[-1][1] - chain[-2][1]
                if step != 0 and close and same:
                    chain.append(current)
                    continue
            if len(chain) >= 2:
                _sequence(add, track, chain)
            chain = [current] if current is not None else []
    found.sort(key=lambda f: (f["start"], RELATIONS.index(f["relation"]), f["track"]))
    truncated = len(found) > parameters.maximum_matches
    assumptions += ["A melodic line is the highest note at each onset of a Track",
                    "Relations state similarity of authored material, never the composer's intent",
                    "Exact and transposed recurrences are reported by motif-recurrence, not repeated here"]
    value = {"query": {"notes": n, "intervals": query_i}, "relations": found[:parameters.maximum_matches],
             "counts": dict(sorted(Counter(f["relation"] for f in found).items())), "truncated": truncated}
    if not found:
        return Outcome("no_qualifying_result", value, assumptions, "No development relation of the query was found")
    return Outcome("ok", value, assumptions)


def _sequence(add, track, chain):
    notes = [x for _, _, w in chain for x in w]
    add("sequence", track, notes, {"statements": len(chain), "step_semitones": chain[1][1] - chain[0][1],
                                   "transpositions": [s[1] for s in chain]})


register(Method(
    id="motif-development", version=1, category="derived", level="meso",
    purpose="Relate a selected motif to sequences, fragments, expansions, contractions, interval substitutions and "
            "embellished statements of it elsewhere.",
    facets=("selection", "pitch", "timing", "track_context"), compute=compute_development,
    parameters=DevelopmentParameters, context=lambda view, p: search_rows(view, p),
    applicability="The scope is a melodic motif of 3 to 64 notes; lines are the highest note per onset of each Track in the search scope."))


# ---- Section contrast ------------------------------------------------------------------------------------

class ContrastParameters(Tonal):
    harmonic_span: float = Field(default=2, gt=0, le=16, description="Beats per chord-candidate span for harmonic rhythm")


def compute_contrast(view, rows, parameters):
    if len(view["sections"]) < 2:
        return Outcome("not_applicable", None, [], "Section contrast needs at least two sections")
    pitched, assumptions = tonal_rows(view, rows, parameters)
    pitched_keys = {ref_key(r["ref"]) for r in pitched}
    chords, more = chord_spans(view, rows, ChordParameters(segmentation="beats", span=parameters.harmonic_span,
                                                           exclude_tracks=parameters.exclude_tracks,
                                                           unknown_pitchedness=parameters.unknown_pitchedness))
    profiles = []
    for section, inside in section_rows(view, rows):
        low, high = beat(section["start"]), beat(section["end"])
        tones = [r for r in inside if ref_key(r["ref"]) in pitched_keys]
        keys = [r["key"] for r in tones]
        tops = [(s["candidates"][0]["root_pitch_class"], s["candidates"][0]["quality"]) for s in chords
                if low <= beat(s["start"]) < high and s["candidates"]]
        changes = sum(a != b for a, b in zip(tops, tops[1:]))
        bars = float(high - low) / 4
        profiles.append({"section": section["id"], "name": section["name"],
                         "onset_density": round(len({(r["ref"]["track"], r["beat"]) for r in inside}) / float(high - low), 4),
                         "register": None if not keys else [min(keys), max(keys)],
                         "texture": round(polyphony(tones, low, high)[0], 4),
                         "tracks": sorted({r["ref"]["track"] for r in inside}),
                         "chord_changes_per_bar": round(changes / bars, 4) if bars else None})
    pairs = []
    for a, b in zip(profiles, profiles[1:]):
        factors = {
            "onset_density": {"from": a["onset_density"], "to": b["onset_density"], "change": round(b["onset_density"] - a["onset_density"], 4)},
            "texture": {"from": a["texture"], "to": b["texture"], "change": round(b["texture"] - a["texture"], 4)},
            "instrumentation": {"added": sorted(set(b["tracks"]) - set(a["tracks"])), "removed": sorted(set(a["tracks"]) - set(b["tracks"]))},
            "harmonic_rhythm": {"from": a["chord_changes_per_bar"], "to": b["chord_changes_per_bar"], "category": "estimated"},
        }
        if a["register"] and b["register"]:
            factors["register"] = {"from": a["register"], "to": b["register"],
                                   "span_change": (b["register"][1] - b["register"][0]) - (a["register"][1] - a["register"][0])}
        pairs.append({"from": a["section"], "to": b["section"], "factors": factors})
    assumptions = assumptions + [a for a in more if a not in assumptions] + [
        "Each factor is reported separately; Mia computes no tension, energy or quality score",
        f"Harmonic rhythm counts changes of the top chord candidate per {parameters.harmonic_span}-beat span (estimated)"]
    return Outcome("ok", {"sections": profiles, "contrasts": pairs}, assumptions)


register(Method(
    id="section-contrast", version=1, category="estimated", level="macro",
    purpose="How onset density, register, texture, instrumentation and estimated harmonic rhythm change between consecutive sections, each factor separately.",
    facets=("selection", "pitch", "timing", "track_context", "sections", "tempo"), compute=compute_contrast,
    parameters=ContrastParameters, knowledge=lambda p: ("western-tonal-chord-qualities",),
    applicability="Scores with two or more sections. Harmonic rhythm is estimated from chord candidates; the other factors are derived."))
