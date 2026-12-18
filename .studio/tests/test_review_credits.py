# SPDX-License-Identifier: GPL-3.0-or-later
"""Credits in Review (issue 197, program 193): a private render goes ahead with pending credits, Review groups the
material that render actually used into unresolved, inherited and confirmed, and a selection of clips, tracks or
assets is marked external, attributed or reverted to the applicable defaults in one attribution revision.

Repeated uses of one asset are one subject, roles an asset states itself are kept and reported, a preview writes
nothing, and the mark never changes an asset record, its lineage or its permissions. The browser side is checked by
tests/browser/verify-review-credits.cjs.
"""
import io
import json

import numpy as np
import pytest
import soundfile as sf

from tools import attribution, audio_assets, mia_core, mia_review, paths, studio
from tools.operations import get

from test_recorded_audio import PROJECT, RIGHTS, project  # noqa: F401  (fixture)
from test_voice_add import DEFERRED, one_bar

UI = studio.STUDIO / "mia-ui"
LIBRARY = {**RIGHTS, "creator": "Fixture Library", "method": "authorized-local-file", "source": "Synthetic sample pack",
           "license": "CC-BY-4.0", "attribution": "Fixture Library (CC BY)", "commercial": True, "redistribute": False}


def call(name, **arguments):
    result = mia_core.dispatch(name, arguments)
    get(name).result.model_validate(result)
    return result


def imported(rights, seconds, name, frequency=220):
    t = np.arange(round(seconds * 48_000)) / 48_000
    stream = io.BytesIO()
    sf.write(stream, (.25 * np.sin(2 * np.pi * frequency * t))[:, None], 48_000, format="WAV", subtype="PCM_24")
    data = stream.getvalue()
    return audio_assets.import_recording(PROJECT, f"{name}.wav", io.BytesIO(data), len(data), rights, name)


def clip(record, track, start, new=True):
    return {"action": "audio_clip_add", "args": {
        ("new_track" if new else "track"): track, "asset": record["id"], "sha256": record["sha256"],
        "source_rate": 48_000, "source_start": 0, "source_end": record["frames"], "start": start, "repeats": 1}}


def frozen(spec):
    folder = paths.project_dir(PROJECT)
    return spec.read_bytes(), (folder / "Assets/Audio/registry.json").read_bytes()


def subject(state, identity):
    return next(entry for entry in state["subjects"] if entry["id"] == identity)


def role(state, identity, name):
    return next(item for item in subject(state, identity)["items"] if item["role"] == name)


@pytest.fixture
def song(project, tmp_path, monkeypatch):  # noqa: F811
    """One bar of 4/4 at 96 BPM with a deferred microphone take used twice on one track and a library sample on
    another; the profile names the owner."""
    monkeypatch.setattr(paths, "STATE", tmp_path / "state")
    one_bar(project)
    attribution.creator_profile_edit(0, {"creator": "Fixture Owner", "performer": "Fixture Owner"})
    voice = imported(DEFERRED, 1.0, "Voice take")
    library = imported(LIBRARY, .5, "Library hit", 330)
    steps = [clip(voice, "Voice", 0), clip(library, "Library", 1)]
    changed = mia_core.dispatch("composition_apply", {"project_id": PROJECT, "revision": studio.sha(project), "steps": steps})
    value = json.loads(project.read_text())
    tracks = {track["name"]: track["id"] for track in value["audio_tracks"]}
    mia_core.dispatch("audio_clip_add", {"project_id": PROJECT, "revision": studio.sha(project), "track": tracks["Voice"],
                                         "asset": voice["id"], "sha256": voice["sha256"], "source_rate": 48_000,
                                         "source_start": 0, "source_end": voice["frames"], "start": 2})
    assert changed
    clips = json.loads(project.read_text())["audio_clips"]
    return project, voice, library, tracks, clips


