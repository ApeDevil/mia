# SPDX-License-Identifier: GPL-3.0-or-later
"""Live Instrument realization (#58): actual pitched Instruments played at once in the browser, where qualified.

Mia's production engines stay offline and authoritative. A small, explicitly bounded part of what they realize can be
played live in the page without imitating an engine: a *sampled* Instrument whose SFZ definition uses only the
plain sample-mapping subset below, so that a Web Audio buffer player reproduces its key and velocity mapping, pitch,
gain, envelope, loop and natural end; and (#59) a native Graph Instrument whose effective graph lies in the subset
tools/live_graph.py qualifies for the page's graph interpreter. Everything else (Faust, Surge XT, SFZ features outside
the subset, graphs outside theirs) is listed as not playable live, with the reason; nothing is substituted with
another timbre.

Identity reuses the melody audition's exact Instrument identity (`melody_audition._describe`): the Instrument
definition, the content checksum of every file its SFZ reads and the sfizz library. A live program is derived from
that identity alone, so it is recomputed, never stored, and every sample the browser fetches is checked against the
checksum it was prepared with. Listing and preparing read the workspace; they write nothing."""
from collections import OrderedDict
import hashlib
import json
import re
import struct
from pathlib import Path

from . import live_graph, melody_audition, paths

# Version of the live program format and its semantics (bump when the browser's interpretation changes).
LIVE_VERSION = 1
# Bounds of one prepared Instrument: the browser holds its samples decoded as 32-bit float at the device rate,
# estimated here at 48 kHz.
LIMITS = {"regions": 512, "samples": 256, "sample_seconds": 90.0, "decoded_bytes": 256 * 1024 * 1024,
          "estimate_rate": 48000, "programs": 8}
SUFFIXES = {".wav", ".flac"}
# The qualified subset. Headers inherit global < master < group < region, as in SFZ.
HEADERS = {"global", "master", "group", "region"}
REGION_OPCODES = {"sample", "lokey", "hikey", "key", "lovel", "hivel", "pitch_keycenter", "pitch_keytrack", "tune",
                  "transpose", "volume", "pan", "amp_veltrack", "ampeg_attack", "ampeg_hold", "ampeg_decay",
                  "ampeg_sustain", "ampeg_release", "loop_mode", "loop_start", "loop_end", "loopstart", "loopend",
                  "offset", "end"}
LOOP_MODES = {"no_loop", "one_shot", "loop_continuous"}
_NOTE = re.compile(r"^([A-Ga-g])([#b]?)(-?\d)$")
_TOKEN = re.compile(r'(#\w+)|<(\w+)>|([A-Za-z0-9_]+)=((?:(?!\s+[A-Za-z0-9_]+=|\s*<|\s*#).)*)', re.S)
_PROGRAMS = OrderedDict()


class NotLive(ValueError):
    """An Instrument that cannot be played live, with the reason."""


def _key(value, opcode):
    text = value.strip()
    match = _NOTE.match(text)
    if match:
        base = {"c": 0, "d": 2, "e": 4, "f": 5, "g": 7, "a": 9, "b": 11}[match[1].lower()]
        number = base + {"#": 1, "b": -1, "": 0}[match[2]] + 12 * (int(match[3]) + 1)
    else:
        try:
            number = int(text)
        except ValueError:
            raise NotLive(f"{opcode}={text!r} is not a key") from None
    if not 0 <= number <= 127:
        raise NotLive(f"{opcode}={text} lies outside the MIDI key range")
    return number


def _number(value, opcode, low, high):
    try:
        number = float(value)
    except ValueError:
        raise NotLive(f"{opcode}={value.strip()!r} is not a number") from None
    if not low <= number <= high:
        raise NotLive(f"{opcode}={value.strip()} lies outside {low:g}…{high:g}")
    return number


