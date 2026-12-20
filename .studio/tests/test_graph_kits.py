# SPDX-License-Identifier: GPL-3.0-or-later
"""Graph kits: several graph Sound Objects on trigger keys of one native-speed sampler Instrument."""
import json

import pytest

from tools import graph_kits, mia_core, paths, studio
from tests.test_graph_instruments import authored_v2, perform  # noqa: F401  (pytest fixture)


def second_sound(head):
    mia_core.dispatch("graph_sound_save", {"project_id": "GRAPH-V2", "sound": {
        "id": "second", "name": "Second graph sampler", "graph_id": "test", "graph_revision": head["revision"],
        "morphology": "impulse", "purpose": "Kit engineering fixture",
    }})


def kit(**changes):
    members = [{"sound_id": "first", "owner_id": "GRAPH-V2", "key": 38}, {"sound_id": "second", "owner_id": "GRAPH-V2", "key": 36}]
    return perform("graph_kit_create", members=changes.pop("members", members), name="Beat", **changes)


def test_kit_plays_each_sound_on_its_key_and_validates(authored_v2):
    _, head = authored_v2
    second_sound(head)
    made = kit()
    instrument = made["changed"]
    assert instrument["name"] == "Beat" and instrument["sample_pitch"] == {"mode": "native"}
    assert instrument["path"].startswith("project:Assets/GraphKits/graph-kit-") and len(instrument["assets"]) == 2
    definition = paths.resolve(instrument["path"], "GRAPH-V2").read_text().splitlines()
    assert [line.split()[1] for line in definition] == ["key=36", "key=38"]
    records = paths.registry("GRAPH-V2")
    assert {records[asset]["source"] for asset in instrument["assets"]} == {"first", "second"}
    track = perform("instrument_track_create", instrument_id=instrument["id"], changes={"name": "Beat"})["changed"]
    placed = perform("composition_apply", steps=[
        {"action": "pattern_create", "args": {"name": "Beat", "duration": 4, "events": [
            {"kind": "trigger", "beat": 0, "duration": 0.5, "key": 36, "velocity": 100},
            {"kind": "trigger", "beat": 1, "duration": 0.5, "key": 38, "velocity": 100}]}},
        {"action": "clip_place", "args": {"pattern": {"$ref": [0, "id"]}, "pattern_revision": 1, "track": track["id"], "start": 0}}])
    checked = studio.validate(studio.load_source("GRAPH-V2"))["source_checksums"]
    assert any(name.endswith("/asset.json") and "GraphKits" in name for name in checked)
    again = kit()
    assert again["reused"] and again["changed"]["id"] == instrument["id"], "identical members reuse the kit Instrument"
    assert placed["revision"]


def test_kit_refuses_shared_keys_and_tampering(authored_v2):
    _, head = authored_v2
    second_sound(head)
    with pytest.raises(ValueError, match="its own trigger key"):
        kit(members=[{"sound_id": "first", "owner_id": "GRAPH-V2", "key": 36}, {"sound_id": "second", "owner_id": "GRAPH-V2", "key": 36}])
    with pytest.raises(ValueError, match="1 to 16|at least 1"):
        kit(members=[])
    instrument = kit()["changed"]
    perform("instrument_track_create", instrument_id=instrument["id"], changes={"name": "Beat"})
    definition = paths.resolve(instrument["path"], "GRAPH-V2")
    definition.chmod(0o644)
    definition.write_text(definition.read_text().replace("key=38", "key=40"))
    with pytest.raises(ValueError, match="Kit mapping differs"):
        studio.validate(studio.load_source("GRAPH-V2"), allow_empty=True)
    record = json.loads((definition.parent / "asset.json").read_text())
    assert record["origin_kind"] == "graph-kit" and [m["key"] for m in record["members"]] == [36, 38]


def test_kit_definition_is_one_native_region_per_key():
    asset = "graph-sample-" + "a" * 64
    assert graph_kits.kit_definition([{"key": 36, "asset": asset}]) == (
        f"<region> key=36 pitch_keytrack=0 sample=../../GraphSamples/{asset}/sound.wav\n")
