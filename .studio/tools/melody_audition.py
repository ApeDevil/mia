# SPDX-License-Identifier: GPL-3.0-or-later
"""Melody audition (#43): a melody extracted in Sample Lab, heard on an actual Instrument.

Sample Lab's notes lane is a page-local proposal (on-device transcription, seconds of the analysed audio). Hearing it
on a chosen Instrument is a bounded, offline realization through the production pipeline's own engine adapters
(`studio.realize_track`: sfizz, Faust, Surge XT and native Graph Instruments), never a browser imitation of an engine
and never a real-time promise. Nothing is written to the project: the Instrument is read from the project's current
composition or from the Shared Instrument library and used in a detached execution copy that holds one synthetic
Track. Performed timing is kept exactly by realizing at 60 BPM, where one beat is one second; the musical TimeMap is
only involved when the notes are added to Studio (time_convert), as before.

Every audition has an exact identity: the production realization request (`stages.realization_request`) of that
synthetic Track, which pins the performed notes, the Instrument definition and the content of every file it reads, the
realization implementation and the runtime. A deterministic realization is reused from a bounded cache by that
identity; an external one (a plugin whose state is not checksummed) is rendered again every time and says so."""
import hashlib
import json
import os
import shutil
import time
from functools import lru_cache

import numpy as np

from . import paths

LIMITS = {"notes": 400, "seconds": 75.0, "tail_seconds": 4.0, "cache_entries": 48}
# Performed timing: one beat is one second, so a note's onset and length in seconds are its beat and duration.
TEMPO = 60.0
SILENCE = 1e-4          # -80 dBFS: the realized tail ends where the audio stays below this level
TRACK_ID = "lab-melody"


def _digest(value):
    from . import identity
    return identity.digest(value, allow_nan=True)


def cache_root():
    return paths.resolve("studio:.cache/mia/melody-auditions")


def audio_file(key):
    if not isinstance(key, str) or len(key) != 64 or any(c not in "0123456789abcdef" for c in key):
        raise ValueError("Invalid melody audition key")
    file = cache_root() / key / "audio.wav"
    if not file.is_file():
        raise ValueError("Unknown melody audition")
    return file


# ---- Instruments --------------------------------------------------------------------------------------------------

def _library():
    """The Shared Instrument library (Factory and the workspace's own Shared layer), as `library kind=instrument`."""
    try:
        file = paths.resolve("shared:Instruments/registry.json")
    except ValueError:
        return {}
    return json.loads(file.read_text()) if file.is_file() else {}


def _library_instrument(key):
    from .model import Instrument
    entry = _library().get(key)
    if entry is None:
        raise ValueError(f"The Shared library has no Instrument {key!r}")
    fields = {k: entry[k] for k in ("engine", "path", "voices", "parameters", "assets", "sample_pitch") if k in entry}
    return Instrument.model_validate({"id": entry["id"], "name": entry.get("name") or key.capitalize(), **fields}), entry


def _execution(project_id):
    from . import studio
    return studio.load(project_id, "neutral")


def _incompatible(instrument):
    if instrument.sample_pitch is not None and instrument.sample_pitch.mode == "native":
        return "plays its sample at its own pitch, so it cannot play a melody"
    if instrument.engine == "graph" and instrument.native is not None and instrument.native.pitch == "fixed":
        return f"plays one fixed key ({instrument.native.fixed_key}) for every note"
    return None


def _rights(instrument, project):
    """Clearance of the registered assets an Instrument names, for listening: unknown records are reported, not
    guessed, and original procedural material is named as such without claiming distribution clearance."""
    records = paths.registry(project)
    missing, unclear, original, licenses = [], [], [], set()
    for asset_id in instrument.assets:
        record = records.get(asset_id)
        if record is None:
            missing.append(asset_id)
            continue
        licenses.add(record.get("license") or "unknown license")
        clearance = record.get("clearance")
        if clearance == "original-procedural":
            original.append(record.get("name") or asset_id)
        elif clearance not in {"verified-license", "self-recorded", "original", "cleared"}:
            unclear.append(f"{record.get('name') or asset_id} ({clearance or 'no clearance recorded'})")
    if missing:
        return {"state": "unregistered", "text": f"{len(missing)} asset(s) without a registry record ({', '.join(missing[:3])})"}
    if unclear:
        return {"state": "unclear", "text": "Clearance not established for " + "; ".join(unclear[:3])}
    if original:
        return {"state": "original", "text": "Original procedural material for use in this workspace; distribution is a separate decision"}
    return {"state": "cleared" if instrument.assets else "none", "text": ", ".join(sorted(licenses)) or "no registered assets"}