def _regions(definition):
    """The regions of an SFZ definition in the qualified subset, each with every opcode it inherits; raises NotLive
    naming the first features outside it."""
    text = re.sub(r"//[^\n]*", "", definition.read_text(errors="replace"))
    if "\0" in text:
        raise NotLive("the definition is not a text file")
    scopes = {name: {} for name in HEADERS}
    header, default_path, regions, unsupported = None, "", [], []

    def close():
        if header == "region":
            merged = {**scopes["global"], **scopes["master"], **scopes["group"], **scopes["region"]}
            regions.append(merged)
    for token in _TOKEN.finditer(text):
        directive, tag, opcode, value = token.groups()
        if directive is not None:
            unsupported.append(directive)
        elif tag is not None:
            close()
            if tag == "control":
                header = "control"
                continue
            if tag not in HEADERS:
                unsupported.append(f"<{tag}>")
                header = None
                continue
            header = tag
            # A new header clears its own scope and every narrower one.
            for name in ("global", "master", "group", "region")[("global", "master", "group", "region").index(tag):]:
                scopes[name] = {}
        elif header == "control":
            if opcode == "default_path":
                default_path = value.strip().replace("\\", "/")
            elif not opcode.startswith("hint_"):
                unsupported.append(opcode)
        elif header is None:
            continue
        elif opcode not in REGION_OPCODES:
            unsupported.append(opcode)
        else:
            scopes[header][opcode] = value.strip()
    close()
    if unsupported:
        names = list(dict.fromkeys(unsupported))
        raise NotLive("uses SFZ features the live sampler does not realize: " + ", ".join(names[:6])
                      + (f" and {len(names) - 6} more" if len(names) > 6 else ""))
    if not regions:
        raise NotLive("its definition has no regions")
    if len(regions) > LIMITS["regions"]:
        raise NotLive(f"has {len(regions)} regions; live preparation is bounded at {LIMITS['regions']}")
    return regions, default_path


def _smpl_loops(path):
    """Loop points declared in a WAV file's smpl chunk (sfizz plays them when the SFZ names no loop_mode)."""
    if path.suffix.lower() != ".wav":
        return 0
    with path.open("rb") as stream:
        head = stream.read(12)
        if len(head) < 12 or head[:4] not in {b"RIFF", b"RF64"} or head[8:12] != b"WAVE":
            return 0
        while True:
            chunk = stream.read(8)
            if len(chunk) < 8:
                return 0
            name, size = chunk[:4], struct.unpack("<I", chunk[4:])[0]
            if name == b"smpl":
                body = stream.read(min(size, 64))
                return struct.unpack("<I", body[28:32])[0] if len(body) >= 32 else 0
            stream.seek(size + (size & 1), 1)


def _program(project, instrument, described):
    """The live program of a sampled Instrument: regions in the qualified subset and the samples they play."""
    import soundfile as sf
    if instrument.engine != "sfizz":
        raise NotLive({"faust": "is a Faust Instrument: it is realized offline only",
                       "surge": "is a Surge XT patch: it is realized offline only"}.get(instrument.engine, "renders offline only"))
    if instrument.articulations:
        raise NotLive("plays keyswitch articulations, which the live sampler does not realize")
    definition = paths.resolve(instrument.path, project)
    regions, default_path = _regions(definition)
    from .stages import Unqualified, definition_dependencies
    try:
        pinned = definition_dependencies(instrument, project)["files"]
    except Unqualified as error:
        raise NotLive(f"has inputs that cannot be checksummed ({error})") from None
    samples, index, out = [], {}, []
    decoded = 0
    for number, raw in enumerate(regions, 1):
        if "sample" not in raw:
            raise NotLive(f"region {number} plays no sample")
        name = raw["sample"].replace("\\", "/")
        if name.startswith("*"):
            raise NotLive(f"region {number} uses the built-in generator {name}, not a sample")
        path = (definition.parent / default_path / name).resolve()
        if path.suffix.lower() not in SUFFIXES:
            raise NotLive(f"region {number} plays {path.suffix or 'an unnamed'} audio; live preparation reads WAV and FLAC")
        if str(path) not in index:
            if not path.is_file():
                raise NotLive(f"its sample {name} is not installed in this workspace")
            info = sf.info(str(path))
            if info.frames <= 0 or info.samplerate <= 0 or info.channels not in (1, 2):
                raise NotLive(f"its sample {name} is not mono or stereo audio")
            if info.frames / info.samplerate > LIMITS["sample_seconds"]:
                raise NotLive(f"its sample {name} is longer than {LIMITS['sample_seconds']:g} s")
            label = paths.key(path, runtime=False)
            sha = pinned.get(label)
            if sha is None:
                raise NotLive(f"its sample {name} is not part of the Instrument's identity")
            index[str(path)] = len(samples)
            samples.append({"index": len(samples), "sha256": sha, "frames": int(info.frames), "rate": int(info.samplerate),
                            "channels": int(info.channels), "bytes": path.stat().st_size, "path": str(path),
                            "loops": _smpl_loops(path)})
            decoded += round(info.frames * LIMITS["estimate_rate"] / info.samplerate) * info.channels * 4
            if len(samples) > LIMITS["samples"]:
                raise NotLive(f"plays more than {LIMITS['samples']} samples; live preparation is bounded")
        sample = samples[index[str(path)]]
        out.append(_region(number, raw, sample))
    if decoded > LIMITS["decoded_bytes"]:
        raise NotLive(f"needs about {decoded / 2 ** 20:.0f} MiB of decoded audio; live preparation is bounded at "
                      f"{LIMITS['decoded_bytes'] / 2 ** 20:.0f} MiB")
    keys = [r["lokey"] for r in out] + [r["hikey"] for r in out]
    return {"version": LIVE_VERSION, "regions": out, "samples": samples, "decoded_bytes": decoded,
            "keys": [min(keys), max(keys)], "layered": _layered(out)}


