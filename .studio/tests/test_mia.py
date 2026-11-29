# SPDX-License-Identifier: GPL-3.0-or-later
import json
import shutil

import pytest

from tools import mia_core as core, mia_sound as sound, paths, studio


def test_all_reference_profiles_are_valid_and_owned():
    catalog = core.library()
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
