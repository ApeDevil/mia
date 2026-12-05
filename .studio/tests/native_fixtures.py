# SPDX-License-Identifier: GPL-3.0-or-later
"""Original synthetic engineering fixtures for native Graph Instruments (not a sound library).

G1 expressive monophonic lead, G2 polyphonic harmonic Instrument, G3 evolving stereo texture, G4 percussive noise
Instrument, G5 modulation study; plus small probes that make one property measurable.
"""


def node(identity, primitive, **parameters):
    return {"id": identity, "primitive": primitive, "parameters": parameters}


def wire(source, target, port="input"):
    return {"source": {"node": source}, "target": {"node": target, "port": port}}


def mod(source, target, parameter, depth, offset=0.0):
    return {"source": {"node": source}, "node": target, "parameter": parameter, "depth": depth, "offset": offset}


def graph(nodes, connections, output, channels=1, modulation=(), exposed=(), duration=2.0):
    return {"schema_version": 2, "channels": channels, "duration": duration, "nodes": list(nodes),
            "connections": list(connections), "modulation": list(modulation), "exposed": list(exposed),
            "output": {"node": output}}


def probe_sine(attack=.001, decay=.05, sustain=1.0, release=.1, level=.25):
    """A pitched sine through a linear ADSR: pitch, gate timing and envelopes are directly measurable."""
    return graph([node("pitch", "note-pitch"), node("gate", "note-gate"), node("tone", "pitched-sine"),
                  node("env", "adsr", attack=attack, decay=decay, sustain=sustain, release=release),
                  node("vca", "vca"), node("out", "amplitude", level=level)],
                 [wire("pitch", "tone", "pitch"), wire("gate", "env", "gate"), wire("tone", "vca"),
                  wire("env", "vca", "level"), wire("vca", "out")], "out")


def g1_lead():
    """Expressive monophonic lead: pitch tracking, gated envelope, velocity, key-tracked filter swept by the
    envelope, per-note pitch expression and vibrato through Note pitch."""
    return graph([
        node("pitch", "note-pitch"), node("gate", "note-gate"), node("velocity", "note-velocity"),
        node("saw", "pitched-saw"), node("env", "adsr", attack=.01, decay=.25, sustain=.6, release=.2),
        node("filter", "tracked-low-pass", ratio=2, q=1.5), node("vca", "vca"), node("dynamics", "vca"),
        node("out", "gain", decibels=-14)],
        [wire("pitch", "saw", "pitch"), wire("saw", "filter"), wire("pitch", "filter", "pitch"),
         wire("gate", "env", "gate"), wire("filter", "vca"), wire("env", "vca", "level"), wire("vca", "dynamics"),
         wire("velocity", "dynamics", "level"), wire("dynamics", "out")], "out",
        modulation=[mod("env", "filter", "octaves", 2.5)],
        exposed=[{"id": "brightness", "label": "Brightness", "node": "filter", "parameter": "ratio"},
                 {"id": "release", "label": "Release", "node": "env", "parameter": "release"}])


def g2_poly():
    """Polyphonic harmonic Instrument: two detuned pitched oscillators per voice, independent voices, a Voice mix."""
    return graph([
        node("pitch", "note-pitch"), node("gate", "note-gate"), node("velocity", "note-velocity"),
        node("a", "pitched-triangle"), node("b", "pitched-sine", ratio=2, detune=3),
        node("sum", "mix"), node("env", "adsr", attack=.005, decay=.3, sustain=.5, release=.4),
        node("vca", "vca"), node("dynamics", "vca"), node("voices", "voice-mix"), node("out", "gain", decibels=-18)],
        [wire("pitch", "a", "pitch"), wire("pitch", "b", "pitch"), wire("a", "sum", "left"), wire("b", "sum", "right"),
         wire("gate", "env", "gate"), wire("sum", "vca"), wire("env", "vca", "level"), wire("vca", "dynamics"),
         wire("velocity", "dynamics", "level"), wire("dynamics", "voices"), wire("voices", "out")], "out")


