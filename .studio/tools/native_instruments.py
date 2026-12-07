# SPDX-License-Identifier: GPL-3.0-or-later
"""Native Graph Instruments: playable version-2 Sound Graphs realized voice by voice (Mia 0.13).

A native Graph Instrument is an Instrument record with engine ``graph``. It pins an exact graph revision through an
immutable project bundle (``project:Assets/GraphInstruments/<asset-id>/``: the canonical graph and its provenance)
and states in the score how musical input plays it: voices and voice policy, pitch response, velocity curve,
resting expression, release tail, exposed parameter assignments and macros. Changing a graph's head never changes
an Instrument; a new revision is chosen explicitly. Sampled Graph Instruments are unchanged and never migrated.
"""
import errno
import json
import os
from pathlib import Path
import shutil
import tempfile

import numpy as np

from . import composition_ops, paths
from .mia_sound import atomic_json, digest
from .native_graph import COMPILER, global_program, resolve, voice_inputs, voice_program
from .native_primitives import VERSION as REGISTRY_VERSION
from .native_voices import CONTROL_FRAMES, FADE_FRAMES, allocate, note_frequency, release_end_seconds, run

ENGINE = "graph"
EXECUTION = "mia-native-voices-v1"
BLOCK_FRAMES = 512


def bundle_reference(asset_id, filename):
    return paths.graph_instrument_reference(asset_id, filename)


# ---- Source graphs and bundles ----------------------------------------------------------------------------------

def source_graph(project_id, graph_id, revision=None, owner_id=None):
    """(owner, graph id, revision, canonical graph) of a project-owned or Shared version-2 graph."""
    if owner_id is None:
        from .sound_graph_render import HASH
        revisions = sorted(f.stem for f in paths.shared_listing(f"shared:Synthesis/Graphs/{graph_id}", "*.json")
                           if HASH.fullmatch(f.stem))
        if not revisions or revision is None and len(revisions) != 1:
            raise ValueError("Choose an exact revision of the Shared graph")
        chosen = revision or revisions[0]
        graph = json.loads(paths.resolve(f"shared:Synthesis/Graphs/{graph_id}/{chosen}.json").read_text())
        if digest(graph) != chosen:
            raise ValueError("Shared graph revision checksum mismatch")
        return None, graph_id, chosen, graph
    if owner_id != project_id:
        raise ValueError("Private Sound Graphs stay within their owner project")
    from .sound_graph_store import graph_inspect
    record = graph_inspect(owner_id, graph_id, revision)
    return owner_id, graph_id, record["revision"], record["graph"]


