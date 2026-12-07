# SPDX-License-Identifier: GPL-3.0-or-later
"""Musical Time Core operations on the synthetic procedural fixture: exact revisions, undo, semantics, projection."""
import json

import numpy as np
import shutil
from pathlib import Path

import pytest

from tools import paths, studio
from tools.composition import execution, read_project
from tools.timemap import TimeMap


@pytest.fixture
def migrated(tmp_path, monkeypatch):
    temp = tmp_path / ".studio"
    temp.mkdir()
    shutil.copy2(paths.STUDIO / "uv.lock", temp)
    folder = tmp_path / "Projects/MIA-FIXTURE"
    shutil.copytree(Path(__file__).parent / "fixtures/procedural-reference", folder)
    for module in (paths, studio):
        monkeypatch.setattr(paths, "WORKSPACE", tmp_path)
        monkeypatch.setattr(module, "STUDIO", temp)
        monkeypatch.setattr(paths, "CACHE", (temp) / ".cache")
    from tools.mia_core import dispatch
    spec = folder / "Composition/project.json"
    payload = {"project_id": "MIA-FIXTURE", "revision": studio.sha(spec)}
    preview = dispatch("composition_migrate", payload)
    state = dispatch("composition_migrate", {**payload, "apply": True, "preview_token": preview["preview_token"]})
    state["spec"] = spec
    return state


def call(operation, state=None, **args):
    from tools.mia_core import dispatch
    return dispatch(operation, {"project_id": "MIA-FIXTURE", **({"revision": state["revision"]} if state else {}), **args})


def test_a_composition_without_time_serializes_nothing_new(migrated):
    raw = json.loads(migrated["spec"].read_text())
    assert "time" not in raw and raw["meter"] == "4/4"
    described = call("time_describe")
    assert described["time"] is None and described["map"]["kind"] == "constant"
    assert described["seconds"] == 16 * 60 / 120


def test_tempo_edits_are_revision_checked_and_undoable(migrated):
    with pytest.raises(ValueError, match="last tempo point"):
        call("tempo_point_set", migrated, beat=8, bpm=120, transition="linear")
    target = call("tempo_point_set", migrated, beat=12, bpm=90)
    assert any(d["type"] == "tempo_point_created" for d in target["diff"])
    ramp = call("tempo_point_set", target, beat=8, bpm=120, transition="linear")
    assert [p["beat"] for p in ramp["project"]["time"]["tempo"]] == [0, 8, 12]
    assert ramp["project"]["time"]["tempo"][1]["transition"] == "linear"
    with pytest.raises(ValueError, match="Project changed"):
        call("tempo_point_set", target, beat=4, bpm=100)
    time_map = TimeMap.of(read_project(migrated["spec"].read_bytes()))
    assert not time_map.constant_tempo and time_map.tempo_at(10) == pytest.approx(105)
    undone = call("composition_undo", ramp)
    assert undone["project"]["time"] == target["project"]["time"]
    redone = call("composition_redo", undone)
    assert redone["project"]["time"] == ramp["project"]["time"]


def test_a_map_equal_to_the_header_is_removed_again(migrated):
    added = call("tempo_point_set", migrated, beat=8, bpm=90)
    removed = call("tempo_point_remove", added, beat=8)
    assert "time" not in removed["project"]
    raw = json.loads(migrated["spec"].read_text())
    assert "time" not in raw


def test_the_first_point_is_the_header(migrated):
    changed = call("tempo_point_set", migrated, beat=0, bpm=80, unit="3/8")
    assert changed["project"]["tempo"] == 120.0 and changed["project"]["time"]["tempo"][0]["unit"] == "3/8"
    with pytest.raises(ValueError, match="cannot be removed"):
        call("tempo_point_remove", changed, beat=0)
    with pytest.raises(ValueError, match="range"):
        call("tempo_point_set", changed, beat=0, bpm=250, unit="3/8")


def test_meter_changes_relabel_bars_and_never_move_material(migrated):
    before = migrated["project"]
    meter = call("meter_point_set", migrated, bar=2, numerator=7, denominator=8, grouping=[2, 2, 3])
    assert meter["project"]["clips"] == before["clips"] and meter["project"]["beats"] == before["beats"]
    with pytest.raises(ValueError, match="bar line"):
        call("meter_point_set", meter, beat=6, numerator=3, denominator=4)
    converted = call("time_convert", positions=[{"bar": 3}, {"beat": 6}, {"seconds": 2}])["positions"]
    assert converted[0]["beat"] == 7.5 and converted[1]["label"].startswith("2.")
    assert converted[2]["beat"] == 4
    with pytest.raises(ValueError, match="preserve"):     # meter edits never move material: no ripple option
        call("meter_point_set", meter, beat=4, numerator=3, denominator=4, preserve="time")


