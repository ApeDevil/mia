# SPDX-License-Identifier: GPL-3.0-or-later
"""Portable creative workspaces (#122): `mia workspace export | verify | import`.

An export is one uncompressed tar file holding the whole workspace (its marker, Projects, Shared, Masters and
anything else the artist keeps there, symbolic links included) under `workspace/`, except the machine-generated
Start Mia shortcut, followed by a manifest (`mia-workspace-export.json`) with the size and SHA-256 of every
file. Export reads each file once and hashes what it writes; verify and import read the archive once and compare
every member with the manifest, so a truncated, altered or extended archive is refused. Import writes into a new
folder beside the destination and renames it into place only when every hash matched, so a failed import leaves
nothing behind.

An export holds private creative material. It is written with owner-only permissions, never over an existing
file, and never inside the application (whose .studio is the image's build context and whose checkout is public
source) or inside the workspace it copies. It is never uploaded, committed or built into an image.

Standard library only: the host launcher runs this on the system Python, outside the container.
"""
from datetime import datetime
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import stat
import tarfile

FORMAT = 1
KIND = "mia-workspace-export"
MANIFEST = "mia-workspace-export.json"
ROOT = "workspace"
CHUNK = 1 << 20


class ArchiveError(ValueError):
    """The export or import cannot proceed safely; the message says why and what to do."""


class _Hashing:
    """A read-only file wrapper that hashes exactly the bytes tarfile copies."""

    def __init__(self, stream):
        self.stream, self.digest, self.count = stream, hashlib.sha256(), 0

    def read(self, size=-1):
        data = self.stream.read(size)
        self.digest.update(data)
        self.count += len(data)
        return data


def _members(workspace, marker, exclude):
    """(relative POSIX path, absolute path, kind) for the marker and every other entry of the workspace, sorted, and
    the top-level names that are left out."""
    workspace = Path(workspace)
    entries, skipped = [(marker, workspace / marker, "file")], []
    for top in sorted(workspace.iterdir(), key=lambda p: p.name):
        if top.name == marker:
            continue
        if top.name in exclude:
            skipped.append(top.name)
            continue
        if top.is_symlink() or not top.is_dir():
            kind = "link" if top.is_symlink() else "file" if top.is_file() else "other"
            entries.append((top.name, top, kind))
            continue
        for folder, dirs, files in os.walk(top):
            dirs.sort()
            base = Path(folder)
            rel = base.relative_to(workspace).as_posix()
            entries.append((rel, base, "dir"))
            for name_ in sorted(files) + sorted(d for d in dirs if (base / d).is_symlink()):
                path = base / name_
                kind = "link" if path.is_symlink() else "file" if path.is_file() else "other"
                entries.append((f"{rel}/{name_}", path, kind))
            dirs[:] = [d for d in dirs if not (base / d).is_symlink()]
    return entries, skipped


def _inside_link(rel, target):
    """A symbolic link's target stays inside the workspace (relative, never through ..-escapes or absolute)."""
    if target.startswith("/"):
        return False
    parts = list(PurePosixPath(rel).parent.parts)
    for part in PurePosixPath(target).parts:
        if part == "..":
            if not parts:
                return False
            parts.pop()
        elif part != ".":
            parts.append(part)
    return bool(parts)


GENERATED = ("Start Mia",)   # the launcher's desktop shortcut, written again by `mia install-launcher`


