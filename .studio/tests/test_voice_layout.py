# SPDX-License-Identifier: GPL-3.0-or-later
"""The Voice desk centred on the take's waveform (issue 153, piece P10 of program 142).

The dock's Voice lays out capture and input, the waveform with the microphone's state, and the take with its edits in
three columns whose sides fold. The running layout, recording, draft protection, folding by keyboard, reopening and
placement are checked by tests/browser/verify-voice-layout.cjs."""
import re

from tools import studio

UI = studio.STUDIO / "mia-ui"
BROWSER = studio.STUDIO / "tests" / "browser"


def test_the_desk_is_three_columns_whose_sides_fold():
    style = (UI / "style.css").read_text()
    assert 'grid-template-areas:"capture centre takes"' in style
    assert "--voice-capture:minmax(220px,1fr); --voice-takes:minmax(260px,1fr)" in style
    assert "grid-template-columns:var(--voice-capture) minmax(0,2fr) var(--voice-takes)" in style
    assert ".voice-desk[data-hidden-sides~=capture] { --voice-capture:auto }" in style
    assert ".voice-desk[data-hidden-sides~=takes] { --voice-takes:auto }" in style


def test_the_centre_names_every_microphone_state():
    dock = (UI / "creative-dock.js").read_text()
    states = re.search(r"const STATE_GLYPH = \{([^}]*)\}", dock).group(1)
    named = re.findall(r"'?([a-z-]+)'?:", states)
    assert named == ["idle", "requesting", "count-in", "recording", "saving", "ready", "other", "unplaced", "placed"]
    assert "never played back" in dock
    assert 'data-dock="voice-stop" data-shortcut="tool.record"' in dock


def test_the_side_folds_are_a_browser_preference_and_never_the_score():
    dock = (UI / "creative-dock.js").read_text()
    assert "remember('voice-sides', [...voiceSides])" in dock
    assert "aria-expanded=" in dock and "aria-controls=" in dock


def test_the_recorder_reports_its_level_to_its_host():
    recorder = (UI / "take-recorder.js").read_text()
    assert "onLevel = () => {}" in recorder and "onLevel({peak: shown, seconds: elapsed})" in recorder


def test_the_check_exists_and_the_desk_is_documented():
    assert (BROWSER / "verify-voice-layout.cjs").is_file()
    catalog = (UI / "docs-catalog.js").read_text()
    assert "'dock.voice-take'" in catalog and "[data-voice-wave]" in catalog


def test_the_voice_plays_its_take_and_leaves_the_song_to_the_bottom_bar():
    overdub = (UI / "overdub.js").read_text()
    dock = (UI / "creative-dock.js").read_text()
    assert "${voice ? '' : `<button type=\"button\" data-overdub=\"practice\"" in overdub
    assert "if (action === 'practice' && !voice) void practice();" in overdub
    assert '<button type="button" data-dock="mic-listen">${icon(\'play\')}<span class="label-text">Play</span></button>' in dock
