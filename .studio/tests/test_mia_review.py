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
