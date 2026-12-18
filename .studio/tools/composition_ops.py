# SPDX-License-Identifier: GPL-3.0-or-later
"""Shared composition edits. The manifest is the only mutable authority."""
import fcntl
import hashlib
import json
import os
import re
import tempfile
import threading
from contextvars import ContextVar
from uuid import UUID, uuid4, uuid5

from . import vocal_authoring
from . import mia_sound, native_project, paths, studio
from . import audio_tracks
from pydantic import TypeAdapter, ValidationError

from .operations import plain_refusal
from .composition import ProjectV2, Span, beat, execution, migrate_projection, read_project
from .performance import NEUTRAL
from .timemap import synthesis_tempo
from . import time_ops

SECTION_DURATION = TypeAdapter(Span)

MAX_HISTORY = 32


def checksum(data):
    return hashlib.sha256(data).hexdigest()


# State of the composition transaction being built: Pattern families created in it, and an optional
# seed that makes new identities deterministic (used so a Proposal's predicted diff equals its actual diff).
_TRANSACTION = ContextVar("composition_transaction", default=None)
SEEDED = UUID("6d1a3c52-6f0e-4c58-9b8f-0d1f7b0c5a11")


def entity_id():
    state = _TRANSACTION.get()
    if state is not None and state["seed"] is not None:
        state["counter"] += 1
        return uuid5(SEEDED, f"{state['seed']}:{state['counter']}").hex
    return uuid4().hex


def _fresh():
    state = _TRANSACTION.get()
    return state["fresh"] if state is not None else set()


def _touched():
    state = _TRANSACTION.get()
    return state["performances"] if state is not None else set()


PRODUCTION_ACTIONS = {"production_create", "production_edit", "production_duplicate", "production_remove", "production_select"}
PERFORMANCE_ACTIONS = {"performance_create", "performance_edit", "performance_duplicate", "performance_remove",
                       "performance_select", "directive_add", "directives_add", "directive_edit", "directive_remove"}


def _annotated():
    state = _TRANSACTION.get()
    return state["annotated"] if state is not None else set()


def next_revision(value, original):
    """The Pattern revision a transaction writes for `original`, and whether it amends a pending one.

    Every revision written by one transaction is the new project revision. A second change to a
    family in the same transaction amends that pending revision (or a family created in it) instead
    of allocating another identity."""
    target = value["revision"] + 1
    if original["revision"] == target or original["id"] in _fresh():
        return original, True
    if any(p["id"] == original["id"] and p["revision"] == target for p in value["patterns"]):
        raise ValueError(f"Pattern {original['id']} already has a new revision in this transaction; edit that revision")
    import copy
    pattern = copy.deepcopy(original)
    pattern["revision"] = target
    return pattern, False


def history_path(project, digest):
    if not isinstance(digest, str) or not re.fullmatch(r"[a-f0-9]{64}", digest):
        raise ValueError("Invalid snapshot hash")
    return paths.resolve(f"project:History/Composition/{digest}.json", project)


def snapshot(project, raw):
    destination = history_path(project, checksum(raw))
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=destination.parent) as stream:
        stream.write(raw)
        stream.flush()
        os.fsync(stream.fileno())
        try:
            os.link(stream.name, destination)
        except FileExistsError:
            if destination.read_bytes() != raw:
                raise ValueError("Existing history snapshot has changed")
    return destination.stem


def load_snapshot(project, digest):
    raw = history_path(project, digest).read_bytes()
    if checksum(raw) != digest:
        raise ValueError("Composition snapshot checksum mismatch")
    source = read_project(raw)
    if source.id != project.id:
        raise ValueError("Composition snapshot belongs to another project")
    return source


def authored(value):
    # An instrumental v2 document must retain its pre-vocal history anchor.
    return {k: v for k, v in value.items()
            if k not in {"journal", "revision"} and (k not in {"voices", "vocal_tracks"} or v)}


def anchor(value):
    return mia_sound.digest(authored(value))


# Inspection is a pure function of the project file's bytes: the result is kept, as JSON, for the last few exact
# revisions, so repeated and parallel reads of an unchanged project skip validation and projection, and parallel
# first reads of a new revision compute it once (#83).
_INSPECTED = {}
_INSPECTED_LIMIT = 16
_INSPECTED_LOCK = threading.Lock()
_INSPECTING = {}


def inspect(project_id):
    raw = paths.locate(project_id).read_bytes()
    revision = checksum(raw)
    with _INSPECTED_LOCK:
        kept = _INSPECTED.get(revision)
        computing = None if kept is not None else _INSPECTING.get(revision)
        owner = kept is None and computing is None
        if owner:
            computing = _INSPECTING[revision] = threading.Event()
    if computing is not None and not owner:
        computing.wait(30)
        with _INSPECTED_LOCK:
            kept = _INSPECTED.get(revision)
    if kept is not None:
        return json.loads(kept)
    try:
        result = _inspect(raw, revision)
        kept = json.dumps(result, allow_nan=False)
        with _INSPECTED_LOCK:
            while len(_INSPECTED) >= _INSPECTED_LIMIT:
                _INSPECTED.pop(next(iter(_INSPECTED)))
            _INSPECTED[revision] = kept
        return result
    finally:
        if owner:
            with _INSPECTED_LOCK:
                _INSPECTING.pop(revision, None)
            computing.set()


