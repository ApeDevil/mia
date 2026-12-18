# SPDX-License-Identifier: GPL-3.0-or-later
"""Deferred attribution: optional creator defaults resolved into suggested, confirmed and unresolved credits.

Three sources are kept apart (see .studio/docs/architecture/attribution.md):

* the creator profile, private to this machine in the state folder and reused by every project;
* the project's attribution file, Attribution/attribution.json beside Composition, holding project defaults,
  per-item exceptions and an append-only list of confirmed credits;
* the explicit data of each registered asset, which is immutable and always wins.

Subjects are the project, its own audio and every asset the score plays: generated graph bundles and Shared samples
included. Defaults reach only material that is the person's own throughout its lineage.

Reading never writes. Suggestions are computed when read, so a changed profile changes suggestions and never a
confirmed credit. Nothing here touches the score, renders, analysis, asset records or their rights.
"""
import fcntl
import hashlib
import json
import os
import tempfile
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt

from . import paths

PROFILE_SCHEMA = "mia.creator-profile/1"
SCHEMA = "mia.attribution/1"
ROLES = ("creator", "composer", "performer", "producer", "material_description", "language")
Role = Literal["creator", "composer", "performer", "producer", "material_description", "language"]
PROTECTED = {"MP-001", "MP-002"}
PROJECT_SUBJECT = "project"
OWNED_KINDS = {"recording", "audio-recipe", "recorded-sampler"}
PERMISSIONS = ("use", "modify", "commercial", "redistribute")
Origin = Literal["confirmed", "asset", "item", "project", "profile"]
Material = Literal["original", "external", "generated", "mixed", "undeclared"]
GENERATED_KINDS = {"graph-instrument", "graph-sound"}
SettingValue = str | None
LIMITS = {"material_description": 300, "language": 35}


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


def _bounded(values):
    for role, value in values.items():
        if value is not None and (not isinstance(value, str) or not value.strip()
                                  or len(value.strip()) > LIMITS.get(role, 180)):
            raise ValueError(f"A {role.replace('_', ' ')} is 1 to {LIMITS.get(role, 180)} characters, or null to clear it")
    return values


class EmptyArguments(_Strict):
    pass


class ProfileEditArguments(_Strict):
    revision: StrictInt = Field(ge=0, description="The profile revision this edit was based on.")
    values: dict[Role, SettingValue] = Field(description="Role to value; null clears the role.")


class ProfileState(_Strict):
    schema_: str = Field(alias="schema")
    revision: StrictInt
    roles: list[str]
    values: dict[str, str]
    scope: Literal["machine-local"]


class AttributionArguments(_Strict):
    project_id: str = Field(min_length=1, max_length=128)


class SettingsEditArguments(_Strict):
    project_id: str = Field(min_length=1, max_length=128)
    revision: StrictInt = Field(ge=0, description="The attribution revision this edit was based on.")
    defaults: dict[Role, SettingValue] = Field(default_factory=dict,
                                               description="Project defaults that override the profile; null clears.")
    items: dict[str, dict[Role, SettingValue]] = Field(default_factory=dict, max_length=512,
                                                       description="Asset id to per-item exceptions; null clears.")


class Decision(_Strict):
    decided_by: str = Field(min_length=1, max_length=120)
    channel: Literal["browser", "cli", "agent"]
    human_confirmed: StrictBool
    statement: str | None = Field(default=None, max_length=500)


class Confirmation(_Strict):
    subject: str = Field(min_length=1, max_length=128)
    role: Role
    value: str = Field(min_length=1, max_length=300)


class ConfirmArguments(_Strict):
    project_id: str = Field(min_length=1, max_length=128)
    revision: StrictInt = Field(ge=0)
    items: list[Confirmation] = Field(min_length=1, max_length=512)
    decision: Decision


class Suggestion(_Strict):
    value: str
    origin: Literal["asset", "item", "project", "profile"]


