# SPDX-License-Identifier: GPL-3.0-or-later
"""Isolating the beat and auditioning new layers on the live song (Live Transport 4).

Mute, Solo, the volume trim and isolation are pure functions checked by tests/browser/verify-mixing-model.mjs; the
running Studio with a synthetic song, stroke counts per loop repetition, Clip preview, LYNXtone and the Beat Maker over
the playing song by tests/browser/verify-song-audition.cjs. These tests pin the contract on the source."""
import re

from tools import studio

UI = studio.STUDIO / "mia-ui"


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def between(text, start, end):
    return text[text.index(start):text.index(end, text.index(start))]


def test_live_monitoring_is_temporary_and_writes_nothing():
    player = code("song-player.js")
    assert "trim.gain.setTargetAtTime(monitorGain(monitor, id)" in player
    assert not re.search(r"composition_apply|fetch\(|remember\(|localStorage", player)
    app = code("app.js")
    for start, end in (("const liveSong={", "function previewSelected(){"), ("function liveMixMarkup(", "function mixerPanel(")):
        assert not re.search(r"\bop\(|runCommand\(|composition\.command\(", between(app, start, end)), start
    assert "source:'song'" in between(app, "function headerMonitor(", "const setAttribute=")


def test_the_layer_shares_the_song_clock_and_hides_what_it_replaces():
    player = code("song-player.js")
    assert "for (const layer of layers) for (const event of layer.due(from, until))" in player
    assert "if (hidden.has(event.clip)) continue;" in player
    beats = code("beat-maker.js")
    assert "live.addLayer(layer)" in beats and "live.hide(hiddenClips())" in beats
    assert "fetchDecoded('/audio?' + query" not in beats and "current_candidate" not in beats
    assert "song" not in code("beat-maker-audio.js").replace("song-player", "")
    assert "createCreativeDock({op,token:session,keyboard:keyboardPanel,transport,places,live:liveSong," in code("app.js")


def test_the_controls_keys_and_docs():
    actions = code("actions.js")
    assert "action('song.preview', 'Preview', 'preview', 'studio', ['P']" in actions
    app = code("app.js")
    assert "songControl('song-preview','preview'," in app and 'id="song-restore" data-action="live-restore"' in app
    catalog = code("docs-catalog.js")
    for key in ("'song.mix'", "['.song-mix', 'song.mix']", "['[data-live-mix]', 'song.mix']"):
        assert key in catalog, key
    doc = (studio.STUDIO / "docs/architecture/creative-workspace.md").read_text()
    assert "## Isolating and auditioning" in doc and "verify-song-audition.cjs" in doc
    assert (studio.STUDIO / "tests/browser/verify-song-audition.cjs").is_file()
