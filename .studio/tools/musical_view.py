# SPDX-License-Identifier: GPL-3.0-or-later
"""A read-only, identity-preserving musical view of one exact composition revision.

The view is derived and never persisted as a second score. Every occurrence keeps the authored
identities it came from: Pattern clip occurrences keep (track, clip, pattern, pattern revision, event),
legacy v1 notes keep (track, note index), and sung vocal notes keep (track, phrase, note, syllable,
shared lyric). Audio clips are listed as placements only; their content is not symbolic material.

Timing is authored beat time. The authored view is the default and its facets never depend on a
Performance. On request, a performed layer is attached: each instrumental occurrence gains a `performed`
record (the realized beat, gate, millisecond deviation, velocity, articulation and lane of one Performance),
and separate `performance.*` facets cover only that layer. Editing a Performance therefore leaves every
authored facet, and every Observation that reads only authored facets, current. Performed timing is a
realization of the score, never notation: an authored beat that was historically humanized remains authored.
Tempo is the authored constant tempo; meter is the authored meter.

Canonical serialization: facet digests are SHA-256 of `mia_sound.canonical` (sorted keys, compact
separators, no NaN). Beat values are the authored JSON numbers; derived beat sums use decimal
arithmetic (`composition.beat`) and are serialized as floats. Digests are reproducible for identical
authored input on one platform; no cross-platform floating point reproducibility is claimed.
"""
from decimal import Decimal

from . import paths
from .composition import ProjectV2, beat, project_events, read_project
from .composition_ops import checksum, history_path, load_snapshot
from .mia_sound import digest
from .timemap import TimeMap

PITCHEDNESS = ("pitched", "unpitched", "mixed", "unknown")
VIEW_VERSION = 1


def _number(value):
    value = float(value)
    return int(value) if value.is_integer() else value


def _end(start, duration):
    return _number(beat(start) + beat(duration))


def source_bytes(project_id, revision=None):
    """Return (raw manifest bytes, sha256) for the current revision or an exact History snapshot."""
    spec = paths.locate(project_id)
    raw = spec.read_bytes()
    if revision is None or checksum(raw) == revision:
        return raw, checksum(raw)
    current = read_project(raw)
    file = history_path(current, revision)
    if not file.exists():
        raise ValueError("Unknown composition revision; reload the current project")
    load_snapshot(current, revision)
    return file.read_bytes(), revision


def track_contexts(value, tracks):
    """Authored track context or an explicit 'not declared' record. Roles never come from names."""
    declared = {item["track"]: item for item in value.get("track_context", [])}
    result = {}
    for track in tracks:
        item = declared.get(track)
        result[track] = {"track": track, "declared": item is not None,
                         "roles": list(item.get("roles", [])) if item else [],
                         "pitchedness": item.get("pitchedness", "unknown") if item else "unknown",
                         "note": item.get("note") if item else None}
    return result


def build(raw, revision):
    """Derive the musical view from exact manifest bytes."""
    return from_project(read_project(raw), revision)


