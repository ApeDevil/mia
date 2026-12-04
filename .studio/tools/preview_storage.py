# SPDX-License-Identifier: GPL-3.0-or-later
"""Bounded, inspectable storage for detached Proposal previews.

A preview renders a whole detached copy of the project, so one alternative of a small project
can retain tens of megabytes of stems and intermediate mixes. Previews are disposable and
reproducible from their Proposal, but they can also be the listening evidence behind a human
decision. This module therefore never removes anything on its own:

* `inventory` reports consumption per Proposal and alternative, what the bytes are, and whether
  each preview is still referenced.
* `prune` removes only what the caller names (unreferenced previews, or the intermediate files of
  rendered previews), reports exactly what it would remove first, and needs `confirm`.
* `preview` refuses to start a new render once the cache exceeds its budget and says how much an
  explicit prune would reclaim. It never evicts to make room.

Referenced (kept by every prune): a running preview, any preview of an open and current Proposal,
and the applied alternative and original of an applied Proposal (decision evidence). Unreferenced:
previews of stale, rejected or withdrawn Proposals, unchosen alternatives of an applied Proposal,
failed renders, and previews whose Proposal record no longer exists in the owning project.
"""
import json
import os
import shutil
from pathlib import Path

from . import paths

DEFAULT_BUDGET_MIB = 2048
OWNER = "owner.json"
# Kept by compaction: what a listener and a reviewer use. Everything else in a rendered workspace is intermediate.
LISTENING = {".mp3", ".flac"}
REVIEW = ("Review/",)


def root():
    return paths.resolve("studio:.cache/mia/proposal-previews")


def budget_bytes():
    value = os.environ.get("MIA_PREVIEW_BUDGET_MIB", "").strip()
    try:
        mib = int(value) if value else DEFAULT_BUDGET_MIB
    except ValueError:
        raise ValueError("MIA_PREVIEW_BUDGET_MIB must be a whole number of MiB") from None
    if mib < 0:
        raise ValueError("MIA_PREVIEW_BUDGET_MIB must not be negative")
    return mib * 1024 * 1024


def record_owner(proposal_root, project_id):
    proposal_root.mkdir(parents=True, exist_ok=True)
    owner = proposal_root / OWNER
    if not owner.exists():
        owner.write_text(json.dumps({"project_id": project_id}) + "\n")


def _owner(proposal_root):
    try:
        return json.loads((proposal_root / OWNER).read_bytes()).get("project_id")
    except (OSError, ValueError):
        return None


def _files(folder):
    """Regular files below a folder without following symbolic links (the detached `.studio` is one)."""
    for base, dirs, names in os.walk(folder, followlinks=False):
        for name in names:
            path = Path(base) / name
            info = path.lstat()
            if not path.is_symlink():
                yield path, info


def _measure(folder, seen):
    total = unique = linked = intermediate = 0
    for path, info in _files(folder):
        total += info.st_size
        key = (info.st_dev, info.st_ino)
        if info.st_nlink > 1:
            linked += info.st_size  # Hard links to project or Shared sources: removing the copy frees nothing.
        elif key not in seen:
            unique += info.st_size
            if _is_intermediate(folder, path):
                intermediate += info.st_size
        seen.add(key)
    return {"bytes": total, "unique_bytes": unique, "linked_bytes": linked, "intermediate_bytes": intermediate}


def _is_intermediate(folder, path):
    relative = path.relative_to(folder).as_posix()
    if not relative.startswith("workspace/"):
        return False  # result.json, started, output.log
    if path.suffix in LISTENING or any(f"/{part}" in relative for part in REVIEW):
        return False
    return "/Renders/" in relative


def _classify(project_id, proposal_id, alternative, status):
    from . import proposals
    if status is None:
        return "running", True
    if status.get("state") == "failed":
        return "failed", False
    try:
        record = proposals.load(project_id, proposal_id)
    except (OSError, ValueError):
        return "orphaned", False
    history = proposals.decisions(project_id, proposal_id)
    state = proposals.applicability(project_id, record, history)["state"]
    if state == "applied":
        chosen = next(d["alternative"] for d in history if d["kind"] == "applied")
        return ("decision-evidence", True) if alternative in {chosen, "original"} else ("unchosen", False)
    if state == "open":
        return "open", True
    return state, False  # stale, rejected, withdrawn


def _owned(project_id):
    base = root()
    if not base.exists():
        return []
    from . import proposals
    owned = []
    for item in sorted(base.iterdir()):
        if not item.is_dir():
            continue
        owner = _owner(item)
        if owner is None:  # Previews created before ownership was recorded: owned if this project holds the Proposal.
            try:
                owner = project_id if (proposals.folder(project_id, item.name) / "proposal.json").exists() else None
            except ValueError:
                owner = None
        if owner == project_id:
            owned.append(item)
    return owned


def _total_bytes():
    base = root()
    if not base.exists():
        return 0
    seen, total = set(), 0
    for _, info in _files(base):
        key = (info.st_dev, info.st_ino)
        if info.st_nlink == 1 and key not in seen:
            total += info.st_size
        seen.add(key)
    return total


