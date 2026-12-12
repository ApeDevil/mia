# SPDX-License-Identifier: GPL-3.0-or-later
"""Content-addressed render output files of a project (Mia Engine P1, issue #81).

A render writes stems, bus stems, mixes and deliveries into its own output folder. Equal outputs of later renders
are not written again: every distinct output file is kept once in the project's pool (``Renders/.objects``), named
by the SHA-256 of its bytes, and placed into each output folder as a hard link (or a reflink, falling back to a
copy where neither is possible). The pool sits beside the outputs, inside the project, because a hard link cannot
cross the mount boundary between the workspace and the machine cache.

Placement verifies the pooled bytes against their name first: a missing or altered pool file is never placed (it
is removed, and the caller writes the output again). An output is always placed or written as a new file (a
temporary name, then an atomic rename), never by writing into an existing file, so writing one output folder
never changes another folder that shares the same pooled file. The pool is render storage, never removed by Mia;
a pooled file that no output folder links any more is reported by ``unreferenced``."""
import errno
import fcntl
import hashlib
import os
import secrets
import shutil
from pathlib import Path

from . import paths

FICLONE = 0x40049409   # linux/fs.h: reflink the whole file
CHUNK = 1 << 22


def root(p):
    """The pool of a project's outputs: beside an explicit output folder, otherwise in the project's Renders."""
    return Path(paths.OUTPUT) / ".objects" if paths.OUTPUT else paths.project_dir(p) / "Renders" / ".objects"


def file_sha(path):
    digest = hashlib.sha256()
    with open(path, "rb") as stream:
        while chunk := stream.read(CHUNK):
            digest.update(chunk)
    return digest.hexdigest()


def _pooled(p, sha, suffix):
    return root(p) / f"{sha}{suffix}"


def _clone(source, target):
    """Hard link, else reflink, else copy `source` to the new path `target`; returns the method used."""
    try:
        os.link(source, target)
        return "hardlink"
    except OSError as error:
        if error.errno not in (errno.EXDEV, errno.EPERM, errno.EMLINK, errno.ENOTSUP, errno.EOPNOTSUPP):
            raise
    try:
        with open(source, "rb") as src, open(target, "wb") as dst:
            fcntl.ioctl(dst.fileno(), FICLONE, src.fileno())
        return "reflink"
    except OSError:
        Path(target).unlink(missing_ok=True)
    shutil.copyfile(source, target)
    return "copy"


def _replace_with(source, target):
    """Make `target` a new file with the content of `source`, atomically, never writing into an existing file."""
    target = Path(target)
    paths.guard_write(target)
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.parent / f".placing-{os.getpid()}-{secrets.token_hex(6)}"
    try:
        method = _clone(source, temporary)
        os.replace(temporary, target)
    finally:
        # rename() between two links of the same file does nothing and leaves the temporary name behind.
        temporary.unlink(missing_ok=True)
    return method


class Placement:
    """One render's account of the output files it placed from the pool or wrote."""

    def __init__(self, enabled=True):
        self.enabled = enabled
        self.placed, self.written, self.corrupt = [], [], []
        self.methods = {}
        self.bytes_written = 0

    def place(self, p, sha, suffix, target):
        """Place the pooled file with bytes digest `sha` at `target`; False when it is missing or altered."""
        if not self.enabled or not sha:
            return False
        pooled = _pooled(p, sha, suffix)
        try:
            actual = file_sha(pooled)
        except FileNotFoundError:
            return False
        if actual != sha:
            self.corrupt.append({"file": Path(target).name, "reason": "pooled file does not match its digest"})
            pooled.unlink(missing_ok=True)
            return False
        method = _replace_with(pooled, target)
        self.methods[method] = self.methods.get(method, 0) + 1
        if method == "copy":
            self.bytes_written += pooled.stat().st_size
        self.placed.append(Path(target).name)
        return True

    def adopt(self, p, target):
        """Record a file this render wrote at `target` and add it to the pool; returns its bytes digest."""
        target = Path(target)
        sha = file_sha(target)
        self.written.append(target.name)
        self.bytes_written += target.stat().st_size
        if self.enabled:
            pooled = _pooled(p, sha, target.suffix)
            if not pooled.exists():
                try:
                    _replace_with(target, pooled)
                except OSError:
                    pass   # the output stands; only later reuse is lost
        return sha

    def report(self):
        return {"enabled": self.enabled, "placed": self.placed, "written": self.written, "corrupt": self.corrupt,
                "methods": self.methods, "bytes_written": self.bytes_written}


def fresh(target):
    """Remove `target` before a writer opens it, so an existing (possibly pooled) file is never written into."""
    target = Path(target)
    paths.guard_write(target)
    target.unlink(missing_ok=True)
    return target


def unreferenced(folder):
    """(files, bytes) of the files in a pool folder that no output folder links any more."""
    folder = Path(folder)
    count, size = 0, 0
    for file in folder.iterdir() if folder.exists() else []:
        try:
            status = file.stat()
        except FileNotFoundError:
            continue
        if file.is_file() and status.st_nlink == 1:
            count, size = count + 1, size + status.st_size
    return count, size
