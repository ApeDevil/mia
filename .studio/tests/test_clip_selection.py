# SPDX-License-Identifier: GPL-3.0-or-later
"""Selecting and grouping Clips across Tracks (issue 212, program 207).

Selection, ranges, marquee hits and group membership are a pure browser module checked by
tests/browser/verify-clip-selection.mjs; the running Studio by tests/browser/verify-clip-selection.cjs. These tests check
that groups live in the project presentation file (never the score, its digest or its Undo), that their members are
checked and kept when they leave the score, and that a group move is one exact-revision composition_apply that keeps
every member's Track and the distances between them, which one Undo takes back.
"""
import json
import re

import pytest

from tools import mia_http, paths, studio
from tools.mia_core import dispatch
from tools.composition_contracts import MAX_BATCH_STEPS
from test_composition import fixture_workspace, migrated  # noqa: F401  shared pytest fixtures

UI = studio.STUDIO / "mia-ui"
PROJECT = "MIA-FIXTURE"


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def present(revision, **arguments):
    return dispatch("presentation_edit", {"project_id": PROJECT, "revision": revision, **arguments})


def test_selection_is_served_pure_and_sends_shared_operations():
    assert mia_http.STATIC["/clip-selection.js"] == "clip-selection.js"
    model = code("clip-selection.js")
    assert not re.search(r"\b(fetch|op|document|window)\(", model)
    gestures = code("studio-gestures.js")
    assert "const plan=selectionMoveEdit(p,members,delta,{name:'Extension'});" in gestures
    assert "const result=await composition.apply(detail,plan,{});" in gestures
    editor = code("composition.js")
    assert "op('presentation_edit',{project_id:detail.project.id,revision:detail.presentation.revision,groups})" in editor
    actions = code("actions.js")
    assert "action('clip.group', 'Group the selection', 'group', 'arrangement', ['Ctrl+G']" in actions
    assert "action('clip.ungroup', 'Ungroup', 'split', 'arrangement', ['Ctrl+Shift+G']" in actions
    app = code("app.js")
    assert "registerAction('clip.group'," in app and "registerAction('clip.ungroup'," in app
    assert "'studio.select'" in code("docs-catalog.js")


def test_groups_live_in_the_presentation_file_not_the_score(migrated):
    clips = [clip["id"] for clip in migrated["project"]["clips"]]
    assert len(clips) >= 2
    spec = paths.locate(PROJECT)
    before = spec.read_bytes()
    members = [f"clip:{clip}" for clip in clips[:2]]
    grouped = present(0, groups={"g1": {"members": members}})
    assert grouped["groups"] == {"g1": {"members": members}} and grouped["revision"] == 1
    assert spec.read_bytes() == before
    stored = json.loads((paths.project_dir(PROJECT) / "Presentation" / "presentation.json").read_text())
    assert stored["groups"] == {"g1": {"members": members}} and stored["tracks"] == {}
    assert dispatch("presentation_inspect", {"project_id": PROJECT})["groups"] == grouped["groups"]
    ungrouped = present(1, groups={"g1": None})
    assert ungrouped["groups"] == {} and spec.read_bytes() == before


def test_group_edits_are_checked_and_regroup_members(migrated):
    clips = [f"clip:{clip['id']}" for clip in migrated["project"]["clips"]]
    with pytest.raises(ValueError, match="Unknown material"):
        present(0, groups={"g1": {"members": [clips[0], "clip:nobody"]}})
    with pytest.raises(ValueError, match="Invalid arguments"):
        present(0, groups={"g1": {"members": [clips[0]]}})
    with pytest.raises(ValueError, match="Invalid arguments"):
        present(0, groups={"g1": {"members": [clips[0], "pattern:x"]}})
    with pytest.raises(ValueError, match="Presentation changed"):
        present(5, groups={"g1": {"members": clips[:2]}})
    third = dispatch("clip_duplicate", {"project_id": PROJECT, "revision": migrated["revision"],
                                        "clip_id": migrated["project"]["clips"][0]["id"], "changes": {"start": 0}})
    clips.append(f"clip:{third['changed']['id']}")
    first = present(0, groups={"g1": {"members": clips[:2]}})
    kept = present(first["revision"], tracks={})
    assert kept["groups"] == first["groups"], "a colour edit keeps the groups"
    moved = present(kept["revision"], groups={"g2": {"members": clips[1:3]}})
    assert moved["groups"] == {"g2": {"members": clips[1:3]}}, "a member joining a group leaves its earlier one, which dissolves"


def test_members_that_leave_the_score_are_kept_unresolved(migrated):
    original = migrated["project"]
    clip = original["clips"][0]
    copied = dispatch("clip_duplicate", {"project_id": PROJECT, "revision": migrated["revision"], "clip_id": clip["id"],
                                         "changes": {"start": 0}})
    copy = copied["changed"]["id"]
    members = [f"clip:{clip['id']}", f"clip:{copy}"]
    present(0, groups={"g1": {"members": members}})
    dispatch("clip_remove", {"project_id": PROJECT, "revision": copied["revision"], "clip_id": copy})
    state = dispatch("presentation_inspect", {"project_id": PROJECT})
    assert state["unresolved_members"] == [f"clip:{copy}"] and state["groups"]["g1"]["members"] == members


def test_a_group_move_keeps_tracks_and_offsets_in_one_undoable_revision(migrated):
    original = migrated["project"]
    clips = original["clips"]
    beats = original["beats"]
    delta = beats
    steps = [{"action": "section_append", "args": {"name": "Extension", "duration": beats}}]
    steps += [{"action": "clip_move", "args": {"clip_id": clip["id"], "changes": {"start": clip["start"] + delta}}} for clip in clips]
    assert len(steps) <= MAX_BATCH_STEPS
    moved = dispatch("composition_apply", {"project_id": PROJECT, "revision": migrated["revision"], "steps": steps})
    after = {clip["id"]: clip for clip in moved["project"]["clips"]}
    assert moved["project"]["revision"] == original["revision"] + 1 and moved["project"]["beats"] == 2 * beats
    assert all(after[clip["id"]] == {**clip, "start": clip["start"] + delta} for clip in clips)
    undone = dispatch("composition_undo", {"project_id": PROJECT, "revision": moved["revision"]})
    assert undone["project"]["clips"] == clips and undone["project"]["beats"] == beats
