# SPDX-License-Identifier: GPL-3.0-or-later
"""Typed expressive capability contracts for Instruments, Voices and Audio Tracks.

Three layers are kept apart and reported separately:

* engine: what the upstream engine API offers (for example sfizz accepts CC and pitch-wheel events);
* enabled: what this Instrument definition actually maps (an SFZ opcode present on the regions that sound);
* qualified: what Mia's execution path sends and its tests verify.

A parameter is reported as supported only when all three hold. A capability that the engine offers but
Mia does not send is ``unqualified``; one the definition does not map is ``unavailable``. The contract is
derived from the exact Instrument definition and files, never stored, and its digest enters the render
identity.
"""
import re
from functools import lru_cache
from pathlib import Path

from . import paths
from .mia_sound import digest

VERSION = 1
MAX_LANES = 8

# Mia's qualified execution paths. Lanes are separate engine instances whose output is summed before
# Track processing; they are qualified for sfizz and Faust (see tests/test_performance_lanes.py).
LANE_ENGINES = {"sfizz", "faust"}
# Engines that realize overlapping equal-key notes: lanes, or one voice per note (native Graph Instruments, 0.13).
OVERLAP_ENGINES = LANE_ENGINES | {"graph"}
ARTICULATIONS = ("legato", "tenuto", "portato", "staccato", "staccatissimo", "accent", "marcato")

HEADERS = ("global", "master", "group", "control", "region", "curve", "effect")


def _sfz_regions(text, base):
    """Resolve <global>/<master>/<group>/<region> opcode inheritance. #include is not followed."""
    scopes = {"global": {}, "master": {}, "group": {}}
    regions, control, current = [], {}, None
    text = re.sub(r"//[^\n]*", "", text)
    for token in re.finditer(r"<(\w+)>|([A-Za-z0-9_]+)=((?:(?!\s+[A-Za-z0-9_]+=|\s*<).)*)", text, re.S):
        header, key, value = token.group(1), token.group(2), token.group(3)
        if header:
            current = header
            if header == "global":
                scopes = {"global": {}, "master": {}, "group": {}}
            elif header == "master":
                scopes["master"], scopes["group"] = {}, {}
            elif header == "group":
                scopes["group"] = {}
            elif header == "region":
                regions.append({**scopes["global"], **scopes["master"], **scopes["group"]})
            continue
        value = value.strip()
        if current == "region" and regions:
            regions[-1][key] = value
        elif current in scopes:
            scopes[current][key] = value
        elif current == "control":
            control[key] = value
    return regions, control


def _float(value, default):
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


@lru_cache(maxsize=64)
def _sfz_capability(path, mtime_ns):
    text = Path(path).read_text(errors="replace")
    regions, control = _sfz_regions(text, Path(path).parent)
    sounding = [r for r in regions if "sample" in r]
    veltracks = sorted({_float(r.get("amp_veltrack"), 100.0) for r in sounding})
    curves = any(k.startswith("amp_velcurve_") for r in sounding for k in r)
    layers = sorted({(int(_float(r.get("lovel"), 1)), int(_float(r.get("hivel"), 127))) for r in sounding})
    controllers = {}
    for r in sounding:
        for key in r:
            match = re.fullmatch(r"([a-z_]+?)_?oncc(\d+)", key)
            if match:
                controllers.setdefault(int(match.group(2)), set()).add(match.group(1).rstrip("_"))
    coverage = {cc: {"targets": sorted(targets),
                     "regions": sum(any(re.fullmatch(rf"[a-z_]+?_?oncc{cc}", k) for k in r) for r in sounding),
                     "of": len(sounding)} for cc, targets in controllers.items()}
    keyswitches = sorted({int(_float(r["sw_last"], -1)) for r in sounding if "sw_last" in r})
    sw_range = None
    los = [int(_float(r.get("sw_lokey"), -1)) for r in sounding if "sw_lokey" in r]
    his = [int(_float(r.get("sw_hikey"), -1)) for r in sounding if "sw_hikey" in r]
    if los and his:
        sw_range = [min(los), max(his)]
    bends = sorted({(_float(r.get("bend_up"), 200.0), _float(r.get("bend_down"), -200.0)) for r in sounding})
    return {"regions": len(sounding), "veltrack": veltracks, "velocity_curves": curves,
            "velocity_layers": len({lo for lo, _ in layers}) if layers else 0,
            "controllers": coverage, "keyswitches": keyswitches, "keyswitch_range": sw_range,
            "bend_ranges_cents": [list(b) for b in bends]}


