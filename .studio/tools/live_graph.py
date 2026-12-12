# SPDX-License-Identifier: GPL-3.0-or-later
"""Live realization of native Graph Instruments (#59): a qualified subset played at once in the browser.

A native Graph Instrument renders offline through generated Faust programs (tools/native_graph.py, native_voices.py),
which stay the reference. The browser cannot run Faust, and compiling authored text into code there would be
arbitrary code execution. Instead the effective graph of the Instrument (its pinned revision with the Instrument's
exposed assignments and macros applied, tools/native_instruments.effective_graph) becomes a *live program*: a typed
list of nodes in topological order, each an operation from a fixed table that the page's AudioWorklet runs through
the compiled live graph DSP (engine/crates/mia-core/src/live_graph as WebAssembly, driven by mia-ui/live-graph-dsp.js)
with the same per-sample arithmetic as the Faust helpers in tools/native_primitives.py. Nothing in the program is
code; unknown operations are refused by all sides.

The qualified subset is what that interpreter can reproduce for one voice of one note on the Keyboard:

* every per-voice node of registry version 2 whose behaviour depends only on the note (pitch, gate, velocity,
  resting expression) and on elapsed time since its onset: pitched oscillators, seeded note noise, note LFO, gated
  and triggered envelopes, VCA, ring, mix, gain, soft clip, one-pole and resonant filters, pan and stereo routing;
* `constant` nodes;
* processing after the Voice mix only when it is linear and time-invariant (gains, mixes, stereo routing, balance,
  width and filters whose parameters are not modulated): by superposition the sum of voices through it equals the
  sum of each voice through it, so the interpreter applies it per voice.

Refused, with the reason: nodes on the render clock (version-1 generators, LFO, ramp, attack and decay) because a
Keyboard note has no render position; beat-relative nodes because the Keyboard has no Tempo Map; non-linear or
modulated processing after the Voice mix; legato voice policy; fixed-pitch Instruments (not playable as a melody).

The program is derived from the Instrument's exact identity (melody_audition._describe), recomputed and never
stored, and nothing is written."""
from math import ceil, floor, log2

from .native_graph import parameter_range, resolve
from .native_instruments import bundle, effective_graph, playable_range
from .native_voices import FADE_FRAMES

LIVE_GRAPH_VERSION = 1
# Bounds of one live graph voice: interpreted node evaluations per sample (the voice program's cost).
LIMITS = {"nodes": 32, "voices": 16}
# Operations the interpreter implements (live-graph-dsp.js SPEC, live_graph/mod.rs OPERATIONS): primitive -> operation.
VOICE_OPS = {
    "note-pitch": "pitch", "note-gate": "gate", "note-velocity": "velocity", "note-expression": "expression",
    "adsr": "adsr", "trigger-ad": "trigger-ad", "pitched-sine": "sine", "pitched-saw": "saw", "pitched-pulse": "pulse",
    "pitched-triangle": "triangle", "phase-mod-sine": "pm-sine", "voice-noise": "noise", "note-lfo": "lfo",
    "vca": "multiply", "ring": "ring", "amplitude": "amplitude", "gain": "gain", "mix": "mix", "soft-clip": "soft-clip",
    "low-pass": "one-pole-low", "high-pass": "one-pole-high", "resonant-low-pass": "svf-low",
    "resonant-high-pass": "svf-high", "band-pass": "svf-band", "tracked-low-pass": "svf-tracked", "pan": "pan",
    "stereo-join": "join", "stereo-left": "left", "stereo-right": "right", "stereo-to-mono": "to-mono",
    "stereo-mix": "stereo-mix", "stereo-gain": "stereo-gain", "balance": "balance", "stereo-width": "width",
    "stereo-low-pass": "stereo-svf-low", "voice-mix": "pass", "voice-mix-stereo": "pass", "constant": "constant",
}
# After the Voice mix: linear and time-invariant operations only (applied per voice by superposition).
LINEAR = {"pass", "amplitude", "gain", "mix", "multiply", "one-pole-low", "one-pole-high", "svf-low", "svf-high",
          "svf-band", "join", "left", "right", "to-mono", "stereo-mix", "stereo-gain", "balance", "width",
          "stereo-svf-low", "constant"}
