# SPDX-License-Identifier: GPL-3.0-or-later
"""Native project model, TimeMap and operation validation (#104, roadmap S3; tools/native_project.py).

The Rust core (`mia_core.project_check`) must reach the pydantic oracle's verdict on every document: the same
accept/refuse outcome and, when accepted, the same normalized document (`model_dump()`) and canonical digest.
Documents that depend on parts only Python validates must be reported Unsupported, never decided.

Gates: every fixture and synthetic project below, including the 822 KiB reference-size project of the #75
measurement; >= 20 000 seeded mutations of rich schema 2 documents (MIA_PROJECT_FUZZ_CASES raises the count)
with 0 outcome, document or digest differences; the TimeMap's seconds, beats, tempo and frame boundaries equal
to tools.timemap on constant and piecewise maps. The rest of the suite cross-checks every project it validates
(tests/conftest.py sets MIA_NATIVE_PROJECT=check)."""
import copy
import hashlib
import json
import os
import random
from pathlib import Path

import pytest

from tools import native_project
from tools.composition import Project, ProjectV2, read_project
from tools.timemap import TimeMap

import mi_support

FIXTURES = Path(__file__).parent / "fixtures"
FUZZ_CASES = int(os.environ.get("MIA_PROJECT_FUZZ_CASES", "20000"))

try:
    import mia_core
except ImportError:
    mia_core = None

needs_core = pytest.mark.skipif(mia_core is None and os.environ.get("MIA_CONTAINER") != "1",
                                reason="the native core is built and installed by the container image only")
pytestmark = needs_core

SHA = "0123456789abcdef" * 4


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def oracle(raw, schema=None):
    """(accepted, canonical normalized document or error) as pydantic decides."""
    try:
        if schema == 2:
            project = ProjectV2.model_validate(json.loads(raw))
        else:
            value = json.loads(raw)
            if not isinstance(value, dict):
                raise ValueError("Project manifest must be an object")
            project = (ProjectV2 if value.get("schema_version") == 2 else Project).model_validate(value)
    except Exception as error:      # every refusal: JSON, validation or relationship errors
        return False, repr(error)
    return True, canonical(project.model_dump())


def agree(raw, schema=None):
    """The native verdict, asserted equal to the oracle's; returns the native status."""
    status, payload = mia_core.project_check(raw, schema)
    accepted, expected = oracle(raw, schema)
    if status == "unsupported":
        return status
    assert status == ("accepted" if accepted else "refused"), (status, payload, expected, raw[:400])
    if accepted:
        assert payload == expected
        assert hashlib.sha256(payload).hexdigest() == hashlib.sha256(expected).hexdigest()
    return status


# ---- documents ---------------------------------------------------------------------------------------------------

def scaled(k):
    """The #75 measurement's reference-size project: the MI fixture repeated k times (k = 50 gives 822 KiB)."""
    m = mi_support.manifest()
    patterns, clips = [], []
    for i in range(k):
        for p in m["patterns"]:
            q = copy.deepcopy(p)
            q["id"] = f'{p["id"]}-{i}'
            for e in q["events"]:
                e["id"] = f'{e["id"]}-{i}'
                e["velocity"] = 60 + (i % 40)
                e["beat"] = max(0, e["beat"] - 0.001 * (i % 7))
            patterns.append(q)
        for c in m["clips"]:
            clips.append({**c, "id": f'{c["id"]}-{i}', "pattern": f'{c["pattern"]}-{i}', "start": c["start"] + 32 * i})
    m["patterns"], m["clips"], m["beats"] = patterns, clips, 32 * k
    m["sections"] = [{"id": f"s{i}", "name": f"S{i}", "start": 32 * i, "end": 32 * (i + 1)} for i in range(k)]
    m["title"] = "Synthetic “fixture” — ü"
    return m


