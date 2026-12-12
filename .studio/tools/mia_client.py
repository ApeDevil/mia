# SPDX-License-Identifier: GPL-3.0-or-later
"""Daemon-first command line (#94): `music mia OP JSON` and its shorthands send the operation to the running
loopback server instead of starting Mia in a new process, when that server serves the same application and
workspace with the same source.

The server runs the same Core dispatch, under the same per-project locks and exact-revision checks, and records the
`cli` transport, so results and refusals are the ones an in-process call gives. Nothing about the trust boundary
changes: the client authenticates with the per-launch session token exactly as the browser does, over loopback
only, and says it is the command line by leaving out `Origin`, which a browser always sends.

This module is standard library only. The host launcher loads it by path (it runs on the host's Python), and inside
the container the CLI uses it before importing anything of Mia's."""
import hashlib
import json
import os
import socket
import sys
from pathlib import Path

COMMANDS = {"mia", "library", "sound", "experiment"}
SESSION_TIMEOUT = 0.35
TOOLS = Path(__file__).resolve().parent


class Fallback(Exception):
    """No suitable server: the caller runs the operation in a new process, as before."""


class Quick:
    """The parser of the plain `mia OP [JSON]` form, without loading argparse (about 7 ms of every call)."""

    def __init__(self, command):
        self.command = command

    def exit(self, status, message):
        sys.stderr.write(message)
        sys.exit(status)


def parse(argv):
    """(operation, arguments, parser) of an operation command line, exactly as `music` has always read it."""
    command, *args = argv
    if command == "mia" and 1 <= len(args) <= 2 and not any(arg.startswith("-") for arg in args):
        parser = Quick(command)
        try:
            return args[0], json.loads(args[1] if len(args) == 2 else "{}"), parser
        except ValueError as error:
            parser.exit(2, f"{error}\n")
    import argparse
    parser = argparse.ArgumentParser(prog=f"music {command}")
    if command == "mia":
        parser.add_argument("operation")
        parser.add_argument("arguments", nargs="?", default="{}")
        ns = parser.parse_args(args)
        try:
            return ns.operation, json.loads(ns.arguments), parser
        except ValueError as error:
            parser.exit(2, f"{error}\n")
    if command == "library":
        parser.add_argument("action", choices=["list", "search", "coverage"])
        parser.add_argument("query", nargs="?", default="")
        parser.add_argument("--kind", default="sound-object")
        parser.add_argument("--project", dest="project_id")
        ns = parser.parse_args(args)
        if ns.action == "coverage":
            return "coverage", {}, parser
        return "library", {"query": ns.query, "kind": ns.kind, "project_id": ns.project_id}, parser
    if command == "experiment":
        parser.add_argument("action", choices=["list", "run"])
        parser.add_argument("sound_id", nargs="?")
        parser.add_argument("--parameter", default="frequency")
        parser.add_argument("--values", type=json.loads, default=[])
        ns = parser.parse_args(args)
        if ns.action == "list":
            return "experiments", {}, parser
        return "sweep", {"sound_id": ns.sound_id, "parameter": ns.parameter, "values": ns.values}, parser
    parser.add_argument("action", choices=["inspect", "analyze", "render", "variant"])
    parser.add_argument("sound_id")
    parser.add_argument("--parameters", type=json.loads, default={})
    parser.add_argument("--name")
    parser.add_argument("--revision")
    ns = parser.parse_args(args)
    op = {"inspect": "sound", "analyze": "sound", "render": "preview", "variant": "variant"}[ns.action]
    data = {"sound_id": ns.sound_id}
    if op in {"preview", "variant"}:
        data["changes"] = ns.parameters
    if op == "variant":
        data.update(name=ns.name, revision=ns.revision)
    return op, data, parser


def code_stamp(root=TOOLS):
    """A cheap fingerprint of the Python source the server loaded (names, sizes and modification times), so the
    command line never sends work to a server that still runs older code than the files on disk."""
    digest = hashlib.sha256()
    for file in sorted(root.rglob("*.py")):
        if "__pycache__" in file.parts:
            continue
        stat = file.stat()
        digest.update(f"{file.relative_to(root)}\0{stat.st_size}\0{stat.st_mtime_ns}\n".encode())
    return digest.hexdigest()


def request(port, method, path, body=b"", headers=(), timeout=None):
    """(status, body bytes) of one HTTP/1.0 exchange with the loopback server (it closes after each answer). A small
    socket exchange instead of http.client, which costs about 20 ms to import on every command."""
    lines = [f"{method} {path} HTTP/1.0", f"Host: 127.0.0.1:{port}", f"Content-Length: {len(body)}",
             *(f"{key}: {value}" for key, value in headers)]
    with socket.create_connection(("127.0.0.1", port), timeout=timeout) as connection:
        connection.sendall(("\r\n".join(lines) + "\r\n\r\n").encode("latin-1") + body)
        chunks = []
        while True:
            chunk = connection.recv(262144)
            if not chunk:
                break
            chunks.append(chunk)
    data = b"".join(chunks)
    head, separator, content = data.partition(b"\r\n\r\n")
    status_line = head.split(b"\r\n", 1)[0].split()
    if not separator or len(status_line) < 2 or not status_line[1].isdigit():
        raise ValueError("incomplete answer from the server")
    return int(status_line[1]), content


