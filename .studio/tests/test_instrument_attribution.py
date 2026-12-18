# SPDX-License-Identifier: GPL-3.0-or-later
"""Instruments, samples and imports follow the same placement and attribution rules (issue 196, program 193).

Material that passes the song end extends the song to the end of the bar it ends in, in the same revision, so one
Undo takes both back; this holds for the Keyboard, the transcribed melody, the Beat Maker, Sample Lab and the Voice
take, whose plans all ask musical-time.js songReach. Imported, generated and derived material keeps its own source,
restrictions and lineage through Sample Lab, reuse and placement, and creator defaults reach only material that is
the person's own along its whole lineage. The pure song-end rule is checked by tests/browser/verify-song-reach.mjs and
Sample Lab's placement in the browser by tests/browser/verify-sample-lab-place.cjs.
"""
import io
import json
import re

import numpy as np
import pytest
import soundfile as sf

from tools import attribution, audio_assets, mia_core, paths, studio
from test_recorded_audio import PROJECT, RIGHTS, project, resource  # noqa: F401  (fixture)

UI = studio.STUDIO / "mia-ui"
LIBRARY = {**RIGHTS, "creator": "Fixture Library", "method": "authorized-local-file", "source": "Synthetic sample pack",
           "license": "CC-BY-4.0", "attribution": "Fixture Library (CC BY)", "commercial": True, "redistribute": False}


def one_bar(spec):
    value = json.loads(spec.read_text())
    value.update(tempo=96, meter="4/4", beats=4, sections=[{"id": "intro", "name": "Intro", "start": 0, "end": 4}],
                 audio_tracks=[], audio_clips=[])
    value.pop("time", None)
    spec.write_text(json.dumps(value))


def imported(rights, seconds, name):
    t = np.arange(round(seconds * 48_000)) / 48_000
    stream = io.BytesIO()
    sf.write(stream, (.25 * np.sin(2 * np.pi * 330 * t))[:, None], 48_000, format="WAV", subtype="PCM_24")
    data = stream.getvalue()
    return audio_assets.import_recording(PROJECT, f"{name}.wav", io.BytesIO(data), len(data), rights, name)


def subject(identity):
    return next(s for s in attribution.credits_inspect(PROJECT)["subjects"] if s["id"] == identity)


def role(entry, name):
    return next(item for item in entry["items"] if item["role"] == name)


@pytest.fixture
def song(project, tmp_path, monkeypatch):  # noqa: F811
    monkeypatch.setattr(paths, "STATE", tmp_path / "state")
    one_bar(project)
    attribution.creator_profile_edit(0, {"creator": "Fixture Owner", "composer": "Fixture Owner", "performer": "Fixture Owner"})
    return project


