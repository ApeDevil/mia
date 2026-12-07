# SPDX-License-Identifier: GPL-3.0-or-later
"""MP-001 integration checks, moved out of the public suite. They run on a disposable copy."""
import copy
import hashlib

import mido
import numpy as np
import pytest

from tools import paths
from tools.model import Project
from tools.studio import check_render, compile_project, load, midi_dir, processed_track, validate

pytestmark = pytest.mark.workstation


def test_score_and_midi_agree(reference):
    reference("MP-001")
    p = load("MP-001"); validate(p); compile_project(p)
    midi = mido.MidiFile(midi_dir(p) / "MP-001.mid")
    assert len(midi.tracks) == len(p.tracks) + 1
    assert sum(m.type == "note_on" and m.velocity > 0 for t in midi.tracks for m in t) == sum(len(t.notes) for t in p.tracks)
    assert midi.ticks_per_beat == 960


@pytest.mark.parametrize("mutation", ["unknown_instrument", "bad_routing", "overrun", "duplicate", "nonfinite", "section_gap", "automation_order"])
def test_invalid_mutations_of_the_reference_are_rejected(reference, mutation):
    reference("MP-001")
    d = load("MP-001").model_dump()
    if mutation == "unknown_instrument": d["tracks"][0]["instrument"] = "missing"
    if mutation == "bad_routing": d["tracks"][0]["bus"] = "feedback-loop"
    if mutation == "overrun": d["tracks"][0]["notes"][0]["duration"] = 1000
    if mutation == "duplicate": d["tracks"][0]["id"] = d["tracks"][1]["id"]
    if mutation == "nonfinite": d["tracks"][0]["notes"][0]["beat"] = float("nan")
    if mutation == "section_gap": d["sections"][1]["start"] += 1
    if mutation == "automation_order": d["tracks"][0]["expression"].reverse()
    with pytest.raises(ValueError):
        Project.model_validate(d)


def test_checksum_failure(reference, monkeypatch):
    reference("MP-001")
    p = load("MP-001")
    monkeypatch.setattr("tools.studio.sha", lambda path: "changed")
    with pytest.raises(ValueError, match="Missing or changed"):
        validate(p)


def test_faust_headless_audio(reference):
    reference("MP-001")
    p = load("MP-001"); t = copy.deepcopy(next(t for t in p.tracks if t.id == "arp"))
    t.notes = [t.notes[0].model_copy(update={"beat": 0.0, "duration": .5})]; t.expression = []
    x = processed_track(p, t, 2)
    assert x.shape == (2, 96000)
    assert np.isfinite(x).all() and np.max(np.abs(x)) > .001
    assert np.max(np.abs(x[:, -100:])) < .001


def test_stale_render_rejected(reference):
    reference("MP-001")
    p = load("MP-001"); p.revision += 1
    with pytest.raises(ValueError, match="stale"):
        check_render(p)


def test_reference_stays_on_v1_and_refuses_performances(reference):
    """MP-001 keeps its read-only v1 architecture: Performance edits and views are refused, identity reads work."""
    from tools.mia_core import dispatch
    folder = reference("MP-001")
    spec = folder / "Composition/project.json"
    before = hashlib.sha256(spec.read_bytes()).hexdigest()
    assert load("MP-001").schema_version == 1
    with pytest.raises(ValueError, match="v2"):
        dispatch("performance_list", {"project_id": "MP-001"})
    identity = dispatch("project_identity", {"project_id": "MP-001"})
    assert identity["manifest"] == before and identity["performances"] == {}
    with pytest.raises(ValueError):
        dispatch("performance_create", {"project_id": "MP-001", "revision": before, "name": "Not allowed"})
    assert hashlib.sha256(spec.read_bytes()).hexdigest() == before


def test_workstation_copy_never_writes_the_private_source(reference):
    """The suite runs against the copy: paths.WORKSPACE is the temporary folder, not the workstation."""
    import os
    from pathlib import Path
    checkout = Path(paths.__file__).resolve().parents[2]   # not paths.WORKSPACE, which the fixture has redirected
    source = Path(os.environ.get("MIA_WORKSTATION") or checkout).resolve()
    folder = reference("MP-001")
    assert paths.WORKSPACE not in {checkout, source} and folder.is_relative_to(paths.WORKSPACE)