def _sfz(path):
    return _sfz_capability(str(path), path.stat().st_mtime_ns)


def velocity_law(capability):
    return capability["dynamics"]["velocity_law"]


def _faust_parameters(path):
    text = Path(path).read_text(errors="replace")
    return sorted(set(re.findall(r'(?:hslider|vslider|nentry|button|checkbox)\(\s*"([^"]+)"', text)))


def instrument_capability(project, instrument):
    """The expressive contract of one Instrument definition in this project."""
    source = paths.resolve(instrument.path, project)
    engine = instrument.engine
    articulations = {name: {"mode": "approximation", "detail": FALLBACK[name]["detail"]} for name in ARTICULATIONS}
    declared = getattr(instrument, "articulations", None) or {}
    result = {"target": {"kind": "instrument", "id": instrument.id}, "engine": engine, "version": VERSION,
              "timing": {"onset": "applied", "gate": "applied",
                         "resolution": "sample" if engine == "sfizz" else "sample (engine truncation)"},
              "lanes": {"equal_key_overlap": engine in LANE_ENGINES, "max_lanes": MAX_LANES if engine in LANE_ENGINES else 1,
                        "policy": LANE_POLICY.get(engine, "Equal-key overlap is rejected on this engine.")},
              "articulations": articulations, "continuous": {}, "issues": [],
              # Mia realizes level curves itself after the engine, so every Instrument supports them alike.
              "curves": {"dynamics.curve": "applied (gain before Track effects; level only, timbre unchanged)"}}
    if engine == "graph":
        from .native_instruments import capability
        capability(project, instrument, result)
        result["curves"]["dynamics.curve"] = "applied (gain after the Instrument and before Track effects; level only)"
    elif engine == "sfizz":
        sfz = _sfz(source)
        tracks = sfz["veltrack"]
        if len(tracks) == 1 and not sfz["velocity_curves"]:
            law = {"kind": "sfizz-veltrack", "veltrack": tracks[0] / 100}
        else:
            law = {"kind": "approximate-square", "detail": "regions use different or custom velocity curves"}
        result["dynamics"] = {"velocity": "applied", "high_resolution_velocity": "applied", "velocity_law": law,
                              "velocity_layers": sfz["velocity_layers"],
                              "decibel_mapping": "approximated" + (" (velocity layers change timbre)" if sfz["velocity_layers"] > 1 else "")}
        result["sfz"] = sfz
        for name, mapping in declared.items():
            key = mapping.keyswitch
            if key in sfz["keyswitches"] and (sfz["keyswitch_range"] is None or sfz["keyswitch_range"][0] <= key <= sfz["keyswitch_range"][1]):
                articulations[name] = {"mode": "keyswitch", "key": key}
            else:
                result["issues"].append(f"Articulation {name} names keyswitch {key}, which no region of the SFZ selects with sw_last")
        for cc, info in sfz["controllers"].items():
            result["continuous"][f"cc{cc}"] = {"targets": info["targets"], "coverage": f"{info['regions']}/{info['of']} regions",
                                              "state": "unqualified"}
        result["continuous"]["pitch_wheel"] = {"range_cents": sfz["bend_ranges_cents"], "state": "unqualified"}
    elif engine == "faust":
        parameters = _faust_parameters(source)
        linear = "gain" in parameters
        result["dynamics"] = {"velocity": "applied", "high_resolution_velocity": "unsupported (MIDI integer velocity)",
                              "velocity_law": {"kind": "linear-gain" if linear else "approximate-square",
                                               "detail": "gain = velocity/127; the DSP's use of gain is not verified" if linear
                                               else "the DSP declares no gain parameter"},
                              "decibel_mapping": "approximated"}
        result["faust"] = {"parameters": parameters, "voices": instrument.voices,
                           "state": "declared-by-dsp (oscillator phase may persist between notes)",
                           "parameter_scope": "track-wide"}
        for name in parameters:
            if name not in {"freq", "gain", "gate"}:
                result["continuous"][name] = {"scope": "track", "state": "unqualified"}
        if declared:
            result["issues"].append("Faust Instruments have no keyswitches; articulation mappings are ignored")
    else:
        result["dynamics"] = {"velocity": "applied", "high_resolution_velocity": "unsupported",
                              "velocity_law": {"kind": "approximate-square", "detail": "not measured for Surge XT"},
                              "decibel_mapping": "approximated"}
        result["surge"] = {"per_note_expression": "unqualified"}
    if engine != "graph":
        for name in ("pitch.bend", "pitch.vibrato", "expression.curve"):
            result["continuous"].setdefault(name, "unsupported (needs a native Graph Instrument that reads the input)")
    result["digest"] = digest({k: v for k, v in result.items() if k != "digest"})
    return result


