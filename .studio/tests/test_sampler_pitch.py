# SPDX-License-Identifier: GPL-3.0-or-later
"""Verify the generated mapping through actual sfizz playback when available."""
import ctypes.util

import numpy as np
import pytest
from pydantic import TypeAdapter, ValidationError

from tools import mia_core, mia_sound, paths, sfizz, studio
from tools.model import Note, SamplePitch


@pytest.mark.parametrize("invalid", [
    {"mode": "chromatic", "root_key": -1},
    {"mode": "chromatic", "root_key": 128},
    {"mode": "chromatic", "root_key": 45.5},
    {"mode": "chromatic", "root_key": "45"},
    {"mode": "chromatic", "root_key": True},
    {"mode": "chromatic"},
    {"mode": "chromatic", "root_key": 45, "tune_cents": 101},
    {"mode": "chromatic", "root_key": 45, "tune_cents": float("nan")},
    {"mode": "native", "root_key": 45},
    {"mode": "native", "tune_cents": 1},
])
def test_invalid_sample_pitch(invalid):
    with pytest.raises(ValidationError):
        TypeAdapter(SamplePitch).validate_python(invalid)


@pytest.fixture
def draft(tmp_path, monkeypatch):
    # Keep the tested shared definitions in place and isolate all writable state.
    root = paths.ROOT
    (tmp_path / "Shared").symlink_to(root / "Shared", target_is_directory=True)
    (tmp_path / "Projects").mkdir()
    monkeypatch.setattr(paths, "ROOT", tmp_path)
    return mia_core.dispatch("create", {"id": "PITCH-TEST", "title": "Sampler", "kind": "sound-design"})


def register(draft, source, mapping, monkeypatch):
    source_snapshot = source.model_dump()
    note = {"beat": 0, "duration": 1.5, "pitch": 45, "velocity": 80}
    monkeypatch.setattr(mia_sound, "get_sound", lambda _: source)
    project_id = draft["project"]
    revision = studio.sha(paths.locate(project_id))
    kwargs = {"sample_pitch": mapping} if mapping is not None else {}
    result = mia_core.add_sound(project_id, revision, source.id, [note], **kwargs)
    instrument = result["project"]["instruments"][0]
    sfz = paths.resolve(instrument["path"], project_id)
    assert source.model_dump() == source_snapshot
    return instrument, sfz


@pytest.mark.parametrize(("mapping", "opcode"), [
    (None, "pitch_keycenter=60"),
    ({"mode": "native"}, "pitch_keytrack=0"),
    ({"mode": "chromatic", "root_key": 45, "tune_cents": 25}, "pitch_keycenter=45 pitch_keytrack=100 tune=25"),
])
def test_core_persists_mapping_and_checks_sfz(draft, mapping, opcode, monkeypatch):
    original = mia_sound.get_sound("sub-current")
    instrument, sfz = register(draft, original, mapping, monkeypatch)
    assert instrument["sample_pitch"] == mapping
    assert opcode in sfz.read_text()
    if mapping is not None:
        sfz.write_text("<region> sample=sound.wav pitch_keycenter=60\n")
        with pytest.raises(ValueError, match="does not match"):
            studio.validate(studio.load(draft["project"]))


@pytest.fixture
def native_sfizz():
    if not list((sfizz.STUDIO / ".local/sfizz-build").rglob("libsfizz.so")) and not ctypes.util.find_library("sfizz"):
        pytest.skip("Native integration requires the sfizz C library")


def rendered_note(sfz, key):
    note = Note(beat=0, duration=1.5, pitch=key, velocity=80)
    return sfizz.render(sfz, [note], tempo=60, sr=48000, duration=2)[0]


def estimate_pitch(signal):
    # Find the strongest peak for this known sine fixture only, with a Hann
    # window and parabolic interpolation over log magnitudes.
    segment = signal[9600:48000]
    spectrum = np.log(np.maximum(np.abs(np.fft.rfft(segment * np.hanning(len(segment)))), 1e-12))
    index = np.argmax(spectrum[1:-1]) + 1
    left, middle, right = spectrum[index-1:index+2]
    offset = .5*(left-right)/(left-2*middle+right)
    return (index + offset)*48000/len(segment)


@pytest.mark.parametrize(("mapping", "expected"), [
    ({"mode": "chromatic", "root_key": 45, "tune_cents": 0}, (110.0, 220.0)),
    ({"mode": "chromatic", "root_key": 45, "tune_cents": 25}, (111.59974, 223.19948)),
])
def test_real_sampler_tracks_chromatic_notes(draft, native_sfizz, mapping, expected, monkeypatch):
    source = mia_sound.get_sound("sub-current")
    source = source.model_copy(update={"parameters": {**source.parameters, "frequency": 110}})
    _, sfz = register(draft, source, mapping, monkeypatch)
    measured = tuple(estimate_pitch(rendered_note(sfz, key)) for key in (45, 57))
    print(f"Chromatic {mapping['tune_cents']} cents: {measured[0]:.4f}, {measured[1]:.4f} Hz")
    assert measured == pytest.approx(expected, abs=.2)


def test_unpitched_native_speed_pcm_is_note_invariant(draft, native_sfizz, monkeypatch):
    source = mia_sound.get_sound("air-curtain")
    instrument, sfz = register(draft, source, {"mode": "native"}, monkeypatch)
    low, high = (rendered_note(sfz, key) for key in (45, 81))
    assert instrument["sample_pitch"] == {"mode": "native"}
    assert mia_sound.preview(source)["profile"]["fundamental_hz"] is None
    assert np.max(np.abs(low)) > .001
    difference = float(np.max(np.abs(low-high)))
    print(f"Native-speed noise: maximum PCM difference {difference:g}")
    np.testing.assert_allclose(low, high, atol=1e-7, rtol=0)


def test_offline_sfizz_preserves_relative_includes(tmp_path, native_sfizz):
    import soundfile as sf

    rate = 48000
    samples = np.arange(3 * rate)
    audio = (0.2 * np.sin(2 * np.pi * 110 * samples / rate)).astype("float32")
    source = tmp_path / "tone.wav"
    sf.write(source, audio, rate, subtype="FLOAT")
    definition = tmp_path / "regions.sfz"
    definition.write_text("<control> hint_ram_based=0\n<region> sample=tone.wav pitch_keycenter=45\n")
    instrument = tmp_path / "instrument.sfz"
    score = '#include "regions.sfz"\n'
    instrument.write_text(score)

    played = rendered_note(instrument, 57)
    assert estimate_pitch(played) == pytest.approx(220, abs=0.2)
    assert np.max(np.abs(played[45000:48000])) > 0.01
    assert instrument.read_text() == score
    assert definition.read_text().startswith("<control> hint_ram_based=0")
