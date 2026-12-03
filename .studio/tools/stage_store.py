# SPDX-License-Identifier: GPL-3.0-or-later
"""Content-addressed production stage reuse (Mia 0.10, M5).

A stage record maps a **request key** (``tools.stages``) to the decoded-PCM **artifact** it produced. Audio is
stored once per artifact digest (``pcm/<sha256>.f32``: 32-bit float, little-endian, interleaved), so identical
outputs of different requests never duplicate PCM. A reused stage is verified before use: its bytes must hash
to the recorded digest with the recorded layout. A missing, truncated or corrupt artifact is never used; the
stage is computed again and the event is reported. Records and audio are written to a temporary file, flushed
and atomically renamed, so an interrupted or concurrent write leaves either nothing or a complete entry.

Only deterministic, recorded and retained realizations and the channel stages derived from them are reused. A
``synthesized`` realization (a vocal phrase without a retained take) is never reused from here: its own vocal
cache is stochastic and is not evidence the way a retained take is.

Storage classes: ``retained`` (project History takes and accepted Masters: never removed here), ``render``
(Review outputs of the project: never removed here), ``reusable`` (this store) and ``disposable`` (passage
auditions). ``prune`` removes only reusable or disposable entries, explicitly, and reports first.
"""
import hashlib
import json
import os
import tempfile
import time
from pathlib import Path

import numpy as np

from . import paths

REUSABLE = {"deterministic", "recorded", "retained"}
DEFAULT_BUDGET_MIB = 4096


def root():
    return paths.resolve("studio:.cache/mia/stages")


def passages_root():
    return paths.resolve("studio:.cache/mia/passages")


def budget_bytes():
    value = os.environ.get("MIA_STAGE_BUDGET_MIB", "").strip()
    try:
        return max(0, int(value)) * 1024 * 1024 if value else DEFAULT_BUDGET_MIB * 1024 * 1024
    except ValueError:
        return DEFAULT_BUDGET_MIB * 1024 * 1024


def _atomic(file, data):
    file.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(dir=file.parent, prefix=".partial-")
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(name, file)
    except BaseException:
        if os.path.exists(name):
            os.unlink(name)
        raise


def _record_file(request):
    return root() / "records" / f"{request}.json"


def _pcm_file(sha):
    return root() / "pcm" / f"{sha}.f32"


class Store:
    """One render's view of the stage store, collecting what was reused, computed or found corrupt."""

    def __init__(self, enabled=True):
        self.enabled = enabled
        self.reused, self.computed, self.corrupt = [], [], []
        self.bytes_reused = 0

    def lookup(self, stage_id, request, *, expected_class=None):
        """Verified (signal, record) for a request key, or None (miss, not reusable, or corrupt)."""
        if not self.enabled or (expected_class is not None and expected_class not in REUSABLE):
            return None
        file = _record_file(request)
        try:
            record = json.loads(file.read_text())
            artifact = record["artifact"]
        except FileNotFoundError:
            return None
        except (ValueError, KeyError, OSError) as error:
            self.corrupt.append({"stage": stage_id, "request": request, "reason": f"unreadable record: {error}"})
            file.unlink(missing_ok=True)
            return None
        try:
            raw = _pcm_file(artifact["sha256"]).read_bytes()
        except FileNotFoundError:
            self.corrupt.append({"stage": stage_id, "request": request, "reason": "missing artifact"})
            return None
        except (ValueError, KeyError, OSError) as error:
            self.corrupt.append({"stage": stage_id, "request": request, "reason": f"unreadable artifact: {error}"})
            return None
        if record.get("request") != request or hashlib.sha256(raw).hexdigest() != artifact["sha256"] \
                or len(raw) != artifact["frames"] * artifact["channels"] * 4:
            self.corrupt.append({"stage": stage_id, "request": request, "reason": "artifact does not match its digest"})
            _pcm_file(artifact["sha256"]).unlink(missing_ok=True)   # never used again; the stage is recomputed
            return None
        frames = np.frombuffer(raw, dtype="<f4").reshape(artifact["frames"], artifact["channels"])
        os.utime(file)   # recency for budget pruning
        self.reused.append(stage_id)
        self.bytes_reused += len(raw)
        return np.ascontiguousarray(frames.T, dtype=np.float32), record

    def save(self, stage_id, request, signal, artifact, *, realization=None, evidence=None):
        """Store a computed stage. Synthesized realizations are recorded as computed but never stored."""
        self.computed.append(stage_id)
        if not self.enabled or (realization is not None and realization not in REUSABLE):
            return
        pcm = _pcm_file(artifact["sha256"])
        if not pcm.exists():
            _atomic(pcm, np.ascontiguousarray(signal.T, dtype="<f4").tobytes())
        record = {"request": request, "stage": stage_id.split(":")[0], "artifact": artifact, "created": time.time()}
        if realization is not None:
            record["realization"] = realization
        if evidence is not None:
            record["evidence"] = evidence
        _atomic(_record_file(request), json.dumps(record, sort_keys=True).encode())

    def report(self):
        return {"enabled": self.enabled, "reused": self.reused, "computed": self.computed, "corrupt": self.corrupt,
                "bytes_reused": self.bytes_reused}


# ---------------------------------------------------------------------------------------------- storage

def _size(folder):
    total, count = 0, 0
    if folder.exists():
        for file in folder.rglob("*"):
            if file.is_file():
                total += file.stat().st_size
                count += 1
    return total, count