STATEFUL_POST = {"one-pole-low", "one-pole-high", "svf-low", "svf-high", "svf-band", "stereo-svf-low"}
CLOCK = {"sine", "triangle", "saw", "square", "pulse", "noise", "impulse", "lfo", "ramp", "attack-decay"}


class NotLive(ValueError):
    """A graph Instrument that cannot be played live, with the reason."""


def _refuse(resolved):
    """The reasons the effective graph lies outside the qualified subset (empty when it is inside)."""
    reasons = []
    for identity in resolved.order:
        primitive = resolved.nodes[identity]["primitive"]
        scope = resolved.scope[identity]
        if primitive in {"adsr-beats", "beat-lfo"}:
            reasons.append(f"{identity} ({resolved.definitions[identity].label}) follows the Tempo Map, which the Keyboard does not have")
        elif primitive in CLOCK and primitive not in VOICE_OPS:
            reasons.append(f"{identity} ({resolved.definitions[identity].label}) runs on the render clock, which a Keyboard note does not have")
        elif primitive not in VOICE_OPS:
            reasons.append(f"{identity} uses {primitive}, which the live interpreter does not implement")
        elif scope == "global" and primitive != "constant":
            reasons.append(f"{identity} ({resolved.definitions[identity].label}) is shared by every voice on the render clock")
        elif scope == "post":
            if VOICE_OPS[primitive] not in LINEAR:
                reasons.append(f"{identity} ({resolved.definitions[identity].label}) after the Voice mix is not linear")
            elif any(key[0] == identity for key in resolved.modulation):
                reasons.append(f"{identity} after the Voice mix is modulated, so it is not time-invariant")
    return reasons


def _keys(span):
    if span is None:
        return [0, 127]
    low = max(0, ceil(69 + 12 * log2(span[0] / 440) - 1e-9))
    high = min(127, floor(69 + 12 * log2(span[1] / 440) + 1e-9))
    return [low, high]


def _exposed(resolved, graph, instrument):
    """Exposed parameters with the range a transient live value may take: the contract range, narrowed so that the
    parameter's modulation stays inside it (Mia does not clamp), and whether a macro drives it."""
    driven = {d.parameter: m.id for m in instrument.native.macros for d in m.destinations}
    rows = []
    for entry in graph["exposed"]:
        node, parameter = entry["node"], entry["parameter"]
        contract = resolved.definitions[node].parameters[parameter]
        base = resolved.nodes[node]["parameters"][parameter]
        low, high = parameter_range(resolved, node, parameter)
        allowed = [contract.minimum + (base - low), contract.maximum - (high - base)]
        rows.append({"id": entry["id"], "label": entry["label"], "node": node, "parameter": parameter,
                     "unit": contract.unit, "mapping": contract.mapping, "integer": contract.data_type == "integer",
                     "contract": [contract.minimum, contract.maximum], "allowed": allowed, "value": base,
                     "macro": driven.get(entry["id"])})
    return rows


def _pitch_rows(resolved):
    """Pitched nodes with what the browser needs to recompute the playable range when a live value changes."""
    rows = []
    for identity, definition in resolved.definitions.items():
        if not definition.pitch_range:
            continue
        shift = "detune" if definition.pitch_range == "oscillator" else "octaves"
        base = resolved.nodes[identity]["parameters"][shift]
        low, high = parameter_range(resolved, identity, shift)
        rows.append({"node": identity, "kind": definition.pitch_range, "shift": shift, "below": base - low,
                     "above": high - base, "limits_hz": [20.0, 8000.0] if definition.pitch_range == "oscillator" else [20.0, 18000.0]})
    return rows


def program(project, instrument):
    """The live program of a native Graph Instrument, or NotLive naming why it is outside the qualified subset."""
    try:
        _, graph = bundle(project, instrument)
    except (ValueError, OSError) as error:
        raise NotLive(f"has a graph that cannot be read ({error})") from None
    return program_of(graph, instrument)


