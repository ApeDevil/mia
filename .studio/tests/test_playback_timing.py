# SPDX-License-Identifier: GPL-3.0-or-later
"""Interactive Playhead (0.15): the Arrangement playhead is placed only on audio whose timing is verified to match."""
import shutil
from pathlib import Path

import pytest

from tools import composition_contracts, operations, paths, studio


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
    state["folder"] = folder
    return state


def call(operation, state=None, **args):
    from tools.mia_core import dispatch
    return dispatch(operation, {"project_id": "MIA-FIXTURE", **({"revision": state["revision"]} if state else {}), **args})


def nudge(state):
    """Append a Section: the arrangement grows, but the Tempo and Meter Map of existing beats are unchanged."""
    return call("section_append", state, name="Coda", duration=8)


def timing(source):
    result = call("playback_timing", source=source)
    composition_contracts.PlaybackTiming.model_validate(result)
    return result


def test_playhead_alignment_follows_the_rendered_sources_timing(migrated):
    rendered = migrated["revision"]
    exact = timing(rendered)
    assert exact["status"] == "exact" and exact["revision"] == migrated["project"]["revision"]

    # An edit that keeps the Tempo and Meter Map: outdated audio, but the beat positions still agree.
    moved = nudge(migrated)
    compatible = timing(rendered)
    assert compatible["status"] == "compatible" and compatible["differences"] == []
    assert compatible["revision"] == migrated["project"]["revision"] < compatible["current_revision"]
    assert compatible["current_source"] == moved["revision"]

    # A tempo change makes every outdated render's timing differ: no playhead on the open arrangement.
    changed = call("tempo_point_set", moved, beat=8, bpm=90)
    for source in (rendered, moved["revision"]):
        differs = timing(source)
        assert differs["status"] == "differs" and differs["differences"] == ["time"], differs
        assert "Tempo and Meter Map" in differs["reason"]
    assert timing(changed["revision"])["status"] == "exact"


def test_unretained_or_altered_sources_are_unverified(migrated):
    unknown = timing("0" * 64)
    assert unknown["status"] == "unverified" and unknown["revision"] is None
    rendered = migrated["revision"]
    nudge(migrated)
    snapshot = migrated["folder"] / f"History/Composition/{rendered}.json"
    snapshot.write_bytes(snapshot.read_bytes() + b" ")
    altered = timing(rendered)
    assert altered["status"] == "unverified" and "checksum" in altered["reason"]


def test_playback_timing_is_a_typed_read_operation():
    operation = operations.get("playback_timing")
    assert operation.effect is operations.Effect.READ and operation.contract == "complete"
    with pytest.raises(ValueError, match="Invalid arguments"):
        operation.invoke({"project_id": "MIA-FIXTURE", "source": "not-a-digest"})
