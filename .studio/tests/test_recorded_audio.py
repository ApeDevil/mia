# SPDX-License-Identifier: GPL-3.0-or-later
"""Synthetic recordings exercise the public CPU import-to-production workflow."""
import io
import json
from pathlib import Path
import shutil

import numpy as np
import pytest
import soundfile as sf

from tools import audio_assets, mia_core, paths, studio
from tools.composition import execution

PROJECT = "AUDIO-FIXTURE"
RIGHTS = {
    "creator": "Mia engineering fixture", "source": "Generated sine and cosine",
    "acquired": "2026-01-01", "method": "original", "evidence": "Analytic fixture in test source",
    "license": "CC0-1.0", "recording_rights": "Original procedural signal",
    "composition_rights": "Original procedural signal", "use": True, "modify": True,
    "commercial": True, "redistribute": True,
}


@pytest.fixture
def project(tmp_path, monkeypatch):
    draft = tmp_path / "Projects" / PROJECT
    fixture = Path(__file__).parent / "fixtures/procedural-reference"
    shutil.copytree(fixture, draft)
    spec = draft / "Composition/project.json"
    value = json.loads(spec.read_text())
    value.update(id=PROJECT, schema_version=2, tracks=[], instruments=[], patterns=[], clips=[])
    spec.write_text(json.dumps(value))
    (tmp_path / ".studio").symlink_to(studio.STUDIO, target_is_directory=True)
    monkeypatch.setattr(paths, "ROOT", tmp_path)
    monkeypatch.setattr(paths, "STUDIO", tmp_path / ".studio")
    monkeypatch.setattr(studio, "ROOT", tmp_path)
    monkeypatch.setattr(studio, "STUDIO", tmp_path / ".studio")
    return spec


def recording(format="WAV", **rights):
    t = np.arange(96_000) / 48_000
    pcm = np.stack((.35 * np.sin(2 * np.pi * 233 * t), .19 * np.cos(2 * np.pi * 377 * t)), axis=1)
    stream = io.BytesIO()
    sf.write(stream, pcm, 48_000, format=format, subtype="PCM_24")
    data = stream.getvalue()
    record = audio_assets.import_recording(PROJECT, f"engineering.{format.lower()}",
                                          io.BytesIO(data), len(data), {**RIGHTS, **rights})
    return record, data


def operate(operation, spec, **kwargs):
    return mia_core.dispatch(operation, {"project_id": PROJECT, "revision": studio.sha(spec), **kwargs})


def resource(record):
    return {"project_id": PROJECT, "asset_id": record["id"], "expected": record["sha256"]}


def place(spec, record, **kwargs):
    return operate("audio_clip_add", spec, new_track="Recorded lane", asset=record["id"],
                   sha256=record["sha256"], source_rate=record["sample_rate"], **kwargs)


def test_recorded_audio_pipeline(project):
    record, original = recording()
    assert paths.resolve(record["original"], PROJECT).read_bytes() == original
    assert recording()[0] == record
    assert len(mia_core.dispatch("audio_list", {"project_id": PROJECT})) == 1
    args = resource(record)
    waves = mia_core.dispatch("audio_waveform", {**args, "buckets": 12})
    assert len(waves["channels"]) == 2 and waves["channels"][0] != waves["channels"][1]
    measured = mia_core.dispatch("audio_measure", args)
    assert measured["centroid"] > 200 and len(measured["spectrogram_db"]) == 24
    recipe = {"start": 2000, "end": 50_000, "steps": [
        {"op": "reverse"}, {"op": "gain", "db": -3},
        {"op": "fade-in", "frames": 500}, {"op": "resample", "rate": 24_000},
        {"op": "repeat", "count": 2, "crossfade_frames": 300},
    ]}
    sample = mia_core.dispatch("audio_transform", {**args, "recipe": recipe, "name": "Loop"})
    preview = mia_core.dispatch("audio_transform", {**args, "recipe": recipe})
    assert sample["sha256"] == preview["sha256"]
    assert sample["frames"] == 47_700 and sample["channels"] == 2
    result = place(project, sample, source_start=0, source_end=sample["frames"], start=2, repeats=2)
    clip = result["changed"]
    p = studio.load(PROJECT)
    assert studio.compile_project(p)["tracks"] == 0
    dry = studio.raw_track(p, p.tracks[0], 10)
    when, count = p.tracks[0].clips[0].placement(p.tempo, p.sample_rate)
    assert not np.any(dry[:, :when]) and not np.any(dry[:, when+count:])
    assert np.max(np.abs(dry[:, when:when+count])) > .1
    assert not np.array_equal(*dry)
    manifest = studio.render_project(p)
    assert manifest["monitor_layout"]["tracks"][0]["kind"] == "audio"
    assert manifest["source_checksums"][record["original"]] == record["original_sha256"]
    assert studio.check_render(p) == manifest
    assert studio.analyze(p)["passed"]
    assert not studio.audit(p)["release_approved"]
    assert studio.reproduce(p)["all_sample_identical"]
    stale = project.read_bytes()
    with pytest.raises(ValueError, match="different checksum"):
        operate("audio_clip_edit", project, clip_id=clip["id"], changes={"sha256": "0"*64})
    assert project.read_bytes() == stale
    operate("composition_undo", project)
    assert not execution(studio.load_source(PROJECT)).tracks
    operate("composition_redo", project)
    np.testing.assert_array_equal(studio.raw_track(studio.load(PROJECT), p.tracks[0], 10), dry)
    instrument = operate("audio_instrument_create", project, asset_id=sample["id"], expected=sample["sha256"],
                         sample_pitch={"mode": "native"})["changed"]
    sampler = paths.registry(studio.load_source(PROJECT))[instrument["assets"][0]]
    assert sampler["source_sha256"] == sample["sha256"]
    assert paths.resolve(instrument["path"], PROJECT).read_text().strip() == "<region> pitch_keytrack=0 sample=sound.wav"


