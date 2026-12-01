# SPDX-License-Identifier: GPL-3.0-or-later
"""Graph integrity, bounded execution, and decoded PCM evidence."""
from copy import deepcopy
import json
from pathlib import Path
import shutil

import numpy as np
import pytest
import soundfile as sf

from tools import paths, sfizz, studio
from tools.sound_graph import SoundGraph
from tools.sound_graph_compile import compile_graph
from tools.sound_graph_render import audio_file, preview_folder, render_graph

FIXTURE = Path(__file__).parent / "fixtures" / "sound-graph" / "graph.json"


@pytest.fixture
def graph():
    return json.loads(FIXTURE.read_text())


@pytest.fixture
def isolated_cache(tmp_path, monkeypatch):
    monkeypatch.setattr(paths, "STUDIO", tmp_path)


def node(identity, primitive, **parameters):
    return {"id": identity, "primitive": primitive, "parameters": parameters}


def connect(source, target, port="input"):
    return {"source": {"node": source}, "target": {"node": target, "port": port}}


def modulate(source, target, parameter, depth):
    return {"source": {"node": source}, "node": target, "parameter": parameter, "depth": depth}


def route(nodes, wires=(), links=(), duration=1):
    return {"duration": duration, "nodes": nodes, "connections": list(wires),
            "modulation": list(links), "output": {"node": nodes[-1]["id"]}}


def samples(graph):
    result = render_graph(graph)
    return sf.read(audio_file(result["key"]))[0], result


def test_graph_fixture_renders_and_repeats(graph, isolated_cache):
    first_audio, first = samples(graph)
    assert first_audio.shape == (48_000,)
    assert 0.41 < first["peak"] < 0.43
    assert {428.0, 440.0, 452.0} <= set(first["profile"]["dominant_hz"])
    assert first["profile"]["duration"] == 1
    assert first["profile"]["fundamental_hz"] is None
    shutil.rmtree(preview_folder(first["key"]))
    second_audio, second = samples(graph)
    assert first == second
    np.testing.assert_array_equal(first_audio, second_audio)
    audio_file(second["key"]).write_bytes(b"damaged")
    with pytest.raises(ValueError, match="damaged"):
        audio_file(second["key"])
    assert render_graph(graph) == first


def test_canonical_graph_fills_defaults_and_ignores_list_order(graph):
    first = compile_graph(graph)
    reordered = deepcopy(graph)
    reordered["nodes"].reverse()
    del reordered["nodes"][1]["parameters"]["rate"]
    reordered["nodes"][1]["parameters"]["rate"] = 12.0
    assert compile_graph(reordered) == first
    assert compile_graph(first["graph"]) == first
    standard = route([node("tone", "sine"), node("volume", "gain")], [connect("tone", "volume")])
    assigned = deepcopy(standard)
    assigned["nodes"][0]["parameters"]["frequency"] = 220
    assert compile_graph(standard) == compile_graph(assigned)
    assert json.loads((paths.resolve("studio:schemas/sound-graph.schema.json")).read_text()) == SoundGraph.model_json_schema()


@pytest.mark.parametrize(("mutation", "message"), [
    (lambda graph: graph["nodes"].append(graph["nodes"][0]), "unique"),
    (lambda graph: graph["nodes"][0]["parameters"].update(frequency=float("nan")), "finite"),
    (lambda graph: graph["nodes"][0]["parameters"].update(frequency=True), "valid number"),
    (lambda graph: graph["nodes"][0]["parameters"].update(frequency=50_000), "frequency"),
    (lambda graph: graph["nodes"][0].update(primitive="raw-faust"), "Unknown primitive"),
    (lambda graph: graph.update(output={"node": "movement"}), "audio"),
    (lambda graph: graph.update(output={"node": "missing"}), "Unknown output"),
    (lambda graph: graph["connections"].append(connect("volume", "volume")), "already has"),
    (lambda graph: graph["connections"].__setitem__(0, connect("volume", "volume")), "cycles"),
    (lambda graph: graph["connections"].__setitem__(0, connect("movement", "volume")), "audio"),
    (lambda graph: graph["connections"].__setitem__(0, connect("tone", "volume", "unknown")), "Unknown audio input"),
    (lambda graph: graph["connections"].clear(), "needs audio"),
    (lambda graph: graph["modulation"].append(modulate("movement", "volume", "level", .1)), "already has"),
    (lambda graph: graph["modulation"][0].update(depth=.9), "exceeds"),
    (lambda graph: graph["modulation"][0].update(parameter="unused"), "does not accept"),
    (lambda graph: graph["nodes"].extend([node(f"more-{i}", "sine") for i in range(32)]), "32"),
])
def test_invalid_graphs_are_rejected(graph, mutation, message):
    mutation(graph)
    with pytest.raises(ValueError, match=message):
        compile_graph(graph)


