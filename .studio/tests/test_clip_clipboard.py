# SPDX-License-Identifier: GPL-3.0-or-later
"""Copying, pasting and varying placements (issue 213, program 207).

The clipboard snapshot and the edits it sends are a pure browser module checked by
tests/browser/verify-clip-clipboard.mjs; the running Studio by tests/browser/verify-clip-clipboard.cjs. These tests run
those edits through the Core: a paste, a cut and a removal across Clips, Audio Clips and phrases are each one revision
and one Undo, a paste that cannot land writes nothing, a Clip copy stays linked to its Pattern revision until Update all,
and Make independent isolates later edits.
"""
import re

import pytest

from tools import mia_http, paths, studio
from tools.composition import ProjectV2
from tools.composition_contracts import BATCH_ACTIONS
from test_composition import fixture_workspace, migrated  # noqa: F401  shared pytest fixtures
from test_recorded_audio import PROJECT as AUDIO_PROJECT, place, project, recording  # noqa: F401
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


def test_the_clipboard_is_served_pure_and_its_steps_are_batch_actions():
    assert mia_http.STATIC["/clip-clipboard.js"] == "clip-clipboard.js"
    assert mia_http.STATIC["/clip-menu.js"] == "clip-menu.js"
    model = code("clip-clipboard.js")
    assert not re.search(r"\b(fetch|op|document|window|navigator)\b\(?", model)
    sent = set(re.findall(r"action: '(\w+)'", model))
    assert sent == {"clip_duplicate", "clip_place", "audio_clip_duplicate", "audio_clip_add", "vocal_phrase_duplicate",
                    "vocal_phrase_add", "section_append", "clip_remove", "audio_clip_remove", "vocal_phrase_remove", "clip_unique"}
    assert sent <= set(BATCH_ACTIONS)
    editor = code("composition.js")
    assert "const result=await mutation(plan.operation,plan.args,detail);" in editor
    assert "navigator.clipboard" not in editor + code("app.js") + code("clip-menu.js")
    app = code("app.js")
    assert "event.target.closest?.('.arrangement-scroll')&&!getSelection()?.toString()" in app
    assert "'studio.copy'" in code("docs-catalog.js")


def test_a_paste_past_the_end_is_one_revision_of_linked_copies(migrated):
    original = migrated["project"]
    first, second = original["clips"][:2]
    pasted = apply(migrated, ("section_append", {"name": "Extension", "duration": 16}),
                   ("clip_duplicate", {"clip_id": first["id"], "changes": {"start": 16, "track": first["track"]}}),
                   ("clip_duplicate", {"clip_id": second["id"], "changes": {"start": 16, "track": second["track"]}}))
    after = pasted["project"]
    assert after["beats"] == 32 and after["revision"] == original["revision"] + 1
    copies = pasted["changed"][1:]
    for source, copy in zip((first, second), copies):
        assert copy["id"] != source["id"]
        assert {k: v for k, v in copy.items() if k not in {"id", "start"}} == {k: v for k, v in source.items() if k not in {"id", "start"}}
        assert copy["start"] == 16
    assert after["patterns"] == original["patterns"]
    undone = change("composition_undo", pasted)
    assert undone["project"]["clips"] == original["clips"] and undone["project"]["beats"] == 16


def test_cut_then_paste_recreates_the_placement_and_both_undo(migrated):
    original = migrated["project"]
    first = original["clips"][0]
    cut = apply(migrated, ("clip_remove", {"clip_id": first["id"]}), ("clip_remove", {"clip_id": original["clips"][1]["id"]}))
    assert not cut["project"]["clips"][:0] and len(cut["project"]["clips"]) == len(original["clips"]) - 2
    placed = change("clip_place", cut, pattern=first["pattern"], pattern_revision=first["pattern_revision"], track=first["track"],
                    start=4, source_start=first["source_start"], duration=8)
    made = placed["changed"]
    assert {k: made[k] for k in ("pattern", "pattern_revision", "track", "start")} == {**{k: first[k] for k in ("pattern", "pattern_revision", "track")}, "start": 4}
    undone = change("composition_undo", change("composition_undo", placed))
    assert undone["project"]["clips"] == original["clips"]


def test_a_paste_that_cannot_land_writes_nothing(migrated):
    original = migrated["project"]
    spec = paths.locate("MIA-FIXTURE")
    before = spec.read_bytes()
    with pytest.raises(ValueError):
        apply(migrated, ("clip_duplicate", {"clip_id": original["clips"][0]["id"], "changes": {"start": 0}}),
              ("clip_place", {"pattern": original["clips"][0]["pattern"], "pattern_revision": 99, "track": original["clips"][0]["track"], "start": 0}))
    assert spec.read_bytes() == before
    with pytest.raises(ValueError, match="changed"):
        change("clip_duplicate", {"revision": "0" * 64}, clip_id=original["clips"][0]["id"], changes={"start": 0})
    assert spec.read_bytes() == before


