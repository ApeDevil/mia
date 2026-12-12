# SPDX-License-Identifier: GPL-3.0-or-later
"""Proposals: inert, explained alternatives for selected material, applied only by explicit decision.

A Proposal is immutable once written. It records the exact source revision, the scope, the
generator and its version, the request (transformations, constraints, application), a rationale,
evidence, and for every alternative its derived Events, the exact composition batch, the predicted
semantic diff and the predicted resulting manifest digest. Generating a Proposal never touches the
score. Decisions are separate append-only records.

Applying an alternative requires the project to still be at the Proposal's source revision (stale
Proposals are rejected; there is no rebase) and an explicit decision. Before the score transaction
an intent record is written; after it the decision. If the process stops between the two, the next
apply, reject or inspect recovers: an intent whose predicted result exists in the current manifest
or History becomes an `applied` decision marked as recovered, otherwise `apply-abandoned`. A
Proposal is applied at most once; retrying returns the earlier result while it is current.

Decision records state who asserted a decision and through which channel. Mia's local server has no
user authentication: the record is an attestation, not proof of identity. An agent cannot record a
human confirmation.

The motif-variation generator applies fixed, documented rules. Mia never claims that a variation is
musically better than the original or than another alternative.
"""
import fcntl
import hashlib
import json
import os
from datetime import datetime, timezone
from decimal import Decimal
from uuid import uuid4

from . import paths
from .composition import beat, read_project
from .mia_sound import atomic_json, canonical, digest

GENERATOR = {"id": "motif-variation", "version": 1}
AUTHENTICATION = "none: local, self-reported attestation"
NOT_BETTER = "Rule-based alternatives for audition. Mia makes no claim that any alternative is better than the original or another."


def now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def folder(project_id, proposal_id=None):
    base = paths.resolve("project:Experiments/Proposals", project_id)
    if proposal_id is None:
        return base
    if not isinstance(proposal_id, str) or len(proposal_id) != 64 or any(c not in "0123456789abcdef" for c in proposal_id):
        raise ValueError("Invalid proposal identity")
    return base / proposal_id


def write_once(file, value):
    """Create an immutable record; an identical existing record is accepted, a different one refused."""
    file.parent.mkdir(parents=True, exist_ok=True)
    try:
        atomic_json(file, value)
    except FileExistsError:
        if json.loads(file.read_bytes()) != json.loads(canonical(value)):
            raise ValueError(f"Immutable record {file.name} already exists with different content") from None


def load(project_id, proposal_id):
    file = folder(project_id, proposal_id) / "proposal.json"
    if not file.exists():
        raise ValueError("Unknown proposal")
    record = json.loads(file.read_bytes())
    if record["id"] != proposal_id:
        raise ValueError("Proposal record does not match its identity")
    return record


def decisions(project_id, proposal_id):
    base = folder(project_id, proposal_id) / "decisions"
    return [json.loads(f.read_bytes()) for f in sorted(base.glob("*.json"))] if base.exists() else []


def append_decision(project_id, proposal_id, value):
    """Append-only: each decision gets the next sequence number and is created exclusively."""
    base = folder(project_id, proposal_id) / "decisions"
    base.mkdir(parents=True, exist_ok=True)
    while True:
        sequence = len(list(base.glob("*.json"))) + 1
        record = {"sequence": sequence, "at": now(), **value}
        try:
            atomic_json(base / f"{sequence:04d}-{value['kind']}.json", record)
            return record
        except FileExistsError:
            continue


# ---- Transformations -------------------------------------------------------------------------

def _num(value):
    value = float(value)
    return int(value) if value.is_integer() else value


def scale_of(constraints):
    from .music_theory.knowledge import entries
    scale = (constraints or {}).get("scale")
    if not scale:
        return None
    steps = entries("western-tonal-scales")
    if scale["scale"] not in steps:
        raise ValueError(f"Unknown scale {scale['scale']}")
    return scale["tonic_pitch_class"], steps[scale["scale"]].steps


def degree(key, scale):
    from .analysis_motif import degree as find
    return find(key, *scale)


def from_degree(value, scale):
    tonic, steps = scale
    octave, index = divmod(value, len(steps))
    return tonic + 12 * octave + steps[index]