def test_fanout_expansion_is_bounded():
    nodes = [node("tone", "sine")]
    wires = []
    for index in range(9):
        identity, source = f"mix-{index}", nodes[-1]["id"]
        nodes.append(node(identity, "mix"))
        wires.extend([connect(source, identity, "left"), connect(source, identity, "right")])
    with pytest.raises(ValueError, match="Expanded graph"):
        compile_graph(route(nodes, wires))


@pytest.mark.parametrize("primitive", ["sine", "triangle", "saw", "square", "pulse", "impulse"])
def test_generators_produce_bounded_audio(primitive, isolated_cache):
    graph = route([node("generator", primitive), node("level", "gain")],
                  [connect("generator", "level")], duration=.283)
    pcm, result = samples(graph)
    assert len(pcm) == 13_584 and 0.01 < result["peak"] < .25
    if primitive == "impulse":
        assert np.count_nonzero(pcm) == 1
    else:
        assert result["profile"]["dominant_hz"][0] == pytest.approx(220, abs=2)


def test_parallel_additive_gain_and_saturation(isolated_cache):
    nodes = [node("tone", "sine", frequency=220), node("upper", "sine", frequency=440),
             node("tone-level", "amplitude", level=.25), node("upper-level", "gain", decibels=-18),
             node("sum", "mix"), node("limit", "soft-clip", drive=5)]
    wires = [connect("tone", "tone-level"), connect("upper", "upper-level"),
             connect("tone-level", "sum", "left"), connect("upper-level", "sum", "right")]
    pcm, result = samples(route(nodes[:-1], wires))
    spectrum = np.abs(np.fft.rfft(pcm))
    assert spectrum[220] / spectrum[440] == pytest.approx(.25 / 10**(-18/20), rel=.005)
    _, limited = samples(route(nodes, wires + [connect("sum", "limit")]))
    assert limited["peak"] < .5
    with pytest.raises(ValueError, match="audition ceiling"):
        render_graph(route([node("tone", "sine")]))
    muted = route([node("tone", "sine"), node("level", "amplitude", level=0)], [connect("tone", "level")])
    assert render_graph(muted)["state"] == "silent"


def test_seeded_noise_and_filter_response(isolated_cache):
    nodes = [node("noise", "noise", seed=41), node("level", "gain", decibels=-24)]
    wires = [connect("noise", "level")]
    raw_audio, raw = samples(route(nodes, wires))
    folder = preview_folder(raw["key"])
    shutil.rmtree(folder)
    repeated, _ = samples(route(nodes, wires))
    np.testing.assert_array_equal(raw_audio, repeated)
    nodes[0]["parameters"]["seed"] = 73
    distinct, _ = samples(route(nodes, wires))
    assert not np.array_equal(raw_audio, distinct)
    for name in ("low-pass", "high-pass"):
        filtered = route(nodes + [node("filter", name, cutoff=1200)], wires + [connect("level", "filter")])
        centroid = render_graph(filtered)["profile"]["centroid"]
        assert (centroid < raw["profile"]["centroid"]) if name=="low-pass" else (centroid > raw["profile"]["centroid"])


