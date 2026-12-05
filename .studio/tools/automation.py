# SPDX-License-Identifier: GPL-3.0-or-later
"""Production automation (Mia 0.10, T1): time-varying mix and processor parameters.

A lane targets one qualified Production parameter and holds breakpoints in beats. Its semantic role differs
from a Performance curve: a Performance level curve shapes how the music is played (before inserts, in the
musical domain); a Production lane shapes how it is mixed (the fader, balance, a send, a bus, the master trim
or a qualified processor parameter). Both use the same breakpoint representation and the same graphical
editor, never the same storage.

Semantics, fixed and documented so renders reproduce exactly:

* A lane **replaces** the static value of its target for the whole render (the static value is unused).
* Before the first point the first value holds; after the last point the last value holds.
* ``linear`` interpolates in the parameter's unit (dB for gains, the balance value for pan) except frequencies,
  which interpolate in log-frequency; ``step`` holds each value until the next point.
* ``smoothing_ms`` (0 to 100) applies a centred moving average to the control signal: deterministic, no lag,
  never outside the range of the unsmoothed control.
* Gains, balance and sends are applied per sample. Filter cutoffs are processed in 128-frame control blocks
  with persistent filter state (the value at each block's first frame); this was qualified as bit-exact to
  static processing for a constant lane and free of block-boundary discontinuities on first-order filters.
  Peak and shelf gains switch biquad coefficients discontinuously in the runtime and are not automatable.
"""
import math
from typing import Annotated, Literal

import numpy as np
from pydantic import Field, StringConstraints

from .model import Strict

EntityId = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$")]
BLOCK = 128
# target kind, parameter -> unit, minimum, maximum, resolution
PARAMETERS = {
    ("channel", "gain_db"): ("dB", -80.0, 24.0, "sample"),
    ("channel", "pan"): ("balance", -1.0, 1.0, "sample"),
    ("send", "level_db"): ("dB", -80.0, 12.0, "sample"),
    ("bus", "gain_db"): ("dB", -80.0, 24.0, "sample"),
    ("master", "trim_db"): ("dB", -60.0, 24.0, "sample"),
}
# Qualified processor parameters (see module docstring).
PROCESSOR_PARAMETERS = {
    ("gain", "gain_db"): "sample",
    ("highpass", "cutoff_hz"): f"block-{BLOCK}",
    ("lowpass", "cutoff_hz"): f"block-{BLOCK}",
}


class LanePoint(Strict):
    beat: float = Field(ge=0, le=100000)
    value: float


class Target(Strict):
    kind: Literal["channel", "send", "bus", "master", "insert"]
    parameter: str = Field(min_length=1, max_length=40)
    track: EntityId | None = Field(default=None, exclude_if=lambda value: value is None)
    send: EntityId | None = Field(default=None, exclude_if=lambda value: value is None)
    bus: EntityId | None = Field(default=None, exclude_if=lambda value: value is None)
    insert: EntityId | None = Field(default=None, exclude_if=lambda value: value is None)

    def key(self):
        return (self.kind, self.track, self.send, self.bus, self.insert, self.parameter)


class Lane(Strict):
    id: EntityId
    target: Target
    points: list[LanePoint] = Field(min_length=1, max_length=4096)
    interpolation: Literal["linear", "step"] = "linear"
    smoothing_ms: float = Field(default=0, ge=0, le=100)


def describe():
    """Automatable parameters, their units, ranges and resolution."""
    rows = [{"kind": kind, "parameter": parameter, "unit": unit, "minimum": low, "maximum": high, "resolution": resolution}
            for (kind, parameter), (unit, low, high, resolution) in PARAMETERS.items()]
    from . import processors
    for (processor, parameter), resolution in PROCESSOR_PARAMETERS.items():
        spec = processors.REGISTRY[processor].parameters[parameter]
        rows.append({"kind": "insert", "processor": processor, "parameter": parameter, "unit": spec.unit,
                     "minimum": spec.minimum, "maximum": spec.maximum, "resolution": resolution})
    return {"parameters": rows, "interpolation": ["linear", "step"], "smoothing_ms": [0, 100], "block_frames": BLOCK,
            "semantics": "A lane replaces its target's static value; first and last values hold outside the points."}


def _inserts(production):
    found = {}
    for insert in production.master.inserts:
        found[insert.id] = insert
    for bus in production.buses:
        for insert in bus.inserts:
            found[insert.id] = insert
    for channel in production.channels:
        for insert in channel.inserts:
            found[insert.id] = insert
    return found