class Excluded(ValueError):
    pass


def transform(events, spec, scale):
    """Apply one transformation to selected events [{id, kind, beat, duration, key, velocity}]."""
    kind = spec["kind"]
    origin = min(beat(e["beat"]) for e in events)
    end = max(beat(e["beat"]) + beat(e["duration"]) for e in events)
    result = []
    for e in events:
        item = dict(e)
        start, length, key = beat(e["beat"]), beat(e["duration"]), e["key"]
        if kind == "chromatic-transposition":
            key += spec["semitones"]
        elif kind in {"diatonic-transposition", "inversion"} and (kind == "diatonic-transposition" or spec.get("mode") == "diatonic"):
            if scale is None:
                raise Excluded(f"{kind} needs a key or scale constraint")
            d = degree(key, scale)
            if d is None:
                raise Excluded(f"Key {key} is not a tone of the declared scale")
            if kind == "diatonic-transposition":
                key = from_degree(d + spec["steps"], scale)
            else:
                axis = degree(spec.get("axis", events[0]["key"]), scale)
                if axis is None:
                    raise Excluded("The inversion axis is not a tone of the declared scale")
                key = from_degree(2 * axis - d, scale)
        elif kind == "inversion":
            key = 2 * spec.get("axis", events[0]["key"]) - key
        elif kind == "retrograde":
            start = origin + (end - (start + length))
        elif kind in {"augmentation", "diminution"}:
            factor = Decimal(str(spec["factor"]))
            start, length = origin + (start - origin) * factor, length * factor
        elif kind == "rhythmic-displacement":
            start += Decimal(str(spec["beats"]))
        else:
            raise ValueError(f"Unknown transformation {kind}")
        if not 0 <= key <= 127:
            raise Excluded(f"Key {key} is outside the MIDI range")
        if start < 0:
            raise Excluded("The result would start before the Pattern begins")
        item.update(beat=_num(start), duration=_num(length), key=key)
        result.append(item)
    result.sort(key=lambda e: (beat(e["beat"]), e["key"]))
    return result


def describe(spec):
    kind = spec["kind"]
    return {
        "chromatic-transposition": lambda: f"Transposes the selection by {spec['semitones']:+d} semitones; intervals and rhythm are unchanged.",
        "diatonic-transposition": lambda: f"Moves every tone {spec['steps']:+d} steps within the declared scale; interval sizes follow the scale, rhythm is unchanged.",
        "inversion": lambda: f"Mirrors the {spec.get('mode', 'chromatic')} intervals around key {spec.get('axis', 'of the first note')}; rhythm is unchanged.",
        "retrograde": lambda: "Reverses the order of the selection in time within its original span.",
        "augmentation": lambda: f"Multiplies onsets and durations by {spec['factor']} from the first onset; pitches are unchanged.",
        "diminution": lambda: f"Multiplies onsets and durations by {spec['factor']} from the first onset; pitches are unchanged.",
        "rhythmic-displacement": lambda: f"Shifts every onset by {spec['beats']:+} beats; pitches and durations are unchanged.",
    }[kind]()


def _readable(error):
    """A validation failure stated in musical terms rather than as a raw schema dump."""
    from pydantic import ValidationError
    if isinstance(error, ValidationError):
        parts = [f"{'.'.join(str(p) for p in e['loc'][-3:])}: {e['msg']}" for e in error.errors(include_url=False)[:3]]
        return "the result does not fit the Pattern or arrangement (" + "; ".join(parts) + ")"
    return str(error)


