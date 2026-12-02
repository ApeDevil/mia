# SPDX-License-Identifier: GPL-3.0-or-later
"""Motif recurrence and bounded discovery over (onset, pitch) point sets.

Recurrence follows the point-set translation idea of Ukkonen, Lemström and Mäkinen (2003, "P2"):
every pairing of a query point with a material point proposes a translation (time shift, pitch
shift); a translation that maps enough query points onto material points is a match. Hypotheses
are tested in a fixed order and each match keeps the first relationship that explains it:

  exact (no pitch shift) > transposed (chromatic shift) > diatonic-transposition (constant scale-step
  shift, only with an explicit scale) > register-displacement (pitch classes match, octaves differ)
  > augmentation / diminution (time offsets scaled by a declared factor) > rhythmic-variation (the
  same interval sequence in order with other durations, monophonic lines only) > partial (a pure
  translation of at least the declared fraction of query points).

Discovery is a windowed variant of SIA (Meredith, Lemström and Wiggins 2002): translation vectors
between points within a window define maximal translatable point sets, which are split into compact
runs, normalized to shapes and verified by exact translation. Trivial shapes (repeated single
pitches, isochronous repeated intervals, two pitch classes or fewer) are excluded and counted.

Everything is computed per Track; cross-Track matches are not searched. Matching uses authored beat
time on a grid of one millionth of a beat plus the declared onset tolerance.
"""
from collections import Counter, defaultdict
from decimal import Decimal
from pydantic import Field, model_validator

from .analysis import Method, Outcome, Parameters, register
from .analysis_symbolic import Tonal, tonal_rows
from .composition import beat
from .intelligence_contracts import Scope
from .musical_view import ref_key, select

GRID = Decimal("0.000001")
PRIORITY = ("exact", "transposed", "diatonic-transposition", "register-displacement", "augmentation",
            "diminution", "rhythmic-variation", "partial")


class Point:
    __slots__ = ("t", "p", "row")

    def __init__(self, row):
        self.t, self.p, self.row = beat(row["beat"]), row["key"], row

    def key(self):
        return ref_key(self.row["ref"])


def quant(value, grid):
    return int((value / grid).to_integral_value())


def by_track(rows):
    tracks = defaultdict(list)
    for row in rows:
        tracks[row["ref"]["track"]].append(Point(row))
    for points in tracks.values():
        points.sort(key=lambda point: (point.t, point.p))
    return tracks


class ScaleContext(Parameters):
    tonic_pitch_class: int = Field(ge=0, le=11)
    scale: str = Field(description="A western-tonal-scales collection entry")


class RecurrenceParameters(Tonal):
    search: Scope | None = Field(default=None, description="Material to search; the whole project when omitted")
    onset_tolerance: float = Field(default=0, ge=0, le=1, description="Beats an onset may differ from the transformed query")
    minimum_points: int = Field(default=3, ge=2, le=64)
    partial_fraction: float = Field(default=.75, gt=0, le=1)
    time_scales: list[float] = Field(default=[.5, 2], max_length=6)
    rhythmic_variation_ratio: float = Field(default=3, ge=1, le=8,
                                            description="Largest span ratio for an order-preserving rhythmic variation")
    scale_context: ScaleContext | None = None
    maximum_points: int = Field(default=20_000, ge=1, le=100_000)
    maximum_matches: int = Field(default=500, ge=1, le=5000)

    @model_validator(mode="after")
    def scales(self):
        if any(k <= 0 or k == 1 for k in self.time_scales):
            raise ValueError("time_scales must be positive and different from 1")
        return self


def search_rows(view, parameters):
    return select(view, parameters.search.model_dump(exclude_none=True) if parameters.search else None)


def scale_steps(parameters):
    from .music_theory.knowledge import entries
    if parameters.scale_context is None:
        return None
    scales = entries("western-tonal-scales")
    if parameters.scale_context.scale not in scales:
        raise ValueError(f"Unknown scale {parameters.scale_context.scale}")
    return parameters.scale_context.tonic_pitch_class, scales[parameters.scale_context.scale].steps


def degree(pitch, tonic, steps):
    """Absolute diatonic step number of a scale tone, or None for a chromatic tone."""
    relative = pitch - tonic
    octave, step = divmod(relative, 12)
    return octave * len(steps) + steps.index(step) if step in steps else None


def translations(query, points, scale_factor, mode, grid, scale=None):
    """Vote translation vectors from every query/material pairing (P2)."""
    origin = query[0].t
    votes, sample = Counter(), {}
    for q in query:
        offset = (q.t - origin) * scale_factor
        for s in points:
            if mode == "pitch":
                shift = s.p - q.p
            elif mode == "class":
                shift = (s.p - q.p) % 12
            else:
                a, b = degree(q.p, *scale), degree(s.p, *scale)
                if a is None or b is None:
                    continue
                shift = b - a
            dt = s.t - offset
            key = (quant(dt, grid), shift)
            votes[key] += 1
            sample.setdefault(key, dt)
    return votes, sample


