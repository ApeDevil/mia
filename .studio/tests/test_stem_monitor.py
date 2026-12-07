# SPDX-License-Identifier: GPL-3.0-or-later
import hashlib
import json
from types import SimpleNamespace

import numpy as np
import pytest
import soundfile as sf

from tools import paths, stem_monitor, studio


def test_stem_layout_keeps_a_single_render_identity(tmp_path, monkeypatch):
    folder = tmp_path / "Projects/FIXTURE"
    spec = folder / "Composition/project.json"
    spec.parent.mkdir(parents=True)
    spec.write_text("{}")
    project = SimpleNamespace(id="FIXTURE", title="Synthetic", revision=2, tracks=[])
    monkeypatch.setattr(paths, "WORKSPACE", tmp_path)
    monkeypatch.setattr(paths, "locate", lambda _: spec)
    monkeypatch.setattr(studio, "load", lambda _: project)
    review = folder / "Review/Runs/one"
    review.mkdir(parents=True)
    stem_dir = folder / "Renders/Runs/one/Stems"
    stem_dir.mkdir(parents=True)
    audio = np.zeros((4800, 2), dtype="float32")
    for name in ("left", "right", "bus-classical"):
        sf.write(stem_dir / f"{name}.wav", audio, 48000, subtype="FLOAT")
    outputs = {f"Stems/{file.name}": hashlib.sha256(file.read_bytes()).hexdigest() for file in stem_dir.iterdir()}
    record = {
        "project": "FIXTURE", "project_revision": 2, "sample_rate": 48000, "duration": .1,
        "source_checksums": {spec.relative_to(tmp_path).as_posix(): studio.sha(spec)},
        "outputs": outputs, "monitor_layout": {"origin_frames": 0, "tracks": [{"id": name} for name in ("left", "right")]},
    }
    (review / "render.json").write_text(json.dumps(record))
    result = stem_monitor.manifest("FIXTURE", "one")
    assert result["current"] and result["frames"] == 4800 and result["origin_frames"] == 0
    assert [item["id"] for item in result["stems"]] == ["left", "right"]
    assert sum(item["decoded_bytes"] for item in result["stems"]) == 2 * 4800 * 8
    assert all(item["audio"]["archive"] == "one" for item in result["stems"])
    spec.write_text('{"different":true}')
    assert not stem_monitor.manifest("FIXTURE", "one")["current"]
    sf.write(stem_dir / "left.wav", audio[:-5], 48000, subtype="FLOAT")
    with pytest.raises(ValueError, match="incompatible length"):
        stem_monitor.manifest("FIXTURE", "one")
    (stem_dir / "left.wav").unlink()
    with pytest.raises(ValueError, match="Missing or unreadable"):
        stem_monitor.manifest("FIXTURE", "one")
