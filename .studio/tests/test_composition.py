# SPDX-License-Identifier: GPL-3.0-or-later
from pathlib import Path
import shutil

import numpy as np
import pytest
import soundfile as sf

from tools import paths, studio
from tools.composition import Clip, Event, Pattern, ProjectV2, project_events
from tools.model import Track


def test_window_projection_is_pure_and_preserves_silence():
    pattern = Pattern(id="phrase", duration=4, events=[
        Event(id="a", kind="note", beat=1.5, duration=.25, key=48, velocity=91)])
    clip = Clip(id="first", pattern="phrase", pattern_revision=1, track="bass", start=8, source_start=1, duration=2)
    track = Track(id="bass", name="Bass", instrument="sine", gain_db=0, pan=0, bus="electronic", notes=[])
    original = pattern.model_dump()
    event, = project_events([pattern], [clip], [track], 12)["bass"]
    assert event[:3] == ("first", "a", "note")
    assert event[3].model_dump() == dict(beat=8.5, duration=.25, pitch=48, velocity=91)
    assert pattern.model_dump() == original
    with pytest.raises(ValueError, match="trims"):
        project_events([pattern], [clip.model_copy(update={"source_start": 1.6})], [track], 12)
    with pytest.raises(ValueError, match="Overlapping"):
        project_events([pattern], [clip, clip.model_copy(update={"id": "other"})], [track], 12)


@pytest.fixture
def fixture_workspace(tmp_path, monkeypatch):
    temp = tmp_path / ".studio"
    temp.mkdir()
    shutil.copy2(paths.STUDIO / "uv.lock", temp)
    folder = tmp_path / "Projects/MIA-FIXTURE"
    shutil.copytree(Path(__file__).parent / "fixtures/procedural-reference", folder)
    for module in (paths, studio):
        monkeypatch.setattr(paths, "WORKSPACE", tmp_path)
        monkeypatch.setattr(module, "STUDIO", temp)
        monkeypatch.setattr(paths, "CACHE", (temp) / ".cache")
    from legacy_equivalence import _locked_ffmpeg as get_ffmpeg_exe
    monkeypatch.setattr(studio, "ffmpeg", get_ffmpeg_exe)
    return folder


def test_fixture_projection_matches_real_pipeline(fixture_workspace, monkeypatch):
    p = studio.load("MIA-FIXTURE")
    patterns, clips = [], []
    for track in p.tracks:
        patterns.append(Pattern(id=f"pat-{track.id}", duration=p.beats, events=[
            Event(id=f"{track.id}-{i}", kind="trigger" if track.id == "pulse" else "note",
                  beat=note.beat, duration=note.duration, key=note.pitch, velocity=note.velocity)
            for i, note in enumerate(track.notes)]))
        clips.append(Clip(id=f"clip-{track.id}", pattern=f"pat-{track.id}", pattern_revision=1,
                          track=track.id, start=0, duration=p.beats))
    manifest = p.model_dump()
    manifest.update(schema_version=2, patterns=patterns, clips=clips)
    for track in manifest["tracks"]:
        track.pop("notes")
    v2 = ProjectV2.model_validate(manifest)
    outputs = []
    for label in ("legacy", "projected"):
        if label == "projected":
            studio.dump(fixture_workspace / "Composition/project.json", v2.model_dump())
            assert isinstance(studio.load_source(p.id), ProjectV2)
        source = studio.load(p.id)
        assert source == p
        monkeypatch.setattr(paths, "RUN", label)
        studio.render_project(source)
        outputs.append(((paths.midi_dir(source)/(source.id+".mid")).read_bytes(),
                        [sf.read(paths.audio_path(source, name))[0] for name in ["tone.wav", "pulse.wav", "master.wav"]]))
    assert outputs[0][0] == outputs[1][0]
    for left,right in zip(outputs[0][1],outputs[1][1]):
        np.testing.assert_array_equal(left,right)


@pytest.fixture
def migrated(fixture_workspace):
    from tools.mia_core import dispatch
    spec = fixture_workspace / "Composition/project.json"
    raw = spec.read_bytes()
    revision = studio.sha(spec)
    payload = {"project_id":"MIA-FIXTURE","revision":revision}
    preview = dispatch("composition_migrate", payload)
    assert preview == dispatch("composition_migrate", payload)
    assert preview["execution_equal"] and spec.read_bytes() == raw
    with pytest.raises(ValueError, match="preview token"):
        dispatch("composition_migrate", {**payload, "apply":True, "preview_token":"bad"})
    current = dispatch("composition_migrate", {**payload, "apply":True, "preview_token":preview["preview_token"]})
    assert current["project"]["schema_version"] == 2
    assert not any("notes" in t for t in current["project"]["tracks"])
    assert (fixture_workspace / f"History/Composition/{revision}.json").read_bytes() == raw
    return current


