# SPDX-License-Identifier: GPL-3.0-or-later
"""Musical Time through execution: vocal tempo slices, Audio Clip anchors, automation and Performance timing."""
import io
import json
import shutil
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
import soundfile as sf

from tools import paths, singing, studio, vocal
from tools.musical_time import MusicalTime
from tools.timemap import TimeMap, frame_beats


def mapped(tempo, header=None):
    time = MusicalTime.model_validate({"tempo": tempo, "meter": [{"id": "m", "beat": 0, "numerator": 4, "denominator": 4}]})
    return TimeMap.of(SimpleNamespace(tempo=header or float(time.tempo[0].quarter_bpm), meter="4/4", time=time,
                                      sample_rate=48000))


MAP = mapped([{"id": "a", "beat": 0, "bpm": 120}, {"id": "b", "beat": 16, "bpm": 120, "transition": "linear"},
              {"id": "c", "beat": 24, "bpm": 80}])


def phrase(start):
    melody = {"syllables": [{"id": "a", "text": "la", "ipa": ["l", "a"]}],
              "notes": [{"id": "n1", "syllable": "a", "beat": 0, "duration": 2, "pitch": 60}]}
    return vocal.Phrase(id="p", text="la", start=start, duration=4, language="de", delivery="sung", melody=melody)


def test_sung_requests_bind_to_the_phrase_local_tempo():
    renderer = singing.DiffSingerRenderer()
    voice = SimpleNamespace(profile="chiaki-v1-6")
    constant = renderer.settings(voice, phrase(4), tempo=120.0)
    in_constant_region = renderer.settings(voice, phrase(4), tempo=MAP)
    assert in_constant_region == constant              # D5: an unchanged local tempo keeps takes valid
    in_ramp = renderer.settings(voice, phrase(18), tempo=MAP)
    assert in_ramp["tempos"][0][0] == 0 and len(in_ramp["tempos"]) > 1
    assert in_ramp["tempo"] == in_ramp["tempos"][0][1] and 80 < in_ramp["tempos"][-1][1] < in_ramp["tempo"] < 120
    later = renderer.settings(voice, phrase(26), tempo=MAP)
    assert "tempos" not in later and later["tempo"] == 80.0
    score = singing.project_ustx(in_ramp["melody"], in_ramp["tempo"], None, in_ramp["tempos"])
    assert score.count("bpm:") == len(in_ramp["tempos"]) + 1
    assert singing.project_ustx(constant["melody"], 120.0) == singing.project_ustx(constant["melody"], 120.0, None, None)


def test_automation_evaluates_positions_through_the_map():
    beats = frame_beats(48000 * 12, 48000, MAP)
    for frame in (0, 48000 * 8, 48000 * 9 + 7, 48000 * 11):
        assert beats[frame] == pytest.approx(MAP.beats(frame / 48000), abs=1e-9)
    assert np.all(np.diff(beats) > 0)
    from tools import studio as s
    x = np.ones((2, 48000 * 12), dtype=np.float32)
    shaped = s.apply_gain_curve(x, [(0, 0.0), (20, -20.0)], MAP, 48000)
    frame = round(MAP.seconds(10) * 48000)
    assert 20 * np.log10(shaped[0, frame]) == pytest.approx(-10, abs=1e-3)


@pytest.fixture
def audio_project(tmp_path, monkeypatch):
    from tools import audio_assets
    draft = tmp_path / "Projects/AUDIO-TIME"
    shutil.copytree(Path(__file__).parent / "fixtures/procedural-reference", draft)
    spec = draft / "Composition/project.json"
    value = json.loads(spec.read_text())
    value.update(id="AUDIO-TIME", schema_version=2, tracks=[], instruments=[], patterns=[], clips=[])
    spec.write_text(json.dumps(value))
    (tmp_path / ".studio").symlink_to(studio.STUDIO, target_is_directory=True)
    for module in (paths, studio):
        monkeypatch.setattr(paths, "WORKSPACE", tmp_path)
        monkeypatch.setattr(module, "STUDIO", tmp_path / ".studio")
        monkeypatch.setattr(paths, "CACHE", (tmp_path / ".studio") / ".cache")
    signal = np.zeros((480, 2), dtype=np.float32)
    signal[0] = .5
    stream = io.BytesIO()
    sf.write(stream, signal, 48_000, format="WAV", subtype="PCM_24")
    data = stream.getvalue()
    rights = {"creator": "Mia engineering fixture", "source": "Impulse", "acquired": "2026-01-01", "method": "original",
              "evidence": "Analytic fixture", "license": "CC0-1.0", "recording_rights": "Original", "composition_rights": "Original",
              "use": True, "modify": True, "commercial": True, "redistribute": True}
    record = audio_assets.import_recording("AUDIO-TIME", "impulse.wav", io.BytesIO(data), len(data), rights)
    return spec, record


def operate(operation, spec, **kwargs):
    from tools import mia_core
    return mia_core.dispatch(operation, {"project_id": "AUDIO-TIME", "revision": studio.sha(spec), **kwargs})


def test_audio_clip_anchors_under_a_tempo_change(audio_project):
    spec, record = audio_project
    common = dict(asset=record["id"], sha256=record["sha256"], source_rate=48000, source_start=0, source_end=480)
    beat = operate("audio_clip_add", spec, new_track="Beat", start=8, **common)
    timed = operate("audio_clip_add", spec, new_track="Time", anchor="time", start_seconds=4.0, **common)
    p = studio.load("AUDIO-TIME")
    before = {t.name: np.flatnonzero(studio.raw_track(p, t, 12.0)[0]) for t in p.tracks}
    assert list(before["Beat"]) == [4 * 48000] and list(before["Time"]) == [4 * 48000]
    operate("tempo_point_set", spec, beat=2, bpm=60)
    p = studio.load("AUDIO-TIME")
    after = {t.name: np.flatnonzero(studio.raw_track(p, t, 12.0)[0]) for t in p.tracks}
    assert list(after["Time"]) == [4 * 48000]                              # elapsed-time anchor holds
    assert list(after["Beat"]) == [round((1 + 6) * 48000)]                  # 2 beats at 120, then 6 at 60
    reanchored = operate("audio_clip_edit", spec, clip_id=timed["changed"]["id"], changes={"anchor": "beat"})
    # 4 s is 2 beats at 120 and 3 at 60: converting the anchor keeps where it sounds
    assert reanchored["changed"]["start"] == pytest.approx(5.0) and "start_seconds" not in reanchored["changed"]