def test_envelope_sweep_and_modulated_filter(isolated_cache):
    nodes = [node("pitch", "ramp", seconds=1), node("tone", "sine", frequency=220),
             node("envelope", "attack-decay", attack=.15, decay=.65), node("lfo", "lfo", rate=2),
             node("filter", "low-pass", cutoff=1600), node("level", "amplitude", level=0)]
    wires = [connect("tone", "filter"), connect("filter", "level")]
    links = [modulate("pitch", "tone", "frequency", 660), modulate("envelope", "level", "level", .4),
             modulate("lfo", "filter", "cutoff", 800)]
    pcm, swept = samples(route(nodes,wires,links))
    assert swept["profile"]["attack"] == pytest.approx(.15, abs=.04)
    assert np.max(np.abs(pcm[40_000:])) < .00001
    def dominant(segment):
        return 48_000 / len(segment) * np.argmax(np.abs(np.fft.rfft(segment)))
    assert dominant(pcm[24_000:28_800]) > dominant(pcm[7_200:12_000]) + 160
    fm = route([node("lfo", "lfo", rate=12), node("tone", "sine", frequency=440), node("level", "gain")],
               [connect("tone", "level")], [modulate("lfo", "tone", "frequency", 8)])
    spectrum = np.abs(np.fft.rfft(samples(fm)[0]))
    assert spectrum[428] > 100 and spectrum[452] > 100


def test_project_graph_revision_history_and_variation(tmp_path, monkeypatch, graph):
    from tools.sound_graph_store import graph_fork, graph_inspect, graph_list, graph_save

    spec = tmp_path / "Projects/TEST/Composition/project.json"
    spec.parent.mkdir(parents=True)
    spec.write_text('{"id":"TEST"}')
    monkeypatch.setattr(paths, "ROOT", tmp_path)

    first = graph_save("TEST", "pulse", "Pulse", graph)
    assert graph_list("TEST")[0]["revision"] == first["revision"]
    tuned = deepcopy(first["graph"])
    next(node for node in tuned["nodes"] if node["id"]=="tone")["parameters"]["frequency"] = 330
    second = graph_save("TEST", "pulse", "Pulse", tuned, first["edit_token"])
    with pytest.raises(ValueError, match="Graph changed"):
        graph_save("TEST", "pulse", "Stale", graph, first["edit_token"])
    restored = graph_save("TEST", "pulse", "Pulse", graph, second["edit_token"])
    assert restored["revision"] == first["revision"]
    assert restored["edit_token"] != first["edit_token"]
    assert graph_inspect("TEST", "pulse", second["revision"])["graph"] == second["graph"]
    variant = graph_fork("TEST", "pulse", second["revision"], "pulse-alt", "Lower pulse")
    assert variant["id"] == "pulse-alt" and variant["revision"] == second["revision"]
    assert variant["origin"]["revision"] == second["revision"]
    assert graph_inspect("TEST", "pulse")["revision"] == first["revision"]
    with pytest.raises(ValueError, match="graph ID"):
        graph_save("TEST", "../shared", "Bad", graph)
    assert spec.read_text() == '{"id":"TEST"}'
    relative = f"project:Assets/SoundGraphs/pulse/revisions/{first['revision']}.json"
    snapshot = paths.resolve(relative, "TEST")
    outside = tmp_path / "outside.json"
    snapshot.rename(outside)
    snapshot.symlink_to(outside)
    with pytest.raises(ValueError, match="escapes its owner"):
        graph_inspect("TEST", "pulse", first["revision"])


def test_reference_collection_is_lazy_and_measurements_are_pinned(monkeypatch):
    from tools import mia_core
    from tools import sound_graph_resources as resources

    def unexpected_render(*args, **kwargs):
        pytest.fail("Catalog browsing must not render graph audio")

    monkeypatch.setattr(resources, "render_graph", unexpected_render)
    catalog = mia_core.library(definition="graph", measure=False)
    assert len(catalog) == 12 and all(row["preview"] is None for row in catalog)
    measured = mia_core.library(definition="graph", measure=True, sort="centroid")
    assert len(measured) == len(catalog)
    assert measured[0]["preview"]["profile"]["centroid"] < measured[-1]["preview"]["profile"]["centroid"]
    for entry in measured:
        graph = resources.pinned_graph(None, entry["graph_id"], entry["graph_revision"])
        assert compile_graph(graph)["revision"] == entry["preview"]["revision"]
        assert entry["preview"]["profile"]["method"] == "mia-power-v2"


