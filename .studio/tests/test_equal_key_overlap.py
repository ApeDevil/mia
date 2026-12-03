# SPDX-License-Identifier: GPL-3.0-or-later
"""Characterize the v1-to-v2 refusal of overlapping equal-key notes on one track.

These original synthetic fixtures reproduce the MP-001 migration limitation
without private material. They document current behavior and must not be
read as a request to relax validation.
"""
import ctypes.util

import numpy as np
import pytest
import soundfile as sf

from tools import paths, sfizz, studio
from tools.composition import migrate_projection
from tools.model import Note, Track
from test_composition import fixture_workspace  # noqa: F401  shared pytest fixture


def note(beat, duration, pitch=60):
    return Note(beat=beat, duration=duration, pitch=pitch, velocity=90)


def legacy_with(notes):
    old = studio.load("MIA-FIXTURE")
    tracks = list(old.tracks)
    index = next(i for i, t in enumerate(tracks) if isinstance(t, Track))
    tracks[index] = tracks[index].model_copy(update={"notes": notes})
    return old.model_copy(update={"tracks": tracks})


@pytest.mark.parametrize("notes", [
    [note(0, 4), note(2, 4)],          # staggered: A[0,4) B[2,6)
    [note(0, 6), note(2, 1)],          # contained: A[0,6) B[2,3)
    [note(0, 2), note(0, 5)],          # same onset, different gates
])
def test_overlapping_equal_key_notes_block_migration(fixture_workspace, notes):
    legacy = legacy_with(notes)
    with pytest.raises(ValueError, match="Overlapping equal-key events"):
        migrate_projection(legacy, studio.sha(paths.locate(legacy.id)))


def test_repeated_articulation_and_other_keys_migrate(fixture_workspace):
    # One voice re-striking a key (abutting gates) and true polyphony on
    # different keys are unambiguous and remain migratable.
    legacy = legacy_with([note(0, 2), note(0, 4, 64), note(1, 3, 67), note(2, 2)])
    migrated = migrate_projection(legacy, studio.sha(paths.locate(legacy.id)))
    assert sum(len(p.events) for p in migrated.patterns) >= 4


@pytest.fixture
def sine_sfz(tmp_path):
    if not list((sfizz.STUDIO / ".local/sfizz-build").rglob("libsfizz.so")) and not ctypes.util.find_library("sfizz"):
        pytest.skip("Native characterization requires the sfizz C library")
    rate = 48000
    tone = .3*np.sin(2*np.pi*261.63*np.arange(2*rate)/rate)
    sf.write(tmp_path/"sine.wav", tone.astype(np.float32), rate)
    (tmp_path/"sine.sfz").write_text(
        f"<region> sample=sine.wav pitch_keycenter=60 loop_mode=loop_continuous "
        f"loop_start=0 loop_end={2*rate-1} ampeg_attack=0.001 ampeg_release=0.01\n")
    return tmp_path/"sine.sfz"


def level(pcm, start, end, rate=48000):
    return float(np.sqrt(np.mean(pcm[:, int(start*rate):int(end*rate)]**2)))


def test_key_only_note_off_releases_every_voice_on_that_key(sine_sfz):
    """Execution identifies a note-off only by key, so the first gate ends all voices."""
    alone = sfizz.render(sine_sfz, [note(2, 4)], tempo=60, sr=48000, duration=7)
    both = sfizz.render(sine_sfz, [note(0, 4), note(2, 4)], tempo=60, sr=48000, duration=7)
    assert level(alone, 4.2, 5.8) > .01        # authored B sustains through beat 6
    assert level(both, 4.2, 5.8) < 1e-4        # A's note-off at beat 4 also ended B
    contained = sfizz.render(sine_sfz, [note(0, 6), note(2, 1)], tempo=60, sr=48000, duration=7)
    assert level(contained, 3.2, 5.8) < 1e-4   # the long note is cut by the inner gate
