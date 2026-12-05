# SPDX-License-Identifier: GPL-3.0-or-later
"""Core operations on Performances. Edits run inside the composition transaction (exact revision,
History snapshot, undo and redo); reads derive from one exact manifest revision."""
import copy

from . import paths
from .performance import NEUTRAL, PARAMETERS, REGISTRY_VERSION, identities, perform, render_dependency

DIRECTIVE_FIELDS = ["target", "parameter", "value", "provenance", "note"]


def _performance(value, identity, one):
    return one(value.setdefault("performances", []), identity, "Performance")


def _basis(value, target):
    """Record which Pattern revision an occurrence directive was authored against."""
    if target.get("kind") == "occurrence":
        clip = next((c for c in value.get("clips", []) if c["id"] == target.get("clip")), None)
        if clip is None:
            raise ValueError(f"Unknown clip: {target.get('clip')}")
        return {**target, "pattern_revision": clip["pattern_revision"]}
    return target


def edit_performance(value, action, args, *, new_id, one, fields, touched):
    performances = value.setdefault("performances", [])
    if action == "performance_create":
        args = fields(args, ["name", "description"])
        item = {"id": new_id(), "name": args["name"], "directives": []}
        if args.get("description"):
            item["description"] = args["description"]
        performances.append(item)
        touched.add(item["id"])
        return item
    if action == "performance_select":
        args = fields(args, ["performance_id"])
        identity = args["performance_id"]
        if identity == NEUTRAL:
            value.pop("selected_performance", None)
            value["selected_performance"] = None
            return {"selected_performance": NEUTRAL}
        _performance(value, identity, one)
        value["selected_performance"] = identity
        touched.add(identity)
        return {"selected_performance": identity}
    performance = _performance(value, args["performance_id"], one)
    if action == "performance_edit":
        changes = fields(args["changes"], ["name", "description"])
        performance.update({k: v for k, v in changes.items() if v is not None})
        if changes.get("description") is None and "description" in changes:
            performance.pop("description", None)
        return performance
    if action == "performance_duplicate":
        fields(args, ["performance_id", "name"])
        item = {**copy.deepcopy(performance), "id": new_id(), "name": args.get("name") or f"{performance['name']} copy"}
        for directive in item["directives"]:
            directive["id"] = new_id()
        performances.append(item)
        touched.add(item["id"])
        return item
    if action == "performance_remove":
        performances.remove(performance)
        if value.get("selected_performance") == performance["id"]:
            value["selected_performance"] = None
        return performance
    directives = performance["directives"]
    touched.add(performance["id"])
    if action == "directives_add":
        fields(args, ["performance_id", "directives"])
        if not isinstance(args["directives"], list) or not 1 <= len(args["directives"]) <= 4096:
            raise ValueError("directives is a list of 1 to 4096 directives")
        added = [edit_performance(value, "directive_add", {"performance_id": args["performance_id"], "directive": d},
                                  new_id=new_id, one=one, fields=fields, touched=touched) for d in args["directives"]]
        return {"id": performance["id"], "directives": [d["id"] for d in added]}
    if action == "directive_add":
        fields(args, ["performance_id", "directive"])
        directive = fields(args["directive"], DIRECTIVE_FIELDS)
        if not isinstance(directive.get("provenance"), dict) or "source" not in directive["provenance"]:
            raise ValueError("State who authors this directive: provenance.source is human for a person's own choice, "
                             "or agent with the agent's name. Nothing is assumed.")
        if directive["provenance"].get("source") == "proposal":
            from .performance_proposals import APPLYING
            if APPLYING.get() is None or APPLYING.get() != directive["provenance"].get("proposal"):
                raise ValueError("Proposal directives are written only by applying a Proposal")
        item = {"id": new_id(), **directive, "target": _basis(value, directive["target"])}
        directives.append(item)
        return item
    directive = one(directives, args["directive_id"], "directive")
    if action == "directive_remove":
        directives.remove(directive)
        return directive
    changes = fields(args["changes"], ["target", "value", "note", "reconfirm"])
    reconfirm = changes.pop("reconfirm", False)
    if reconfirm not in (True, False):
        raise ValueError("reconfirm must be a boolean")
    directive.update({k: v for k, v in changes.items() if k != "note"})
    if "note" in changes:
        if changes["note"]:
            directive["note"] = changes["note"]
        else:
            directive.pop("note", None)
    if "target" in changes or reconfirm:
        directive["target"] = _basis(value, {k: v for k, v in directive["target"].items() if k != "pattern_revision"})
    return directive