def _source_identity(project, instrument):
    """What a realization reads from the Instrument (stages.realization_request's source part): raises when the
    Instrument cannot be realized here (a missing definition, sample, graph bundle or engine library)."""
    from .stages import Unqualified, definition_dependencies
    if instrument.engine == "graph":
        from .native_instruments import program_identity
        return {"kind": "native-graph", **program_identity(project, instrument)}, None
    definition = paths.resolve(instrument.path, project)
    if not definition.exists():
        raise ValueError(f"its definition {instrument.path} is missing")
    try:
        return {"kind": "instrumental", "dependencies": definition_dependencies(instrument, project)}, None
    except Unqualified as error:
        text = str(error)
        if "missing" in text:
            raise ValueError(f"a file it reads is not installed in this workspace ({text})") from None
        # A plugin (Surge XT) or an unresolvable include: playable, but never reused.
        return {"kind": "instrumental", "unqualified": text}, text


def _describe(project, instrument, source, key=None, material="melody"):
    row = {"source": source, "id": key or instrument.id, "instrument_id": instrument.id,
           "name": instrument.name or (key or instrument.id), "engine": instrument.engine,
           "collection": "Project" if source == "project" else "Shared library"}
    reason = _incompatible(instrument) if material == "melody" else None
    identity = None
    cached = True
    try:
        identity, unqualified = _source_identity(project, instrument)
        if unqualified:
            cached = False
            row["note"] = "Its complete inputs cannot be checksummed, so every preview is rendered again"
    except Exception as error:   # reported per Instrument; the rest of the list stays usable
        reason = reason or f"unavailable: {error}"
    row["rights"] = _rights(instrument, project)
    row["available"] = reason is None
    row["reason"] = reason
    row["cached"] = cached
    row["digest"] = _digest({"instrument": instrument.model_dump(mode="json"), "source": source,
                             "reads": identity}) if identity is not None else None
    return row


def instruments(project_id):
    """Pitched Instruments a melody can be auditioned on: the project's own (its current composition) and the Shared
    library, each with its exact identity, compatibility, availability and rights diagnostics."""
    from . import studio
    from .composition_ops import checksum
    raw = paths.locate(project_id).read_bytes()
    source = studio.load_source(project_id)
    project = _execution(project_id)
    rows = [_describe(project, item, "project") for item in source.instruments]
    for key in sorted(_library()):
        try:
            instrument, _ = _library_instrument(key)
        except Exception as error:
            rows.append({"source": "library", "id": key, "name": key, "engine": "unknown", "collection": "Shared library",
                         "available": False, "reason": f"invalid library entry: {error}", "digest": None, "cached": False,
                         "rights": {"state": "unregistered", "text": "unknown"}})
            continue
        rows.append(_describe(project, instrument, "library", key))
    return {"project_id": project_id, "revision": checksum(raw), "instruments": rows,
            "limits": {"notes": LIMITS["notes"], "seconds": LIMITS["seconds"]}}


def _resolve(project_id, project, reference):
    from . import studio
    if not isinstance(reference, dict) or reference.get("source") not in {"project", "library"} or not reference.get("id"):
        raise ValueError("Choose an Instrument: {source: project|library, id}")
    if reference["source"] == "library":
        instrument, _ = _library_instrument(reference["id"])
        if any(item.id == instrument.id for item in project.instruments):
            # A project Instrument may share the library's id; keep the detached copy unambiguous.
            instrument = instrument.model_copy(update={"id": f"library-{instrument.id}"})
        return instrument, "library", reference["id"]
    source = studio.load_source(project_id)
    instrument = next((item for item in source.instruments if item.id == reference["id"]), None)
    if instrument is None:
        raise ValueError(f"This project has no Instrument {reference['id']!r}; it may have been removed. Choose again.")
    return instrument, "project", instrument.id


