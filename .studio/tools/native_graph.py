# SPDX-License-Identifier: GPL-3.0-or-later
"""Resolve and compile version-2 Sound Graphs: typed domains, voice and global scope, stereo, multi-source modulation.

A playable graph compiles to two Faust programs that Mia runs offline:

* the voice program: one copy of every per-voice node for each voice slot, fed by Mia's sample-accurate note
  signals (gate and velocity, pitch in Hz, expression) and returning each slot's voice output separately;
* the global program: everything after the Voice mix, fed by the summed voices.

Global nodes that per-voice nodes read (an LFO, for example) are deterministic functions of the render clock, so
each program computes the same values. Mia, not Faust, sums the voice outputs, in slot order and in float64.
"""
from dataclasses import dataclass
from graphlib import CycleError, TopologicalSorter
from math import isfinite

from .mia_sound import digest
from .native_primitives import HELPERS, NATIVE, VERSION
from .sound_graph import MAX_CONNECTIONS, SoundGraphV2

MAX_EXPANSION = 256
COMPILER = "mia-native-graph-v1"


def number(value):
    return repr(float(value))


@dataclass
class Resolved:
    graph: dict                   # canonical value (the revision is its digest)
    nodes: dict                   # id -> normalized node
    definitions: dict             # id -> NativePrimitive
    order: tuple
    inputs: dict                  # (node, port) -> source node
    modulation: dict              # (node, parameter) -> [links]
    scope: dict                   # id -> "voice" | "global" | "post"
    domain: dict                  # id -> output domain
    boundary: str | None
    playable: bool
    uses: frozenset               # "pitch", "expression", "beat"

    @property
    def revision(self):
        return digest(self.graph)

    @property
    def channels(self):
        return self.graph["channels"]

    def boundary_channels(self):
        return 2 if self.domain[self.boundary or self.graph["output"]["node"]] == "stereo" else 1

    def release(self):
        """Seconds and beats a voice may sound after note-off, and seconds after note-on of triggered envelopes."""
        seconds = beats = trigger = 0.0
        for identity, definition in self.definitions.items():
            values = self.nodes[identity]["parameters"]
            if definition.release and "beat" in definition.uses:
                beats = max(beats, values[definition.release])
            elif definition.release:
                seconds = max(seconds, values[definition.release])
            if definition.trigger:
                trigger = max(trigger, sum(values[name] for name in definition.trigger))
        return {"seconds": seconds, "beats": beats, "trigger_seconds": trigger,
                "gated": any(d.release or d.trigger for d in self.definitions.values())}

    def pitch_factors(self):
        """Every node whose frequency is the note pitch times a factor: [(node, kind, low factor, high factor)]."""
        rows = []
        for identity, definition in self.definitions.items():
            if not definition.pitch_range:
                continue
            values = self.nodes[identity]["parameters"]
            low, high = parameter_range(self, identity, "detune" if definition.pitch_range == "oscillator" else "octaves")
            if definition.pitch_range == "oscillator":
                factor = lambda v: values["ratio"] * 2 ** (v / 1200)
                limits = (20.0, 8000.0)
            else:
                factor = lambda v: values["ratio"] * 2 ** v
                limits = (20.0, 18000.0)
            rows.append({"node": identity, "kind": definition.pitch_range, "factor": [factor(low), factor(high)],
                         "limits_hz": list(limits)})
        return rows


def parameter_range(resolved, node, parameter):
    """Lowest and highest value a parameter takes with its modulation (evaluated at the source extremes)."""
    base = resolved.nodes[node]["parameters"][parameter]
    low = high = base
    for link in resolved.modulation.get((node, parameter), []):
        lo, hi = source_range(resolved, link["source"]["node"])
        values = [link["offset"] + link["depth"] * lo, link["offset"] + link["depth"] * hi]
        low, high = low + min(values), high + max(values)
    return low, high


def source_range(resolved, node):
    definition = resolved.definitions[node]
    if resolved.nodes[node]["primitive"] == "constant":
        value = resolved.nodes[node]["parameters"]["value"]
        return value, value
    return definition.control_range


