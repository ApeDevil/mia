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
import contextlib
import fcntl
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


# Every area of the Mia cache (`studio:.cache/mia/<area>`), with its owner and the bound that holds it. The
# storage inventory reports each one, so no cache grows unseen; `tests/test_resource_contracts.py` fails when code
# writes to an area that is not declared here. `prune` names the operation that may remove it, or None when
# nothing in Mia removes it (it is reported, and the owner decides).
CACHE_AREAS = {
    "stages": {"owner": "stage_store", "prune": "production_storage_prune",
               "meaning": "content-addressed production stages and analysis evidence (budget MIA_STAGE_BUDGET_MIB)"},
    "passages": {"owner": "stage_store", "prune": "production_storage_prune",
                 "meaning": "passage auditions and audition jobs"},
    "proposal-previews": {"owner": "preview_storage", "prune": "proposal_preview_prune",
                          "meaning": "Proposal previews (budget MIA_PREVIEW_BUDGET_MIB; new previews are refused past it)"},
    "jobs": {"owner": "mia_core", "prune": None,
             "meaning": "render job records and worker logs (at most MIA_RENDER_JOBS workers run at once)"},
    "previews": {"owner": "mia_sound", "prune": None, "meaning": "legacy Sound Object previews, one per exact request"},
    "graph-previews": {"owner": "sound_graph_render", "prune": None,
                       "meaning": "Sound Graph previews, one per exact graph and parameters"},
    "audio-previews": {"owner": "audio_recipes", "prune": None, "meaning": "recorded-audio recipe previews, one per exact recipe"},
    "vocals": {"owner": "vocal_takes", "prune": None,
               "meaning": "synthesized vocal phrases; a take not yet retained may exist only here"},
    "voice-previews": {"owner": "voice_library", "prune": None, "meaning": "voice auditions, one per voice model checksum"},
    "observations": {"owner": "analysis", "prune": None, "meaning": "analysis Observations, one per exact input and method"},
    "melody-auditions": {"owner": "melody_audition", "prune": None,
                         "meaning": "Sample Lab melody Instrument auditions, one per exact realization request"},
}


def cache_root():
    return paths.resolve("studio:.cache/mia")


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


@contextlib.contextmanager
def _lock(exclusive):
    """Advisory store lock: writers share it, pruning takes it exclusively."""
    folder = root()
    folder.mkdir(parents=True, exist_ok=True)
    with open(folder / ".lock", "a+b") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX if exclusive else fcntl.LOCK_SH)
        try:
            yield
        finally:
            fcntl.flock(handle, fcntl.LOCK_UN)


def _atomic(file, data):
    paths.guard_write(file)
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

    def peek(self, stage_id, request, *, expected_class=None):
        """The stored record of a request without reading its audio, or None. Its artifact names the stage's
        output for downstream request keys only; any use of the audio itself goes through ``lookup``, which
        verifies it."""
        if not self.enabled or (expected_class is not None and expected_class not in REUSABLE):
            return None
        try:
            record = json.loads(_record_file(request).read_text())
            if record.get("request") != request or not isinstance(record["artifact"]["sha256"], str):
                return None
        except (FileNotFoundError, ValueError, KeyError, TypeError, OSError):
            return None   # lookup reports a corrupt record when the stage is used
        return record

    def lookup(self, stage_id, request, *, expected_class=None, count=True):
        """Verified (signal, record) for a request key, or None (miss, not reusable, or corrupt). `count=False`
        reads a stage already reported as reused (its record was used first, its audio only now)."""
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
        if count:
            self.reused.append(stage_id)
        self.bytes_reused += len(raw)
        return np.ascontiguousarray(frames.T, dtype=np.float32), record

    def save(self, stage_id, request, signal, artifact, *, realization=None, evidence=None):
        """Store a computed stage. Synthesized realizations are recorded as computed but never stored."""
        self.computed.append(stage_id)
        if not self.enabled or (realization is not None and realization not in REUSABLE):
            return
        record = {"request": request, "stage": stage_id.split(":")[0], "artifact": artifact, "created": time.time()}
        if realization is not None:
            record["realization"] = realization
        if evidence is not None:
            record["evidence"] = evidence
        with _lock(exclusive=False):   # the artifact and its record appear together for a concurrent prune
            pcm = _pcm_file(artifact["sha256"])
            if not pcm.exists():
                _atomic(pcm, np.ascontiguousarray(signal.T, dtype="<f4").tobytes())
            _atomic(_record_file(request), json.dumps(record, sort_keys=True).encode())

    def report(self):
        return {"enabled": self.enabled, "reused": self.reused, "computed": self.computed, "corrupt": self.corrupt,
                "bytes_reused": self.bytes_reused}


