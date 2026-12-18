# SPDX-License-Identifier: GPL-3.0-or-later
"""Deferred attribution: optional creator defaults resolved into suggested, confirmed and unresolved credits.

Three sources are kept apart (see .studio/docs/architecture/attribution.md):

* the creator profile, private to this machine in the state folder and reused by every project;
* the project's attribution file, Attribution/attribution.json beside Composition, holding project defaults,
  per-item exceptions, the subjects the person marked as external material and an append-only list of confirmed
  credits;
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
from contextlib import contextmanager, nullcontext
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
Intent = Literal["private", "master", "export"]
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


class Selection(_Strict):
    clips: list[str] = Field(default_factory=list, max_length=512, description="Audio Clip ids: the asset each plays.")
    tracks: list[str] = Field(default_factory=list, max_length=128,
                              description="Track ids: the assets of every Audio Clip on it, or of its Instrument.")
    assets: list[str] = Field(default_factory=list, max_length=512, description="Attribution subject ids.")


class ExceptionsEditArguments(_Strict):
    project_id: str = Field(min_length=1, max_length=128)
    revision: StrictInt = Field(ge=0, description="The attribution revision this edit was based on.")
    selection: Selection
    action: Literal["external", "attribute", "revert"] = Field(
        description="external marks the material as not the person's own; attribute sets per-item credits; revert "
                    "clears per-item credits and the mark, so the applicable defaults apply again.")
    values: dict[Role, str] = Field(default_factory=dict, description="Role to value, for attribute only.")
    preview: StrictBool = Field(default=False, description="Describe the outcome without writing.")


class Outcome(_Strict):
    subject: str
    name: str
    via: list[str] = Field(description="What in the selection named the subject: asset, clip:<id> or track:<id>.")
    changes: list[str] = Field(description="Roles set or cleared, and external when the mark changes.")
    kept: list[str] = Field(description="Roles the asset states itself; its recorded data wins and stays unchanged.")


class ExceptionsEditResult(_Strict):
    preview: StrictBool
    action: str
    written: StrictBool
    outcomes: list[Outcome]
    credits: "CreditsState"


class OutputCreditsArguments(_Strict):
    project_id: str = Field(min_length=1, max_length=128)
    run: str | None = Field(default=None, max_length=128, description="A render run; omitted means the render Review "
                                                                        "shows by default.")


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
                                        "a graph of this project, unless the person marked it as external material.")
    marked_external: StrictBool = Field(description="The person marked this subject as material they did not create; "
                                                    "its asset record and lineage are unchanged.")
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
    external: list[str] = Field(description="Subjects the person marked as external material.")
    subjects: list[Subject]
    summary: dict[str, int]
    historical: list[dict] = Field(description="Confirmed credits whose subject is no longer registered; kept as stored.")
    protected: StrictBool


class RenderReference(_Strict):
    run: str | None
    revision: StrictInt | None
    current: StrictBool


class OutputCredits(CreditsState):
    render: RenderReference | None = Field(description="The render whose sources were read; null for the current score.")
    groups: dict[Literal["unresolved", "inherited", "confirmed"], list[str]] = Field(
        description="Subject ids: unresolved resolves no credit, inherited still has suggested credits to confirm, "
                    "confirmed has every resolved credit confirmed.")
    pending: StrictInt = Field(description="Subjects whose credits are unresolved or inherited; never a render blocker.")


class FinalizeArguments(_Strict):
    project_id: str = Field(min_length=1, max_length=128)
    run: str | None = Field(default=None, max_length=128, description="A render run; omitted means the render Review "
                                                                        "shows by default.")
    intent: Intent = Field(default="private", description="The intended output: private listening and renders, a "
                                                          "human-accepted master, or an export that leaves the workspace.")


class OutputConfirmArguments(FinalizeArguments):
    revision: StrictInt = Field(ge=0, description="The attribution revision the summary was read at.")
    fingerprint: str = Field(min_length=64, max_length=64, description="The fingerprint of the summary the person "
                                                                       "reviewed; a changed summary is refused.")
    decision: Decision


class Contribution(_Strict):
    subject: str
    name: str
    material: Material
    sha256: str | None = Field(description="The asset's exact bytes; null for the project itself.")
    credits: dict[str, str] = Field(description="Role to the value that resolves for it now.")
    status: Literal["confirmed", "reused", "outstanding", "uncredited"] = Field(
        description="confirmed for this render, reused from an earlier output with the same material and credits, "
                    "outstanding until a person confirms it, or uncredited while no credit resolves.")


class Contributor(_Strict):
    name: str
    roles: list[str]
    subjects: list[str]


class OutputException(_Strict):
    subject: str
    name: str
    material: Material
    marked_external: StrictBool
    credits: dict[str, str] = Field(description="What resolves for it now; never confirmed on the person's behalf.")
    permissions: Permissions | None


class Requirement(_Strict):
    kind: Literal["render", "credit", "confirm"]
    subject: str | None
    detail: str


class Blocker(_Strict):
    subject: str
    reason: str


class OutputConfirmation(_Strict):
    id: str
    at: str
    run: str | None
    intent: Intent
    render_manifest_sha256: str
    project_revision: StrictInt | None


class FinalCredits(_Strict):
    project_id: str
    revision: StrictInt
    intent: Intent
    render: RenderReference | None
    contributions: list[Contribution] = Field(description="The applicable originals: the project and the person's own "
                                                          "material the render used.")
    contributors: list[Contributor]
    exceptions: list[OutputException] = Field(description="Material the render used that is not the person's own.")
    requirements: list[Requirement] = Field(description="Only what is still outstanding for the intended output.")
    blockers: list[Blocker] = Field(description="Permissions that refuse the intended output; credits cannot clear them.")
    fingerprint: str
    confirmation: OutputConfirmation | None = Field(description="The latest confirmation bound to this exact render.")
    ready: StrictBool
    protected: StrictBool


ExceptionsEditResult.model_rebuild()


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
                 {"schema": SCHEMA, "revision": 0, "defaults": {}, "items": {}, "external": [], "confirmations": []})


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


def _subject_records(project_id, manifest, include=()):
    referenced = _references(manifest)
    return {key: record for key, record in paths.registry(project_id).items()
            if _project_audio(record) or key in referenced or key in include}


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


def _latest(confirmations, material=None):
    """The latest confirmation of each subject and role. A confirmation recorded for other bytes of an asset than its
    record holds now no longer applies; it stays in the history."""
    material = material or {}
    latest = {}
    for entry in confirmations:
        recorded = entry.get("asset_sha256")
        if recorded is not None and material.get(entry["subject"], recorded) != recorded:
            continue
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


def _resolve(project_id, settings=None, include=()):
    _, manifest, _ = _project(project_id)
    identity = manifest.get("id", project_id)
    settings = settings or _settings(project_id)
    external = set(settings.get("external") or [])
    profile = _profile()
    records = _subject_records(project_id, manifest, include)
    references = _references(manifest)
    confirmed = _latest(settings["confirmations"], {key: record.get("sha256") for key, record in records.items()})
    defaults = settings["defaults"]
    subjects = []
    for key in sorted(records):
        record = records[key]
        material = _material(records, record)
        own = _own(identity, record, material) and key not in external
        subjects.append({"id": key, "kind": record.get("origin_kind") or record.get("category") or "asset",
                         "name": record.get("name") or key, "material": material, "own": own,
                         "marked_external": key in external,
                         "items": _items(key, _explicit(record), settings["items"].get(key, {}), defaults,
                                         profile["values"], own, confirmed),
                         "permissions": _permissions(record),
                         "provenance": _provenance(records, record, references, material)})
    played = [subject for subject in subjects if subject["provenance"]["references"]]
    subjects.insert(0, {"id": PROJECT_SUBJECT, "kind": "project", "name": manifest.get("title") or identity,
                        "material": "original" if all(subject["own"] for subject in played) else "mixed", "own": True,
                        "marked_external": False,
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
            "external": sorted(external),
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


def _selected(manifest, records, selection):
    """Subject id to what named it. A clip names the asset it plays; a track names the assets of its Audio Clips and
    of its Instrument. Repeated uses of one asset name one subject."""
    clips = {clip["id"]: clip for clip in manifest.get("audio_clips") or []}
    instruments = {item["id"]: item for item in manifest.get("instruments") or []}
    tracks = {track["id"]: [instruments[track["instrument"]]["assets"] if track.get("instrument") in instruments else []]
              for track in manifest.get("tracks") or []}
    for track in manifest.get("audio_tracks") or []:
        tracks[track["id"]] = []
    for clip in clips.values():
        tracks.setdefault(clip["track"], []).append([clip["asset"]])
    named = {}

    def name(asset, via):
        if asset in records:
            named.setdefault(asset, [])
            if via not in named[asset]:
                named[asset].append(via)

    for identity in selection.get("assets") or []:
        if identity not in records:
            raise ValueError(f"Unknown attribution subject: {identity}")
        name(identity, "asset")
    for identity in selection.get("clips") or []:
        if identity not in clips:
            raise ValueError(f"Unknown Audio Clip: {identity}")
        name(clips[identity]["asset"], f"clip:{identity}")
    for identity in selection.get("tracks") or []:
        if identity not in tracks:
            raise ValueError(f"Unknown track: {identity}")
        for assets in tracks[identity]:
            for asset in assets:
                name(asset, f"track:{identity}")
    if not named:
        raise ValueError("The selection names no material with credits; choose clips, tracks or assets that play material")
    return named


def _group(subject):
    statuses = {item["status"] for item in subject["items"]}
    if "suggested" in statuses:
        return "inherited"
    return "confirmed" if "confirmed" in statuses else "unresolved"


def _rendered(project_id, run=None, settings=None):
    """(credits state, used subject ids, render reference, render manifest checksum) of one render, or of the current
    score when there is no render."""
    from . import mia_review, studio
    spec = paths.locate(project_id)
    project = studio.read_project(spec.read_bytes())
    run = mia_review.default_run(project, run)
    record = mia_review.manifest(project, run)
    registry = paths.registry(project_id)
    if record:
        sources = record.get("relocated_source_checksums") or record.get("source_checksums") or {}
        used = {key for key, entry in registry.items() if entry.get("path") and sources.get(entry["path"]) == entry.get("sha256")}
        state = _resolve(project_id, settings, include=used)
        current, _ = mia_review.render_dependency_current(record, project)
        render = {"run": run, "revision": record.get("project_revision"), "current": bool(current)}
        checksum = hashlib.sha256(mia_review.review_file(project, "render.json", run).read_bytes()).hexdigest()
        return state, used, render, checksum
    state = _resolve(project_id, settings)
    used = {subject["id"] for subject in state["subjects"] if subject["provenance"] and subject["provenance"]["references"]}
    return state, used, None, None


def output_credits(project_id, run=None):
    """Credits of the material one render actually used: the project and every registered asset whose exact bytes the
    render recorded among its sources. Without a render, the material the current score plays. Pending credits never
    block a private render; only a record that does not permit use does, when the render reads it."""
    state, used, render, _ = _rendered(project_id, run)
    subjects = [subject for subject in state["subjects"] if subject["id"] == PROJECT_SUBJECT or subject["id"] in used]
    groups = {name: [] for name in ("unresolved", "inherited", "confirmed")}
    for subject in subjects:
        groups[_group(subject)].append(subject["id"])
    summary = {status: sum(1 for subject in subjects for item in subject["items"] if item["status"] == status)
               for status in ("confirmed", "suggested", "unresolved")}
    summary["unresolved_permissions"] = sum(1 for s in subjects if s["permissions"] and s["permissions"]["status"] == "unresolved")
    return {**state, "subjects": subjects, "summary": summary, "render": render, "groups": groups,
            "pending": len(groups["unresolved"]) + len(groups["inherited"])}


def credit_exceptions_edit(project_id, revision, selection, action, values=None, preview=False):
    """One revision for every subject a selection of clips, tracks and assets names. Roles the asset states itself are
    kept and reported, never overwritten; the mark changes only whether defaults apply, never the asset record, its
    lineage or its permissions."""
    values = _bounded(dict(values or {}))
    if (action == "attribute") != bool(values):
        raise ValueError("Give credit values with attribute, and none with external or revert")
    file = _file(project_id)
    with nullcontext() if preview else _locked(file):
        data = _settings(project_id)
        _editable(project_id, revision, data)
        _, manifest, _ = _project(project_id)
        records = _subject_records(project_id, manifest)
        named = _selected(manifest, records, selection)
        items = {key: dict(value) for key, value in data["items"].items()}
        external = set(data.get("external") or [])
        outcomes = []
        for key, via in named.items():
            stated = _explicit(records[key])
            stored = items.get(key, {})
            changes, kept = [], []
            if action == "attribute":
                kept = [role for role in ROLES if role in values and role in stated]
                wanted = {role: value.strip() for role, value in values.items() if role not in stated}
                changes = [role for role in ROLES if role in wanted and stored.get(role) != wanted[role]]
                stored = _merge(stored, wanted)
            elif action == "revert":
                changes = [role for role in ROLES if role in stored] + (["external"] if key in external else [])
                stored = {}
                external.discard(key)
            elif key not in external:
                changes = ["external"]
                external.add(key)
            if stored:
                items[key] = stored
            else:
                items.pop(key, None)
            outcomes.append({"subject": key, "name": records[key].get("name") or key, "via": via,
                             "changes": changes, "kept": kept})
        changed = any(outcome["changes"] for outcome in outcomes)
        if changed and not preview:
            data = {**data, "revision": data["revision"] + 1, "items": dict(sorted(items.items())),
                    "external": sorted(external)}
            _write(file, data)
            state = _resolve(project_id, data)
        else:
            state = _resolve(project_id, {**data, "items": items, "external": sorted(external)} if preview else data)
    return {"preview": bool(preview), "action": action, "written": changed and not preview, "outcomes": outcomes,
            "credits": state}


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


def _resolved(subject):
    return {item["role"]: item["value"] for item in subject["items"] if item["status"] != "unresolved"}


def _blockers(subjects, intent):
    """What refuses the intended output whatever its credits say: a record that does not permit use refuses every
    output; an export that leaves the workspace also needs every source to permit redistribution, as recorded."""
    found = []
    for subject in subjects:
        permissions = subject["permissions"]
        if permissions is None:
            continue
        restrictions = permissions["restrictions"]
        if "no-use" in restrictions:
            found.append({"subject": subject["id"], "reason": f"{subject['name']} does not permit use"})
        elif intent == "export" and permissions["status"] == "unresolved":
            found.append({"subject": subject["id"], "reason": f"The permissions of {subject['name']} are unresolved; "
                                                              "an export needs them recorded"})
        elif intent == "export" and "no-redistribute" in restrictions:
            found.append({"subject": subject["id"], "reason": f"{subject['name']} does not permit redistribution"})
    return found


def _final(project_id, run, intent, settings=None):
    settings = settings or _settings(project_id)
    state, used, render, checksum = _rendered(project_id, run, settings)
    registry = paths.registry(project_id)
    subjects = [subject for subject in state["subjects"] if subject["id"] == PROJECT_SUBJECT or subject["id"] in used]
    outputs = list(reversed(settings.get("outputs") or []))
    contributions, exceptions = [], []
    for subject in subjects:
        credits = _resolved(subject)
        if not subject["own"]:
            exceptions.append({"subject": subject["id"], "name": subject["name"], "material": subject["material"],
                               "marked_external": subject["marked_external"], "credits": credits,
                               "permissions": subject["permissions"]})
            continue
        sha = None if subject["id"] == PROJECT_SUBJECT else registry[subject["id"]].get("sha256")
        bound = {"sha256": sha, "credits": credits}
        match = next((entry for entry in outputs if entry["subjects"].get(subject["id"]) == bound), None)
        status = ("uncredited" if not credits else "outstanding" if match is None
                  else "confirmed" if checksum and match["render_manifest_sha256"] == checksum else "reused")
        contributions.append({"subject": subject["id"], "name": subject["name"], "material": subject["material"],
                              "sha256": sha, "credits": credits, "status": status})
    people = {}
    for entry in contributions:
        for role, value in entry["credits"].items():
            if role in ("creator", "composer", "performer", "producer"):
                person = people.setdefault(value, {"name": value, "roles": [], "subjects": []})
                person["roles"] += [role] if role not in person["roles"] else []
                person["subjects"] += [entry["subject"]] if entry["subject"] not in person["subjects"] else []
    requirements = []
    if render is None:
        requirements.append({"kind": "render", "subject": None,
                             "detail": "Render the song first; credits are confirmed for a rendered output."})
    if intent != "private":
        for entry in contributions:
            if entry["status"] == "uncredited":
                requirements.append({"kind": "credit", "subject": entry["subject"],
                                     "detail": f"No credit resolves for {entry['name']}; set one in your profile, the "
                                               "project defaults or an exception."})
            elif entry["status"] == "outstanding":
                requirements.append({"kind": "confirm", "subject": entry["subject"],
                                     "detail": f"Confirm the credits of {entry['name']} for this output."})
    blockers = _blockers(subjects, intent)
    fingerprint = hashlib.sha256(json.dumps(
        {"render": checksum, "contributions": [[entry["subject"], entry["sha256"], entry["credits"]] for entry in contributions],
         "exceptions": [[entry["subject"], entry["credits"], entry["permissions"]] for entry in exceptions]},
        sort_keys=True).encode()).hexdigest()
    confirmation = next(({key: entry[key] for key in OutputConfirmation.model_fields}
                         for entry in outputs if checksum and entry["render_manifest_sha256"] == checksum), None)
    return {"project_id": state["project_id"], "revision": state["revision"], "intent": intent, "render": render,
            "contributions": contributions, "contributors": sorted(people.values(), key=lambda person: person["name"]),
            "exceptions": exceptions, "requirements": requirements, "blockers": blockers, "fingerprint": fingerprint,
            "confirmation": confirmation, "ready": not requirements and not blockers,
            "protected": state["protected"]}, state, checksum


def output_finalize(project_id, run=None, intent="private"):
    """The final credits of one render: the applicable original contributions and their contributors, the exceptions,
    and only what the intended output still requires. A private output requires nothing; pending credits never block
    it. A master or an export requires one confirmation of the applicable originals; an export also requires every
    source to permit redistribution, which credits cannot clear."""
    return _final(project_id, run, intent)[0]


def output_credits_confirm(project_id, revision, fingerprint, decision, run=None, intent="private"):
    """One person's confirmation of every applicable original credit of one render, appended once: the suggested
    credits become confirmed credits and an output record binds the render manifest, each asset's bytes and the
    credits confirmed. Exceptions are listed, never confirmed on the person's behalf; consent and redistribution are
    never inferred."""
    from .proposals import attestation
    attested = attestation(decision)
    if not attested["human_confirmed"] or attested["channel"] == "agent":
        raise ValueError("Credits are confirmed by a person in the browser or CLI; an agent cannot confirm them")
    file = _file(project_id)
    with _locked(file):
        data = _settings(project_id)
        _editable(project_id, revision, data)
        final, state, checksum = _final(project_id, run, intent, data)
        if final["fingerprint"] != fingerprint:
            raise ValueError("The output's credits changed since they were shown; reload before confirming")
        if checksum is None:
            raise ValueError("Render the song first; credits are confirmed for a rendered output")
        if final["blockers"]:
            raise ValueError(f"This {intent} output is refused: " + "; ".join(entry["reason"] for entry in final["blockers"]))
        credited = [entry for entry in final["contributions"] if entry["credits"]]
        if not credited:
            raise ValueError("No credit resolves for this output's original material; set one before confirming")
        if not any(entry["status"] == "outstanding" for entry in credited):
            return output_finalize(project_id, run, intent)
        _, _, composition = _project(project_id)
        at = now()
        subjects = {subject["id"]: subject for subject in state["subjects"]}
        added = []
        for entry in credited:
            for item in subjects[entry["subject"]]["items"]:
                if item["status"] != "suggested":
                    continue
                record = {"subject": entry["subject"], "role": item["role"], "value": item["value"],
                          "origin": item["origin"], "at": at, "decision": attested}
                if entry["subject"] == PROJECT_SUBJECT:
                    record["composition_revision"] = composition
                else:
                    record["asset_sha256"] = entry["sha256"]
                added.append(record)
        outputs = list(data.get("outputs") or [])
        outputs.append({"id": f"output-{len(outputs) + 1}", "at": at, "run": final["render"]["run"], "intent": intent,
                        "render_manifest_sha256": checksum, "project_revision": final["render"]["revision"],
                        "subjects": {entry["subject"]: {"sha256": entry["sha256"], "credits": entry["credits"]}
                                     for entry in credited},
                        "exceptions": [entry["subject"] for entry in final["exceptions"]],
                        "decision": attested})
        data = {**data, "revision": data["revision"] + 1, "confirmations": [*data["confirmations"], *added],
                "outputs": outputs}
        _write(file, data)
    return output_finalize(project_id, run, intent)
