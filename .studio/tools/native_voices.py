# SPDX-License-Identifier: GPL-3.0-or-later
"""Voices of a native Graph Instrument: allocation, note signals and offline execution.

Mia, not the synthesis engine, owns the voice lifecycle. Each performed note becomes a voice with an exact onset,
note-off and end frame. A voice sounds from its onset until its release horizon (the longest release of the graph's
gated envelopes after note-off, the longest triggered envelope after note-on, and the Instrument's declared tail),
then a 5 ms termination fade guarantees that it ends. A voice slot is reused only after that, so a note never
inherits a sounding predecessor and the phase of its pitched oscillators restarts at its onset.

Allocation is deterministic: notes in onset order (then authored order), the lowest free slot first. When more
notes would sound than the Instrument's voices allow, the policy decides:

* ``refuse`` (default): the realization fails and names where; no note is dropped.
* ``steal``: the voice in release with the earliest onset is stolen, else the earliest held voice. Its gate closes
  and it fades out over 5 ms from the new onset, while the new note starts in a free slot. Every steal is reported.
* ``legato`` (one voice only): a note that starts while the previous one is held, or exactly as it ends, continues
  that voice: the gate stays open, the envelope does not restart and the pitch moves to the new note.

Note signals: gate x velocity (-1 while a released voice is still alive, 0 outside its life), pitch in Hz and expression are generated per frame. Pitch deviation and expression
curves are evaluated through the TimeMap every CONTROL_FRAMES frames and interpolated linearly in between.
"""
import json
import math
import os
from pathlib import Path
import resource
import subprocess
import sys
import tempfile

import numpy as np

FADE_FRAMES = 240              # 5 ms at 48 kHz: termination and steal fade
CONTROL_FRAMES = 32            # control-rate grid of continuous note expression (1.5 kHz at 48 kHz)
POLICIES = ("refuse", "steal", "legato")
GROUP_BYTES = 192 * 1024 ** 2  # input signal memory per execution group
MAX_PHYSICAL_SLOTS = 128


def note_frequency(key, cents=0.0):
    return 440.0 * 2.0 ** ((key + cents / 100.0 - 69.0) / 12.0)


def release_end_seconds(note, release, time_map, tail):
    """When a voice has finished sounding: the latest of release after note-off (seconds, or beats through the
    TimeMap) and of triggered envelopes after note-on, plus the declared tail."""
    end = note["off_seconds"] + release["seconds"]
    if release["beats"]:
        end = max(end, time_map.seconds(time_map.beats(note["off_seconds"]) + release["beats"]))
    end = max(end, note["on_seconds"] + release["trigger_seconds"])
    return end + tail


def allocate(notes, voices, policy, rate):
    """Assign every note to a slot. `notes` carry on, off and end frames. Returns (slots used, steals, legato)."""
    if policy not in POLICIES:
        raise ValueError(f"Choose a voice policy among {', '.join(POLICIES)}")
    if policy == "legato" and voices != 1:
        raise ValueError("Legato needs exactly one voice")
    slots = []          # per slot: {"busy": frame, "note": index, "stolen": bool}
    steals, legato = [], []
    ordered = sorted(range(len(notes)), key=lambda i: (notes[i]["on"], notes[i]["order"]))
    for index in ordered:
        note = notes[index]
        start = note["on"]
        active = [i for i, slot in enumerate(slots) if not slot["stolen"]]
        if policy == "legato" and active:
            current = max(active, key=lambda i: notes[slots[i]["note"]]["on"])   # the one voice (others fade)
            previous = notes[slots[current]["note"]]
            if previous["on"] < start <= previous["off"]:
                previous["legato_next"] = index
                previous["end"] = previous["fade"] = start     # the voice continues as the new note
                previous["off"] = min(previous["off"], start)
                note["slot"], note["legato_from"] = current, slots[current]["note"]
                slots[current].update(busy=note["end"] + FADE_FRAMES, note=index)
                legato.append({"from": previous["id"], "to": note["id"], "frame": start})
                continue
        sounding = [slot for slot in slots if slot["busy"] > start and not slot["stolen"]]
        if len(sounding) >= voices:
            # Legato continues a held voice (above); a note after the previous note-off ends its release tail
            # instead, reported as a steal of a released voice. Only a held voice is refused.
            if policy == "refuse" or (policy == "legato" and
                                      any(notes[slot["note"]]["off"] > start for slot in sounding)):
                held = sorted(notes[slot["note"]]["id"] for slot in sounding)
                raise ValueError(f"{len(sounding) + 1} notes would sound at {note['position']} but the Instrument has "
                                 f"{voices} voice{'s' if voices != 1 else ''} and refuses to steal (sounding: "
                                 f"{', '.join(held[:6])}{' …' if len(held) > 6 else ''}). Raise its voices or choose "
                                 "the steal policy.")
            released = [s for s in sounding if notes[s["note"]]["off"] <= start]
            pool = released or sounding
            victim = min(pool, key=lambda s: (notes[s["note"]]["on"], notes[s["note"]]["order"]))
            stolen = notes[victim["note"]]
            stolen["off"] = min(stolen["off"], start)
            stolen["fade"] = start
            stolen["end"] = start
            victim.update(busy=start + FADE_FRAMES, stolen=True)
            steals.append({"stolen": stolen["id"], "by": note["id"], "frame": start, "position": note["position"],
                           "stolen_state": "released" if released else "held"})
        free = next((i for i, slot in enumerate(slots) if slot["busy"] <= start), None)
        if free is None:
            if len(slots) >= MAX_PHYSICAL_SLOTS:
                raise ValueError("Too many simultaneous voices and fading stolen voices")
            slots.append({})
            free = len(slots) - 1
        slots[free] = {"busy": note["end"] + FADE_FRAMES, "note": index, "stolen": False}
        note["slot"] = free
    return len(slots), steals, legato


