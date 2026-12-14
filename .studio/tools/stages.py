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
import os
import re
import sys
from pathlib import Path

from .pcm import identity

VERSION = 1
# Explicit stage implementation versions; bump on an intentional signal change. The code digest below also
# changes the identity whenever the implementing functions change, intentionally or not.
IMPLEMENTATION = {"realize": "legacy-1", "channel": "legacy-1", "send": "1", "bus": "legacy-1", "mix": "legacy-1",
                  "master": "legacy-1", "loudness": "legacy-1", "delivery": "legacy-1"}
MIX_FIELDS = {"name", "bus", "gain_db", "pan", "effects", "expression", "gain_curve"}
RUNTIME_PACKAGES = ("dawdreamer", "pedalboard", "numpy", "scipy", "soundfile")


def digest(value):
    from . import identity
    return identity.digest(value, allow_nan=True, default=str)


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
    except (FileNotFoundError, IsADirectoryError, PermissionError, NotADirectoryError):
        return None


class Unqualified(ValueError):
    """A realization whose complete input set cannot be established; it is never reused."""


_SFZ_TOKEN = re.compile(r'#include\s+"([^"]+)"|#define\s+(\$\w+)\s+(\S+)|<(\w+)>|'
                        r'([A-Za-z0-9_]+)=((?:(?!\s+[A-Za-z0-9_]+=|\s*<|\s*#).)*)', re.S)


def _sfz_files(definition):
    """Every file an SFZ definition reads: the definition, its #includes and every region sample, resolved as
    sfizz resolves them (relative to the top-level file, after `default_path` and `#define`). Built-in
    generators (`*sine`, `*noise`, ...) read no file. Unresolvable references raise Unqualified."""
    root = definition.parent
    files, defines, default_path, seen = {}, {}, "", set()

    def substitute(value):
        for name in sorted(defines, key=len, reverse=True):
            value = value.replace(name, defines[name])
        if "$" in value:
            raise Unqualified(f"SFZ variable not defined in {value!r}")
        return value.replace("\\", "/")

    def visit(file):
        nonlocal default_path
        file = file.resolve()
        if file in seen:
            raise Unqualified(f"SFZ #include cycle at {file.name}")
        seen.add(file)
        sha = _file_sha(file)
        if sha is None:
            raise Unqualified(f"SFZ file {file} is missing")
        files[str(file)] = sha
        text = re.sub(r"//[^\n]*", "", file.read_text(errors="replace"))
        header = None
        for token in _SFZ_TOKEN.finditer(text):
            include, define, defined, tag, key, value = token.groups()
            if include is not None:
                visit(root / substitute(include))
            elif define is not None:
                defines[define] = defined
            elif tag is not None:
                header = tag
            elif key == "default_path" and header == "control":
                default_path = substitute(value.strip())
            elif key == "sample":
                sample = substitute(value.strip())
                if sample.startswith("*"):
                    continue
                path = root / default_path / sample
                sha = _file_sha(path)
                if sha is None:
                    raise Unqualified(f"SFZ sample {sample!r} is missing")
                files[str(path.resolve())] = sha
        seen.discard(file)

    visit(definition)
    return files


_FAUST_IMPORT = re.compile(r'\b(import|library|component)\s*\(\s*"([^"]+)"\s*\)')


def faust_library_dir():
    """The Faust libraries bundled with DawDreamer, located without loading DawDreamer itself (#94: listing
    Instruments must not pull the native engine into the server)."""
    import importlib.util
    from pathlib import Path
    module = sys.modules.get("dawdreamer")
    origin = getattr(module, "__file__", None) or importlib.util.find_spec("dawdreamer").origin
    return Path(origin).parent / "faustlibraries"


