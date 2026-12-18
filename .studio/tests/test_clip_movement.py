# SPDX-License-Identifier: GPL-3.0-or-later
"""Moving Clips along their Track and growing the Timeline (issue 211, program 207).

Where a move lands, the empty bars after the song end and the one edit a move sends are a pure browser module checked by
tests/browser/verify-clip-movement.mjs; the running Studio by tests/browser/verify-clip-movement.cjs. These tests run
that edit through the Core: a move past the song end and the Section that makes room for it are one revision and one
Undo, for Pattern Clips, Audio Clips and vocal phrases, and a move onto other material overwrites nothing: Clips layer, and a phrase that would overlap is refused
without writing.
"""
import re

import pytest

from tools import mia_http, paths, studio
from tools.composition import ProjectV2
from tools.composition_contracts import BATCH_ACTIONS
from test_composition import fixture_workspace, migrated  # noqa: F401  shared pytest fixtures
from test_recorded_audio import PROJECT as AUDIO_PROJECT, operate, place, project, recording  # noqa: F401
from test_vocal import authored, speech

UI = studio.STUDIO / "mia-ui"


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def apply(state, *steps, project_id="MIA-FIXTURE"):
    from tools.mia_core import dispatch
    return dispatch("composition_apply", {"project_id": project_id, "revision": state["revision"],
                                          "steps": [{"action": action, "args": args} for action, args in steps]})


def change(action, state, project_id="MIA-FIXTURE", **args):
    from tools.mia_core import dispatch
    return dispatch(action, {"project_id": project_id, "revision": state["revision"], **args})


def test_moves_are_served_and_send_existing_revision_checked_operations():
    assert mia_http.STATIC["/clip-movement.js"] == "clip-movement.js"
    model = code("clip-movement.js")
    assert not re.search(r"\b(fetch|op|document|window)\b\(?", model.replace("document's", ""))
    assert set(re.findall(r"action: '(\w+)'", model)) == {"clip_move", "audio_clip_edit", "vocal_phrase_edit", "section_append"}
    assert {"section_append", "clip_move", "audio_clip_edit", "vocal_phrase_edit"} <= set(BATCH_ACTIONS)
    gestures = code("studio-gestures.js")
    assert "const plan=moveEdit(p,type,item,start,{duration:item.duration,track:owner,name});" in gestures
    assert "const result=await composition.apply(detail,plan,selected);" in gestures
    assert "op(plan.operation" not in gestures
    editor = code("composition.js")
    assert "const result=await mutation(plan.operation,plan.args,detail);" in editor
    assert "--song-fr:${p.beats}fr;--after-fr:${end-p.beats}fr" in editor


def test_a_clip_moved_past_the_end_grows_the_song_in_one_undoable_revision(migrated):
    original = migrated["project"]
    clip = original["clips"][0]
    assert original["beats"] == 16 and clip["duration"] == 16
    with pytest.raises(ValueError, match="after the end of the arrangement"):
        change("clip_move", migrated, clip_id=clip["id"], changes={"start": 8})
    moved = apply(migrated, ("section_append", {"name": "Tone", "duration": 8}),
                  ("clip_move", {"clip_id": clip["id"], "changes": {"start": 8}}))
    after = moved["project"]
    assert after["beats"] == 24 and after["revision"] == original["revision"] + 1
    assert after["sections"][:-1] == original["sections"] and after["sections"][-1]["start"] == 16
    placed = {item["id"]: item for item in after["clips"]}
    assert placed[clip["id"]] == {**clip, "start": 8}
    assert all(placed[item["id"]] == item for item in original["clips"][1:])
    assert after["patterns"] == original["patterns"] and after["tracks"] == original["tracks"]
    assert len(after["journal"]["undo"]) == len(original["journal"]["undo"]) + 1
    undone = change("composition_undo", moved)
    assert undone["project"]["beats"] == 16 and undone["project"]["clips"] == original["clips"]
    redone = change("composition_redo", undone)
    assert redone["project"]["clips"] == after["clips"] and redone["project"]["beats"] == 24


def test_a_clip_moved_onto_another_overwrites_nothing(migrated):
    original = migrated["project"]
    clip = original["clips"][0]
    copied = apply(migrated, ("section_append", {"name": "Copy", "duration": 16}),
                   ("clip_duplicate", {"clip_id": clip["id"], "changes": {"start": 16}}))
    copy = copied["changed"][1]
    moved = change("clip_move", copied, clip_id=copy["id"], changes={"start": 4})
    placed = {item["id"]: item for item in moved["project"]["clips"]}
    assert placed[clip["id"]] == clip and placed[copy["id"]] == {**copy, "start": 4}
    assert len(placed) == len(original["clips"]) + 1 and moved["project"]["patterns"] == original["patterns"]


def test_a_vocal_phrase_moved_past_the_end_grows_the_song_and_collisions_are_refused(fixture_workspace):
    value = authored(fixture_workspace, [speech(), speech(id="later", start=9, duration=3, text="Weiter.")])
    p = ProjectV2.model_validate(value)
    spec = paths.locate(p.id)
    studio.dump(spec, p.model_dump())
    state = {"revision": studio.sha(spec)}
    before = spec.read_bytes()
    with pytest.raises(ValueError, match="overlap"):
        apply(state, ("vocal_phrase_edit", {"track_id": "narrator", "phrase_id": "later", "changes": {"start": 5}}))
    assert spec.read_bytes() == before
    moved = apply(state, ("section_append", {"name": "Extension", "duration": 4}),
                  ("vocal_phrase_edit", {"track_id": "narrator", "phrase_id": "later", "changes": {"start": 17}}))
    narrator = next(track for track in moved["project"]["vocal_tracks"] if track["id"] == "narrator")
    assert moved["project"]["beats"] == 20 and [phrase["start"] for phrase in narrator["phrases"]] == [2, 17]
    undone = change("composition_undo", moved)
    assert undone["project"]["beats"] == 16


def test_an_audio_clip_moved_past_the_end_grows_the_song(project):
    record, _ = recording()
    placed = place(project, record, source_start=0, source_end=record["frames"], start=4)
    clip = placed["project"]["audio_clips"][-1]
    beats = placed["project"]["beats"]
    state = {"revision": studio.sha(project)}
    moved = apply(state, ("section_append", {"name": "Audio Clip", "duration": 8}),
                  ("audio_clip_edit", {"clip_id": clip["id"], "changes": {"start": beats + 2}}), project_id=AUDIO_PROJECT)
    after = next(item for item in moved["project"]["audio_clips"] if item["id"] == clip["id"])
    assert moved["project"]["beats"] == beats + 8 and after["start"] == beats + 2
    assert {k: v for k, v in after.items() if k != "start"} == {k: v for k, v in clip.items() if k != "start"}
    undone = change("composition_undo", moved, project_id=AUDIO_PROJECT)
    assert undone["project"]["beats"] == beats
