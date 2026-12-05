# SPDX-License-Identifier: GPL-3.0-or-later
"""Musical Time operations (Mia 0.12): typed, exact-revision edits of the Tempo Map and Meter Map, and reads.

Edits run inside the v2 composition transaction (composition_ops.edit), so each is one revision with undo and redo,
and the map lives in the composition itself; there is no separate mutable file.

Editing semantics
* ``preserve: "position"`` (default): every musical position stays where it is in beats. Material after a tempo
  change sounds earlier or later; nothing in the score moves.
* ``preserve: "time"``: an explicit ripple. Material at or after the edit keeps its elapsed start time: Clip starts,
  beat-anchored Audio Clips, vocal phrases, Sections, later tempo and meter points and the arrangement end move in
  beats. Events inside a Pattern never move (a Pattern is shared material); Notes inside a Clip that spans the edit
  follow the new tempo. A ripple that would put a later meter change off a bar line is refused.
* Time-anchored Audio Clips keep their elapsed start under every edit, by definition.

The header ``tempo`` and ``meter`` always equal the first points. A map that says nothing beyond the header (one
tempo, one meter without grouping, no pickup) is removed again, so a composition never carries ``time`` it does
not need.
"""
import hashlib
import json
import math
from fractions import Fraction

from pydantic import ValidationError

from .musical_time import MusicalTime, UNITS, exact
from .timemap import Segment, TimeMap, of_value

ACTIONS = {"tempo_point_set", "tempo_point_remove", "meter_point_set", "meter_point_remove", "pickup_set"}
TEMPO_FIELDS = ["beat", "bpm", "unit", "transition"]
METER_FIELDS = ["beat", "numerator", "denominator", "grouping"]


def _initial(value, new_id):
    numerator, denominator = (int(part) for part in value.get("meter", "4/4").split("/"))
    return {"tempo": [{"id": new_id(), "beat": 0.0, "bpm": value["tempo"]}],
            "meter": [{"id": new_id(), "beat": 0.0, "numerator": numerator, "denominator": denominator}]}


def _sync(value, time):
    """Validate the map, keep the header equal to its first points and drop a map that adds nothing."""
    try:
        model = MusicalTime.model_validate(time)
    except ValidationError as error:     # report the refusal in words, without pydantic's framing and links
        raise ValueError("; ".join(item["msg"].removeprefix("Value error, ") for item in error.errors())) from None
    value["tempo"] = float(model.tempo[0].quarter_bpm)
    value["meter"] = model.meter[0].text
    if model.constant_equivalent(value["tempo"], value["meter"]):
        value.pop("time", None)
    else:
        value["time"] = model.model_dump(mode="json")
    return model


def _find(points, args, label):
    if args.get("point_id") is not None:
        match = next((p for p in points if p["id"] == args["point_id"]), None)
        if match is None:
            raise ValueError(f"Unknown {label} point {args['point_id']}")
        return match
    if "beat" in args:
        return next((p for p in points if exact(p["beat"]) == exact(args["beat"])), None)
    return None


ALLOWED = {"tempo_point_set": {"point_id", "preserve", *TEMPO_FIELDS}, "tempo_point_remove": {"point_id", "beat", "preserve"},
           "meter_point_set": {"point_id", "bar", *METER_FIELDS}, "meter_point_remove": {"point_id", "beat"},
           "pickup_set": {"pickup"}}


def _pick(args, allowed):
    return {key: args[key] for key in allowed if args.get(key) is not None}


