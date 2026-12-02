# SPDX-License-Identifier: GPL-3.0-or-later
"""Project-owned acoustic revisions with a compare-and-swap head."""
import fcntl
import json
import re

from . import paths
from .mia_sound import atomic_json, digest
from .sound_graph_compile import compile_graph
from .sound_graph_render import HASH


def graph_folder(project_id, graph_id):
    if not re.fullmatch(r"[a-z][a-z0-9-]{0,47}", graph_id):
        raise ValueError("Use a lowercase graph ID with letters, digits or hyphens")
    return paths.resolve(f"project:Assets/SoundGraphs/{graph_id}", project_id)


def graph_artifact(folder, relative):
    file = (folder / relative).resolve()
    if not file.is_relative_to(folder):
        raise ValueError("Graph artifact escapes its owner directory")
    return file


def get_revision(folder, revision):
    if not HASH.fullmatch(revision):
        raise ValueError("Invalid graph revision")
    payload = json.loads(graph_artifact(folder, f"revisions/{revision}.json").read_text())
    if digest(payload) != revision:
        raise ValueError("Graph revision checksum mismatch")
    return payload


def graph_inspect(project_id, graph_id, revision=None):
    folder = graph_folder(project_id, graph_id)
    head = json.loads(graph_artifact(folder, "head.json").read_text())
    selected = head["revision"] if revision is None else revision
    return {**head, "head_revision": head["revision"], "revision": selected,
            "graph": get_revision(folder, selected)}


def graph_list(project_id):
    directory = paths.resolve("project:Assets/SoundGraphs", project_id)
    return [json.loads(graph_artifact(graph_folder(project_id, row.parent.name), "head.json").read_text())
            for row in sorted(directory.glob("*/head.json"))]


def _save(project_id, graph_id, name, compiled, edit_token, origin=None):
    spec = paths.locate(project_id)
    owner = json.loads(spec.read_text())["id"]
    if owner in {"MP-001", "MP-002"}:
        raise ValueError("This reference project is protected. Choose a separate project.")
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 80:
        raise ValueError("Enter a graph name between 1 and 80 characters")
    folder = graph_folder(owner, graph_id)
    folder.mkdir(parents=True, exist_ok=True)
    head_file = graph_artifact(folder, "head.json")
    with graph_artifact(folder, ".edit.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        prior = json.loads(head_file.read_text()) if head_file.is_file() else {}
        if prior.get("edit_token") != edit_token:
            raise ValueError("Graph changed. Reload its current revision before saving.")
        revision = compiled["revision"]
        sequence = prior.get("sequence", 0) + 1
        history = prior.get("history", [])
        if not history or revision != history[-1]:
            history = [*history[-63:], revision]
        head = {
            "id": graph_id, "project_id": owner, "name": name.strip(), "revision": revision,
            "sequence": sequence, "edit_token": digest([owner, graph_id, sequence, revision]),
            "history": history, "origin": prior.get("origin", origin),
        }
        snapshot = graph_artifact(folder, f"revisions/{revision}.json")
        if snapshot.exists():
            get_revision(folder, revision)
        else:
            atomic_json(snapshot, compiled["graph"])
        atomic_json(head_file, head, replace=True)
    return {**head, "head_revision": revision, "graph": compiled["graph"]}


def graph_save(project_id, graph_id, name, graph, edit_token=None):
    return _save(project_id, graph_id, name, compile_graph(graph), edit_token)


def graph_fork(project_id, graph_id, revision, new_id, name):
    if not isinstance(revision, str) or not HASH.fullmatch(revision):
        raise ValueError("An exact graph revision is required to fork")
    origin = graph_inspect(project_id, graph_id, revision)
    reference = {"project_id": origin["project_id"], "graph_id": graph_id, "revision": revision}
    return _save(project_id, new_id, name, compile_graph(origin["graph"]), None, reference)