def g3_texture():
    """Evolving stereo texture: different sources per channel, a slow global LFO, width as a macro target."""
    return graph([
        node("pitch", "note-pitch"), node("gate", "note-gate"),
        node("left", "pitched-saw", detune=-7), node("right", "pitched-saw", detune=7),
        node("env", "adsr", attack=.4, decay=.5, sustain=.8, release=1.0),
        node("lv", "vca"), node("rv", "vca"), node("join", "stereo-join"), node("voices", "voice-mix-stereo"),
        node("lfo", "lfo", rate=.25), node("filter", "stereo-low-pass", cutoff=1500, q=.9),
        node("width", "stereo-width", width=1.2), node("out", "stereo-gain", decibels=-20)],
        [wire("pitch", "left", "pitch"), wire("pitch", "right", "pitch"), wire("gate", "env", "gate"),
         wire("left", "lv"), wire("env", "lv", "level"), wire("right", "rv"), wire("env", "rv", "level"),
         wire("lv", "join", "left"), wire("rv", "join", "right"), wire("join", "voices"), wire("voices", "filter"),
         wire("filter", "width"), wire("width", "out")], "out", channels=2,
        modulation=[mod("lfo", "filter", "cutoff", 700)],
        exposed=[{"id": "width", "label": "Width", "node": "width", "parameter": "width"},
                 {"id": "cutoff", "label": "Cutoff", "node": "filter", "parameter": "cutoff"}])


def g4_percussion():
    """Percussive Instrument: per-note seeded noise and a pitched body, both on triggered envelopes."""
    return graph([
        node("gate", "note-gate"), node("velocity", "note-velocity"), node("noise", "voice-noise", seed=7),
        node("click", "trigger-ad", attack=.0005, decay=.03), node("body", "trigger-ad", attack=.001, decay=.18),
        node("pitch", "note-pitch"), node("tone", "pitched-sine", ratio=1),
        node("bright", "band-pass", cutoff=3000, q=1.2), node("nv", "vca"), node("tv", "vca"), node("sum", "mix"),
        node("dynamics", "vca"), node("out", "gain", decibels=-8)],
        [wire("gate", "click", "gate"), wire("gate", "body", "gate"), wire("noise", "bright"), wire("bright", "nv"),
         wire("click", "nv", "level"), wire("pitch", "tone", "pitch"), wire("tone", "tv"), wire("body", "tv", "level"),
         wire("nv", "sum", "left"), wire("tv", "sum", "right"), wire("sum", "dynamics"),
         wire("velocity", "dynamics", "level"), wire("dynamics", "out")], "out")


def g5_modulation():
    """Modulation study: audio-rate phase modulation, two summed modulation sources on one parameter and a
    continuous Note expression control of the modulation index."""
    return graph([
        node("pitch", "note-pitch"), node("gate", "note-gate"), node("expression", "note-expression"),
        node("modulator", "pitched-sine", ratio=2), node("carrier", "phase-mod-sine", index=0),
        node("env", "adsr", attack=.01, decay=.2, sustain=.7, release=.2), node("lfo", "note-lfo", rate=5),
        node("vca", "vca"), node("out", "gain", decibels=-14)],
        [wire("pitch", "modulator", "pitch"), wire("pitch", "carrier", "pitch"), wire("modulator", "carrier", "modulator"),
         wire("gate", "env", "gate"), wire("carrier", "vca"), wire("env", "vca", "level"), wire("vca", "out")], "out",
        modulation=[mod("expression", "carrier", "index", 4), mod("lfo", "carrier", "detune", 10, 0)])


def beat_probe():
    """A tone whose level is a Beat LFO (one cycle per beat): its zero crossings mark musical positions."""
    return graph([node("gate", "note-gate"), node("pitch", "note-pitch"), node("tone", "pitched-sine"),
                  node("lfo", "beat-lfo", cycles=1), node("vca", "vca"), node("out", "amplitude", level=.25)],
                 [wire("pitch", "tone", "pitch"), wire("tone", "vca"), wire("lfo", "vca", "level"), wire("vca", "out")],
                 "out")


FIXTURES = {"g1-lead": g1_lead, "g2-poly": g2_poly, "g3-texture": g3_texture, "g4-percussion": g4_percussion,
            "g5-modulation": g5_modulation}