def test_update_all_and_make_independent_keep_variations_apart(migrated):
    original = migrated["project"]
    clip = original["clips"][0]
    copied = change("clip_duplicate", migrated, clip_id=clip["id"], changes={"start": 0})
    copy = copied["changed"]
    revision = clip["pattern_revision"]
    edited = change("event_add", copied, pattern_id=clip["pattern"], pattern_revision=revision,
                    event={"kind": "note", "beat": 0.5, "duration": 0.25, "key": 72, "velocity": 90})
    newest = edited["changed"]["revision"]
    assert newest == max(item["revision"] for item in edited["project"]["patterns"] if item["id"] == clip["pattern"]) > revision
    pinned = {item["id"]: item["pattern_revision"] for item in edited["project"]["clips"]}
    assert pinned[clip["id"]] == pinned[copy["id"]] == revision
    updated = change("clip_update_many", edited, clip_ids=[clip["id"], copy["id"]], pattern_revision=newest)
    assert all(item["pattern_revision"] == newest for item in updated["project"]["clips"] if item["pattern"] == clip["pattern"])
    assert len(updated["project"]["journal"]["undo"]) == len(edited["project"]["journal"]["undo"]) + 1

    independent = apply(updated, ("clip_unique", {"clip_id": copy["id"]}))
    variation = next(item for item in independent["project"]["clips"] if item["id"] == copy["id"])
    assert variation["pattern"] != clip["pattern"] and variation["pattern_revision"] == 1
    varied = change("event_add", independent, pattern_id=variation["pattern"], pattern_revision=1,
                    event={"kind": "note", "beat": 1, "duration": 0.25, "key": 48, "velocity": 80})
    families = {(item["id"], item["revision"]): item for item in varied["project"]["patterns"]}
    shared = families[(clip["pattern"], newest)]
    assert all(event["key"] != 48 for event in shared["events"])
    assert any(event["key"] == 48 for event in families[(variation["pattern"], varied["changed"]["revision"])]["events"])
    untouched = next(item for item in varied["project"]["clips"] if item["id"] == clip["id"])
    assert untouched["pattern"] == clip["pattern"] and untouched["pattern_revision"] == newest
    assert max(item["revision"] for item in varied["project"]["patterns"] if item["id"] == clip["pattern"]) == newest


def test_phrases_copy_cut_and_paste_in_one_revision_and_overlaps_are_refused(fixture_workspace):
    value = authored(fixture_workspace, [speech(), speech(id="later", start=9, duration=3, text="Weiter.")])
    p = ProjectV2.model_validate(value)
    spec = paths.locate(p.id)
    studio.dump(spec, p.model_dump())
    state = {"revision": studio.sha(spec)}
    before = spec.read_bytes()
    with pytest.raises(ValueError, match="overlap"):
        apply(state, ("vocal_phrase_duplicate", {"track_id": "narrator", "phrase_id": "later", "start": 3}))
    assert spec.read_bytes() == before
    copied = apply(state, ("section_append", {"name": "Extension", "duration": 4}),
                   ("vocal_phrase_duplicate", {"track_id": "narrator", "phrase_id": "later", "start": 16}))
    copy = copied["changed"][1]
    assert copy["id"] != "later" and copy["start"] == 16 and copy["text"] == "Weiter." and "retained_take" not in copy
    narrator = next(track for track in copied["project"]["vocal_tracks"] if track["id"] == "narrator")
    kept = next(phrase for phrase in narrator["phrases"] if phrase["id"] == "later")
    cut = apply(copied, ("vocal_phrase_remove", {"track_id": "narrator", "phrase_id": "later"}))
    phrase = {k: v for k, v in kept.items() if k not in {"id", "start", "retained_take"}}
    pasted = apply(cut, ("vocal_phrase_add", {"track_id": "narrator", "phrase": {**phrase, "start": 12}}))
    assert pasted["changed"][0]["start"] == 12 and pasted["changed"][0]["text"] == "Weiter."
    with pytest.raises(ValueError, match="last phrase|needs a phrase"):
        apply(pasted, *[("vocal_phrase_remove", {"track_id": "narrator", "phrase_id": item["id"]})
                        for item in next(track for track in pasted["project"]["vocal_tracks"] if track["id"] == "narrator")["phrases"]])
    undone = change("composition_undo", change("composition_undo", pasted))
    assert undone["project"]["vocal_tracks"] == copied["project"]["vocal_tracks"]


def test_audio_clips_copy_cut_and_paste_with_their_checksum(project):
    record, _ = recording()
    placed = place(project, record, source_start=0, source_end=record["frames"], start=4)
    clip = placed["project"]["audio_clips"][-1]
    state = {"revision": studio.sha(project)}
    copied = apply(state, ("audio_clip_duplicate", {"clip_id": clip["id"], "start": 6}), project_id=AUDIO_PROJECT)
    copy = copied["changed"][0]
    assert copy["id"] != clip["id"] and copy["start"] == 6 and copy["sha256"] == clip["sha256"] and copy["asset"] == clip["asset"]
    cut = apply(copied, ("audio_clip_remove", {"clip_id": clip["id"]}), ("audio_clip_remove", {"clip_id": copy["id"]}), project_id=AUDIO_PROJECT)
    assert not [item for item in cut["project"].get("audio_clips", []) if item["id"] in {clip["id"], copy["id"]}]
    fields = {k: v for k, v in clip.items() if k not in {"id", "start"}}
    pasted = apply(cut, ("audio_clip_add", {**fields, "start": 8}), project_id=AUDIO_PROJECT)
    assert pasted["changed"][0]["sha256"] == clip["sha256"] and pasted["changed"][0]["start"] == 8
    undone = change("composition_undo", pasted, project_id=AUDIO_PROJECT)
    assert undone["project"].get("audio_clips", []) == cut["project"].get("audio_clips", [])
