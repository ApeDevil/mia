# SPDX-License-Identifier: GPL-3.0-or-later
"""Direct v2 sample dependencies, transactions, and production discrimination."""
import ctypes.util
from copy import deepcopy
import json
from pathlib import Path
import shutil

import numpy as np
import pytest
import soundfile as sf

from tools import composition_ops, graph_instruments, mia_core, paths, sfizz, studio
from tools.sound_graph_store import graph_save

FIXTURES = Path(__file__).parent / "fixtures"
PITCH = {"mode": "chromatic", "root_key": 69}


@pytest.fixture
def authored_v2(tmp_path, monkeypatch):
    draft = tmp_path / "Projects/GRAPH-V2"
    source = FIXTURES / "procedural-reference"
    shutil.copytree(source, draft)
    spec = draft / "Composition/project.json"
    data = json.loads(spec.read_text())
    data.update(id="GRAPH-V2", schema_version=2, patterns=[], clips=[])
    for track in data["tracks"]:
        identity = track["id"]
        events = [{**note, "key": note["pitch"], "kind": "note", "id": f"{identity}-{i}"}
                  for i, note in enumerate(track.pop("notes"))]
        for event in events:
            event.pop("pitch")
        data["patterns"].append({"id": f"{identity}-pattern", "duration":16, "events":events})
        data["clips"].append({"id": f"{identity}-clip", "pattern":f"{identity}-pattern",
                              "pattern_revision":1,"track":identity,"start":0,"duration":16})
    before = paths.ROOT
    (tmp_path / "Shared").symlink_to(before / "Shared", target_is_directory=True)
    (tmp_path / ".studio").symlink_to(studio.STUDIO, target_is_directory=True)
    monkeypatch.setattr(paths,"ROOT",tmp_path)
    monkeypatch.setattr(paths,"STUDIO",tmp_path/"isolated-cache")
    monkeypatch.setattr(studio,"ROOT",tmp_path)
    monkeypatch.setattr(studio,"STUDIO",tmp_path/".studio")
    spec.write_text(json.dumps(data))
    graph = json.loads((FIXTURES/"sound-graph/graph.json").read_text())
    head = graph_save("GRAPH-V2","test","Fixture graph",graph)
    mia_core.dispatch("graph_sound_save",{"project_id":"GRAPH-V2","sound":{
        "id":"first","name":"First graph sampler","graph_id":"test","graph_revision":head["revision"],
        "morphology":"pulsating","purpose":"Direct v2 engineering fixture",
    }})
    return spec, head


def perform(operation, **args):
    project = "GRAPH-V2"
    return mia_core.dispatch(operation, {"project_id":project, "revision":studio.sha(paths.locate(project)), **args})


def create():
    result = perform("graph_instrument_create",sound_id="first",owner_id="GRAPH-V2",sample_pitch=PITCH)
    return result["changed"]["id"]


def retune(head, frequency=330):
    graph = deepcopy(head["graph"])
    next(node for node in graph["nodes"] if node["id"]=="tone")["parameters"]["frequency"] = frequency
    return graph_save("GRAPH-V2","test","Fixture graph",graph,head["edit_token"])


def test_graph_fixture_registers_in_existing_v2(authored_v2):
    _, graph = authored_v2
    original = studio.load_source("GRAPH-V2")
    instrument_id = create()
    assigned = perform("instrument_track_assign", instrument_id=instrument_id, track_id="tone")
    pinned = studio.load_source("GRAPH-V2")
    asset_id = next(item.assets[0] for item in pinned.instruments if item.id == instrument_id)
    asset = paths.registry(pinned)[asset_id]
    assert asset["graph_revision"] == graph["revision"] and asset["sample_pitch"]["root_key"] == 69
    assert pinned.patterns == original.patterns and pinned.clips == original.clips
    assert assigned["diff"][0]["type"] == "track_instrument_changed"
    assert pinned.tracks[0].model_dump(exclude={"instrument"}) == original.tracks[0].model_dump(exclude={"instrument"})
    assert pinned.tracks[1] == original.tracks[1]
    compatibility = perform("graph_instrument_create",sound_id="first",owner_id="GRAPH-V2",sample_pitch={"mode":"native"})
    with pytest.raises(ValueError,match="incompatible sampler pitch mode"):
        perform("instrument_track_assign", instrument_id=compatibility["changed"]["id"], track_id="tone")
    empty = perform("instrument_track_create", instrument_id=instrument_id, changes={"name":"Empty lane"})
    assert empty["changed"]["instrument"] == instrument_id
    assert empty["project"]["patterns"] == assigned["project"]["patterns"]