def _interpolate(knots, start, stop):
    """Per-frame values in [start, stop) from (frame, value) knots, held outside them."""
    frames = np.arange(start, stop, dtype=np.float64)
    return np.interp(frames, knots[0], knots[1])


def slot_signals(plan, slot, frames, inputs):
    """gate x velocity, pitch and expression of one slot, and its damp (termination and steal fades)."""
    gate = np.zeros(frames, np.float32)
    damp = np.zeros(frames, np.float64)
    pitch = np.zeros(frames, np.float32) if "pitch" in inputs else None
    expression = np.zeros(frames, np.float32) if "expression" in inputs else None
    notes = sorted((n for n in plan["notes"] if n["slot"] == slot), key=lambda n: n["on"])
    for position, note in enumerate(notes):
        on = min(note["on"], frames)
        off = min(note["off"], frames)
        fade = min(note["fade"], frames)
        stop = notes[position + 1]["on"] if position + 1 < len(notes) else frames
        stop = min(stop, frames)
        if note.get("legato_from") is None:
            gate[on:off] = note["velocity"]
        else:
            gate[on:off] = gate[on - 1] if on else note["velocity"]    # the held voice keeps its velocity
        damp[on:fade] = 1.0
        if note.get("legato_next") is None:
            gate[off:min(fade + FADE_FRAMES, stop)] = -1.0     # released but alive: sources keep sounding
        if fade < frames and note.get("legato_next") is None:
            length = min(FADE_FRAMES, frames - fade)
            damp[fade:fade + length] = 1.0 - np.arange(1, length + 1) / FADE_FRAMES
        if pitch is not None:
            if note.get("pitch_knots"):
                cents = _interpolate(note["pitch_knots"], on, stop)
                pitch[on:stop] = note["hz"] * np.exp2(cents / 1200.0)
            else:
                pitch[on:stop] = note["hz"]
            if position == 0:
                pitch[:on] = note["hz"]
        if expression is not None:
            if note.get("expression_knots"):
                expression[on:stop] = _interpolate(note["expression_knots"], on, stop)
            else:
                expression[on:stop] = note["expression"]
            if position == 0:
                expression[:on] = note["expression"]
    signals = [gate] + [s for s in (pitch, expression) if s is not None]
    return signals, damp


