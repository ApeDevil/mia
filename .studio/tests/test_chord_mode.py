# SPDX-License-Identifier: GPL-3.0-or-later
"""LYNXtone chords stay a playing choice of the Studio keyboard (behaviour: tests/browser/verify-chord-mode.cjs)."""
from tools import studio

UI = studio.STUDIO / "mia-ui"


def test_keys_play_single_notes_by_default():
    assert "leftChords: false, rightChords: false" in (UI / "keyboard-model.js").read_text()


def test_the_bass_input_never_plays_chords():
    settings = (UI / "bass-loop-model.js").read_text()
    shared, forced = settings.index("...shared"), settings.index("leftChords: false, rightChords: false")
    assert shared < forced


def test_the_chord_switches_are_explained_in_docs_mode():
    catalog = (UI / "docs-catalog.js").read_text()
    assert "'keyboard.chords': {title: 'Chords'" in catalog and "['.kb-chords', 'keyboard.chords']" in catalog