def test_a_private_render_goes_ahead_with_pending_credits_and_review_lists_only_what_it_used(song):
    spec, voice, library, tracks, clips = song
    unused = imported(LIBRARY, .25, "Unused loop", 440)
    before = call("output_credits", project_id=PROJECT)
    assert before["render"] is None and before["pending"] == 3
    # Every credit and the deferred take's permissions are pending, and the private render still goes ahead.
    assert subject(before, voice["id"])["permissions"]["status"] == "unresolved"
    p = studio.load(PROJECT)
    manifest = studio.render_project(p)
    assert manifest["source_checksums"][voice["path"]] == voice["sha256"]
    state = call("output_credits", project_id=PROJECT)
    assert state["render"] == {"run": mia_review.default_run(p), "revision": p.revision, "current": state["render"]["current"]}
    used = {entry["id"] for entry in state["subjects"]}
    assert used == {"project", voice["id"], library["id"]} and unused["id"] not in used
    # The take is original and deferred: the profile suggests its creator and performer (inherited). The library
    # sample states its creator (inherited, from the asset) and nothing claims it for the owner.
    assert state["groups"]["unresolved"] == state["groups"]["confirmed"] == []
    assert sorted(state["groups"]["inherited"]) == sorted(["project", library["id"], voice["id"]])
    assert role(state, voice["id"], "creator")["origin"] == "profile"
    assert role(state, library["id"], "creator") == {**role(state, library["id"], "creator"), "origin": "asset",
                                                     "value": "Fixture Library"}
    assert role(state, library["id"], "performer")["status"] == "unresolved"
    assert subject(state, library["id"])["permissions"]["restrictions"] == ["no-redistribute"]
    # Confirming everything moves the subjects to confirmed; credits never touch the render or the score.
    score = frozen(spec)
    items = [{"subject": s["id"], "role": item["role"], "value": item["value"]}
             for s in state["subjects"] for item in s["items"] if item["status"] == "suggested"]
    call("credits_confirm", project_id=PROJECT, revision=0, items=items,
         decision={"decided_by": "Fixture owner", "channel": "cli", "human_confirmed": True})
    after = call("output_credits", project_id=PROJECT)
    assert sorted(after["groups"]["confirmed"]) == sorted(["project", library["id"], voice["id"]]) and after["pending"] == 0
    assert frozen(spec) == score
    # A record that does not permit use is what stops it, whatever its credits say.
    barred = imported({**LIBRARY, "use": False}, .25, "Barred loop", 550)
    with pytest.raises(ValueError, match="allow use"):
        mia_core.dispatch("audio_clip_add", {"project_id": PROJECT, "revision": studio.sha(spec), "track": tracks["Library"],
                                             "asset": barred["id"], "sha256": barred["sha256"], "source_rate": 48_000,
                                             "source_start": 0, "source_end": barred["frames"], "start": 3})
    assert frozen(spec)[0] == score[0]


