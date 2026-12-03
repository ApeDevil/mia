# SPDX-License-Identifier: GPL-3.0-or-later
"""Qualified processor registry for Productions (Mia 0.10, M4).

Every processor documents its parameters (unit, range, default), channel layout, bypass, latency, tail,
state and runtime. Latency was qualified on engaging signals (an impulse and a sine burst through each
processor in its engaged state); all registered processors report zero samples. ``legacy.*`` processors are
frozen reproductions of the 0.9 pipeline and stay sample-identical; new Productions use the others.

Pedalboard's ``Reverb`` adds its dry signal twice relative to ``dry_level`` (+6.02 dB at dry 1), so the
unity-dry insert reverb passes ``dry_level=0.5`` and the wet-only aux reverb passes ``dry_level=0``.
Pedalboard's ``Delay`` truncates seconds to whole frames; the delay here is specified in frames-exact
milliseconds by rounding to the nearest frame before calling it, and reports the realized time.
"""
from dataclasses import dataclass, field

import numpy as np


@dataclass(frozen=True)
class Parameter:
    unit: str
    minimum: float
    maximum: float
    default: float
    description: str = ""


@dataclass(frozen=True)
class Processor:
    name: str
    purpose: str
    parameters: dict
    build: object
    tail: str = "none"
    state: str = "stateless"
    latency_samples: int = 0
    channels: str = "stereo in, stereo out (each channel processed independently)"
    runtime: str = "pedalboard"
    frozen: bool = False
    notes: tuple = field(default_factory=tuple)

    def describe(self):
        return {"name": self.name, "purpose": self.purpose, "frozen": self.frozen, "channels": self.channels,
                "bypass": "a bypassed insert passes its input unchanged (bit-exact) and keeps its parameters",
                "latency_samples": self.latency_samples, "tail": self.tail, "state": self.state,
                "runtime": self.runtime, "notes": list(self.notes),
                "parameters": {key: {"unit": p.unit, "minimum": p.minimum, "maximum": p.maximum, "default": p.default,
                                     **({"description": p.description} if p.description else {})}
                               for key, p in self.parameters.items()}}


def _legacy_track_effects(values, rate):
    from pedalboard import HighpassFilter, LowpassFilter, Pedalboard, Reverb
    return Pedalboard([HighpassFilter(values["highpass"]), LowpassFilter(values["lowpass"]),
                       Reverb(room_size=values["room"], damping=.55, wet_level=values["reverb"],
                              dry_level=1 - values["reverb"], width=.85)])


def _legacy_compressor(values, rate):
    from pedalboard import Compressor, Pedalboard
    return Pedalboard([Compressor(threshold_db=values["threshold_db"], ratio=values["ratio"], attack_ms=30, release_ms=250)])


def _gain(values, rate):
    from pedalboard import Gain, Pedalboard
    return Pedalboard([Gain(gain_db=values["gain_db"])])


def _filter(kind):
    def build(values, rate):
        import pedalboard
        cls = {"highpass": pedalboard.HighpassFilter, "lowpass": pedalboard.LowpassFilter}[kind]
        return pedalboard.Pedalboard([cls(cutoff_frequency_hz=values["cutoff_hz"])])
    return build


def _eq(kind):
    def build(values, rate):
        import pedalboard
        cls = {"peak": pedalboard.PeakFilter, "low_shelf": pedalboard.LowShelfFilter, "high_shelf": pedalboard.HighShelfFilter}[kind]
        return pedalboard.Pedalboard([cls(cutoff_frequency_hz=values["cutoff_hz"], gain_db=values["gain_db"], q=values["q"])])
    return build


def _compressor(values, rate):
    from pedalboard import Compressor, Pedalboard
    return Pedalboard([Compressor(threshold_db=values["threshold_db"], ratio=values["ratio"],
                                  attack_ms=values["attack_ms"], release_ms=values["release_ms"])])


def _limiter(values, rate):
    from pedalboard import Limiter, Pedalboard
    return Pedalboard([Limiter(threshold_db=values["threshold_db"], release_ms=values["release_ms"])])


def _reverb(dry):
    def build(values, rate):
        from pedalboard import Pedalboard, Reverb
        return Pedalboard([Reverb(room_size=values["room_size"], damping=values["damping"], width=values["width"],
                                  wet_level=10 ** (values["wet_db"] / 20), dry_level=dry)])
    return build


