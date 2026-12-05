# SPDX-License-Identifier: GPL-3.0-or-later
"""Analysis of the performed layer: how one Performance realizes the authored score.

These methods read the `performance.*` facets beside the authored ones. They describe deviations of
the realization from the authored values; they do not estimate loudness, which needs a render, and they
never treat performed timing as notation.
"""
from collections import Counter, defaultdict
from statistics import median
from typing import Annotated

from pydantic import Field, StringConstraints

from .analysis import Method, Outcome, Parameters, register
from .composition import beat

PerformanceRef = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")]


class PerformanceParameters(Parameters):
    performance: PerformanceRef = Field(default="selected",
                                        description="A Performance identity, 'neutral' or 'selected' (resolved when the analysis runs)")
    exclude_tracks: list[str] = Field(default_factory=list, max_length=64)


def _rows(view, rows, parameters):
    kept = [r for r in rows if r.get("performed") and r["ref"]["track"] not in parameters.exclude_tracks]
    assumptions = [f"Performance {view['performance']['id']} ({view['performance']['name']}) of the authored score"]
    skipped = sum(1 for r in rows if r["ref"]["kind"] == "vocal-note")
    if skipped:
        assumptions.append(f"{skipped} vocal notes are realized by the vocal renderer and are not part of this instrumental analysis")
    if view["performance"]["errors"]:
        assumptions.append(f"The Performance cannot be rendered as it stands ({len(view['performance']['errors'])} blocking errors); "
                           "values describe the requested realization")
    return kept, assumptions


def _summary(values):
    return {"events": len(values), "lowest": min(values), "highest": max(values), "median": median(values),
            "mean": round(sum(values) / len(values), 6)}


def compute_timing(view, rows, parameters):
    rows, assumptions = _rows(view, rows, parameters)
    if not rows:
        return Outcome("not_applicable", None, assumptions, "No instrumental occurrences in scope")
    from .timemap import of_view
    tempo = view["tempo"]
    time_map = of_view(view)
    if time_map.constant_tempo:
        deviation = lambda performed, authored: float(performed - authored) * 60 / tempo
    else:   # elapsed time between the authored and performed positions through the Tempo Map
        deviation = lambda performed, authored: time_map.seconds(float(performed)) - time_map.seconds(float(authored))
    tracks, changed = {}, 0
    for track in sorted({r["ref"]["track"] for r in rows}):
        items = [r for r in rows if r["ref"]["track"] == track]
        onset = [round(deviation(beat(r["performed"]["beat"]), beat(r["beat"])) * 1000 + r["performed"]["offset_ms"], 6)
                 for r in items]
        gate = [round(r["performed"]["duration"] / r["duration"], 6) for r in items]
        lanes = max(r["performed"]["lane"] for r in items) + 1
        changed += sum(1 for o, g in zip(onset, gate) if o or g != 1)
        tracks[track] = {"onset_deviation_ms": _summary(onset), "gate_ratio": _summary(gate), "lanes": lanes}
    return Outcome("ok", {"performance": view["performance"]["id"], "tracks": tracks,
                          "occurrences": len(rows), "deviating": changed}, assumptions +
                   ["Deviations are performed minus authored through the authored TimeMap; the engine's frame rounding is not included"])


register(Method(
    id="performance-timing", version=1, category="derived", level="micro",
    purpose="Onset deviation in milliseconds, gate ratio and execution lanes of one Performance against the authored timing.",
    facets=("selection", "timing", "tempo", "performance.identity", "performance.timing"),
    compute=compute_timing, parameters=PerformanceParameters,
    applicability="Instrumental occurrences of v2 compositions; vocal notes are realized separately."))


def compute_dynamics(view, rows, parameters):
    rows, assumptions = _rows(view, rows, parameters)
    if not rows:
        return Outcome("not_applicable", None, assumptions, "No instrumental occurrences in scope")
    tracks = {}
    for track in sorted({r["ref"]["track"] for r in rows}):
        items = [r for r in rows if r["ref"]["track"] == track]
        performed = [r["performed"]["velocity_hd"] or r["performed"]["velocity"] for r in items]
        change = [round(p - r["velocity"], 6) for p, r in zip(performed, items)]
        tracks[track] = {"performed_velocity": _summary(performed), "change": _summary(change)}
        curve = view["performance"]["gain"].get(track)
        if curve:
            tracks[track]["level_curve_db"] = {"lowest": min(d for _, d in curve), "highest": max(d for _, d in curve),
                                               "breakpoints": len(curve)}
    sections = {}
    for section in view["sections"]:
        inside = [r["performed"]["velocity"] for r in rows if beat(section["start"]) <= beat(r["beat"]) < beat(section["end"])]
        if inside:
            sections[section["id"]] = {"events": len(inside), "median": median(inside)}
    return Outcome("ok", {"performance": view["performance"]["id"], "tracks": tracks, "sections": sections},
                   assumptions + ["Velocity is performed MIDI intent after the instrument's velocity law, not measured loudness",
                                  "Level curves are gain in decibels before Track effects; they change level, not timbre"])


register(Method(
    id="performance-dynamics", version=1, category="derived", level="micro",
    purpose="Performed velocity and its change from the authored baseline per Track and section.",
    facets=("selection", "velocity", "timing", "sections", "performance.identity", "performance.dynamics"),
    compute=compute_dynamics, parameters=PerformanceParameters,
    applicability="Instrumental occurrences of v2 compositions; vocal notes have no velocity."))


def compute_articulation(view, rows, parameters):
    rows, assumptions = _rows(view, rows, parameters)
    if not rows:
        return Outcome("not_applicable", None, assumptions, "No instrumental occurrences in scope")
    tracks = defaultdict(Counter)
    realized = defaultdict(Counter)
    for r in rows:
        name = r["performed"]["articulation"] or "none"
        tracks[r["ref"]["track"]][name] += 1
        if r["performed"]["articulation"]:
            realized[r["ref"]["track"]]["keyswitch" if r["performed"]["keyswitch"] is not None else "approximation"] += 1
    return Outcome("ok", {"performance": view["performance"]["id"],
                          "tracks": {t: dict(sorted(c.items())) for t, c in sorted(tracks.items())},
                          "realization": {t: dict(sorted(c.items())) for t, c in sorted(realized.items())}},
                   assumptions + ["An approximation changes gate and level only; it is not a sampled articulation"])


register(Method(
    id="performance-articulation", version=1, category="derived", level="micro",
    purpose="Articulations of one Performance per Track and whether each is a keyswitch or an approximation.",
    facets=("selection", "performance.identity", "performance.articulation"),
    compute=compute_articulation, parameters=PerformanceParameters,
    applicability="Instrumental occurrences of v2 compositions."))
