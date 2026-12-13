# SPDX-License-Identifier: GPL-3.0-or-later
"""Exercise a complete technical composition without accessing private projects."""
import shutil
from pathlib import Path

import mido
import numpy as np
import pytest
import soundfile as sf

from tools import paths, studio


FIXTURE = Path(__file__).parent / "fixtures/procedural-reference"


def midi_onsets(file):
    ticks = 0
    events = []
    for message in mido.MidiFile(file).tracks[1]:
        ticks += message.time
        if message.type == "note_on" and message.velocity:
            events.append((ticks, message.note))
    return events


def test_procedural_reference_pipeline(tmp_path, monkeypatch):
    temp_studio = tmp_path / ".studio"
    temp_studio.mkdir()
    shutil.copy2(paths.STUDIO / "uv.lock", temp_studio)
    shutil.copytree(paths.STUDIO / "tools", temp_studio / "tools", ignore=shutil.ignore_patterns("__pycache__"))
    shutil.copytree(FIXTURE, tmp_path / "Projects/MIA-FIXTURE")
    for module in (paths, studio):
        monkeypatch.setattr(paths, "WORKSPACE", tmp_path)
        monkeypatch.setattr(module, "STUDIO", temp_studio)
        monkeypatch.setattr(paths, "CACHE", (temp_studio) / ".cache")
    monkeypatch.setattr(paths, "RUN", None)
    # Use the FFmpeg binary supplied by the locked dependency on every host.
    from legacy_equivalence import _locked_ffmpeg as get_ffmpeg_exe
    monkeypatch.setattr(studio, "ffmpeg", get_ffmpeg_exe)

    project = studio.load("MIA-FIXTURE")
    assert all(instrument.engine == "faust" and not instrument.assets for instrument in project.instruments)
    first = studio.render_project(project)
    assert first["duration"] == 11.0
    assert studio.check_render(project)["outputs"] == first["outputs"]
    assert midi_onsets(paths.midi_dir(project) / "tone.mid") == [(1920,57),(4800,64),(7680,69),(11520,60),(14400,67)]
    assert midi_onsets(paths.midi_dir(project) / "pulse.mid") == [(960,60),(3840,48),(6720,67),(10560,72),(13440,53)]

    def pcm(name):
        audio, rate = sf.read(paths.audio_path(project, name), always_2d=True)
        assert rate == 48000 and audio.shape == (528000,2)
        assert np.isfinite(audio).all() and .001 < np.max(np.abs(audio)) < 1
        return audio

    tone = pcm("tone.wav")[:,0]
    pulse = pcm("pulse.wav")[:,0]
    master = pcm("master.wav")
    for audio,onset in [(tone,1.0),(pulse,.5),(pulse,2.0),(pulse,3.5),(pulse,5.5),(pulse,7.0)]:
        start = round(onset * 48000)
        assert np.max(np.abs(audio[start-2400:start-512])) < 1e-5
        assert np.max(np.abs(audio[start+512:start+2400])) > 1e-3
    for note,onset in [(57,1.0),(64,2.5),(69,4.0),(60,6.0),(67,7.5)]:
        window = tone[round((onset+.04)*48000):round((onset+.24)*48000)]
        peak = np.argmax(np.abs(np.fft.rfft(window*np.hanning(len(window)), n=48000)))
        assert peak == pytest.approx(440*2**((note-69)/12), abs=2)

    assert float(np.sqrt(np.mean(master[-48000:]**2))) < 10**(-65/20)
    loudness = studio.loudness(paths.audio_path(project, "master.wav"))
    assert float(loudness["input_tp"]) <= project.mastering.max_true_peak + .1
    assert float(loudness["input_i"]) == pytest.approx(project.mastering.target_lufs, abs=1)
    for track, previous in zip(project.tracks, (tone,pulse)):
        np.testing.assert_allclose(studio.processed_track(project,track,11)[0],previous,atol=1e-7,rtol=0)
    noise_track = project.tracks[1]
    fixed_keys = [note.model_copy(update={"pitch": 60}) for note in noise_track.notes]
    rerendered = studio.processed_track(project, noise_track.model_copy(update={"notes": fixed_keys}), 11)[0]
    np.testing.assert_allclose(rerendered, pulse, atol=1e-7, rtol=0)
    print(f"Fixture: 11.00 seconds, 48 kHz stereo, {loudness['input_i']} LUFS, {loudness['input_tp']} dBTP")