def inventory(project_id=None):
    """Disk use by storage class. Project classes are reported for the named project only."""
    reusable, entries = _size(root())
    disposable, passages = _size(passages_root())
    result = {"classes": {
        "reusable": {"bytes": reusable, "files": entries, "removable": True,
                     "meaning": "content-addressed production stages; recomputed when missing"},
        "disposable": {"bytes": disposable, "files": passages, "removable": True,
                       "meaning": "passage auditions and interrupted writes"}},
        "budget_bytes": budget_bytes()}
    if project_id is not None:
        spec = paths.locate(project_id)
        folder = paths.project_dir(spec)
        outputs = paths.outdir(spec)
        renders = _size(folder / "Review")[0] + (0 if str(outputs).startswith(str(folder / "Review")) else _size(outputs)[0])
        result["classes"]["render"] = {"bytes": renders, "removable": False, "meaning": "render outputs and review records"}
        result["classes"]["retained"] = {"bytes": _size(folder / "History")[0], "removable": False,
                                         "meaning": "retained takes and History snapshots; never removed here"}
        result["project_id"] = project_id
    result["over_budget"] = reusable + disposable > result["budget_bytes"]
    return result


def prune(scope, confirm=False, to_budget=False):
    """Remove disposable entries (`disposable`) or reusable stages (`reusable`), oldest first down to the
    budget when `to_budget`, otherwise all of that class. Reports first; removes only with `confirm`."""
    if scope not in {"reusable", "disposable"}:
        raise ValueError("Only reusable stages or disposable entries can be pruned; retained and render audio cannot")
    candidates = []
    if scope == "disposable":
        candidates = [f for f in passages_root().rglob("*") if f.is_file()] if passages_root().exists() else []
        candidates += [f for f in root().rglob(".partial-*") if f.is_file()] if root().exists() else []
    else:
        records = sorted((root() / "records").glob("*.json"), key=lambda f: f.stat().st_mtime) if root().exists() else []
        candidates = records
    total = sum(f.stat().st_size for f in candidates)
    if scope == "reusable" and to_budget:
        allowed = budget_bytes()
        used = _size(root())[0]
        chosen = []
        for record in candidates:
            if used <= allowed:
                break
            chosen.append(record)
            used -= record.stat().st_size
        candidates = chosen
    planned = [str(f.relative_to(paths.resolve("studio:.cache/mia"))) for f in candidates]
    if not confirm:
        return {"scope": scope, "confirmed": False, "would_remove": planned, "bytes": total}
    for file in candidates:
        file.unlink(missing_ok=True)
    removed_pcm = _collect_unreferenced_pcm() if scope == "reusable" else 0
    return {"scope": scope, "confirmed": True, "removed": planned, "bytes": total + removed_pcm}


def _collect_unreferenced_pcm():
    """Remove stored PCM that no remaining record references."""
    if not root().exists():
        return 0
    referenced = set()
    for record in (root() / "records").glob("*.json"):
        try:
            referenced.add(json.loads(record.read_text())["artifact"]["sha256"])
        except (ValueError, KeyError, OSError):
            continue
    freed = 0
    for pcm in (root() / "pcm").glob("*.f32"):
        if pcm.stem not in referenced:
            freed += pcm.stat().st_size
            pcm.unlink(missing_ok=True)
    return freed


def storage(project_id=None):
    return inventory(project_id)


def storage_prune(scope, confirm=False, to_budget=False):
    return prune(scope, confirm, to_budget)


def passage(project_id, start, end, run=None):
    """Exact passage audition: absolute frames of the current render's master stage (before loudness and
    delivery), with no fades. Requires a current render; never synthesizes."""
    import soundfile as sf
    from . import mia_review, studio
    from .pcm import identity
    from .timemap import TimeMap
    source = studio.read_project(paths.locate(project_id).read_bytes())
    project = studio.load(project_id)
    record = mia_review.manifest(project, run)
    current, _ = mia_review.render_dependency_current(record, source) if record else (False, None)
    if not current:
        raise ValueError("There is no current render of this revision, Performance and Production; render first")
    stage = next((s for s in (record.get("stages") or {}).get("stages", []) if s["id"] == "master"), None)
    if stage is None:
        raise ValueError("This render has no stage records; render again")
    if not (0 <= start < end):
        raise ValueError("A passage needs 0 <= start < end (beats)")
    file = mia_review.archived_audio(project, run, "Mixes", "premaster.wav", record=record)
    data, rate = sf.read(file, dtype="float32", always_2d=True)
    if identity(data, rate)["sha256"] != stage["artifact"]["sha256"]:
        raise ValueError("The master stage audio differs from its record; render again")
    time_map = TimeMap(project.tempo, rate)
    first, last = time_map.engine_frame(time_map.seconds(start)), min(time_map.engine_frame(time_map.seconds(end)), len(data))
    if first >= len(data):
        raise ValueError("The passage starts after the end of the render")
    excerpt = np.ascontiguousarray(data[first:last])
    out = passages_root() / f"{stage['artifact']['sha256'][:16]}-{first}-{last}.wav"
    out.parent.mkdir(parents=True, exist_ok=True)
    sf.write(out, excerpt, rate, subtype="FLOAT")
    return {"file": str(out), "stage": "master", "start_frame": first, "end_frame": last, "sample_rate": rate,
            "fades": "none", "source_artifact": stage["artifact"], "pcm": identity(excerpt, rate)}