def from_project(project, revision):
    value = project.model_dump()
    occurrences, tracks, audio = [], [], []
    if isinstance(project, ProjectV2):
        for track in project.tracks:
            tracks.append({"id": track.id, "name": track.name, "lane": "pattern", "instrument": track.instrument})
        by_revision = {(p.id, p.revision): p for p in project.patterns}
        placed = project_events(project.patterns, project.clips, project.tracks, project.beats, project.instruments)
        clips = {clip.id: clip for clip in project.clips}
        for track, rows in placed.items():
            for clip_id, event_id, kind, note in rows:
                clip = clips[clip_id]
                event = next(e for e in by_revision[(clip.pattern, clip.pattern_revision)].events if e.id == event_id)
                occurrences.append({
                    "ref": {"kind": "pattern-event", "track": track, "clip": clip_id, "pattern": clip.pattern,
                            "pattern_revision": clip.pattern_revision, "event": event_id},
                    "kind": kind, "beat": note.beat, "duration": note.duration, "key": note.pitch,
                    "velocity": note.velocity, "pattern_beat": event.beat})
        for track in project.vocal_tracks:
            tracks.append({"id": track.id, "name": track.name, "lane": "vocal", "voice": track.voice})
            for phrase in track.phrases:
                if phrase.melody is None:
                    continue
                for note in phrase.melody.notes:
                    occurrences.append({
                        "ref": {"kind": "vocal-note", "track": track.id, "phrase": phrase.id, "note": note.id,
                                "syllable": note.syllable, "lyrics": phrase.lyrics},
                        "kind": "vocal-note", "beat": _end(phrase.start, note.beat), "duration": note.duration,
                        "key": note.pitch, "velocity": None, "pattern_beat": None})
        for track in project.audio_tracks:
            tracks.append({"id": track.id, "name": track.name, "lane": "audio"})
        time_map = TimeMap.of(project)
        for clip in project.audio_clips:
            start, frames = clip.placement(time_map)
            if time_map.constant_tempo and clip.anchor == "beat":
                duration = _number(Decimal(frames) * Decimal(str(project.tempo)) / (Decimal(60) * project.sample_rate))
            else:   # the musical extent of unstretched audio follows the Tempo Map
                duration = round(clip.end_beat(time_map) - clip.start_beat(time_map), 9)
            audio.append({"ref": {"kind": "audio-clip", "track": clip.track, "clip": clip.id, "asset": clip.asset},
                          "beat": clip.start if clip.anchor == "beat" else round(clip.start_beat(time_map), 9),
                          "duration": duration, **({"anchor": "time"} if clip.anchor == "time" else {})})
    else:
        for track in project.tracks:
            tracks.append({"id": track.id, "name": track.name, "lane": "legacy", "instrument": track.instrument})
            for index, note in enumerate(track.notes):
                occurrences.append({
                    "ref": {"kind": "legacy-note", "track": track.id, "note_index": index},
                    "kind": "note", "beat": note.beat, "duration": note.duration, "key": note.pitch,
                    "velocity": note.velocity, "pattern_beat": None})
    occurrences.sort(key=lambda item: (beat(item["beat"]), item["ref"]["track"], item["key"]))
    contexts = track_contexts(value, [t["id"] for t in tracks])
    for track in tracks:
        track["context"] = contexts[track["id"]]
    return {
        "view_version": VIEW_VERSION,
        "source": {"project_id": project.id, "schema_version": project.schema_version, "revision": revision,
                   "project_revision": project.revision},
        "tempo": project.tempo, "meter": project.meter, "beats": project.beats,
        "sections": [s.model_dump() for s in project.sections],
        # Legacy free text stays authored context; it is never parsed into typed claims here.
        "authored_context": {"key": project.key, "harmony": list(project.harmony),
                             "annotations": value.get("annotations", [])},
        "tracks": tracks, "occurrences": occurrences, "audio_clips": audio,
        # The authored Tempo and Meter Map, only where the composition has one (historical views are unchanged).
        **({"time": project.time.model_dump(mode="json")} if getattr(project, "time", None) is not None else {}),
    }


# A Pattern revision is provenance of an occurrence, not part of its identity: Event identities are
# stable across revisions, so re-pinning a Clip to a revision with the same Event keeps the occurrence.
PROVENANCE = {"pattern_revision"}


def identity(ref):
    return {k: v for k, v in ref.items() if k not in PROVENANCE}


def ref_key(ref):
    return tuple(sorted((k, v) for k, v in identity(ref).items() if v is not None))


def select(view, scope=None):
    """Occurrences inside a scope: tracks, a section or beat window, and/or explicit occurrence refs.

    An occurrence is inside a window when its onset is; sustained tails are not clipped."""
    scope = scope or {}
    rows = view["occurrences"]
    if scope.get("tracks"):
        known = {t["id"] for t in view["tracks"]}
        missing = set(scope["tracks"]) - known
        if missing:
            raise ValueError(f"Unknown tracks in scope: {', '.join(sorted(missing))}")
        rows = [r for r in rows if r["ref"]["track"] in scope["tracks"]]
    window = scope.get("beats")
    if scope.get("section"):
        section = next((s for s in view["sections"] if s["id"] == scope["section"]), None)
        if section is None:
            raise ValueError(f"Unknown section: {scope['section']}")
        window = [section["start"], section["end"]]
    if window:
        low, high = map(beat, window)
        rows = [r for r in rows if low <= beat(r["beat"]) < high]
    if scope.get("occurrences"):
        wanted = {ref_key(ref) for ref in scope["occurrences"]}
        rows = [r for r in rows if ref_key(r["ref"]) in wanted]
        if len({ref_key(r["ref"]) for r in rows}) != len(wanted):
            raise ValueError("Scope references occurrences that are not in this revision")
    return rows


FACETS = ("selection", "pitch", "timing", "velocity", "sections", "tempo", "track_context",
          "legacy_tonal", "annotations", "audio")
# Facets of the performed layer; available only on a view with an attached Performance.
PERFORMANCE_FACETS = ("performance.identity", "performance.timing", "performance.dynamics", "performance.articulation")