def _region(number, raw, sample):
    def num(opcode, default, low, high):
        return _number(raw[opcode], opcode, low, high) if opcode in raw else default
    lokey, hikey = (_key(raw["key"], "key"),) * 2 if "key" in raw else (0, 127)
    lokey = _key(raw["lokey"], "lokey") if "lokey" in raw else lokey
    hikey = _key(raw["hikey"], "hikey") if "hikey" in raw else hikey
    center = _key(raw["pitch_keycenter"], "pitch_keycenter") if "pitch_keycenter" in raw else (_key(raw["key"], "key") if "key" in raw else 60)
    lovel, hivel = int(num("lovel", 1, 0, 127)), int(num("hivel", 127, 0, 127))
    if lokey > hikey or lovel > hivel:
        raise NotLive(f"region {number} has an empty key or velocity range")
    mode = raw.get("loop_mode", "").strip() or None
    if mode is not None and mode not in LOOP_MODES:
        raise NotLive(f"region {number} uses loop_mode={mode}")
    start = raw.get("loop_start", raw.get("loopstart"))
    end = raw.get("loop_end", raw.get("loopend"))
    if mode is None:
        if sample["loops"]:
            raise NotLive(f"its sample declares loop points in the file but the region names no loop_mode; "
                          "name the loop explicitly to play it live")
        mode = "no_loop"
    loop = None
    if mode == "loop_continuous":
        if start is None or end is None:
            raise NotLive(f"region {number} loops without explicit loop_start and loop_end")
        a, b = int(_number(start, "loop_start", 0, sample["frames"] - 1)), int(_number(end, "loop_end", 1, sample["frames"] - 1))
        if b - a < 16:
            raise NotLive(f"region {number} has a loop shorter than 16 frames")
        loop = {"start": a, "end": b}
    offset = int(num("offset", 0, 0, sample["frames"] - 1))
    last = int(num("end", sample["frames"] - 1, 1, sample["frames"] - 1))
    if last <= offset:
        raise NotLive(f"region {number} ends before it starts")
    return {"lokey": lokey, "hikey": hikey, "lovel": lovel, "hivel": hivel, "root": center,
            "keytrack": num("pitch_keytrack", 100, -1200, 1200), "tune": num("tune", 0, -2400, 2400),
            "transpose": int(num("transpose", 0, -127, 127)), "volume": num("volume", 0, -144, 6),
            "pan": num("pan", 0, -100, 100), "veltrack": num("amp_veltrack", 100, -100, 100),
            "attack": num("ampeg_attack", 0, 0, 100), "hold": num("ampeg_hold", 0, 0, 100),
            "decay": num("ampeg_decay", 0, 0, 100), "sustain": num("ampeg_sustain", 100, 0, 100),
            "release": num("ampeg_release", 0, 0, 100), "loop_mode": mode, "loop": loop,
            "offset": offset, "end": last, "sample": sample["index"]}


def _layered(regions):
    """Whether any key and velocity is played by more than one region (sfizz sounds every matching region)."""
    for i, a in enumerate(regions):
        for b in regions[i + 1:]:
            if a["lokey"] <= b["hikey"] and b["lokey"] <= a["hikey"] and a["lovel"] <= b["hivel"] and b["lovel"] <= a["hivel"]:
                return True
    return False


