# SPDX-License-Identifier: GPL-3.0-or-later
"""Structured terminal entry points for the same operations the browser uses."""
import argparse
import json

from .mia_core import dispatch, worker


def run(argv):
    command, *args = argv
    parser = argparse.ArgumentParser(prog=f"music {command}")
    if command == "ui":
        parser.add_argument("--port", type=int, default=8765)
        from .mia_http import serve
        serve(parser.parse_args(args).port)
        return
    if command == "mia-worker":
        project, job = args
        worker(project, job)
        return
    if command == "mia":
        parser.add_argument("operation")
        parser.add_argument("arguments", nargs="?", default="{}")
        ns = parser.parse_args(args)
        op, data = ns.operation, json.loads(ns.arguments)
    elif command == "library":
        parser.add_argument("action", choices=["list", "search", "coverage"])
        parser.add_argument("query", nargs="?", default="")
        parser.add_argument("--kind", default="sound-object")
        ns = parser.parse_args(args)
        op, data = ("coverage", {}) if ns.action == "coverage" else ("library", {"query": ns.query, "kind": ns.kind})
    elif command == "experiment":
        parser.add_argument("action", choices=["list", "run"])
        parser.add_argument("sound_id", nargs="?")
        parser.add_argument("--parameter", default="frequency")
        parser.add_argument("--values", type=json.loads, default=[])
        ns = parser.parse_args(args)
        op, data = ("experiments", {}) if ns.action == "list" else (
            "sweep", {"sound_id": ns.sound_id, "parameter": ns.parameter, "values": ns.values})
    else:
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
    try:
        print(json.dumps(dispatch(op, data), indent=2, allow_nan=False))
    except (TypeError, ValueError, KeyError, FileNotFoundError, FileExistsError) as error:
        parser.exit(2, f"{error}\n")
