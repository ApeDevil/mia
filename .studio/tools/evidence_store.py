# SPDX-License-Identifier: GPL-3.0-or-later
"""Reusable analysis evidence, delivery files and charts of exact audio (Mia 0.14.1).

Numeric measurements, loudness-normalized deliveries and presentation charts are pure functions of their inputs:
the decoded PCM they read (or the master-stage request they encode), the method (code digest and version), the
runtime that computes them and, for charts, the plain presentation data drawn beside the audio. An entry is stored under a **key** that digests all of these, so equal requests reuse
and anything else misses. Acoustic measurements and presentation charts are separate entries with separate keys:
a chart never decides a measurement, and a changed title or Track name never invalidates a loudness value.

Entries live in the reusable storage class of the stage store (``stages/evidence``) and are pruned with it. A
record states its key and the SHA-256 of its payload; a reused entry is verified first, and a missing, truncated
or corrupt entry is never used: it is removed, computed again and reported. Writes are atomic (temporary file,
fsync, rename). A per-key lock keeps two processes from computing the same entry at the same time."""
import contextlib
import fcntl
import hashlib
import json
import os
import tempfile
import time
from pathlib import Path

from . import paths, stage_store
from .stages import digest

VERSION = "1"


def root():
    return stage_store.root() / "evidence"


def key(kind, method, inputs):
    """Request key: entry kind, method identity (version, code digest, runtime) and inputs."""
    return digest({"evidence": kind, "version": VERSION, "method": method, "inputs": inputs})


def _record(entry):
    return root() / f"{entry}.json"


def _payload(entry, suffix):
    return root() / f"{entry}{suffix}"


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


@contextlib.contextmanager
def computing(entry):
    """Hold the entry's lock while computing it, so a concurrent request waits and then reuses the result."""
    folder = root() / "locks"
    folder.mkdir(parents=True, exist_ok=True)
    with open(folder / f"{entry}.lock", "a+b") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(handle, fcntl.LOCK_UN)


class Ledger:
    """One consumer's account of reused, computed and corrupt evidence entries."""

    def __init__(self, enabled=True):
        self.enabled = enabled
        self.reused, self.computed, self.corrupt = [], [], []

    def _corrupt(self, label, entry, reason):
        self.corrupt.append({"evidence": label, "key": entry, "reason": reason})
        for file in (_record(entry), *root().glob(f"{entry}.*")):
            file.unlink(missing_ok=True)

    def _read(self, label, entry):
        """The verified record, or None (missing or corrupt)."""
        if not self.enabled:
            return None
        try:
            record = json.loads(_record(entry).read_text())
        except FileNotFoundError:
            return None
        except (ValueError, OSError) as error:
            self._corrupt(label, entry, f"unreadable record: {error}")
            return None
        if not isinstance(record, dict) or record.get("key") != entry or record.get("version") != VERSION:
            self._corrupt(label, entry, "record does not match its key")
            return None
        return record

    def value(self, label, entry):
        """A stored JSON value, verified against its digest."""
        record = self._read(label, entry)
        if record is None:
            return None
        value = record.get("value")
        if hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest() != record.get("sha256"):
            self._corrupt(label, entry, "value does not match its digest")
            return None
        os.utime(_record(entry))   # recency for budget pruning
        self.reused.append(label)
        return value

    def save_value(self, label, entry, value):
        self.computed.append(label)
        if not self.enabled:
            return value
        text = json.dumps(value, sort_keys=True)
        record = {"key": entry, "version": VERSION, "kind": "value", "label": label.split(":")[0], "created": time.time(),
                  "sha256": hashlib.sha256(text.encode()).hexdigest(), "value": json.loads(text)}
        with stage_store._lock(exclusive=False):
            _atomic(_record(entry), json.dumps(record, sort_keys=True).encode())
        return value

    def file(self, label, entry, suffix, target):
        """Copy a stored file to `target` after verifying it; True when reused."""
        record = self._read(label, entry)
        if record is None:
            return False
        try:
            data = _payload(entry, suffix).read_bytes()
        except FileNotFoundError:
            self._corrupt(label, entry, "missing payload")
            return False
        if hashlib.sha256(data).hexdigest() != record.get("sha256") or record.get("suffix") != suffix:
            self._corrupt(label, entry, "payload does not match its digest")
            return False
        _atomic(Path(target), data)
        os.utime(_record(entry))
        self.reused.append(label)
        return True

    def save_file(self, label, entry, suffix, source):
        self.computed.append(label)
        if not self.enabled:
            return
        data = Path(source).read_bytes()
        record = {"key": entry, "version": VERSION, "kind": "file", "label": label.split(":")[0], "suffix": suffix,
                  "created": time.time(), "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)}
        with stage_store._lock(exclusive=False):   # the payload and its record appear together for a prune
            _atomic(_payload(entry, suffix), data)
            _atomic(_record(entry), json.dumps(record, sort_keys=True).encode())

    def report(self):
        return {"enabled": self.enabled, "reused": self.reused, "computed": self.computed, "corrupt": self.corrupt}


def entries():
    """(record file, payload files, total bytes, last use) of every stored entry."""
    rows = []
    folder = root()
    if not folder.exists():
        return rows
    for file in folder.glob("*.json"):
        try:
            status = file.stat()
        except FileNotFoundError:
            continue
        payloads = [p for p in folder.glob(file.stem + ".*") if p != file]
        size = status.st_size + sum(p.stat().st_size for p in payloads if p.exists())
        rows.append((file, payloads, size, status.st_mtime))
    return rows

