# SPDX-License-Identifier: GPL-3.0-or-later
"""Trusted Faust mappings for the version-one sound construction registry."""
from dataclasses import dataclass, field


@dataclass(frozen=True)
class Parameter:
    label: str
    description: str
    unit: str
    minimum: float
    maximum: float
    default: float
    mapping: str = "linear"
    modulatable: bool = False
    data_type: str = "number"


@dataclass(frozen=True)
class Primitive:
    label: str
    category: str
    faust: str
    parameters: dict[str, Parameter] = field(default_factory=dict)
    inputs: tuple[str, ...] = ()
    control_range: tuple[float, float] | None = None


FREQUENCY = Parameter("Frequency", "Cycles per second at the oscillator", "Hz", 20, 8000, 220, "log", True)
CUTOFF = Parameter("Cutoff", "Corner frequency for the one-pole filter", "Hz", 20, 18000, 1200, "log", True)
TIME = Parameter("Duration", "Elapsed time to complete the ramp", "s", .002, 8, 1, "log")
REGISTRY = {
    "sine": Primitive("Sine", "generator", "os.osc({frequency})", {"frequency": FREQUENCY}),
    "triangle": Primitive("Triangle", "generator", "os.triangle({frequency})", {"frequency": FREQUENCY}),
    "saw": Primitive("Sawtooth", "generator", "os.sawtooth({frequency})", {"frequency": FREQUENCY}),
    "square": Primitive("Square", "generator", "os.square({frequency})", {"frequency": FREQUENCY}),
    "pulse": Primitive("Pulse", "generator", "os.pulsetrain({frequency}, {width})", {
        "frequency": FREQUENCY, "width": Parameter("Duty cycle", "Fraction of a period held high", "ratio", .05, .95, .25, modulatable=True),
    }),
    "noise": Primitive("White noise", "generator", "no.noise_env(int({seed})).noise", {
        "seed": Parameter("Random seed", "Initial state of the Faust noise generator", "integer", 1, 65535, 1, data_type="integer"),
    }),
    "impulse": Primitive("Impulse", "generator", "float(ba.time == 0)"),
    "gain": Primitive("Gain", "processor", "{input} * pow(10.0, {decibels} / 20.0)", {
        "decibels": Parameter("Gain", "Decibel change in linear amplitude", "dB", -96, 6, -18, modulatable=True),
    }, ("input",)),
    "amplitude": Primitive("Amplitude", "processor", "{input} * {level}", {
        "level": Parameter("Amplitude", "Linear signal multiplier", "ratio", 0, 1, .2, modulatable=True),
    }, ("input",)),
    "mix": Primitive("Mix", "processor", "{left} + {right}", inputs=("left", "right")),
    "low-pass": Primitive("Low-pass", "processor", "{input} : fi.lowpass(1, {cutoff})", {"cutoff": CUTOFF}, ("input",)),
    "high-pass": Primitive("High-pass", "processor", "{input} : fi.highpass(1, {cutoff})", {"cutoff": CUTOFF}, ("input",)),
    "soft-clip": Primitive("Soft clip", "processor", "ma.tanh({input} * {drive}) * 0.5", {
        "drive": Parameter("Drive", "Linear gain into the saturator", "ratio", .1, 8, 1, "log", True),
    }, ("input",)),
    "constant": Primitive("Constant", "modulator", "{value}", {
        "value": Parameter("Value", "Constant bipolar control value", "normalized", -1, 1, 0),
    }, control_range=(-1, 1)),
    "lfo": Primitive("Sine LFO", "modulator", "os.osc({rate})", {
        "rate": Parameter("Rate", "Cycles per second of the control signal", "Hz", .01, 30, 2, "log"),
    }, control_range=(-1, 1)),
    "ramp": Primitive("Linear ramp", "modulator", "min(1.0, graphTime / {seconds})", {
        "seconds": TIME,
    }, control_range=(0, 1)),
    "attack-decay": Primitive("Attack and decay", "modulator",
        "max(0.0, min(graphTime / {attack}, 1.0 - (graphTime - {attack}) / {decay}))", {
            "attack": Parameter("Attack", "Time from zero to peak", "s", .002, 4, .02, "log"),
            "decay": Parameter("Decay", "Time from peak back to zero", "s", .002, 8, .25, "log"),
        }, control_range=(0, 1)),
}
