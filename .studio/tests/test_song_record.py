# SPDX-License-Identifier: GPL-3.0-or-later
"""Recording at the insertion point against the live song (Live Transport 5).

The running Studio with a synthetic one-bar 96 BPM project, the program's whole workflow, count-in and loop timing on the
song's output, LYNXtone and a synthetic microphone loopback are checked by tests/browser/verify-song-record.cjs. These
tests pin the contract on the source."""
import re

from tools import studio

UI = studio.STUDIO / "mia-ui"


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def between(text, start, end):
    return text[text.index(start):text.index(end, text.index(start))]


def test_the_song_player_clicks_and_counts_in_on_its_own_windows():
    player = code("song-player.js")
    assert "if (metronome) for (const item of dueBetween(clicks, from, until))" in player
    assert "begun = ctx.currentTime + SONG_LIMITS.lead + (count?.seconds || 0);" in player
    assert "clickPlan(map, 0, song.beats)" in player
    assert "function playFrom(at, count = null)" in player
    assert "layer.moved?.()" in player
    assert not re.search(r"composition_apply|fetch\(|remember\(|localStorage", player)


def test_recording_uses_the_live_song_and_writes_nothing():
    overdub = code("overdub.js")
    assert "export function createLivePlayer(live" in overdub
    assert "if (liveNow()) list.push({id: 'song'" in overdub
    live = between(overdub, "export function createLivePlayer(", "const clickContexts")
    assert not re.search(r"\bop\(|fetch\(|decodeShared", live)
    assert "function livePassage()" in overdub and "here.loop" in overdub
    assert "message = 'Stopped during the count-in: nothing was recorded.'" in overdub
    dock = code("creative-dock.js")
    assert "live, songPlaces" in dock and "toggleRecord()" in dock
    assert "mayRecordVoice()" in dock


def test_the_song_transport_records_the_armed_tool():
    app = code("app.js")
    assert "songControl('song-record','record'," in app and "songControl('song-click','clock'," in app
    assert 'id="song-count" name="song-count"' in app
    assert "registerAction('tool.record',{" in app
    record = between(app, "async function recordSong(){", "registerAction(")
    assert "Arm a Track to record" in record and "dock.record()" in record
    assert not re.search(r"\bop\(|composition\.command\(", between(app, "async function recordSong(){", "\n}\n"))


def test_the_keys_and_docs():
    actions = code("actions.js")
    assert "action('tool.record', 'Record', 'record', 'studio', ['R']" in actions and "doc: 'song.record'" in actions
    catalog = code("docs-catalog.js")
    for key in ("'song.record'", "['.song-record', 'song.record']"):
        assert key in catalog, key
    doc = (studio.STUDIO / "docs/architecture/creative-workspace.md").read_text()
    assert "## Recording at the insertion point" in doc and "verify-song-record.cjs" in doc
    assert (studio.STUDIO / "tests/browser/verify-song-record.cjs").is_file()
