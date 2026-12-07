# SPDX-License-Identifier: GPL-3.0-or-later
"""The Audio Editor's edited sequence in Core: the recipe step `sequence` (issue #33).

The browser edits a take or Recording as a page-local list of source regions (mia-ui/audio-edit.js). Saving reproduces
it with this step; the reference case below is the same one tests/browser/verify-audio-edit.mjs checks against the
browser's assembly, so the page-local preview and the saved derivative agree.
"""
import numpy as np
import pytest
import soundfile as sf

from tools import audio_recipes, mia_core, paths, studio
from test_microphone_take import browser_wav, hum, keep
from test_recorded_audio import PROJECT, project  # noqa: F401  (fixture)

REFERENCE = {"op": "sequence", "fade_frames": 2, "placements": [
    {"start": 2, "end": 8, "at": 0}, {"start": 8, "end": 12, "at": 6}, {"start": 0, "end": 4, "at": 13}]}
EXPECTED = np.array([0, 2, 5, 6, 7, 8, 9, 10, 5.5, 0, 0, 0, 0, 0, 1, 1.5, 0]) / 16


def run(signal, step, rate=48_000):
    recipe = audio_recipes.Recipe.model_validate({"start": 0, "end": len(signal), "steps": [step]})
    return audio_recipes.execute(np.asarray(signal, dtype=float)[:, None], rate, recipe.steps)[0][:, 0]


def test_sequence_places_regions_with_gaps_joins_and_edge_fades():
    source = (np.arange(16) + 1) / 16
    np.testing.assert_allclose(run(source, REFERENCE), EXPECTED, atol=1e-12)
    # Placement order in the recipe does not matter; playback order is by position.
    shuffled = {**REFERENCE, "placements": REFERENCE["placements"][::-1]}
    np.testing.assert_allclose(run(source, shuffled), EXPECTED, atol=1e-12)
    # Without fades the regions are exact copies of the source.
    plain = run(source, {**REFERENCE, "fade_frames": 0})
    assert len(plain) == 17 and plain[:10].tolist() == source[2:12].tolist()
    assert plain[10:13].tolist() == [0, 0, 0] and plain[13:].tolist() == source[:4].tolist()
    # A repeated region and leading silence.
    repeated = run(source, {"op": "sequence", "placements": [{"start": 0, "end": 4, "at": 3}, {"start": 0, "end": 4, "at": 7}]})
    assert repeated.tolist() == [0, 0, 0, *source[:4], *source[:4]]


def test_sequence_refuses_overlap_and_out_of_range_regions():
    source = np.ones(100) * .1
    with pytest.raises(ValueError, match="overlap"):
        run(source, {"op": "sequence", "placements": [{"start": 0, "end": 50, "at": 0}, {"start": 50, "end": 100, "at": 49}]})
    with pytest.raises(ValueError, match="half-open"):
        run(source, {"op": "sequence", "placements": [{"start": 90, "end": 101, "at": 0}]})
    with pytest.raises(ValueError, match="half-open"):
        run(source, {"op": "sequence", "placements": [{"start": 10, "end": 10, "at": 0}]})
    with pytest.raises(ValueError):
        audio_recipes.Recipe.model_validate({"start": 0, "end": 100, "steps": [{"op": "sequence", "placements": []}]})
    with pytest.raises(ValueError):
        audio_recipes.Recipe.model_validate({"start": 0, "end": 100, "steps": [
            {"op": "sequence", "placements": [{"start": 0, "end": 1, "at": i} for i in range(65)]}]})
    with pytest.raises(ValueError):
        audio_recipes.Recipe.model_validate({"start": 0, "end": 100, "steps": [
            {"op": "sequence", "fade_frames": 9601, "placements": [{"start": 0, "end": 1, "at": 0}]}]})
    with pytest.raises(ValueError, match="120 seconds"):
        run(np.ones(8_000) * .1, {"op": "sequence", "placements": [{"start": 0, "end": 10, "at": 8_000 * 120}]}, rate=8_000)


def test_saved_edited_take_is_a_named_derivative_and_the_original_stays(project):  # noqa: F811
    before = studio.sha(project)
    take = hum(3.0)
    data = browser_wav(take)
    record = keep(data)
    args = {"project_id": PROJECT, "asset_id": record["id"], "expected": record["sha256"]}
    # Cut 0.5–1.0 s, move the last second after a 0.25 s gap and repeat the first half second.
    step = {"op": "sequence", "fade_frames": 240, "placements": [
        {"start": 0, "end": 24_000, "at": 0}, {"start": 48_000, "end": 96_000, "at": 24_000},
        {"start": 96_000, "end": 144_000, "at": 84_000}, {"start": 0, "end": 24_000, "at": 132_000}]}
    recipe = {"start": 0, "end": record["frames"], "steps": [step]}
    preview = mia_core.dispatch("audio_transform", {**args, "recipe": recipe})
    derived = mia_core.dispatch("audio_transform", {**args, "recipe": recipe, "name": "Take · edited"})
    assert derived["sha256"] == preview["sha256"] and derived["frames"] == 156_000
    assert derived["source_asset"] == record["id"] and derived["source_sha256"] == record["sha256"]
    assert derived["recipe"]["steps"][0] == step and derived["method"] == "mia-audio-recipe-v1/sequence-v1"
    assert derived["origin_kind"] == "audio-recipe" and derived["rights"] == record["rights"]
    # The saved audio is the browser's assembly within the PCM24 working encoding (the take itself was quantized once).
    saved, rate = sf.read(paths.resolve(derived["path"], PROJECT), always_2d=True)
    working, _ = sf.read(paths.resolve(record["path"], PROJECT), always_2d=True)
    expected = run(working[:, 0], step)
    assert rate == 48_000 and saved.shape == (156_000, 1)
    np.testing.assert_allclose(saved[:, 0], expected, atol=1 / 8_388_608)
    np.testing.assert_allclose(saved[:, 0], run(take, step), atol=3e-7)
    assert np.all(saved[72_000:84_000, 0] == 0), "the gap is silence"
    # Lineage resolves, the original bytes and working audio are unchanged, and the arrangement was not touched.
    listed = {row["id"]: row for row in mia_core.dispatch("audio_list", {"project_id": PROJECT})}
    assert set(listed) == {record["id"], derived["id"]}
    assert paths.resolve(record["original"], PROJECT).read_bytes() == data
    assert studio.sha(paths.resolve(record["path"], PROJECT)) == record["sha256"]
    assert studio.sha(project) == before
    # Saving the same edits again reuses the immutable identity; further recipe steps can follow the sequence.
    assert mia_core.dispatch("audio_transform", {**args, "recipe": recipe, "name": "Take · edited"})["id"] == derived["id"]
    louder = mia_core.dispatch("audio_transform", {"project_id": PROJECT, "asset_id": derived["id"], "expected": derived["sha256"],
                                                   "recipe": {"start": 0, "end": derived["frames"], "steps": [{"op": "gain", "db": -3}]},
                                                   "name": "Take · edited · quieter"})
    assert louder["source_asset"] == derived["id"]