def test_a_selection_marks_external_attributes_and_reverts_in_one_revision_each(song):
    spec, voice, library, tracks, clips = song
    score = frozen(spec)
    voice_clips = [entry["id"] for entry in clips if entry["asset"] == voice["id"]]
    assert len(voice_clips) == 2
    # Two uses of one take and its track name one subject; a preview writes nothing.
    preview = call("credit_exceptions_edit", project_id=PROJECT, revision=0, action="external", preview=True,
                   selection={"clips": voice_clips, "tracks": [tracks["Voice"]]})
    assert preview["written"] is False and preview["credits"]["revision"] == 0
    assert preview["outcomes"] == [{"subject": voice["id"], "name": "Voice take",
                                    "via": [f"clip:{voice_clips[0]}", f"clip:{voice_clips[1]}", f"track:{tracks['Voice']}"],
                                    "changes": ["external"], "kept": []}]
    assert not (paths.project_dir(PROJECT) / "Attribution").exists()
    assert role(preview["credits"], voice["id"], "creator")["status"] == "unresolved"

    marked = call("credit_exceptions_edit", project_id=PROJECT, revision=0, action="external",
                  selection={"clips": voice_clips})
    state = marked["credits"]
    assert marked["written"] and state["revision"] == 1 and state["external"] == [voice["id"]]
    taken = subject(state, voice["id"])
    assert taken["marked_external"] and not taken["own"] and taken["material"] == "original"
    assert role(state, voice["id"], "creator")["status"] == "unresolved"
    assert subject(state, "project")["material"] == "mixed"
    assert taken["permissions"]["status"] == "unresolved" and frozen(spec) == score
    again = call("credit_exceptions_edit", project_id=PROJECT, revision=1, action="external",
                 selection={"assets": [voice["id"]]})
    assert not again["written"] and again["credits"]["revision"] == 1 and again["outcomes"][0]["changes"] == []

    # A mixed selection: the library states its own creator, which is kept and reported; the rest applies once.
    edited = call("credit_exceptions_edit", project_id=PROJECT, revision=1, action="attribute",
                  values={"creator": "Street Choir", "language": "de"},
                  selection={"tracks": [tracks["Voice"], tracks["Library"]]})
    outcomes = {entry["subject"]: entry for entry in edited["outcomes"]}
    assert outcomes[voice["id"]]["changes"] == ["creator", "language"] and outcomes[voice["id"]]["kept"] == []
    assert outcomes[library["id"]]["changes"] == ["language"] and outcomes[library["id"]]["kept"] == ["creator"]
    state = edited["credits"]
    assert state["revision"] == 2
    assert role(state, voice["id"], "creator") == {**role(state, voice["id"], "creator"), "value": "Street Choir", "origin": "item"}
    assert role(state, library["id"], "creator")["value"] == "Fixture Library"
    assert role(state, library["id"], "language")["origin"] == "item"
    assert subject(state, library["id"])["permissions"]["restrictions"] == ["no-redistribute"]

    # Revert clears exceptions and the mark: the take is the owner's again and the profile applies.
    reverted = call("credit_exceptions_edit", project_id=PROJECT, revision=2, action="revert",
                    selection={"assets": [voice["id"], library["id"]]})
    outcomes = {entry["subject"]: entry for entry in reverted["outcomes"]}
    assert outcomes[voice["id"]]["changes"] == ["creator", "language", "external"]
    assert outcomes[library["id"]]["changes"] == ["language"]
    state = reverted["credits"]
    assert state["revision"] == 3 and state["external"] == [] and state["exceptions"] == {}
    assert subject(state, voice["id"])["own"] and role(state, voice["id"], "creator")["origin"] == "profile"
    assert role(state, library["id"], "creator")["origin"] == "asset"
    assert frozen(spec) == score
    stored = json.loads((paths.project_dir(PROJECT) / "Attribution/attribution.json").read_text())
    assert stored["schema"] == "mia.attribution/1" and stored["revision"] == 3


def test_bulk_edits_refuse_stale_unknown_and_inconsistent_requests(song):
    spec, voice, library, tracks, clips = song
    with pytest.raises(ValueError, match="Give credit values with attribute"):
        call("credit_exceptions_edit", project_id=PROJECT, revision=0, action="attribute", selection={"assets": [voice["id"]]})
    with pytest.raises(ValueError, match="Give credit values with attribute"):
        call("credit_exceptions_edit", project_id=PROJECT, revision=0, action="revert", values={"creator": "X"},
             selection={"assets": [voice["id"]]})
    with pytest.raises(ValueError, match="Unknown Audio Clip"):
        call("credit_exceptions_edit", project_id=PROJECT, revision=0, action="external", selection={"clips": ["nope"]})
    with pytest.raises(ValueError, match="Unknown attribution subject"):
        call("credit_exceptions_edit", project_id=PROJECT, revision=0, action="external", selection={"assets": ["project"]})
    with pytest.raises(ValueError, match="names no material"):
        call("credit_exceptions_edit", project_id=PROJECT, revision=0, action="external", selection={})
    call("credit_exceptions_edit", project_id=PROJECT, revision=0, action="external", selection={"assets": [voice["id"]]})
    with pytest.raises(ValueError, match="Attribution changed"):
        call("credit_exceptions_edit", project_id=PROJECT, revision=0, action="revert", selection={"assets": [voice["id"]]})
    with pytest.raises(ValueError, match="1 to 35 characters"):
        call("credit_exceptions_edit", project_id=PROJECT, revision=1, action="attribute", values={"language": "x" * 36},
             selection={"assets": [voice["id"]]})
    # An attribution file from before this piece has no external list and still reads.
    file = paths.project_dir(PROJECT) / "Attribution/attribution.json"
    stored = json.loads(file.read_text())
    stored.pop("external")
    file.write_text(json.dumps(stored))
    assert call("credits_inspect", project_id=PROJECT)["external"] == []


def test_review_shows_credits_and_the_bulk_editor():
    source = (UI / "review-credits.js").read_text()
    for marker in ("output_credits", "credit_exceptions_edit", "preview:true", "data-credit-group",
                   "data-credit-action", "data-credit-cancel", "data-credit-apply"):
        assert marker in source, marker
    workspace = (UI / "workspace.js").read_text()
    assert "credits" in workspace
