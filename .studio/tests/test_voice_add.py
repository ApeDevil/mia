# SPDX-License-Identifier: GPL-3.0-or-later
"""Add to Arrangement keeps and places a microphone take in one action.

Keeping declares nothing: the take's rights record is `deferred`, its credits and permissions stay unresolved, and
claims are refused in that form. Placing a take that outlasts the song appends a Section to the end of the bar the
take ends in, in the same revision as the Audio Clip, so the whole take is rendered and one Undo takes both back.
The browser side (the form, the dock, the extension it plans) is checked by tests/browser/verify-voice-add.cjs.
"""
import io
import json
import re

import numpy as np
import pytest
import soundfile as sf

from tools import attribution, audio_assets, mia_core, paths, studio
from tools.audio_tracks import render_track
from tools.composition import AudioExecutionTrack
from tools.timemap import TimeMap
from test_microphone_take import browser_wav
from test_recorded_audio import PROJECT, project  # noqa: F401  (fixture)

RATE = 48_000
SECONDS = 8.81
# Exactly the record take-recorder.js takeRights sends.
DEFERRED = {
    "review_status": "deferred", "creator": "", "source": "Microphone take recorded in Mia from Fake microphone",
    "acquired": "2026-12-18", "method": "original",
    "evidence": "Recorded in Mia on 2026-12-18. No authorship, performance, ownership or permission was declared when it was kept.",
    "license": "Not declared", "recording_rights": "Not declared", "composition_rights": "Not declared",
    "attribution": "", "use": True, "modify": True, "commercial": False, "redistribute": False,
}


def one_bar(spec):
    value = json.loads(spec.read_text())
    value.update(tempo=96, meter="4/4", beats=4, sections=[{"id": "intro", "name": "Intro", "start": 0, "end": 4}],
                 audio_tracks=[], audio_clips=[])
    value.pop("time", None)
    spec.write_text(json.dumps(value))


def take_signal(seconds=SECONDS):
    t = np.arange(round(seconds * RATE)) / RATE
    return .3 * np.sin(2 * np.pi * 196 * t) * (0.6 + 0.4 * np.cos(2 * np.pi * .5 * t))


def keep(data, rights=DEFERRED, name="Take 09:12"):
    return audio_assets.import_recording(PROJECT, "take-2026-12-18-0912.wav", io.BytesIO(data), len(data), rights, name)


def add(spec, record, steps_before=()):
    steps = [*steps_before, {"action": "audio_clip_add", "args": {
        "new_track": record["name"], "asset": record["id"], "sha256": record["sha256"], "source_rate": record["sample_rate"],
        "source_start": 0, "source_end": record["frames"], "start": 0, "repeats": 1}}]
    return mia_core.dispatch("composition_apply", {"project_id": PROJECT, "revision": studio.sha(spec), "steps": steps})


def subject(identity):
    return next(s for s in attribution.credits_inspect(PROJECT)["subjects"] if s["id"] == identity)


def test_a_kept_take_claims_nothing_and_stays_unresolved(project, tmp_path, monkeypatch):  # noqa: F811
    monkeypatch.setattr(paths, "STATE", tmp_path / "state")
    one_bar(project)
    before = studio.sha(project)
    record = keep(browser_wav(take_signal(1.0)))
    assert record["rights"] == DEFERRED and record["license"] == "Not declared"
    assert record["clearance"] == "private-use-review" and studio.sha(project) == before
    taken = subject(record["id"])
    assert taken["permissions"]["status"] == "unresolved" and taken["own"] is True
    creator = next(c for c in taken["items"] if c["role"] == "creator")
    assert creator["status"] == "unresolved" and creator["value"] is None
    # An external take is not the person's own material: creator defaults never reach it.
    external = keep(browser_wav(take_signal(.5)), {**DEFERRED, "method": "external", "attribution": "Street choir"}, "Choir")
    assert subject(external["id"])["own"] is False and external["rights"]["attribution"] == "Street choir"


@pytest.mark.parametrize("claim", [
    {"creator": "Someone"}, {"commercial": True}, {"redistribute": True}, {"license": "CC0-1.0"},
    {"composition_rights": "Original material by the creator"}, {"use": 1}, {"method": "authorized-local-file"},
])
def test_the_deferred_form_refuses_claims(project, claim):  # noqa: F811
    with pytest.raises(ValueError):
        keep(browser_wav(take_signal(.2)), {**DEFERRED, **claim})
    assert not mia_core.dispatch("audio_list", {"project_id": PROJECT})


def test_an_attested_import_still_needs_its_declaration(project):  # noqa: F811
    attested = {key: value for key, value in DEFERRED.items() if key != "review_status"}
    with pytest.raises(ValueError):
        keep(browser_wav(take_signal(.2)), attested)


def test_a_take_longer_than_the_song_extends_it_in_one_undoable_revision(project):  # noqa: F811
    one_bar(project)
    signal = take_signal()
    record = keep(browser_wav(signal))
    assert record["frames"] == round(SECONDS * RATE)
    # Without the extension Core refuses the clip rather than cutting it.
    with pytest.raises(ValueError, match="after the end of the arrangement"):
        add(project, record)
    # 8.81 s at 96 BPM is 14.096 beats: the song grows to the end of bar 4 (16 beats), as audioReach plans it.
    result = add(project, record, [{"action": "section_append", "args": {"name": record["name"], "duration": 12}}])
    source = studio.load_source(PROJECT)
    assert source.beats == 16 and [s.name for s in source.sections] == ["Intro", record["name"]]
    p = studio.load(PROJECT)
    track = next(t for t in p.tracks if isinstance(t, AudioExecutionTrack))
    rendered = render_track(p, track, TimeMap.of(p).seconds(p.beats))
    # The whole take is heard: every frame from bar 1 to its last sample, nothing after.
    np.testing.assert_allclose(rendered[0, :record["frames"]], signal, atol=4 / 8_388_608)
    assert not np.any(rendered[:, record["frames"]:])
    undone = mia_core.dispatch("composition_undo", {"project_id": PROJECT, "revision": result["revision"]})
    source = studio.load_source(PROJECT)
    assert undone["revision"] != result["revision"] and source.beats == 4 and not source.audio_clips and len(source.sections) == 1
    assert [row["id"] for row in mia_core.dispatch("audio_list", {"project_id": PROJECT})] == [record["id"]]


def test_the_browser_keeps_and_places_through_the_same_operations():
    ui = studio.STUDIO / "mia-ui"
    recorder = re.sub(r"^\s*//.*$", "", (ui / "take-recorder.js").read_text(), flags=re.M)
    sent = re.search(r"export function takeRights\(.*?\n}", recorder, flags=re.S).group(0)
    for field in ("'deferred'", "creator: ''", "commercial: false", "redistribute: false", "'Not declared'"):
        assert field in sent
    assert not re.search(r"name=\"(creator|composition_rights|attest|commercial|redistribute)\"", recorder)
    dock = re.sub(r"^\s*//.*$", "", (ui / "creative-dock.js").read_text(), flags=re.M)
    assert "action: 'section_append'" in dock and "action: 'audio_clip_add'" in dock and "op('composition_apply'" in dock
    assert "audioReach(" in dock and "Add to Arrangement" in dock
    assert "export function audioReach" in (ui / "musical-time.js").read_text()