def _performance(view):
    if "performance" not in view:
        raise ValueError("This method reads a Performance: attach one to the view first")
    return view["performance"]


def _performed(row, *fields):
    record = row.get("performed")
    return None if record is None else [record[f] for f in fields]


def facets(view, rows, names):
    """Dependency digests over only the inputs a method reads. Mix, instrument and presentation
    fields are not part of any symbolic facet, so editing them leaves symbolic results current."""
    if any(name.startswith("performance.") for name in names):
        _performance(view)
    tracks = sorted({r["ref"]["track"] for r in rows})
    contexts = {t["id"]: t["context"] for t in view["tracks"]}
    parts = {
        "selection": lambda: [identity(r["ref"]) for r in rows],
        "pitch": lambda: [[identity(r["ref"]), r["kind"], r["key"]] for r in rows],
        "timing": lambda: [[identity(r["ref"]), r["beat"], r["duration"]] for r in rows],
        "velocity": lambda: [[identity(r["ref"]), r["velocity"]] for r in rows],
        "sections": lambda: view["sections"],
        "tempo": lambda: [view["tempo"], view["meter"], view["beats"], *([view["time"]] if "time" in view else [])],
        "track_context": lambda: [contexts[t] for t in tracks],
        "legacy_tonal": lambda: [view["authored_context"]["key"], view["authored_context"]["harmony"]],
        "annotations": lambda: view["authored_context"]["annotations"],
        "audio": lambda: view["audio_clips"],
        "performance.identity": lambda: _performance(view)["id"],
        "performance.timing": lambda: [[identity(r["ref"]), _performed(r, "beat", "duration", "offset_ms", "lane")] for r in rows],
        "performance.dynamics": lambda: [[[identity(r["ref"]), _performed(r, "velocity", "velocity_hd")] for r in rows],
                                         {t: _performance(view)["gain"].get(t) for t in tracks if _performance(view)["gain"].get(t)}],
        "performance.articulation": lambda: [[identity(r["ref"]), _performed(r, "articulation", "keyswitch")] for r in rows],
    }
    unknown = set(names) - set(parts)
    if unknown:
        raise ValueError(f"Unknown facets: {', '.join(sorted(unknown))}")
    return {name: digest(parts[name]()) for name in sorted(names)}


def attach_performance(view, project, performance="selected"):
    """Attach one Performance's realization to the instrumental occurrences of an authored view.

    `performance` is a Performance identity, "neutral" or "selected". Occurrences the Performance cannot
    realize keep their record with the blocking error listed in view["performance"]["errors"]."""
    from .performance import NEUTRAL, SELECTED, find, perform
    if not isinstance(project, ProjectV2):
        raise ValueError("Performances require a v2 composition")
    chosen = find(project, SELECTED if performance in (None, "selected") else performance)
    identity = chosen.id if chosen else NEUTRAL
    realized = perform(project, identity, strict=False)
    by_ref = {(o["track"], o["clip"], o["event"]): o for o in realized.occurrences}
    for row in view["occurrences"]:
        ref = row["ref"]
        if ref["kind"] != "pattern-event":
            continue
        o = by_ref.get((ref["track"], ref["clip"], ref["event"]))
        if o is not None:
            row["performed"] = {"beat": o["beat"], "duration": o["duration"], "offset_ms": o["offset_ms"],
                                "start_seconds": o["start_seconds"], "velocity": o["velocity"],
                                "velocity_hd": o["velocity_hd"], "articulation": o["articulation"],
                                "keyswitch": o["keyswitch"], "lane": o["lane"], "directives": o["directives"]}
    view["performance"] = {"id": identity, "name": chosen.name if chosen else "Neutral",
                           "selected": identity == (project.selected_performance or NEUTRAL),
                           "resolved_digest": realized.digest(), "errors": realized.errors, "lanes": realized.lanes,
                           "gain": realized.gain}
    return view


def inspect_view(project_id, revision=None, scope=None, include_occurrences=True, performance=None):
    raw, sha = source_bytes(project_id, revision)
    view = build(raw, sha)
    if performance is not None:
        attach_performance(view, read_project(raw), performance)
    rows = select(view, scope)
    result = {key: value for key, value in view.items() if key != "occurrences"}
    result["selected"] = len(rows)
    result["facets"] = facets(view, rows, FACETS + (PERFORMANCE_FACETS if performance is not None else ()))
    if include_occurrences:
        result["occurrences"] = rows
    return result