def test_audio_collisions_and_rights(project):
    record, _ = recording(format="FLAC", modify=False)
    assert mia_core.dispatch("audio_transform", {**resource(record), "recipe": {"start": 0, "end": 20}})["frames"] == 20
    with pytest.raises(ValueError, match="allow modify"):
        mia_core.dispatch("audio_transform", {**resource(record), "name": "Blocked", "recipe": {"start": 0, "end": 20}})
    result = place(project, record, source_start=10, source_end=48_000, start=1)
    data = result["changed"]
    old = studio.load(PROJECT)
    old_pcm = studio.raw_track(old, old.tracks[0], 10)
    operate("audio_clip_split", project, clip_id=data["id"], source_frame=20_000)
    split = studio.load(PROJECT)
    np.testing.assert_array_equal(old_pcm, studio.raw_track(split, split.tracks[0], 10))
    raw = project.read_bytes()
    with pytest.raises(ValueError, match="exceeds the arrangement"):
        operate("audio_clip_edit", project, clip_id=data["id"], changes={"start": 1000})
    assert project.read_bytes() == raw
    paths.resolve(record["original"], PROJECT).write_bytes(b"edited")
    with pytest.raises(ValueError, match="Original recording"):
        studio.validate(split)


def test_fractional_audio_timing_and_repeat(project):
    from tools.audio_tracks import beat_frame

    signal = np.zeros((481, 2), dtype=np.float32)
    signal[20, 0] = .5
    signal[37, 1] = -.25
    stream = io.BytesIO()
    sf.write(stream, signal, 48_000, format="WAV", subtype="PCM_24")
    data = stream.getvalue()
    record = audio_assets.import_recording(PROJECT, "impulse.wav", io.BytesIO(data), len(data), RIGHTS)
    placement = 1.375
    place(project, record, source_start=0, source_end=len(signal), start=placement, repeats=3)
    p = studio.load(PROJECT)
    assert beat_frame(.5, 96, 48_000) == 15_000
    assert beat_frame(8.5 / 48_000, 60, 48_000) == 9
    when = round(placement * 60 * p.sample_rate / p.tempo)
    dry = studio.raw_track(p, p.tracks[0], p.beats * 60 / p.tempo + p.tail_seconds)
    np.testing.assert_array_equal(np.flatnonzero(dry[0]), when + 20 + len(signal) * np.arange(3))
    np.testing.assert_array_equal(np.flatnonzero(dry[1]), when + 37 + len(signal) * np.arange(3))
    assert np.all(dry[1, when + 37 + len(signal) * np.arange(3)] == -.25)
    index = paths.resolve("project:Assets/Audio/registry.json", p)
    saved = json.loads(index.read_text())
    saved[0]["rights"]["modify"] = False
    index.write_text(json.dumps(saved))
    with pytest.raises(ValueError, match="immutable identity"):
        studio.validate(p)


