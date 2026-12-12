# SPDX-License-Identifier: GPL-3.0-or-later
"""Synchronized keyboard overdubbing and loop practice (#66).

Playing along is a browser module over existing Core operations: it adds no operation, schema or route. These checks
pin its boundaries (served modules, the only requests it makes, the one clock it shares with the Keyboard, no write)
and the Core fix it depends on: a Tempo Map edit outdates a render, so an old render is never presented as current.
The timing model is checked by tests/browser/verify-overdub-model.mjs and the signal alignment in the browser by
tests/browser/verify-overdub.cjs.
"""
import re

from tools import mia_http, studio
from tools.composition import read_project
from tools.performance import identities, render_dependency

from test_musical_time_ops import call, migrated  # noqa: F401  (the synthetic v2 fixture)

UI = studio.STUDIO / "mia-ui"


def code(name):
    """The module without its line comments."""
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def test_the_overdub_modules_are_served():
    for name in ("overdub.js", "overdub-model.js", "overdub-probe-worklet.js"):
        assert mia_http.STATIC[f"/{name}"] == name
        assert (UI / name).is_file()


def test_the_timing_model_is_pure():
    model = (UI / "overdub-model.js").read_text()
    assert not re.search(r"^import ", model, flags=re.M)
    assert not re.search(r"fetch\(|document\.|AudioContext|localStorage", code("overdub-model.js"))


def test_playing_along_reads_only_the_render_and_its_timing():
    overdub = code("overdub.js")
    # One Core operation of its own: checking an outdated render's timing on an explicit choice.
    assert set(re.findall(r"op\('([a-z_]+)'", overdub)) == {"playback_timing"}
    # One request of its own: the render's audio, fetched once when the artist chooses Play along or Record.
    assert len(re.findall(r"\bfetch\(", overdub)) == 1 and "fetch('/audio?' + query, {signal})" in overdub
    assert not re.search(r"XMLHttpRequest|WebSocket|sendBeacon|EventSource|composition_apply|analysis_run|getUserMedia", overdub)
    # The song, the metronome and the live notes share the Keyboard's AudioContext; there is no second clock.
    assert "new AudioContext" not in overdub and "keyboard.audioContext()" in overdub
    # The clicks and the count-in are synthesized on the audio thread (#88): no main-thread click scheduling.
    assert "new AudioWorkletNode(ctx, 'mia-click'" in overdub and "createOscillator" not in overdub
    # Bounded: the decoded audio budget of the transport, and the pass, event and length limits of the model.
    assert "PCM_BUDGET" in overdub
    model = (UI / "overdub-model.js").read_text()
    assert "passes: 8" in model and "events: 4000" in model and "seconds: 600" in model


def test_the_dock_and_keyboard_expose_the_overdub_surface():
    dock = (UI / "creative-dock.js").read_text()
    assert "from '/overdub.js'" in dock and "overdub.release()" in dock
    panel = (UI / "keyboard-panel.js").read_text()
    for name in ("tap(fn)", "sounding:", "lock(text", "audioContext:", "adopt({events", "captureSound:"):
        assert name in panel
    # A synchronized capture remembers the timing it was placed against, and a plan says when it changed.
    assert "capture.sync.timing !== timingKey(detail.project)" in panel
    # The stem monitor hands its verified buffers, Mute, Solo and levels over instead of decoding again.
    assert "tracks,play," in (UI / "stem-monitor.js").read_text()
    app = (UI / "app.js").read_text()
    assert "stems:{" in app and "take:detail=>" in app


def test_a_tempo_map_edit_outdates_a_render_but_meter_does_not(migrated):
    def current():
        return read_project(migrated["spec"].read_bytes())
    untimed = current()
    before = (identities(untimed)["composition"], render_dependency(untimed))
    assert getattr(untimed, "time", None) is None
    state = call("tempo_point_set", migrated, beat=4, bpm=untimed.tempo / 2)
    timed = current()
    assert timed.time is not None
    assert identities(timed)["composition"] != before[0] and render_dependency(timed) != before[1]
    # Meter numbers bars only: it does not outdate a render.
    call("meter_point_set", state, bar=2, numerator=3, denominator=4)
    assert identities(current())["composition"] == identities(timed)["composition"]