def verify(query, points, start, shift, scale_factor, mode, tolerance, scale=None):
    """Map each query point to a material point under the transformation, or None."""
    origin = query[0].t
    index = defaultdict(list)
    for s in points:
        index[s.p if mode == "pitch" else s.p % 12 if mode == "class" else degree(s.p, *scale)].append(s)
    result, used = [], set()
    for q in query:
        target_t = start + (q.t - origin) * scale_factor
        if mode == "pitch":
            want = q.p + shift
        elif mode == "class":
            want = (q.p + shift) % 12
        else:
            d = degree(q.p, *scale)
            want = None if d is None else d + shift
        best = None
        for s in index.get(want, ()):
            gap = abs(s.t - target_t)
            if gap <= tolerance + GRID / 2 and id(s) not in used and (best is None or gap < abs(best.t - target_t)):
                best = s
        if best is not None:
            used.add(id(best))
        result.append(best)
    return result


def monophonic_line(points):
    """Onset groups of single notes; a simultaneous onset breaks the line."""
    groups = defaultdict(list)
    for point in points:
        groups[point.t].append(point)
    runs, current = [], []
    for t in sorted(groups):
        if len(groups[t]) == 1:
            current.append(groups[t][0])
        else:
            if current:
                runs.append(current)
            current = []
    if current:
        runs.append(current)
    return runs


def is_trivial(points):
    pitches = {p.p for p in points}
    intervals = {b.p - a.p for a, b in zip(points, points[1:])}
    gaps = {b.t - a.t for a, b in zip(points, points[1:])}
    return len(pitches) <= 1 or len({p % 12 for p in pitches}) <= 2 or (len(intervals) <= 1 and len(gaps) <= 1)