def inventory(project_id):
    paths.project_dir(project_id)
    seen = set()
    items = []
    for proposal_root in _owned(project_id):
        for folder in sorted(p for p in proposal_root.iterdir() if p.is_dir()):
            status_file = folder / "result.json"
            status = json.loads(status_file.read_bytes()) if status_file.exists() else None
            if status is None and not (folder / "started").exists():
                continue
            reason, referenced = _classify(project_id, proposal_root.name, folder.name, status)
            measured = _measure(folder, seen)
            items.append({"proposal_id": proposal_root.name, "alternative": folder.name,
                          "state": (status or {}).get("state", "running"), "reason": reason, "referenced": referenced,
                          "compacted": bool((status or {}).get("compacted")), **measured})
    unique = sum(i["unique_bytes"] for i in items)
    reclaimable = sum(i["unique_bytes"] for i in items if not i["referenced"])
    compactable = sum(i["intermediate_bytes"] for i in items if i["state"] == "rendered")
    total = _total_bytes()
    limit = budget_bytes()
    return {"project_id": project_id, "previews": items, "unique_bytes": unique,
            "reclaimable_unreferenced_bytes": reclaimable, "reclaimable_intermediate_bytes": compactable,
            "cache_bytes": total, "budget_bytes": limit, "over_budget": total >= limit,
            "policy": "Nothing is removed automatically. Prune names what it removes and requires confirm."}


def prune(project_id, scope, confirm=False):
    """Remove unreferenced previews, or the intermediate files of rendered previews, of one project."""
    if scope not in {"unreferenced", "intermediates"}:
        raise ValueError("Prune scope must be 'unreferenced' or 'intermediates'")
    report = inventory(project_id)
    base = root()
    planned = []
    for item in report["previews"]:
        folder = base / item["proposal_id"] / item["alternative"]
        if scope == "unreferenced" and not item["referenced"]:
            planned.append({**_identity(item), "removes": "preview", "bytes": item["unique_bytes"]})
            if confirm:
                shutil.rmtree(folder)
        elif scope == "intermediates" and item["state"] == "rendered" and item["intermediate_bytes"]:
            planned.append({**_identity(item), "removes": "intermediate render files", "bytes": item["intermediate_bytes"]})
            if confirm:
                _compact(folder)
    if confirm and scope == "unreferenced":
        for proposal_root in {base / i["proposal_id"] for i in planned}:
            if not any(p.is_dir() for p in proposal_root.iterdir()):
                shutil.rmtree(proposal_root)
    return {"scope": scope, "confirmed": bool(confirm), "removed" if confirm else "would_remove": planned,
            "bytes": sum(p["bytes"] for p in planned), "kept_referenced": sum(i["referenced"] for i in report["previews"]),
            "cache_bytes": _total_bytes(), "budget_bytes": report["budget_bytes"]}


def _identity(item):
    return {"proposal_id": item["proposal_id"], "alternative": item["alternative"], "reason": item["reason"]}


def _compact(folder):
    for path, info in list(_files(folder)):
        if info.st_nlink == 1 and _is_intermediate(folder, path):
            path.unlink()
    status = folder / "result.json"
    value = json.loads(status.read_bytes())
    value["compacted"] = True
    from .proposals import atomic_json
    atomic_json(status, value, replace=True)


def ensure_room(project_id):
    """Refuse to start a new preview above the budget; never evict to make room."""
    total, limit = _total_bytes(), budget_bytes()
    if total < limit:
        return
    report = inventory(project_id)
    mib = lambda n: f"{n / 1048576:.0f} MiB"
    raise ValueError(
        f"The preview cache uses {mib(total)} of its {mib(limit)} budget, so no new preview was started. "
        f"Nothing is removed automatically. proposal_preview_prune can reclaim {mib(report['reclaimable_unreferenced_bytes'])} "
        f"of unreferenced previews or {mib(report['reclaimable_intermediate_bytes'])} of intermediate render files in this "
        f"project; inspect them first with proposal_preview_storage. MIA_PREVIEW_BUDGET_MIB raises the budget.")


def reuse_original(project_id, record, target):
    """Reuse a rendered original of the same source revision from another Proposal by hard link."""
    revision = record["source"]["revision"]
    for proposal_root in _owned(project_id):
        other = proposal_root / "original"
        if proposal_root.name == record["id"] or not (other / "result.json").exists():
            continue
        status = json.loads((other / "result.json").read_bytes())
        if status.get("state") != "rendered" or status.get("source_revision") != revision:
            continue
        scope = record.get("scope") or {}
        if status.get("production") != (scope.get("production_id") if scope.get("kind") == "production" else None):
            continue   # An original heard through another Production is a different render.
        audio = other / status["audio"]
        if not audio.exists():
            continue
        destination = target / status["audio"]
        destination.parent.mkdir(parents=True, exist_ok=True)
        try:
            os.link(audio, destination)
        except OSError:
            shutil.copy2(audio, destination)
        return {**status, "reused_from": proposal_root.name}
    return None