def registry():
    nodes = {}
    for key, definition in NATIVE.items():
        nodes[key] = {
            "label": definition.label, "category": definition.category, "description": definition.description,
            "engine_mapping": "Faust", "output_domain": definition.output,
            "inputs": [{"port": port, "domain": domain} for port, domain in definition.inputs],
            "parameters": {name: vars(contract) for name, contract in definition.parameters.items()},
            "control_range": definition.control_range,
            "scope": definition.scope if definition.scope != "derived" else ("voice" if definition.uses and
                                                                              "onset" in definition.uses else "derived"),
            "uses": list(definition.uses),
        }
    return {"version": VERSION, "nodes": nodes, "domains": ["audio", "stereo", "control", "frequency", "gate"]}


def resolve(graph):
    graph = graph if isinstance(graph, SoundGraphV2) else SoundGraphV2.model_validate(graph)
    nodes = {node.id: node for node in graph.nodes}
    if len(nodes) != len(graph.nodes):
        raise ValueError("Node IDs must be unique")
    if len(graph.connections) + len(graph.modulation) > MAX_CONNECTIONS:
        raise ValueError(f"A graph allows at most {MAX_CONNECTIONS} total connections")
    definitions, assignments = {}, {}
    for identity, node in sorted(nodes.items()):
        definition = NATIVE.get(node.primitive)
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

    domain = {identity: definition.output for identity, definition in definitions.items()}

    def source(endpoint):
        if endpoint.node not in definitions or endpoint.port != "out":
            raise ValueError(f"Unknown output {endpoint.node}.{endpoint.port}")
        return endpoint.node

    inputs, dependencies = {}, {identity: [] for identity in definitions}
    for wire in graph.connections:
        origin = source(wire.source)
        node, port = wire.target.node, wire.target.port
        ports = dict(definitions[node].inputs) if node in definitions else {}
        if port not in ports:
            raise ValueError(f"Unknown input {node}.{port}")
        if ports[port] != domain[origin]:
            raise ValueError(f"{node}.{port} accepts {ports[port]} but {origin} provides {domain[origin]}. "
                             "Signals of different domains need an explicit conversion node.")
        if (node, port) in inputs:
            raise ValueError(f"{node}.{port} already has an input. Use a mix node to sum signals.")
        inputs[node, port] = origin
        dependencies[node].append(origin)
    modulation = {}
    for link in graph.modulation:
        origin = source(link.source)
        if domain[origin] != "control":
            raise ValueError(f"{origin} provides {domain[origin]}; modulation needs a control signal")
        contract = definitions[link.node].parameters.get(link.parameter) if link.node in definitions else None
        if contract is None or not contract.modulatable:
            raise ValueError(f"{link.node}.{link.parameter} does not accept modulation")
        modulation.setdefault((link.node, link.parameter), []).append(link.model_dump())
        dependencies[link.node].append(origin)
    for links in modulation.values():
        links.sort(key=lambda row: (row["source"]["node"], row["depth"], row["offset"]))
        if len({row["source"]["node"] for row in links}) != len(links):
            raise ValueError(f"{links[0]['node']}.{links[0]['parameter']} has two links from one source")

    try:
        order = tuple(TopologicalSorter({k: sorted(v) for k, v in dependencies.items()}).static_order())
    except CycleError as error:
        raise ValueError("Sound graphs cannot contain feedback cycles") from error

    boundaries = [identity for identity, definition in definitions.items() if definition.scope == "boundary"]
    if len(boundaries) > 1:
        raise ValueError("A graph has at most one Voice mix")
    scope, costs = {}, {}
    for identity in order:
        definition = definitions[identity]
        missing = [port for port, _ in definition.inputs if (identity, port) not in inputs]
        if missing:
            raise ValueError(f"{identity} needs a signal at {', '.join(missing)}")
        sources = dependencies[identity]
        kinds = {scope[s] for s in sources}
        if definition.scope == "boundary":
            if kinds - {"voice", "global"} or "voice" not in kinds:
                raise ValueError(f"{identity} sums voices: its input must be a per-voice signal")
            scope[identity] = "post"
        elif definition.scope == "voice" or "onset" in definition.uses:
            if "post" in kinds:
                raise ValueError(f"{identity} is per voice and cannot read processing after the Voice mix")
            scope[identity] = "voice"
        elif "post" in kinds:
            if "voice" in kinds:
                raise ValueError(f"{identity} mixes per-voice and summed signals. Route voices through the Voice mix.")
            scope[identity] = "post"
        else:
            scope[identity] = "voice" if "voice" in kinds else "global"
        costs[identity] = 1 + sum(costs[s] for s in sources)
        if costs[identity] > MAX_EXPANSION:
            raise ValueError(f"Expanded graph exceeds {MAX_EXPANSION} node occurrences")

    output = source(graph.output)
    expected = "stereo" if graph.channels == 2 else "audio"
    if domain[output] != expected:
        raise ValueError(f"A {graph.channels}-channel graph needs {expected} at its output, not {domain[output]}")
    playable = any(scope[i] == "voice" for i in definitions)
    if boundaries and scope[output] != "post":
        raise ValueError("The output must follow the Voice mix")
    if playable and scope[output] == "global":
        raise ValueError("The output does not depend on the voices")

    # Static range validation of every modulated destination (sum of all links at their source extremes).
    resolved = Resolved({}, {i: {"id": i, "primitive": nodes[i].primitive, "parameters": assignments[i]} for i in definitions},
                        definitions, order, inputs, modulation, scope, domain, boundaries[0] if boundaries else None,
                        playable, frozenset())
    for (node, parameter), links in modulation.items():
        contract = definitions[node].parameters[parameter]
        low, high = parameter_range(resolved, node, parameter)
        if not (isfinite(low) and isfinite(high) and contract.minimum <= low and high <= contract.maximum):
            raise ValueError(f"{node}.{parameter} modulation reaches {low:g}..{high:g}, outside {contract.minimum} to "
                             f"{contract.maximum} {contract.unit}. Mia does not clamp it.")
    exposed_ids, exposed_targets = set(), set()
    for entry in graph.exposed:
        target = entry.node, entry.parameter
        if entry.parameter not in assignments.get(entry.node, {}):
            raise ValueError(f"Unknown exposed parameter {entry.node}.{entry.parameter}")
        if entry.id in exposed_ids or target in exposed_targets:
            raise ValueError("Exposed parameters need distinct IDs and destinations")
        exposed_ids.add(entry.id)
        exposed_targets.add(target)

    uses = set()
    for identity, definition in definitions.items():
        uses.update(u for u in definition.uses if u == "beat")
        if nodes[identity].primitive == "note-pitch":
            uses.add("pitch")
        if nodes[identity].primitive == "note-expression":
            uses.add("expression")
    if not playable and uses & {"pitch", "expression"}:
        raise ValueError("Musical inputs must reach the output")
    normalized = graph.model_dump()
    normalized["nodes"] = list(resolved.nodes.values())
    normalized["connections"] = [wire.model_dump() for wire in sorted(
        graph.connections, key=lambda wire: (wire.target.node, wire.target.port))]
    normalized["modulation"] = [link for key in sorted(modulation) for link in modulation[key]]
    normalized["exposed"] = [entry.model_dump() for entry in sorted(graph.exposed, key=lambda row: row.id)]
    resolved.graph, resolved.uses = normalized, frozenset(uses)
    return resolved


