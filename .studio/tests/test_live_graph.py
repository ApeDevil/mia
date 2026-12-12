# SPDX-License-Identifier: GPL-3.0-or-later
"""Live graph synthesis (#59): which native Graph Instruments the Keyboard can synthesize live, and their programs.

The page's interpreter (mia-ui/live-graph-dsp.js driving the compiled DSP of engine/crates/mia-core, #92) is checked
against offline Faust renders by tests/browser/verify-live-graph-dsp.mjs (Node is not in the container). These tests pin the Core side on original
synthetic fixtures: the qualified subset and every refusal with its reason, the program's structure and its
agreement with the offline contract (release horizon, playable keys, exposed ranges), the operations' exact
identity, and that nothing is written."""
from copy import deepcopy
import json
from pathlib import Path
import re
import shutil

import pytest

from tools import live_graph, live_instruments, mia_core, native_instruments, operations, paths, studio
from tools.model import Instrument
from tools.native_graph import resolve
from tools.native_instruments import effective_graph
from tools.sound_graph_store import graph_save

from native_fixtures import beat_probe, g1_lead, g2_poly, g3_texture, g4_percussion, g5_modulation, mod, node, probe_sine, wire

FIXTURES = Path(__file__).parent / "fixtures"
PROJECT = "LIVE-GRAPH"
DSP = Path(__file__).resolve().parents[1] / "mia-ui/live-graph-dsp.js"
RUST = Path(__file__).resolve().parents[1] / "engine/crates/mia-core/src/live_graph"


def instrument(voices=8, policy="steal", parameters=None, **binding):
    return Instrument.model_validate({"id": "probe", "engine": "graph", "path": "probe", "assets": [], "voices": voices,
                                      "parameters": parameters or {},
                                      "native": {"graph": {"owner": None, "id": "probe", "revision": "0" * 64},
                                                 "policy": policy, **binding}})


def refusal(graph, **kwargs):
    with pytest.raises(live_graph.NotLive) as error:
        live_graph.program_of(graph, instrument(**kwargs))
    return str(error.value)


@pytest.mark.parametrize("make", [probe_sine, g1_lead, g2_poly, g4_percussion, g5_modulation])
def test_voice_graphs_and_linear_post_processing_qualify(make):
    graph = make()
    program = live_graph.program_of(graph, instrument())
    resolved = resolve(graph)
    assert [n["id"] for n in program["nodes"]] == list(resolved.order)
    for position, entry in enumerate(program["nodes"]):
        assert all(0 <= source < position for source in entry["inputs"].values())
        assert all(0 <= link[0] < position for links in entry["modulation"].values() for link in links)
    release = resolved.release()
    assert program["release"] == release
    span = native_instruments.playable_range(resolved)
    assert program["keys"] == live_graph._keys(span) and program["playable_hz"] == list(span)
    assert program["channels"] == resolved.channels


def test_every_operation_is_implemented_by_the_page_interpreter():
    table = DSP.read_text().split("const SPEC = {", 1)[1].split("};", 1)[0]
    implemented = set(re.findall(r"'?([a-z][a-z-]*)'?: \[\[", table))
    assert set(live_graph.VOICE_OPS.values()) == implemented


def test_the_compiled_dsp_implements_the_page_table_in_order():
    """The page names operations by their position in SPEC; the Rust table (and its static name string, which the page
    compares at load) must list the same operations with the same parameter and port counts (#92)."""
    table = DSP.read_text().split("const SPEC = {", 1)[1].split("};", 1)[0]
    page = [(name, len(re.findall(r"'[a-z]+'", params)), len(re.findall(r"'[a-z]+'", ports)))
            for name, params, ports in re.findall(r"'?([a-z][a-z-]*)'?: \[\[([^\]]*)\], \[([^\]]*)\]\]", table)]
    source = (RUST / "mod.rs").read_text().split("pub const OPERATIONS", 1)[1].split("];", 1)[0]
    rust = [(name, int(p), int(q)) for name, p, q in re.findall(r'\("([a-z-]+)", (\d), (\d)\)', source)]
    assert len(page) == 37 and rust == page
    names = re.search(r'const NAMES: &str = "([^"]+)";', (RUST / "wasm.rs").read_text(), re.S).group(1)
    assert names.replace("\\\n", "") == ",".join(name for name, _, _ in page)