def test_meter_only_edits_keep_realization_identities(migrated):
    from tools.stages import realization_request
    project = read_project(migrated["spec"].read_bytes())
    before = execution(project)
    meter = call("meter_point_set", migrated, beat=8, numerator=3, denominator=4)
    after = execution(read_project(migrated["spec"].read_bytes()))
    for a, b in zip(before.tracks, after.tracks):
        assert realization_request(before, a, 10.0, "impl", {}) == realization_request(after, b, 10.0, "impl", {})
    tempo = call("tempo_point_set", meter, beat=8, bpm=90)
    changed = execution(read_project(migrated["spec"].read_bytes()))
    assert realization_request(after, after.tracks[0], 10.0, "impl", {}) != \
        realization_request(changed, changed.tracks[0], 10.0, "impl", {})


def test_position_preserving_and_time_preserving_edits(migrated):
    clips = {c["id"]: c["start"] for c in migrated["project"]["clips"]}
    kept = call("tempo_point_set", migrated, beat=8, bpm=60)
    assert {c["id"]: c["start"] for c in kept["project"]["clips"]} == clips
    old = TimeMap(120.0)
    undone = call("composition_undo", kept)
    rippled = call("tempo_point_set", undone, beat=8, bpm=60, preserve="time")
    new = TimeMap.of(read_project(migrated["spec"].read_bytes()))
    for clip in rippled["project"]["clips"]:
        assert new.seconds(clip["start"]) == pytest.approx(old.seconds(clips[clip["id"]]), abs=1e-6)
    second = next(s for s in rippled["project"]["sections"] if s["id"] == "fixture-second")
    # The fixture's Clips span the whole arrangement: they keep their length, so the arrangement and its last
    # Section are not shortened.
    assert second["start"] == 8 and second["end"] == 16 and rippled["project"]["beats"] == 16
    assert any(item.get("spanning_clips") for item in rippled["changed"]["rippled"])


def test_preview_writes_nothing(migrated):
    raw = migrated["spec"].read_bytes()
    seen = call("time_preview", migrated, action="tempo_point_set", args={"beat": 4, "bpm": 60})
    assert migrated["spec"].read_bytes() == raw
    assert seen["seconds_after"] > seen["seconds_before"] and seen["time"]["tempo"][1]["bpm"] == 60


def test_a_tempo_map_projects_into_execution(migrated):
    call("tempo_point_set", migrated, beat=8, bpm=60)
    project = read_project(migrated["spec"].read_bytes())
    executed = execution(project)
    time_map = TimeMap.of(executed)
    assert not time_map.constant_tempo and time_map.seconds(16) == pytest.approx(4 + 8)
    midi = studio.compile_project(executed)
    import mido
    tempos = [m for m in mido.MidiFile(Path(midi["midi"]) / "MIA-FIXTURE.mid").tracks[0] if m.type == "set_tempo"]
    assert [round(mido.tempo2bpm(m.tempo), 6) for m in tempos] == [120, 60]


def test_ripple_keeps_elapsed_start_times_of_later_material():
    from tools import time_ops
    counter = iter(range(100))
    value = {"tempo": 120.0, "meter": "4/4", "beats": 32.0, "sample_rate": 48000,
             "sections": [{"id": "a", "name": "A", "start": 0, "end": 16}, {"id": "b", "name": "B", "start": 16, "end": 32}],
             "clips": [{"id": "c1", "start": 0.0, "duration": 4.0}, {"id": "c2", "start": 12.0, "duration": 4.0},
                       {"id": "c3", "start": 24.0, "duration": 8.0}],
             "audio_clips": [{"id": "x", "anchor": "time", "start_seconds": 10.0}, {"id": "y", "start": 20.0}],
             "vocal_tracks": [{"id": "v", "phrases": [{"id": "p", "start": 28.0}]}]}
    old = TimeMap(120.0)
    starts = {"c2": 12.0, "c3": 24.0}
    first = time_ops.edit(value, "tempo_point_set", {"beat": 16, "bpm": 120}, new_id=lambda: f"i{next(counter)}", fields=None)
    result = time_ops.edit(value, "tempo_point_set", {"beat": 8, "bpm": 90, "preserve": "time"},
                           new_id=lambda: f"i{next(counter)}", fields=None)
    new = TimeMap.of(type("P", (), {"tempo": value["tempo"], "meter": "4/4", "sample_rate": 48000,
                                    "time": time_ops.MusicalTime.model_validate(value["time"])})())
    for clip in value["clips"][1:]:
        assert new.seconds(clip["start"]) == pytest.approx(old.seconds(starts[clip["id"]]), abs=1e-9)
    assert new.seconds(value["audio_clips"][1]["start"]) == pytest.approx(old.seconds(20), abs=1e-9)
    assert value["audio_clips"][0] == {"id": "x", "anchor": "time", "start_seconds": 10.0}
    assert new.seconds(value["vocal_tracks"][0]["phrases"][0]["start"]) == pytest.approx(old.seconds(28), abs=1e-9)
    assert new.seconds(value["beats"]) == pytest.approx(old.seconds(32), abs=1e-9)
    assert value["time"]["tempo"][2]["beat"] == pytest.approx(14)      # 8 beats at 120 became 6 beats at 90
    assert first["time"] is not None and result["rippled"]


