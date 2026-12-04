# SPDX-License-Identifier: GPL-3.0-or-later
"""Authored annotations: editing, resolution status and the explicit legacy key/harmony migration.

An annotation cites material; it never copies it. When an annotation is added or its target is
changed, the transaction records a fingerprint of the cited material. Afterwards the annotation is

- current: every cited entity exists and its pitch and timing equal the fingerprint;
- changed: every cited entity exists but its material differs from what was annotated;
- unresolved: a cited entity no longer exists. The reference is kept exactly as written.

Mia never retargets an annotation. An author can reconfirm a changed annotation, which records a
new fingerprint, or edit or remove it.
"""
from decimal import Decimal

from .composition import ProjectV2, beat
from .mia_sound import digest
from .musical_view import from_project, identity, source_bytes

LEGACY_ALIGNMENT = "Legacy harmony labels have no authored timing; each label was given an equal span of the arrangement"


def material(view, target):
    """(rows, missing) for a target in a musical view."""
    kind = target["type"]
    rows, missing = [], []
    occurrences = view["occurrences"]
    if kind == "occurrences":
        for ref in target["occurrences"]:
            if ref["kind"] == "audio-clip":
                found = [a for a in view["audio_clips"] if a["ref"]["clip"] == ref["clip"]]
            elif ref["kind"] == "pattern-event":
                found = [r for r in occurrences if r["ref"]["kind"] == "pattern-event"
                         and r["ref"]["clip"] == ref["clip"] and r["ref"]["event"] == ref["event"]]
            else:
                found = [r for r in occurrences if r["ref"]["kind"] == "vocal-note"
                         and r["ref"]["phrase"] == ref["phrase"] and r["ref"]["note"] == ref["note"]]
            rows += found
            if not found:
                missing.append(ref)
    elif kind == "pattern":
        rows = [r for r in occurrences if r["ref"].get("pattern") == target["pattern"]
                and r["ref"].get("pattern_revision") == target["pattern_revision"]
                and (not target["events"] or r["ref"]["event"] in target["events"])]
    elif kind == "span":
        tracks = {t["id"] for t in view["tracks"]}
        missing += [{"track": t} for t in target["tracks"] if t not in tracks]
        if beat(target["end"]) > beat(view["beats"]):
            missing.append({"span_end": target["end"]})
        rows = [r for r in occurrences if beat(target["start"]) <= beat(r["beat"]) < beat(target["end"])
                and (not target["tracks"] or r["ref"]["track"] in target["tracks"])]
    else:
        section = next((s for s in view["sections"] if s["id"] == target["section"]), None)
        if section is None:
            missing.append({"section": target["section"]})
        else:
            rows = [r for r in occurrences if beat(section["start"]) <= beat(r["beat"]) < beat(section["end"])]
    return rows, missing


def fingerprint(rows):
    return digest([[identity(r["ref"]), r.get("kind"), r.get("key"), r["beat"], r["duration"]] for r in rows])


def pattern_missing(project, target):
    pattern = next((p for p in project.patterns if p.id == target["pattern"] and p.revision == target["pattern_revision"]), None)
    if pattern is None:
        return [{"pattern": target["pattern"], "pattern_revision": target["pattern_revision"]}]
    events = {e.id for e in pattern.events}
    return [{"event": e} for e in target["events"] if e not in events]


def resolve(project, view, annotation):
    target = annotation["target"]
    rows, missing = material(view, target)
    if target["type"] == "pattern":
        missing += pattern_missing(project, target)
    if missing:
        return "unresolved", f"Cited material no longer exists: {missing}", rows
    if target["type"] == "pattern" and not rows:
        return "historical", "The cited Pattern revision exists, but no current Clip places it", rows
    if target["type"] == "occurrences" and target.get("fingerprint") not in (None, fingerprint(rows)):
        return "changed", "The cited material's pitch or timing changed after it was annotated", rows
    return "current", None, rows


def seal(canonical, identities):
    """Fingerprint newly asserted occurrence targets; refuse assertions about material that does not exist."""
    view = from_project(canonical, "0" * 64)
    value = canonical.model_dump()
    for annotation in value.get("annotations", []):
        if annotation["id"] not in identities:
            continue
        status, reason, rows = resolve(canonical, view, {**annotation, "target": {**annotation["target"], "fingerprint": None}})
        if status == "unresolved":
            raise ValueError(f"Annotation {annotation['id']}: {reason}")
        if annotation["target"]["type"] == "occurrences":
            annotation["target"]["fingerprint"] = fingerprint(rows)
    return ProjectV2.model_validate(value)


ANNOTATION_FIELDS = ["kind", "target", "value", "provenance"]


