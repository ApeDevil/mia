# SPDX-License-Identifier: GPL-3.0-or-later
import json
from types import SimpleNamespace

import pytest

from tools import mia_review, paths


def test_archived_review_only_serves_manifest_indexed_owner_audio(tmp_path, monkeypatch):
    project = SimpleNamespace(id="fixture")
    monkeypatch.setattr(paths, "project_dir", lambda p: tmp_path)
    review = tmp_path / "Review/Runs/one"
    stems = tmp_path / "Renders/Runs/one/Stems"
    review.mkdir(parents=True)
    stems.mkdir(parents=True)
    (review / "render.json").write_text(json.dumps(
        {"project": "fixture", "outputs": {"Stems/voice.wav": "synthetic-digest"}}
    ))
    voice = stems / "voice.wav"
    voice.write_bytes(b"synthetic audio")
    stray = stems / "unindexed.wav"
    stray.write_bytes(b"unindexed")
    assert mia_review.archived_audio(project, "one", "Stems", "voice.wav") == voice
    with pytest.raises(ValueError, match="indexed"):
        mia_review.archived_audio(project, "one", "Stems", stray.name)
    with pytest.raises(ValueError, match="Invalid"):
        mia_review.archived_audio(project, "one", "Stems", "../voice.wav")
    with pytest.raises(ValueError, match="Unsafe identifier"):
        mia_review.archived_audio(project, "../one", "Stems", voice.name)


def test_current_candidate_uses_the_exact_revision_in_an_isolated_run(tmp_path, monkeypatch):
    project = SimpleNamespace(id="fixture", revision=3)
    spec = tmp_path / "Composition/project.json"
    monkeypatch.setattr(paths, "WORKSPACE", tmp_path)
    monkeypatch.setattr(paths, "locate", lambda identity: spec)
    name = "Fixture.mp3"
    relative = f"Masters/{name}"
    for run, digest in [(None, "stale"), ("comparison", "stale"), ("chapter", "current")]:
        review = mia_review.review_path(project, run)
        audio = mia_review.render_path(project, run) / relative
        review.mkdir(parents=True)
        audio.parent.mkdir(parents=True)
        audio.write_bytes(b"synthetic audio")
        (review / "render.json").write_text(json.dumps({
            "project": "fixture", "project_revision": 3,
            "source_checksums": {"Composition/project.json": digest},
            "outputs": {relative: "synthetic-digest"},
        }))
    assert mia_review.current_candidate(project, "current", name) == {
        "run": "chapter", "source": "current", "revision": 3, "name": name,
    }
    assert mia_review.current_candidate(project, "edited", name) is None
