# SPDX-License-Identifier: GPL-3.0-or-later
"""Resolve typed feed-forward graphs, then emit deterministic Faust."""
from dataclasses import asdict
from graphlib import CycleError, TopologicalSorter
from math import isfinite

from .mia_sound import digest
from .sound_graph import MAX_CONNECTIONS, SoundGraph
from .sound_primitives import REGISTRY

MAX_EXPANSION = 256


def registry(version=1):
    """Typed node contracts of a registry version (1, the mono preview registry, by default)."""
    if version == 2:
        from .native_graph import registry as native_registry
        return native_registry()
    if version != 1:
        raise ValueError("Registry versions are 1 and 2")
    result = {}
    for key, definition in REGISTRY.items():
        values = asdict(definition)
        values["engine_mapping"] = "Faust"
        values.pop("faust")
        values["output_domain"] = "audio" if definition.control_range is None else "control"
        result[key] = values
    return {"version": 1, "nodes": result}


def number(value):
    # Faust distinguishes integer and floating point constants. All authored values here use floats.
    return repr(float(value))


def resolve(graph):
    graph = graph if isinstance(graph, SoundGraph) else SoundGraph.model_validate(graph)
    nodes = {node.id: node for node in graph.nodes}
    if len(nodes) != len(graph.nodes):
        raise ValueError("Node IDs must be unique")
    if len(graph.connections) + len(graph.modulation) > MAX_CONNECTIONS:
        raise ValueError(f"A graph allows at most {MAX_CONNECTIONS} total connections")
    definitions = {}
    assignments = {}
    for identity, node in sorted(nodes.items()):
        definition = REGISTRY.get(node.primitive)
        if definition is None:
            raise ValueError(f"Unknown primitive {node.primitive}")
        if unknown := node.parameters.keys() - definition.parameters.keys():
            raise ValueError(f"{identity} has unknown parameters {', '.join(sorted(unknown))}")
        values = {}
        for parameter, contract in definition.parameters.items():
            value = node.parameters.get(parameter, contract.default)
            if not contract.minimum <= value <= contract.maximum:
                raise ValueError(f"{identity}.{parameter} must be {contract.minimum} to {contract.maximum} {contract.unit}")
            if contract.data_type == "integer" and value != int(value):
                raise ValueError(f"{identity}.{parameter} requires an integer")
            values[parameter] = 0.0 if value == 0 else float(value)
        assignments[identity] = values
        definitions[identity] = definition

    def output(endpoint, control=False):
        definition = definitions.get(endpoint.node)
        if definition is None or endpoint.port != "out":
            raise ValueError(f"Unknown output {endpoint.node}.{endpoint.port}")
        if control != (definition.control_range is not None):
            domain = "control" if control else "audio"
            raise ValueError(f"{endpoint.node}.{endpoint.port} must provide {domain}")
        return definition

    output(graph.output)
    input_sources = {}
    modulation = {}
    dependencies = {identity: [] for identity in definitions}
    for wire in graph.connections:
        output(wire.source)
        node, port = wire.target.node, wire.target.port
        if node not in definitions or port not in definitions[node].inputs:
            raise ValueError(f"Unknown audio input {node}.{port}")
        if (node, port) in input_sources:
            raise ValueError(f"{node}.{port} already has an input. Use a Mix node to sum signals.")
        input_sources[node, port] = wire.source.node
        dependencies[node].append(wire.source.node)
    for link in graph.modulation:
        definition = output(link.source, control=True)
        node = definitions.get(link.node)
        contract = node.parameters.get(link.parameter) if node else None
        if contract is None or not contract.modulatable:
            raise ValueError(f"{link.node}.{link.parameter} does not accept modulation")
        target = link.node, link.parameter
        if target in modulation:
            raise ValueError(f"{link.node}.{link.parameter} already has a modulation source")
        base = assignments[link.node][link.parameter]
        source_range = definition.control_range
        if nodes[link.source.node].primitive == "constant":
            value = assignments[link.source.node]["value"]
            source_range = value, value
        bounds = [base + link.offset + link.depth * value for value in source_range]
        if not all(isfinite(value) and contract.minimum <= value <= contract.maximum for value in bounds):
            raise ValueError(f"{link.node}.{link.parameter} modulation exceeds {contract.minimum} to {contract.maximum} {contract.unit}")
        modulation[target] = link
        dependencies[link.node].append(link.source.node)
    exposed_ids, exposed_targets = set(), set()
    for entry in graph.exposed:
        target = entry.node, entry.parameter
        if entry.parameter not in assignments.get(entry.node, {}):
            raise ValueError(f"Unknown exposed parameter {entry.node}.{entry.parameter}")
        if entry.id in exposed_ids or target in exposed_targets:
            raise ValueError("Exposed parameters need distinct IDs and destinations")
        exposed_ids.add(entry.id)
        exposed_targets.add(target)

    try:
        order = tuple(TopologicalSorter({k: sorted(v) for k, v in dependencies.items()}).static_order())
    except CycleError as error:
        raise ValueError("Sound graphs cannot contain feedback cycles") from error
    costs = {}
    for identity in order:
        missing = [port for port in definitions[identity].inputs if (identity, port) not in input_sources]
        if missing:
            raise ValueError(f"{identity} needs audio at {', '.join(missing)}")
        # Faust may inline shared subgraphs. Bound expansion as well as authored graph size.
        costs[identity] = 1 + sum(costs[source] for source in dependencies[identity])
        if costs[identity] > MAX_EXPANSION:
            raise ValueError(f"Expanded graph exceeds {MAX_EXPANSION} node occurrences")
    normalized = graph.model_dump()
    normalized["nodes"] = [
        {"id": identity, "primitive": nodes[identity].primitive, "parameters": values}
        for identity, values in assignments.items()
    ]
    normalized["connections"] = [wire.model_dump() for wire in sorted(
        graph.connections, key=lambda wire: (wire.target.node, wire.target.port))]
    normalized["modulation"] = [link.model_dump() for _, link in sorted(modulation.items())]
    normalized["exposed"] = [entry.model_dump() for entry in sorted(graph.exposed, key=lambda row: row.id)]
    return normalized, definitions, order, input_sources, modulation


def compile_graph(graph):
    if isinstance(graph, dict) and graph.get("schema_version") == 2 or type(graph).__name__ == "SoundGraphV2":
        from .native_graph import compile_graph as compile_native
        return compile_native(graph)
    normalized, definitions, order, inputs, modulation = resolve(graph)
    names = {identity: f"node{index}" for index, identity in enumerate(definitions)}
    nodes = {node["id"]: node for node in normalized["nodes"]}
    lines = ['import("stdfaust.lib");', 'graphTime = float(ba.time) / ma.SR;']
    for identity in order:
        definition = definitions[identity]
        args = {port: names[inputs[identity, port]] for port in definition.inputs}
        for parameter, value in nodes[identity]["parameters"].items():
            link = modulation.get((identity, parameter))
            args[parameter] = (
                f"({number(value)} + {number(link.offset)} + {number(link.depth)} * {names[link.source.node]})"
                if link else number(value)
            )
        lines.append(f"{names[identity]} = {definition.faust.format(**args)};")
    lines.append(f'process = {names[normalized["output"]["node"]]};')
    return {"graph": normalized, "revision": digest(normalized), "order": order, "source": "\n".join(lines)+"\n"}