def rich():
    """A schema 2 document using every natively validated part: musical time with ramps, meters and grouping,
    every Instrument binding, Audio Tracks and Clips anchored to beats and to time, Track context, annotations
    of every non-chord kind and Performances with every registry parameter."""
    m = mi_support.manifest()
    m["instruments"] += [
        {"id": "keys-sfz", "engine": "sfizz", "path": "project:Assets/keys.sfz", "name": "Keys",
         "sample_pitch": {"mode": "chromatic", "root_key": 60, "tune_cents": 3.5},
         "articulations": {"staccato": {"keyswitch": 24}, "legato": {"keyswitch": 25}}},
        {"id": "drum-sfz", "engine": "sfizz", "path": "project:Assets/drum.sfz", "sample_pitch": {"mode": "native"}},
        {"id": "lead-graph", "engine": "graph", "path": "project:Assets/lead.graph", "voices": 1,
         "parameters": {"cutoff": 1200, "q": 0.7},
         "native": {"graph": {"owner": "MI-SYNTH", "id": "lead", "revision": SHA}, "policy": "legato",
                    "pitch": "key", "velocity_curve": 2, "macros": [
                        {"id": "bright", "label": "Brightness", "value": 0.25,
                         "destinations": [{"parameter": "cutoff", "at_minimum": 200, "at_maximum": 8000}]}]}},
        {"id": "pad-surge", "engine": "surge", "path": "project:Assets/pad.fxp", "voices": 8},
    ]
    m["tracks"].append({"id": "surge", "name": "Surge", "instrument": "pad-surge", "bus": "electronic", "gain_db": 0,
                        "pan": 0.25, "expression": [{"beat": 0, "value": 1}, {"beat": 8.5, "value": 0.5}]})
    m["patterns"].append({"id": "hold", "revision": 1, "duration": 8, "description": "Held chord",
                          "events": [{"id": "h-0", "kind": "note", "beat": 0, "duration": 3.75, "key": 60, "velocity": 70},
                                     {"id": "h-1", "kind": "note", "beat": 4, "duration": 4, "key": 60, "velocity": 70}]})
    m["clips"].append({"id": "c-hold", "pattern": "hold", "pattern_revision": 1, "track": "surge", "start": 8,
                       "source_start": 0, "duration": 8})
    m["time"] = {"tempo": [{"id": "t0", "beat": 0, "bpm": 120, "transition": "linear"},
                           {"id": "t1", "beat": 8, "bpm": 90},
                           {"id": "t2", "beat": 16, "bpm": 60, "unit": "3/8"},
                           {"id": "t3", "beat": 24.5, "bpm": 132.25}],
                 "meter": [{"id": "m0", "beat": 0, "numerator": 4, "denominator": 4},
                           {"id": "m1", "beat": 16, "numerator": 7, "denominator": 8, "grouping": [2, 2, 3]},
                           {"id": "m2", "beat": 23, "numerator": 3, "denominator": 4}]}
    m["audio_tracks"] = [{"id": "rec", "name": "Recording", "bus": "electronic", "gain_db": -3, "pan": 0,
                          "expression": [{"beat": 2, "value": 1.5}]}]
    m["audio_clips"] = [
        {"id": "a-1", "track": "rec", "asset": "recording-" + SHA, "sha256": SHA, "source_rate": 44100,
         "source_start": 0, "source_end": 88200, "start": 1.5, "gain_db": -2.5, "fade_in": 100, "fade_out": 200},
        {"id": "a-2", "track": "rec", "asset": "sample-" + SHA, "sha256": SHA, "source_rate": 48000,
         "source_start": 100, "source_end": 24100, "anchor": "time", "start_seconds": 3.25, "repeats": 3},
    ]
    m["track_context"] = [{"track": "lead", "roles": ["melody", "lead"], "pitchedness": "pitched"},
                          {"track": "rec", "note": "Room take"}]
    provenance = {"source": "agent", "agent": "claude", "revision": SHA}
    m["annotations"] = [
        {"id": "an-key", "kind": "key", "target": {"type": "section", "section": "mi-a"},
         "value": {"tonic": "D", "mode": "minor"}, "provenance": {"source": "human"}},
        {"id": "an-motif", "kind": "motif", "value": {"label": "Motif"}, "provenance": provenance,
         "target": {"type": "occurrences", "occurrences": [{"kind": "pattern-event", "clip": "c-motif-1", "event": "m-0"},
                                                            {"kind": "audio-clip", "clip": "a-1"}]}},
        {"id": "an-form", "kind": "form", "value": {"label": "A"}, "provenance": {"source": "legacy-migration",
         "legacy": {"field": "harmony", "index": 0, "text": "Dm"}},
         "target": {"type": "pattern", "pattern": "motif", "pattern_revision": 1, "events": ["m-0"]}},
        {"id": "an-note", "kind": "comment", "value": {"text": "Lift here"},
         "provenance": {"source": "accepted-observation", "observation": SHA},
         "target": {"type": "span", "start": 4, "end": 6.5, "tracks": ["lead"]}},
    ]
    human = {"source": "human"}
    m["performances"] = [{"id": "warm", "name": "Warm", "description": "Gentle", "directives": [
        {"id": "d1", "target": {"kind": "pattern-event", "pattern": "motif", "pattern_revision": 1, "event": "m-1"},
         "parameter": "timing.onset", "value": {"beats": -0.05, "ms": 12}, "provenance": human},
        {"id": "d2", "target": {"kind": "occurrence", "clip": "c-motif-1", "event": "m-2"}, "parameter": "timing.gate",
         "value": {"factor": 1.5}, "provenance": human, "note": "Longer"},
        {"id": "d3", "target": {"kind": "section", "section": "mi-b"}, "parameter": "dynamics.level",
         "value": {"mark": "mf"}, "provenance": {"source": "agent", "agent": "claude"}},
        {"id": "d4", "target": {"kind": "span", "start": 0, "end": 8}, "parameter": "dynamics.curve",
         "value": {"points": [{"beat": 0, "db": -6}, {"beat": 4, "db": 0}]}, "provenance": human},
        {"id": "d5", "target": {"kind": "clip", "clip": "c-motif-2"}, "parameter": "pitch.vibrato",
         "value": {"length_percent": 50}, "provenance": human},
        {"id": "d6", "target": {"kind": "clip", "clip": "c-broad"}, "parameter": "pitch.bend",
         "value": {"points": [{"beat": 0, "cents": 0}, {"beat": 1, "cents": -100}]}, "provenance": human},
        {"id": "d7", "target": {"kind": "clip", "clip": "c-other"}, "parameter": "expression.curve",
         "value": {"points": [{"beat": 0.5, "value": 0.9}]}, "provenance": {"source": "proposal", "proposal": "p-1"}},
        {"id": "d8", "target": {"kind": "pattern-event", "pattern": "motif", "pattern_revision": 1, "event": "m-3"},
         "parameter": "articulation", "value": {"name": "staccato"}, "provenance": human},
        {"id": "d9", "target": {"kind": "section", "section": "mi-a", "tracks": ["lead"]}, "parameter": "dynamics.level",
         "value": {"steps": -4}, "provenance": human},
        {"id": "d10", "target": {"kind": "vocal-phrase", "track": "v", "phrase": "p"}, "parameter": "vocal.tension",
         "value": {"points": [{"beat": 0, "value": 20}]}, "provenance": human},
    ]}, {"id": "dry", "name": "Dry"}]
    m["selected_performance"] = "warm"
    return m