def copy_clip_directives(value, source, target, events, *, new_id, touched):
    """Explicitly copy clip- and occurrence-level directives of one Clip to another Clip, or to the remapped
    Events of an independent Pattern copy. Originals are kept: a directive that no longer resolves stays
    in the Performance and is reported as unresolved."""
    for performance in value.get("performances", []):
        added = []
        for directive in performance["directives"]:
            aim = {k: v for k, v in directive["target"].items() if k != "pattern_revision"}
            if aim["kind"] not in {"clip", "occurrence"} or aim["clip"] != source:
                continue
            if aim["kind"] == "occurrence" and events is not None:
                if aim["event"] not in events:
                    continue
                aim = {**aim, "event": events[aim["event"]]}
            elif events is not None:
                continue  # A clip-level directive keeps applying to the same Clip.
            aim["clip"] = target
            added.append({**copy.deepcopy(directive), "id": new_id(), "target": _basis(value, aim)})
        if added:
            performance["directives"].extend(added)
            touched.add(performance["id"])


# Reads ---------------------------------------------------------------------------------------------
def _project(project_id, revision=None):
    from .composition import ProjectV2, read_project
    from .musical_view import source_bytes
    raw, sha = source_bytes(project_id, revision)
    project = read_project(raw)
    if not isinstance(project, ProjectV2):
        raise ValueError("Performances require a v2 composition")
    return project, raw, sha


def parameters():
    return {"version": REGISTRY_VERSION, "parameters": [p.describe() for p in PARAMETERS.values()]}


def performance_list(project_id, revision=None):
    project, raw, sha = _project(project_id, revision)
    ids = identities(project, raw)
    rows = [{"id": NEUTRAL, "name": "Neutral", "description": "The authored timing, gates and velocities exactly as written.",
             "directives": 0, "selected": project.selected_performance is None, "digest": None}]
    for item in project.performances:
        rows.append({"id": item.id, "name": item.name, "description": item.description,
                     "directives": len(item.directives), "selected": project.selected_performance == item.id,
                     "digest": ids["performances"][item.id]})
    return {"revision": sha, "performances": rows, "selected": project.selected_performance or NEUTRAL, "identity": ids}


def performance_status(project_id, performance_id=None, revision=None):
    """Realization report: applicability and outcome of every directive, lanes and blocking errors."""
    from .capabilities import instrument_capability
    project, raw, sha = _project(project_id, revision)
    chosen = performance_id or project.selected_performance or NEUTRAL
    caps = {i.id: instrument_capability(project, i) for i in project.instruments}
    performed = perform(project, chosen, strict=False, capabilities=caps)
    directives = []
    if performed.performance is not None:
        for directive in performed.performance.directives:
            status = performed.statuses[directive.id]
            directives.append({**status, "provenance": directive.provenance.model_dump(), "value": directive.value,
                               "target": directive.target.model_dump()})
    return {"revision": sha, "performance": chosen, "directives": directives, "errors": performed.errors,
            "renderable": not performed.errors, "lanes": performed.lanes,
            "resolved_digest": performed.digest(), "render_dependency": render_dependency(project, chosen),
            "capabilities": {k: v["digest"] for k, v in caps.items()}}


def performance_view(project_id, performance_id=None, revision=None, tracks=None):
    project, raw, sha = _project(project_id, revision)
    chosen = performance_id or project.selected_performance or NEUTRAL
    performed = perform(project, chosen, strict=False)
    rows = performed.occurrences
    if tracks:
        rows = [r for r in rows if r["track"] in set(tracks)]
    return {"revision": sha, "performance": chosen, "occurrences": rows, "lanes": performed.lanes,
            "errors": performed.errors, "vocal": performed.vocal, "gain": performed.gain}


def project_identity(project_id, revision=None):
    from .composition import read_project
    from .musical_view import source_bytes
    raw, sha = source_bytes(project_id, revision)
    project = read_project(raw)
    result = identities(project, raw)
    result["render_dependency"] = render_dependency(project)
    return {"revision": sha, **result}