def change(action, state, **args):
    from tools.mia_core import dispatch
    return dispatch(action, {"project_id":"MIA-FIXTURE","revision":state["revision"], **args})


def test_append_section_is_a_revision_checked_edit(migrated):
    original = migrated["project"]
    for bad in ({"name": "Coda", "duration": -2}, {"name": "Coda", "duration": 0}, {"name": "   ", "duration": 4}):
        with pytest.raises(ValueError):
            change("section_append", migrated, **bad)
    appended = change("section_append", migrated, name=" Coda ", duration=4)
    end = original["beats"]
    assert appended["project"]["beats"] == end + 4
    assert appended["project"]["sections"][:-1] == original["sections"]
    assert appended["changed"] == {**appended["changed"], "name": "Coda", "start": end, "end": end + 4}
    assert appended["project"]["clips"] == original["clips"] and appended["project"]["patterns"] == original["patterns"]
    assert appended["diff"][0]["type"] == "section_created"
    with pytest.raises(ValueError, match="Project changed"):
        change("section_append", migrated, name="Stale", duration=4)
    undone = change("composition_undo", appended)
    assert undone["project"]["beats"] == end and undone["project"]["sections"] == original["sections"]
    redone = change("composition_redo", undone)
    assert redone["project"]["sections"] == appended["project"]["sections"]
    event = {"kind": "note", "beat": 1.5, "duration": .5, "key": 69, "velocity": 71}
    with pytest.raises(ValueError, match="exceeds pattern duration"):
        change("pattern_create", redone, name="Overlong", duration=1, events=[event])
    phrase = change("pattern_create", redone, name="Coda phrase", duration=4, events=[event])
    assert [{k: v for k, v in e.items() if k != "id"} for e in phrase["changed"]["events"]] == [event]
    track = original["tracks"][0]["id"]
    placed = change("clip_place", phrase, pattern=phrase["changed"]["id"], track=track, start=end)
    assert placed["project"]["clips"][-1]["start"] == end
    assert studio.load("MIA-FIXTURE").tracks[0].notes[-1].beat == end + 1.5


def test_edits_rotate_full_undo_history(migrated):
    from tools.composition_ops import MAX_HISTORY

    state = migrated
    for number in range(MAX_HISTORY + 1):
        state = change("section_append", state, name=f"Section {number}", duration=4)
    assert len(state["project"]["journal"]["undo"]) == MAX_HISTORY
    for _ in range(MAX_HISTORY):
        state = change("composition_undo", state)
    assert not state["can_undo"] and state["can_redo"]
    assert state["project"]["beats"] == migrated["project"]["beats"] + 4
    state = change("composition_redo", state)
    assert state["project"]["beats"] == migrated["project"]["beats"] + 8


def test_versioned_moves_unique_and_history(migrated):
    initial = migrated["project"]
    original = initial["patterns"][0]
    event = original["events"][0]
    edited = change("event_edit", migrated, pattern_id=original["id"], event_id=event["id"],
                    changes={"beat":2.25,"velocity":99})
    assert edited["changed"]["events"][0]["id"] == event["id"]
    assert edited["project"]["clips"][0]["pattern_revision"] == 1
    assert studio.load("MIA-FIXTURE").tracks[0].notes[0].beat == 2
    updated = change("clip_update",edited,clip_id=initial["clips"][0]["id"],pattern_revision=edited["changed"]["revision"])
    assert studio.load("MIA-FIXTURE").tracks[0].notes[0].beat == 2.25
    unique = change("clip_unique", updated, clip_id=initial["clips"][0]["id"])
    copy = unique["project"]["patterns"][-1]
    assert copy["id"] != original["id"] and copy["events"][0]["id"] != event["id"]
    undone = change("composition_undo",unique)
    assert undone["can_redo"] and undone["project"]["clips"] == updated["project"]["clips"]
    redone = change("composition_redo",undone)
    assert redone["project"]["clips"] == unique["project"]["clips"]
    assert redone["project"]["revision"] > unique["project"]["revision"]
    again = change("composition_undo",redone)
    branched = change("pattern_create",again,name="New Material",duration=4)
    assert not branched["can_redo"]


