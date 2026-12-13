# SPDX-License-Identifier: GPL-3.0-or-later
"""Local clients of the service front's Unix socket (#114, docs/architecture/service-front.md).

Each client has a name, scopes (`read`, `edit`, `render`) and its own token. The registry
(`front-clients.json` in machine state, mode 0600) keeps only the SHA-256 of each token: the token is shown once,
when the client is added. The front reads the registry again whenever it changes, so adding or removing a client
needs no restart. Standard library only: the host launcher loads this module by path."""
import hashlib
import json
import os
import re
import secrets
import time
from pathlib import Path

SCOPES = ("read", "edit", "render")
NAME = re.compile(r"[a-z0-9][a-z0-9._-]{0,47}")
FILE = "front-clients.json"


def registry_path(state=None):
    if state is None:
        from .paths import STATE as state
    return Path(state) / FILE


def load(path):
    try:
        document = json.loads(Path(path).read_text())
    except FileNotFoundError:
        return []
    clients = document.get("clients") if isinstance(document, dict) else None
    if not isinstance(clients, list):
        raise ValueError(f"{path} is not a Mia client registry")
    return clients


def _write(path, clients):
    path = Path(path)
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    staged = path.with_name(f".{path.name}.{os.getpid()}")
    descriptor = os.open(staged, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(descriptor, "w") as stream:
        json.dump({"schema": 1, "clients": clients}, stream, indent=1, sort_keys=True)
        stream.write("\n")
    os.replace(staged, path)


def add(path, name, scopes):
    """Adds a client and returns its token (shown once; only its digest is kept)."""
    if not isinstance(name, str) or not NAME.fullmatch(name):
        raise ValueError("Name the client with lowercase letters, digits, '.', '_' or '-' (at most 48)")
    scopes = sorted(set(scopes), key=SCOPES.index) if all(scope in SCOPES for scope in scopes) else None
    if not scopes:
        raise ValueError(f"Give one or more scopes of {', '.join(SCOPES)}")
    clients = load(path)
    if any(client.get("name") == name for client in clients):
        raise ValueError(f"A client named {name} exists; remove it first to issue a new token")
    token = secrets.token_urlsafe(32)
    clients.append({"name": name, "scopes": scopes, "token_sha256": hashlib.sha256(token.encode()).hexdigest(),
                    "created": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())})
    _write(path, clients)
    return token


def remove(path, name):
    clients = load(path)
    kept = [client for client in clients if client.get("name") != name]
    if len(kept) == len(clients):
        raise ValueError(f"No client named {name}")
    _write(path, kept)


def describe(path):
    return [{"name": c.get("name"), "scopes": c.get("scopes"), "created": c.get("created")} for c in load(path)]


def command(state, args, socket_path):
    """`mia client add NAME SCOPE[,SCOPE]` | `mia client remove NAME` | `mia client list`. Returns the exit status."""
    path = registry_path(state)
    try:
        if args[:1] == ["add"] and len(args) == 3:
            token = add(path, args[1], [scope.strip() for scope in args[2].split(",") if scope.strip()])
            print(f"Added client {args[1]} ({args[2]}). Its token, shown only now:\n{token}\n"
                  f"Send it as 'Authorization: Bearer TOKEN' to {socket_path or 'the Mia socket'}.")
        elif args[:1] == ["remove"] and len(args) == 2:
            remove(path, args[1])
            print(f"Removed client {args[1]}; its token no longer works.")
        elif args == ["list"]:
            clients = describe(path)
            for client in clients:
                print(f"{client['name']}\t{','.join(client['scopes'] or [])}\t{client['created']}")
            if not clients:
                print("No clients. Add one with: mia client add NAME read[,edit,render]")
        else:
            print("Usage: mia client add NAME SCOPES | mia client remove NAME | mia client list\n"
                  f"Scopes: {', '.join(SCOPES)}")
            return 2
    except ValueError as error:
        print(f"Mia: {error}")
        return 2
    return 0
