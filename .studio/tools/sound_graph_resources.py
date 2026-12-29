# SPDX-License-Identifier: GPL-3.0-or-later
"""Reusable, pinned graph material, presets, and retained project experiments."""
from copy import deepcopy
import json
import math
import os
from pathlib import Path
import shutil
import tempfile
from typing import Literal

from pydantic import Field

from . import paths
from .mia_sound import atomic_json, digest
from .model import Strict
from .sound_graph import Identifier, Number
from .sound_graph_compile import compile_graph
from .sound_primitives import REGISTRY
from .sound_graph_render import HASH, audio_file, checksum, render_graph
from .sound_graph_store import graph_artifact, graph_inspect


class GraphSound(Strict):
    schema_version: Literal[1] = 1
    id: Identifier
    name: str = Field(min_length=1, max_length=80)
    graph_id: Identifier
    graph_revision: str = Field(pattern=r"^[a-f0-9]{64}$")
    morphology: Literal["impulse", "attack-decay", "sustained", "pulsating", "swelling", "evolving"]
    purpose: str = Field(min_length=1, max_length=300)
    tags: list[str] = Field(default_factory=list, max_length=12)
    assignments: dict[Identifier, Number] = Field(default_factory=dict, max_length=24)
    origin: Literal["original-procedural"] = "original-procedural"
    rights: Literal["original-workspace-use"] = "original-workspace-use"


class GraphPreset(Strict):
    schema_version: Literal[1] = 1
    id: Identifier
    name: str = Field(min_length=1, max_length=80)
    graph_id: Identifier
    graph_revision: str = Field(pattern=r"^[a-f0-9]{64}$")
    assignments: dict[Identifier, Number] = Field(min_length=1, max_length=24)


def editable_project(project_id):
    owner = json.loads(paths.locate(project_id).read_text())["id"]
    if owner in {"MP-001", "MP-002"}:
        raise ValueError("This reference project is protected. Choose a separate project.")
    return owner


def pinned_graph(project_id, graph_id, revision):
    if not isinstance(revision, str) or not HASH.fullmatch(revision):
        raise ValueError("Specify an exact graph revision")
    if project_id is not None:
        return graph_inspect(project_id, graph_id, revision)["graph"]
    graph = json.loads(paths.resolve(f"shared:Synthesis/Graphs/{graph_id}/{revision}.json").read_text())
    compiled = compile_graph(graph)
    if compiled["revision"] != revision:
        raise ValueError("Shared graph revision checksum mismatch")
    return compiled["graph"]


def assign(graph, assignments):
    revision = deepcopy(graph)
    targets = {entry["id"]: (entry["node"], entry["parameter"]) for entry in revision["exposed"]}
    nodes = {node["id"]: node for node in revision["nodes"]}
    for key, value in assignments.items():
        if key not in targets:
            raise ValueError(f"{key} is not an exposed graph parameter")
        node, parameter = targets[key]
        nodes[node]["parameters"][parameter] = value
    return revision


def graph_sound_save(project_id, sound):
    owner = editable_project(project_id)
    resource = GraphSound.model_validate(sound)
    graph = pinned_graph(owner, resource.graph_id, resource.graph_revision)
    take = render_graph(assign(graph, resource.assignments))
    if take["state"]!="audio":
        raise ValueError("Choose a Sound Object definition with audible output")
    file = paths.resolve(f"project:Assets/SoundObjects/{resource.id}.json", owner)
    summary = {k:v for k,v in take["profile"].items() if k not in {"waveform","spectrum","spectrogram_db"}}
    atomic_json(file, {"definition": resource.model_dump(), "measurement": {
        "profile": summary, "dsp_sha256": take["dsp_sha256"], "pcm_sha256": take["pcm_sha256"],
        "analysis_method": take["analysis_method"], "revision": take["revision"],
    }})
    return resource.model_dump()


