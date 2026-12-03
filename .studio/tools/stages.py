# SPDX-License-Identifier: GPL-3.0-or-later
"""Production stage identities (Mia 0.10, M2).

Every production stage has two identities:

* a **request key**: the digest of everything the stage reads (its parameters, the exact artifact identities of
  its inputs, its implementation and the runtime it runs on), known before the stage runs; and
* an **artifact**: the decoded-PCM identity (``tools.pcm``) of what it actually produced.

A realization request is not its artifact: a sung phrase synthesized without a retained take may produce
different PCM for the same request, so its realization class is ``synthesized`` and the stochastic cache is never
evidence the way a retained take is. Downstream stages name their inputs by artifact digest, never by request,
so a stage's request key changes exactly when the audio it consumes changes.

These records are evidence only; they do not change any signal. Stage reuse (M5) builds on them.
"""
import hashlib
import importlib.metadata
import inspect
import json

from .pcm import identity

VERSION = 1
# Explicit stage implementation versions; bump on an intentional signal change. The code digest below also
# changes the identity whenever the implementing functions change, intentionally or not.
IMPLEMENTATION = {"realize": "legacy-1", "channel": "legacy-1", "send": "1", "bus": "legacy-1", "mix": "legacy-1",
                  "master": "legacy-1", "loudness": "legacy-1", "delivery": "legacy-1"}
MIX_FIELDS = {"name", "bus", "gain_db", "pan", "effects", "expression", "gain_curve"}
RUNTIME_PACKAGES = ("dawdreamer", "pedalboard", "numpy", "scipy", "soundfile")


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":"), default=str).encode()).hexdigest()


def code(*functions):
    """Digest of the implementing source code of a stage."""
    return hashlib.sha256("\n".join(inspect.getsource(f) for f in functions).encode()).hexdigest()


DSP_FLAGS = ("sse4_2", "avx", "avx2", "fma", "avx512f", "avx512bw", "avx512dq", "avx512vl")


def dsp_target():
    """CPU vendor and vector extensions: Faust instruments are JIT-compiled by LLVM for the host CPU, so
    instrumental realizations are only sample-identical within one CPU class."""
    import platform
    vendor, flags = platform.machine(), set()
    try:
        for line in open("/proc/cpuinfo"):
            key, _, value = line.partition(":")
            if key.strip() == "vendor_id":
                vendor = value.strip()
            elif key.strip() == "flags":
                flags = set(value.split())
                break
    except OSError:
        pass
    return {"vendor": vendor, "flags": [flag for flag in DSP_FLAGS if flag in flags]}


def runtime(ffmpeg=None):
    versions = {"dsp_target": dsp_target()}
    for name in RUNTIME_PACKAGES:
        try:
            versions[name] = importlib.metadata.version(name)
        except importlib.metadata.PackageNotFoundError:
            versions[name] = None
    if ffmpeg is not None:
        with open(ffmpeg, "rb") as handle:
            versions["ffmpeg_sha256"] = hashlib.sha256(handle.read()).hexdigest()
    return versions


def _file_sha(path):
    try:
        with open(path, "rb") as handle:
            return hashlib.sha256(handle.read()).hexdigest()
    except (FileNotFoundError, IsADirectoryError, PermissionError):
        return None


def realization_request(p, track, duration, implementation, runtime_versions):
    """What a Track's realization reads: performed material and its sound source, never its mix controls."""
    from .audio_tracks import AudioExecutionTrack
    from .paths import resolve
    from .vocal import VocalTrack
    material = track.model_dump(mode="json", exclude=MIX_FIELDS, serialize_as_any=True)   # performed subclasses too
    source = {}
    if isinstance(track, VocalTrack):
        voice = next(v for v in p.voices if v.id == track.voice)
        source = {"kind": "vocal", "voice": voice.model_dump(mode="json")}
    elif isinstance(track, AudioExecutionTrack):
        source = {"kind": "audio"}            # clips carry their exact asset checksums
    else:
        instrument = next(i for i in p.instruments if i.id == track.instrument)
        source = {"kind": "instrumental", "instrument": instrument.model_dump(mode="json"),
                  "definition_sha256": _file_sha(resolve(instrument.path, p))}
    return digest({"stage": "realize", "material": material, "source": source, "tempo": p.tempo,
                   "sample_rate": p.sample_rate, "frames": round(duration * p.sample_rate), "seed": p.seed,
                   "implementation": implementation, "runtime": runtime_versions})


def realization_class(track, vocal_records=None, p=None):
    """deterministic (instrumental from a checksummed definition), recorded (Audio Clips), retained (every
    phrase replays a retained take), synthesized (may differ per run) or external (a plugin whose definition is
    not a single checksummed file; never reused)."""
    from .audio_tracks import AudioExecutionTrack
    from .paths import resolve
    from .vocal import VocalTrack
    if isinstance(track, AudioExecutionTrack):
        return "recorded"
    if isinstance(track, VocalTrack):
        if vocal_records is None:   # predicted before rendering from the selected takes
            return "retained" if track.phrases and all(ph.retained_take for ph in track.phrases) else "synthesized"
        rows = vocal_records
        return "retained" if rows and all(row.get("retained_take") for row in rows) else "synthesized"
    if p is not None:
        instrument = next(i for i in p.instruments if i.id == track.instrument)
        if _file_sha(resolve(instrument.path, p)) is None:
            return "external"
    return "deterministic"


def channel_parameters(track, channel):
    """What a channel stage reads besides its realization: the Performance level curve and the channel."""
    return {"gain_curve": getattr(track, "gain_curve", None), "channel": channel.model_dump(mode="json")}


class Recorder:
    """Collects stage records during one render."""

    def __init__(self, p, implementation_digests, runtime_versions, store=None):
        self.p = p
        self.store = store
        self.code = implementation_digests
        self.runtime = runtime_versions
        self.stages = []

    def implementation(self, kind):
        return {"version": IMPLEMENTATION[kind], "code": self.code[kind]}

    def artifact(self, stage_id):
        return next(stage["artifact"] for stage in self.stages if stage["id"] == stage_id)

    def request(self, kind, parameters, inputs):
        return digest({"stage": kind, "parameters": parameters, "implementation": self.implementation(kind),
                       "runtime": self.runtime, "inputs": [[name, self.artifact(name)["sha256"]] for name in inputs]})

    def add(self, stage_id, kind, signal, *, request=None, parameters=None, inputs=(), **extra):
        """Record a stage whose output is `signal` (channels, frames) or an existing PCM identity."""
        if request is None:
            request = self.request(kind, parameters, inputs)
        artifact = signal if isinstance(signal, dict) else identity(signal.T, self.p.sample_rate)
        record = {"id": stage_id, "kind": kind, "request": request, "artifact": artifact,
                  "inputs": list(inputs), "implementation": self.implementation(kind)}
        if parameters is not None:
            record["parameters"] = parameters
        record.update(extra)
        self.stages.append(record)
        return record

    def manifest(self):
        return {"version": VERSION, "runtime": self.runtime, "stages": self.stages}
