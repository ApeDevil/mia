# SPDX-License-Identifier: GPL-3.0-or-later
"""Registry version 2: typed primitives for stereo and playable Sound Graphs.

Version 1 (tools/sound_primitives.py) stays the fixed-duration mono preview contract and is never changed. Version 2
contains every version-1 primitive with its exact Faust mapping and adds typed musical inputs, gated envelopes,
pitched oscillators, resonant filters, stereo routing and the voice boundary.

Signal domains are explicit and connections are typed:

* ``audio``: one channel of audio-rate signal.
* ``stereo``: a left/right pair of audio-rate signals (left first).
* ``control``: a bounded normalized control signal evaluated at the audio rate. Its range is declared.
* ``frequency``: a physical frequency in hertz supplied by the note (per voice).
* ``gate``: 1 while a note is held, 0 otherwise (per voice).

Scope: ``voice`` nodes run once per sounding voice, ``global`` nodes once per Instrument. A node is per voice when
it is a musical input or reads a per-voice signal. Per-voice audio reaches global processing only through a Voice
mix node; otherwise voices are summed at the output. Templates name parameters and input ports in braces; a stereo
input ``x`` is spelled ``{x_l}``/``{x_r}``. ``{onset}`` (1 on a note's first frame), ``{velocity}`` (held note
velocity 0..1), ``{beat}`` (quarter-note position from the TimeMap) and ``graphTime`` (elapsed seconds) are
supplied by the compiler. No authored text becomes Faust code.
"""
from dataclasses import dataclass, field, replace

from .sound_primitives import REGISTRY as VERSION_1, Parameter

VERSION = 2
DOMAINS = ("audio", "stereo", "control", "frequency", "gate")


@dataclass(frozen=True)
class NativePrimitive:
    label: str
    category: str
    output: str
    faust: str | tuple[str, str]
    parameters: dict[str, Parameter] = field(default_factory=dict)
    inputs: tuple[tuple[str, str], ...] = ()
    control_range: tuple[float, float] | None = None
    scope: str = "derived"          # "voice" for musical inputs, "boundary" for Voice mix, else from inputs
    uses: tuple[str, ...] = ()      # compiler-supplied signals: onset, velocity, beat
    description: str = ""
    # Release horizon after note-off (parameter name in seconds or beats) or a trigger length after onset.
    release: str | None = None
    trigger: tuple[str, ...] = ()
    pitch_range: str | None = None  # "oscillator" or "filter": checked against the notes before rendering


def _from_version_1(key, primitive):
    output = "audio" if primitive.control_range is None else "control"
    inputs = tuple((port, "audio") for port in primitive.inputs)
    return NativePrimitive(primitive.label, primitive.category, output, primitive.faust, primitive.parameters, inputs,
                           primitive.control_range, description="Version-1 primitive with its unchanged Faust mapping.")


SECONDS = lambda label, description, default, low=.001, high=10: Parameter(label, description, "s", low, high, default, "log")
BEATS = lambda label, description, default: Parameter(label, description, "beats", .001, 64, default, "log")
RATIO = Parameter("Ratio", "Multiple of the note frequency", "ratio", .125, 16, 1, "log")
DETUNE = Parameter("Detune", "Offset from the ratio in cents", "cents", -1200, 1200, 0, modulatable=True)
CUTOFF = Parameter("Cutoff", "Corner or centre frequency of the filter", "Hz", 20, 18000, 1200, "log", True)
Q = Parameter("Resonance", "Quality factor of the two-pole filter (0.707 is no peak)", "Q", .5, 20, .707, "log", True)
PAN = Parameter("Pan", "Position from left (-1) to right (1)", "position", -1, 1, 0, modulatable=True)
PITCHED = "{pitch} * {ratio} * pow(2.0, {detune} / 1200.0)"

NATIVE = {key: _from_version_1(key, primitive) for key, primitive in VERSION_1.items()}
# Version-1 one-pole filters as topology-preserving one-poles: the same bilinear response, with a state reset at
# a voice's onset so every note starts from rest even when its slot is reused at once.
NATIVE["low-pass"] = replace(NATIVE["low-pass"], faust="{input} : onePole(0, {cutoff}, {reset})",
                             description="One-pole low-pass (bilinear, as version 1), reset at each voice onset.")