def edit(value, action, args, *, new_id, fields):
    unknown = set(args) - ALLOWED[action]
    if unknown:
        raise ValueError(f"Unexpected fields for {action}: {', '.join(sorted(unknown))}")
    args = {key: item for key, item in args.items() if item is not None}
    preserve = args.get("preserve", "position")
    if preserve not in ("position", "time"):
        raise ValueError('preserve is "position" or "time"')
    before = of_value(value)
    time = value.get("time") or _initial(value, new_id)
    time = {**time, "tempo": [dict(p) for p in time["tempo"]], "meter": [dict(p) for p in time["meter"]]}
    origin = None
    if action == "tempo_point_set":
        changes = _pick(args, TEMPO_FIELDS)
        if "bpm" not in changes and "transition" not in changes and "unit" not in changes and "beat" not in changes:
            raise ValueError("Give at least one of beat, bpm, unit or transition")
        point = _find(time["tempo"], args, "tempo")
        if point is None:
            if "beat" not in changes or "bpm" not in changes:
                raise ValueError("A new tempo point needs a beat and a tempo")
            point = {"id": new_id(), **changes}
            time["tempo"].append(point)
            created = True
        else:
            if preserve == "time" and "beat" in changes and exact(changes["beat"]) != exact(point["beat"]):
                raise ValueError("Moving a tempo point is position-preserving only; remove and set it instead")
            point.update(changes)
            created = False
        for key in ("unit", "transition"):
            if point.get(key) in (None, "1/4" if key == "unit" else "step"):
                point.pop(key, None)
        time["tempo"].sort(key=lambda p: exact(p["beat"]))
        origin, result = exact(point["beat"]), {"point": point, "created": created}
    elif action == "tempo_point_remove":
        point = _find(time["tempo"], args, "tempo")
        if point is None:
            raise ValueError("Name the tempo point to remove")
        if exact(point["beat"]) == 0:
            raise ValueError("The first tempo point is the header tempo and cannot be removed; set it instead")
        time["tempo"].remove(point)
        if time["tempo"][-1].get("transition") == "linear":
            time["tempo"][-1].pop("transition")       # nothing left to ramp to
        origin, result = exact(point["beat"]), {"removed": point}
    elif action == "meter_point_set":
        changes = _pick(args, METER_FIELDS)
        if "bar" in args:
            if "beat" in changes:
                raise ValueError("Give a bar or a beat, not both")
            changes["beat"] = before.position(int(args["bar"]), 0)
        point = _find(time["meter"], {**args, **({"beat": changes["beat"]} if "beat" in changes else {})}, "meter")
        if point is None:
            if not {"beat", "numerator", "denominator"} <= set(changes):
                raise ValueError("A new meter point needs a position, a numerator and a denominator")
            point = {"id": new_id(), **changes}
            time["meter"].append(point)
        else:
            point.update(changes)
            if "numerator" in changes and "grouping" not in changes:
                point.pop("grouping", None)          # a grouping belongs to the meter it was written for
        if point.get("grouping") is None:
            point.pop("grouping", None)
        time["meter"].sort(key=lambda p: exact(p["beat"]))
        result = {"point": point}
    elif action == "meter_point_remove":
        point = _find(time["meter"], args, "meter")
        if point is None:
            raise ValueError("Name the meter point to remove")
        if exact(point["beat"]) == 0:
            raise ValueError("The first meter point is the header meter and cannot be removed; set it instead")
        time["meter"].remove(point)
        result = {"removed": point}
    else:   # pickup_set
        pickup = args.get("pickup")
        if isinstance(pickup, bool) or not isinstance(pickup, (int, float)) or pickup < 0:
            raise ValueError("A pickup is a non-negative number of quarter notes")
        if pickup:
            time["pickup"] = float(pickup)
        else:
            time.pop("pickup", None)
        result = {"pickup": float(pickup)}
    if preserve == "time":
        if origin is None:
            raise ValueError("Meter and pickup edits never move sound; they are position-preserving only")
        moved = _ripple(value, time, before, origin, created if action == "tempo_point_set" else False)
        result["rippled"] = moved
    model = _sync(value, time)
    result["time"] = model.model_dump(mode="json")
    return result


# ---- Time-preserving ripple ----------------------------------------------------------------------------------------------