def test_v2_transaction_conflicts_failure_and_missing_bundle(authored_v2, monkeypatch):
    spec, graph = authored_v2
    before = spec.read_bytes()
    old_registry = paths.registry("GRAPH-V2")
    new = retune(graph)
    with pytest.raises(ValueError,match="Project changed"):
        mia_core.dispatch("graph_instrument_create",{"project_id":"GRAPH-V2","revision":"wrong",
            "sound_id":"first","owner_id":"GRAPH-V2","sample_pitch":PITCH})
    def fail_render(*args, **kwargs):
        raise ValueError("fixture render failure")
    with monkeypatch.context() as patch:
        patch.setattr(graph_instruments,"graph_sound_inspect",fail_render)
        with pytest.raises(ValueError,match="render failure"):
            create()
    assert spec.read_bytes() == before and paths.registry("GRAPH-V2") == old_registry
    assert not (spec.parent.parent/"Assets/GraphSamples").exists()
    save = composition_ops.mia_sound.atomic_json
    def fail_score(path, *args, **kwargs):
        if path == spec:
            raise OSError("fixture disk failure")
        return save(path,*args,**kwargs)
    with monkeypatch.context() as patch:
        patch.setattr(composition_ops.mia_sound,"atomic_json",fail_score)
        with pytest.raises(OSError,match="disk failure"):
            create()
    assert spec.read_bytes() == before and paths.registry("GRAPH-V2") == old_registry
    instrument_id = create()
    result = perform("graph_instrument_replace",instrument_id=instrument_id,scope="shared",graph_revision=new["revision"])
    current = paths.registry("GRAPH-V2")[result["changed"]["instrument"]["assets"][0]]
    sample = paths.resolve(current["path"],"GRAPH-V2")
    sample.rename(sample.with_suffix(".missing"))
    raw = spec.read_bytes()
    with pytest.raises(ValueError,match="Missing SFZ sample|changed asset"):
        perform("instrument_track_assign",instrument_id=instrument_id,track_id="tone")
    assert spec.read_bytes() == raw
    restored = perform("composition_undo")
    assert restored["project"]["instruments"][-1]["assets"] != result["project"]["instruments"][-1]["assets"]
    with pytest.raises(ValueError,match="Missing SFZ sample|changed asset"):
        perform("composition_redo")


def test_shared_replacement_fork_undo_and_redo(authored_v2):
    spec, head = authored_v2
    instrument_id = create()
    first = perform("instrument_track_assign",instrument_id=instrument_id,track_id="tone")
    second = perform("instrument_track_assign",instrument_id=instrument_id,track_id="pulse")
    prior = studio.load_source("GRAPH-V2")
    prior_asset = next(i.assets[0] for i in prior.instruments if i.id==instrument_id)
    before = spec.read_bytes()
    revised = retune(head)
    assert spec.read_bytes() == before
    shared = perform("graph_instrument_replace",instrument_id=instrument_id,scope="shared",graph_revision=revised["revision"])
    assert shared["changed"]["track_ids"] == ["tone","pulse"]
    assert shared["changed"]["instrument"]["id"] == instrument_id
    assert shared["project"]["tracks"] == second["project"]["tracks"]
    assert shared["project"]["clips"] == first["project"]["clips"]
    undo = perform("composition_undo")
    assert undo["project"]["instruments"][-1]["assets"] == [prior_asset]
    redo = perform("composition_redo")
    new_asset = shared["changed"]["instrument"]["assets"][0]
    assert redo["project"]["instruments"][-1]["assets"] == [new_asset]
    assert prior_asset in paths.registry(prior) and prior_asset not in paths.registry("GRAPH-V2")
    forked = perform("graph_instrument_replace",instrument_id=instrument_id,scope="track",track_id="tone",
                     graph_revision=head["revision"])
    assert forked["changed"]["track_ids"] == ["tone"]
    assert forked["changed"]["instrument"]["id"] != instrument_id
    assert forked["project"]["tracks"][1]["instrument"] == instrument_id
    assert forked["project"]["patterns"] == first["project"]["patterns"]


def test_v2_native_stems_and_undo_reproduction(authored_v2, monkeypatch):
    if not list((sfizz.STUDIO/".local/sfizz-build").rglob("libsfizz.so")) and not ctypes.util.find_library("sfizz"):
        pytest.skip("Native v2 graph sampler production requires sfizz")
    _, head = authored_v2
    instrument_id = create()
    perform("instrument_track_assign",instrument_id=instrument_id,track_id="tone")

    def render(label):
        monkeypatch.setattr(paths,"RUN",label)
        production = studio.load("GRAPH-V2")
        studio.render_project(production)
        return [sf.read(paths.audio_path(production,name+".wav"))[0] for name in ("tone","pulse")]

    original = render("original")
    revised = retune(head)
    unchanged = render("independent-edit")
    np.testing.assert_array_equal(original[0],unchanged[0])
    perform("graph_instrument_replace",instrument_id=instrument_id,scope="shared",graph_revision=revised["revision"])
    updated = render("replacement")
    assert not np.array_equal(original[0],updated[0])
    np.testing.assert_array_equal(original[1],updated[1])
    perform("composition_undo")
    undone = render("undo")
    np.testing.assert_array_equal(original[0],undone[0])
    perform("composition_redo")
    redo = studio.load_source("GRAPH-V2")
    asset_id = next(item.assets[0] for item in redo.instruments if item.id == instrument_id)
    assert paths.registry(redo)[asset_id]["graph_revision"] == revised["revision"]