def check_constraints(original, variant, constraints):
    """Each declared constraint with whether the variant meets it; nothing undeclared is checked."""
    constraints = constraints or {}
    keys = [e["key"] for e in variant]
    checks = []
    if constraints.get("scale"):
        scale = scale_of(constraints)
        outside = sorted({k for k in keys if degree(k, scale) is None})
        checks.append({"name": "scale", "passed": not outside, "detail": f"outside the scale: {outside}" if outside else "all tones in the scale"})
    if constraints.get("key_range"):
        low, high = constraints["key_range"]
        checks.append({"name": "key_range", "passed": low <= min(keys) and max(keys) <= high,
                       "detail": f"keys {min(keys)}-{max(keys)} against {low}-{high}"})
    if constraints.get("register_shift") is not None:
        from statistics import median
        shift = median(keys) - median(e["key"] for e in original)
        checks.append({"name": "register_shift", "passed": abs(shift) <= constraints["register_shift"],
                       "detail": f"median moved {shift:+} semitones (limit {constraints['register_shift']})"})
    if constraints.get("span") is not None:
        span = max(keys) - min(keys)
        checks.append({"name": "span", "passed": span <= constraints["span"], "detail": f"span {span} semitones (limit {constraints['span']})"})
    if constraints.get("event_count"):
        low, high = constraints["event_count"]
        checks.append({"name": "event_count", "passed": low <= len(variant) <= high, "detail": f"{len(variant)} events"})
    if constraints.get("duration") is not None:
        extent = max(beat(e["beat"]) + beat(e["duration"]) for e in variant) - min(beat(e["beat"]) for e in variant)
        checks.append({"name": "duration", "passed": extent <= beat(constraints["duration"]),
                       "detail": f"{_num(extent)} beats (limit {constraints['duration']})"})
    return checks


def relation(original, variant, constraints):
    """Evidence: how the point-set recognizer relates the variant to the original (an independent check)."""
    from .analysis_motif import Point, RecurrenceParameters, recurrences
    from .music_theory.interval import contour

    def points(rows, track):
        return [Point({"ref": {"kind": "pattern-event", "track": track, "event": e["id"]}, "beat": e["beat"], "key": e["key"]})
                for e in sorted(rows, key=lambda e: (beat(e["beat"]), e["key"]))]

    parameters = RecurrenceParameters(scale_context=(constraints or {}).get("scale"), minimum_points=2)
    query = points(original, "original")
    found = recurrences(query, {"variant": points(variant, "variant")}, parameters) if len(query) >= 2 else []
    best = found[0] if found else None
    ordered = lambda rows: [e["key"] for e in sorted(rows, key=lambda e: (beat(e["beat"]), e["key"]))]
    return {"recognized_as": best["relationship"] if best else "none",
            "transposition": best["shift"] if best and best["relationship"] in {"exact", "transposed", "augmentation", "diminution", "rhythmic-variation"} else None,
            "contour": {"original": contour(ordered(original)), "variant": contour(ordered(variant))},
            "method": {"id": "motif-recurrence", "version": 1}}


# ---- Generation --------------------------------------------------------------------------------

def _source(project_id, revision):
    from .composition_ops import checksum
    raw = paths.locate(project_id).read_bytes()
    if checksum(raw) != revision:
        raise ValueError("Project changed; generate proposals from the current revision")
    project = read_project(raw)
    if not hasattr(project, "patterns"):
        raise ValueError("Proposals need composition schema v2")
    return project


def _placement_start(start, shift):
    value = beat(start) + shift
    if value < 0:
        raise ValueError("This alternative starts before the arrangement when placed there; choose a later placement")
    return _num(value)


def build_steps(pattern, selected, variant, application, alternative_seed):
    """The exact composition batch for one alternative."""
    by_id = {e["id"]: e for e in variant}
    fields = ("kind", "beat", "duration", "key", "velocity")
    if application["mode"] == "revision":
        events = [{"id": e.id, **{f: getattr(e, f) for f in fields}} if e.id not in by_id
                  else {"id": e.id, **{f: by_id[e.id][f] for f in fields}} for e in pattern.events]
        steps = [{"action": "pattern_derive", "args": {"pattern_id": pattern.id, "pattern_revision": pattern.revision,
                                                       "mode": "revision", "events": events}}]
        if application.get("update_clips"):
            steps.append({"action": "clip_update_many", "args": {"clip_ids": application["update_clips"],
                                                                  "pattern_revision": {"$ref": [0, "revision"]}}})
        return steps
    # The new Pattern keeps onsets relative to the original selection, so a rhythmic displacement survives.
    # An onset earlier than the selection moves the Pattern origin, and the placement start moves with it.
    selection_origin = min(beat(e["beat"]) for e in selected)
    origin = min(selection_origin, *(beat(e["beat"]) for e in variant))
    extent = max(beat(e["beat"]) + beat(e["duration"]) for e in variant) - origin
    length = max(Decimal(1), extent.to_integral_value(rounding="ROUND_CEILING"))
    events = [{"id": e["id"], **{f: e[f] for f in fields}, "beat": _num(beat(e["beat"]) - origin)} for e in variant]
    steps = [{"action": "pattern_derive", "args": {"pattern_id": pattern.id, "pattern_revision": pattern.revision,
                                                   "mode": "family", "events": events, "duration": _num(length),
                                                   "name": application.get("name") or f"{pattern.name or pattern.id} variation"}}]
    if application.get("placement"):
        steps.append({"action": "clip_place", "args": {"pattern": {"$ref": [0, "id"]}, "pattern_revision": 1,
                                                       "track": application["placement"]["track"],
                                                       "start": _placement_start(application["placement"]["start"], origin - selection_origin)}})
    return steps