def _inspect(raw, revision):
    project = read_project(raw)
    data = project.model_dump()
    valid_history = isinstance(project, ProjectV2) and project.journal.anchor == anchor(data)
    return {"project": data, "revision": revision, "renderable": bool(execution(project).tracks),
            "can_undo": bool(valid_history and project.journal.undo),
            "can_redo": bool(valid_history and project.journal.redo),
            "protected": project.id in {"MP-001", "MP-002"}}


def assert_editable(project):
    if project.id in {"MP-001", "MP-002"}:
        raise ValueError("Private reference productions are read-only for composition editing")


def check_render_inputs(project):
    # The authored (neutral) interpretation must stay renderable. Performances are checked when they are
    # edited, and reported (never silently changed) when a later composition edit affects them.
    projected = execution(project, None)
    if projected.tracks or any(asset.startswith(("graph-sample-", "audio-sampler-"))
                               for instrument in projected.instruments for asset in instrument.assets):
        studio.validate(projected, allow_empty=True)
    # Empty declared lanes remain drafts, but their instrument references and
    # source files must already be usable.
    for instrument in project.instruments:
        source = paths.resolve(instrument.path, project)
        if not source.exists():
            raise ValueError(f"Missing instrument {instrument.path}")


def migration(project_id, revision, preview_token=None, apply=False):
    if type(apply) is not bool:
        raise ValueError("apply must be a boolean")
    spec = paths.locate(project_id)

    def propose(raw):
        source = read_project(raw)
        if checksum(raw) != revision:
            raise ValueError("Project changed; reload before migrating")
        if isinstance(source, ProjectV2):
            raise ValueError("Project already uses composition schema v2")
        if not source.tracks:
            raise ValueError("Add an instrument track to the draft before migrating")
        proposed = migrate_projection(source, revision)
        check_render_inputs(proposed)
        # Migration increments the production revision after parity was proven.
        value = proposed.model_dump()
        value["revision"] = source.revision + 1
        value["journal"].update(anchor=anchor(value), recent=["Migrated legacy score"])
        token = mia_sound.digest(value)
        return source, value, token

    if not apply:
        source, value, token = propose(spec.read_bytes())
        return {"project": source.id, "revision": revision, "preview_token": token,
                "proposed": value, "validation": "valid", "execution_equal": True,
                "equivalence": "Exact timed engine inputs match v1; no audio rendered in this operation."}
    with (spec.parent / ".mia-edit.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        raw = spec.read_bytes()
        source, value, token = propose(raw)
        assert_editable(source)
        if preview_token != token:
            raise ValueError("Apply requires a matching migration preview token")
        snapshot(source, raw)
        if spec.read_bytes() != raw:
            raise ValueError("Project changed during migration")
        mia_sound.atomic_json(spec, value, replace=True)
        return inspect(project_id)


def one(rows, identity, label):
    for value in rows:
        if value["id"] == identity:
            return value
    raise ValueError(f"Unknown {label}: {identity}")


def pattern_version(value, identity, revision=None):
    versions = [p for p in value["patterns"] if p["id"] == identity]
    if revision is not None:
        versions = [p for p in versions if p["revision"] == revision]
    if not versions:
        raise ValueError("Unknown pattern revision")
    return max(versions, key=lambda p: p["revision"])


def pattern_inspect(project_id, pattern_id, pattern_revision=None):
    result = inspect(project_id)
    if result["project"]["schema_version"] != 2:
        raise ValueError("Project has no authored patterns")
    return {"revision": result["revision"],
            "pattern": pattern_version(result["project"], pattern_id, pattern_revision)}


def choose_fields(values, allowed):
    if not isinstance(values, dict):
        raise ValueError("Unexpected editing fields: expected an object")
    unexpected = sorted(set(values) - set(allowed))
    if unexpected:      # name the fields, so a refusal says what to change (0.14)
        raise ValueError(f"Unexpected editing fields: {', '.join(unexpected)}; accepted: {', '.join(allowed)}")
    return values



def edit(value, action, args):
    """Apply a single semantic command to a detached manifest value."""
    import copy

    if action in {"graph_instrument_create", "graph_instrument_replace", "instrument_track_assign", "instrument_track_create"}:
        from .graph_instruments import edit_instruments
        return edit_instruments(value, action, args)
    if action in audio_tracks.OPERATIONS:
        return audio_tracks.edit(value, action, args, new_id=entity_id, one=one, fields=choose_fields)
    if action in time_ops.ACTIONS:
        return time_ops.edit(value, action, args, new_id=entity_id, fields=choose_fields)
    patterns, clips = value["patterns"], value["clips"]
    if action == "section_append":
        # Extends the arrangement at its end; existing material, Sections and Performances do not move.
        args = choose_fields(args, ["name", "duration"])
        name = args["name"]
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 100:
            raise ValueError("Provide a section name of one to 100 characters")
        duration = SECTION_DURATION.validate_python(args["duration"])
        start = value["beats"]
        end = float(beat(start) + beat(duration))
        section = {"id": entity_id(), "name": name.strip(), "start": start, "end": end}
        value["sections"].append(section)
        value["beats"] = end
        return section
    if action in vocal_authoring.PART_OPERATIONS | vocal_authoring.PHRASE_OPERATIONS:
        return vocal_authoring.edit(value, action, args, new_id=entity_id, one=one, fields=choose_fields)
    if action == "voice_add":
        voice = {"id":entity_id(), **choose_fields(args, ["name","renderer","profile"])}
        value["voices"].append(voice)
        return voice
    if action == "vocal_track_add":
        track = {"id":entity_id(), "bus":"electronic", "gain_db":-4, "pan":0,
                 **choose_fields(args, ["name","voice","bus","gain_db","pan","phrases","effects","expression"])}
        value["vocal_tracks"].append(track)
        return track
    if action in {"vocal_track_edit","vocal_track_remove"}:
        track = one(value["vocal_tracks"], args["track_id"], "vocal track")
        if action == "vocal_track_remove":
            value["vocal_tracks"].remove(track)
        else:
            track.update(choose_fields(args["changes"], ["name","voice","bus","gain_db","pan","phrases","effects","expression"]))
        return track
    for kind, collection, fields in (
        ("vocal_lyrics", "vocal_lyrics", ["language", "text", "syllables"]),
        ("vocal_ensemble", "vocal_ensembles", ["name", "parts", "bus", "gain_db"]),
    ):
        if action == kind + "_add":
            item = {"id": entity_id(), **choose_fields(args, fields)}
            value.setdefault(collection, []).append(item)
            return item
        if action in {kind + "_edit", kind + "_remove"}:
            records = value.get(collection, [])
            item = one(records, args["id"], kind.replace("_", " "))
            if action.endswith("_remove"):
                records.remove(item)
            else:
                item.update(choose_fields(args["changes"], fields))
            return item
    if action in {"take_selection_set", "take_selection_clear"}:
        # Only reached through vocal_take_select / vocal_take_unselect, which compute the intent.
        selections = value.setdefault("take_selections", [])
        current = next((item for item in selections if item["phrase"] == args["phrase"] and item["intent"] == args["intent"]), None)
        if current is not None:
            selections.remove(current)
        if action == "take_selection_set":
            current = {"phrase": args["phrase"], "intent": args["intent"], "take": args["take"]}
            selections.append(current)
            selections.sort(key=lambda item: (item["phrase"], item["intent"]))
        elif current is None:
            raise ValueError("No take is selected for this phrase and intent")
        return current
    if action == "track_mix_edit":
        track = one([*value["tracks"], *value.get("vocal_tracks", []), *value.get("audio_tracks", [])], args["track_id"], "production track")
        changes = choose_fields(args["changes"], ["gain_db", "pan", "bus", "effects"])
        if "effects" in changes:
            changes = {**changes, "effects": {**track["effects"], **choose_fields(
                changes["effects"], ["highpass", "lowpass", "reverb", "room"]
            )}}
        track.update(changes)
        return track
    if action == "pattern_create":
        args = choose_fields(args, ["name","duration","description","events"])
        events = args.get("events") or []
        if not isinstance(events, list):
            raise ValueError("Pattern events must be an array")
        pattern = {"id":entity_id(), "revision":1, **args, "events":[
            {"id":entity_id(), **choose_fields(event, ["beat","duration","kind","key","velocity"])}
            for event in events
        ]}
        patterns.append(pattern)
        _fresh().add(pattern["id"])
        return pattern
    if action == "clip_place":
        args = choose_fields(args, ["pattern","pattern_revision","track","start","source_start","duration"])
        pattern = pattern_version(value, args["pattern"], args.get("pattern_revision"))
        clip = {"id":entity_id(), "pattern_revision":pattern["revision"], "source_start":0,
                "duration":pattern["duration"], **args}
        clips.append(clip)
        return clip
    if action == "clip_update_many":
        identities = args["clip_ids"]
        if (not isinstance(identities, list) or not 1 <= len(identities) <= 128
                or any(not isinstance(item, str) for item in identities) or len(set(identities)) != len(identities)):
            raise ValueError("Select one to 128 distinct clips")
        selected = [one(clips, identity, "clip") for identity in identities]
        pattern_id = selected[0]["pattern"]
        if any(clip["pattern"] != pattern_id for clip in selected):
            raise ValueError("The selected clips must use the same Pattern")
        revision = args["pattern_revision"]
        if type(revision) is not int or revision < 1:
            raise ValueError("Choose an exact positive Pattern revision")
        pattern_version(value, pattern_id, revision)
        for clip in selected:
            clip["pattern_revision"] = revision
        return selected
    if action.startswith("clip_"):
        clip = one(clips, args["clip_id"], "clip")
        if action == "clip_remove":
            clips.remove(clip)
        elif action == "clip_duplicate":
            source = clip["id"]
            clip = {**clip, **choose_fields(args.get("changes", {}), ["start","track"]), "id":entity_id()}
            clips.append(clip)
            if args.get("copy_performance"):
                from .performance_ops import copy_clip_directives
                copy_clip_directives(value, source, clip["id"], None, new_id=entity_id, touched=_touched())
        elif action == "clip_move":
            clip.update(choose_fields(args["changes"], ["start","track"]))
        elif action == "clip_resize":
            clip.update(choose_fields(args["changes"], ["start", "source_start", "duration"]))
        elif action == "clip_update":
            target = pattern_version(value, clip["pattern"], args["pattern_revision"])
            clip["pattern_revision"] = target["revision"]
        elif action == "clip_unique":
            original = pattern_version(value, clip["pattern"], clip["pattern_revision"])
            pattern = duplicate_pattern(original, args.get("name"))
            patterns.append(pattern)
            _fresh().add(pattern["id"])
            clip.update(pattern=pattern["id"], pattern_revision=1)
            if args.get("copy_performance"):
                from .performance_ops import copy_clip_directives
                events = {a["id"]: b["id"] for a, b in zip(original["events"], pattern["events"])}
                copy_clip_directives(value, clip["id"], clip["id"], events, new_id=entity_id, touched=_touched())
        return clip

    if action in PRODUCTION_ACTIONS:
        from .production_ops import edit_production
        return edit_production(value, action, args, new_id=entity_id, one=one, fields=choose_fields)
    if action in PERFORMANCE_ACTIONS:
        from .performance_ops import edit_performance
        return edit_performance(value, action, args, new_id=entity_id, one=one, fields=choose_fields, touched=_touched())
    if action in {"annotation_add", "annotation_edit", "annotation_remove", "track_context_set"}:
        from .annotations import edit_annotations
        return edit_annotations(value, action, args, new_id=entity_id, one=one, fields=choose_fields, annotated=_annotated())
    if action == "pattern_derive":
        return derive_pattern(value, args)
    original = pattern_version(value, args["pattern_id"], args.get("pattern_revision"))
    if action == "pattern_duplicate":
        pattern = duplicate_pattern(original, args.get("name"))
        _fresh().add(pattern["id"])
        patterns.append(pattern)
        return pattern
    # Production revisions advance on undo as well, avoiding reuse after branching.
    pattern, pending = next_revision(value, original)
    if action == "pattern_edit":
        pattern.update(choose_fields(args["changes"], ["name","duration","description"]))
    elif action == "event_add":
        pattern["events"].append({"id":entity_id(), **choose_fields(args["event"], ["beat","duration","kind","key","velocity"])})
    else:
        event = one(pattern["events"], args["event_id"], "event")
        if action == "event_remove":
            pattern["events"].remove(event)
        else:
            change = choose_fields(args.get("changes", {}), ["beat","duration","kind","key","velocity"])
            if action == "event_duplicate":
                pattern["events"].append({**event, **change, "id":entity_id()})
            else:
                event.update(change)
    if not pending:
        patterns.append(pattern)
    return pattern


EVENT_FIELDS = ("kind", "beat", "duration", "key", "velocity")


def derive_pattern(value, args):
    """Write a complete Event list as a new revision of a family, or as a new independent family.

    In 'revision' mode surviving Events keep their identities and new Events get new ones. In 'family'
    mode every Event gets a new identity (Event identities are unique across Patterns) and the result
    maps source Event identities to the new ones."""
    args = choose_fields(args, ["pattern_id", "pattern_revision", "mode", "events", "duration", "name", "description"])
    original = pattern_version(value, args["pattern_id"], args.get("pattern_revision"))
    if args["mode"] not in {"revision", "family"}:
        raise ValueError("Derivation mode must be 'revision' or 'family'")
    existing = {event["id"] for event in original["events"]}
    kept = [event["id"] for event in args["events"] if event.get("id") is not None]
    if len(set(kept)) != len(kept):
        raise ValueError("A source Event identity may be preserved only once")
    if set(kept) - existing:
        raise ValueError("Preserved Event identities must belong to the source Pattern revision")
    mapping = {}
    events = []
    for event in args["events"]:
        source = event.get("id")
        identity = source if (args["mode"] == "revision" and source is not None) else entity_id()
        if source is not None:
            mapping[source] = identity
        events.append({"id": identity, **{field: event[field] for field in EVENT_FIELDS}})
    if args["mode"] == "revision":
        pattern, pending = next_revision(value, original)
        pattern["events"] = events
    else:
        pattern, pending = {"id": entity_id(), "revision": 1, "name": original.get("name"),
                            "duration": original["duration"], "events": events}, False
        if original.get("description") is not None:
            pattern["description"] = original["description"]
        _fresh().add(pattern["id"])
    for field in ("duration", "name", "description"):
        if args.get(field) is not None:
            pattern[field] = args[field]
    if pattern.get("name") is None:
        pattern.pop("name", None)
    if not pending:
        value["patterns"].append(pattern)
    return {**pattern, "derived_from": {"pattern": original["id"], "pattern_revision": original["revision"],
                                        "mode": args["mode"], "event_map": mapping}}


def duplicate_pattern(original, name=None):
    return {**original, "id":entity_id(), "revision":1, "name":name or original["name"],
            "events":[{**event, "id":entity_id()} for event in original["events"]]}


def semantic_changes(old, new):
    """Identity-based differences with before and after values."""
    result = []

    def compare(label, before, after, changes=None):
        left = {item["id"]: item for item in before}
        right = {item["id"]: item for item in after}
        for identity in sorted(left.keys() | right.keys()):
            a, b = left.get(identity), right.get(identity)
            if a == b:
                continue
            if a is None or b is None:
                result.append({"type":f"{label}_{'created' if a is None else 'removed'}",
                               "id":identity, "before":a, "after":b})
            elif changes:
                changes(a,b)
            else:
                for field in sorted(a.keys() | b.keys()):
                    if a.get(field) != b.get(field):
                        result.append({"type":f"{label}_{field}_changed", "id":identity,
                                       "before":a.get(field), "after":b.get(field)})

    def pattern_changes(a,b):
        compare("pattern", [{k:v for k,v in a.items() if k!="events"}],
                [{k:v for k,v in b.items() if k!="events"}])
        compare("event",a["events"],b["events"])

    def latest(value):
        return {item["id"]:pattern_version(value,item["id"]) for item in value.get("patterns",[])}

    before_latest = latest(old)
    # A new revision is compared with the revision its re-pinned Clips played before, not with an unrelated
    # later revision, so the diff describes what changes in the material those Clips actually play.
    old_pins = {clip["id"]: (clip["pattern"], clip["pattern_revision"]) for clip in old.get("clips", [])}
    for clip in new.get("clips", []):
        pinned = old_pins.get(clip["id"])
        if not pinned or pinned[0] != clip["pattern"] or pinned[1] == clip["pattern_revision"]:
            continue
        identity = clip["pattern"]
        exists = any(p["id"] == identity and p["revision"] == clip["pattern_revision"] for p in old.get("patterns", []))
        if identity in before_latest and not exists:
            source = next((p for p in old["patterns"] if p["id"] == identity and p["revision"] == pinned[1]), None)
            if source is not None:
                before_latest[identity] = source
    compare("pattern",before_latest.values(),latest(new).values(),pattern_changes)
    compare("section",old.get("sections",[]),new.get("sections",[]))
    for field in ("tempo", "meter"):
        if old.get(field) != new.get(field):
            result.append({"type": f"{field}_changed", "id": field, "before": old.get(field), "after": new.get(field)})
    old_time, new_time = old.get("time") or {}, new.get("time") or {}
    compare("tempo_point", old_time.get("tempo", []), new_time.get("tempo", []))
    compare("meter_point", old_time.get("meter", []), new_time.get("meter", []))
    if old_time.get("pickup", 0) != new_time.get("pickup", 0):
        result.append({"type": "pickup_changed", "id": "pickup", "before": old_time.get("pickup", 0), "after": new_time.get("pickup", 0)})
    compare("clip",old.get("clips",[]),new.get("clips",[]))
    compare("track",old.get("tracks",[]),new.get("tracks",[]))
    compare("instrument",old.get("instruments",[]),new.get("instruments",[]))
    compare("audio_track",old.get("audio_tracks",[]),new.get("audio_tracks",[]))
    compare("audio_clip",old.get("audio_clips",[]),new.get("audio_clips",[]))
    compare("voice",old.get("voices",[]),new.get("voices",[]))
    compare("vocal_track",old.get("vocal_tracks",[]),new.get("vocal_tracks",[]))
    compare("vocal_lyrics",old.get("vocal_lyrics",[]),new.get("vocal_lyrics",[]))
    compare("vocal_ensemble",old.get("vocal_ensembles",[]),new.get("vocal_ensembles",[]))
    compare("track_context",[{"id":item["track"], **item} for item in old.get("track_context",[])],
            [{"id":item["track"], **item} for item in new.get("track_context",[])])
    compare("annotation",old.get("annotations",[]),new.get("annotations",[]))
    compare("take_selection", [{"id": f"{t['phrase']}:{t['intent']}", **t} for t in old.get("take_selections", [])],
            [{"id": f"{t['phrase']}:{t['intent']}", **t} for t in new.get("take_selections", [])])

    def performance_changes(a, b):
        compare("performance", [{k: v for k, v in a.items() if k != "directives"}],
                [{k: v for k, v in b.items() if k != "directives"}])
        compare("directive", a.get("directives", []), b.get("directives", []))

    compare("performance", old.get("performances", []), new.get("performances", []), performance_changes)
    compare("production", old.get("productions", []), new.get("productions", []))
    if old.get("selected_production") != new.get("selected_production"):
        result.append({"type": "production_selected", "id": new.get("selected_production") or "legacy",
                       "before": old.get("selected_production") or "legacy", "after": new.get("selected_production") or "legacy"})
    if old.get("selected_performance") != new.get("selected_performance"):
        result.append({"type": "performance_selected", "id": new.get("selected_performance") or "neutral",
                       "before": old.get("selected_performance") or "neutral", "after": new.get("selected_performance") or "neutral"})
    return result


def difference(project_id, before=None, after=None):
    current = studio.load_source(project_id)
    if not isinstance(current, ProjectV2):
        raise ValueError("Project has no composition history")
    if before is None:
        before = current.journal.undo[-1] if current.journal.undo else None
    if before is None:
        return []
    a = load_snapshot(current,before)
    b = load_snapshot(current,after) if after else current
    return semantic_changes(a.model_dump(), b.model_dump())


def mutate(project_id, revision, action, **args):
    if action in {"composition_undo", "composition_redo"}:
        return _transact(project_id, revision, action, None)
    # Time points get identities seeded by the exact revision and request, so a time_preview predicts the revision.
    seed = time_ops.seed(revision, action, args) if action in time_ops.ACTIONS else None
    return _transact(project_id, revision, action, lambda value: edit(value, action, args), seed=seed)


def _transact(project_id, revision, action, apply, *, seed=None, summary=None, dry_run=False):
    """One revision-checked transaction: lock, verify the exact source digest, apply, validate, snapshot
    the previous bytes into History and replace the manifest atomically. Nothing is written on error."""
    spec = paths.locate(project_id)
    with (spec.parent / ".mia-edit.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        raw = spec.read_bytes()
        if checksum(raw) != revision:
            raise ValueError("Project changed; reload before saving")
        project = read_project(raw)
        assert_editable(project)
        if not isinstance(project, ProjectV2):
            raise ValueError("Preview and apply explicit composition migration first")
        old = project.model_dump()
        value = project.model_dump()
        journal = value["journal"]
        maintained = journal["anchor"] == anchor(old)
        if not maintained:
            journal = {"undo":[],"redo":[],"recent":[],"anchor":None}
        digest = checksum(raw)
        state = {"seed": seed, "counter": 0, "fresh": set(), "annotated": set(), "performances": set()}
        token = _TRANSACTION.set(state)
        try:
            if apply is None:
                direction = action.removeprefix("composition_")
                if not journal[direction]:
                    raise ValueError(f"No {direction} for this revision; reload after external edits")
                target = load_snapshot(project, journal[direction].pop())
                if not isinstance(target, ProjectV2):
                    raise ValueError("Undo cannot cross migration")
                value = target.model_dump()
                inverse = "redo" if direction == "undo" else "undo"
                journal[inverse].append(digest)
                changed = None
            else:
                changed = apply(value)
                if value.get("productions"):
                    from .production_ops import prune_channels
                    prune_channels(old, value)
                journal["undo"].append(digest)
                journal["redo"].clear()
            for key in ("undo","redo"):
                journal[key] = journal[key][-MAX_HISTORY:]
            value["journal"] = journal
            value["revision"] = project.revision + 1
            # Anchor and compare the canonical shape that will be persisted.
            try:
                canonical = native_project.validate(ProjectV2, value, schema=2)
            except ValidationError as error:     # the refusal in words; the score is unchanged
                raise ValueError(plain_refusal(error)) from None
            if state["annotated"]:
                from .annotations import seal
                canonical = seal(canonical, state["annotated"])
        finally:
            _TRANSACTION.reset(token)
        invalidated = []
        actions = {action} if apply is None or action != "composition_apply" else set(summary or ())
        if actions & (vocal_authoring.PART_OPERATIONS | vocal_authoring.PHRASE_OPERATIONS | {"vocal_track_edit", "vocal_lyrics_edit"} | time_ops.ACTIONS):
            # A tempo change inside a phrase changes its sung request: the take is unselected, its files are kept.
            invalidated = vocal_authoring.clear_changed_selections(project, canonical)
        value = canonical.model_dump()
        changes = semantic_changes(old, value)
        if not changes:
            raise ValueError("Composition edit made no change")
        label = action.replace("_", " ")
        if summary:
            label += f" ({len(summary)} steps)"
        recent = label + ": " + ", ".join(dict.fromkeys(change["type"].replace("_"," ") for change in changes))
        journal["recent"] = [*journal["recent"], recent][-MAX_HISTORY:]
        value["journal"] = journal
        updated = native_project.validate(ProjectV2, value, schema=2)
        updated.journal.anchor = anchor(updated.model_dump())
        check_render_inputs(updated)
        if state["performances"]:
            from .performance import perform
            for identity in sorted(state["performances"]):
                if any(item.id == identity for item in updated.performances):
                    perform(updated, identity, strict=True)
        if dry_run:
            # A detached result for previews and predicted diffs; nothing is written.
            return {"project": updated.model_dump(), "changed": changed, "diff": changes, "anchor": updated.journal.anchor,
                    "manifest": mia_sound.canonical(updated.model_dump()) + b"\n", "invalidated_takes": invalidated}
        snapshot(project, raw)
        if spec.read_bytes() != raw:
            raise ValueError("Project changed during edit")
        mia_sound.atomic_json(spec, updated.model_dump(), replace=True)
        return {**inspect(project_id), "changed":changed, "diff":changes, "invalidated_takes":invalidated}


def resolve_references(args, results, index):
    """Replace {"$ref": [step, "field.path"]} with a scalar returned by an earlier step of the batch."""
    if isinstance(args, dict):
        if set(args) == {"$ref"}:
            reference = args["$ref"]
            if (not isinstance(reference, list) or len(reference) != 2 or type(reference[0]) is not int
                    or not isinstance(reference[1], str)):
                raise ValueError('A reference must be {"$ref": [earlier step index, "field.path"]}')
            step, path = reference
            if not 0 <= step < index:
                raise ValueError("A reference may only name an earlier step")
            target = results[step]
            for part in path.split("."):
                if isinstance(target, dict) and part in target:
                    target = target[part]
                elif isinstance(target, list) and part.isdigit() and int(part) < len(target):
                    target = target[int(part)]
                else:
                    raise ValueError(f"Unresolved reference to step {step} field {path}")
            if isinstance(target, bool) or not isinstance(target, (str, int)):
                raise ValueError(f"Reference to step {step} field {path} is not an identity or revision")
            return target
        return {key: resolve_references(item, results, index) for key, item in args.items()}
    if isinstance(args, list):
        return [resolve_references(item, results, index) for item in args]
    return args


def apply_batch(project_id, revision, steps, identity_seed=None, *, dry_run=False):
    """Apply a bounded list of semantic edits as one revision, one undo entry and one combined diff."""
    from .composition_contracts import ARGUMENTS, BATCH_ACTIONS, MAX_BATCH_STEPS
    from pydantic import ValidationError

    if not isinstance(steps, list) or not 1 <= len(steps) <= MAX_BATCH_STEPS:
        raise ValueError(f"A batch has 1 to {MAX_BATCH_STEPS} steps")

    def run(value):
        results = []
        for index, step in enumerate(steps):
            action = step.get("action") if isinstance(step, dict) else None
            label = f"Step {index + 1} ({action})"
            if action not in BATCH_ACTIONS:
                raise ValueError(f"{label}: not an action a batch may contain")
            try:
                args = resolve_references(step.get("args", {}), results, index)
                if not isinstance(args, dict) or {"project_id", "revision"} & set(args):
                    raise ValueError("Step arguments are an object without project_id or revision")
                if action in ARGUMENTS:
                    ARGUMENTS[action].model_validate({"project_id": project_id, "revision": revision, **args})
                results.append(edit(value, action, args))
            except ValidationError as error:
                raise ValueError(f"{label}: invalid arguments {error.errors(include_url=False)}") from None
            except (ValueError, KeyError, TypeError) as error:
                raise ValueError(f"{label}: {error}") from None
        return results

    return _transact(project_id, revision, "composition_apply", run, seed=identity_seed,
                     summary=[step.get("action") for step in steps if isinstance(step, dict)], dry_run=dry_run)


EDIT_ACTIONS = {
    "instrument_track_assign", "instrument_track_create", "track_mix_edit", "voice_add", "vocal_track_add", "vocal_track_edit", "vocal_track_remove",
    "vocal_lyrics_add", "vocal_lyrics_edit", "vocal_lyrics_remove",
    "vocal_ensemble_add", "vocal_ensemble_edit", "vocal_ensemble_remove",
    "section_append", "pattern_create", "pattern_edit", "pattern_duplicate", "clip_place", "clip_move",
    "clip_duplicate", "clip_remove", "clip_resize", "clip_update", "clip_update_many", "clip_unique", "event_add",
    "event_edit", "event_remove", "event_duplicate", "composition_undo", "composition_redo",
    "pattern_derive", "annotation_add", "annotation_edit", "annotation_remove", "track_context_set",
} | audio_tracks.OPERATIONS | time_ops.ACTIONS | PERFORMANCE_ACTIONS | PRODUCTION_ACTIONS

def operation_for(action):
    def operate(**args):
        return mutate(action=action, **args)
    return operate


def retain_vocal_take(project_id, revision, phrase_id, wav_sha256, run=None):
    from . import vocal_takes

    spec = paths.locate(project_id)
    raw = spec.read_bytes()
    if checksum(raw) != revision:
        raise ValueError("Project changed; reload before retaining a vocal take")
    project = read_project(raw)
    assert_editable(project)
    review = paths.project_dir(project) / "Review"
    if run is not None:
        review = review / "Runs" / paths.identifier(run)
    manifest = json.loads((review / "render.json").read_text())
    if manifest["source_checksums"].get(paths.key(spec)) != revision:
        raise ValueError("Render belongs to a different project revision")
    record = next((item for rows in manifest.get("vocals", {}).values() for item in rows
                   if item["phrase"] == phrase_id), None)
    if record is None or record.get("retained_take"):
        raise ValueError("Choose a newly rendered vocal phrase with an available cached take")
    # A take sung under a Performance is retained for its effective intent (0.10); its provenance records the
    # Performance and directives it was sung with. Retaining never selects.
    provenance = {"phrase": phrase_id}
    if record.get("performance_directives"):
        provenance.update(performance=(manifest.get("identity") or {}).get("performance"),
                          directives=sorted(record["performance_directives"]))
    return vocal_takes.retain(project, record, wav_sha256, source_revision=revision,
                              settings={key: record[key] for key in ("language", "words_per_minute") if key in record},
                              provenance=provenance)


def take_intents(project, phrase_id, performance_id=None):
    """(track, effective intent, neutral intent) of one phrase, computed by Mia, never supplied by a client."""
    from . import mia_review
    from .composition import effective_intent
    from .performance import SELECTED, find
    chosen = SELECTED if performance_id is None else performance_id
    if performance_id not in (None, NEUTRAL) and find(project, performance_id) is None:
        raise ValueError("Unknown Performance")
    track, voice, phrase = mia_review.vocal_performance(execution(project, chosen), phrase_id)
    _, neutral_voice, neutral = mia_review.vocal_performance(execution(project, NEUTRAL), phrase_id)
    return track, effective_intent(voice, phrase, synthesis_tempo(project)), effective_intent(neutral_voice, neutral, synthesis_tempo(project))


def _editable_v2(project_id, revision, message):
    raw = paths.locate(project_id).read_bytes()
    if checksum(raw) != revision:
        raise ValueError(message)
    project = read_project(raw)
    assert_editable(project)
    if not isinstance(project, ProjectV2):
        raise ValueError("Vocal takes require a v2 composition")
    return project


def select_vocal_take(project_id, revision, phrase_id, take, performance_id=None):
    """Select a retained take for the phrase as the given (default: selected) Performance sings it.

    The neutral intent keeps its single authority, the phrase's own `retained_take`; any other intent is a
    `take_selections` entry. The take's recorded intent must equal the intent Mia computes."""
    from . import vocal_takes

    vocal_takes.reference(take, "json")
    project = _editable_v2(project_id, revision, "Project changed; reload before selecting a retained take")
    track, intent, neutral = take_intents(project, phrase_id, performance_id)
    info = vocal_takes.metadata(project, take)
    if info.get("intent_sha256") != intent:
        raise ValueError("This take was sung for a different voice, words or expression than this phrase has now")
    vocal_takes.load(project, take, intent)   # verifies the exact retained audio before any write
    if intent == neutral:
        authored_track = next(item for item in project.vocal_tracks if item.id == track.id)
        phrases = [item.model_copy(update={"retained_take": take}) if item.id == phrase_id else item
                   for item in authored_track.phrases]
        return mutate(project_id, revision, "vocal_track_edit", track_id=track.id,
                      changes={"phrases": [item.model_dump() for item in phrases]})
    return mutate(project_id, revision, "take_selection_set", phrase=phrase_id, intent=intent, take=take)


def unselect_vocal_take(project_id, revision, phrase_id, performance_id=None):
    """Stop using a retained take for the phrase's current effective intent; every take file is kept."""
    project = _editable_v2(project_id, revision, "Project changed; reload before changing a take selection")
    track, intent, neutral = take_intents(project, phrase_id, performance_id)
    if intent == neutral:
        authored_track = next(item for item in project.vocal_tracks if item.id == track.id)
        if not any(item.id == phrase_id and item.retained_take for item in authored_track.phrases):
            raise ValueError("No take is selected for this phrase and intent")
        phrases = [item.model_copy(update={"retained_take": None}) if item.id == phrase_id else item
                   for item in authored_track.phrases]
        return mutate(project_id, revision, "vocal_track_edit", track_id=track.id,
                      changes={"phrases": [item.model_dump(exclude_none=False) for item in phrases]})
    return mutate(project_id, revision, "take_selection_clear", phrase=phrase_id, intent=intent)


OPERATIONS = {
    "composition_inspect":inspect, "composition_migrate":migration, "composition_diff":difference,
    "pattern_inspect":pattern_inspect, "composition_apply":apply_batch, "vocal_take_retain":retain_vocal_take, "vocal_take_select":select_vocal_take, "vocal_take_unselect":unselect_vocal_take,
    "vocal_phrase_audition": vocal_authoring.audition_phrase,
    "vocal_take_inspect": vocal_authoring.inspect_take,
    **{action: operation_for(action) for action in EDIT_ACTIONS | vocal_authoring.PART_OPERATIONS | vocal_authoring.PHRASE_OPERATIONS},
}