def _ripple(value, time, before, origin, created):
    """Move positions at or after ``origin`` so their elapsed start time is unchanged. Returns what moved."""
    points = MusicalTime.model_validate({**time, "meter": time["meter"]}).tempo
    index = next((i for i, p in enumerate(points) if exact(p.beat) == origin), None)
    previous = [p for p in points if exact(p.beat) < origin]
    if previous and previous[-1].transition == "linear":
        raise ValueError("A time-preserving edit cannot change a point that ends a tempo ramp; change the ramp's start "
                         "or edit position-preserving")
    if not before.constant_tempo:
        old_previous = [s for s in before.parts if s.start < origin]
        if created and old_previous and old_previous[-1].end_tempo is not None:
            raise ValueError("A time-preserving edit cannot split a tempo ramp")
    following = [p for p in points if exact(p.beat) > origin]
    start_tempo = (points[index].quarter_bpm if index is not None else previous[-1].quarter_bpm)
    ramp = index is not None and points[index].transition == "linear" and following
    old = (lambda b: before.seconds_exact(b)) if not before.constant_tempo else (lambda b: exact(b) * 60 / exact(before.tempo))
    old_start = old(origin)
    if following:
        end = exact(following[0].beat)
        elapsed = old(end) - old_start
        if ramp:
            t0, t1 = start_tempo, following[0].quarter_bpm
            # Solve the closed form for the ramp length L: elapsed = 60 L / (t1 - t0) * ln(t1 / t0).
            length = Fraction(float(elapsed) * float(t1 - t0) / (60 * math.log(float(t1 / t0)))) if t1 != t0 else elapsed * t0 / 60
            segment = Segment(origin, origin + length, t0, t1, Fraction(0))
        else:
            length = elapsed * start_tempo / 60
            segment = Segment(origin, origin + length, start_tempo, None, Fraction(0))
        shift = origin + length - end
    else:
        end, segment, shift = None, Segment(origin, None, start_tempo, None, Fraction(0)), None

    def move(beat):
        b = exact(beat)
        if b < origin:
            return None
        if end is not None and b >= end:
            new = b + shift
        else:
            new = origin + segment.covered(float(old(b) - old_start))
        return None if new == b else round(float(new), 9)

    moved = []

    def apply(item, key, label):
        if item.get(key) is None:
            return
        new = move(item[key])
        if new is not None:
            moved.append({"kind": label, "id": item.get("id"), "field": key, "before": item[key], "after": new})
            item[key] = new

    for p in time["tempo"]:
        if exact(p["beat"]) > origin:
            apply(p, "beat", "tempo_point")
    for p in time["meter"]:
        if exact(p["beat"]) > origin:
            apply(p, "beat", "meter_point")
    for clip in value.get("clips", []):
        apply(clip, "start", "clip")
    for clip in value.get("audio_clips", []):
        if clip.get("anchor", "beat") == "beat":
            apply(clip, "start", "audio_clip")
    for track in value.get("vocal_tracks", []):
        for phrase in track.get("phrases", []):
            apply(phrase, "start", "vocal_phrase")
    for section in value.get("sections", []):
        apply(section, "start", "section")
        apply(section, "end", "section")
    # The arrangement end follows, but never cuts material: a Clip that spans the edit keeps its length in beats.
    holder = {"id": "arrangement", "beats": value["beats"]}
    apply(holder, "beats", "arrangement")
    extent = max([float(exact(c["start"]) + exact(c["duration"])) for c in value.get("clips", [])]
                 + [s["end"] for s in value.get("sections", [])] + [0.0])
    value["beats"] = max(holder["beats"], extent)
    sections = value.get("sections", [])
    if sections:   # Sections cover the arrangement: the last one ends with it
        last = max(sections, key=lambda item: item["end"])
        last["end"] = value["beats"]
    spanning = [c["id"] for c in value.get("clips", []) if exact(c["start"]) < origin < exact(c["start"]) + exact(c["duration"])]
    if spanning:
        moved.append({"kind": "note", "spanning_clips": spanning,
                      "detail": "Clips spanning the edit keep their Pattern positions; their later Events follow the new tempo"})
    return moved


# ---- Reads ---------------------------------------------------------------------------------------------------------------

def _project(project_id, revision=None):
    from . import composition_ops, paths, studio
    raw = paths.locate(project_id).read_bytes()
    if revision is not None and composition_ops.checksum(raw) != revision:
        raise ValueError("Project changed; reload before reading")
    return studio.read_project(raw), composition_ops.checksum(raw)


def describe(project_id, revision=None):
    """The authored map, its projection and bar lines: what Arrangement lanes and agents read."""
    project, digest = _project(project_id, revision)
    time_map = TimeMap.of(project)
    authored = getattr(project, "time", None)
    return {"project_id": project.id, "revision": digest, "tempo": project.tempo, "meter": getattr(project, "meter", "4/4"),
            "beats": project.beats, "time": authored.model_dump(mode="json") if authored else None,
            "seconds": time_map.seconds(project.beats), "map": time_map.describe(),
            "bars": [{"beat": b, **{k: v for k, v in time_map.bar_of(b).items() if k in ("bar", "meter", "bar_beats")}}
                     for b in time_map.bar_lines(0, project.beats)][:4096]}


def convert(project_id, positions, revision=None):
    """Project positions both ways. Each item names exactly one of beat, seconds, frame or bar (+ offset)."""
    project, digest = _project(project_id, revision)
    time_map = TimeMap.of(project)
    if not isinstance(positions, list) or not 1 <= len(positions) <= 1000:
        raise ValueError("Give 1 to 1000 positions")
    out = []
    for item in positions:
        keys = {"beat", "seconds", "frame", "bar"} & set(item)
        if len(keys) != 1:
            raise ValueError("Each position names exactly one of beat, seconds, frame or bar")
        if "beat" in item:
            beat = float(item["beat"])
        elif "seconds" in item:
            beat = time_map.beats(float(item["seconds"]))
        elif "frame" in item:
            beat = time_map.beat_of_frame(int(item["frame"]))
        else:
            beat = time_map.position(int(item["bar"]), item.get("offset", 0))
        seconds = time_map.seconds(beat)
        out.append({"input": item, "beat": beat, "seconds": seconds, "frame": round(seconds * time_map.sample_rate),
                    "tick": TimeMap.ticks(beat), "tempo": time_map.tempo_at(beat), **time_map.bar_of(beat)})
    return {"revision": digest, "positions": out}