class CreditItem(_Strict):
    role: str
    status: Literal["confirmed", "suggested", "unresolved"]
    value: str | None
    origin: Origin | None
    suggestion: Suggestion | None = Field(description="What the current sources resolve to, beneath any confirmation.")
    differs: StrictBool = Field(description="A confirmed value differs from the current suggestion; nothing was rewritten.")


class Permissions(_Strict):
    status: Literal["recorded", "unresolved"]
    license: str | None
    clearance: str | None
    restrictions: list[str]


class Transformation(_Strict):
    asset: str
    kind: str
    steps: list[str]


class Provenance(_Strict):
    source: str | None
    acquired: str | None
    method: str | None
    attribution: str | None
    lineage: list[str]
    transformations: list[Transformation]
    references: list[dict[str, str]]


class Subject(_Strict):
    id: str
    kind: str
    name: str
    material: Material = Field(description="Where the material comes from along its whole lineage; for the project, "
                                           "whether the score plays anything that is not the person's own.")
    own: StrictBool = Field(description="Profile and project defaults apply: the project itself, original material or "
                                        "a graph of this project.")
    items: list[CreditItem]
    permissions: Permissions | None
    provenance: Provenance | None


class CreditsState(_Strict):
    project_id: str
    schema_: str = Field(alias="schema")
    revision: StrictInt
    profile_revision: StrictInt
    defaults: dict[str, str]
    exceptions: dict[str, dict[str, str]]
    subjects: list[Subject]
    summary: dict[str, int]
    historical: list[dict] = Field(description="Confirmed credits whose subject is no longer registered; kept as stored.")
    protected: StrictBool