def pickup():
    """Musical time with a pickup bar and a meter change right after it."""
    m = mi_support.manifest()
    m["meter"] = "3/4"
    m["time"] = {"tempo": [{"id": "t0", "beat": 0, "bpm": 120}], "pickup": 1,
                 "meter": [{"id": "m0", "beat": 0, "numerator": 3, "denominator": 4},
                           {"id": "m1", "beat": 1, "numerator": 6, "denominator": 8}]}
    return m


def documents():
    yield "procedural-reference", (FIXTURES / "procedural-reference/Composition/project.json").read_bytes()
    yield "mi-manifest", json.dumps(mi_support.manifest()).encode()
    yield "rich", json.dumps(rich(), indent=2).encode()
    yield "pickup", json.dumps(pickup()).encode()
    for k in (5, 50):
        yield f"scaled-{k}", json.dumps(scaled(k), indent=2).encode()


@pytest.mark.parametrize("name", [name for name, _ in documents()])
def test_every_fixture_is_accepted_with_the_oracles_document(name):
    raw = dict(documents())[name]
    assert agree(raw) == "accepted"
    if name == "scaled-50":
        assert 800 * 1024 < len(raw) < 850 * 1024      # the reference size of the #75 measurement


def test_operation_validation_of_a_decoded_value_agrees():
    """The composition transaction validates the edited value as schema 2 (ProjectV2.model_validate)."""
    for value in (rich(), mi_support.manifest(), scaled(5)):
        status, payload = mia_core.project_check_value(value, 2)
        assert status == "accepted"
        assert payload == canonical(ProjectV2.model_validate(value).model_dump())
    legacy = json.loads((FIXTURES / "procedural-reference/Composition/project.json").read_text())
    assert mia_core.project_check_value(legacy, 2)[0] == "refused"      # schema 1 is not a schema 2 document
    assert mia_core.project_check_value([], 2)[0] == "refused"


