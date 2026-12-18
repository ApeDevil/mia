# SPDX-License-Identifier: GPL-3.0-or-later
"""Final credits for one output (issue 198, program 193): a render's applicable original contributions, their
contributors and the exceptions, confirmed once by a person.

A private output requires nothing. A master or an export requires one confirmation of the applicable originals, which
a later render of unchanged material reuses; material that changed invalidates only the confirmation it affects. An
export also needs every source to permit redistribution, and credits cannot clear a permission. Consent, ownership and
redistribution are never inferred. The browser side is checked by tests/browser/verify-review-credits.cjs.
"""
import json
from pathlib import Path

import numpy as np
import pytest

from tools import attribution, mia_core, paths, studio, workspace
from tools.audio_tracks import render_track
from tools.composition import AudioExecutionTrack
from tools.timemap import TimeMap

from test_microphone_take import browser_wav
from test_recorded_audio import PROJECT, project  # noqa: F401  (fixture)
from test_review_credits import LIBRARY, call, clip, frozen, imported, role, song, subject  # noqa: F401  (fixture)
from test_voice_add import DEFERRED, keep, one_bar, take_signal
from test_workspace import sandbox, setup_master  # noqa: F401  (fixture)

CLI = {"decided_by": "Fixture owner", "channel": "cli", "human_confirmed": True}
UI = studio.STUDIO / "mia-ui"


def final(intent="private", **arguments):
    return call("output_finalize", project_id=PROJECT, intent=intent, **arguments)


def confirm(state, intent="master", decision=CLI):
    return call("output_credits_confirm", project_id=PROJECT, revision=state["revision"], intent=intent,
                fingerprint=state["fingerprint"], decision=decision)


def statuses(state):
    return {entry["subject"]: entry["status"] for entry in state["contributions"]}


def stored():
    return json.loads((paths.project_dir(PROJECT) / "Attribution/attribution.json").read_text())


def test_one_confirmation_covers_the_applicable_originals_of_a_render(song):
    spec, voice, library, tracks, clips = song
    unrendered = final("master")
    assert unrendered["render"] is None and [entry["kind"] for entry in unrendered["requirements"]][0] == "render"
    with pytest.raises(ValueError, match="Render the song first"):
        confirm(unrendered)
    studio.render_project(studio.load(PROJECT))
    score = frozen(spec)

    private = final()
    assert private["ready"] and private["requirements"] == [] and private["blockers"] == []
    assert statuses(private) == {"project": "outstanding", voice["id"]: "outstanding"}
    assert private["contributors"] == [{"name": "Fixture Owner", "roles": ["creator", "performer"],
                                        "subjects": ["project", voice["id"]]}]
    # The library sample is an exception: its stated creator is listed, never confirmed or claimed for the owner.
    [exception] = private["exceptions"]
    assert exception["subject"] == library["id"] and exception["material"] == "external"
    assert exception["credits"] == {"creator": "Fixture Library"}
    assert exception["permissions"]["restrictions"] == ["no-redistribute"]

    master = final("master")
    assert not master["ready"] and [(entry["kind"], entry["subject"]) for entry in master["requirements"]] == [
        ("confirm", "project"), ("confirm", voice["id"])]
    with pytest.raises(ValueError, match="agent cannot confirm"):
        confirm(master, decision={"decided_by": "Claude", "channel": "agent", "human_confirmed": False})
    with pytest.raises(ValueError, match="changed since they were shown"):
        call("output_credits_confirm", project_id=PROJECT, revision=0, intent="master", fingerprint="0" * 64, decision=CLI)
    assert not (paths.project_dir(PROJECT) / "Attribution/attribution.json").exists()

    done = confirm(master)
    assert done["ready"] and done["revision"] == 1 and done["confirmation"]["id"] == "output-1"
    assert statuses(done) == {"project": "confirmed", voice["id"]: "confirmed"}
    record = stored()["outputs"][0]
    assert record["intent"] == "master" and record["exceptions"] == [library["id"]]
    assert record["subjects"][voice["id"]] == {"sha256": voice["sha256"],
                                               "credits": {"creator": "Fixture Owner", "performer": "Fixture Owner"}}
    # The one confirmation confirmed the owner's credits; the exception's credits stay as the asset states them.
    credits = call("credits_inspect", project_id=PROJECT)
    assert role(credits, voice["id"], "creator")["status"] == "confirmed"
    assert role(credits, library["id"], "creator")["status"] == "suggested"
    assert subject(credits, voice["id"])["permissions"]["status"] == "unresolved"
    # Confirming again records nothing new; credits never touch the score, the audio or their rights.
    assert confirm(final("master"))["revision"] == 1 and len(stored()["outputs"]) == 1
    assert frozen(spec) == score