# ---- Audition -----------------------------------------------------------------------------------------------------

def _notes(notes, transpose, velocity):
    from .model import Note
    if not isinstance(notes, list) or not notes:
        raise ValueError("Include at least one note")
    if len(notes) > LIMITS["notes"]:
        raise ValueError(f"Audition at most {LIMITS['notes']} notes at once")
    rows = []
    for index, note in enumerate(notes):
        try:
            key, onset, offset = int(note["key"]), float(note["onset"]), float(note["offset"])
            level = int(velocity if velocity is not None else note.get("velocity") or 96)
        except (KeyError, TypeError, ValueError):
            raise ValueError(f"Note {index + 1} needs a key, an onset and an offset") from None
        if not (np.isfinite(onset) and np.isfinite(offset) and 0 <= onset < offset <= LIMITS["seconds"]):
            raise ValueError(f"Note {index + 1}: onset and offset must lie within 0–{LIMITS['seconds']:g} s, onset first")
        pitch = key + 12 * transpose
        if not 0 <= pitch <= 127:
            raise ValueError(f"Note {index + 1} lies outside the MIDI key range after the octave shift")
        rows.append(Note(beat=round(onset, 6), duration=round(offset - onset, 6), pitch=pitch, velocity=max(1, min(127, level))))
    return sorted(rows, key=lambda n: (n.beat, n.pitch))


@lru_cache(maxsize=1)
def _runtime():
    from .stages import runtime
    return runtime()


def _implementation():
    from .stages import IMPLEMENTATION
    from .studio import realization_code
    return {"version": IMPLEMENTATION["realize"], "code": realization_code()}


def audition(project_id, instrument, notes, transpose=0, velocity=None, expected=None):
    """Realize included melody notes (seconds) on an actual Instrument, offline; reuse an identical realization.
    `expected`: the Instrument digest the caller chose (from melody_instruments); a different current Instrument is
    refused rather than heard under the old name. Nothing is written to the project."""
    from .model import Track
    from .stages import realization_class, realization_request
    from . import studio
    if type(transpose) is not int or not -2 <= transpose <= 2:
        raise ValueError("The octave shift is between -2 and +2")
    if velocity is not None and (type(velocity) is not int or not 1 <= velocity <= 127):
        raise ValueError("Dynamics is a MIDI velocity from 1 to 127, or the performed dynamics")
    project = _execution(project_id)
    chosen, source, key = _resolve(project_id, project, instrument)
    described = _describe(project, chosen, source, key)
    if expected is not None and described["digest"] != expected:
        raise ValueError(f"{described['name']} changed since it was chosen (or cannot be read now); choose it again")
    if not described["available"]:
        raise ValueError(f"{described['name']} {described['reason']}")
    rows = _notes(notes, transpose, velocity)
    track = Track(id=TRACK_ID, name="Sample Lab melody", bus="classical", gain_db=0, pan=0, instrument=chosen.id, notes=rows)
    end = max(n.beat + n.duration for n in rows)
    duration = round(end + LIMITS["tail_seconds"], 6)
    updates = {"tempo": TEMPO, "instruments": [chosen], "tracks": [track], "beats": max(1.0, end)}
    if hasattr(project, "time"):
        updates["time"] = None
    detached = project.model_copy(update=updates)
    request = realization_request(detached, track, duration, _implementation(), _runtime())
    realization = realization_class(track, None, detached)
    folder = cache_root() / request
    record = folder / "result.json"
    common = {"instrument": {k: described[k] for k in ("source", "id", "name", "engine", "collection", "digest")},
              "transpose": transpose, "velocity": velocity, "notes": len(rows), "notes_end": end, "realtime": False,
              "tempo": TEMPO, "limitations": _limitations(chosen, velocity)}
    if realization == "deterministic" and record.is_file():
        result = json.loads(record.read_text())
        file = folder / "audio.wav"
        if file.is_file() and hashlib.sha256(file.read_bytes()).hexdigest() == result["sha256"]:
            os.utime(record)
            return {**result, **common, "reused": True, "render_seconds": 0.0}
    started = time.monotonic()
    pcm = studio.realize_track(detached, track, duration)
    elapsed = time.monotonic() - started
    frames = _realized_frames(pcm, end, detached.sample_rate)
    pcm = np.ascontiguousarray(pcm[:, :frames], dtype=np.float32)
    result = _store(request, pcm, detached.sample_rate, realization, end)
    return {**result, **common, "reused": False, "render_seconds": round(elapsed, 3)}