def graph_preset_save(project_id, preset):
    owner = editable_project(project_id)
    definition = GraphPreset.model_validate(preset)
    graph = pinned_graph(owner, definition.graph_id, definition.graph_revision)
    compile_graph(assign(graph, definition.assignments))
    path = paths.resolve(f"project:Assets/SoundPresets/{definition.id}.json", owner)
    atomic_json(path, definition.model_dump())
    return definition.model_dump()


def graph_preset_list(project_id, graph_id, revision):
    pinned_graph(project_id, graph_id, revision)
    directory = paths.resolve("project:Assets/SoundPresets", project_id)
    values = [GraphPreset.model_validate_json(graph_artifact(directory, file.name).read_text())
              for file in sorted(directory.glob("*.json"))]
    return [value.model_dump() for value in values if (value.graph_id, value.graph_revision) == (graph_id, revision)]


def graph_sounds(project_id=None):
    if project_id is None:
        path = paths.resolve("shared:Sounds/graph-reference.json")
        records = json.loads(path.read_text()) if path.is_file() else []
    else:
        directory = paths.resolve("project:Assets/SoundObjects", project_id)
        records = [json.loads(graph_artifact(directory, file.name).read_text()) for file in sorted(directory.glob("*.json"))]
    items = {}
    for record in records:
        resource = GraphSound.model_validate(record.get("definition", record))
        if resource.id in items:
            raise ValueError(f"Duplicate graph Sound Object {resource.id}")
        items[resource.id] = resource
    return items


def resource_entity(resource, project_id, take=None):
    value = resource.model_dump()
    value.update(
        id=resource.id if project_id is None else f"{project_id}:{resource.id}",
        resource_id=resource.id, project_id=project_id, owner=project_id or "Shared",
        entity_type="sound-object", primitive="graph", engine="Faust",
        revision=digest(resource.model_dump()), preview=take,
    )
    return value


def catalog_graph_sounds(project_id=None, measure=False):
    shared = paths.resolve("shared:Sounds/graph-measurements.json")
    evidence = json.loads(shared.read_text()) if measure and shared.exists() else {}
    entries = [resource_entity(resource, None, evidence.get(resource.id))
               for resource in graph_sounds().values()]
    if project_id is not None and project_id in paths.discover():
        for resource in graph_sounds(project_id).values():
            path = paths.resolve(f"project:Assets/SoundObjects/{resource.id}.json", project_id)
            measurement = json.loads(path.read_text()).get("measurement") if measure else None
            entries.append(resource_entity(resource, project_id, measurement))
    return entries


def graph_sound_inspect(sound_id, project_id=None, assignments=None, graph_revision=None):
    resource = graph_sounds(project_id).get(sound_id)
    if resource is None:
        raise ValueError(f"Unknown graph Sound Object {sound_id}")
    graph = pinned_graph(project_id, resource.graph_id, resource.graph_revision)
    if graph_revision is not None and graph_revision != resource.graph_revision:
        proposed = pinned_graph(project_id, resource.graph_id, graph_revision)
        before = {item["id"]: (item["node"],item["parameter"]) for item in graph["exposed"]}
        after = {item["id"]: (item["node"],item["parameter"]) for item in proposed["exposed"]}
        before_nodes = {node["id"]:node["primitive"] for node in graph["nodes"]}
        after_nodes = {node["id"]:node["primitive"] for node in proposed["nodes"]}
        for key in resource.assignments:
            if key not in before or before[key] != after.get(key) or before_nodes[before[key][0]] != after_nodes[before[key][0]]:
                raise ValueError(f"The newer graph revision changes the meaning of exposed assignment {key}")
        graph = proposed
    adjusted = assign(graph, {**resource.assignments, **(assignments or {})})
    take = render_graph(adjusted)
    nodes = {node["id"]: node for node in adjusted["nodes"]}
    schema, values = {}, {}
    for entry in graph["exposed"]:
        target = nodes[entry["node"]]
        contract = REGISTRY[target["primitive"]].parameters[entry["parameter"]]
        schema[entry["id"]] = {
            "label": entry["label"], "description": contract.description,
            "unit": contract.unit, "min": contract.minimum, "max": contract.maximum,
            "type": contract.data_type, "scale": contract.mapping,
        }
        values[entry["id"]] = target["parameters"][entry["parameter"]]
    result = resource_entity(resource, project_id, {**take, "parameters": values})
    result["parameter_schema"] = schema
    result["applied_graph_revision"] = graph_revision or resource.graph_revision
    return result