def gain(region, velocity):
    """The region's linear gain at a velocity, as sfizz applies it: volume in dB and the default amplitude velocity
    curve (velocity / 127) squared, blended by amp_veltrack. The browser applies exactly this (live-instrument.js)."""
    track = region["veltrack"] / 100
    curve = (velocity / 127) ** 2
    blend = 1 - track + track * curve if track >= 0 else 1 + track * curve
    return 10 ** (region["volume"] / 20) * blend


def rate(region, key):
    """The playback rate of a region for a key: pitch_keytrack cents per key from pitch_keycenter, plus tune and
    transpose (the sample's own sample rate is applied by decoding)."""
    cents = (key - region["root"]) * region["keytrack"] + region["tune"] + 100 * region["transpose"]
    return 2 ** (cents / 1200)


def _family(instrument, source):
    if instrument.engine == "graph":
        return "Graph Instrument"
    if instrument.engine == "faust":
        return "Faust synthesizer"
    if instrument.engine == "surge":
        return "Surge XT patch"
    assets = instrument.assets or []
    if any(a.startswith("audio-sampler-") for a in assets):
        return "Recorded sample"
    if any(a.startswith("graph-sample-") for a in assets):
        return "Graph sample"
    return "Sampled (SFZ)" if source == "library" else "Project sampler (SFZ)"


def _live(project, instrument, row):
    """The live capability of one listed Instrument."""
    family = _family(instrument, row["source"])
    if not row["available"]:
        return {"mode": "unavailable", "family": family, "reason": row["reason"]}
    try:
        program = _program(project, instrument, row) if instrument.engine != "graph" else live_graph.program(project, instrument)
    except (NotLive, live_graph.NotLive) as error:
        return {"mode": "unavailable", "family": family, "reason": str(error)}
    except (OSError, RuntimeError, ValueError) as error:
        return {"mode": "unavailable", "family": family, "reason": f"could not be read: {error}"}
    if instrument.engine == "graph":
        return {"mode": "graph", "family": family, "nodes": len(program["nodes"]), "voices": program["voices"],
                "keys": program["keys"], "channels": program["channels"], "exposed": len(program["exposed"]),
                "macros": len(program["macros"]), "limitations": live_graph.limitations(program, instrument)}
    return {"mode": "sampled", "family": family, "regions": len(program["regions"]), "samples": len(program["samples"]),
            "decoded_bytes": program["decoded_bytes"], "keys": program["keys"], "layered": program["layered"],
            "limitations": _limitations(program)}


def _limitations(program):
    notes = ["Played live from its samples in this browser; the offline render through sfizz stays the reference"]
    modes = {r["loop_mode"] for r in program["regions"]}
    if modes <= {"no_loop", "one_shot"}:
        notes.append("Samples do not loop: a held note sounds until its sample ends")
    if "one_shot" in modes:
        notes.append("One-shot regions play to their end whatever the key length")
    if any(r["release"] < .005 for r in program["regions"]):
        notes.append("A release under 5 ms is played as 5 ms to avoid clicks")
    if program["layered"]:
        notes.append("Overlapping regions sound together, as in sfizz")
    return notes


def _row_instrument(project_id, project, row):
    instrument, _, _ = melody_audition._resolve(project_id, project, {"source": row["source"], "id": row["id"]})
    return instrument


def instruments(project_id):
    """Pitched Instruments with their live capability: the project's and the Shared library's, each with the exact
    identity, availability, rights and, where it can be played live, its bounded sampled program summary."""
    listing = melody_audition.instruments(project_id)
    project = melody_audition._execution(project_id)
    for row in listing["instruments"]:
        try:
            instrument = _row_instrument(project_id, project, row)
        except (ValueError, KeyError) as error:
            row["live"] = {"mode": "unavailable", "family": "Unknown", "reason": str(error)}
            continue
        row["live"] = _live(project, instrument, row)
    listing["live_limits"] = {k: LIMITS[k] for k in ("regions", "samples", "sample_seconds", "decoded_bytes")}
    listing["reference"] = {"id": "reference", "name": "Reference tone", "family": "Audition synthesizer",
                            "text": "Mia's light audition synthesizer on this device; it is not an Instrument of the project"}
    return listing