# ---------------------------------------------------------------------------------------------- storage

def _size(folder, seen=None):
    """Bytes and files under `folder`. A file reached by several hard links (pooled render outputs) is counted
    once, across every call that shares `seen`."""
    total, count = 0, 0
    seen = set() if seen is None else seen
    if folder.exists():
        for file in folder.rglob("*"):
            try:
                if file.is_file():
                    status = file.stat()
                    count += 1
                    if (status.st_dev, status.st_ino) not in seen:
                        seen.add((status.st_dev, status.st_ino))
                        total += status.st_size
            except FileNotFoundError:   # removed by a concurrent prune
                continue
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
    # The other cache areas, reported so that none grows unseen. They are not removed by production_storage_prune.
    base = cache_root()
    for area, declared in CACHE_AREAS.items():
        if area in {"stages", "passages"}:
            continue
        size, count = _size(base / area)
        if count:
            how = f"; removed only by {declared['prune']}" if declared["prune"] else "; nothing in Mia removes it"
            result["classes"][f"cache:{area}"] = {"bytes": size, "files": count, "removable": False,
                                                  "meaning": declared["meaning"] + how}
    for folder in sorted(base.iterdir()) if base.exists() else []:
        if folder.name not in CACHE_AREAS and not folder.name.startswith("."):
            size, count = _size(folder) if folder.is_dir() else (folder.stat().st_size, 1)
            result["classes"][f"undeclared:{folder.name}"] = {
                "bytes": size, "files": count, "removable": False,
                "meaning": "a cache area no Mia module declares (stage_store.CACHE_AREAS); unknown is not zero"}
    if project_id is not None:
        spec = paths.locate(project_id)
        folder = paths.project_dir(spec)
        outputs = paths.outdir(spec)
        seen = set()
        renders = _size(folder / "Review", seen)[0] + (0 if str(outputs).startswith(str(folder / "Review")) else _size(outputs, seen)[0])
        from .output_pool import unreferenced
        files, size = unreferenced(folder / "Renders" / ".objects")
        meaning = "render outputs and review records; a pooled output shared by several renders counts once"
        if files:
            meaning += f"; {files} pooled outputs ({size} bytes) are no longer linked by any render folder"
        result["classes"]["render"] = {"bytes": renders, "removable": False, "meaning": meaning}
        result["classes"]["retained"] = {"bytes": _size(folder / "History")[0], "removable": False,
                                         "meaning": "retained takes and History snapshots; never removed here"}
        result["project_id"] = project_id
    result["over_budget"] = reusable + disposable > result["budget_bytes"]
    return result


def _records():
    """(record file, artifact digest or None, size) for every record, oldest use first."""
    rows = []
    for file in (root() / "records").glob("*.json") if root().exists() else []:
        try:
            status = file.stat()
            sha = json.loads(file.read_text())["artifact"]["sha256"]
        except (ValueError, KeyError, TypeError, OSError):
            sha, status = None, file.stat() if file.exists() else None
        if status is not None:
            rows.append((file, sha, status.st_size, status.st_mtime))
    # Reusable analysis evidence (0.14.1): a record and its payload are one entry, pruned together.
    from .evidence_store import entries
    rows += [(file, None, size, used) for file, _, size, used in entries()]
    return sorted(rows, key=lambda row: row[3])


def prune(scope, confirm=False, to_budget=False):
    """Remove disposable entries (`disposable`) or reusable stages (`reusable`), oldest first down to the
    budget when `to_budget`, otherwise all of that class. Reports first; removes only with `confirm`.

    The budget is a pruning target, not an enforced limit: renders never delete anything by themselves. Budget
    accounting counts a stage's PCM only when no remaining record shares it. Removal holds the store's exclusive
    lock, and every write of a PCM artifact and its record holds the shared lock, so a concurrent render never
    loses an artifact between writing it and recording it, and only abandoned temporary files are removed."""
    if scope not in {"reusable", "disposable"}:
        raise ValueError("Only reusable stages or disposable entries can be pruned; retained and render audio cannot")
    with _lock(exclusive=True):
        return _prune(scope, confirm, to_budget)


