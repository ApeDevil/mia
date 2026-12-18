# SPDX-License-Identifier: GPL-3.0-or-later
"""Repeating and trimming placed material (issue 214, program 207).

The handles' edits are a pure browser module checked by tests/browser/verify-clip-repetition.mjs; the running Studio by
tests/browser/verify-clip-repetition.cjs. These tests run those edits through the Core: a repeat past the end is one
revision of linked copies after one Section, a shorter last repetition is a shorter window of the same Pattern revision,
a trim keeps the Pattern whole and is refused inside a sounding note, and each is one Undo.
"""
import re

import pytest

from tools import mia_http, paths, studio
from tools.composition_contracts import BATCH_ACTIONS
from test_composition import fixture_workspace, migrated  # noqa: F401  shared pytest fixtures

UI = studio.STUDIO / "mia-ui"


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def apply(state, *steps):
    from tools.mia_core import dispatch
    return dispatch("composition_apply", {"project_id": "MIA-FIXTURE", "revision": state["revision"],
                                          "steps": [{"action": action, "args": args} for action, args in steps]})


def change(action, state, **args):
    from tools.mia_core import dispatch
    return dispatch(action, {"project_id": "MIA-FIXTURE", "revision": state["revision"], **args})


def test_the_handles_are_served_pure_and_send_batch_actions_only():
    assert mia_http.STATIC["/clip-repetition.js"] == "clip-repetition.js"
    model = code("clip-repetition.js")
    assert not re.search(r"\b(fetch|op|document|window|navigator)\s*[.(]", model)
    sent = set(re.findall(r"action: '(\w+)'", model))
    assert sent == {"clip_resize", "section_append", "clip_duplicate", "audio_clip_duplicate", "vocal_phrase_duplicate", "clip_place"}
    assert sent <= set(BATCH_ACTIONS)
    blocks = code("composition.js")
    assert 'data-edge="repeat"' in blocks and 'data-edge="end"' in blocks and 'data-edge="start"' in blocks
    gestures = code("studio-gestures.js")
    assert "composition.repeat(detail,drag.members,change.plan)" in gestures and "composition.trim(detail,clip,change.clipWindow,edge)" in gestures
    assert "'studio.repeat'" in code("docs-catalog.js")


def test_repeating_past_the_end_is_one_revision_of_linked_copies(migrated):
    original = migrated["project"]
    clip = original["clips"][0]
    end = original["beats"]
    steps = [("section_append", {"name": "Extension", "duration": 2 * clip["duration"]})]
    steps += [("clip_duplicate", {"clip_id": clip["id"], "changes": {"start": clip["start"] + k * clip["duration"], "track": clip["track"]}})
              for k in (1, 2)]
    repeated = apply(migrated, *steps)
    after = repeated["project"]
    assert after["beats"] == end + 2 * clip["duration"] and after["revision"] == original["revision"] + 1
    copies = repeated["changed"][1:]
    assert [copy["start"] for copy in copies] == [clip["start"] + clip["duration"], clip["start"] + 2 * clip["duration"]]
    assert all({k: v for k, v in copy.items() if k not in {"id", "start"}} == {k: v for k, v in clip.items() if k not in {"id", "start"}} for copy in copies)
    assert after["patterns"] == original["patterns"]
    undone = change("composition_undo", repeated)
    assert undone["project"]["clips"] == original["clips"] and undone["project"]["beats"] == end


def test_a_shorter_last_repetition_keeps_the_pattern_whole(migrated):
    original = migrated["project"]
    clip = original["clips"][0]
    pattern = next(p for p in original["patterns"] if p["id"] == clip["pattern"] and p["revision"] == clip["pattern_revision"])
    cut = next(b for b in (pattern["duration"] / 2, pattern["duration"] / 4, 1) if not any(
        e["beat"] < b < e["beat"] + e["duration"] for e in pattern["events"]))
    placed = apply(migrated, ("section_append", {"name": "Extension", "duration": cut}),
                   ("clip_place", {"pattern": clip["pattern"], "pattern_revision": clip["pattern_revision"], "track": clip["track"],
                                   "start": original["beats"], "source_start": 0, "duration": cut}))
    part = placed["changed"][1]
    assert part["duration"] == cut and part["source_start"] == 0 and part["pattern_revision"] == clip["pattern_revision"]
    assert placed["project"]["patterns"] == original["patterns"]
    restored = apply(placed, ("section_append", {"name": "Extension", "duration": pattern["duration"] - cut}),
                     ("clip_resize", {"clip_id": part["id"], "changes": {"duration": pattern["duration"]}}))
    assert next(c for c in restored["project"]["clips"] if c["id"] == part["id"])["duration"] == pattern["duration"]


def test_trims_keep_the_pattern_and_never_cut_a_sounding_note(migrated):
    original = migrated["project"]
    clip = original["clips"][0]
    pattern = next(p for p in original["patterns"] if p["id"] == clip["pattern"] and p["revision"] == clip["pattern_revision"])
    held = next((e for e in pattern["events"] if e["duration"] > 0.01), None)
    spec = paths.locate("MIA-FIXTURE")
    if held:
        before = spec.read_bytes()
        with pytest.raises(ValueError, match="trims sustained event"):
            change("clip_resize", migrated, clip_id=clip["id"], changes={"duration": held["beat"] + held["duration"] / 2 - clip["source_start"]})
        assert spec.read_bytes() == before
    onsets = sorted({e["beat"] for e in pattern["events"]} | {e["beat"] + e["duration"] for e in pattern["events"]})
    inside = [b for b in onsets if 0 < b < pattern["duration"] and not any(e["beat"] < b < e["beat"] + e["duration"] for e in pattern["events"])]
    if not inside:
        pytest.skip("the fixture Pattern has no inner boundary")
    point = inside[len(inside) // 2]
    start = apply(migrated, ("clip_resize", {"clip_id": clip["id"], "changes": {"start": clip["start"] + point, "source_start": point,
                                                                              "duration": clip["duration"] - point}}))
    trimmed = next(c for c in start["project"]["clips"] if c["id"] == clip["id"])
    assert trimmed["start"] - trimmed["source_start"] == clip["start"] - clip["source_start"]
    assert trimmed["start"] + trimmed["duration"] == clip["start"] + clip["duration"]
    assert start["project"]["patterns"] == original["patterns"]
    assert change("composition_undo", start)["project"]["clips"] == original["clips"]


def test_an_end_past_the_song_end_grows_the_song_in_one_undo(migrated):
    original = migrated["project"]
    clip = original["clips"][0]
    short = change("clip_resize", migrated, clip_id=clip["id"], changes={"duration": clip["duration"] / 2})
    moved = change("clip_move", short, clip_id=clip["id"], changes={"start": original["beats"] - clip["duration"] / 2})
    grown = apply(moved, ("section_append", {"name": "Extension", "duration": clip["duration"] / 2}),
                  ("clip_resize", {"clip_id": clip["id"], "changes": {"duration": clip["duration"]}}))
    assert grown["project"]["beats"] == original["beats"] + clip["duration"] / 2
    undone = change("composition_undo", grown)
    assert undone["project"]["beats"] == original["beats"] and undone["project"]["clips"] == moved["project"]["clips"]