def export(workspace, destination, *, marker, exclude=GENERATED, forbidden=()):
    """Write the archive; returns the manifest summary. `forbidden` lists folders the archive may not be written in."""
    workspace = Path(workspace).resolve()
    if not (workspace / marker).is_file():
        raise ArchiveError(f"{workspace} is not a Mia workspace (no {marker}).")
    destination = Path(os.path.abspath(Path(destination).expanduser()))
    real_parent = destination.parent.resolve()
    for folder in (workspace, *forbidden):
        folder = Path(folder).resolve()
        if real_parent == folder or real_parent.is_relative_to(folder):
            raise ArchiveError(f"Write the export outside {folder}: an export holds private creative material and "
                               "never goes into the workspace it copies or into the application.")
    if os.path.lexists(destination):
        raise ArchiveError(f"{destination} exists. Exports never overwrite a file; choose a new name.")
    if not real_parent.is_dir():
        raise ArchiveError(f"{destination.parent} is not a folder.")
    entries, skipped = _members(workspace, marker, exclude)
    for rel, path, kind in entries:
        if kind == "other":
            raise ArchiveError(f"{rel} is neither a file, a folder nor a link; remove it or move it out of the workspace.")
        if kind == "link" and not _inside_link(rel, os.readlink(path)):
            raise ArchiveError(f"{rel} links outside the workspace ({os.readlink(path)}). Replace the link with the "
                               "material it names, or move it out, then export again.")
    staged = destination.with_name(f".{destination.name}.partial")
    files, links, dirs, total = [], [], [], 0
    descriptor = os.open(staged, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(descriptor, "wb") as raw, tarfile.open(fileobj=raw, mode="w", format=tarfile.PAX_FORMAT) as tar:
            for rel, path, kind in entries:
                name = f"{ROOT}/{rel}"
                if kind == "dir":
                    info = tarfile.TarInfo(name)
                    info.type, info.mode, info.mtime = tarfile.DIRTYPE, 0o755, int(path.stat().st_mtime)
                    tar.addfile(info)
                    dirs.append(rel)
                elif kind == "link":
                    info = tarfile.TarInfo(name)
                    info.type, info.linkname, info.mode = tarfile.SYMTYPE, os.readlink(path), 0o777
                    tar.addfile(info)
                    links.append({"path": rel, "target": info.linkname})
                else:
                    status = path.stat()
                    info = tarfile.TarInfo(name)
                    info.size, info.mtime = status.st_size, int(status.st_mtime)
                    info.mode = 0o755 if status.st_mode & stat.S_IXUSR else 0o644
                    with path.open("rb") as stream:
                        hashing = _Hashing(stream)
                        tar.addfile(info, hashing)
                        if hashing.count != status.st_size or stream.read(1):
                            raise ArchiveError(f"{rel} changed while it was exported. Stop Mia (mia stop) and export again.")
                    files.append({"path": rel, "size": status.st_size, "sha256": hashing.digest.hexdigest()})
                    total += status.st_size
            manifest = {"format": FORMAT, "kind": KIND,
                        "created": datetime.now().astimezone().isoformat(timespec="seconds"),
                        "files": files, "links": links, "dirs": dirs,
                        "totals": {"files": len(files), "bytes": total, "links": len(links), "dirs": len(dirs)}}
            data = (json.dumps(manifest, indent=1, sort_keys=True) + "\n").encode()
            info = tarfile.TarInfo(MANIFEST)
            info.size, info.mode, info.mtime = len(data), 0o644, int(datetime.now().timestamp())
            tar.addfile(info, io.BytesIO(data))
        os.chmod(staged, 0o600)
        os.link(staged, destination)   # never replaces an existing file, unlike rename
    finally:
        staged.unlink(missing_ok=True)
    return {"archive": str(destination), "skipped": skipped, **manifest["totals"],
            "sha256": _file_digest(destination)}


def _file_digest(path):
    digest = hashlib.sha256()
    with open(path, "rb") as stream:
        for block in iter(lambda: stream.read(CHUNK), b""):
            digest.update(block)
    return digest.hexdigest()


def _safe_name(name):
    """The workspace-relative path of a member, or None when it is not under workspace/ or not a plain relative path."""
    path = PurePosixPath(name)
    if path.is_absolute() or not path.parts or path.parts[0] != ROOT or ".." in path.parts or len(path.parts) < 2:
        return None
    return PurePosixPath(*path.parts[1:]).as_posix()


def _read(archive, target=None):
    """Read the whole archive once, hashing every file (and writing it below `target` when given). Returns the
    manifest after checking every member against it."""
    seen_files, seen_links, seen_dirs, manifest = {}, {}, [], None
    try:
        tar = tarfile.open(archive, mode="r:")
    except (OSError, tarfile.TarError) as error:
        raise ArchiveError(f"{archive} is not a readable Mia workspace export ({error}).") from None
    with tar:
        try:
            for member in tar:
                if manifest is not None:
                    raise ArchiveError("Material follows the manifest: the archive was extended after export.")
                if member.name == MANIFEST and member.isfile():
                    manifest = json.loads(tar.extractfile(member).read(16 << 20))
                    continue
                rel = _safe_name(member.name)
                if rel is None:
                    raise ArchiveError(f"Unexpected member {member.name!r}: not a Mia workspace export.")
                destination = target / rel if target is not None else None
                if member.isdir():
                    seen_dirs.append(rel)
                    if destination is not None:
                        destination.mkdir(mode=0o755, parents=True, exist_ok=True)
                elif member.issym():
                    if not _inside_link(rel, member.linkname):
                        raise ArchiveError(f"{rel} links outside the workspace; refusing the archive.")
                    seen_links[rel] = member.linkname
                    if destination is not None:
                        destination.parent.mkdir(parents=True, exist_ok=True)
                        os.symlink(member.linkname, destination)
                elif member.isfile():
                    if rel in seen_files:
                        raise ArchiveError(f"{rel} appears twice; refusing the archive.")
                    digest, size = hashlib.sha256(), 0
                    source = tar.extractfile(member)
                    output = None
                    if destination is not None:
                        destination.parent.mkdir(parents=True, exist_ok=True)
                        mode = 0o755 if member.mode & 0o100 else 0o644
                        output = os.fdopen(os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode), "wb")
                    try:
                        for block in iter(lambda: source.read(CHUNK), b""):
                            digest.update(block)
                            size += len(block)
                            if output is not None:
                                output.write(block)
                    finally:
                        if output is not None:
                            output.close()
                    if destination is not None and member.mtime:
                        os.utime(destination, (member.mtime, member.mtime))
                    seen_files[rel] = (size, digest.hexdigest())
                else:
                    raise ArchiveError(f"{rel} is not a file, folder or link; refusing the archive.")
        except (tarfile.TarError, EOFError, OSError, ValueError) as error:
            if isinstance(error, ArchiveError):
                raise
            raise ArchiveError(f"{archive} is damaged or truncated ({error}).") from None
    if not isinstance(manifest, dict) or manifest.get("kind") != KIND:
        raise ArchiveError(f"{archive} has no Mia workspace manifest: it is truncated or not a workspace export.")
    if manifest.get("format") != FORMAT:
        raise ArchiveError(f"{archive} uses export format {manifest.get('format')}; this Mia reads format {FORMAT}.")
    expected = {entry["path"]: (entry["size"], entry["sha256"]) for entry in manifest.get("files", [])}
    changed = sorted(rel for rel in expected if rel in seen_files and seen_files[rel] != expected[rel])
    missing = sorted(set(expected) - set(seen_files))
    extra = sorted(set(seen_files) - set(expected))
    links = {entry["path"]: entry["target"] for entry in manifest.get("links", [])}
    if changed or missing or extra or links != seen_links or sorted(manifest.get("dirs", [])) != sorted(seen_dirs):
        detail = "; ".join(f"{label}: {', '.join(items[:5])}{' …' if len(items) > 5 else ''}"
                           for label, items in (("hash or size differs", changed), ("missing", missing),
                                                ("not in the manifest", extra)) if items)
        raise ArchiveError(f"{archive} does not match its manifest ({detail or 'links or folders differ'}). "
                           "Refusing it: nothing was imported or changed.")
    return manifest


def verify(archive):
    """Check every file of an export against its manifest without writing anything."""
    manifest = _read(Path(archive).expanduser())
    return {"archive": str(archive), "created": manifest.get("created"), **manifest["totals"],
            "sha256": _file_digest(Path(archive).expanduser())}


def import_(archive, target, *, marker):
    """Unpack a verified export into a new or empty folder `target`; nothing is left behind when a check fails."""
    archive = Path(archive).expanduser().resolve()
    target = Path(target)
    if target.exists() and (not target.is_dir() or any(target.iterdir())):
        raise ArchiveError(f"{target} exists and is not empty. Import into a new or empty folder; an import never "
                           "merges into or replaces existing creative material.")
    target.parent.mkdir(parents=True, exist_ok=True)
    staging = target.with_name(f".{target.name}.importing-{os.getpid()}")
    staging.mkdir(mode=0o700)
    try:
        manifest = _read(archive, staging)
        if not (staging / marker).is_file():
            raise ArchiveError(f"{archive} holds no workspace marker ({marker}).")
        staging.chmod(0o755)
        if target.exists():
            target.rmdir()   # empty, checked above
        staging.rename(target)
    except BaseException:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    return {"workspace": str(target), "created": manifest.get("created"), **manifest["totals"]}
