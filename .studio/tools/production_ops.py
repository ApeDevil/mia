# SPDX-License-Identifier: GPL-3.0-or-later
"""Core operations on named Productions (Mia 0.10, M3). Edits run inside the composition transaction (exact
revision, History snapshot, undo and redo); a Production never holds notes, phrases, directives or audio."""
import copy

from .production import LEGACY, LEGACY_GROUPS, Production, blank

ACTIONS = {"production_create", "production_edit", "production_duplicate", "production_remove", "production_select"}
EDITABLE = ["name", "description", "channels", "buses", "default_channel", "master", "automation"]


def legacy_from_manifest(value):
    """The Legacy Production of an authored v2 manifest, for every Track (empty ones included), in the 0.9
    summation order: instrumental Tracks, vocal Tracks (with ensemble bus and gain overrides), audio Tracks."""
    groups = {part["track"]: ensemble for ensemble in value.get("vocal_ensembles", []) for part in ensemble["parts"]}
    channels = []

    def channel(track, bus, gain_db):
        return {"track": track["id"], "output": bus, "gain_db": gain_db, "pan": track["pan"],
                "automation": copy.deepcopy(track.get("expression", [])),
                "inserts": [{"id": f"fx-{track['id']}"[:96], "processor": "legacy.track_effects",
                             "parameters": dict(track["effects"])}]}
    for track in value.get("tracks", []):
        channels.append(channel(track, track["bus"], track["gain_db"]))
    for track in value.get("vocal_tracks", []):
        group = groups.get(track["id"])
        channels.append(channel(track, group["bus"] if group else track["bus"],
                                track["gain_db"] + group["gain_db"] if group else track["gain_db"]))
    for track in value.get("audio_tracks", []):
        channels.append(channel(track, track["bus"], track["gain_db"]))
    mastering = value["mastering"]
    return {"derived_from": "legacy", "channels": channels,
            "buses": [{"id": g, "name": g.capitalize()} for g in LEGACY_GROUPS],
            "default_channel": {"output": LEGACY_GROUPS[0]},
            "master": {"headroom": "legacy-peak",
                       "inserts": [{"id": "master-compressor", "processor": "legacy.compressor",
                                    "parameters": {"threshold_db": mastering["compressor_threshold"],
                                                   "ratio": mastering["compressor_ratio"]}}],
                       "loudness": {"mode": "legacy-loudnorm", "target_lufs": mastering["target_lufs"],
                                    "max_true_peak": mastering["max_true_peak"]}}}


def _find(value, identity, one):
    return one(value.setdefault("productions", []), identity, "Production")


def edit_production(value, action, args, *, new_id, one, fields):
    productions = value.setdefault("productions", [])
    if action == "production_create":
        args = fields(args, ["name", "description", "derive"])
        derive = args.get("derive") or "blank"
        if derive not in {"blank", LEGACY}:
            raise ValueError("A new Production is blank or derived from legacy")
        identity = new_id()
        item = blank(identity, args["name"]).model_dump(mode="json") if derive == "blank" else \
            {"id": identity, "name": args["name"], **legacy_from_manifest(value)}
        if args.get("description"):
            item["description"] = args["description"]
        productions.append(Production.model_validate(item).model_dump(mode="json"))
        return productions[-1]
    if action == "production_select":
        args = fields(args, ["production_id"])
        identity = args["production_id"]
        if identity == LEGACY:
            value["selected_production"] = None
            return {"selected_production": LEGACY}
        _find(value, identity, one)
        value["selected_production"] = identity
        return {"selected_production": identity}
    production = _find(value, args["production_id"], one)
    if action == "production_edit":
        changes = fields(args["changes"], EDITABLE)
        updated = {**production, **{k: v for k, v in changes.items() if v is not None}}
        if "description" in changes and changes["description"] is None:
            updated.pop("description", None)
        if changes.get("automation") is None:
            # A structural edit that removes a channel, send, bus or insert removes the lanes on it in the same
            # revision (visible in the diff); an explicitly supplied lane list is validated as given.
            updated["automation"] = [lane for lane in updated.get("automation", []) if _target_exists(updated, lane["target"])]
        updated = Production.model_validate(updated).model_dump(mode="json")
        production.clear()
        production.update(updated)
        return production
    if action == "production_duplicate":
        fields(args, ["production_id", "name"])
        item = {**copy.deepcopy(production), "id": new_id(), "name": args.get("name") or f"{production['name']} copy"}
        productions.append(item)
        return item
    if action == "production_remove":
        productions.remove(production)
        if value.get("selected_production") == production["id"]:
            value["selected_production"] = None
        return production
    raise ValueError(f"Unknown Production action {action}")


def _target_exists(production, target):
    channels = {c["track"]: c for c in production.get("channels", [])}
    inserts = {i["id"] for i in production.get("master", {}).get("inserts", [])}
    inserts |= {i["id"] for b in production.get("buses", []) for i in b.get("inserts", [])}
    inserts |= {i["id"] for c in channels.values() for i in c.get("inserts", [])}
    kind = target["kind"]
    if kind == "channel":
        return target.get("track") in channels
    if kind == "send":
        return target.get("send") in {s["id"] for s in channels.get(target.get("track"), {}).get("sends", [])}
    if kind == "bus":
        return target.get("bus") in {b["id"] for b in production.get("buses", [])}
    if kind == "insert":
        return target.get("insert") in inserts
    return production.get("master", {}).get("headroom", "none") == "none"


def _track_ids(value):
    return {t["id"] for key in ("tracks", "vocal_tracks", "audio_tracks") for t in value.get(key, [])}


def prune_channels(before, value):
    """Channels of Tracks removed by this edit are removed with them, so no route dangles (the change is in
    the diff). A channel naming a Track that never existed is refused by validation, never dropped."""
    removed = _track_ids(before) - _track_ids(value)
    for production in value.get("productions", []):
        production["channels"] = [c for c in production["channels"] if c["track"] not in removed]
        if production.get("automation"):
            production["automation"] = [lane for lane in production["automation"] if _target_exists(production, lane["target"])]
            if not production["automation"]:
                production.pop("automation")