def generate(project_id, revision, pattern_id, transformations, pattern_revision=None, event_ids=None,
             constraints=None, application=None):
    from .composition_ops import apply_batch
    project = _source(project_id, revision)
    versions = [p for p in project.patterns if p.id == pattern_id and (pattern_revision is None or p.revision == pattern_revision)]
    if not versions:
        raise ValueError("Unknown pattern revision")
    pattern = max(versions, key=lambda p: p.revision)
    chosen = event_ids or [e.id for e in pattern.events]
    if len(set(chosen)) != len(chosen) or set(chosen) - {e.id for e in pattern.events}:
        raise ValueError("Selected Events must be distinct Events of the Pattern revision")
    selected = [e.model_dump() for e in pattern.events if e.id in chosen]
    if any(e["kind"] != "note" for e in selected):
        raise ValueError("Motif variation applies to pitched note Events; triggers are not transformed")
    if len(selected) < 2:
        raise ValueError("Select at least two note Events")
    application = application or {"mode": "family"}
    if application["mode"] == "revision" and "update_clips" not in application:
        application = {**application, "update_clips": sorted(c.id for c in project.clips
                                                             if c.pattern == pattern.id and c.pattern_revision == pattern.revision)}
    request = {"pattern_id": pattern.id, "pattern_revision": pattern.revision, "event_ids": sorted(chosen),
               "transformations": transformations, "constraints": constraints or {}, "application": application}
    proposal_id = digest({"project": project.id, "source": revision, "generator": GENERATOR, "request": request})
    existing = folder(project_id, proposal_id) / "proposal.json"
    if existing.exists():
        return inspect(project_id, proposal_id)
    scale = scale_of(constraints)
    original_checks = check_constraints(selected, selected, constraints)
    original_fails = {c["name"] for c in original_checks if not c["passed"]}
    notes = []
    alternatives = []
    for index, spec in enumerate(transformations, 1):
        identifier = f"alt-{index}"
        item = {"id": identifier, "transformation": spec}
        chain = spec["steps"] if spec["kind"] == "chain" else [spec]
        try:
            variant = selected
            for step in chain:
                variant = transform(variant, step, scale)
            item["rationale"] = " Then ".join(describe(step) for step in chain)
        except Excluded as error:
            alternatives.append({**item, "status": "excluded", "reason": str(error), "rationale": None})
            continue
        checks = check_constraints(selected, variant, constraints)
        item.update(events=variant, constraints=checks, evidence=relation(selected, variant, constraints))
        failed = [c["name"] for c in checks if not c["passed"]]
        if failed:
            reason = f"Fails constraints: {', '.join(failed)}"
            if original_fails & set(failed):
                reason += f". The original itself fails {', '.join(sorted(original_fails & set(failed)))}"
            alternatives.append({**item, "status": "excluded", "reason": reason})
            continue
        seed = digest({"proposal": proposal_id, "alternative": identifier})
        steps = build_steps(pattern, selected, variant, application, seed)
        try:
            predicted = apply_batch(project_id, revision, steps, identity_seed=seed, dry_run=True)
        except ValueError as error:
            alternatives.append({**item, "status": "excluded", "reason": f"The score would be invalid: {_readable(error)}"})
            continue
        from .composition_ops import checksum
        item.update(status="offered", steps=steps, identity_seed=seed,
                    predicted={"diff": predicted["diff"], "anchor": predicted["anchor"],
                               "revision": checksum(predicted["manifest"]), "changed": predicted["changed"]})
        alternatives.append(item)
    if original_fails:
        notes.append(f"The original selection itself fails {', '.join(sorted(original_fails))}; "
                     "alternatives that keep its pitches fail it too. Choose a constraint the original meets to compare like with like.")
    record = {
        "schema_version": 1, "id": proposal_id, "kind": "proposal", "category": "proposal", "project_id": project.id,
        "source": {"revision": revision, "project_revision": project.revision},
        "scope": {"pattern_id": pattern.id, "pattern_revision": pattern.revision, "event_ids": sorted(chosen),
                  "original": selected},
        "generator": GENERATOR, "request": request, "rationale": NOT_BETTER, "created_at": now(),
        "alternatives": alternatives, "original_constraints": original_checks, "notes": notes,
    }
    write_once(existing, record)
    return inspect(project_id, proposal_id)