def _faust_files(definition):
    """Every Faust source a DSP definition reads: the definition and the Faust libraries bundled with the
    DawDreamer runtime that it imports, transitively, by content. An import the runtime cannot resolve (DawDreamer
    does not search beside the DSP) and a `soundfile` primitive (audio Mia does not track) are Unqualified."""
    files, pending = {}, [definition.resolve()]
    libraries = faust_library_dir()
    while pending:
        file = pending.pop()
        if str(file) in files:
            continue
        sha = _file_sha(file)
        if sha is None:
            raise Unqualified(f"Faust source {file} is missing")
        files[str(file)] = sha
        text = re.sub(r"//[^\n]*|/\*.*?\*/", "", file.read_text(errors="replace"), flags=re.S)
        if re.search(r"\bsoundfile\s*\(", text) and file.parent != libraries:
            raise Unqualified(f"Faust soundfile in {file.name} reads audio outside the definition")
        for kind, name in _FAUST_IMPORT.findall(text):
            # DawDreamer resolves imports only in its bundled Faust library folder, never beside the DSP.
            for base in (libraries,):
                if (base / name).is_file():
                    pending.append((base / name).resolve())
                    break
            else:
                if kind == "import" and file.parent != libraries:
                    raise Unqualified(f"Faust import {name!r} cannot be resolved")
                # library() and component() load lazily, and so does everything a bundled library imports;
                # an absent one fails compilation if used. Its absence is part of the identity.
                files[f"missing:{name}"] = None
    return files


def sfizz_library():
    """The native sfizz library the renderer loads (tools.sfizz), or None when it cannot be identified."""
    from .sfizz import library_path
    return library_path()


_DEPENDENCY_CACHE = {}


def _stamp(names):
    """Cheap change detection for cached dependency sets (a missing library is stamped by its absence)."""
    return [(name, (faust_library_dir() / name[8:]).is_file() if name.startswith("missing:") else _mtime(name))
            for name in names]


def definition_dependencies(instrument, p):
    """Content identity of everything an Instrument's realization reads besides the performed material:
    {"files": {relative path: sha256}, "engine": {...}}. Raises Unqualified when it cannot be established."""
    from .paths import resolve, key as workspace_key
    if instrument.engine not in {"sfizz", "faust"}:
        raise Unqualified(f"{instrument.engine} plugin state is not a checksummed definition")
    definition = resolve(instrument.path, p)
    key = (instrument.engine, str(definition))
    cached = _DEPENDENCY_CACHE.get(key)
    if cached is not None and _stamp(cached[0]) == cached[1]:
        files = cached[2]
    else:
        found = _sfz_files(definition) if instrument.engine == "sfizz" else _faust_files(definition)

        def label(name):
            if name.startswith("missing:"):
                return name
            path = Path(name)
            try:
                return workspace_key(path, runtime=False)
            except ValueError:
                pass
            try:
                return "faust:" + path.relative_to(faust_library_dir()).as_posix()
            except ValueError:
                return path.as_posix()
        files = {label(name): sha for name, sha in sorted(found.items())}
        _DEPENDENCY_CACHE[key] = (list(found), _stamp(found), files)
    engine = {}
    if instrument.engine == "sfizz":
        library = sfizz_library()
        if library is None:
            raise Unqualified("The native sfizz library cannot be identified")
        engine = {"sfizz_library_sha256": _library_sha(library)}
    return {"files": files, "engine": engine}


_LIBRARY_SHA = {}


def _library_sha(path):
    stamp = _mtime(str(path))
    cached = _LIBRARY_SHA.get(str(path))
    if cached is None or cached[0] != stamp:
        cached = _LIBRARY_SHA[str(path)] = (stamp, _file_sha(path))
    return cached[1]


def _mtime(name):
    try:
        status = os.stat(name)
        return (status.st_mtime_ns, status.st_size, status.st_ino)
    except OSError:
        return None