def test_mia_serves_the_compiled_dsp_under_a_policy_that_allows_only_webassembly():
    from tools import mia_http
    assert mia_http.LIVE_GRAPH_WASM.name == "live-graph.wasm"
    assert "script-src 'self' 'wasm-unsafe-eval';" in mia_http.CSP and "'unsafe-eval'" not in mia_http.CSP.replace("'wasm-unsafe-eval'", "")


@pytest.mark.parametrize("make, reason", [
    (g3_texture, "runs on the render clock"),                      # a global LFO and a modulated filter after the mix
    (beat_probe, "follows the Tempo Map"),
])
def test_graphs_outside_the_subset_are_refused_with_the_reason(make, reason):
    assert reason in refusal(make())


def test_g3_names_both_render_clock_and_time_variant_post_processing():
    text = refusal(g3_texture())
    assert "lfo" in text and "filter after the Voice mix is modulated" in text


def test_non_linear_processing_after_the_voice_mix_is_refused():
    graph = g2_poly()
    graph["nodes"].append(node("clip", "soft-clip", drive=2))
    graph["connections"] = [w for w in graph["connections"] if w["source"]["node"] != "voices"] + \
        [wire("voices", "clip"), wire("clip", "out")]
    assert "after the Voice mix is not linear" in refusal(graph)


def test_legato_fixed_pitch_and_unpitched_graphs_are_refused():
    assert "legato" in refusal(g1_lead(), voices=1, policy="legato")
    assert "fixed key" in refusal(g1_lead(), pitch="fixed", fixed_key=60)
    graph = {"schema_version": 2, "channels": 1, "duration": 1.0,
             "nodes": [node("gate", "note-gate"), node("noise", "voice-noise", seed=3), node("env", "trigger-ad"), node("vca", "vca")],
             "connections": [wire("gate", "env", "gate"), wire("noise", "vca"), wire("env", "vca", "level")],
             "modulation": [], "exposed": [], "output": {"node": "vca"}}
    assert "does not read Note pitch" in refusal(graph)


def test_assignments_and_macros_are_applied_and_exposed_ranges_keep_modulation_inside_the_contract():
    graph = g5_modulation()
    graph["exposed"] = [{"id": "index", "label": "Index", "node": "carrier", "parameter": "index"},
                        {"id": "rate", "label": "Vibrato rate", "node": "lfo", "parameter": "rate"}]
    played = instrument(parameters={"index": 2.0},
                        macros=[{"id": "speed", "label": "Speed", "minimum": 0, "maximum": 1, "value": .5,
                                 "destinations": [{"parameter": "rate", "at_minimum": 1, "at_maximum": 9}]}])
    program = live_graph.program_of(graph, played)
    rows = {row["id"]: row for row in program["exposed"]}
    # index is modulated by expression (0..1) x 4 over a contract 0..12: base values may lie in 0..8.
    assert rows["index"]["value"] == 2.0 and rows["index"]["allowed"] == [0.0, 8.0] and rows["index"]["macro"] is None
    assert rows["rate"]["value"] == 5.0 and rows["rate"]["macro"] == "speed"
    carrier = next(n for n in program["nodes"] if n["id"] == "carrier")
    assert carrier["params"]["index"] == 2.0
    assert program["effective_revision"] == resolve(effective_graph(graph, played)).revision
    assert program["macros"][0]["destinations"] == [{"parameter": "rate", "at_minimum": 1.0, "at_maximum": 9.0}]


def test_voices_are_bounded_and_limitations_state_the_differences():
    played = instrument(voices=32, policy="refuse", expression=.3)
    program = live_graph.program_of(g5_modulation(), played)
    assert program["voices"] == live_graph.LIMITS["voices"] and program["declared_voices"] == 32
    text = " ".join(live_graph.limitations(program, played))
    assert "refuses more than 32" in text and "bounded at 16" in text and "resting value 0.3" in text
    poly = live_graph.program_of(g2_poly(), instrument())
    assert poly["stateful_post"] == [] and all(n["scope"] in {"voice", "post"} for n in poly["nodes"])


# ---- Operations on a synthetic project ---------------------------------------------------------------------------