def graph_sound_preview(project_id, sound_id, assignments=None, graph_revision=None, shape=None):
    from .sound_shape import shaped_preview
    return shaped_preview(graph_sound_inspect(sound_id, project_id, assignments, graph_revision)["preview"], shape)


def graph_sweep(project_id, graph_id, revision, parameter, start, end, count, scale="linear"):
    owner = editable_project(project_id)
    graph = pinned_graph(owner, graph_id, revision)
    if type(count) is not int or not 2 <= count <= 6 or graph["duration"] * count > 18:
        raise ValueError("Use two to six points and at most 18 seconds of total preview audio")
    if type(start) not in (int,float) or type(end) not in (int,float) or not all(
        math.isfinite(value) for value in (start, end)
    ) or not start < end:
        raise ValueError("Sweep endpoints must be finite and increasing")
    if scale not in {"linear","log"} or (scale=="log" and start <= 0):
        raise ValueError("A logarithmic sweep requires positive endpoints")
    if scale=="log":
        lo, hi = math.log(start), math.log(end)
        values = [start, *(math.exp(lo + (hi-lo)*i/(count-1)) for i in range(1,count-1)), end]
    else:
        values = [start + (end-start)*i/(count-1) for i in range(count)]
    compiled = [compile_graph(assign(graph, {parameter: value})) for value in values]
    key = digest([owner,graph_id,revision,parameter,values,scale])
    folder = paths.resolve(f"project:Experiments/SoundGraphs/{key}", owner)
    record = graph_artifact(folder, "experiment.json")
    def read_retained():
        prior = json.loads(record.read_text())
        for index in range(len(prior["variants"])):
            experiment_audio(owner, key, index)
        return prior

    if record.is_file():
        return read_retained()
    folder.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=folder.parent) as temp:
        staging = Path(temp)
        rows = []
        for index, (value, design) in enumerate(zip(values, compiled)):
            take = render_graph(design["graph"])
            wav = staging / f"{index}.wav"
            shutil.copyfile(audio_file(take["key"]), wav)
            if checksum(wav.read_bytes()) != take["sha256"]:
                raise ValueError("Preview changed while retaining sweep output")
            rows.append({"assignment": {parameter: value}, "preview": take,
                         "audio": {"project": owner, "graph_experiment": key, "index": index}})
        result = {"id": key, "graph_id": graph_id, "revision": revision,
                  "parameter": parameter, "scale": scale, "source": graph, "variants": rows}
        atomic_json(staging / "experiment.json", result)
        try:
            os.rename(staging, folder)
        except OSError:
            if not record.is_file():
                raise
            return read_retained()
    return result


def experiment_audio(project_id, key, index):
    if not HASH.fullmatch(key) or type(index) is not int or not 0 <= index < 6:
        raise ValueError("Unknown graph experiment")
    folder = paths.resolve(f"project:Experiments/SoundGraphs/{key}", project_id)
    evidence = json.loads(graph_artifact(folder, "experiment.json").read_text())
    if index >= len(evidence["variants"]):
        raise ValueError("Unknown graph experiment sample")
    wav = graph_artifact(folder, f"{index}.wav")
    if checksum(wav.read_bytes()) != evidence["variants"][index]["preview"]["sha256"]:
        raise ValueError("Retained graph experiment checksum mismatch")
    return wav