def test_project_sound_preset_and_retained_sweep(graph, tmp_path, monkeypatch, isolated_cache):
    from tools import mia_core
    from tools.sound_graph_resources import experiment_audio
    from tools.sound_graph_store import graph_save

    spec = tmp_path / "Projects/TEST/Composition/project.json"
    spec.parent.mkdir(parents=True)
    spec.write_text('{"id":"TEST"}')
    monkeypatch.setattr(paths, "ROOT", tmp_path)
    entry = graph_save("TEST", "pulse", "Pulse", graph)
    fields = {"graph_id": "pulse", "graph_revision": entry["revision"]}
    record = mia_core.dispatch("graph_sound_save", {"project_id": "TEST", "sound": {
        **fields,"id":"project-pulse","name":"Project Pulse","morphology":"pulsating",
        "purpose":"Reference modulation for the test.",
    }})
    preset = mia_core.dispatch("graph_preset_save", {"project_id": "TEST", "preset": {
        **fields,"id":"lower","name":"Lower pulse","assignments":{"pitch":330},
    }})
    assert preset["assignments"]["pitch"] == 330
    assert mia_core.dispatch("graph_preset_list",{
        "project_id":"TEST","graph_id":"pulse","revision":entry["revision"],
    }) == [preset]
    take = mia_core.dispatch("graph_sound_preview", {"project_id":"TEST","sound_id":record["id"],"assignments":preset["assignments"]})
    assert take["profile"]["dominant_hz"][0] == 330
    changed = deepcopy(entry["graph"])
    next(node for node in changed["nodes"] if node["id"]=="movement")["parameters"]["rate"] = 19
    newer = graph_save("TEST","pulse","Pulse",changed,entry["edit_token"])
    adjusted = mia_core.dispatch("graph_sound_preview", {
        "project_id":"TEST","sound_id":record["id"],"assignments":preset["assignments"],
        "graph_revision":newer["revision"],
    })
    assert {311,330,349} <= set(adjusted["profile"]["dominant_hz"])
    assert adjusted["pcm_sha256"] != take["pcm_sha256"]
    assert adjusted["graph"]["nodes"] != take["graph"]["nodes"]
    siblings = mia_core.dispatch("graph_sounds", {"project_id":"TEST"})
    assert siblings == [record]
    args={"project_id":"TEST","graph_id":"pulse","revision":entry["revision"],"parameter":"pitch",
          "start":220,"end":440,"count":3,"scale":"log"}
    result = mia_core.dispatch("graph_sweep",args)
    assert result["variants"][1]["assignment"]["pitch"] == pytest.approx((220*440)**.5)
    assert len({row["preview"]["pcm_sha256"] for row in result["variants"]}) == 3
    for i,row in enumerate(result["variants"]):
        shutil.rmtree(preview_folder(row["preview"]["key"]))
        assert experiment_audio("TEST",result["id"],i).is_file()
    assert mia_core.dispatch("graph_sweep",args) == result
    experiment_audio("TEST",result["id"],0).write_bytes(b"damaged")
    with pytest.raises(ValueError,match="checksum"):
        mia_core.dispatch("graph_sweep",args)


def graph_sampler_draft(graph, root, monkeypatch):
    from tools import mia_core, studio
    from tools.sound_graph_store import graph_save

    shared = paths.ROOT / "Shared"
    (root / "Shared").symlink_to(shared, target_is_directory=True)
    (root / "Projects").mkdir()
    monkeypatch.setattr(paths,"ROOT",root)
    project = "GRAPH-TEST"
    mia_core.dispatch("create",{"id":project,"title":"Graph sampler fixture","kind":"engineering"})
    first = graph_save(project,"signal","Signal",graph)
    mia_core.dispatch("graph_sound_save",{"project_id":project,"sound":{
        "id":"first","name":"First graph signal","graph_id":"signal","graph_revision":first["revision"],
        "morphology":"pulsating","purpose":"Exercise the graph sampler with source-only authored values.",
    }})
    initial = studio.sha(paths.locate(project))
    assigned = mia_core.dispatch("graph_sample_assign",{
        "project_id":project,"revision":initial,"sound_id":"first","owner_id":project,
        "sample_pitch":{"mode":"chromatic","root_key":69,"tune_cents":0},
        "notes":[{"beat":0,"duration":1.5,"pitch":69,"velocity":82}],
    })
    return project, initial, first, assigned