def test_grid_and_snapping_follow_the_meter(migrated):
    call("meter_point_set", migrated, beat=8, numerator=6, denominator=8)
    triplets = call("time_grid", start=0, end=2, division="1/8T")["positions"]
    assert [round(p["beat"], 6) for p in triplets] == [0, .333333, .666667, 1, 1.333333, 1.666667]
    groups = call("time_grid", start=8, end=14, division="group")["positions"]
    assert [p["beat"] for p in groups] == [8, 9.5, 11, 12.5] and groups[0]["accent"] == "strong"
    assert groups[1]["accent"] == "medium"
    snapped = call("time_snap", positions=[0.4, 8.7, 9.9], division="group")["positions"]
    assert snapped == [0, 8, 9.5]
    assert call("time_snap", positions=[1.23], mode="free")["positions"] == [1.23]
    with pytest.raises(ValueError):
        call("time_grid", start=0, end=4, division="1/5")


def test_faust_notes_are_scheduled_through_the_map(migrated):
    pytest.importorskip("dawdreamer")
    call("tempo_point_set", migrated, beat=6, bpm=60)
    p = studio.load("MIA-FIXTURE")
    time_map = TimeMap.of(p)
    track = next(t for t in p.tracks if t.id == "pulse")
    audio = studio.raw_track(p, track, time_map.seconds(p.beats) + 1)
    level = np.abs(audio).max(axis=0)
    for beat in (7, 11, 14):          # after the change: 3 s for six beats, then one second per beat
        frame = time_map.engine_frame(time_map.seconds(beat))
        assert frame == round((3 + beat - 6) * 48000)
        assert level[frame - 480:frame].max() < 1e-4 < level[frame:frame + 480].max()


def test_read_results_match_their_contracts(migrated):
    from tools import operations
    state = call("tempo_point_set", migrated, beat=8, bpm=90)
    for name, args in [("time_describe", {}), ("time_convert", {"positions": [{"beat": 3}, {"seconds": 5}]}),
                       ("time_grid", {"start": 0, "end": 8, "division": "1/8T"}), ("time_snap", {"positions": [1.1]}),
                       ("time_preview", {"revision": state["revision"], "action": "pickup_set", "args": {"pickup": 1}})]:
        operations.get(name).result.model_validate(call(name, **args))


def test_preview_predicts_the_revision_and_takes_it_would_unselect(migrated, monkeypatch):
    from tools import vocal_authoring
    seen = []
    monkeypatch.setattr(vocal_authoring, "clear_changed_selections", lambda old, new: seen.append(1) or ["phrase-x"])
    args = {"beat": 8, "bpm": 90}
    preview = call("time_preview", migrated, action="tempo_point_set", args=args)
    edited = call("tempo_point_set", migrated, **args)
    assert preview["predicted_revision"] == edited["revision"]
    assert preview["invalidated_takes"] == edited["invalidated_takes"] == ["phrase-x"] and len(seen) == 2


def test_refusals_and_labels_are_readable(migrated):
    meter = call("meter_point_set", migrated, bar=2, numerator=7, denominator=8)
    with pytest.raises(ValueError) as refused:
        call("pickup_set", meter, pickup=1)
    assert "pydantic" not in str(refused.value) and "bar line" in str(refused.value)
    label = call("time_convert", positions=[{"seconds": 1.2345678}])["positions"][0]["label"]
    assert len(label) < 16, label
    from fractions import Fraction
    meters = TimeMap(120.0).meters
    assert [meters.label(b) for b in (1.5, Fraction(7, 3), 2.123456, 0.9999999)] == ["1.2+1/2", "1.3+1/3", "1.3+.123", "1.2"]
