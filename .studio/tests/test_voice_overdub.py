# SPDX-License-Identifier: GPL-3.0-or-later
"""Synchronized voice overdubbing (#67).

Recording the voice against the song is a browser module over existing Core operations: it adds no operation, schema,
route or registry. These checks pin its boundaries: the served modules, the one clock the song, click and microphone
share, the input that is never monitored, the bounded passes, and the existing routes the take continues on. The
frame-to-timeline mapping is checked by tests/browser/verify-overdub-model.mjs and the signal alignment, loop passes
and routes in the browser by tests/browser/verify-voice-overdub.cjs.
"""
import re

from tools import mia_http, studio

UI = studio.STUDIO / "mia-ui"


def code(name):
    """The module without its line comments."""
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def test_the_voice_modules_are_served():
    for name in ("capture-placement.js", "mic-capture.js", "mic-worklet.js", "overdub.js", "overdub-model.js"):
        assert mia_http.STATIC[f"/{name}"] == name
        assert (UI / name).is_file()


def test_the_microphone_records_in_the_songs_clock_and_is_never_heard():
    capture = code("mic-capture.js")
    # The caller's context (the song's) is used, else the page's one clock (#88); the capture never closes a context.
    assert "context = shared || pageContext()" in capture
    assert "AudioContext(" not in capture and ".close(" not in capture
    worklet = code("mic-worklet.js")
    # The capture node has no output: the input never reaches the speakers.
    assert "numberOfOutputs: 0" in capture and "destination" not in capture
    assert "currentFrame" in worklet and "drift" in worklet and "missing" in worklet
    # The microphone is opened by mic-capture only, never by the play-along player.
    assert "getUserMedia" not in code("overdub.js") and "getUserMedia" in capture


def test_the_overdub_player_adds_no_operation_or_request():
    overdub = code("overdub.js")
    assert set(re.findall(r"op\('([a-z_]+)'", overdub)) == {"playback_timing"}
    assert len(re.findall(r"\bfetch\(", overdub)) == 1
    assert not re.search(r"composition_apply|analysis_run|audio_import|sendBeacon|WebSocket", overdub)
    # One clock: the voice strip plays the song in the clock the dock gives it, and records in that same context.
    assert "startCapture({" in overdub and "context: player.ctx" in overdub
    assert "new AudioContext" not in overdub


def test_voice_takes_are_bounded_and_continue_on_existing_routes():
    model = (UI / "overdub-model.js").read_text()
    assert "export function voicePasses" in model and "export function voiceCompensation" in model
    assert "passes: 8" in model and "offset: 500" in model
    assert "TAKE_LIMIT_SECONDS" in code("overdub.js")
    dock = code("creative-dock.js")
    # Add to Arrangement uses the existing Recording keep, recipe and composition operations, with Undo.
    assert set(re.findall(r"op\('([a-z_]+)'", dock)) <= {"composition_apply", "audio_transform", "composition_inspect", "composition_undo"}
    assert "input: 'microphone'" in dock and "audioClock: voiceClock" in dock
    # Sample Lab, Audio to Melody and Create Instrument are the existing workflows opened with the pass selected.
    lab = code("sample-lab.js")
    assert "function applyIntent()" in lab and "playOnKeyboard" in lab
    melody = code("melody-notes.js")
    assert "time_convert" in melody and "placement" in melody
    # No second registry: the capture position is page-local and moves with the take to its kept Recording.
    placement = code("capture-placement.js")
    assert not re.search(r"fetch\(|localStorage|op\(", placement)