NATIVE["high-pass"] = replace(NATIVE["high-pass"], faust="{input} : onePole(1, {cutoff}, {reset})",
                              description="One-pole high-pass (bilinear, as version 1), reset at each voice onset.")
NATIVE.update({
    # Musical inputs (per voice) ---------------------------------------------------------------------------------
    "note-pitch": NativePrimitive("Note pitch", "input", "frequency", "pitchIn", scope="voice",
                                  description="Frequency of the note in Hz: 440 x 2^((key - 69) / 12), including the "
                                              "note's pitch deviation, bend and vibrato from the Performance."),
    "note-gate": NativePrimitive("Note gate", "input", "gate", "gateIn", scope="voice",
                                 description="1 from note-on to note-off, then 0 during the release."),
    "note-velocity": NativePrimitive("Note velocity", "input", "control", "velocityIn", scope="voice",
                                     control_range=(0, 1),
                                     description="Velocity of the note, 0..1, held through its release. The "
                                                 "Instrument's velocity curve is applied before the graph."),
    "note-expression": NativePrimitive("Note expression", "input", "control", "expressionIn", scope="voice",
                                       control_range=(0, 1),
                                       description="Continuous per-note timbre expression 0..1 from the Performance "
                                                   "(timbre curves); the Instrument's resting value otherwise."),
    # Gated envelopes (per voice through their gate) -----------------------------------------------------------
    "adsr": NativePrimitive("ADSR envelope", "envelope", "control",
                            "adsrEnv({attack}, {decay}, {sustain}, {release}, {gate})", {
                                "attack": SECONDS("Attack", "Seconds from the current level to 1", .01),
                                "decay": SECONDS("Decay", "Seconds from 1 to the sustain level", .2),
                                "sustain": Parameter("Sustain", "Level held while the gate is open", "ratio", 0, 1, .7),
                                "release": SECONDS("Release", "Seconds from the level at note-off to 0", .3),
                            }, (("gate", "gate"),), (0, 1), release="release",
                            description="Linear segments in elapsed seconds. A new note starts the attack from the "
                                        "current level; note-off releases from the current level."),
    "adsr-beats": NativePrimitive("ADSR envelope (beats)", "envelope", "control",
                                  "adsrBeats({attack}, {decay}, {sustain}, {release}, {gate}, beat)", {
                                      "attack": BEATS("Attack", "Quarter-note beats from the current level to 1", .25),
                                      "decay": BEATS("Decay", "Quarter-note beats from 1 to the sustain level", 1),
                                      "sustain": Parameter("Sustain", "Level held while the gate is open", "ratio", 0, 1, .7),
                                      "release": BEATS("Release", "Quarter-note beats from the level at note-off to 0", 1),
                                  }, (("gate", "gate"),), (0, 1), uses=("beat",), release="release",
                                  description="Linear segments measured in quarter-note beats through the TimeMap, so "
                                              "their elapsed duration follows tempo changes."),
    "trigger-ad": NativePrimitive("Triggered attack-decay", "envelope", "control",
                                  "triggerAD({attack}, {decay}, {gate})", {
                                      "attack": SECONDS("Attack", "Seconds from 0 to 1 after note-on", .002, .0005, 4),
                                      "decay": SECONDS("Decay", "Seconds from 1 back to 0", .2, .001, 10),
                                  }, (("gate", "gate"),), (0, 1), trigger=("attack", "decay"),
                                  description="Percussive: starts at each note-on and ignores note-off."),
    # Pitched sources (per voice; the phase restarts at every note-on) ----------------------------------------------
    "pitched-sine": NativePrimitive("Pitched sine", "generator", "audio",
                                    f"sin(2.0 * ma.PI * phasor({PITCHED}, {{onset}}))",
                                    {"ratio": RATIO, "detune": DETUNE}, (("pitch", "frequency"),), uses=("onset",),
                                    pitch_range="oscillator"),
    "pitched-saw": NativePrimitive("Pitched sawtooth", "generator", "audio", f"blepSaw({PITCHED}, {{onset}})",
                                   {"ratio": RATIO, "detune": DETUNE}, (("pitch", "frequency"),), uses=("onset",),
                                   pitch_range="oscillator", description="PolyBLEP alias-suppressed sawtooth."),
    "pitched-pulse": NativePrimitive("Pitched pulse", "generator", "audio", f"blepPulse({PITCHED}, {{width}}, {{onset}})",
                                     {"ratio": RATIO, "detune": DETUNE,
                                      "width": Parameter("Duty cycle", "Fraction of a period held high", "ratio", .05, .95, .5,
                                                         modulatable=True)},
                                     (("pitch", "frequency"),), uses=("onset",), pitch_range="oscillator",
                                     description="PolyBLEP alias-suppressed pulse; 0.5 is a square."),
    "pitched-triangle": NativePrimitive("Pitched triangle", "generator", "audio",
                                        f"(1.0 - 4.0 * abs(phasor({PITCHED}, {{onset}}) - 0.5))",
                                        {"ratio": RATIO, "detune": DETUNE}, (("pitch", "frequency"),), uses=("onset",),
                                        pitch_range="oscillator",
                                        description="Naive triangle: its harmonics fall 12 dB per octave."),
    "phase-mod-sine": NativePrimitive("Phase-modulated sine", "generator", "audio",
                                      f"sin(2.0 * ma.PI * phasor({PITCHED}, {{onset}}) + {{index}} * {{modulator}})",
                                      {"ratio": RATIO, "detune": DETUNE,
                                       "index": Parameter("Index", "Peak phase deviation per unit of modulator", "radians",
                                                          0, 12, 1, modulatable=True)},
                                      (("pitch", "frequency"), ("modulator", "audio")), uses=("onset",),
                                      pitch_range="oscillator",
                                      description="Audio-rate phase modulation (the FM of most synthesizers). Sidebands "
                                                  "above the Nyquist frequency alias; the index is not limited for that."),
    "voice-noise": NativePrimitive("Note noise", "generator", "audio", "voiceNoise(int({seed}), {onset})", {
        "seed": Parameter("Random seed", "Start state of the generator at every note-on", "integer", 1, 65535, 1,
                          data_type="integer"),
    }, uses=("onset",), description="White noise that restarts its seeded sequence at each note-on, so a note "
                                    "sounds the same wherever it is allocated."),
    "note-lfo": NativePrimitive("Note LFO", "modulator", "control", "sin(2.0 * ma.PI * phasor({rate}, {onset}))", {
        "rate": Parameter("Rate", "Cycles per second", "Hz", .01, 30, 5, "log"),
    }, control_range=(-1, 1), uses=("onset",), description="Sine whose phase restarts at each note-on."),
    "beat-lfo": NativePrimitive("Beat LFO", "modulator", "control", "sin(2.0 * ma.PI * ({cycles} * beat + {phase}))", {
        "cycles": Parameter("Cycles per beat", "Cycles per quarter-note beat", "cycles/beat", .0625, 16, 1, "log"),
        "phase": Parameter("Phase", "Phase at beat 0, in cycles", "cycles", 0, 1, 0),
    }, control_range=(-1, 1), uses=("beat",),
                               description="Tempo-synchronized: a function of the quarter-note position, so it follows "
                                           "every Tempo Map change. A meter change does not move it."),
    # Processors ----------------------------------------------------------------------------------------------------
    "vca": NativePrimitive("VCA", "processor", "audio", "{input} * {level}", inputs=(("input", "audio"), ("level", "control")),
                           description="Multiplies audio by a control signal (an envelope, velocity or LFO)."),
    "ring": NativePrimitive("Ring modulator", "processor", "audio", "{left} * {right}",
                            inputs=(("left", "audio"), ("right", "audio")), description="Product of two audio signals."),
    "resonant-low-pass": NativePrimitive("Resonant low-pass", "processor", "audio", "{input} : svf(0, {cutoff}, {q}, {reset})",
                                         {"cutoff": CUTOFF, "q": Q}, (("input", "audio"),)),
    "resonant-high-pass": NativePrimitive("Resonant high-pass", "processor", "audio",
                                          "{input} : svf(2, {cutoff}, {q}, {reset})", {"cutoff": CUTOFF, "q": Q},
                                          (("input", "audio"),)),
    "band-pass": NativePrimitive("Band-pass", "processor", "audio", "{input} : svf(1, {cutoff}, {q}, {reset})",
                                 {"cutoff": CUTOFF, "q": Q}, (("input", "audio"),)),
    "tracked-low-pass": NativePrimitive("Key-tracked low-pass", "processor", "audio",
                                        "{input} : svf(0, {pitch} * {ratio} * pow(2.0, {octaves}), {q}, {reset})", {
                                            "ratio": Parameter("Ratio", "Cutoff as a multiple of the note frequency", "ratio",
                                                               .5, 32, 4, "log"),
                                            "octaves": Parameter("Octaves", "Offset of the cutoff in octaves", "octaves",
                                                                 -6, 6, 0, modulatable=True),
                                            "q": Q,
                                        }, (("input", "audio"), ("pitch", "frequency")), pitch_range="filter",
                                        description="Cutoff follows the note; an envelope can sweep it in octaves."),
    # Stereo --------------------------------------------------------------------------------------------------------
    "pan": NativePrimitive("Pan", "stereo", "stereo", ("{input} * cos(({pan} + 1.0) * ma.PI / 4.0)",
                                                       "{input} * sin(({pan} + 1.0) * ma.PI / 4.0)"),
                           {"pan": PAN}, (("input", "audio"),),
                           description="Places a mono source with the constant-power (sine/cosine) law: -3 dB per "
                                       "side at the centre. Only for mono sources."),
    "stereo-join": NativePrimitive("Stereo join", "stereo", "stereo", ("{left}", "{right}"),
                                   inputs=(("left", "audio"), ("right", "audio")),
                                   description="Two independent mono signals become the left and right channels."),
    "stereo-left": NativePrimitive("Left channel", "stereo", "audio", "{input_l}", inputs=(("input", "stereo"),)),
    "stereo-right": NativePrimitive("Right channel", "stereo", "audio", "{input_r}", inputs=(("input", "stereo"),)),
    "stereo-to-mono": NativePrimitive("Stereo to mono", "stereo", "audio", "({input_l} + {input_r}) * 0.5",
                                      inputs=(("input", "stereo"),), description="Mean of left and right."),
    "stereo-mix": NativePrimitive("Stereo mix", "stereo", "stereo", ("{left_l} + {right_l}", "{left_r} + {right_r}"),
                                  inputs=(("left", "stereo"), ("right", "stereo")), description="Channel-wise sum."),
    "stereo-gain": NativePrimitive("Stereo gain", "stereo", "stereo",
                                   ("{input_l} * pow(10.0, {decibels} / 20.0)", "{input_r} * pow(10.0, {decibels} / 20.0)"),
                                   {"decibels": Parameter("Gain", "Decibel change of both channels", "dB", -96, 6, 0,
                                                          modulatable=True)}, (("input", "stereo"),)),
    "balance": NativePrimitive("Balance", "stereo", "stereo",
                               ("{input_l} * min(1.0, 1.0 - {balance})", "{input_r} * min(1.0, 1.0 + {balance})"),
                               {"balance": Parameter("Balance", "Attenuates the opposite channel linearly", "position", -1, 1, 0,
                                                     modulatable=True)}, (("input", "stereo"),),
                               description="The Production linear balance law for a stereo signal."),
    "stereo-width": NativePrimitive("Stereo width", "stereo", "stereo",
                                    ("({input_l} + {input_r}) * 0.5 + ({input_l} - {input_r}) * 0.5 * {width}",
                                     "({input_l} + {input_r}) * 0.5 - ({input_l} - {input_r}) * 0.5 * {width}"),
                                    {"width": Parameter("Width", "Side level: 0 is mono, 1 unchanged, 2 doubled", "ratio", 0, 2, 1,
                                                        modulatable=True)}, (("input", "stereo"),),
                                    description="Mid/side: keeps the mid and scales the side."),
    "stereo-low-pass": NativePrimitive("Stereo resonant low-pass", "stereo", "stereo",
                                       ("{input_l} : svf(0, {cutoff}, {q}, {reset})", "{input_r} : svf(0, {cutoff}, {q}, {reset})"),
                                       {"cutoff": CUTOFF, "q": Q}, (("input", "stereo"),),
                                       description="The same filter on each channel independently."),
    # Voice boundary --------------------------------------------------------------------------------------------------
    "voice-mix": NativePrimitive("Voice mix", "voice", "audio", "{input}", inputs=(("input", "audio"),), scope="boundary",
                                 description="Sums every voice at unity gain; processing after it runs once."),
    "voice-mix-stereo": NativePrimitive("Voice mix (stereo)", "voice", "stereo", ("{input_l}", "{input_r}"),
                                        inputs=(("input", "stereo"),), scope="boundary",
                                        description="Sums every voice's left and right channels at unity gain."),
})