def test_unchanged_material_is_reused_and_changed_material_invalidates_only_what_it_affects(song):
    spec, voice, library, tracks, clips = song
    studio.render_project(studio.load(PROJECT))
    confirm(final("master"))
    # A new render of the same material: nothing is outstanding and nothing is asked again.
    mia_core.dispatch("composition_apply", {"project_id": PROJECT, "revision": studio.sha(spec),
                                            "steps": [clip(library, tracks["Library"], 3, new=False)]})
    studio.render_project(studio.load(PROJECT))
    reused = final("master")
    assert reused["ready"] and reused["confirmation"] is None
    assert statuses(reused) == {"project": "reused", voice["id"]: "reused"}

    # An edited take replaces the original one: only the new material is outstanding.
    edited = imported({**DEFERRED, "method": "original"}, 1.0, "Voice take edit", 247)
    for entry in json.loads(spec.read_text())["audio_clips"]:
        if entry["asset"] == voice["id"]:
            mia_core.dispatch("audio_clip_remove", {"project_id": PROJECT, "revision": studio.sha(spec), "clip_id": entry["id"]})
    mia_core.dispatch("composition_apply", {"project_id": PROJECT, "revision": studio.sha(spec),
                                            "steps": [clip(edited, tracks["Voice"], 0, new=False)]})
    studio.render_project(studio.load(PROJECT))
    changed = final("master")
    assert statuses(changed) == {"project": "reused", edited["id"]: "outstanding"}
    assert [(entry["kind"], entry["subject"]) for entry in changed["requirements"]] == [("confirm", edited["id"])]
    assert statuses(confirm(changed)) == {"project": "confirmed", edited["id"]: "confirmed"}

    # A confirmation recorded for other bytes of an asset no longer applies; the history keeps it.
    registry = paths.project_dir(PROJECT) / "Assets/Audio/registry.json"
    records = json.loads(registry.read_text())
    for record in records:
        if record["id"] == edited["id"]:
            record["sha256"] = "f" * 64
    registry.write_text(json.dumps(records))
    state = call("credits_inspect", project_id=PROJECT)
    assert role(state, edited["id"], "creator")["status"] == "suggested"
    assert any(entry["subject"] == edited["id"] for entry in stored()["confirmations"])


def test_an_export_is_refused_while_a_source_restricts_it_and_credits_cannot_clear_that(song):
    spec, voice, library, tracks, clips = song
    studio.render_project(studio.load(PROJECT))
    export = final("export")
    assert not export["ready"]
    assert {entry["subject"]: entry["reason"] for entry in export["blockers"]} == {
        voice["id"]: "The permissions of Voice take are unresolved; an export needs them recorded",
        library["id"]: "Library hit does not permit redistribution"}
    with pytest.raises(ValueError, match="This export output is refused"):
        confirm(export, intent="export")
    assert not (paths.project_dir(PROJECT) / "Attribution/attribution.json").exists()
    # Confirming the same credits for a master leaves the permissions exactly as recorded: the export stays refused.
    registry = frozen(spec)[1]
    confirm(final("master"))
    assert frozen(spec)[1] == registry
    after = final("export")
    assert [entry["subject"] for entry in after["blockers"]] == [entry["subject"] for entry in export["blockers"]]
    assert all(entry["status"] == "reused" or entry["status"] == "confirmed" for entry in after["contributions"])
    with pytest.raises(ValueError, match="refused"):
        confirm(after, intent="export")