# ---- Faust emission ------------------------------------------------------------------------------------------------

def _names(resolved):
    return {identity: f"node{index}" for index, identity in enumerate(resolved.definitions)}


def _refs(resolved, names, identity):
    name = names[identity]
    return (f"{name}_l", f"{name}_r") if resolved.domain[identity] == "stereo" else (name,)


def _definition(resolved, names, identity, bound=None):
    """Faust definition lines of one node. `bound` replaces a Voice mix by the summed input signal(s)."""
    definition = resolved.definitions[identity]
    refs = _refs(resolved, names, identity)
    if bound is not None:
        return [f"{ref} = {value};" for ref, value in zip(refs, bound)]
    # Stateful per-voice processors reset at their voice's onset; shared processors never reset.
    args = {"onset": "onsetIn", "reset": "onsetIn" if resolved.scope.get(identity) == "voice" else "0.0"}
    for port, port_domain in definition.inputs:
        origin = resolved.inputs[identity, port]
        if port_domain == "stereo":
            args[f"{port}_l"], args[f"{port}_r"] = _refs(resolved, names, origin)
        else:
            args[port] = names[origin]
    for parameter, value in resolved.nodes[identity]["parameters"].items():
        links = resolved.modulation.get((identity, parameter), [])
        terms = [number(value)] + [f"{number(link['offset'])} + {number(link['depth'])} * {names[link['source']['node']]}"
                                   for link in links]
        args[parameter] = f"({' + '.join(terms)})" if links else number(value)
    templates = definition.faust if isinstance(definition.faust, tuple) else (definition.faust,)
    return [f"{ref} = {template.format(**args)};" for ref, template in zip(refs, templates)]