def _resolved(project_id, reference, expected, material="melody"):
    project = melody_audition._execution(project_id)
    instrument, source, key = melody_audition._resolve(project_id, project, reference)
    described = melody_audition._describe(project, instrument, source, key, material)
    if expected is not None and described["digest"] != expected:
        raise ValueError(f"{described['name']} changed since it was chosen (or cannot be read now); choose it again")
    if not described["available"]:
        raise ValueError(f"{described['name']} {described['reason']}")
    return project, instrument, described


def _cached_program(project, instrument, described):
    digest = described["digest"]
    program = _PROGRAMS.get(digest)
    if program is None:
        try:
            program = _program(project, instrument, described) if instrument.engine != "graph" \
                else live_graph.program(project, instrument)
        except (NotLive, live_graph.NotLive) as error:
            raise ValueError(f"{described['name']} cannot be played live: it {error}") from None
        _PROGRAMS[digest] = program
        while len(_PROGRAMS) > LIMITS["programs"]:
            _PROGRAMS.popitem(last=False)
    _PROGRAMS.move_to_end(digest)
    return program


def prepare(project_id, instrument, expected=None, material="melody"):
    """The live program of one chosen Instrument at its exact identity: regions, envelope, loop and pitch mapping, and
    the samples it plays with their checksums and fetch addresses. Refused when the Instrument changed since it was
    chosen, is not playable live, or exceeds the bounds. Nothing is written or rendered."""
    _, chosen, described = _resolved(project_id, instrument, expected, material)
    program = _cached_program(melody_audition._execution(project_id), chosen, described)
    identity = {k: described[k] for k in ("source", "id", "name", "engine", "collection", "digest")}
    if chosen.engine == "graph":
        key = hashlib.sha256(json.dumps({"digest": described["digest"], "live_graph": live_graph.LIVE_GRAPH_VERSION},
                                        sort_keys=True).encode()).hexdigest()
        return {"key": key, "instrument": identity, "family": _family(chosen, described["source"]), "mode": "graph",
                "realtime": True, "version": live_graph.LIVE_GRAPH_VERSION, **program,
                "rights": described["rights"], "limitations": live_graph.limitations(program, chosen),
                "limits": dict(live_graph.LIMITS)}
    key = hashlib.sha256(json.dumps({"digest": described["digest"], "live": LIVE_VERSION}, sort_keys=True).encode()).hexdigest()
    query = {"live_sample": described["digest"], "project": project_id, "source": described["source"], "id": described["id"],
             "material": material}
    samples = [{k: s[k] for k in ("index", "sha256", "frames", "rate", "channels", "bytes")} | {"audio": {**query, "index": str(s["index"])}}
               for s in program["samples"]]
    return {"key": key, "instrument": identity, "family": _family(chosen, described["source"]), "mode": "sampled",
            "realtime": True, "version": LIVE_VERSION, "regions": program["regions"], "samples": samples,
            "decoded_bytes": program["decoded_bytes"], "keys": program["keys"], "layered": program["layered"],
            "rights": described["rights"], "limitations": _limitations(program),
            "limits": {k: LIMITS[k] for k in ("regions", "samples", "sample_seconds", "decoded_bytes")}}


def sample_file(query):
    """The file of one sample of a prepared live program (the loopback /audio route), after checking that the
    Instrument still has the prepared identity and that the file still has its pinned checksum."""
    digest, project_id = query["live_sample"][0], query["project"][0]
    if not re.fullmatch(r"[0-9a-f]{64}", digest):
        raise ValueError("Invalid live Instrument identity")
    reference = {"source": query["source"][0], "id": query["id"][0]}
    material = query.get("material", ["melody"])[0]
    if material not in {"melody", "song"}:
        raise ValueError("Unknown live material")
    project, chosen, described = _resolved(project_id, reference, digest, material)
    if chosen.engine == "graph":
        raise ValueError("A graph Instrument plays no samples")
    program = _cached_program(project, chosen, described)
    try:
        sample = program["samples"][int(query["index"][0])]
    except (ValueError, IndexError):
        raise ValueError("Unknown live sample") from None
    path = Path(sample["path"])
    if hashlib.sha256(path.read_bytes()).hexdigest() != sample["sha256"]:
        _PROGRAMS.pop(digest, None)
        raise ValueError("The sample changed since the Instrument was prepared; choose it again")
    return path