# ---- Recovery, applicability and decisions ---------------------------------------------------------

def _committed(project_id, intent):
    """Whether the intended result exists now or in History, recognized by its predicted manifest digest."""
    from .composition_ops import checksum
    spec = paths.locate(project_id)
    if checksum(spec.read_bytes()) == intent["expected_revision"]:
        return True
    return paths.resolve(f"project:History/Composition/{intent['expected_revision']}.json", project_id).exists()


def recover(project_id, proposal_id):
    base = folder(project_id, proposal_id) / "intents"
    if not base.exists():
        return []
    settled = {d.get("intent") for d in decisions(project_id, proposal_id)}
    recovered = []
    for file in sorted(base.glob("*.json")):
        intent = json.loads(file.read_bytes())
        if intent["id"] in settled:
            continue
        if _committed(project_id, intent):
            recovered.append(append_decision(project_id, proposal_id, {
                **intent["decision"], "kind": "applied", "intent": intent["id"], "alternative": intent["alternative"],
                "source_revision": intent["source_revision"], "result_revision": intent["expected_revision"],
                "result_anchor": intent["expected_anchor"], "verified": None, "recovered": True}))
        else:
            recovered.append(append_decision(project_id, proposal_id, {
                "kind": "apply-abandoned", "intent": intent["id"], "alternative": intent["alternative"],
                "reason": "The score transaction did not complete; nothing was applied"}))
    return recovered


def current_state(project_id):
    from .composition_ops import anchor, checksum
    raw = paths.locate(project_id).read_bytes()
    return checksum(raw), anchor(json.loads(raw))


def applicability(project_id, record, history):
    """Whether a Proposal is open, stale, closed, or applied, and whether the applied content is current.

    Applied content is recognized by its authored digest, so undo then redo (a new revision of the same
    content) shows it as current again."""
    current, content = current_state(project_id)
    applied = next((d for d in history if d["kind"] == "applied"), None)
    closed = next((d for d in history if d["kind"] in {"rejected", "withdrawn"}), None)
    if applied:
        return {"state": "applied", "current": content == applied["result_anchor"], "revision": current}
    if closed:
        return {"state": closed["kind"], "current": False, "revision": current}
    if current != record["source"]["revision"]:
        return {"state": "stale", "current": False, "revision": current,
                "reason": "The project changed after this Proposal was generated; generate a new one"}
    return {"state": "open", "current": True, "revision": current}


def previews(project_id, proposal_id):
    base = preview_root(proposal_id)
    result = {}
    if base.exists():
        for item in sorted(base.iterdir()):
            status = item / "result.json"
            if status.exists():
                result[item.name] = json.loads(status.read_bytes())
            elif (item / "started").exists():
                result[item.name] = {"state": "running", "alternative": item.name}
    return result


def inspect(project_id, proposal_id):
    load(project_id, proposal_id)
    with _lock(project_id, proposal_id):
        recover(project_id, proposal_id)
    record = load(project_id, proposal_id)
    history = decisions(project_id, proposal_id)
    return {"proposal": record, "decisions": history, "applicability": applicability(project_id, record, history),
            "previews": previews(project_id, proposal_id)}


