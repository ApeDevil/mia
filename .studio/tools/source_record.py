# SPDX-License-Identifier: GPL-3.0-or-later
"""The installed-source record of a workspace whose software arrived by source overlay.

A workstation can keep its own private Git history while its software is overlaid from a public commit. Its
Git HEAD then names the private history, not the running source. `mia record-source` writes
.studio/state/source.json from the exact export that was overlaid: the public commit, its branch and a
content digest of the running software (everything under .studio/ plus the root `music`). Mia reports that
commit as its source identity and marks it modified when the workspace's copies of those files differ.
The private history stays untouched. Standard library only: the host launcher loads this file too."""
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re

RECORD = Path(".studio/state/source.json")
# Local state, caches and generated reports are not software and never part of the digest.
EXCLUDED = (".studio/state/", ".studio/.cache/", ".studio/.local/", ".studio/.venv/", ".studio/.python/",
            ".studio/reports/", ".studio/.pytest_cache/")


def software(path):
    path = path.replace(os.sep, "/")
    return (path == "music" or path.startswith(".studio/")) and not path.startswith(EXCLUDED) \
        and "/__pycache__/" not in path and not path.endswith(".pyc")


def digest(root, files):
    """sha256 over the sorted (path, content sha256) pairs; a missing file counts as a difference."""
    total = hashlib.sha256()
    for name in sorted(files):
        try:
            content = hashlib.sha256((Path(root) / name).read_bytes()).hexdigest()
        except OSError:
            content = "missing"
        total.update(f"{name}\0{content}\n".encode())
    return total.hexdigest()


def exported_files(export):
    export = Path(export)
    return sorted(str(path.relative_to(export)).replace(os.sep, "/") for path in export.rglob("*")
                  if path.is_file() and software(str(path.relative_to(export))))


def write(root, commit, export, branch="main"):
    """Record the overlaid export; returns the record and whether the workspace already differs from it."""
    if not re.fullmatch(r"[0-9a-f]{40}", commit or ""):
        raise ValueError("the commit must be the full 40-character commit the export was made from")
    files = exported_files(export)
    if "music" not in files or not any(name.startswith(".studio/tools/") for name in files):
        raise ValueError(f"{export} is not an export of the Mia source (git archive of the commit)")
    record = {"commit": commit, "branch": branch or None, "files": files, "digest": digest(export, files),
              "recorded_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    target = Path(root) / RECORD
    target.parent.mkdir(parents=True, exist_ok=True)
    staged = target.with_suffix(".json.tmp")
    staged.write_text(json.dumps(record, indent=1) + "\n")
    staged.replace(target)
    return record, digest(root, files) != record["digest"]


def read(root):
    try:
        record = json.loads((Path(root) / RECORD).read_text())
    except (OSError, ValueError):
        return None
    if not isinstance(record, dict) or not re.fullmatch(r"[0-9a-f]{40}", str(record.get("commit"))) \
            or not isinstance(record.get("files"), list) or not record.get("digest"):
        return None
    return record


def identity(root):
    """{commit, branch, modified} from the record, or None when the workspace has no valid record."""
    record = read(root)
    if record is None:
        return None
    return {"commit": record["commit"], "branch": record.get("branch"),
            "modified": digest(root, record["files"]) != record["digest"]}