def test_native_recording_instrument_and_scope(project):
    import ctypes.util
    from tools import sfizz

    if not list((sfizz.STUDIO / ".local/sfizz-build").rglob("libsfizz.so")) and not ctypes.util.find_library("sfizz"):
        pytest.skip("Recorded sample Instrument execution requires native sfizz")
    record, _ = recording()
    instrument = operate("audio_instrument_create", project, asset_id=record["id"], expected=record["sha256"],
                         sample_pitch={"mode": "native"})["changed"]
    track_id = operate("instrument_track_create", project, instrument_id=instrument["id"],
                       changes={"name": "Recorded sampler"})["changed"]["id"]
    pattern = operate("pattern_create", project, name="Sampler Pattern", duration=2)["changed"]
    edited = operate("event_add", project, pattern_id=pattern["id"], pattern_revision=1,
                     event={"kind":"trigger","key":60,"velocity":100,"beat":0,"duration":1})["changed"]
    operate("clip_place", project, pattern=pattern["id"], pattern_revision=edited["revision"], track=track_id,
            start=1.5, duration=2)
    before = studio.load(PROJECT)
    dry = studio.raw_track(before, before.tracks[0], 10)
    assert np.max(np.abs(dry)) > .01
    assert not np.array_equal(*dry)
    sample = mia_core.dispatch("audio_transform", {**resource(record), "name": "Reverse", "recipe": {
        "start": 0, "end": 48_000, "steps": [{"op": "reverse"}]}})
    replaced = operate("audio_instrument_replace", project, instrument_id=instrument["id"], track_id=track_id,
                       scope="track", asset_id=sample["id"], expected=sample["sha256"])["changed"]
    assert replaced["instrument"]["id"] != instrument["id"]
    after = studio.load(PROJECT)
    assert not np.array_equal(studio.raw_track(after, after.tracks[0], 10), dry)
    operate("composition_undo", project)
    restored = studio.load(PROJECT)
    np.testing.assert_array_equal(studio.raw_track(restored, restored.tracks[0], 10), dry)
    operate("composition_redo", project)
    redone = studio.load(PROJECT)
    np.testing.assert_array_equal(studio.raw_track(redone, redone.tracks[0], 10),
                                  studio.raw_track(after, after.tracks[0], 10))


def test_mp3_original_bytes_are_preserved(project, tmp_path):
    record, _ = recording()
    path = tmp_path / "engineering.mp3"
    studio.ff(["-i", paths.resolve(record["original"], PROJECT), "-c:a", "libmp3lame", path])
    data = path.read_bytes()
    imported = audio_assets.import_recording(PROJECT, path.name, io.BytesIO(data), len(data), RIGHTS)
    assert imported["format"] == "MP3"
    assert imported["channels"] == 2 and imported["sample_rate"] == 48_000
    assert paths.resolve(imported["original"], PROJECT).read_bytes() == data


def test_rejects_truncated_import_without_registration(project):
    raw = io.BytesIO()
    sf.write(raw, np.zeros(480, dtype=np.float32), 48_000, format="WAV")
    damaged = raw.getvalue()[:-16]
    with pytest.raises(ValueError, match="truncated"):
        audio_assets.import_recording(PROJECT, "truncated.wav", io.BytesIO(damaged), len(damaged), RIGHTS)
    assert not mia_core.dispatch("audio_list", {"project_id": PROJECT})


def test_mixed_audio_instrument_and_voice_render(project):
    from tools import vocal
    from tools.composition import migrate_projection

    if not vocal.capabilities()[0]["available"]:
        pytest.skip("Mixed recording and speech render requires eSpeak NG")
    baseline = Path(__file__).parent / "fixtures/procedural-reference/Composition/project.json"
    legacy = studio.read_project(baseline.read_bytes()).model_copy(update={"id": PROJECT})
    mixed = migrate_projection(legacy, studio.sha(baseline)).model_dump()
    onset = 2.25
    mixed.update(voices=[{"id": "test-voice", "name": "Fixture speaker", "profile": "bright"}], vocal_tracks=[{
        "id": "test-phrase", "name": "Test speech", "voice": "test-voice", "bus": "classical",
        "gain_db": -6, "pan": 0, "phrases": [
            {"id": "qa", "start": onset, "duration": 3, "language": "en", "text": "Test."}
        ],
    }])
    project.write_text(json.dumps(mixed))
    record, _ = recording()
    clip = place(project, record, source_start=0, source_end=48_000, start=onset)["changed"]
    p = studio.load(PROJECT)
    outcome = studio.render_project(p)
    start_frame = int(onset * 60 / p.tempo * p.sample_rate)
    voice = outcome["vocals"]["test-phrase"][0]
    assert voice["start_sample"] == start_frame
    audio_stem, rate = sf.read(paths.audio_path(p, clip["track"] + ".wav"), always_2d=True)
    voice_stem, voice_rate = sf.read(paths.audio_path(p, "test-phrase.wav"), always_2d=True)
    assert rate == voice_rate == 48_000 and audio_stem.shape == voice_stem.shape
    assert np.count_nonzero(audio_stem[:start_frame]) == np.count_nonzero(voice_stem[:start_frame]) == 0
    assert np.count_nonzero(audio_stem[start_frame]) > 0
    assert np.max(np.abs(voice_stem[start_frame:])) > .01
    assert studio.compile_project(p)["tracks"] == len(legacy.tracks)
    assert studio.analyze(p)["passed"]