def _realized_frames(pcm, end, rate):
    """Frames up to the end of the realized sound: never before the last note-off, and the release tail kept until the
    audio stays below -80 dBFS (plus 50 ms)."""
    level = np.max(np.abs(pcm), axis=0) if pcm.size else np.zeros(0)
    loud = np.flatnonzero(level > SILENCE)
    last = int(loud[-1]) + 1 if loud.size else 0
    return int(min(pcm.shape[1], max(round(end * rate), last + round(.05 * rate))))


def _limitations(instrument, velocity):
    notes = ["Offline realization, not real time: each change of Instrument or setting is rendered on request",
             "Performed timing at 60 BPM (one beat per second); no tempo, meter or snapping is applied until the notes are added"]
    notes.append("Every note plays at one velocity" if velocity is not None else "Velocity follows the estimated relative level of each note")
    if instrument.engine == "sfizz":
        notes.append("Articulation follows the SFZ definition; keyswitches and controllers are not used")
    if instrument.engine == "surge":
        notes.append("Surge XT plugin state is not checksummed: the preview is rendered again every time")
    return notes


def _store(request, pcm, rate, realization, end):
    import soundfile as sf
    root = cache_root()
    root.mkdir(parents=True, exist_ok=True)
    folder = root / request
    staging = root / f".{request}.{os.getpid()}.{time.monotonic_ns()}"
    staging.mkdir()
    try:
        sf.write(staging / "audio.wav", pcm.T, rate, subtype="FLOAT")
        raw = (staging / "audio.wav").read_bytes()
        peak = float(np.max(np.abs(pcm))) if pcm.size else 0.0
        result = {"key": request, "audio": {"melody_audition": request}, "sha256": hashlib.sha256(raw).hexdigest(),
                  "frames": int(pcm.shape[1]), "channels": int(pcm.shape[0]), "sample_rate": int(rate),
                  "duration": pcm.shape[1] / rate, "tail_seconds": round(max(0.0, pcm.shape[1] / rate - end), 3),
                  "peak": peak, "peak_dbfs": round(20 * np.log10(peak), 2) if peak > 0 else None,
                  "realization": realization, "created": time.time()}
        (staging / "result.json").write_text(json.dumps(result, sort_keys=True))
        if folder.exists():
            shutil.rmtree(folder, ignore_errors=True)
        try:
            os.rename(staging, folder)
        except OSError:   # a concurrent identical request finished first: its result is equivalent
            shutil.rmtree(staging, ignore_errors=True)
    except BaseException:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    _prune(root, keep=request)
    return result


def _prune(root, keep):
    """Bounded cache: the most recently used LIMITS['cache_entries'] auditions stay, the others are removed."""
    entries = [item for item in root.iterdir() if item.is_dir() and not item.name.startswith(".")]
    if len(entries) <= LIMITS["cache_entries"]:
        return
    def used(item):
        try:
            return (item / "result.json").stat().st_mtime
        except OSError:
            return 0
    for item in sorted(entries, key=used)[:len(entries) - LIMITS["cache_entries"]]:
        if item.name != keep:
            shutil.rmtree(item, ignore_errors=True)