def group_size(frames, per_slot, slots):
    return max(1, min(slots, GROUP_BYTES // max(1, frames * per_slot * 4)))


def _dawdreamer(rate, block):
    """DawDreamer's render of one program over input rows (the bounded worker's engine)."""
    import dawdreamer as daw
    from .studio import render_frames

    def render(source, rows, frames):
        engine = daw.RenderEngine(rate, block)
        processor = engine.make_faust_processor("voices")
        processor.set_dsp_string(source)
        if rows:
            player = engine.make_playback_processor("notes", np.stack(rows))
            engine.load_graph([(player, []), (processor, ["notes"])])
        else:
            engine.load_graph([(processor, [])])
        return render_frames(engine, frames / rate, rate)
    return render


def _host(rate, block):
    """Mia's libfaust host (tools.faust_host): the same programs, compiled once per process by program digest."""
    from . import faust_host

    def render(source, rows, frames):
        return faust_host.render_mono(source, np.stack(rows) if rows else None, frames, rate, block)
    return render


def execute(plan, programs, beat, render=None):
    """Run the plan: voice groups, damping and summation, then the global program. `render(source, rows, frames)`
    renders one program (DawDreamer in the bounded worker by default, or Mia's libfaust host)."""
    rate, frames = plan["sample_rate"], plan["frames"]
    render = render or _dawdreamer(rate, plan["block_frames"])
    channels = plan["boundary_channels"]
    mixed = np.zeros((channels, frames), np.float64)
    inputs = plan["voice_inputs"]
    slots = plan["slots"]
    size = plan.get("group") or group_size(frames, len(inputs), slots)
    for first in range(0, slots, size):
        count = min(size, slots - first)
        rows, damps = ([beat.astype(np.float32)] if beat is not None else []), []
        for slot in range(first, first + count):
            signals, damp = slot_signals(plan, slot, frames, inputs)
            rows += signals
            damps.append(damp)
        audio = render(programs[f"voices{count}.dsp"], rows, frames)
        if audio.shape != (count * channels, frames):
            raise ValueError(f"The voice program returned {audio.shape[0]} channels, expected {count * channels}")
        for index, damp in enumerate(damps):
            block = audio[index * channels:(index + 1) * channels].astype(np.float64)
            if not np.isfinite(block).all():
                raise ValueError(f"Voice slot {first + index} produced a non-finite sample")
            mixed += block * damp
    mixed = mixed.astype(np.float32)
    if plan["global"]:
        rows = ([beat.astype(np.float32)] if beat is not None else []) + (list(mixed) if slots else [])
        out = render(programs["global.dsp"], rows, frames)
    else:
        out = mixed
    if out.shape != (plan["channels"], frames):
        raise ValueError(f"The graph returned {out.shape[0]} channels, expected {plan['channels']}")
    if not np.isfinite(out).all():
        raise ValueError("The Instrument produced a non-finite sample")
    return out.astype(np.float32)


def run(plan, programs, beat=None, cpu_seconds=60, memory_gib=4):
    """Execute a plan; return float32 PCM (channels x frames). With Mia's libfaust host (#103) the plan runs in this
    process, its programs compiled once per process and cached by program digest; otherwise in the bounded
    DawDreamer worker subprocess. MIA_NATIVE_FAUST=check runs both and refuses any difference."""
    from . import faust_host
    if faust_host.host() is not None:
        out = execute(plan, programs, beat, _host(plan["sample_rate"], plan["block_frames"]))
        if faust_host.checking():
            faust_host.same(_worker(plan, programs, beat, cpu_seconds, memory_gib), out, "Native Instrument")
        return out
    return _worker(plan, programs, beat, cpu_seconds, memory_gib)


def _worker(plan, programs, beat, cpu_seconds, memory_gib):
    """The plan in the bounded DawDreamer worker subprocess (CPU and memory limits)."""
    with tempfile.TemporaryDirectory(prefix="mia-native-") as temp:
        scratch = Path(temp)
        for name, text in programs.items():
            (scratch / name).write_text(text)
        if beat is not None:
            np.save(scratch / "beat.npy", beat)
        (scratch / "plan.json").write_text(json.dumps(plan, allow_nan=False))
        env = dict(os.environ, OPENBLAS_NUM_THREADS="1", OMP_NUM_THREADS="1", MKL_NUM_THREADS="1",
                   MIA_NATIVE_CPU=str(int(cpu_seconds)), MIA_NATIVE_MEMORY=str(memory_gib))
        try:
            status = subprocess.run([sys.executable, "-m", "tools.native_voices", str(scratch)],
                                    cwd=Path(__file__).resolve().parents[1], env=env, capture_output=True, text=True,
                                    timeout=cpu_seconds * 2 + 10)
        except subprocess.TimeoutExpired as error:
            raise ValueError(f"The native Instrument exceeded its time limit ({cpu_seconds * 2 + 10} s)") from error
        if status.returncode:
            lines = status.stderr.strip().splitlines()
            detail = lines[-1][:500] if lines else "CPU or memory limit reached"
            raise ValueError(f"Native Instrument execution failed: {detail}")
        return np.load(scratch / "out.npy")


def main():
    scratch = Path(sys.argv[1])
    cpu = int(os.environ.get("MIA_NATIVE_CPU", "60"))
    memory = int(float(os.environ.get("MIA_NATIVE_MEMORY", "4")) * 1024 ** 3)
    resource.setrlimit(resource.RLIMIT_AS, (memory, memory))
    resource.setrlimit(resource.RLIMIT_CPU, (cpu, cpu + 1))
    plan = json.loads((scratch / "plan.json").read_text())
    beat = np.load(scratch / "beat.npy") if plan["beat"] else None
    programs = {path.name: path.read_text() for path in scratch.glob("*.dsp")}
    np.save(scratch / "out.npy", execute(plan, programs, beat))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, RuntimeError, MemoryError) as error:
        sys.exit(str(error) or type(error).__name__)