# ---- seeded mutations ----------------------------------------------------------------------------------------------

VALUES = [None, True, False, 0, 1, -1, 2, 7, 127, 128, 48000, 0.0, -0.0, 0.5, 1.0, 2.0, -1.5, 1e-9, 4.000000000000001,
          99999.99, 1e20, "", "x", "1", "4/4", "7/8", "1/4", "linear", "beat", "time", "chord", "neutral", SHA,
          "recording-" + SHA, [], [1], {}, {"a": 1}]


def paths_of(value, prefix=()):
    yield prefix
    if isinstance(value, dict):
        for key, item in value.items():
            yield from paths_of(item, (*prefix, key))
    elif isinstance(value, list):
        for index, item in enumerate(value):
            yield from paths_of(item, (*prefix, index))


def at(value, path):
    for step in path:
        value = value[step]
    return value


def mutate(rng, document):
    """One structural or value change somewhere in the document."""
    value = copy.deepcopy(document)
    for _ in range(rng.choice((1, 1, 1, 2, 3))):
        path = rng.choice(list(paths_of(value)))
        if not path:
            continue
        parent, key = at(value, path[:-1]), path[-1]
        current = parent[key]
        roll = rng.random()
        if roll < 0.15 and isinstance(parent, dict):
            del parent[key]                                    # a missing field
        elif roll < 0.2 and isinstance(parent, dict):
            parent["unexpected"] = 1                           # an extra field
        elif roll < 0.3 and isinstance(parent, list):
            parent.append(copy.deepcopy(current))              # a duplicated entry (identities collide)
        elif roll < 0.4 and isinstance(parent, list) and len(parent) > 1:
            parent.reverse()                                   # order (timelines, sections)
        elif roll < 0.55 and isinstance(current, (int, float)) and not isinstance(current, bool):
            parent[key] = rng.choice((current + rng.choice((-1, 1)) * rng.choice((0.5, 1, 4, 0.001, 1e-7, 100)),
                                      current * rng.choice((-1, 2, 0.5, 1000)), float(current), int(current)))
        elif roll < 0.6 and isinstance(current, str):
            parent[key] = rng.choice(("", current + "-x", current.upper(), "#" + current, current * 2))
        else:
            parent[key] = copy.deepcopy(rng.choice(VALUES))
    return value


def test_seeded_mutations_reach_the_oracles_verdict():
    rng = random.Random(104)
    bases = [rich(), pickup(), mi_support.manifest(),
             json.loads((FIXTURES / "procedural-reference/Composition/project.json").read_text())]
    outcomes = {"accepted": 0, "refused": 0, "unsupported": 0}
    for case in range(FUZZ_CASES):
        document = mutate(rng, bases[case % len(bases)])
        outcomes[agree(json.dumps(document).encode())] += 1
    # Mutations must exercise both outcomes; Unsupported only comes from number strings here.
    assert outcomes["accepted"] > FUZZ_CASES // 20 and outcomes["refused"] > FUZZ_CASES // 2, outcomes
    assert outcomes["unsupported"] < FUZZ_CASES // 20, outcomes


@pytest.mark.parametrize("text", [
    b"", b"[]", b"null", b"{", b'{"id": 1,}', b"{} x", b"\xef\xbb\xbf{}", b'{"a": NaN}', b'{"a": 1e400}',
    b'{"a": "\\ud800"}', b'{"a": "\x01"}', b"\xff\xfe{\x00}\x00", b'{"a": 1, "a": 2}', b" \n{}\t",
])
def test_json_edge_cases_follow_python(text):
    status, _ = mia_core.project_check(text)
    accepted, _ = oracle(text)
    assert status in ("refused", "unsupported") and not accepted or status == "unsupported"