def materialize(project, owner, graph_id, revision, graph):
    """Install (or find) the immutable bundle of one exact graph revision; return its asset ID."""
    resolved = resolve(graph)
    if resolved.revision != revision:
        raise ValueError("The graph is not in canonical form for its revision")
    if not resolved.playable:
        raise ValueError("This graph has no musical inputs. Add Note gate (and Note pitch for a pitched Instrument) "
                         "so notes can play it.")
    record = {"name": graph_id, "category": "synthesis-graph", "origin_kind": "graph-instrument",
              "graph_owner": owner, "graph_id": graph_id, "graph_revision": revision,
              "registry_version": REGISTRY_VERSION, "compiler": COMPILER,
              "rights": f"Sound Graph {'of project ' + owner if owner else 'from Shared'}; procedural synthesis from "
                        "Mia's primitive registry with no recorded audio. Distribution terms are a human decision.",
              "clearance": "original-procedural", "license": "original-workspace-use"}
    asset_id = "graph-instrument-" + digest(record)
    folder = paths.resolve(bundle_reference(asset_id, "asset.json"), project).parent
    if not folder.exists():
        folder.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=folder.parent, prefix=".pending-") as scratch:
            stage = Path(scratch)
            atomic_json(stage / "graph.json", resolved.graph)
            atomic_json(stage / "asset.json", {**record, "id": asset_id, "path": bundle_reference(asset_id, "graph.json"),
                                               "sha256": _sha(stage / "graph.json")})
            fd = os.open(stage, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
            try:
                os.rename(stage, folder)
            except OSError as error:
                if error.errno not in {errno.EEXIST, errno.ENOTEMPTY}:
                    raise
    return asset_id


def _sha(path):
    import hashlib
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def bundle(project, instrument):
    """(asset record, canonical graph) of an Instrument, verified against its pinned revision."""
    if instrument.engine != ENGINE or instrument.native is None or len(instrument.assets) != 1:
        raise ValueError(f"Instrument {instrument.id} is not a native Graph Instrument")
    asset = paths.registry(project).get(instrument.assets[0])
    if asset is None or asset.get("origin_kind") != "graph-instrument":
        raise ValueError(f"Instrument {instrument.id} has no graph bundle")
    file = paths.resolve(asset["path"], project)
    if instrument.path != asset["path"] or _sha(file) != asset["sha256"]:
        raise ValueError(f"The graph bundle of Instrument {instrument.id} differs from its registration")
    graph = json.loads(file.read_text())
    pinned = instrument.native.graph
    if digest(graph) != asset["graph_revision"] or pinned.revision != asset["graph_revision"] \
            or pinned.id != asset["graph_id"] or pinned.owner != asset["graph_owner"]:
        raise ValueError(f"Instrument {instrument.id} pins a graph revision its bundle does not hold")
    return asset, graph


# ---- Effective graph: exposed assignments and macros -------------------------------------------------------------

def effective_graph(graph, instrument):
    """The pinned graph with the Instrument's exposed assignments and macro values applied (never stored)."""
    exposed = {row["id"]: (row["node"], row["parameter"]) for row in graph["exposed"]}
    values = {}
    for key, value in instrument.parameters.items():
        if key not in exposed:
            raise ValueError(f"{key} is not an exposed parameter of this graph revision")
        values[key] = value
    for macro in instrument.native.macros:
        for destination in macro.destinations:
            if destination.parameter not in exposed:
                raise ValueError(f"Macro {macro.id} drives {destination.parameter}, which this revision does not expose")
            if destination.parameter in values:
                raise ValueError(f"{destination.parameter} has an assignment and a macro; choose one")
            share = (macro.value - macro.minimum) / (macro.maximum - macro.minimum)
            values[destination.parameter] = destination.at_minimum + share * (destination.at_maximum - destination.at_minimum)
    result = json.loads(json.dumps(graph))
    nodes = {node["id"]: node for node in result["nodes"]}
    for key, value in values.items():
        node, parameter = exposed[key]
        nodes[node]["parameters"][parameter] = float(value)
    return result


def macro_destinations(graph, macro):
    """Inspectable mapping of one macro: each destination's value at the current macro setting."""
    exposed = {row["id"]: row for row in graph["exposed"]}
    share = (macro.value - macro.minimum) / (macro.maximum - macro.minimum)
    return [{"parameter": d.parameter, "label": exposed.get(d.parameter, {}).get("label"),
             "node": exposed.get(d.parameter, {}).get("node"), "at_minimum": d.at_minimum, "at_maximum": d.at_maximum,
             "value": d.at_minimum + share * (d.at_maximum - d.at_minimum)} for d in macro.destinations]


# ---- Playing notes -----------------------------------------------------------------------------------------------

def playable_range(resolved):
    """Lowest and highest note frequency (Hz) every pitched node accepts, or None for an unpitched graph."""
    low, high = 0.0, float("inf")
    for row in resolved.pitch_factors():
        factor_low, factor_high = row["factor"]
        limit_low, limit_high = row["limits_hz"]
        low = max(low, limit_low / factor_low)
        high = min(high, limit_high / factor_high)
    return None if not resolved.pitch_factors() else (low, high)


def _key_name(key):
    return ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"][key % 12] + str(key // 12 - 1)


def _curve(points, start, stop, time_map, note_beat, offset_seconds, rate):
    """Control-rate knots (frames, values) of a curve in beats relative to the note, evaluated through the TimeMap
    on the CONTROL_FRAMES grid over [start, stop)."""
    frames = np.arange(start, stop + CONTROL_FRAMES, CONTROL_FRAMES, dtype=np.float64)
    seconds = frames / rate - offset_seconds
    if time_map.constant_tempo:
        beats = seconds * time_map.tempo / 60
    else:
        beats = np.array([time_map.beats(max(0.0, s)) for s in seconds])
    relative = beats - note_beat
    values = np.interp(relative, [p[0] for p in points], [p[1] for p in points])
    return frames, values


def _vibrato(spec, duration_seconds, start, stop, on_frame, rate):
    """Cents of a vibrato over the last `length_percent` of the note, with linear fades, period in elapsed ms."""
    frames = np.arange(start, stop + CONTROL_FRAMES, CONTROL_FRAMES, dtype=np.float64)
    elapsed = (frames - on_frame) / rate
    length = duration_seconds * spec["length_percent"] / 100
    begin = duration_seconds - length
    local = elapsed - begin
    fade_in = length * spec["fade_in_percent"] / 100
    fade_out = length * spec["fade_out_percent"] / 100
    shape = np.ones_like(local)
    if fade_in:
        shape = np.minimum(shape, local / fade_in)
    if fade_out:
        shape = np.minimum(shape, (length - local) / fade_out)
    shape = np.clip(shape, 0, 1) * ((local >= 0) & (local <= length))
    cents = spec["depth_cents"] * shape * np.sin(2 * np.pi * np.maximum(local, 0) / (spec["period_ms"] / 1000))
    return frames, cents


def plan_notes(notes, resolved, instrument, time_map, rate, frames, track_id):
    """Voice plan entries for performed notes; raises when a note is outside the Instrument's playable range."""
    binding = instrument.native
    release = resolved.release()
    pitched = "pitch" in resolved.uses
    span = playable_range(resolved) if pitched else None
    rows = []
    for order, note in enumerate(notes):
        offset = getattr(note, "offset_ms", 0) or 0
        on_seconds = time_map.performed_seconds(note.beat, offset)
        off_seconds = time_map.performed_seconds(note.beat + note.duration, offset)
        on = time_map.frame_float_round(note.beat, offset)
        off = time_map.frame_float_round(note.beat + note.duration, offset)
        if off <= on:
            off = on + 1
        entry = {"on_seconds": on_seconds, "off_seconds": off_seconds}
        end_seconds = release_end_seconds(entry, release, time_map, binding.tail_seconds)
        end = max(off, round(end_seconds * rate))
        velocity = getattr(note, "velocity_hd", None) or note.velocity
        row = {"id": getattr(note, "identity", None) or f"{track_id}:{order}", "order": order, "on": on, "off": off,
               "end": end, "fade": end, "position": f"beat {note.beat:g} ({_key_name(note.pitch)})",
               "velocity": float((velocity / 127) ** binding.velocity_curve), "key": note.pitch,
               "expression": binding.expression}
        expression = getattr(note, "expression", None) or {}
        if pitched:
            row["hz"] = note_frequency(note.pitch) if binding.pitch == "key" else note_frequency(binding.fixed_key)
            cents_sources = []
            if expression.get("bend"):
                cents_sources.append(_curve(expression["bend"], on, end, time_map, note.beat, offset / 1000, rate))
            if expression.get("vibrato"):
                cents_sources.append(_vibrato(expression["vibrato"], off_seconds - on_seconds, on, end, on, rate))
            if cents_sources:
                knots = cents_sources[0][0]
                cents = sum(np.interp(knots, f, v) for f, v in cents_sources)
                row["pitch_knots"] = [knots.tolist(), cents.tolist()]
                low_cents, high_cents = float(cents.min()), float(cents.max())
            else:
                low_cents = high_cents = 0.0
            if span is not None:
                low_hz, high_hz = row["hz"] * 2 ** (low_cents / 1200), row["hz"] * 2 ** (high_cents / 1200)
                if low_hz < span[0] * (1 - 1e-9) or high_hz > span[1] * (1 + 1e-9):
                    raise ValueError(f"Track {track_id}: the note at {row['position']} reaches {low_hz:.1f}–{high_hz:.1f} Hz; "
                                     f"this Instrument plays {span[0]:.1f}–{span[1]:.1f} Hz. Mia does not clamp it.")
        if expression.get("expression") and "expression" in resolved.uses:
            knots, values = _curve(expression["expression"], on, end, time_map, note.beat, offset / 1000, rate)
            row["expression_knots"] = [knots.tolist(), values.tolist()]
        rows.append(row)
    return rows


def realize(project, instrument, notes, frames, *, track_id="audition"):
    """Render performed notes with a native Graph Instrument: (stereo float32 PCM, evidence)."""
    import time
    from .timemap import TimeMap
    started = time.monotonic()
    _, graph = bundle(project, instrument)
    resolved = resolve(effective_graph(graph, instrument))
    rate = project.sample_rate
    time_map = TimeMap.of(project)
    return _execute(resolved, instrument, notes, frames, rate, time_map, track_id, started)


def _execute(resolved, instrument, notes, frames, rate, time_map, track_id, started):
    import time
    rows = plan_notes(notes, resolved, instrument, time_map, rate, frames, track_id)
    late = [row for row in rows if row["end"] > frames]
    slots, steals, legato = allocate(rows, instrument.voices, instrument.native.policy, rate)
    beat = None
    if "beat" in resolved.uses:
        beat = time_map.beats_of_frames(frames, rate).astype(np.float32)
    plan = {"sample_rate": rate, "frames": frames, "block_frames": BLOCK_FRAMES, "slots": slots,
            "voice_inputs": voice_inputs(resolved), "boundary_channels": resolved.boundary_channels(),
            "channels": resolved.channels, "global": bool(resolved.boundary), "beat": beat is not None,
            "notes": [{k: row[k] for k in ("id", "slot", "on", "off", "fade", "velocity", "expression", "hz",
                                              "pitch_knots", "expression_knots", "legato_from", "legato_next")
                       if k in row} for row in rows]}
    from .native_voices import group_size
    size = group_size(frames, len(plan["voice_inputs"]), slots) if slots else 1
    programs = {f"voices{count}.dsp": voice_program(resolved, count)
                for count in {min(size, slots - first) for first in range(0, slots, size)}} if slots else {}
    plan["group"] = size
    if resolved.boundary:
        programs["global.dsp"] = global_program(resolved)
    audio_seconds = frames / rate
    cpu = int(min(1800, 30 + audio_seconds * max(1, slots) * 0.05 + 2 * len(programs)))
    if slots:
        pcm = run(plan, programs, beat, cpu_seconds=cpu)
    else:
        pcm = np.zeros((resolved.channels, frames), np.float32)
    if pcm.shape[0] == 1:
        pcm = np.concatenate([pcm, pcm])   # mono Instrument: the same signal in both channels, like Faust `<:_,_`
    evidence = {"engine": ENGINE, "execution": EXECUTION, "compiler": COMPILER, "graph_revision": resolved.revision,
                "voices": instrument.voices, "policy": instrument.native.policy, "slots": slots, "notes": len(rows),
                "steals": steals, "legato": legato, "channels": resolved.channels,
                "layout": "stereo" if resolved.channels == 2 else "mono (identical left and right)",
                "groups": max(1, -(-slots // size)) if slots else 0, "seconds": round(time.monotonic() - started, 3)}
    if late:
        evidence["truncated_tails"] = [row["id"] for row in late][:16]
    return pcm, evidence


def preview(graph):
    """graph_render for version-2 graphs: a playable graph auditions one note (key 60, velocity 100, held for half
    the duration, one voice); a graph without musical inputs renders as it is. Same ceiling as version 1."""
    import hashlib
    import time
    import soundfile as sf
    from .mia_sound import preview_versions
    from .model import Instrument, Note
    from .native_analysis import measure
    from .sound_graph_render import checksum, preview_folder
    from .timemap import TimeMap
    resolved = resolve(graph)
    rate, frames = 48000, round(resolved.graph["duration"] * 48000)
    sources = voice_program(resolved, 1) + (global_program(resolved) if resolved.boundary else "") \
        if resolved.playable else global_program(resolved)
    version, scipy_version = preview_versions()
    settings = {"execution": EXECUTION, "revision": resolved.revision, "dsp_sha256": checksum(sources.encode()),
                "sample_rate": rate, "frames": frames, "channels": resolved.channels, "block_frames": BLOCK_FRAMES,
                "dawdreamer": version, "scipy": scipy_version, "numpy": np.__version__,
                "libsndfile": sf.__libsndfile_version__, "audition": "note 60, velocity 100, gate half the duration"
                if resolved.playable else None}
    key = digest(settings)
    folder = preview_folder(key)
    try:
        cached = json.loads((folder / "render.json").read_text())
        if checksum((folder / "audio.wav").read_bytes()) == cached["sha256"]:
            return cached
    except (OSError, ValueError, KeyError):
        pass
    if resolved.playable:
        instrument = Instrument.model_validate({"id": "preview", "engine": ENGINE, "path": "preview", "assets": [],
                                                "voices": 1, "native": {"graph": {"owner": None, "id": "preview",
                                                                                  "revision": resolved.revision}}})
        notes = [Note(beat=0, duration=resolved.graph["duration"], pitch=60, velocity=100)]   # 120 BPM: half the time
        pcm, evidence = _execute(resolved, instrument, notes, frames, rate, TimeMap(120.0, rate), "preview",
                                 time.monotonic())
        pcm = pcm[:resolved.channels]
    else:
        plan = {"sample_rate": rate, "frames": frames, "block_frames": BLOCK_FRAMES, "slots": 0, "voice_inputs": [],
                "boundary_channels": 0, "channels": resolved.channels, "global": True, "beat": "beat" in resolved.uses,
                "notes": []}
        beat = TimeMap(120.0, rate).beats_of_frames(frames, rate).astype(np.float32) if plan["beat"] else None
        pcm, evidence = run(plan, {"global.dsp": global_program(resolved)}, beat, cpu_seconds=12, memory_gib=2), None
    peak = float(np.max(np.abs(pcm)))
    if peak >= .8:
        raise ValueError("The graph exceeds the audition ceiling (0.8 peak). Reduce its output gain.")
    analysis = measure(pcm, rate)
    folder.mkdir(parents=True, exist_ok=True)
    sf.write(folder / "audio.wav", pcm.T if pcm.shape[0] > 1 else pcm[0], rate, subtype="PCM_24")
    (folder / "graph.dsp").write_text(sources)
    data, _ = sf.read(folder / "audio.wav", dtype="int32", always_2d=True)
    result = {**settings, **analysis, "key": key, "duration": frames / rate, "rms": float(np.sqrt(np.mean(pcm.astype(np.float64) ** 2))),
              "dc": float(pcm.mean()), "sha256": checksum((folder / "audio.wav").read_bytes()),
              "pcm_sha256": hashlib.sha256(data.astype("<i4", copy=False).tobytes()).hexdigest(),
              "source": sources, "graph": resolved.graph, "audio": {"graph_preview": key}, "voices": evidence}
    atomic_json(folder / "render.json", result, replace=True)
    return result


def program_identity(project, instrument):
    """What a realization reads from the Instrument besides the performed notes: the effective graph and its
    generated programs (their text), the binding and the execution contract."""
    import hashlib
    _, graph = bundle(project, instrument)
    resolved = resolve(effective_graph(graph, instrument))
    text = voice_program(resolved, 1) + (global_program(resolved) if resolved.boundary else "")
    return {"execution": EXECUTION, "compiler": COMPILER, "registry": REGISTRY_VERSION,
            "pinned_revision": instrument.native.graph.revision, "effective_revision": resolved.revision,
            "dsp_sha256": hashlib.sha256(text.encode()).hexdigest(),
            "binding": instrument.native.model_dump(mode="json"), "voices": instrument.voices,
            "uses_beat": "beat" in resolved.uses, "fade_frames": FADE_FRAMES, "control_frames": CONTROL_FRAMES,
            "block_frames": BLOCK_FRAMES}


# ---- Capability ----------------------------------------------------------------------------------------------------

def capability(project, instrument, result):
    """Fill the expressive contract of a native Graph Instrument into `result` (see tools/capabilities.py)."""
    try:
        _, graph = bundle(project, instrument)
        resolved = resolve(effective_graph(graph, instrument))
    except (ValueError, OSError) as error:
        result["issues"].append(str(error))
        result["native"] = {"state": "invalid"}
        result["dynamics"] = {"velocity": "unavailable", "high_resolution_velocity": "unavailable",
                              "velocity_law": {"kind": "approximate-square", "detail": "invalid definition"},
                              "decibel_mapping": "unavailable"}
        return result
    binding = instrument.native
    pitched = "pitch" in resolved.uses
    reads_velocity = any(n["primitive"] == "note-velocity" for n in resolved.graph["nodes"])
    span = playable_range(resolved) if pitched else None
    release = resolved.release()
    keys = None
    if span:
        import math
        keys = [max(0, math.ceil(69 + 12 * math.log2(span[0] / 440))), min(127, math.floor(69 + 12 * math.log2(span[1] / 440)))]
    result["timing"] = {"onset": "applied", "gate": "applied", "resolution": "sample"}
    result["lanes"] = {"equal_key_overlap": True, "max_lanes": 1,
                       "policy": "Every note is its own voice; equal-key notes overlap without execution lanes."}
    result["dynamics"] = {"velocity": "applied" if reads_velocity else "unavailable (the graph does not read Note velocity)",
                          "high_resolution_velocity": "applied" if reads_velocity else "unavailable",
                          "velocity_law": {"kind": "graph-velocity", "curve": binding.velocity_curve,
                                           "detail": f"the graph receives (velocity / 127) ^ {binding.velocity_curve:g}; "
                                                     "its effect on level depends on the graph"},
                          "decibel_mapping": "approximated (through the velocity curve; the graph decides the level)"}
    pitch = "applied (per note, control rate)" if pitched and binding.pitch == "key" else "unavailable"
    expression = "applied (per note, control rate)" if "expression" in resolved.uses else \
        "unavailable (the graph does not read Note expression)"
    result["continuous"] = {"pitch.bend": pitch, "pitch.vibrato": pitch, "expression.curve": expression}
    result["native"] = {
        "graph": binding.graph.model_dump(mode="json"), "effective_revision": resolved.revision,
        "voices": instrument.voices, "policy": binding.policy, "pitched": pitched, "pitch_response": binding.pitch,
        "playable_hz": list(span) if span else None, "playable_keys": keys,
        "channels": resolved.channels, "layout": "stereo" if resolved.channels == 2 else "mono (identical left and right)",
        "envelopes": release, "termination": f"{FADE_FRAMES}-frame fade after the release horizon and tail "
                                              f"({binding.tail_seconds:g} s)",
        "tempo": "follows the TimeMap (beat-relative nodes)" if "beat" in resolved.uses else "independent of tempo",
        "macros": [{"id": m.id, "label": m.label, "range": [m.minimum, m.maximum], "value": m.value,
                    "destinations": macro_destinations(graph, m)} for m in binding.macros],
        "realization": "deterministic within one CPU class (Faust LLVM JIT); qualified by repeated renders",
        "scope": {k: v for k, v in resolved.scope.items()},
    }
    return result


# ---- Core operations ------------------------------------------------------------------------------------------------

def _checked(project_id, revision):
    from .graph_instruments import checked_project
    return checked_project(project_id, revision)


def _binding(project, owner, graph_id, graph_revision, options):
    from .model import NativeBinding
    allowed = {"policy", "pitch", "fixed_key", "velocity_curve", "expression", "tail_seconds", "macros"}
    if set(options) - allowed:
        raise ValueError(f"Unexpected binding fields: {', '.join(sorted(set(options) - allowed))}")
    return NativeBinding.model_validate({**options, "graph": {"owner": owner, "id": graph_id, "revision": graph_revision}})


def _record(project, binding, asset_id, name, voices, parameters):
    from .model import Instrument
    record = {"id": "pending", "engine": ENGINE, "path": bundle_reference(asset_id, "graph.json"), "assets": [asset_id],
              "voices": voices, "parameters": parameters or {}, "native": binding.model_dump(mode="json")}
    if name:
        record["name"] = name
    instrument = Instrument.model_validate(record)
    _, graph = (None, json.loads(paths.resolve(record["path"], project).read_text()))
    effective = resolve(effective_graph(graph, instrument))      # rejects unknown assignments and out-of-range macros
    if binding.pitch == "key" and "pitch" not in effective.uses:
        raise ValueError("This graph does not read Note pitch. Choose fixed pitch response for an unpitched Instrument.")
    payload = instrument.model_dump(mode="json")
    payload.pop("id")
    return payload


def native_instrument_create(project_id, revision, graph_id, graph_revision=None, owner_id=None, name=None,
                             voices=8, parameters=None, binding=None, assign_track=None):
    """Create a native Graph Instrument from an exact playable graph revision (optionally assign it to a Track)."""
    project = _checked(project_id, revision)
    owner, graph_id, chosen, graph = source_graph(project.id, graph_id, graph_revision, owner_id)
    asset_id = materialize(project, owner, graph_id, chosen, graph)
    instrument = _record(project, _binding(project, owner, graph_id, chosen, binding or {}), asset_id, name, voices,
                         parameters)
    return composition_ops.mutate(project_id, revision, "graph_instrument_create", instrument=instrument,
                                  assign_track=assign_track)


def native_instrument_edit(project_id, revision, instrument_id, scope="shared", track_id=None, graph_revision=None,
                           voices=None, parameters=None, binding=None, name=None):
    """Change a native Graph Instrument for every Track that uses it (shared) or as an independent variation of one
    Track (track scope forks a new Instrument). A new graph revision is selected only when named explicitly."""
    project = _checked(project_id, revision)
    if scope not in {"shared", "track"} or (scope == "track") != (track_id is not None):
        raise ValueError("Choose shared scope or provide one track for an independent variation")
    instrument = next((item for item in project.instruments if item.id == instrument_id), None)
    if instrument is None or instrument.engine != ENGINE:
        raise ValueError("Choose a native Graph Instrument")
    pin = instrument.native.graph
    owner, graph_id, chosen, graph = source_graph(project.id, pin.id, graph_revision or pin.revision, pin.owner)
    asset_id = materialize(project, owner, graph_id, chosen, graph) if chosen != pin.revision else instrument.assets[0]
    current = instrument.native.model_dump(mode="json", exclude={"graph"})
    merged = {**current, **(binding or {})}
    updated = _record(project, _binding(project, owner, graph_id, chosen, merged), asset_id,
                      name if name is not None else instrument.name, voices or instrument.voices,
                      instrument.parameters if parameters is None else parameters)
    return composition_ops.mutate(project_id, revision, "graph_instrument_replace", instrument_id=instrument_id,
                                  instrument=updated, track_id=track_id)


def native_instrument_duplicate(project_id, revision, instrument_id, name=None):
    """An independent copy (new Instrument identity) of a native Graph Instrument, assigned to no Track."""
    project = _checked(project_id, revision)
    instrument = next((item for item in project.instruments if item.id == instrument_id), None)
    if instrument is None or instrument.engine != ENGINE:
        raise ValueError("Choose a native Graph Instrument")
    payload = instrument.model_dump(mode="json")
    payload.pop("id")
    payload["name"] = name or f"{instrument.name or 'Graph Instrument'} (copy)"
    return composition_ops.mutate(project_id, revision, "graph_instrument_create", instrument=payload)


def native_instrument_revisions(project_id, instrument_id):
    """The pinned revision and the revisions of its source graph that can be selected explicitly."""
    from . import studio
    from .sound_graph_store import graph_inspect
    project = studio.load_source(project_id)
    instrument = next((item for item in project.instruments if item.id == instrument_id), None)
    if instrument is None or instrument.engine != ENGINE:
        raise ValueError("Choose a native Graph Instrument")
    pin = instrument.native.graph
    if pin.owner is None:
        from .sound_graph_render import HASH
        history = sorted(f.stem for f in paths.shared_listing(f"shared:Synthesis/Graphs/{pin.id}", "*.json")
                         if HASH.fullmatch(f.stem))
        head = None
    else:
        record = graph_inspect(pin.owner, pin.id)
        history, head = record["history"], record["head_revision"]
    playable = []
    for candidate in history:
        try:
            graph = source_graph(project.id, pin.id, candidate, pin.owner)[3]
            playable.append({"revision": candidate, "playable": resolve(graph).playable})
        except (ValueError, OSError):
            playable.append({"revision": candidate, "playable": False})
    return {"current": pin.revision, "head": head, "revisions": playable}


AUDITIONS = ("note", "chord", "repeat", "velocity", "register", "polyphony")


def audition_notes(kind, key=60, velocity=100, seconds=1.0, tempo=120.0):
    """Notes (beats at the audition tempo) of a standard audition gesture."""
    from .model import Note
    beat = seconds * tempo / 60
    if kind == "note":
        return [Note(beat=0, duration=beat, pitch=key, velocity=velocity)]
    if kind == "chord":
        return [Note(beat=0, duration=beat, pitch=key + i, velocity=velocity) for i in (0, 4, 7)]
    if kind == "repeat":
        return [Note(beat=i * beat / 4, duration=beat / 4, pitch=key, velocity=velocity) for i in range(4)]
    if kind == "velocity":
        return [Note(beat=i * beat / 2, duration=beat / 2, pitch=key, velocity=v) for i, v in enumerate((20, 50, 80, 110, 127))]
    if kind == "register":
        return [Note(beat=i * beat / 2, duration=beat / 2, pitch=k, velocity=velocity)
                for i, k in enumerate((key - 24, key - 12, key, key + 12, key + 24)) if 0 <= k <= 127]
    if kind == "polyphony":
        return [Note(beat=i * beat / 8, duration=beat, pitch=key + 2 * i, velocity=velocity) for i in range(8)]
    raise ValueError(f"Choose an audition among {', '.join(AUDITIONS)}")


def native_audition(project_id, instrument_id, kind="note", key=60, velocity=100, seconds=1.0, overrides=None):
    """Render an offline audition of a native Graph Instrument (not real-time): measured audio, voice evidence and a
    preview key for the shared transport. `overrides` changes binding or assignments for this audition only."""
    import time
    from . import studio
    from .model import Instrument
    from .timemap import TimeMap
    project = studio.load_source(project_id)
    instrument = next((item for item in project.instruments if item.id == instrument_id), None)
    if instrument is None or instrument.engine != ENGINE:
        raise ValueError("Choose a native Graph Instrument")
    if overrides:
        payload = instrument.model_dump(mode="json")
        payload["native"] = {**payload["native"], **overrides.get("binding", {})}
        payload["parameters"] = {**payload["parameters"], **overrides.get("parameters", {})}
        payload["voices"] = overrides.get("voices", payload["voices"])
        instrument = Instrument.model_validate(payload)
    if not 0.05 <= seconds <= 8 or not 0 <= key <= 127 or not 1 <= velocity <= 127:
        raise ValueError("Audition notes last 0.05–8 s with keys 0–127 and velocities 1–127")
    notes = audition_notes(kind, key, velocity, seconds)
    _, graph = bundle(project, instrument)
    resolved = resolve(effective_graph(graph, instrument))
    rate = project.sample_rate
    time_map = TimeMap(120.0, rate)
    # The same release horizon as a realization (seconds and beat releases, triggered envelopes, tail), then the
    # termination fade: an audition never cuts a sounding voice.
    release = resolved.release()
    end = max(release_end_seconds({"on_seconds": time_map.seconds(n.beat),
                                   "off_seconds": time_map.seconds(n.beat + n.duration)},
                                  release, time_map, instrument.native.tail_seconds) for n in notes)
    frames = round(end * rate) + FADE_FRAMES + rate // 20
    if frames > 12 * rate:
        raise ValueError(f"This audition would last {frames / rate:.1f} s with its release; auditions are limited to "
                         "12 s. Choose a shorter gesture or a shorter release.")
    pcm, evidence = _execute(resolved, instrument, notes, frames, rate, time_map, "audition", time.monotonic())
    return {**store_audition(pcm, rate, {"instrument": instrument.model_dump(mode="json"), "kind": kind, "key": key,
                                          "velocity": velocity, "seconds": seconds}),
            "evidence": evidence, "realtime": False,
            "notes": [n.model_dump() for n in notes], "tempo": 120.0}


def store_audition(pcm, rate, request):
    """Write an audition into the graph preview cache and measure it per channel."""
    import soundfile as sf
    from .sound_graph_render import checksum, preview_folder
    from .native_analysis import measure
    key = digest({"audition": request, "pcm": checksum(np.ascontiguousarray(pcm).tobytes())})
    folder = preview_folder(key)
    folder.mkdir(parents=True, exist_ok=True)
    wav = folder / "audio.wav"
    sf.write(wav, pcm.T, rate, subtype="FLOAT")
    (folder / "graph.dsp").write_text("// native Instrument audition\n")
    analysis = measure(pcm, rate)
    result = {"key": key, "sha256": checksum(wav.read_bytes()), "dsp_sha256": checksum((folder / "graph.dsp").read_bytes()),
              "duration": pcm.shape[1] / rate, "audio": {"graph_preview": key}, **analysis}
    atomic_json(folder / "render.json", result, replace=True)
    return result


def validate_instrument(project, instrument):
    """Checksums a render depends on for a native Graph Instrument (raises on any mismatch)."""
    asset, graph = bundle(project, instrument)
    resolve(effective_graph(graph, instrument))
    record = paths.resolve(bundle_reference(asset["id"], "asset.json"), project)
    return {asset["path"]: asset["sha256"], bundle_reference(asset["id"], "asset.json"): _sha(record)}