def test_program_193_from_an_empty_profile_to_one_confirmation(project, tmp_path, monkeypatch):  # noqa: F811
    monkeypatch.setattr(paths, "STATE", tmp_path / "state")
    one_bar(project)
    # Record → Add to Arrangement: the 8.81 s take is kept with nothing declared and placed at bar 1, the song grows.
    signal = take_signal()
    take = keep(browser_wav(signal))
    steps = [{"action": "section_append", "args": {"name": take["name"], "duration": 12}},
             {"action": "audio_clip_add", "args": {"new_track": take["name"], "asset": take["id"], "sha256": take["sha256"],
                                                   "source_rate": 48_000, "source_start": 0, "source_end": take["frames"],
                                                   "start": 0, "repeats": 1}}]
    placed = mia_core.dispatch("composition_apply", {"project_id": PROJECT, "revision": studio.sha(project), "steps": steps})
    p = studio.load(PROJECT)
    track = next(t for t in p.tracks if isinstance(t, AudioExecutionTrack))
    heard = render_track(p, track, TimeMap.of(p).seconds(p.beats))
    np.testing.assert_allclose(heard[0, :take["frames"]], signal, atol=4 / 8_388_608)
    # Undo, reopen the project and place the kept take again.
    mia_core.dispatch("composition_undo", {"project_id": PROJECT, "revision": placed["revision"]})
    assert not studio.load_source(PROJECT).audio_clips and attribution.credits_inspect(PROJECT)["revision"] == 0
    mia_core.dispatch("composition_apply", {"project_id": PROJECT, "revision": studio.sha(project), "steps": steps})
    reopened = studio.load_source(PROJECT)
    assert [entry.asset for entry in reopened.audio_clips] == [take["id"]] and reopened.beats == 16
    # Layer an original part and one external sample.
    layer = imported({**DEFERRED, "method": "original"}, 2.0, "Hum layer", 262)
    sample = imported(LIBRARY, .5, "Library hit", 330)
    mia_core.dispatch("composition_apply", {"project_id": PROJECT, "revision": studio.sha(project),
                                            "steps": [clip(layer, "Hum", 4), clip(sample, "Library", 8)]})
    studio.render_project(studio.load(PROJECT))
    # Review: the person's own takes are applicable originals, the sample is an exception. Nothing resolves yet.
    review = call("output_credits", project_id=PROJECT)
    assert sorted(review["groups"]["unresolved"]) == sorted(["project", take["id"], layer["id"]])
    master = final("master")
    assert {entry["kind"] for entry in master["requirements"]} == {"credit"}
    with pytest.raises(ValueError, match="No credit resolves"):
        confirm(master)
    # Credits are entered once, in the profile, and confirmed once for this output.
    attribution.creator_profile_edit(0, {"creator": "Fixture Owner"})
    done = confirm(final("master"))
    assert done["ready"] and set(statuses(done).values()) == {"confirmed"}
    assert [entry["subject"] for entry in done["exceptions"]] == [sample["id"]]
    [owner] = done["contributors"]
    assert owner["name"] == "Fixture Owner" and owner["roles"] == ["creator"]
    assert sorted(owner["subjects"]) == sorted(["project", take["id"], layer["id"]])
    # Unresolved permissions were not cleared silently: the takes stay deferred and an export stays refused.
    state = call("credits_inspect", project_id=PROJECT)
    assert subject(state, take["id"])["permissions"]["status"] == "unresolved"
    assert {entry["subject"] for entry in final("export")["blockers"]} == {take["id"], layer["id"], sample["id"]}


def test_a_master_records_its_output_credits_and_keeps_its_checks(sandbox, monkeypatch):  # noqa: F811
    p, f = setup_master(sandbox, monkeypatch)
    result = workspace.promote_master(p, f)
    record = json.loads((Path(result["canonical"]) / "acceptance.json").read_text())
    assert record["release_approved"] is False
    assert record["credits"]["confirmation"] is None and record["credits"]["outstanding"]


def test_review_offers_one_confirmation_for_the_output():
    source = (UI / "review-credits.js").read_text()
    for marker in ("output_finalize", "output_credits_confirm", "data-final-intent", "data-final-confirm",
                   "data-final-requirement", "data-final-blocker", "human_confirmed"):
        assert marker in source, marker