def range_of(production, target):
    """(unit, minimum, maximum, resolution) of a lane target, or ValueError when it is not automatable."""
    if target.kind == "insert":
        insert = _inserts(production).get(target.insert)
        if insert is None:
            raise ValueError(f"Automation targets unknown insert {target.insert}")
        resolution = PROCESSOR_PARAMETERS.get((insert.processor, target.parameter))
        if resolution is None:
            allowed = ", ".join(f"{p}.{q}" for p, q in PROCESSOR_PARAMETERS)
            raise ValueError(f"{insert.processor}.{target.parameter} is not a qualified automation parameter (qualified: {allowed})")
        from . import processors
        spec = processors.REGISTRY[insert.processor].parameters[target.parameter]
        return spec.unit, spec.minimum, spec.maximum, resolution
    entry = PARAMETERS.get((target.kind, target.parameter))
    if entry is None:
        raise ValueError(f"{target.kind}.{target.parameter} is not automatable")
    return entry


def validate(production):
    """Refuse lanes on unknown or unqualified targets, duplicate targets, unsorted points and out-of-range values."""
    lanes = getattr(production, "automation", None) or []
    ids, keys = set(), set()
    channels = {c.track: c for c in production.channels}
    buses = {b.id for b in production.buses}
    for lane in lanes:
        if lane.id in ids:
            raise ValueError(f"Duplicate automation lane {lane.id}")
        ids.add(lane.id)
        target = lane.target
        if target.key() in keys:
            raise ValueError(f"More than one lane automates {target.kind}.{target.parameter}")
        keys.add(target.key())
        if target.kind in {"channel", "send"} and target.track not in channels:
            raise ValueError(f"Automation targets Track {target.track}, which has no channel in this Production")
        if target.kind == "send" and target.send not in {s.id for s in channels[target.track].sends}:
            raise ValueError(f"Automation targets unknown send {target.send} of {target.track}")
        if target.kind == "bus" and target.bus not in buses:
            raise ValueError(f"Automation targets unknown bus {target.bus}")
        if target.kind == "master" and production.master.headroom != "none":
            raise ValueError("Master trim automation needs an explicit trim (headroom none)")
        unit, low, high, _ = range_of(production, target)
        beats = [point.beat for point in lane.points]
        if beats != sorted(beats):
            raise ValueError(f"Lane {lane.id}: points must be in beat order")
        for point in lane.points:
            if not (math.isfinite(point.value) and low <= point.value <= high):
                raise ValueError(f"Lane {lane.id}: {point.value} is outside {low}..{high} {unit}; Mia does not clamp values")


def index(production):
    """Lanes by target key."""
    return {lane.target.key(): lane for lane in (getattr(production, "automation", None) or [])}


def lanes_for_channel(production, track):
    """The lanes a Track's channel stage reads (its fader and its inserts), in a stable JSON form."""
    channel = next((c for c in production.channels if c.track == track), None)
    inserts = {i.id for i in channel.inserts} if channel else set()
    return [lane.model_dump(mode="json") for lane in (getattr(production, "automation", None) or [])
            if (lane.target.kind == "channel" and lane.target.track == track)
            or (lane.target.kind == "insert" and lane.target.insert in inserts)]


def control(lane, frames, rate, tempo, *, logarithmic=False):
    """The per-sample control signal of a lane (float64, `frames` long)."""
    from .timemap import frame_beats
    beats = frame_beats(frames, rate, tempo)
    xs = np.array([p.beat for p in lane.points], dtype=np.float64)
    ys = np.array([p.value for p in lane.points], dtype=np.float64)
    if logarithmic:
        ys = np.log(ys)
    if lane.interpolation == "step":
        positions = np.searchsorted(xs, beats, side="right") - 1
        values = ys[np.clip(positions, 0, len(ys) - 1)]
    else:
        values = np.interp(beats, xs, ys)
    width = int(round(lane.smoothing_ms / 1000 * rate))
    if width > 1:
        pad = width // 2
        padded = np.concatenate([np.full(pad, values[0]), values, np.full(width - pad - 1, values[-1])])
        kernel = np.cumsum(np.concatenate([[0.0], padded]))
        values = (kernel[width:] - kernel[:-width]) / width
    return np.exp(values) if logarithmic else values


def gain_envelope(lane, frames, rate, tempo):
    return (10 ** (control(lane, frames, rate, tempo) / 20)).astype(np.float32)


def apply_insert(insert, lane, signal, rate, tempo):
    """Run one insert whose parameter is automated."""
    from . import processors
    frames = signal.shape[1]
    if insert.processor == "gain":
        return (signal * gain_envelope(lane, frames, rate, tempo)).astype(np.float32)
    values = processors.resolve(insert.processor, insert.parameters)
    cutoff = control(lane, frames, rate, tempo, logarithmic=True)
    import pedalboard
    cls = {"highpass": pedalboard.HighpassFilter, "lowpass": pedalboard.LowpassFilter}[insert.processor]
    plugin = cls(cutoff_frequency_hz=values["cutoff_hz"])
    out = np.empty_like(signal)
    for start in range(0, frames, BLOCK):
        plugin.cutoff_frequency_hz = float(cutoff[start])
        out[:, start:start + BLOCK] = plugin.process(signal[:, start:start + BLOCK], rate, reset=False)
    return out
