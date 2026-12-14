# SPDX-License-Identifier: GPL-3.0-or-later
"""Faust programs through Mia's libfaust host (`mia_faust`, Rust + libfaust's LLVM JIT) or DawDreamer (#103).

`mia_faust` links libfaust 2.85.9 built from pinned source against LLVM 15.0.7, the versions DawDreamer 0.9.0
embeds, and reproduces DawDreamer's FaustProcessor: the same auto-import line, the same compiler arguments, the
same reset sequence and the same block and note timing. Faust's LLVM code uses fast-math, so the LLVM version is
part of the PCM; with the same libfaust and LLVM the output is bit-identical (docs/architecture/faust-host.md).
Compiled programs are cached in the process by program digest, so a program compiles once per process.

The switch is the environment variable MIA_NATIVE_FAUST:
- `auto` (default): the host when the image carries `mia_faust`, otherwise DawDreamer;
- `on`: the host, and an error if `mia_faust` is missing;
- `off`: DawDreamer only;
- `check`: render with both and refuse any difference (the test suite's differential gate).
"""
import os

import numpy as np

SWITCH = "MIA_NATIVE_FAUST"
# DawDreamer's FaustProcessor prepends this to every program (FaustProcessor.cpp); the host does the same.
AUTO_IMPORT = '// FaustProcessor (DawDreamer) auto import:\nimport("stdfaust.lib");\n'
BLOCK = 512
_host = None


def mode():
    value = os.environ.get(SWITCH, "auto").strip().lower() or "auto"
    if value not in ("auto", "on", "off", "check"):
        raise ValueError(f"{SWITCH} must be auto, on, off or check, not {value!r}")
    return value


def host():
    """The `mia_faust` module when the switch selects it, otherwise None."""
    global _host
    selected = mode()
    if selected == "off":
        return None
    if _host is None:
        try:
            import mia_faust
        except ImportError:
            if selected in ("on", "check"):
                raise RuntimeError(f"{SWITCH}={selected} but Mia's libfaust host (mia_faust) is not installed") from None
            return None
        _host = mia_faust
    return _host


def checking():
    return mode() == "check" and host() is not None


def arguments():
    """DawDreamer's compiler arguments: its bundled Faust libraries and their dx7 folder."""
    from .stages import faust_library_dir
    libraries = str(faust_library_dir())
    return ["-I", libraries, "-I", libraries + "/dx7"]


def source(code):
    return AUTO_IMPORT + "\n" + code


def identity():
    """The engine that renders Faust programs, for realization requests: a change of host, libfaust, LLVM or
    machine target is a new identity (D2), whatever the PCM."""
    module = host()
    if module is None:
        import importlib.metadata
        return {"host": "dawdreamer", "dawdreamer": importlib.metadata.version("dawdreamer")}
    return {"host": module.HOST, "module": module.__version__, "libfaust": module.libfaust_version(),
            "machine_target": module.machine_target(), "check": mode() == "check"}


def render_mono(code, inputs, frames, sample_rate, block=BLOCK):
    """A mono program over input signals (channels x frames, float32; None for none), rendered in DawDreamer's
    blocks: (outputs, frames) float32."""
    module = host()
    if module is None:
        raise RuntimeError("Mia's libfaust host is not selected")
    rows = None if inputs is None else np.ascontiguousarray(inputs, dtype=np.float32)
    channels = 0 if rows is None else rows.shape[0]
    data, outputs = module.render_mono(source(code), arguments(), int(sample_rate), int(block), rows, channels,
                                       int(frames))
    # bytes are immutable; callers mix and scale the lanes in place.
    return np.frombuffer(data, np.float32).reshape(outputs, int(frames)).copy()


def note_events(notes, sample_rate):
    """DawDreamer's MIDI buffer for add_midi_note(pitch, velocity, start seconds, length seconds) calls: sample
    positions truncated from start x rate and start x rate + length x rate, events ordered by position and then
    by insertion (JUCE MidiBuffer)."""
    rate = float(sample_rate)
    events = []
    for pitch, velocity, start, length in notes:
        if not (0 <= int(pitch) <= 255 and 0 <= int(velocity) <= 255):
            raise ValueError(f"MIDI pitch and velocity must be 0-255, not {pitch}, {velocity}")
        if length <= 0:
            raise ValueError("The note length must be greater than zero.")
        onset = float(start) * rate
        events.append((int(onset), True, int(pitch), int(velocity)))
        events.append((int(onset + float(length) * rate), False, int(pitch), int(velocity)))
    order = sorted(range(len(events)), key=lambda index: (events[index][0], index))
    return [events[index] for index in order]


def render_poly(code, voices, notes, frames, sample_rate, parameters=()):
    """A polyphonic Faust Instrument as DawDreamer's FaustProcessor renders it with `voices` voices (dynamic,
    grouped), notes as (pitch, velocity, start seconds, length seconds) and parameters as (Faust address, value):
    (outputs, frames) float32."""
    module = host()
    if module is None:
        raise RuntimeError("Mia's libfaust host is not selected")
    data, outputs = module.render_poly(source(code), arguments(), int(voices), int(sample_rate), int(frames),
                                       note_events(notes, sample_rate),
                                       [(str(name), float(value)) for name, value in parameters])
    # bytes are immutable; callers mix and scale the lanes in place.
    return np.frombuffer(data, np.float32).reshape(outputs, int(frames)).copy()


def same(reference, rendered, what):
    """The check mode's gate: bit-identical PCM or a refusal that says where it differs."""
    reference = np.asarray(reference, np.float32)
    rendered = np.asarray(rendered, np.float32)
    if reference.shape != rendered.shape:
        raise AssertionError(f"{what}: Faust host returned {rendered.shape}, DawDreamer {reference.shape}")
    differs = np.nonzero(reference.view(np.uint32) != rendered.view(np.uint32))
    if differs[0].size:
        raise AssertionError(f"{what}: Faust host differs from DawDreamer at {differs[0].size} samples, first at "
                             f"channel {int(differs[0][0])} frame {int(differs[-1][0])}")
    return rendered