def seed(revision, action, args):
    """Deterministic identities for new points: the same request on the same revision gives the same project."""
    return hashlib.sha256(json.dumps([revision, action, args], sort_keys=True, default=str).encode()).hexdigest()


def preview(project_id, revision, action, args=None):
    """What an edit would do, without writing: the new map and how far material moves in time and in beats."""
    from . import composition_ops
    if action not in ACTIONS:
        raise ValueError(f"Preview covers {sorted(ACTIONS)}")
    project, _ = _project(project_id, revision)
    result = composition_ops._transact(project_id, revision, action,
                                       lambda value: composition_ops.edit(value, action, args or {}), dry_run=True,
                                       seed=seed(revision, action, args or {}))
    after = TimeMap.of(composition_ops.ProjectV2.model_validate(result["project"]))
    before = TimeMap.of(project)
    starts = sorted({float(c.start) for c in project.clips})[:2000]
    moved = [{"beat": b, "seconds_before": before.seconds(b), "seconds_after": after.seconds(b)}
             for b in starts if abs(after.seconds(b) - before.seconds(b)) > 1e-9]
    return {"diff": result["diff"], "changed": result["changed"], "time": result["project"].get("time"),
            "tempo": result["project"]["tempo"], "meter": result["project"].get("meter", "4/4"),
            "seconds_before": before.seconds(project.beats), "seconds_after": after.seconds(result["project"]["beats"]),
            "clip_starts_retimed": moved, "invalidated_takes": result["invalidated_takes"],
            "predicted_revision": composition_ops.checksum(result["manifest"])}


# ---- Grid and snapping -----------------------------------------------------------------------------------------------------

DIVISIONS = {"1/1": Fraction(4), "1/2": Fraction(2), "1/4": Fraction(1), "1/8": Fraction(1, 2), "1/16": Fraction(1, 4),
             "1/32": Fraction(1, 8), "1/64": Fraction(1, 16)}


def division_step(division):
    """'bar', 'beat' (meter units), 'group' (accent groups), a note value such as '1/8', a triplet '1/8T'
    (two thirds of it) or a dotted '1/8.' (one and a half). Returns the MeterMap division."""
    if division in ("bar", "beat", "group"):
        return division
    if not isinstance(division, str):
        raise ValueError("A grid division is bar, beat, group or a note value such as 1/8, 1/8T or 1/8.")
    base, modifier = (division[:-1], division[-1]) if division[-1:] in ("T", ".") else (division, "")
    if base not in DIVISIONS:
        raise ValueError(f"Unknown grid division {division}")
    return DIVISIONS[base] * (Fraction(2, 3) if modifier == "T" else Fraction(3, 2) if modifier == "." else 1)


def grid(project_id, start, end, division="beat", revision=None):
    """Grid positions (with bar:beat labels and accents) in [start, end): a reference for editing, never material."""
    project, digest = _project(project_id, revision)
    time_map = TimeMap.of(project)
    if not 0 <= start < end or end - start > 4096:
        raise ValueError("A grid range is 0 <= start < end, at most 4096 beats")
    positions = time_map.meters.grid(start, end, division_step(division))
    if len(positions) > 20000:
        raise ValueError("The grid is too dense for this range; choose a coarser division or a shorter range")
    accents = dict(time_map.meters.accents(start, end))
    return {"revision": digest, "division": division,
            "positions": [{"beat": float(b), "seconds": time_map.seconds(float(b)), "label": time_map.meters.label(b),
                           **({"accent": accents[b]} if b in accents else {})} for b in positions]}


def snap(project_id, positions, division="beat", mode="nearest", revision=None):
    """Snap beat positions to the grid ("nearest", "floor" or "ceil"); mode "free" returns them unchanged."""
    project, digest = _project(project_id, revision)
    time_map = TimeMap.of(project)
    if mode not in ("nearest", "floor", "ceil", "free"):
        raise ValueError("Snap mode is nearest, floor, ceil or free")
    out = []
    for beat in positions:
        if mode == "free":
            out.append(float(beat))
            continue
        b = exact(beat)
        around = time_map.meters.grid(max(Fraction(0), b - 64), b + 64, division_step(division))
        below = [p for p in around if p <= b] or around[:1]
        above = [p for p in around if p >= b] or around[-1:]
        lo, hi = below[-1], above[0]
        chosen = lo if mode == "floor" else hi if mode == "ceil" else (lo if b - lo <= hi - b else hi)
        out.append(float(chosen))
    return {"revision": digest, "division": division, "mode": mode, "positions": out}