def program_of(graph, instrument):
    """The live program of a pinned graph played by an Instrument binding (its assignments and macros applied)."""
    try:
        resolved = resolve(effective_graph(graph, instrument))
    except ValueError as error:
        raise NotLive(f"has a graph that cannot be read ({error})") from None
    binding = instrument.native
    if binding.policy == "legato":
        raise NotLive("plays legato (one voice continues across notes), which the live interpreter does not realize")
    if binding.pitch != "key":
        raise NotLive(f"plays one fixed key ({binding.fixed_key}) for every note")
    if "pitch" not in resolved.uses:
        raise NotLive("does not read Note pitch, so it cannot play a melody")
    reasons = _refuse(resolved)
    if reasons:
        raise NotLive("uses nodes the live interpreter does not realize: " + "; ".join(reasons[:3])
                      + (f"; and {len(reasons) - 3} more" if len(reasons) > 3 else ""))
    index = {identity: position for position, identity in enumerate(resolved.order)}
    nodes = []
    for identity in resolved.order:
        definition = resolved.definitions[identity]
        primitive = resolved.nodes[identity]["primitive"]
        nodes.append({
            "id": identity, "op": VOICE_OPS[primitive], "scope": resolved.scope[identity],
            "channels": 2 if resolved.domain[identity] == "stereo" else 1,
            "params": dict(resolved.nodes[identity]["parameters"]),
            "inputs": {port: index[resolved.inputs[identity, port]] for port, _ in definition.inputs},
            "modulation": {parameter: [[index[link["source"]["node"]], link["depth"], link["offset"]] for link in links]
                           for (node, parameter), links in sorted(resolved.modulation.items()) if node == identity},
            # Stateful per-voice processors restart at the onset (onsetIn); per-voice copies after the Voice mix do not.
            "reset": resolved.scope[identity] == "voice",
            "generator": definition.category == "generator" and resolved.scope[identity] == "voice",
            "release": definition.release if definition.release and "beat" not in definition.uses else None,
            "trigger": list(definition.trigger),
        })
    span = playable_range(resolved)
    release = resolved.release()
    post = [n["id"] for n in nodes if n["scope"] == "post" and n["op"] in STATEFUL_POST]
    return {"version": LIVE_GRAPH_VERSION, "nodes": nodes, "output": index[resolved.graph["output"]["node"]],
            "channels": resolved.channels, "effective_revision": resolved.revision,
            "pinned_revision": binding.graph.revision, "graph": binding.graph.model_dump(mode="json"),
            "binding": {"velocity_curve": binding.velocity_curve, "expression": binding.expression,
                        "tail_seconds": binding.tail_seconds, "policy": binding.policy},
            "voices": min(instrument.voices, LIMITS["voices"]), "declared_voices": instrument.voices,
            "release": release, "fade_seconds": FADE_FRAMES / 48000, "keys": _keys(span),
            "playable_hz": list(span) if span else None, "pitch_rows": _pitch_rows(resolved),
            "exposed": _exposed(resolved, graph, instrument),
            "macros": [{"id": m.id, "label": m.label, "range": [m.minimum, m.maximum], "value": m.value,
                        "destinations": [d.model_dump() for d in m.destinations]} for m in binding.macros],
            "cost": len(nodes), "stateful_post": post}


def limitations(live, instrument):
    """What differs from the offline realization through Faust, stated for the listener."""
    notes = ["Synthesized live in this browser by Mia's graph interpreter from the Instrument's exact graph; the "
             "offline render through Faust stays the reference",
             "Arithmetic in 64-bit floating point (oscillator phase in 32-bit, as offline) where the offline engine "
             "computes 32-bit: on the qualification fixtures the difference stays 68 dB or more below the signal"]
    binding = live["binding"]
    if binding["policy"] == "refuse":
        notes.append(f"Offline the Instrument refuses more than {instrument.voices} simultaneous notes; live, the oldest "
                     "voice is stolen instead with a short fade")
    if instrument.voices > LIMITS["voices"]:
        notes.append(f"Live voices are bounded at {LIMITS['voices']} (the Instrument declares {instrument.voices})")
    if any(n["op"] == "expression" for n in live["nodes"]):
        notes.append(f"Note expression stays at its resting value {binding['expression']:g}: the Keyboard sends no "
                     "expression curves")
    if live["stateful_post"]:
        notes.append("Filters after the Voice mix run once per voice (exact by superposition); their ringing stops "
                     "when the voice ends")
    if live["keys"] != [0, 127]:
        notes.append("Keys outside the playable range stay silent, as offline they are refused")
    return notes