def test_a_reused_library_sample_placed_past_the_end_keeps_its_source_and_one_undo_takes_back_both(song):
    library = imported(LIBRARY, 2.0, "Library loop")
    sample = mia_core.dispatch("audio_transform", {**resource(library), "name": "Library hit",
                                                    "recipe": {"start": 0, "end": 48_000, "steps": [{"op": "gain", "db": -2}]}})
    assert sample["rights"] == library["rights"] and sample["license"] == "CC-BY-4.0"
    before = json.loads(song.read_text())
    # Sample Lab's plan: 1 s × 3 repeats at beat 2 reaches beat 6.8 at 96 BPM, so the song grows to the end of bar 2.
    steps = [{"action": "section_append", "args": {"name": "Library hit", "duration": 4}},
             {"action": "audio_clip_add", "args": {"new_track": "Library hit", "asset": sample["id"], "sha256": sample["sha256"],
                                                   "source_rate": 48_000, "source_start": 0, "source_end": 48_000, "start": 2, "repeats": 3}}]
    placed = mia_core.dispatch("composition_apply", {"project_id": PROJECT, "revision": studio.sha(song), "steps": steps})
    value = json.loads(song.read_text())
    assert value["beats"] == 8 and [s["end"] for s in value["sections"]] == [4, 8]
    assert value["sections"][0] == before["sections"][0]
    clip = value["audio_clips"][0]
    assert (clip["start"], clip["repeats"], clip["asset"]) == (2, 3, sample["id"])

    reused = subject(sample["id"])
    assert reused["material"] == "external" and not reused["own"]
    assert role(reused, "creator") == {**role(reused, "creator"), "value": "Fixture Library", "origin": "asset"}
    assert role(reused, "composer")["status"] == role(reused, "performer")["status"] == "unresolved"
    assert reused["permissions"]["restrictions"] == ["no-redistribute"]
    assert reused["provenance"]["attribution"] == "Fixture Library (CC BY)"
    assert reused["provenance"]["lineage"] == [library["id"]]
    assert reused["provenance"]["transformations"] == [{"asset": sample["id"], "kind": "audio-recipe", "steps": ["gain"]}]
    assert reused["provenance"]["references"] == [{"kind": "audio-clip", "clip": clip["id"], "track": clip["track"]}]
    state = attribution.credits_inspect(PROJECT)
    project_subject = next(s for s in state["subjects"] if s["id"] == "project")
    assert project_subject["material"] == "mixed" and role(project_subject, "composer")["origin"] == "profile"

    mia_core.dispatch("composition_undo", {"project_id": PROJECT, "revision": placed["revision"]})
    undone = json.loads(song.read_text())
    assert undone["beats"] == 4 and undone["sections"] == before["sections"] and not undone.get("audio_clips")
    after = subject(sample["id"])
    assert after["provenance"]["references"] == [] and after["permissions"] == reused["permissions"]
    assert next(s for s in attribution.credits_inspect(PROJECT)["subjects"] if s["id"] == "project")["material"] == "original"


def test_own_takes_layered_with_a_library_sample_stay_separately_credited(song):
    own = imported({**RIGHTS, "creator": "Fixture Owner"}, 1.0, "Own phrase")
    library = imported(LIBRARY, 1.0, "Library phrase")
    for record, start in ((own, 0), (library, 2)):
        mia_core.dispatch("audio_clip_add", {"project_id": PROJECT, "revision": studio.sha(song), "new_track": record["name"],
                                             "asset": record["id"], "sha256": record["sha256"], "source_rate": 48_000,
                                             "source_start": 0, "source_end": 48_000, "start": start})
    mine, theirs = subject(own["id"]), subject(library["id"])
    assert mine["own"] and role(mine, "performer")["origin"] == "profile"
    assert not theirs["own"] and role(theirs, "performer")["status"] == "unresolved"
    with pytest.raises(ValueError, match="states its own creator"):
        attribution.credit_settings_edit(PROJECT, 0, items={library["id"]: {"creator": "Fixture Owner"}})


def code(name):
    return re.sub(r"^\s*//.*$", "", (UI / name).read_text(), flags=re.M)


def test_every_placement_surface_extends_to_the_same_bar_end():
    reach = code("musical-time.js")
    assert "export function songReach(project, end)" in reach and "...songReach(project," in reach
    assert not re.search(r"^import ", reach, re.M)
    for name, usage in (("keyboard-panel.js", "songEnd: end => songReach(detail.project, end).songEnd"),
                        ("melody-notes.js", "songEnd: end => songReach(detail.project, end).songEnd"),
                        ("beat-maker.js", "songEnd: songEndOf(current.project)"),
                        ("sample-lab.js", "audioReach(current.project, start,"),
                        ("creative-dock.js", "audioReach(p, round(beat),")):
        assert usage in code(name), name
    lab = code("sample-lab.js")
    place = lab[lab.index("async place(values)"):lab.index("async instrument(values)")]
    assert "composition_apply" in place and "section_append" in place and "'audio_clip_add', {" not in place
    for name in ("keyboard-capture.js", "melody-plan.js"):
        assert "extendBy = exact(songEnd(anchor + extent) - arrangement)" in code(name), name
    for name in ("verify-song-reach.mjs", "verify-sample-lab-place.cjs"):
        assert (studio.STUDIO / "tests/browser" / name).is_file()