def edit_annotations(value, action, args, *, new_id, one, fields, annotated):
    if action == "track_context_set":
        args = fields(args, ["track_id", "roles", "pitchedness", "note"])
        entries = value.setdefault("track_context", [])
        current = next((item for item in entries if item["track"] == args["track_id"]), None)
        entry = dict(current or {"track": args["track_id"], "roles": [], "pitchedness": "unknown"})
        for field in ("roles", "pitchedness", "note"):
            if field in args:
                entry[field] = args[field]
        if entry.get("note") is None:
            entry.pop("note", None)
        if current is not None:
            entries.remove(current)
        if entry["roles"] or entry["pitchedness"] != "unknown" or entry.get("note"):
            entries.append(entry)
            entries.sort(key=lambda item: item["track"])
        return entry
    records = value.setdefault("annotations", [])
    if action == "annotation_add":
        annotation = fields(args["annotation"], ANNOTATION_FIELDS)
        if not isinstance(annotation.get("provenance"), dict) or "source" not in annotation["provenance"]:
            raise ValueError("State who asserts this annotation: provenance.source is human for a person's own assertion, "
                             "or agent with the agent's name for an assertion an agent records. Nothing is assumed.")
        if annotation["provenance"].get("source") == "proposal":
            from .performance_proposals import APPLYING
            if APPLYING.get() is None or APPLYING.get() != annotation["provenance"].get("proposal"):
                raise ValueError("Only an applied Proposal's own transaction can add an annotation citing it")
        annotation = {"id": new_id(), **annotation}
        annotation["target"] = {k: v for k, v in annotation["target"].items() if k != "fingerprint"}
        records.append(annotation)
        annotated.add(annotation["id"])
        return annotation
    annotation = one(records, args["annotation_id"], "annotation")
    if action == "annotation_remove":
        records.remove(annotation)
        return annotation
    changes = fields(args["changes"], ["target", "value", "provenance", "reconfirm"])
    reconfirm = changes.pop("reconfirm", False)
    if "provenance" in changes and (not isinstance(changes["provenance"], dict)
                                    or changes["provenance"].get("source") != annotation["provenance"]["source"]
                                    or changes["provenance"].get("agent") != annotation["provenance"].get("agent")):
        raise ValueError("An annotation's attribution cannot be changed. To adopt an agent's assertion as your own, "
                         "add a new annotation with your own provenance and remove the earlier one.")
    if reconfirm not in (True, False):
        raise ValueError("reconfirm must be a boolean")
    annotation.update(changes)
    if "target" in changes or reconfirm:
        annotation["target"] = {k: v for k, v in annotation["target"].items() if k != "fingerprint"}
        annotated.add(annotation["id"])
    return annotation


def status(project_id, revision=None):
    from .composition import read_project
    raw, sha = source_bytes(project_id, revision)
    project = read_project(raw)
    if not isinstance(project, ProjectV2):
        return {"revision": sha, "annotations": []}
    view = from_project(project, sha)
    result = []
    for annotation in project.model_dump().get("annotations", []):
        state, reason, rows = resolve(project, view, annotation)
        provenance = annotation["provenance"]
        result.append({"id": annotation["id"], "kind": annotation["kind"], "status": state, "reason": reason,
                       "value": annotation["value"], "target": annotation["target"]["type"], "source": provenance["source"], "agent": provenance.get("agent"),
                       "occurrences": [r["ref"] for r in rows]})
    return {"revision": sha, "annotations": result}


def legacy_proposals(project, revision):
    from .music_theory.chords import parse_chord
    from .music_theory.keys import parse_key
    existing = {(a.provenance.legacy.field, a.provenance.legacy.index)
                for a in project.annotations if a.provenance.legacy is not None}
    proposed, kept, already = [], [], 0
    end = float(project.beats)
    parsed, reason = parse_key(project.key)
    if ("key", None) in existing:
        already += 1
    elif parsed:
        proposed.append({"kind": "key", "target": {"type": "span", "start": 0, "end": end, "tracks": []},
                         "value": {"tonic": parsed["tonic"], "mode": parsed["mode"]},
                         "provenance": {"source": "legacy-migration", "revision": revision,
                                        "legacy": {"field": "key", "text": project.key},
                                        "note": "Spans the whole arrangement because the legacy key has no timing"}})
    else:
        kept.append({"field": "key", "text": project.key, "reason": reason})
    labels = project.harmony
    if labels:
        step = Decimal(str(project.beats)) / len(labels)
        for index, label in enumerate(labels):
            if ("harmony", index) in existing:
                already += 1
                continue
            chord, why = parse_chord(label)
            if chord is None:
                kept.append({"field": "harmony", "index": index, "text": label, "reason": why})
                continue
            proposed.append({"kind": "chord",
                             "target": {"type": "span", "start": float(step * index), "end": float(step * (index + 1)), "tracks": []},
                             "value": {"symbol": label},
                             "provenance": {"source": "legacy-migration", "revision": revision,
                                            "legacy": {"field": "harmony", "index": index, "text": label},
                                            "note": LEGACY_ALIGNMENT}})
    return proposed, kept, already


def migrate_legacy(project_id, revision, preview_token=None, apply=False):
    """Preview typed annotations proposed from legacy key and harmony text; apply only with the token.

    Legacy text stays in the score unchanged; unparseable or ambiguous labels are reported and kept."""
    from .composition import read_project
    from .composition_ops import _transact, assert_editable, checksum, edit
    from . import paths
    raw = paths.locate(project_id).read_bytes()
    if checksum(raw) != revision:
        raise ValueError("Project changed; reload before migrating annotations")
    project = read_project(raw)
    if not isinstance(project, ProjectV2):
        raise ValueError("Typed annotations need composition schema v2; preview and apply the composition migration first")
    proposed, kept, already = legacy_proposals(project, revision)
    token = digest({"revision": revision, "proposed": proposed})
    preview = {"revision": revision, "preview_token": token, "proposed": proposed, "kept_as_text": kept,
               "already_migrated": already, "legacy_text_unchanged": True,
               "assumptions": [LEGACY_ALIGNMENT] if project.harmony else []}
    if not apply:
        return preview
    assert_editable(project)
    if preview_token != token:
        raise ValueError("Apply requires the preview token of this exact revision")
    if not proposed:
        raise ValueError("No legacy key or harmony text can be migrated")

    def run(value):
        return [edit(value, "annotation_add", {"annotation": item}) for item in proposed]

    # One revision and one undo entry, however many labels the legacy harmony has.
    return _transact(project_id, revision, "annotation_migrate_legacy", run, seed=token)