def _header():
    return ['import("stdfaust.lib");', 'graphTime = float(ba.time) / ma.SR;', HELPERS.rstrip()]


def voice_inputs(resolved):
    """Per-slot input channels in order: gate x velocity, then pitch and expression when the graph reads them."""
    return ["gate_velocity"] + [name for name in ("pitch", "expression") if name in resolved.uses]


def voice_program(resolved, slots):
    """Faust source for `slots` voice slots: inputs [beat] + per slot voice_inputs; outputs per slot the voice signal."""
    names = _names(resolved)
    per_slot = voice_inputs(resolved)
    params = ["beat"] if "beat" in resolved.uses else []
    calls = []
    for slot in range(slots):
        slot_params = [f"{kind}{slot}" for kind in per_slot]
        params += slot_params
        calls.append(f"voice({', '.join(slot_params)})")
    shared = [line for identity in resolved.order if resolved.scope[identity] == "global"
              for line in _definition(resolved, names, identity)]
    local = []
    for identity in resolved.order:
        if resolved.scope[identity] != "voice":
            continue
        lines = _definition(resolved, names, identity)
        if resolved.definitions[identity].category == "generator":
            # A voice's sources are silent outside its life, so per-voice processors start every note from rest.
            lines = [f"{line.split(' = ', 1)[0]} = ({line.split(' = ', 1)[1][:-1]}) * aliveIn;" for line in lines]
        local += lines
    source = resolved.inputs[resolved.boundary, "input"] if resolved.boundary else resolved.graph["output"]["node"]
    signature = ["gateVelocity"] + [{"pitch": "pitchIn", "expression": "expressionIn"}[k] for k in per_slot[1:]]
    voice = [f"    voice({', '.join(signature)}) = ({', '.join(_refs(resolved, names, source))}) with {{",
             "        gateIn = gateVelocity > 0.0;", "        aliveIn = gateVelocity != 0.0;", "        onsetIn = rising(gateIn);",
             "        velocityIn = ba.sAndH(onsetIn, gateVelocity);",
             *[f"        {line}" for line in local], "    };"]
    body = ", ".join(calls)
    lines = _header() + [f"process = \\({', '.join(params)}).(({body}) with {{",
                         *[f"    {line}" for line in shared], *voice, "});"]
    return "\n".join(lines) + "\n"


def global_program(resolved):
    """Faust source for processing after the voices (or a whole non-playable graph): inputs [beat] + summed voices."""
    names = _names(resolved)
    params = ["beat"] if "beat" in resolved.uses else []
    bound = None
    if resolved.boundary:
        bound = [f"mixed{index}" for index in range(resolved.boundary_channels())]
        params += bound
    lines = []
    for identity in resolved.order:
        if resolved.scope[identity] == "voice":
            continue
        if identity == resolved.boundary:
            lines += _definition(resolved, names, identity, bound)
        else:
            lines += _definition(resolved, names, identity)
    output = ", ".join(_refs(resolved, names, resolved.graph["output"]["node"]))
    if params:
        process = [f"process = \\({', '.join(params)}).(({output}) with {{", *[f"    {line}" for line in lines], "});"]
    else:
        process = [*lines, f"process = {output};"]
    return "\n".join(_header() + process) + "\n"


def compile_graph(graph):
    """Core operation for version-2 graphs: canonical value, revision, scope and the generated Faust programs."""
    resolved = resolve(graph)
    result = {"graph": resolved.graph, "revision": resolved.revision, "order": resolved.order,
              "registry_version": VERSION, "compiler": COMPILER, "playable": resolved.playable,
              "channels": resolved.channels,
              "scope": {identity: resolved.scope[identity] for identity in resolved.order},
              "uses": sorted(resolved.uses)}
    if resolved.playable:
        result["source"] = voice_program(resolved, 1)
        if resolved.boundary:
            result["global_source"] = global_program(resolved)
        result["release"] = resolved.release()
        result["pitch_factors"] = resolved.pitch_factors()
    else:
        result["source"] = global_program(resolved)
    return result