LANE_POLICY = {
    "sfizz": "Each lane is an independent sfizz instance of the same SFZ; lane outputs are summed before Track effects. "
             "Every lane has the SFZ's full polyphony, and each instance loads its samples into memory.",
    "faust": "Each lane is an independent Faust processor. The Instrument's voice budget is shared: extra lanes get their "
             "peak simultaneous demand and lane 0 the remainder.",
}

FALLBACK = {
    "legato": {"gate": 1.0, "db": 0.0, "detail": "full notated gate; no legato transition samples"},
    "tenuto": {"gate": 1.0, "db": 0.0, "detail": "full notated gate"},
    "portato": {"gate": 0.75, "db": 0.0, "detail": "gate x0.75"},
    "staccato": {"gate": 0.5, "db": 0.0, "detail": "gate x0.5; not a staccato sample"},
    "staccatissimo": {"gate": 0.25, "db": 0.0, "detail": "gate x0.25"},
    "accent": {"gate": 1.0, "db": 4.0, "detail": "+4 dB through the velocity law"},
    "marcato": {"gate": 0.75, "db": 4.0, "detail": "+4 dB and gate x0.75"},
}


def voice_capability(project, voice):
    """Vocal expression offered by the Voice's renderer and qualified in Mia's adapter."""
    renderer = voice.renderer
    result = {"target": {"kind": "voice", "id": voice.id}, "engine": renderer, "version": VERSION}
    if renderer == "diffsinger":
        from .vocal_expression import QUALIFIED
        qualified = QUALIFIED.get(voice.profile, set())
        state = lambda abbr, text: text if abbr in qualified else f"unqualified for {voice.profile}"
        # Response measured natively on Chiaki v1.6 with repeated renders (docs/architecture/performance.md).
        result.update(timing={"onset": "applied on the 480-tick grid; consonants keep their own lead before the note",
                              "gate": "applied on the 480-tick grid; a melisma stays joined"},
                      dynamics={"curve": state("dyn", "applied (USTX dyn: gain after synthesis, 0.1 dB steps, -23.9..12 dB)")},
                      continuous={"vocal.breathiness": state("brec", "applied (USTX brec); decreases measurably lower breath "
                                                                     "and level, increases are small against run-to-run variation"),
                                  "vocal.tension": state("tenc", "applied (USTX tenc); positive is brighter, negative darker "
                                                                 "and markedly quieter"),
                                  "pitch.vibrato": "applied (note vibrato)"},
                      variation="DiffSinger synthesis varies between runs; retained takes are the reproducible audio",
                      model_declared=_diffsinger_declared())
    else:
        result.update(timing={"onset": "unsupported", "gate": "unsupported"}, dynamics={"curve": "unsupported"},
                      continuous={}, rate="applied (words per minute)")
    result["digest"] = digest({k: v for k, v in result.items() if k != "digest"})
    return result


def _diffsinger_declared():
    try:
        from . import singing
        return singing.declared_expression()
    except Exception:  # Optional runtime absent: report only what Mia's adapter implements.
        return None


def audio_capability(project, track):
    result = {"target": {"kind": "audio-track", "id": track.id}, "engine": "pcm", "version": VERSION,
              "timing": {"onset": "unsupported (Audio Clips keep their placement)"},
              "dynamics": {"clip_gain": "production", "fades": "production"},
              "articulations": {}, "continuous": {}}
    result["digest"] = digest({k: v for k, v in result.items() if k != "digest"})
    return result


def capabilities(project_id, revision=None):
    """Core operation: every Instrument, Voice and Audio Track contract of one exact revision."""
    from .musical_view import source_bytes
    from .composition import read_project
    raw, sha = source_bytes(project_id, revision)
    project = read_project(raw)
    instruments = [instrument_capability(project, i) for i in project.instruments]
    voices = [voice_capability(project, v) for v in getattr(project, "voices", [])]
    audio = [audio_capability(project, t) for t in getattr(project, "audio_tracks", [])]
    return {"revision": sha, "version": VERSION, "instruments": instruments, "voices": voices, "audio_tracks": audio}
