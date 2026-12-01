# SPDX-License-Identifier: GPL-3.0-or-later
import json
import shutil

import pytest

from tools import mia_core as core, mia_sound as sound, paths, studio
from tools.sound_graph_resources import graph_sounds


def test_overview_library_summary_does_not_render_previews(monkeypatch):
    def unexpected_preview(*args, **kwargs):
        pytest.fail("The Overview must load without rendering previews")

    monkeypatch.setattr(sound, "preview", unexpected_preview)
    summary = core.dispatch("library_summary", {})
    catalog = sound.sounds()
    assert summary["count"] == len(catalog) + len(graph_sounds())
    assert summary["generator_count"] == len({item.primitive for item in catalog.values()})
    assert len(summary["recent"]) <= 5


def test_all_reference_profiles_are_valid_and_owned():
    catalog = core.library(definition="legacy")
    assert len(catalog) >= 44
    assert len({entry["id"] for entry in catalog}) == len(catalog)
    assert len({entry["morphology"] for entry in catalog}) == 6
    for entry in catalog:
        take = entry["preview"]
        profile = take["profile"]
        assert 0 < profile["peak"] < .8
        assert profile["fundamental_hz"] is None
        assert studio.sha(sound.cache_location(take["key"]) / "audio.wav") == take["sha256"]
        assert len(profile["band_energy"]) == 7
        assert profile["method"] == sound.METHOD


def test_noise_reproducibility_and_measured_change(tmp_path, monkeypatch):
    monkeypatch.setattr(sound, "cache_location", lambda key: tmp_path / key)
    original = sound.get_sound("air-curtain")
    a = sound.preview(original)
    shutil.rmtree(tmp_path / a["key"])
    b = sound.preview(original)
    assert a == b
    darker = sound.preview(original, {"cutoff": 900})
    assert darker["sha256"] != a["sha256"]
    assert darker["profile"]["centroid"] < a["profile"]["centroid"]
    with pytest.raises(ValueError):
        sound.preview(original, {"cutoff": float("nan")})
    with pytest.raises(ValueError):
        sound.preview(original, {"duration": .01})
    with pytest.raises(ValueError):
        sound.preview(original, {"arbitrary_code": 1})


def test_variant_rejects_stale_revision_and_preserves_parent(tmp_path, monkeypatch):
    original = sound.get_sound("amber-chord")
    snapshot = original.model_dump()
    real = paths.resolve

    def resolve(ref, project=None):
        if ref.startswith("shared:Sounds/variant-"):
            return tmp_path / ref.split("/")[-1]
        return real(ref, project)

    monkeypatch.setattr(paths, "resolve", resolve)
    with pytest.raises(ValueError, match="revision"):
        sound.variant(original, "Test", {}, "old")
    child = sound.variant(original, "Test", {"cutoff": 800}, sound.digest(snapshot))
    assert child.parent == original.id and child.id != original.id
    assert original.model_dump() == snapshot
    with pytest.raises(FileExistsError):
        sound.variant(original, "Test", {"cutoff": 800}, sound.digest(snapshot))


def test_project_sampler_mutation_round_trip_and_stale_rejection(tmp_path, monkeypatch):
    root = paths.ROOT
    (tmp_path / "Shared").symlink_to(root / "Shared", target_is_directory=True)
    (tmp_path / "Projects").mkdir()
    monkeypatch.setattr(paths, "ROOT", tmp_path)
    # Production SFZ ownership must live under the temporary project's actual root.
    core.dispatch("create", {"id": "MIA-TEST", "title": "Draft", "kind": "experimental"})
    before = core.project_info("MIA-TEST")
    notes = [dict(beat=0, duration=1, pitch=60, velocity=80)]
    updated = core.add_sound("MIA-TEST", before["revision"], "amber-chord", notes)
    assert updated["project"]["revision"] == 2
    assert updated["project"]["tracks"][0]["notes"][0]["pitch"] == 60
    with pytest.raises(ValueError, match="changed"):
        core.add_sound("MIA-TEST", before["revision"], "amber-chord", notes)
    asset = next(a for a in updated["assets"] if a["path"].startswith("project:"))
    assert studio.sha(paths.resolve(asset["path"], "MIA-TEST")) == asset["sha256"]
    assert json.loads(paths.locate("MIA-TEST").read_text())["revision"] == 2


def test_catalog_can_read_metadata_without_rendering(tmp_path, monkeypatch):
    monkeypatch.setattr(sound, "cache_location", lambda key: tmp_path / key)
    catalog = core.dispatch("library", {"kind": "sound-object", "measure": False})
    assert len(catalog) >= 44
    assert all(item["preview"] is None for item in catalog)
    assert not list(tmp_path.iterdir())


def test_unverified_job_is_not_reported_as_running(tmp_path, monkeypatch):
    folder = tmp_path / "old-job"
    folder.mkdir()
    (folder / "job.json").write_text(json.dumps({"id": "old-job"}))
    monkeypatch.setattr(core, "job_root", lambda: tmp_path)
    assert core.job_status("old-job")["state"] == "unknown"
    (folder / "job.json").write_text(json.dumps({"id": "old-job", "worker_pid": 123,
                                               "worker_start": "verified-tick"}))
    monkeypatch.setattr(core, "process_start", lambda pid: "verified-tick")
    assert core.job_status("old-job")["state"] == "running"
    monkeypatch.setattr(core, "process_start", lambda pid: "reused-tick")
    assert core.job_status("old-job")["state"] == "failed"