def test_graph_fixture_registers_exact_sampler_and_migrates(graph,tmp_path,monkeypatch,isolated_cache):
    from tools import mia_core, studio
    from tools.composition_ops import migration

    project, initial, first, assigned = graph_sampler_draft(graph,tmp_path,monkeypatch)
    asset = next(item for item in assigned["assets"] if item.get("origin_kind")=="graph-sound")
    snapshot=paths.resolve(asset["graph_snapshot"],project)
    assert studio.sha(snapshot)==asset["graph_snapshot_sha256"]
    assert compile_graph(json.loads(snapshot.read_text()))["revision"]==first["revision"]
    assert studio.sha(paths.resolve(asset["path"],project))==asset["sha256"]
    assert asset["graph_revision"]==first["revision"]
    assert "pitch_keycenter=69" in paths.resolve(assigned["project"]["instruments"][0]["path"],project).read_text()
    with pytest.raises(ValueError,match="Project changed"):
        mia_core.dispatch("graph_sample_assign",{"project_id":project,"revision":initial,"sound_id":"first",
                                                 "sample_pitch":{"mode":"native"}})
    preview=migration(project,assigned["revision"])
    converted=migration(project,assigned["revision"],preview["preview_token"], apply=True)
    assert converted["project"]["schema_version"]==2
    assert len(converted["project"]["clips"])==1
    assert studio.validate(studio.load(project))["source_checksums"][asset["graph_snapshot"]]==asset["graph_snapshot_sha256"]


def test_native_graph_sampler_production_and_explicit_replacement(graph,tmp_path,monkeypatch,isolated_cache):
    import ctypes.util

    from tools import mia_core
    from tools.sound_graph_store import graph_save

    if not list((sfizz.STUDIO/".local/sfizz-build").rglob("libsfizz.so")) and not ctypes.util.find_library("sfizz"):
        pytest.skip("Native graph sampler production requires sfizz")
    studio_overlay=tmp_path/".studio"
    studio_overlay.symlink_to(studio.STUDIO,target_is_directory=True)
    monkeypatch.setattr(studio,"ROOT",tmp_path)
    monkeypatch.setattr(studio,"STUDIO",studio_overlay)
    project, _, first, assigned = graph_sampler_draft(graph,tmp_path,monkeypatch)
    lane = assigned["project"]["tracks"][0]
    old = studio.load(project)
    monkeypatch.setattr(paths,"RUN","first")
    studio.render_project(old)
    first_stem = paths.audio_path(old,lane["id"]+".wav")
    before=sf.read(first_stem)[0]

    changed=deepcopy(first["graph"])
    next(node for node in changed["nodes"] if node["id"]=="tone")["parameters"]["frequency"]=330
    updated=graph_save(project,"signal","Signal",changed,first["edit_token"])
    monkeypatch.setattr(paths,"RUN","unchanged")
    studio.render_project(studio.load(project))
    repeated=sf.read(paths.audio_path(old,lane["id"]+".wav"))[0]
    np.testing.assert_array_equal(before,repeated)

    mia_core.dispatch("graph_sound_save",{"project_id":project,"sound":{
        "id":"second","name":"Second graph signal","graph_id":"signal","graph_revision":updated["revision"],
        "morphology":"pulsating","purpose":"Verify explicit graph sample replacement.",
    }})
    after=mia_core.dispatch("graph_sample_assign",{"project_id":project,"revision":assigned["revision"],
        "sound_id":"second","owner_id":project,"replace_track":lane["id"],
        "sample_pitch":{"mode":"chromatic","root_key":69,"tune_cents":0},
    })
    assert after["project"]["tracks"][0]["notes"]==lane["notes"]
    assert after["project"]["tracks"][0]["instrument"]!=lane["instrument"]
    monkeypatch.setattr(paths,"RUN","changed")
    studio.render_project(studio.load(project))
    second_stem=paths.audio_path(old,lane["id"]+".wav")
    later=sf.read(second_stem)[0]
    assert np.max(np.abs(before))>.01 and np.max(np.abs(later))>.01
    assert not np.array_equal(before,later)
    np.testing.assert_array_equal(before,sf.read(first_stem)[0])
