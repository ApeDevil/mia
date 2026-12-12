# SPDX-License-Identifier: GPL-3.0-or-later
"""Structured terminal entry points for the same operations the browser uses."""
import argparse
import json
import sys

from .lazy import numeric

numeric()   # before any of Mia's modules import numpy or soundfile (#94)


def run(argv):
    command, *args = argv
    parser = argparse.ArgumentParser(prog=f"music {command}")
    if command == "ui":
        parser.add_argument("--port", type=int, default=8765)
        from .mia_http import serve
        serve(parser.parse_args(args).port)
        return
    if command == "mia-worker":
        project, job, *performance = args
        from .mia_core import worker
        worker(project, job, *performance)
        return
    if command == "mia-proposal-preview":
        from .proposals import preview_worker
        project, proposal, alternative = args
        preview_worker(project, proposal, alternative)
        return
    if command == "audio-import":
        from pathlib import Path
        from .audio_assets import import_recording

        parser.add_argument("project")
        parser.add_argument("file",type=Path)
        parser.add_argument("rights",help="Rights JSON")
        parser.add_argument("--name")
        ns=parser.parse_args(args)
        try:
            with ns.file.open("rb") as stream:
                result=import_recording(ns.project,ns.file.name,stream,ns.file.stat().st_size,
                                        json.loads(ns.rights),ns.name)
            print(json.dumps(result,indent=2))
        except (OSError,ValueError) as error:
            parser.exit(2,f"{error}\n")
        return
    from . import mia_client
    try:
        # Daemon-first (#94): the running server answers in milliseconds instead of a new Mia process.
        raise SystemExit(mia_client.run(argv, mia_client.port_from_environment(), _instance()))
    except mia_client.Fallback:
        pass
    op, data, parser = mia_client.parse(argv)
    from .mia_core import dispatch
    from .operations import TRANSPORT
    TRANSPORT.set("cli")
    try:
        print(json.dumps(dispatch(op, data), indent=2, allow_nan=False))
    except (TypeError, ValueError, KeyError, FileNotFoundError, FileExistsError) as error:
        parser.exit(2, f"{error}\n")


def _instance():
    from .paths import instance_identity
    return instance_identity()


if __name__ == "__main__":
    # `music` starts the operation commands here directly, without the render modules tools.studio loads (#94).
    from .paths import WorkspaceError
    try:
        run(sys.argv[1:])
    except WorkspaceError as error:
        print(f"Mia: {error}", file=sys.stderr)
        sys.exit(2)
