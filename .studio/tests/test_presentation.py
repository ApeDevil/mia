# SPDX-License-Identifier: GPL-3.0-or-later
"""Project presentation stays outside the score, history, renders and analysis."""
import json

import pytest

from tools import composition_ops, paths, studio
from tools.mia_core import dispatch
from tools.musical_view import inspect_view

from tests.mi_support import PROJECT, install


def score_state():
    state = composition_ops.inspect(PROJECT)
    raw = paths.locate(PROJECT).read_bytes()
    project = studio.load(PROJECT)
    return state["revision"], raw, json.dumps(state["project"]["journal"], sort_keys=True), studio.validate(project)


def test_track_colours_never_touch_the_score_or_its_dependencies(tmp_path, monkeypatch):
    folder = install(tmp_path, monkeypatch)
    before = score_state()
    view = inspect_view(PROJECT)
    empty = dispatch("presentation_inspect", {"project_id": PROJECT})
    assert empty["revision"] == 0 and empty["tracks"] == {} and "blue" in empty["palette"]

    changed = dispatch("presentation_edit", {"project_id": PROJECT, "revision": 0,
                                             "tracks": {"lead": {"color": "orange"}, "kit": {"color": "cyan"}}})
    assert changed["revision"] == 1 and changed["tracks"]["lead"] == {"color": "orange"}
    assert (folder / "Presentation/presentation.json").exists()
    # The score bytes, digest, undo journal and render inputs are identical; the musical view is unchanged.
    assert score_state() == before
    assert inspect_view(PROJECT) == view

    cleared = dispatch("presentation_edit", {"project_id": PROJECT, "revision": 1, "tracks": {"kit": {"color": None}}})
    assert set(cleared["tracks"]) == {"lead"}
    assert score_state() == before


def test_presentation_edits_are_checked(tmp_path, monkeypatch):
    install(tmp_path, monkeypatch)
    with pytest.raises(ValueError, match="Presentation changed"):
        dispatch("presentation_edit", {"project_id": PROJECT, "revision": 3, "tracks": {"lead": {"color": "red"}}})
    with pytest.raises(ValueError, match="Unknown Track"):
        dispatch("presentation_edit", {"project_id": PROJECT, "revision": 0, "tracks": {"nobody": {"color": "red"}}})
    with pytest.raises(ValueError, match="Invalid arguments"):
        dispatch("presentation_edit", {"project_id": PROJECT, "revision": 0, "tracks": {"lead": {"color": "#ff0000"}}})


def test_missing_tracks_stay_unresolved_not_retargeted(tmp_path, monkeypatch):
    folder = install(tmp_path, monkeypatch)
    (folder / "Presentation").mkdir()
    (folder / "Presentation/presentation.json").write_text(json.dumps(
        {"schema": "mia.presentation/1", "revision": 4, "tracks": {"gone": {"color": "pink"}, "lead": {"color": "blue"}}}))
    state = dispatch("presentation_inspect", {"project_id": PROJECT})
    assert state["unresolved"] == ["gone"] and state["tracks"]["gone"] == {"color": "pink"}
    # Editing another Track keeps the unresolved reference exactly as stored.
    after = dispatch("presentation_edit", {"project_id": PROJECT, "revision": 4, "tracks": {"lead": {"color": "lime"}}})
    assert after["tracks"]["gone"] == {"color": "pink"} and after["revision"] == 5