def delay_frames(milliseconds, rate):
    return int(round(milliseconds * rate / 1000))


def _delay(values, rate):
    from pedalboard import Delay, Pedalboard
    frames = delay_frames(values["time_ms"], rate)
    # Pedalboard truncates seconds to frames; pass an exact frame count expressed in seconds plus half a frame.
    return Pedalboard([Delay(delay_seconds=(frames + .5) / rate, feedback=values["feedback"], mix=values["mix"])])


FREQUENCY = Parameter("Hz", 10, 20000, 1000)
Q = Parameter("Q", .1, 18, .707)
EQ_GAIN = Parameter("dB", -24, 24, 0)
REGISTRY = {p.name: p for p in [
    Processor("legacy.track_effects", "The 0.9 Track effect chain: high-pass, low-pass, then a reverb whose dry path is doubled.",
              {"highpass": Parameter("Hz", 10, 10000, 30), "lowpass": Parameter("Hz", 50, 20000, 18000),
               "reverb": Parameter("ratio", 0, 1, .1, "Wet level; the dry level is 1 − reverb, applied twice by the runtime"),
               "room": Parameter("ratio", 0, 1, .65)},
              _legacy_track_effects, tail="reverb decay, longer with room", state="reverb and filter state", frozen=True,
              notes=("Dry signal is +6.02 dB at reverb 0 and +5.1 dB at reverb 0.1 (Pedalboard Reverb dry doubling).",)),
    Processor("legacy.compressor", "The 0.9 master compressor (attack 30 ms, release 250 ms).",
              {"threshold_db": Parameter("dBFS", -200, 60, -18, "Unconstrained in 0.9; any finite authored value is accepted"),
               "ratio": Parameter("ratio", 1, 20, 1.3)},
              _legacy_compressor, state="envelope follower", frozen=True),
    Processor("gain", "Static gain.", {"gain_db": Parameter("dB", -80, 24, 0)}, _gain),
    Processor("highpass", "First-order high-pass filter (6 dB per octave).", {"cutoff_hz": Parameter("Hz", 10, 20000, 30)},
              _filter("highpass"), state="filter state"),
    Processor("lowpass", "First-order low-pass filter (6 dB per octave).", {"cutoff_hz": Parameter("Hz", 50, 20000, 18000)},
              _filter("lowpass"), state="filter state"),
    Processor("peak", "Peaking equalizer band.", {"cutoff_hz": FREQUENCY, "gain_db": EQ_GAIN, "q": Q}, _eq("peak"), state="filter state"),
    Processor("low_shelf", "Low shelving equalizer.", {"cutoff_hz": Parameter("Hz", 10, 20000, 200), "gain_db": EQ_GAIN, "q": Q},
              _eq("low_shelf"), state="filter state"),
    Processor("high_shelf", "High shelving equalizer.", {"cutoff_hz": Parameter("Hz", 10, 20000, 6000), "gain_db": EQ_GAIN, "q": Q},
              _eq("high_shelf"), state="filter state"),
    Processor("compressor", "Feed-forward compressor.",
              {"threshold_db": Parameter("dBFS", -60, 0, -18), "ratio": Parameter("ratio", 1, 20, 2),
               "attack_ms": Parameter("ms", .1, 500, 10), "release_ms": Parameter("ms", 1, 5000, 150)},
              _compressor, state="envelope follower"),
    Processor("limiter", "Peak limiter (not true-peak aware).",
              {"threshold_db": Parameter("dBFS", -30, 0, -1), "release_ms": Parameter("ms", 1, 2000, 100)},
              _limiter, state="envelope follower"),
    Processor("reverb", "Insert reverb with the dry signal at unity gain.",
              {"room_size": Parameter("ratio", 0, 1, .5), "damping": Parameter("ratio", 0, 1, .5),
               "width": Parameter("ratio", 0, 1, 1), "wet_db": Parameter("dB", -80, 0, -12)},
              _reverb(.5), tail="reverb decay, longer with room size", state="reverb state",
              notes=("Unity dry: dry_level 0.5 compensates the runtime's dry doubling.",)),
    Processor("reverb_wet", "Wet-only reverb for an aux return; the dry signal stays on its channel.",
              {"room_size": Parameter("ratio", 0, 1, .5), "damping": Parameter("ratio", 0, 1, .5),
               "width": Parameter("ratio", 0, 1, 1), "wet_db": Parameter("dB", -80, 12, 0)},
              _reverb(0.0), tail="reverb decay, longer with room size", state="reverb state"),
    Processor("delay", "Feedback delay with a dry/wet mix.",
              {"time_ms": Parameter("ms", 1, 2000, 250), "feedback": Parameter("ratio", 0, .95, .3),
               "mix": Parameter("ratio", 0, 1, .3)},
              _delay, tail="repeats decaying with feedback", state="delay line",
              notes=("The delay time is realized as a whole number of frames, rounded to nearest.",)),
]}