def list_proposals(project_id):
    base = folder(project_id)
    items = []
    if base.exists():
        for file in sorted(base.glob("*/proposal.json")):
            record = json.loads(file.read_bytes())
            history = decisions(project_id, record["id"])
            items.append({"id": record["id"], "created_at": record["created_at"], "scope": {k: v for k, v in record["scope"].items() if k != "original"},
                          "source": record["source"], "alternatives": len(record["alternatives"]),
                          "offered": sum(a["status"] == "offered" for a in record["alternatives"]),
                          "applicability": applicability(project_id, record, history), "decisions": len(history)})
    items.sort(key=lambda item: item["created_at"], reverse=True)
    return {"proposals": items}


class _lock:
    def __init__(self, project_id, proposal_id):
        self.file = folder(project_id, proposal_id) / ".lock"

    def __enter__(self):
        self.file.parent.mkdir(parents=True, exist_ok=True)
        self.handle = self.file.open("a")
        fcntl.flock(self.handle, fcntl.LOCK_EX)

    def __exit__(self, *exc):
        self.handle.close()


def attestation(decision):
    if not isinstance(decision, dict):
        raise ValueError("An explicit decision is required")
    decided_by = decision.get("decided_by")
    channel = decision.get("channel")
    if not isinstance(decided_by, str) or not decided_by.strip():
        raise ValueError("A decision must state who decided")
    if channel not in {"browser", "cli", "agent"}:
        raise ValueError("A decision channel is browser, cli or agent")
    human = decision.get("human_confirmed", False)
    if type(human) is not bool:
        raise ValueError("human_confirmed must be a boolean")
    if channel == "agent" and human:
        raise ValueError("An agent cannot record a human confirmation; a person confirms in the browser or CLI")
    from .operations import TRANSPORT
    transport = TRANSPORT.get()
    # The claimed channel must agree with the transport the adapter observed. Only the loopback UI,
    # which requires its per-launch session token, may record a browser decision.
    if (channel == "browser") != (transport == "browser"):
        raise ValueError(f"A {channel} decision cannot arrive through the {transport} transport")
    if channel == "cli" and transport not in {"cli", "in-process"}:
        raise ValueError(f"A cli decision cannot arrive through the {transport} transport")
    statement = decision.get("statement")
    return {"decided_by": decided_by.strip()[:120], "channel": channel, "transport": transport,
            "human_confirmed": human, "identity": "claimed, not verified",
            "statement": statement[:500] if isinstance(statement, str) else None, "authentication": AUTHENTICATION}


def apply(project_id, proposal_id, alternative_id, revision, decision):
    from .composition_ops import anchor, apply_batch, checksum
    attested = attestation(decision)
    with _lock(project_id, proposal_id):
        recover(project_id, proposal_id)
        record = load(project_id, proposal_id)
        history = decisions(project_id, proposal_id)
        applied = next((d for d in history if d["kind"] == "applied"), None)
        current, content = current_state(project_id)
        if applied:
            if applied["result_anchor"] == content and applied["alternative"] == alternative_id:
                from .composition_ops import inspect as state
                return {**state(project_id), "already_applied": True, "decision": applied,
                        "proposal": {"id": proposal_id, "decisions": history}}
            raise ValueError("This Proposal was already applied; it is never applied twice")
        if any(d["kind"] in {"rejected", "withdrawn"} for d in history):
            raise ValueError("This Proposal was rejected or withdrawn")
        if revision != current or current != record["source"]["revision"]:
            raise ValueError("Stale proposal: the project changed after it was generated; generate a new one")
        alternative = next((a for a in record["alternatives"] if a["id"] == alternative_id), None)
        if alternative is None or alternative["status"] != "offered":
            raise ValueError("Choose an offered alternative of this Proposal")
        intent = {"id": uuid4().hex, "alternative": alternative_id, "source_revision": revision,
                  "expected_revision": alternative["predicted"]["revision"],
                  "expected_anchor": alternative["predicted"]["anchor"], "decision": attested, "at": now()}
        write_once(folder(project_id, proposal_id) / "intents" / f"{intent['id']}.json", intent)
        from .performance_proposals import APPLYING
        token = APPLYING.set(proposal_id)   # Only this Proposal's own batch may write directives citing it.
        try:
            result = apply_batch(project_id, revision, alternative["steps"], identity_seed=alternative["identity_seed"])
        finally:
            APPLYING.reset(token)
        verified = (result["diff"] == alternative["predicted"]["diff"] and result["revision"] == alternative["predicted"]["revision"]
                    and anchor(result["project"]) == alternative["predicted"]["anchor"])
        record_decision = _record_applied(project_id, proposal_id, {
            **attested, "kind": "applied", "intent": intent["id"], "alternative": alternative_id,
            "source_revision": revision, "result_revision": result["revision"], "result_anchor": anchor(result["project"]),
            "diff_digest": digest(result["diff"]), "verified": verified, "recovered": False})
        return {**result, "already_applied": False, "decision": record_decision,
                "proposal": {"id": proposal_id, "decisions": decisions(project_id, proposal_id)}}