@pytest.fixture
def project(tmp_path, monkeypatch):
    draft = tmp_path / f"Projects/{PROJECT}"
    shutil.copytree(FIXTURES / "procedural-reference", draft)
    spec = draft / "Composition/project.json"
    data = json.loads(spec.read_text())
    data.update(id=PROJECT, schema_version=2, tracks=[], instruments=[], patterns=[], clips=[])
    spec.write_text(json.dumps(data))
    (tmp_path / ".studio").symlink_to(studio.STUDIO, target_is_directory=True)
    monkeypatch.setattr(paths, "WORKSPACE", tmp_path)
    monkeypatch.setattr(paths, "STUDIO", tmp_path / "isolated-cache")
    monkeypatch.setattr(paths, "CACHE", (tmp_path / "isolated-cache") / ".cache")
    monkeypatch.setattr(studio, "STUDIO", tmp_path / ".studio")
    live_instruments._PROGRAMS.clear()
    graphs = {"lead": graph_save(PROJECT, "lead", "Lead", g1_lead()), "texture": graph_save(PROJECT, "texture", "Texture", g3_texture())}
    for graph_id, name in (("lead", "Lead"), ("texture", "Texture")):
        mia_core.dispatch("native_instrument_create", {"project_id": PROJECT, "revision": studio.sha(spec), "graph_id": graph_id,
                                                         "owner_id": PROJECT, "name": name, "voices": 6,
                                                         "binding": {"policy": "steal"}})
    return {"spec": spec, "graphs": graphs}


def call(operation, **arguments):
    result = mia_core.dispatch(operation, {"project_id": PROJECT, **arguments})
    operations.get(operation).result.model_validate(result)
    return result


def test_listing_names_graph_instruments_live_or_explains_why_not(project):
    rows = {row["name"]: row for row in call("live_instruments")["instruments"] if row["source"] == "project"}
    lead, texture = rows["Lead"], rows["Texture"]
    assert lead["live"]["mode"] == "graph" and lead["live"]["family"] == "Graph Instrument"
    assert lead["live"]["nodes"] == 9 and lead["live"]["voices"] == 6 and lead["live"]["exposed"] == 2
    assert texture["live"]["mode"] == "unavailable" and "render clock" in texture["live"]["reason"]


def test_prepare_returns_the_exact_program_and_refuses_a_changed_instrument(project):
    before = project["spec"].read_bytes()
    row = next(r for r in call("live_instruments")["instruments"] if r["name"] == "Lead")
    program = call("live_instrument_prepare", instrument={"source": "project", "id": row["id"]}, expected=row["digest"])
    assert program["mode"] == "graph" and program["realtime"] is True and program["instrument"]["digest"] == row["digest"]
    assert program["pinned_revision"] == project["graphs"]["lead"]["revision"]
    assert [e["id"] for e in program["exposed"]] == ["brightness", "release"]
    assert "Faust stays the reference" in program["limitations"][0]
    again = call("live_instrument_prepare", instrument={"source": "project", "id": row["id"]}, expected=row["digest"])
    assert again["key"] == program["key"]
    with pytest.raises(ValueError, match="plays no samples"):
        live_instruments.sample_file({"live_sample": [program["instrument"]["digest"]], "project": [PROJECT],
                                      "source": ["project"], "id": [row["id"]], "index": ["0"]})
    # A changed binding is a new identity: the prepared program is refused until it is chosen again.
    spec = project["spec"]
    mia_core.dispatch("native_instrument_edit", {"project_id": PROJECT, "revision": studio.sha(spec), "instrument_id": row["id"],
                                                   "binding": {"tail_seconds": .2}})
    with pytest.raises(ValueError, match="changed since it was chosen"):
        call("live_instrument_prepare", instrument={"source": "project", "id": row["id"]}, expected=row["digest"])
    assert spec.read_bytes() != before          # only the explicit edit above wrote the score


def test_listing_and_preparing_write_nothing(project):
    spec = project["spec"]
    before = spec.read_bytes()
    folder = spec.parents[1]
    files = sorted(str(p) for p in folder.rglob("*"))
    row = next(r for r in call("live_instruments")["instruments"] if r["name"] == "Lead")
    call("live_instrument_prepare", instrument={"source": "project", "id": row["id"]}, expected=row["digest"])
    assert spec.read_bytes() == before and sorted(str(p) for p in folder.rglob("*")) == files


def test_offline_realization_is_unchanged_by_live_preparation(project):
    from tools.model import Note
    source = studio.load_source(PROJECT)
    lead = next(i for i in source.instruments if i.name == "Lead")
    notes = [Note(beat=0, duration=1, pitch=60, velocity=100)]
    first, _ = native_instruments.realize(source, lead, deepcopy(notes), 48000)
    row = next(r for r in call("live_instruments")["instruments"] if r["name"] == "Lead")
    call("live_instrument_prepare", instrument={"source": "project", "id": row["id"]}, expected=row["digest"])
    second, _ = native_instruments.realize(source, lead, deepcopy(notes), 48000)
    assert first.tobytes() == second.tobytes()