def session(port, workspace, environment=None):
    """The running server's session when it serves `workspace` with the current source (and, given `environment`,
    a function returning the current environment digest, the current image), else Fallback."""
    try:
        status, content = request(port, "GET", "/api/session", timeout=SESSION_TIMEOUT)
        data = json.loads(content) if status == 200 else None
    except (OSError, ValueError):
        raise Fallback("no Mia server answers") from None
    if not isinstance(data, dict) or not data.get("token") or data.get("workspace") != workspace:
        raise Fallback("the server on this port serves another workspace")
    if environment is not None and (data.get("runtime") or {}).get("environment_digest") != environment():
        raise Fallback("the running server uses an older image; run mia update to use it")
    if data.get("code") != code_stamp():
        raise Fallback("the running server is older than the source; restart Mia (mia restart) to use it")
    return data


def send(port, token, operation, arguments):
    """(HTTP status, document) of one operation. The request may already have run when this raises."""
    body = json.dumps({"operation": operation, "arguments": arguments}, allow_nan=False).encode()
    status, content = request(port, "POST", "/api/operation", body, (
        ("Content-Type", "application/json"), ("X-Mia-Token", token), ("X-Mia-Transport", "cli")))
    return status, json.loads(content)


def run(argv, port, workspace, *, out=None, err=None, environment=None):
    """Run an operation command through the server. Returns the exit status, or raises Fallback when the caller
    should run it in a new process instead (no server, another workspace, older source or image, MIA_DAEMON=0)."""
    out, err = out or sys.stdout, err or sys.stderr
    if os.environ.get("MIA_DAEMON", "1") == "0" or not port:
        raise Fallback("disabled")
    operation, arguments, parser = parse(argv)
    if len(json.dumps(arguments)) > 60000:
        raise Fallback("arguments larger than one server request")
    token = session(port, workspace, environment)["token"]
    try:
        status, document = send(port, token, operation, arguments)
    except (OSError, ValueError) as error:
        err.write(f"Mia: the server stopped answering ({error}). The operation may have run: check its state "
                  "before you repeat it.\n")
        return 1
    if status == 200:
        out.write(json.dumps(document["result"], indent=2, allow_nan=False) + "\n")
        return 0
    if status == 403:
        raise Fallback("the server refused the session")
    message = document.get("error", "Operation failed") if isinstance(document, dict) else "Operation failed"
    if status >= 500 and not (isinstance(document, dict) and document.get("refusal")):
        err.write(f"Mia: {message} (mia logs)\n")
        return 1
    err.write(f"{message}\n")
    return 2


ENVIRONMENT_INPUTS = ("pyproject.toml", "uv.lock", "environment/upstream-lock.json", "environment/build-sfizz.sh",
                      "tools/fetch_locked.py", ".containerignore", "environment/test-oracles/requirements.txt")


def environment_digest(studio, cache):
    """The environment digest (container/environment-digest), recomputed only when one of its input files changed
    name, size or time: the script costs about 45 ms and the command line compares it on every call. `cache` is a
    JSON file in machine-local launcher state."""
    names = list(ENVIRONMENT_INPUTS)
    for folder in ("environment/optional-vocals", "container", "engine"):
        for parent, folders, files in os.walk(studio / folder):
            if Path(parent) == studio / "engine":
                folders[:] = [name for name in folders if name != "target"]    # build output, not an input
            names += [str((Path(parent) / name).relative_to(studio)) for name in files]
    stamp = hashlib.sha256()
    for name in sorted(names):
        try:
            info = (studio / name).stat()
            stamp.update(f"{name}\0{info.st_size}\0{info.st_mtime_ns}\n".encode())
        except OSError:
            stamp.update(f"{name}\0missing\n".encode())
    stamp = stamp.hexdigest()
    try:
        recorded = json.loads(cache.read_text())
        if recorded.get("stamp") == stamp and isinstance(recorded.get("digest"), str):
            return recorded["digest"]
    except (OSError, ValueError, AttributeError):
        pass
    import subprocess
    digest = subprocess.run(["sh", str(studio / "container/environment-digest")], capture_output=True, text=True,
                            check=True).stdout.strip()
    try:
        cache.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        staged = cache.with_name(f".{cache.name}.{os.getpid()}")
        staged.write_text(json.dumps({"stamp": stamp, "digest": digest}))
        staged.replace(cache)
    except OSError:
        pass
    return digest


def host(argv):
    """`./music` on the host (#94): the daemon path without loading the launcher, which costs about 30 ms of every
    call. Exits with the operation's status; hands everything else to the launcher, unchanged."""
    launcher = TOOLS / "launcher.py"
    try:
        import paths    # tools/paths.py: this file runs as a script, so its folder is on the import path
        if paths.WORKSPACE is None:
            raise Fallback("no workspace")
        port = int(os.environ.get("MIA_PORT") or paths.read_settings(paths.SETTINGS).get("MIA_PORT") or 8765)
        digest = lambda: environment_digest(paths.STUDIO, paths.CACHE / "mia/launcher/environment-digest.json")
        status = run(argv, port, paths.instance_identity(), environment=digest)
    except Fallback as reason:
        if "restart" in str(reason) or "update" in str(reason):
            sys.stderr.write(f"Mia: {reason}. Running this command in a new process.\n")
        sys.stderr.flush()
        os.environ["MIA_DAEMON"] = "0"      # the launcher need not ask the server again
        os.execv(sys.executable, [sys.executable, str(launcher), "music", *argv])
    except Exception:   # anything unexpected: the launcher reports it the usual way
        os.execv(sys.executable, [sys.executable, str(launcher), "music", *argv])
    sys.stdout.flush()
    sys.exit(status)


def port_from_environment():
    try:
        return int(os.environ.get("MIA_PORT", ""))
    except ValueError:
        return None


if __name__ == "__main__":
    host(sys.argv[1:])