def _record_applied(project_id, proposal_id, value):
    # Separate so failure between the score commit and this record can be exercised in tests.
    return append_decision(project_id, proposal_id, value)


def reject(project_id, proposal_id, decision, kind="rejected", reason=None):
    if kind not in {"rejected", "withdrawn"}:
        raise ValueError("A Proposal is rejected or withdrawn")
    attested = attestation(decision)
    with _lock(project_id, proposal_id):
        recover(project_id, proposal_id)
        load(project_id, proposal_id)
        history = decisions(project_id, proposal_id)
        if any(d["kind"] == "applied" for d in history):
            raise ValueError("An applied Proposal stays applied in its history; use undo to change the score")
        if any(d["kind"] in {"rejected", "withdrawn"} for d in history):
            raise ValueError("This Proposal is already closed")
        append_decision(project_id, proposal_id, {**attested, "kind": kind,
                                                  "reason": reason[:500] if isinstance(reason, str) else None})
    return inspect(project_id, proposal_id)


# ---- Audio preview in a detached workspace -----------------------------------------------------------

def preview_root(proposal_id):
    return paths.resolve(f"studio:.cache/mia/proposal-previews/{proposal_id}")


def preview_audio(project_id, proposal_id, alternative_id):
    """The rendered preview of one alternative of a Proposal owned by this project."""
    record = load(project_id, proposal_id)
    if alternative_id != "original" and not any(a["id"] == alternative_id for a in record["alternatives"]):
        raise ValueError("Unknown alternative")
    target = preview_root(record["id"]) / paths.identifier(alternative_id)
    status = json.loads((target / "result.json").read_bytes())
    if status.get("state") != "rendered":
        raise ValueError("The preview is not rendered")
    audio = (target / status["audio"]).resolve()
    if not audio.is_relative_to(target.resolve()) or audio.suffix not in {".mp3", ".wav", ".flac"}:
        raise ValueError("Unknown preview audio")
    return audio