def now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _write(file, data):
    file.parent.mkdir(parents=True, exist_ok=True)
    handle, temporary = tempfile.mkstemp(dir=file.parent, prefix=f".{file.stem}-", suffix=".json")
    try:
        with os.fdopen(handle, "w") as stream:
            stream.write(json.dumps(data, indent=2, ensure_ascii=False) + "\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, file)
    except BaseException:
        if os.path.exists(temporary):
            os.unlink(temporary)
        raise


@contextmanager
def _locked(file):
    file.parent.mkdir(parents=True, exist_ok=True)
    with (file.parent / f".{file.stem}.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def _read(file, schema, empty):
    if not file.exists():
        return empty
    data = json.loads(file.read_text())
    if data.get("schema") != schema:
        raise ValueError(f"Unsupported attribution schema {data.get('schema')!r} in {file.name}")
    return data


def _merge(stored, changes):
    merged = dict(stored)
    for role, value in _bounded(changes).items():
        if value is None:
            merged.pop(role, None)
        else:
            merged[role] = value.strip()
    return {role: merged[role] for role in ROLES if role in merged}


def _profile_file():
    return paths.STATE / "creator-profile.json"


def _profile():
    return _read(_profile_file(), PROFILE_SCHEMA, {"schema": PROFILE_SCHEMA, "revision": 0, "values": {}})


def _profile_state(data):
    return {"schema": PROFILE_SCHEMA, "revision": data["revision"], "roles": list(ROLES),
            "values": dict(data["values"]), "scope": "machine-local"}


def creator_profile_inspect():
    return _profile_state(_profile())


def creator_profile_edit(revision, values):
    file = _profile_file()
    with _locked(file):
        data = _profile()
        if revision != data["revision"]:
            raise ValueError(f"Creator profile changed (revision {data['revision']}, edit based on {revision}); reload and retry")
        data = {"schema": PROFILE_SCHEMA, "revision": data["revision"] + 1, "values": _merge(data["values"], values)}
        _write(file, data)
    return _profile_state(data)


def _file(project_id):
    return paths.project_dir(project_id) / "Attribution" / "attribution.json"


def _settings(project_id):
    return _read(_file(project_id), SCHEMA,
                 {"schema": SCHEMA, "revision": 0, "defaults": {}, "items": {}, "confirmations": []})


def _project(project_id):
    spec = paths.locate(project_id)
    raw = spec.read_bytes()
    return spec, json.loads(raw), hashlib.sha256(raw).hexdigest()


def _references(manifest):
    found = {}
    for clip in manifest.get("audio_clips") or []:
        found.setdefault(clip["asset"], []).append({"kind": "audio-clip", "clip": clip["id"], "track": clip["track"]})
    for instrument in manifest.get("instruments") or []:
        for asset in instrument.get("assets") or []:
            found.setdefault(asset, []).append({"kind": "instrument", "instrument": instrument["id"]})
    return found


def _project_audio(record):
    return record.get("path", "").startswith("project:") and record.get("origin_kind") in OWNED_KINDS


def _subject_records(project_id, manifest):
    referenced = _references(manifest)
    return {key: record for key, record in paths.registry(project_id).items()
            if _project_audio(record) or key in referenced}


def _explicit(record):
    rights = record.get("rights") if isinstance(record.get("rights"), dict) else {}
    values = {role: value for role, value in (record.get("credits") or {}).items()
              if role in ROLES and isinstance(value, str) and value.strip()}
    for creator in (rights.get("creator"), record.get("creator")):
        if isinstance(creator, str) and creator.strip():
            values.setdefault("creator", creator.strip())
    return values


def _ancestry(records, record):
    chain, seen = [record], {record["id"]}
    while (parent := chain[-1].get("source_asset")) is not None:
        if parent in seen or len(seen) > 16 or parent not in records:
            return chain, False
        seen.add(parent)
        chain.append(records[parent])
    return chain, True


def _material(records, record):
    if record.get("origin_kind") in GENERATED_KINDS:
        return "generated"
    if record.get("path", "").startswith("shared:"):
        return "external"
    if not _project_audio(record):
        return "undeclared"
    chain, complete = _ancestry(records, record)
    methods = {entry["rights"].get("method") if isinstance(entry.get("rights"), dict) else None for entry in chain}
    if not complete or None in methods:
        return "undeclared"
    if methods == {"original"}:
        return "original"
    return "mixed" if "original" in methods else "external"


def _own(project_id, record, material):
    if material == "original":
        return True
    owner = record.get("graph_owner") if record.get("origin_kind") == "graph-instrument" else record.get("sound_owner")
    return material == "generated" and owner == project_id


def _unresolved(record):
    return {"status": "unresolved", "license": record.get("license"), "clearance": record.get("clearance"),
            "restrictions": []}


def _permissions(record):
    rights = record.get("rights")
    if isinstance(rights, dict):
        if rights.get("review_status") != "user-attested" or any(type(rights.get(name)) is not bool for name in PERMISSIONS):
            return _unresolved(record)
        return {"status": "recorded", "license": record.get("license"), "clearance": record.get("clearance"),
                "restrictions": [f"no-{name}" for name in PERMISSIONS if not rights[name]]}
    stated = {"commercial": record.get("commercial_use"), "modify": record.get("modification")}
    if record.get("clearance") != "verified-license" or any(type(value) is not bool for value in stated.values()):
        return _unresolved(record)
    return {"status": "recorded", "license": record.get("license"), "clearance": record.get("clearance"),
            "restrictions": [f"no-{name}" for name in ("modify", "commercial") if not stated[name]]}


def _lineage(records, record):
    chain, transformations, seen = [], [], {record["id"]}
    current = record
    while True:
        steps = [step.get("op", "?") for step in (current.get("recipe") or {}).get("steps", [])]
        if current.get("origin_kind") != "recording":
            transformations.append({"asset": current["id"], "kind": current.get("origin_kind", "unknown"), "steps": steps})
        parent = current.get("source_asset")
        if not parent or parent in seen or len(seen) > 16:
            return chain, transformations
        seen.add(parent)
        chain.append(parent)
        current = records.get(parent)
        if current is None:
            return chain, transformations


def _provenance(records, record, references, material):
    placed = references.get(record["id"], [])
    if material == "generated":
        graph = record.get("origin_kind") == "graph-instrument"
        owner = (record.get("graph_owner") if graph else record.get("sound_owner")) or "Shared"
        source = f"Sound Graph {record.get('graph_id')}" if graph else f"Sound Object {record.get('source')}"
        return {"source": f"{source} ({owner})", "acquired": None, "method": "generated", "attribution": None,
                "lineage": [], "transformations": [], "references": placed}
    if not isinstance(record.get("rights"), dict):
        return {"source": record.get("source"), "acquired": record.get("acquisition_date"), "method": material,
                "attribution": record.get("attribution") or None, "lineage": list(record.get("parents") or []),
                "transformations": [], "references": placed}
    rights = record["rights"]
    chain, transformations = _lineage(records, record)
    return {"source": rights.get("source"), "acquired": rights.get("acquired"), "method": rights.get("method"),
            "attribution": rights.get("attribution") or None, "lineage": chain, "transformations": transformations,
            "references": placed}


def _suggest(role, explicit, item, defaults, profile, own):
    for origin, values in (("asset", explicit), ("item", item)):
        if role in values:
            return {"value": values[role], "origin": origin}
    if own:
        for origin, values in (("project", defaults), ("profile", profile)):
            if role in values:
                return {"value": values[role], "origin": origin}
    return None


def _latest(confirmations):
    latest = {}
    for entry in confirmations:
        latest[(entry["subject"], entry["role"])] = entry
    return latest


def _items(subject, explicit, item, defaults, profile, own, confirmed):
    result = []
    for role in ROLES:
        suggestion = _suggest(role, explicit, item, defaults, profile, own)
        entry = confirmed.get((subject, role))
        if entry:
            result.append({"role": role, "status": "confirmed", "value": entry["value"], "origin": "confirmed",
                           "suggestion": suggestion, "differs": suggestion is not None and suggestion["value"] != entry["value"]})
        elif suggestion:
            result.append({"role": role, "status": "suggested", "value": suggestion["value"], "origin": suggestion["origin"],
                           "suggestion": suggestion, "differs": False})
        else:
            result.append({"role": role, "status": "unresolved", "value": None, "origin": None,
                           "suggestion": None, "differs": False})
    return result


def _resolve(project_id, settings=None):
    _, manifest, _ = _project(project_id)
    identity = manifest.get("id", project_id)
    settings = settings or _settings(project_id)
    profile = _profile()
    records = _subject_records(project_id, manifest)
    references = _references(manifest)
    confirmed = _latest(settings["confirmations"])
    defaults = settings["defaults"]
    subjects = []
    for key in sorted(records):
        record = records[key]
        material = _material(records, record)
        own = _own(identity, record, material)
        subjects.append({"id": key, "kind": record.get("origin_kind") or record.get("category") or "asset",
                         "name": record.get("name") or key, "material": material, "own": own,
                         "items": _items(key, _explicit(record), settings["items"].get(key, {}), defaults,
                                         profile["values"], own, confirmed),
                         "permissions": _permissions(record),
                         "provenance": _provenance(records, record, references, material)})
    played = [subject for subject in subjects if subject["provenance"]["references"]]
    subjects.insert(0, {"id": PROJECT_SUBJECT, "kind": "project", "name": manifest.get("title") or identity,
                        "material": "original" if all(subject["own"] for subject in played) else "mixed", "own": True,
                        "items": _items(PROJECT_SUBJECT, {}, {}, defaults, profile["values"], True, confirmed),
                        "permissions": None, "provenance": None})
    known = {subject["id"] for subject in subjects}
    summary = {status: 0 for status in ("confirmed", "suggested", "unresolved")}
    for subject in subjects:
        for item in subject["items"]:
            summary[item["status"]] += 1
    summary["unresolved_permissions"] = sum(1 for s in subjects if s["permissions"] and s["permissions"]["status"] == "unresolved")
    return {"project_id": identity, "schema": SCHEMA, "revision": settings["revision"],
            "profile_revision": profile["revision"], "defaults": dict(defaults),
            "exceptions": {key: dict(value) for key, value in settings["items"].items()},
            "subjects": subjects, "summary": summary,
            "historical": [entry for entry in settings["confirmations"] if entry["subject"] not in known],
            "protected": identity in PROTECTED}


def credits_inspect(project_id):
    return _resolve(project_id)


def _editable(project_id, revision, data):
    _, manifest, _ = _project(project_id)
    if manifest.get("id", project_id) in PROTECTED:
        raise ValueError("This reference project is protected; its attribution is read-only")
    if revision != data["revision"]:
        raise ValueError(f"Attribution changed (revision {data['revision']}, edit based on {revision}); reload and retry")


def credit_settings_edit(project_id, revision, defaults=None, items=None):
    file = _file(project_id)
    with _locked(file):
        data = _settings(project_id)
        _editable(project_id, revision, data)
        _, manifest, _ = _project(project_id)
        records = _subject_records(project_id, manifest)
        stored_items = {key: dict(value) for key, value in data["items"].items()}
        for key, changes in (items or {}).items():
            if key not in records:
                raise ValueError(f"Unknown attribution subject: {key}")
            stated = sorted(role for role, value in changes.items() if value is not None and role in _explicit(records[key]))
            if stated:
                raise ValueError(f"The asset {key} states its own {', '.join(stated)}; its recorded data wins and stays unchanged")
            merged = _merge(stored_items.get(key, {}), changes)
            if merged:
                stored_items[key] = merged
            else:
                stored_items.pop(key, None)
        data = {**data, "revision": data["revision"] + 1, "defaults": _merge(data["defaults"], defaults or {}),
                "items": dict(sorted(stored_items.items()))}
        _write(file, data)
    return _resolve(project_id, data)


def credits_confirm(project_id, revision, items, decision):
    from .proposals import attestation
    attested = attestation(decision)
    if not attested["human_confirmed"] or attested["channel"] == "agent":
        raise ValueError("Credits are confirmed by a person in the browser or CLI; an agent cannot confirm them")
    file = _file(project_id)
    with _locked(file):
        data = _settings(project_id)
        _editable(project_id, revision, data)
        state = _resolve(project_id, data)
        subjects = {subject["id"]: subject for subject in state["subjects"]}
        _, manifest, composition = _project(project_id)
        records = _subject_records(project_id, manifest)
        at, added = now(), []
        for wanted in items:
            subject = subjects.get(wanted["subject"])
            if subject is None:
                raise ValueError(f"Unknown attribution subject: {wanted['subject']}")
            item = next(entry for entry in subject["items"] if entry["role"] == wanted["role"])
            if item["suggestion"] is None:
                raise ValueError(f"{wanted['role'].replace('_', ' ').capitalize()} of {subject['name']} is unresolved; "
                                 "give it a value before confirming")
            if wanted["value"] != item["suggestion"]["value"]:
                raise ValueError(f"{wanted['role'].replace('_', ' ').capitalize()} of {subject['name']} now resolves to "
                                 f"{item['suggestion']['value']!r}; reload before confirming")
            if item["status"] == "confirmed" and item["value"] == wanted["value"]:
                continue
            entry = {"subject": wanted["subject"], "role": wanted["role"], "value": wanted["value"],
                     "origin": item["suggestion"]["origin"], "at": at, "decision": attested}
            if wanted["subject"] == PROJECT_SUBJECT:
                entry["composition_revision"] = composition
            else:
                entry["asset_sha256"] = records[wanted["subject"]]["sha256"]
            added.append(entry)
        if not added:
            return state
        data = {**data, "revision": data["revision"] + 1, "confirmations": [*data["confirmations"], *added]}
        _write(file, data)
    return _resolve(project_id, data)