def _prune(scope, confirm, to_budget):
    if scope == "disposable":
        candidates = [f for f in passages_root().rglob("*") if f.is_file()] if passages_root().exists() else []
        candidates += [f for f in root().rglob(".partial-*") if f.is_file()] if root().exists() else []
        total = sum(f.stat().st_size for f in candidates)
    else:
        rows = _records()
        users = {}
        for _, sha, _, _ in rows:
            users[sha] = users.get(sha, 0) + 1
        pcm_size = {}
        for sha in users:
            try:
                pcm_size[sha] = _pcm_file(sha).stat().st_size if sha else 0
            except FileNotFoundError:
                pcm_size[sha] = 0
        chosen, freed = [], 0
        used = _size(root())[0]
        for file, sha, size, _ in rows:
            if to_budget and used - freed <= budget_bytes():
                break
            chosen.append(file)
            users[sha] -= 1
            freed += size + (pcm_size.get(sha, 0) if users[sha] == 0 else 0)
        candidates, total = chosen, freed
    planned = [str(f.relative_to(paths.resolve("studio:.cache/mia"))) for f in candidates]
    if not confirm:
        return {"scope": scope, "confirmed": False, "would_remove": planned, "bytes": total,
                "budget_bytes": budget_bytes()}
    removed = 0
    evidence = root() / "evidence"
    for file in candidates:
        for part in [file, *(p for p in evidence.glob(file.stem + ".*") if p != file)] if file.parent == evidence else [file]:
            try:
                removed += part.stat().st_size
                part.unlink()
            except FileNotFoundError:
                continue
    if scope == "reusable":
        removed += _collect_unreferenced_pcm()
    return {"scope": scope, "confirmed": True, "removed": planned, "bytes": removed, "budget_bytes": budget_bytes()}


def _collect_unreferenced_pcm():
    """Remove stored PCM that no remaining record references (the caller holds the exclusive lock)."""
    if not root().exists():
        return 0
    referenced = {sha for _, sha, _, _ in _records()}
    freed = 0
    for pcm in (root() / "pcm").glob("*.f32"):
        if pcm.stem not in referenced:
            try:
                size = pcm.stat().st_size
                pcm.unlink()
                freed += size
            except FileNotFoundError:
                continue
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
    run = mia_review.default_run(project, run)
    record = mia_review.manifest(project, run)
    current, _ = mia_review.render_dependency_current(record, source) if record else (False, None)
    if not current:
        raise ValueError("There is no current render of this revision, Performance and Production; render first")
    stage = next((s for s in (record.get("stages") or {}).get("stages", []) if s["id"] == "master"), None)
    if stage is None:
        raise ValueError("This render has no stage records; render again")
    file = mia_review.archived_audio(project, run, "Mixes", "premaster.wav", record=record)
    return excerpt(project, file, stage["artifact"], start, end)


def excerpt(project, file, artifact, start, end):
    """Absolute frames [start, end) in beats of a master-stage file, verified against its stage artifact."""
    import soundfile as sf
    from .pcm import identity
    from .timemap import TimeMap
    if not (0 <= start < end):
        raise ValueError("A passage needs 0 <= start < end (beats)")
    data, rate = sf.read(file, dtype="float32", always_2d=True)
    if identity(data, rate)["sha256"] != artifact["sha256"]:
        raise ValueError("The master stage audio differs from its record; render again")
    time_map = TimeMap.of(project).with_rate(rate)
    first, last = time_map.engine_frame(time_map.seconds(start)), min(time_map.engine_frame(time_map.seconds(end)), len(data))
    if first >= len(data):
        raise ValueError("The passage starts after the end of the render")
    part = np.ascontiguousarray(data[first:last])
    out = passages_root() / f"{artifact['sha256'][:16]}-{first}-{last}.wav"
    out.parent.mkdir(parents=True, exist_ok=True)
    sf.write(out, part, rate, subtype="FLOAT")
    return {"file": str(out), "stage": "master", "start_frame": first, "end_frame": last, "sample_rate": rate,
            "fades": "none", "source_artifact": artifact, "pcm": identity(part, rate)}