def resolve(processor, parameters):
    """Validated parameter values (defaults filled) for a registered processor."""
    spec = REGISTRY.get(processor)
    if spec is None:
        raise ValueError(f"Unknown processor {processor}. Known: {', '.join(sorted(REGISTRY))}")
    unknown = set(parameters) - set(spec.parameters)
    if unknown:
        raise ValueError(f"Processor {processor} has no parameter {', '.join(sorted(unknown))}")
    values = {}
    for key, parameter in spec.parameters.items():
        value = parameters.get(key, parameter.default)
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not np.isfinite(value):
            raise ValueError(f"{processor}.{key} must be a finite number")
        if not parameter.minimum <= value <= parameter.maximum:
            raise ValueError(f"{processor}.{key} = {value} is outside {parameter.minimum}..{parameter.maximum} {parameter.unit}; "
                             "Mia does not clamp values silently")
        values[key] = float(value)
    return values


def apply(processor, parameters, signal, rate):
    """Process (channels, frames) float32 audio through one processor from a fresh state."""
    board = REGISTRY[processor].build(resolve(processor, parameters), rate)
    return board(signal, rate)


def registry():
    return {name: spec.describe() for name, spec in sorted(REGISTRY.items())}


LINEAR = {"gain", "highpass", "lowpass", "peak", "low_shelf", "high_shelf"}
DYNAMICS = {"compressor", "limiter", "legacy.compressor"}


def response(processor, parameters=None, rate=48_000):
    """The processor's measured behaviour, for truthful visualization: it runs the actual processor.

    Linear processors: magnitude response (dB) at 48 log-spaced frequencies from the FFT of the impulse response.
    Dynamics: static transfer curve from steady 1 kHz sines (output level after 400 ms, in dBFS peak-equivalent).
    Reverbs, delay and the Legacy chain: energy decay of the impulse response in 20 ms windows over 3 s."""
    parameters = parameters or {}
    resolve(processor, parameters)
    if processor in LINEAR:
        n = 1 << 16
        x = np.zeros((2, n), np.float32)
        x[:, 0] = 1
        spectrum = np.abs(np.fft.rfft(apply(processor, parameters, x, rate)[0].astype(np.float64)))
        frequencies = np.geomspace(20, 20_000, 48)
        bins = np.clip(np.round(frequencies * n / rate).astype(int), 1, len(spectrum) - 1)
        return {"processor": processor, "kind": "frequency", "unit": "dB", "frequency_hz": frequencies.round(2).tolist(),
                "magnitude_db": (20 * np.log10(np.maximum(spectrum[bins], 1e-9))).round(3).tolist()}
    if processor in DYNAMICS:
        levels = np.arange(-60, 1, 3, dtype=float)
        t = np.arange(int(.5 * rate)) / rate
        out = []
        for level in levels:
            amplitude = 10 ** (level / 20)
            x = np.tile((amplitude * np.sin(2 * np.pi * 1000 * t)).astype(np.float32), (2, 1))
            y = apply(processor, parameters, x, rate)[0, int(.4 * rate):]
            rms = float(np.sqrt(np.mean(y.astype(np.float64) ** 2)))
            out.append(round(20 * np.log10(max(rms * np.sqrt(2), 1e-9)), 3))
        return {"processor": processor, "kind": "transfer", "unit": "dBFS", "input_db": levels.tolist(), "output_db": out,
                "signal": "1 kHz sine, steady state after 400 ms"}
    n = 3 * rate
    x = np.zeros((2, n), np.float32)
    x[:, 0] = 1
    y = apply(processor, parameters, x, rate)[0].astype(np.float64)
    window = int(.02 * rate)
    energy = [float(np.sum(y[i:i + window] ** 2)) for i in range(0, n, window)]
    return {"processor": processor, "kind": "decay", "unit": "dB", "window_ms": 20,
            "energy_db": [float(round(10 * np.log10(max(e, 1e-12)), 2)) for e in energy]}