def test_invalid_edits_and_stale_writers_are_atomic(migrated, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from tools import composition_ops
    spec = paths.locate("MIA-FIXTURE")
    raw = spec.read_bytes()
    clip_id = migrated["project"]["clips"][0]["id"]
    with pytest.raises(ValueError,match="after the end of the arrangement"):
        change("clip_move",migrated,clip_id=clip_id,changes={"start":1})
    assert spec.read_bytes() == raw
    with monkeypatch.context() as layer:
        def fail(*args,**kwargs):
            raise OSError("simulated write failure")
        layer.setattr(composition_ops.mia_sound,"atomic_json", fail)
        with pytest.raises(OSError,match="simulated"):
            change("pattern_create",migrated,name="No write",duration=4)
    assert spec.read_bytes() == raw

    def writer(name):
        try:
            return change("pattern_create",migrated,name=name,duration=4)
        except ValueError as error:
            return str(error)

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(writer, ["One","Two"]))
    assert sum(isinstance(item,dict) for item in results) == 1
    assert sum(isinstance(item,str) and "changed" in item for item in results) == 1


def test_v2_rejects_dual_authority_duplicate_ids_and_missing_refs(migrated):
    import copy
    from tools.composition import ProjectV2
    source = migrated["project"]
    for mutation, message in [
        (lambda d:d["tracks"][0].update(notes=[]), "Extra inputs"),
        (lambda d:d["clips"].append(d["clips"][0]), "Duplicate clip"),
        (lambda d:d["clips"][0].update(pattern_revision=999), "unknown pattern revision"),
        (lambda d:d["patterns"][1]["events"][0].update(id=d["patterns"][0]["events"][0]["id"]), "Duplicate event"),
    ]:
        proposal = copy.deepcopy(source)
        mutation(proposal)
        with pytest.raises(ValueError,match=message):
            ProjectV2.model_validate(proposal)


def test_v2_enters_existing_report_and_analysis_pipeline(migrated, monkeypatch):
    monkeypatch.setattr(paths,"RUN","review")
    source = studio.load("MIA-FIXTURE")
    manifest = studio.render_project(source)
    assert manifest["project_revision"] == migrated["project"]["revision"]
    assert studio.analyze(source)["passed"]
    assert Path(studio.report(source)["review"]).is_file()


def test_single_bus_composition_can_pass_analysis(migrated, monkeypatch):
    monkeypatch.setattr(paths,"RUN","single-bus")
    source = studio.load("MIA-FIXTURE")
    source.tracks = [source.tracks[0]]
    source.tempo = 76  # The rounded frame count differs from DawDreamer's default truncation.
    studio.render_project(source)
    result = studio.analyze(source)
    assert result["passed"]
    assert result["files"]["bus-electronic.wav"]["expected_silence"]
    assert not result["files"]["bus-electronic.wav"]["non_silent"]


def test_track_mix_changes_are_revisioned_and_undoable(migrated):
    track = migrated["project"]["tracks"][0]
    updated = change("track_mix_edit", migrated, track_id=track["id"],
                     changes={"gain_db": -9, "effects": {"reverb": .23}})
    changed = updated["project"]["tracks"][0]
    assert changed["gain_db"] == -9
    assert changed["effects"] == {**track["effects"], "reverb": .23}
    assert updated["project"]["clips"] == migrated["project"]["clips"]
    restored = change("composition_undo", updated)
    assert restored["project"]["tracks"][0] == track


def test_clip_boundaries_and_grouped_revision_are_atomic(migrated):
    project = migrated["project"]
    first = project["clips"][0]
    other = project["clips"][1]
    source = next(pattern for pattern in project["patterns"] if pattern["id"] == first["pattern"])
    note = source["events"][0]
    with pytest.raises(ValueError, match="trims sustained"):
        change("clip_resize", migrated, clip_id=first["id"],
               changes={"duration": note["beat"] + note["duration"] / 2})
    assert studio.sha(paths.locate("MIA-FIXTURE")) == migrated["revision"]

    cropped = change("clip_resize", migrated, clip_id=first["id"], changes={"duration": .5})
    copy = change("clip_duplicate", cropped, clip_id=first["id"], changes={"start": 1})
    edited = change("event_edit", copy, pattern_id=source["id"], pattern_revision=source["revision"],
                    event_id=note["id"], changes={"velocity": 99})
    revision = edited["changed"]["revision"]
    with pytest.raises(ValueError, match="same Pattern"):
        change("clip_update_many", edited, clip_ids=[first["id"], other["id"]], pattern_revision=revision)
    assert studio.sha(paths.locate("MIA-FIXTURE")) == edited["revision"]
    updated = change("clip_update_many", edited, clip_ids=[first["id"], copy["changed"]["id"]],
                     pattern_revision=revision)
    assert updated["project"]["revision"] == edited["project"]["revision"] + 1
    assert {clip["pattern_revision"] for clip in updated["project"]["clips"] if clip["pattern"] == source["id"]} == {revision}
    undone = change("composition_undo", updated)
    assert undone["project"]["clips"] == edited["project"]["clips"]
