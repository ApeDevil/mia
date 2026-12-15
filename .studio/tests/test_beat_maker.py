# SPDX-License-Identifier: GPL-3.0-or-later
"""The Beat Maker (issue 134): a circular rhythm editor and loop audition in the creative dock.

It adds no Core operation, schema or route and writes nothing: the rhythm is page-local, the loop plays on the page's
one AudioContext as a deck of the shared transport, and the only Core operations it calls read the Shared library and
prepare a Sound Object's preview. Its timing model is checked without a browser by
tests/browser/verify-beat-maker-model.mjs and its behaviour by tests/browser/verify-beat-maker.cjs."""
import re

from tools import mia_http, studio

UI = studio.STUDIO / "mia-ui"
MODULES = ("beat-maker.js", "beat-maker-model.js", "beat-maker-audio.js")


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def test_the_modules_are_served():
    for name in MODULES:
        assert mia_http.STATIC[f"/{name}"] == name


def test_the_model_is_pure_and_bounded():
    model = code("beat-maker-model.js")
    assert not re.search(r"^\s*import\b", model, re.M)
    assert not re.search(r"\b(fetch|document|window\.|AudioContext|setInterval|requestAnimationFrame)", model)
    for bound in ("rings: 4", "maxSteps: 24", "maxBars: 4", "window: 512"):
        assert bound in model


def test_the_beat_maker_reads_only_and_writes_nothing():
    editor = code("beat-maker.js")
    assert set(re.findall(r"op\('([a-z_]+)'", editor)) == {"library", "sound"}
    sources = "".join(code(name) for name in MODULES)
    assert not re.search(r"composition_apply|composition_[a-z]+'|'render[_']|XMLHttpRequest|WebSocket|sendBeacon|EventSource|localStorage", sources)
    assert len(re.findall(r"\bfetch\(", sources)) == 0
    assert "fetchDecoded('/audio?' + new URLSearchParams({preview: preview.key}), {sha256: preview.sha256" in editor


def test_the_loop_uses_the_page_clock_and_the_shared_transport():
    sources = "".join(code(name) for name in MODULES)
    assert "AudioContext(" not in sources
    assert "createBeatPlayer({context: pageContext" in code("beat-maker.js")
    assert "transport.loadDeck(player.deck" in code("beat-maker.js")
    audio = code("beat-maker-audio.js")
    assert "requestAnimationFrame" not in audio and "scheduleWindow(" in audio


def test_the_dock_offers_the_beat_maker_but_the_arrangement_choice_does_not_yet():
    dock = code("creative-dock.js")
    assert "['beats', 'Beat Maker', 'beats']" in dock
    assert "createBeatMaker({op, transport, anchor: () => anchor()})" in dock
    assert dock.count("beats.unmount()") >= 3
    create = code("arrangement-create.js")
    assert "'beats'" not in create and "Beat Maker" not in create


def test_the_beat_maker_is_documented_for_docs_mode():
    catalog = (UI / "docs-catalog.js").read_text()
    for entry in ("'dock.beats'", "'beats.circle'", "'beats.stroke'", "'beats.rings'", "'beats.play'", "'beats.bars'", "'beats.presets'"):
        assert entry in catalog
    editor = (UI / "beat-maker.js").read_text()
    assert "Shift: Hold" not in editor and "Left and Right move along a Ring" not in editor
    for name in ("verify-beat-maker-model.mjs", "verify-beat-maker.cjs"):
        assert (studio.STUDIO / "tests" / "browser" / name).is_file()