def test_parts_only_python_validates_are_unsupported():
    sung = mi_support.sung(mi_support.manifest())
    chord = rich()
    chord["annotations"].append({"id": "an-chord", "kind": "chord", "value": {"symbol": "Dm7"},
                                 "provenance": {"source": "human"}, "target": {"type": "section", "section": "mi-a"}})
    produced = mi_support.manifest()
    produced["productions"] = [{"id": "p", "name": "P", "buses": [{"id": "g", "name": "G"}],
                                "default_channel": {"output": "g"}}]
    numbers = mi_support.manifest()
    numbers["tempo"] = "120"
    for document in (sung, chord, produced, numbers):
        assert mia_core.project_check(json.dumps(document).encode())[0] == "unsupported"
        read_project(json.dumps(document))          # Python decides (and accepts) each one
    # A native refusal still stands for a document that also has deferred parts.
    broken = mi_support.sung(mi_support.manifest())
    broken["clips"][0]["track"] = "nowhere"
    assert mia_core.project_check(json.dumps(broken).encode())[0] == "refused"


# ---- TimeMap -----------------------------------------------------------------------------------------------------

def test_timemap_conversions_equal_python():
    rng = random.Random(4)
    beats = [0, 0.5, 1, 7.999, 8, 8.000000001, 12.3456789, 16, 20.25, 23, 24.5, 30, 31.999, 32, 40, 1e-9]
    beats += [round(rng.uniform(0, 32), rng.choice((2, 6, 12))) for _ in range(300)]
    seconds = [0, 0.25, 1, 3.3333333, 5, 7.5, 9.999, 12, 15, 20] + [rng.uniform(0, 25) for _ in range(300)]
    for document in (rich(), pickup(), mi_support.manifest()):
        raw = json.dumps(document).encode()
        native = mia_core.timemap_probe(raw, beats, seconds)
        python = TimeMap.of(ProjectV2.model_validate(document))
        assert native["constant"] == python.constant_tempo
        assert native["seconds"] == [python.seconds(b) for b in beats]
        assert native["tempo_at"] == [python.tempo_at(b) for b in beats]
        assert native["frame_float_round"] == [python.frame_float_round(b) for b in beats]
        assert native["frame_decimal_half_up"] == [python.frame_decimal_half_up(b) for b in beats]
        assert native["beats"] == [python.beats(s) for s in seconds]


# ---- the switch --------------------------------------------------------------------------------------------------

@pytest.fixture
def counts():
    native_project.counts.clear()
    yield native_project.counts
    native_project.counts.clear()


def test_switch_selects_who_decides(monkeypatch, counts):
    raw = json.dumps(rich()).encode()
    expected = canonical(read_project(raw).model_dump())
    for mode, side in (("off", "python"), ("on", "native"), ("auto", "native"), ("check", "checked-accepted")):
        monkeypatch.setenv("MIA_NATIVE_PROJECT", mode)
        counts.clear()
        assert canonical(read_project(raw).model_dump()) == expected
        assert counts == {side: 1}
    monkeypatch.setenv("MIA_NATIVE_PROJECT", "sometimes")
    with pytest.raises(ValueError, match="MIA_NATIVE_PROJECT"):
        read_project(raw)


def test_a_native_refusal_keeps_pythons_wording(monkeypatch, counts):
    monkeypatch.setenv("MIA_NATIVE_PROJECT", "on")
    value = mi_support.manifest()
    value["clips"][0]["start"] = 30
    with pytest.raises(ValueError, match="after the end of the arrangement at beat 32"):
        read_project(json.dumps(value))
    assert counts == {"refused": 1}


def test_check_mode_reports_a_disagreement(monkeypatch, counts):
    monkeypatch.setenv("MIA_NATIVE_PROJECT", "check")
    raw = json.dumps(mi_support.manifest())
    monkeypatch.setattr(native_project, "_verdict", lambda *args: ("refused", "invented"))
    with pytest.raises(native_project.NativeMismatch):
        read_project(raw)
    monkeypatch.setattr(native_project, "_verdict", lambda *args: ("accepted", b"{}"))
    with pytest.raises(native_project.NativeMismatch):
        read_project(raw)
