# SPDX-License-Identifier: GPL-3.0-or-later
"""One page audio context, one decoded copy per file and one page PCM budget (#88).

page-audio.js is a browser module over no Core operation. These checks pin its boundaries: it is served, it is the only
place a real-time AudioContext is constructed, the parts that used to open their own context play in it and never
close it, decoded audio is shared by checksum within one 512 MiB budget, and the metronome and count-in are synthesized
on the audio thread. The signal behaviour is checked in the browser by tests/browser/verify-page-audio.cjs.
"""
import re

from tools import mia_http, studio

UI = studio.STUDIO / "mia-ui"


def code(name):
    """The module without its line comments."""
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def test_the_page_audio_modules_are_served():
    for name in ("page-audio.js", "click-worklet.js"):
        assert mia_http.STATIC[f"/{name}"] == name
        assert (UI / name).is_file()


def test_one_real_time_context_per_page():
    owners = [path.name for path in sorted(UI.glob("*.js")) if re.search(r"new (?:window\.)?AudioContext\(", code(path.name))]
    assert owners == ["page-audio.js"]
    page = code("page-audio.js")
    assert "new AudioContext({latencyHint: 'interactive'})" in page and "sampleRate" not in page.split("export function pageContext")[1].split("}")[0]
    # The parts that used to open a context of their own now play in the page's and never close it.
    for name in ("transport.js", "stem-monitor.js", "creative-dock.js", "mic-capture.js", "app.js", "lab-timeline.js", "keyboard-take-view.js"):
        assert "pageContext()" in code(name), name
    for name in ("transport.js", "stem-monitor.js", "creative-dock.js", "mic-capture.js", "app.js"):
        assert not re.search(r"(?:context|ctx|audio)\??\.close\(", code(name)), name
    # The Keyboard plays in the page context unless a check gives it a context of its own.
    audition = code("keyboard-audition.js")
    assert "Context ? new Context({latencyHint: 'interactive'}) : pageContext()" in audition
    assert "if (ctx && Context) await ctx.close()" in audition


def test_decoded_audio_is_shared_by_checksum_within_one_budget():
    page = code("page-audio.js")
    assert "PAGE_AUDIO = Object.freeze({budget: 512 * 1024 * 1024})" in page
    assert "crypto.subtle.digest('SHA-256'" in page and "decodes.get(digest)" in page
    # A WAV decodes at its own rate (no decode-time resampling), and its size is admitted before decoding.
    assert "new OfflineAudioContext(" in page and "wavFormat(data)" in page and "admit(estimate, label)" in page
    # Released audio is freed at once; nothing is evicted from under a holder.
    assert "if (--entry.refs <= 0" in page
    for name in ("transport.js", "stem-monitor.js", "overdub.js", "app.js", "live-instrument.js"):
        text = code(name)
        assert "decodeShared(" in text and "decodeAudioData(" not in text, name
        assert ".release()" in text, name
    # The Sample Lab deck holds its buffers in the same budget.
    assert "reserve(bytes, 'These lanes')" in code("lab-monitor.js")


def test_clicks_and_count_in_run_on_the_audio_thread():
    worklet = code("click-worklet.js")
    assert "registerProcessor('mia-click'" in worklet and "currentFrame" in worklet
    overdub = code("overdub.js")
    assert "type: 'play', plan:" in overdub and "audioWorklet.addModule('/click-worklet.js')" in overdub
    # The main-thread timer only watches for the end of the song.
    assert "setInterval(watch, SCHEDULE.every)" in overdub and "setInterval(schedule" not in overdub
