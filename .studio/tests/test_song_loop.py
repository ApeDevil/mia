# SPDX-License-Identifier: GPL-3.0-or-later
"""Marking and looping on the live song transport (Live Transport 3).

Where a mark lands, what Play covers and the drift-free loop schedule are pure functions checked by
tests/browser/verify-song-loop.mjs; the running Studio with a synthetic song, a mark made while listening, tool switches,
a reload, the selection gestures and probe-measured repetitions with and without a tempo change by
tests/browser/verify-song-loop.cjs. These tests pin the contract on the source."""
import re

from tools import mia_http, studio

UI = studio.STUDIO / "mia-ui"


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def test_the_places_are_page_local_and_never_written_to_the_song():
    assert mia_http.STATIC["/song-places.js"] == "song-places.js"
    places = code("song-places.js")
    assert "remember(STORE" in places and "preference(STORE" in places
    assert not re.search(r"\bop\(|fetch\(|composition_apply|_set\b", places)
    model = code("song-model.js")
    assert "import " not in model and not re.search(r"localStorage|document\.|window\.", model)


def test_the_dock_and_the_transport_share_one_insertion_point():
    dock = code("creative-dock.js")
    assert "new Map();                 // project" not in dock and "insertion.set(" not in dock
    assert "const anchor = () => places.mark(projectId()) ?? 0;" in dock
    assert "places.setMark(projectId(), value);" in dock
    app = code("app.js")
    assert "createCreativeDock({op,token:session,keyboard:keyboardPanel,transport,places," in app
    assert "dock.markMoved();songPlayer.setRange(places.of(project));" in app


def test_the_loop_repeats_by_leg_index_without_accumulating():
    model = code("song-model.js")
    assert "leg === 0 ? -start : plan.to - start + (leg - 1) * (plan.to - plan.from) - plan.from" in model
    player = code("song-player.js")
    assert "windowsBetween(plan, start, e1, e2)" in player and "begun + shift + event.at" in player
    assert "origin = ctx.currentTime" not in player


def test_the_controls_keys_and_docs():
    app = code("app.js")
    for control in ("song-mark-go", "song-mode-song", "song-mode-selection", "song-loop", "song-range-menu", "song-range-text"):
        assert f'id="{control}"' in app, control
    assert "songControl('song-mark','pin'," in app
    actions = code("actions.js")
    assert re.search(r"action\('transport\.mark', 'Mark the insertion point', 'pin', 'studio', \['M', 'Shift\+M'\]", actions)
    assert actions.count("'L']") == 2 and "action('tool.loop', 'Loop', 'loop', 'studio', ['L']" in actions
    assert "text: 'Song transport: while the song plays, mark the insertion point" in actions
    catalog = code("docs-catalog.js")
    for key in ("'song.places'", "'song.range'", "['.song-places', 'song.places']", "['.song-range', 'song.range']", "['#song-mark-flag', 'song.places']"):
        assert key in catalog, key
    doc = (studio.STUDIO / "docs/architecture/creative-workspace.md").read_text()
    assert "verify-song-loop.cjs" in doc and "verify-song-loop.mjs" in doc