def recurrences(query, tracks, parameters):
    """All non-redundant matches of the query in the material, in a deterministic order."""
    tolerance = Decimal(str(parameters.onset_tolerance))
    grid = max(tolerance, GRID)
    n = len(query)
    need_partial = max(parameters.minimum_points, -(-int(parameters.partial_fraction * n * 1000) // 1000))
    scale = scale_steps(parameters)
    query_keys = {q.key() for q in query}
    found = {}

    def offer(track, relationship, mapped, shift, scale_factor):
        rows = [m for m in mapped if m is not None]
        keys = frozenset(m.key() for m in rows)
        if len(rows) < (n if relationship != "partial" else need_partial) or keys == query_keys:
            return
        if keys in found and PRIORITY.index(found[keys]["relationship"]) <= PRIORITY.index(relationship):
            return
        found[keys] = {"track": track, "relationship": relationship, "mapped": mapped, "shift": shift,
                       "time_scale": scale_factor, "rows": rows}

    for track, points in sorted(tracks.items()):
        hypotheses = [(1, "pitch"), (1, "class")] + [(Decimal(str(k)), "pitch") for k in parameters.time_scales]
        if scale:
            hypotheses.insert(1, (1, "degree"))
        for factor, mode in hypotheses:
            factor = Decimal(factor)
            votes, sample = translations(query, points, factor, mode, grid, scale)
            threshold = n if (factor != 1 or mode != "pitch") else need_partial
            for (bin_, shift), count in sorted(votes.items()):
                if count < threshold:
                    continue
                mapped = verify(query, points, sample[(bin_, shift)], shift, factor, mode, tolerance, scale)
                complete = all(m is not None for m in mapped)
                if mode == "pitch" and factor == 1:
                    relationship = ("exact" if shift == 0 else "transposed") if complete else "partial"
                elif mode == "degree":
                    chromatic = {m.p - q.p for q, m in zip(query, mapped) if m is not None}
                    if len(chromatic) == 1:
                        continue  # Already a chromatic transposition.
                    relationship = "diatonic-transposition"
                elif mode == "class":
                    chromatic = {m.p - q.p for q, m in zip(query, mapped) if m is not None}
                    if len(chromatic) == 1:
                        continue
                    relationship = "register-displacement"
                else:
                    relationship = "augmentation" if factor > 1 else "diminution"
                if relationship == "partial" or complete:
                    offer(track, relationship, mapped, shift, float(factor))
        # Order-preserving rhythmic variation: the same interval sequence on a monophonic line.
        intervals = [b.p - a.p for a, b in zip(query, query[1:])]
        span = query[-1].t - query[0].t
        if len({q.t for q in query}) == n and span > 0:
            for run in monophonic_line(points):
                for start in range(len(run) - n + 1):
                    window = run[start:start + n]
                    if [b.p - a.p for a, b in zip(window, window[1:])] != intervals:
                        continue
                    their = window[-1].t - window[0].t
                    if their <= 0 or not (1 / Decimal(str(parameters.rhythmic_variation_ratio)) <= their / span
                                          <= Decimal(str(parameters.rhythmic_variation_ratio))):
                        continue
                    offer(track, "rhythmic-variation", window, window[0].p - query[0].p, None)
    # Drop partial matches contained in a complete match.
    complete_sets = [k for k, v in found.items() if v["relationship"] != "partial"]
    for keys in [k for k, v in found.items() if v["relationship"] == "partial"]:
        if any(keys <= other for other in complete_sets):
            del found[keys]
    return sorted(found.values(), key=lambda m: (PRIORITY.index(m["relationship"]), m["rows"][0].t, m["track"]))


def structural(query, mapped):
    """'structural-reuse' when every matched point is the query's own Event placed by another Clip."""
    pairs = [(q.row["ref"], m.row["ref"]) for q, m in zip(query, mapped) if m is not None]
    if pairs and all(a.get("kind") == "pattern-event" and a.get("pattern") == b.get("pattern")
                     and a.get("event") == b.get("event") and a.get("clip") != b.get("clip") for a, b in pairs):
        return "structural-reuse"
    if pairs and all(a.get("pattern") == b.get("pattern") and a.get("pattern") is not None for a, b in pairs):
        return "same-pattern-family"
    return "independent"


def compute_recurrence(view, rows, parameters):
    query_rows, assumptions = tonal_rows(view, rows, parameters)
    material, more = tonal_rows(view, search_rows(view, parameters), parameters)
    assumptions += [a for a in more if a not in assumptions]
    query = sorted((Point(r) for r in query_rows), key=lambda p: (p.t, p.p))
    if len(query) < parameters.minimum_points:
        return Outcome("insufficient_evidence", None, assumptions,
                       f"The query has {len(query)} pitched points; at least {parameters.minimum_points} are required")
    if len(query) > 64:
        return Outcome("unsupported", None, assumptions, "Queries are limited to 64 points")
    if len(material) > parameters.maximum_points:
        return Outcome("unsupported", None, assumptions,
                       f"The search space has {len(material)} points, above maximum_points {parameters.maximum_points}")
    trivial = is_trivial(query)
    if trivial:
        assumptions.append("The query is trivial (repeated pitch, two pitch classes or one repeated interval); matches may be coincidental")
    assumptions.append("Matching is per Track; cross-Track recurrences are not searched")
    try:
        matches = recurrences(query, by_track(material), parameters)
    except ValueError as error:
        return Outcome("unsupported", None, assumptions, str(error))
    truncated = len(matches) > parameters.maximum_matches
    query_keys = {q.key() for q in query}
    result = []
    for match in matches[:parameters.maximum_matches]:
        first = match["rows"][0]
        result.append({
            "relationship": match["relationship"], "track": match["track"],
            "transposition": match["shift"] if match["relationship"] not in {"register-displacement", "diatonic-transposition"} else None,
            "pitch_class_shift": match["shift"] if match["relationship"] == "register-displacement" else None,
            "scale_step_shift": match["shift"] if match["relationship"] == "diatonic-transposition" else None,
            "time_scale": match["time_scale"], "matched": len(match["rows"]), "of": len(query),
            "start": float(first.t), "end": float(max(m.t for m in match["rows"])),
            "occurrences": [None if m is None else m.row["ref"] for m in match["mapped"]],
            "reuse": structural(query, match["mapped"]),
            "overlaps_query": bool({m.key() for m in match["rows"]} & query_keys)})
    counts = Counter(item["relationship"] for item in result)
    value = {"query": {"points": len(query), "span": float(query[-1].t - query[0].t), "trivial": trivial,
                       "occurrences": [q.row["ref"] for q in query]},
             "matches": result, "counts": dict(sorted(counts.items())), "truncated": truncated,
             "searched_points": len(material)}
    if not result:
        return Outcome("no_qualifying_result", value, assumptions, "No transformation of the query met the criteria")
    return Outcome("ok", value, assumptions)


register(Method(
    id="motif-recurrence", version=1, category="derived", level="meso",
    purpose="Find where selected material recurs exactly, transposed, displaced in register, rhythmically transformed or partially, and whether a recurrence is Pattern reuse.",
    facets=("selection", "pitch", "timing", "track_context"), compute=compute_recurrence,
    parameters=RecurrenceParameters, context=lambda view, p: search_rows(view, p),
    knowledge=lambda p: ("western-tonal-scales",) if p.scale_context else (),
    applicability="The scope is the query (3 to 64 pitched points). Matches are searched per Track in the search scope."))


class DiscoveryParameters(Tonal):
    window: float = Field(default=16, gt=0, le=64, description="Largest time shift between occurrences, in beats")
    maximum_gap: float = Field(default=2, gt=0, le=16, description="Largest onset gap inside one pattern")
    maximum_span: float = Field(default=8, gt=0, le=32)
    minimum_points: int = Field(default=4, ge=3, le=32)
    minimum_occurrences: int = Field(default=2, ge=2, le=64)
    top: int = Field(default=10, ge=1, le=50)
    maximum_pairs: int = Field(default=2_000_000, ge=10, le=10_000_000)


def discover(points, parameters, budget):
    window, gap, span = (Decimal(str(v)) for v in (parameters.window, parameters.maximum_gap, parameters.maximum_span))
    vectors = defaultdict(list)
    pairs = 0
    for i, a in enumerate(points):
        for b in points[i + 1:]:
            if b.t - a.t > window:
                break
            if b.t == a.t:
                continue
            vectors[(b.t - a.t, b.p - a.p)].append(a)
            pairs += 1
            if pairs >= budget:
                return {}, True
    shapes = {}
    for members in vectors.values():
        if len(members) < parameters.minimum_points:
            continue
        run = [members[0]]
        for point in [*members[1:], None]:
            if point is not None and point.t - run[-1].t <= gap and point.t - run[0].t <= span:
                run.append(point)
                continue
            if len(run) >= parameters.minimum_points:
                origin = run[0]
                shape = tuple((p.t - origin.t, p.p - origin.p) for p in run)
                shapes.setdefault(shape, run)
            if point is not None:
                run = [point]
    return shapes, False


def occurrences(shape, points, index):
    result = []
    for anchor in points:
        mapped = [index.get((anchor.t + dt, anchor.p + dp)) for dt, dp in shape]
        if all(mapped):
            result.append(mapped)
    return result


def compute_discovery(view, rows, parameters):
    rows, assumptions = tonal_rows(view, rows, parameters)
    if not rows:
        return Outcome("not_applicable", None, assumptions, "No pitched material in scope")
    assumptions.append("Discovery is per Track; cross-Track recurrences are not searched")
    candidates, trivial, truncated = [], 0, False
    for track, points in sorted(by_track(rows).items()):
        shapes, cut = discover(points, parameters, parameters.maximum_pairs)
        truncated |= cut
        index = {(p.t, p.p): p for p in points}
        for shape, run in shapes.items():
            if is_trivial(run):
                trivial += 1
                continue
            found = occurrences(shape, points, index)
            if len(found) < parameters.minimum_occurrences:
                continue
            covered = {p.key() for occurrence in found for p in occurrence}
            candidates.append({"track": track, "shape": shape, "found": found, "coverage": len(covered), "covered": covered})
    candidates.sort(key=lambda c: (-c["coverage"], -len(c["shape"]), c["track"], [(float(t), p) for t, p in c["shape"]]))
    chosen = []
    for candidate in candidates:
        if any(candidate["covered"] <= other["covered"] and candidate["track"] == other["track"] for other in chosen):
            continue  # Redundant sub-pattern of a pattern already reported.
        chosen.append(candidate)
        if len(chosen) == parameters.top:
            break
    result = []
    for rank, c in enumerate(chosen, 1):
        result.append({
            "rank": rank, "track": c["track"], "points": len(c["shape"]), "coverage": c["coverage"],
            "shape": [[float(t), p] for t, p in c["shape"]],
            "occurrences": [{"start": float(o[0].t), "transposition": o[0].p - c["found"][0][0].p,
                             "refs": [p.row["ref"] for p in o],
                             "reuse": "first" if o is c["found"][0] else structural(c["found"][0], o)}
                            for o in c["found"]]})
    value = {"patterns": result, "excluded_trivial": trivial, "truncated": truncated}
    if truncated:
        assumptions.append("The pair budget was reached; discovery is incomplete")
    if not result:
        return Outcome("no_qualifying_result", value, assumptions, "No non-trivial repeated pattern met the criteria")
    return Outcome("ok", value, assumptions)


register(Method(
    id="motif-discovery", version=1, category="estimated", level="meso",
    purpose="Discover repeated, compact point patterns per Track (windowed SIA) and rank them by coverage.",
    facets=("selection", "pitch", "timing", "track_context"), compute=compute_discovery, parameters=DiscoveryParameters,
    applicability="Pitched material; bounded by window, span and pair budget. Rankings say nothing about musical importance.",
    score={"name": "coverage", "probability": False,
           "meaning": "Distinct occurrences (events) covered by all occurrences of the pattern",
           "comparable": "Only among patterns of one observation"}))
