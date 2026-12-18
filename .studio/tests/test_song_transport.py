# SPDX-License-Identifier: GPL-3.0-or-later
"""The song transport: Studio plays the current revision live, without rendering.

What plays and what the transport says is a pure browser module checked by tests/browser/verify-song-model.mjs; the
running Studio with a synthetic song, measured onsets, an edit while playing and the keys by
tests/browser/verify-song-transport.cjs. These tests pin the contract on the source."""
import re

from tools import mia_http, studio
from tools.composition_contracts import LiveInstrumentPrepareArguments

UI = studio.STUDIO / "mia-ui"


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def test_the_modules_are_served_and_the_model_is_pure():
    assert mia_http.STATIC["/song-model.js"] == "song-model.js" and mia_http.STATIC["/song-player.js"] == "song-player.js"
    model = code("song-model.js")
    assert "import " not in model
    assert not re.search(r"\bop\(|fetch\(|localStorage|document\.|window\.|AudioContext", model)


def test_the_player_writes_nothing_and_plays_on_the_page_clock():
    player = code("song-player.js")
    assert "from '/page-audio.js'" in player and "new AudioContext" not in player
    assert not re.search(r"composition_apply|render|fetch\(", player.replace("rendered", ""))
    assert "material: 'song'" in player


def test_the_song_transport_sits_above_the_timeline_in_every_tool():
    app = code("app.js")
    assert '<div class="studio-center">${songBar(detail)}${composition.toolbar(detail)}' in app
    css = (UI / "style.css").read_text()
    assert ".studio-center.tool-focused > :not(.creative-dock):not(.song-transport):not(.tool-row) { display:none }" in css
    for control in ("song-position", "song-clock", "song-tempo", "song-meter", "song-source", "song-monitor", "song-state"):
        assert f'id="{control}"' in app, control
    glyphs = code("glyphs.js")
    for control, glyph in (("song-start", "restart"), ("song-play", "play"), ("song-stop", "stop")):
        assert f"songControl('{control}','{glyph}'" in app, control
        assert re.search(rf"^\s+'?{glyph}'?: (?:line|solid)\(", glyphs, re.M), glyph


def test_the_keys_and_docs_are_documented():
    actions = code("actions.js")
    assert "scope: 'studio', text: 'Song transport: return to the start" in actions
    assert "scope: 'studio', text: 'Song transport: stop playback" in actions
    catalog = code("docs-catalog.js")
    for key in ("'song.transport'", "'song.source'", "['#song-source', 'song.source']", "['.song-transport-controls', 'song.transport']"):
        assert key in catalog
    doc = (studio.STUDIO / "docs/architecture/creative-workspace.md").read_text()
    assert "## Song transport" in doc and "verify-song-transport.cjs" in doc


def test_the_song_material_is_explicit_and_defaults_to_a_melody():
    assert LiveInstrumentPrepareArguments.model_validate({"project_id": "P", "instrument": {"source": "project", "id": "i"}}).material == "melody"
    assert LiveInstrumentPrepareArguments.model_validate({"project_id": "P", "instrument": {"source": "project", "id": "i"},
                                                          "material": "song"}).material == "song"