def realization_request(p, track, duration, implementation, runtime_versions):
    """What a Track's realization reads: performed material and its sound source, never its mix controls.
    An instrumental source includes the content of every file its definition reads (SFZ includes and samples,
    Faust imports) and the native engine library; a source whose inputs cannot be established is recorded as
    unqualified and is never reused."""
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
    elif next(i for i in p.instruments if i.id == track.instrument).engine == "graph":
        # Native Graph Instrument (0.13): the effective graph, generated programs, binding and execution contract.
        from .native_instruments import program_identity
        instrument = next(i for i in p.instruments if i.id == track.instrument)
        source = {"kind": "native-graph", **program_identity(p, instrument)}
        implementation = native_implementation()
    else:
        instrument = next(i for i in p.instruments if i.id == track.instrument)
        source = {"kind": "instrumental", "instrument": instrument.model_dump(mode="json"),
                  "definition_sha256": _file_sha(resolve(instrument.path, p))}
        try:
            source["dependencies"] = definition_dependencies(instrument, p)
        except Unqualified as error:
            source["unqualified"] = str(error)
        if instrument.engine == "faust":
            # The engine that compiles and runs the program (#103): a host, libfaust or LLVM change is a new request.
            from . import faust_host
            source["faust_host"] = faust_host.identity()
        elif instrument.engine == "sfizz":
            # The Rust sfizz host is a new identity (#124, D2); the ctypes adapter keeps the historical request.
            from . import sfizz
            sfizz_host = sfizz.identity()
            if sfizz_host is not None:
                source["sfizz_host"] = sfizz_host
    request = {"stage": "realize", "material": material, "source": source, "tempo": p.tempo,
               "sample_rate": p.sample_rate, "frames": round(duration * p.sample_rate), "seed": p.seed,
               "implementation": implementation, "runtime": runtime_versions}
    # A Tempo Map adds its identity; constant tempo keeps the historical request. Meter never enters: relabelling
    # bars moves no sound, so a meter-only edit reuses every realization.
    from .timemap import TimeMap
    tempo_map = TimeMap.of(p).tempo_identity()
    if tempo_map is not None:
        request["tempo_map"] = tempo_map
    return digest(request)


def native_implementation():
    """Implementation identity of native Graph Instrument realizations: their own modules' source."""
    from . import native_graph, native_instruments, native_primitives, native_voices, timemap
    from .studio import render_frames
    from . import faust_host
    return {"version": 1, "code": code(native_graph, native_instruments, native_primitives, native_voices, timemap,
                                       render_frames, faust_host),
            "faust": faust_host.identity()}


def unqualified_reason(track, p):
    """Why an instrumental realization cannot be reused, or None."""
    from .audio_tracks import AudioExecutionTrack
    from .vocal import VocalTrack
    if isinstance(track, (AudioExecutionTrack, VocalTrack)) or p is None:
        return None
    instrument = next(i for i in p.instruments if i.id == track.instrument)
    if instrument.engine == "graph":
        return None   # every input is the checksummed graph bundle and the score; repeatability is qualified
    try:
        definition_dependencies(instrument, p)
    except Unqualified as error:
        return str(error)
    return None


def realization_class(track, vocal_records=None, p=None):
    """deterministic (instrumental, every input file checksummed and the engine qualified as repeatable),
    recorded (Audio Clips), retained (every phrase replays a retained take), synthesized (may differ per run)
    or external (a plugin, or a definition whose complete inputs cannot be established; never reused)."""
    from .audio_tracks import AudioExecutionTrack
    from .vocal import VocalTrack
    if isinstance(track, AudioExecutionTrack):
        return "recorded"
    if isinstance(track, VocalTrack):
        if vocal_records is None:   # predicted before rendering from the selected takes
            return "retained" if track.phrases and all(ph.retained_take for ph in track.phrases) else "synthesized"
        rows = vocal_records
        return "retained" if rows and all(row.get("retained_take") for row in rows) else "synthesized"
    if p is not None and unqualified_reason(track, p) is not None:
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