# Faust helpers, defined once per program. Every helper is part of the compiler contract.
HELPERS = """svf(mode, fc, q, reset) = (step ~ (_, _)) : (!, !, _, _, _) : out
with {
  g = tan(ma.PI * min(fc, 0.49 * ma.SR) / ma.SR);
  k = 1.0 / q;
  a1 = 1.0 / (1.0 + g * (g + k));
  a2 = g * a1;
  a3 = g * a2;
  step(s1, s2, x) = 2.0 * v1 - c1, 2.0 * v2 - c2, v2, v1, x - k * v1 - v2
  with { c1 = s1 * (1.0 - reset); c2 = s2 * (1.0 - reset); v3 = x - c2; v1 = a1 * c1 + a2 * v3; v2 = c2 + a2 * c1 + a3 * v3; };
  out(lp, bp, hp) = ba.selectn(3, mode, lp, k * bp, hp);
};
onePole(mode, fc, reset) = (step ~ _) : (!, _)
with {
  g = tan(ma.PI * min(fc, 0.49 * ma.SR) / ma.SR);
  G = g / (1.0 + g);
  step(s, x) = lp + v, ba.if(mode == 0, lp, x - lp)
  with { c = s * (1.0 - reset); v = (x - c) * G; lp = v + c; };
};
phasor(f, reset) = (+(f / ma.SR) : ma.frac) ~ (*(1.0 - reset));
elapsedFrames(reset) = (+(1.0) : *(1.0 - reset)) ~ _;
rising(g) = (g > 0.5) * (g' <= 0.5);
falling(g) = (g <= 0.5) * (g' > 0.5);
blep(t, dt) = ba.if(t < dt, 2.0 * (t / dt) - (t / dt) * (t / dt) - 1.0,
              ba.if(t > 1.0 - dt, ((t - 1.0) / dt) * ((t - 1.0) / dt) + 2.0 * ((t - 1.0) / dt) + 1.0, 0.0));
blepSaw(f, reset) = 2.0 * p - 1.0 - blep(p, f / ma.SR) with { p = phasor(f, reset); };
blepPulse(f, w, reset) = ba.if(p < w, 1.0, -1.0) + blep(p, f / ma.SR) - blep(ma.frac(p + 1.0 - w), f / ma.SR)
    with { p = phasor(f, reset); };
voiceNoise(seed, reset) = state / 2147483647.0 with {
    state = (lcg : ba.if(reset, seed * 1103515245 + 12345, _)) ~ _;
    lcg(x) = x * 1103515245 + 12345;
};
adsrEnv(a, d, s, r, g) = loop ~ _ with {
    loop(previous) = ba.if(g > 0.5, held, released) with {
        t = elapsedFrames(rising(g)) / ma.SR;
        start = ba.sAndH(rising(g), previous);
        held = ba.if(t < a, start + (1.0 - start) * t / a, max(s, 1.0 - (1.0 - s) * (t - a) / d));
        tr = elapsedFrames(falling(g)) / ma.SR;
        level = ba.sAndH(falling(g), previous);
        released = max(0.0, level * (1.0 - tr / r));
    };
};
adsrBeats(a, d, s, r, g, b) = loop ~ _ with {
    loop(previous) = ba.if(g > 0.5, held, released) with {
        t = b - ba.sAndH(rising(g), b);
        start = ba.sAndH(rising(g), previous);
        held = ba.if(t < a, start + (1.0 - start) * t / a, max(s, 1.0 - (1.0 - s) * (t - a) / d));
        tr = b - ba.sAndH(falling(g), b);
        level = ba.sAndH(falling(g), previous);
        released = max(0.0, level * (1.0 - tr / r));
    };
};
triggerAD(a, d, g) = max(0.0, min(t / a, 1.0 - (t - a) / d)) with { t = elapsedFrames(rising(g)) / ma.SR; };
"""