def preview(project_id, proposal_id, alternative_id, wait=False):
    """Render an alternative (or 'original') in a detached copy of the project; the project is untouched."""
    import subprocess
    from threading import Thread
    record = load(project_id, proposal_id)
    if alternative_id != "original":
        alternative = next((a for a in record["alternatives"] if a["id"] == alternative_id), None)
        if alternative is None or alternative["status"] != "offered":
            raise ValueError("Choose an offered alternative or 'original'")
    from . import preview_storage
    target = preview_root(proposal_id) / paths.identifier(alternative_id)
    status = target / "result.json"
    if status.exists():
        return json.loads(status.read_bytes())  # Reuse: a preview is rendered at most once.
    preview_storage.record_owner(preview_root(proposal_id), project_id)
    if alternative_id == "original":
        target.mkdir(parents=True, exist_ok=True)
        reused = preview_storage.reuse_original(project_id, record, target)
        if reused:
            atomic_json(status, reused)
            return reused
    preview_storage.ensure_room(project_id)
    target.mkdir(parents=True, exist_ok=True)
    try:
        fd = os.open(target / "started", os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        os.close(fd)
    except FileExistsError:
        return {"state": "running", "alternative": alternative_id}
    with (target / "output.log").open("wb") as log:
        process = subprocess.Popen([str(paths.APP / "music"), "mia-proposal-preview", project_id, proposal_id, alternative_id],
                                   stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)

    def reap():
        code = process.wait()
        if not status.exists():
            atomic_json(status, {"state": "failed", "alternative": alternative_id, "error": f"Preview worker exited ({code})"})

    if wait:
        reap()
        return json.loads(status.read_bytes())
    Thread(target=reap, daemon=True).start()
    return {"state": "running", "alternative": alternative_id}


def preview_worker(project_id, proposal_id, alternative_id):
    """Separate process: render a detached manifest with the workspace root redirected to a copy."""
    import shutil
    from . import studio
    from .preview_storage import record_owner
    record = load(project_id, proposal_id)
    record_owner(preview_root(proposal_id), project_id)
    target = preview_root(proposal_id) / alternative_id
    status = target / "result.json"
    saved = paths.WORKSPACE, paths.RUN
    try:
        source_dir = paths.project_dir(project_id)
        if alternative_id == "original":
            from .composition_ops import checksum, history_path
            raw = paths.locate(project_id).read_bytes()
            if checksum(raw) != record["source"]["revision"]:
                raw = history_path(read_project(raw), record["source"]["revision"]).read_bytes()
        else:
            alternative = next(a for a in record["alternatives"] if a["id"] == alternative_id)
            raw = _detached_manifest(project_id, record, alternative)
        root = target / "workspace"
        if root.exists():
            shutil.rmtree(root)
        project_dir = root / "Projects" / source_dir.name
        (project_dir / "Composition").mkdir(parents=True)
        (project_dir / "Composition/project.json").write_bytes(raw)
        def link(src, dst):
            try:
                os.link(src, dst)
            except OSError:
                shutil.copy2(src, dst)
        if (source_dir / "Assets").exists():
            shutil.copytree(source_dir / "Assets", project_dir / "Assets", copy_function=link, symlinks=True)
        # Retained vocal takes are render inputs referenced by checksum; the rest of History is not needed.
        if (source_dir / "History/VocalTakes").exists():
            shutil.copytree(source_dir / "History/VocalTakes", project_dir / "History/VocalTakes", copy_function=link, symlinks=True)
        # The workspace's own Shared resources, hard-linked, not symlinked: workspace-relative references must
        # resolve inside the detached root. Factory resources stay where the application keeps them.
        own = paths.workspace() / "Shared"
        if own.exists() and own.resolve() != paths.FACTORY.resolve():
            shutil.copytree(own, root / "Shared", copy_function=link, symlinks=True)
        paths.WORKSPACE = root
        paths.RUN = f"preview-{alternative_id}"
        project = studio.load(record["project_id"])
        # A Production Proposal is heard through its Production, whichever one the project has selected.
        scope = record.get("scope") or {}
        heard = scope.get("production_id") if scope.get("kind") == "production" else None
        # A detached preview renders once and is compacted later: its outputs are not pooled (#81).
        studio.render_project(project, pool=False, **({"production": heard} if heard else {}))
        analysis = studio.analyze(project, charts=False)   # a preview is heard, not reviewed: no charts
        audio = studio.audio_path(project, "preview.mp3")
        result = {"state": "rendered", "alternative": alternative_id, "source_revision": record["source"]["revision"],
                  "manifest_revision": hashlib.sha256(raw).hexdigest(),
                  "audio": str(audio.relative_to(target)), "loudness": analysis["loudness"], "passed": analysis["passed"],
                  **({"production": heard} if heard else {})}
    except Exception as error:  # Reported to the caller; the original project is never touched.
        import traceback
        traceback.print_exc()
        result = {"state": "failed", "alternative": alternative_id, "error": f"{type(error).__name__}: {error}"}
    finally:
        paths.WORKSPACE, paths.RUN = saved
    atomic_json(status, result, replace=True)
    return result


def _detached_manifest(project_id, record, alternative):
    """The predicted manifest of an alternative, recomputed from the source revision without writing."""
    from .composition_ops import apply_batch, checksum
    current = checksum(paths.locate(project_id).read_bytes())
    if current != record["source"]["revision"]:
        raise ValueError("The project changed; previews are only rendered for the Proposal's source revision")
    from .performance_proposals import APPLYING
    token = APPLYING.set(record["id"])
    try:
        result = apply_batch(project_id, current, alternative["steps"], identity_seed=alternative["identity_seed"], dry_run=True)
    finally:
        APPLYING.reset(token)
    if checksum(result["manifest"]) != alternative["predicted"]["revision"]:
        raise ValueError("The detached result differs from the predicted result")
    return result["manifest"]
