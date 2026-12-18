# SPDX-License-Identifier: GPL-3.0-or-later
"""Deferred attribution: optional profile and project defaults become suggestions; confirmed credits never move."""
import io
import json

import numpy as np
import pytest
import soundfile as sf

from tools import attribution, audio_assets, mia_core, paths, studio
from tools.operations import TRANSPORT, get

from tests.test_recorded_audio import PROJECT, RIGHTS, place, project, resource  # noqa: F401  (fixture)

OWN = {**RIGHTS, "creator": "Fixture Performer", "license": "Self-recorded; all rights reserved by the creator",
       "commercial": False, "redistribute": False}
EXTERNAL = {**RIGHTS, "creator": "Fixture Library", "method": "authorized-local-file", "source": "Synthetic library",
            "attribution": "Fixture Library (CC0)"}
HUMAN = {"decided_by": "Fixture owner", "channel": "cli", "human_confirmed": True}


def call(name, **arguments):
    result = mia_core.dispatch(name, arguments)
    get(name).result.model_validate(result)
    return result


def take(rights, frequency):
    t = np.arange(24_000) / 48_000
    stream = io.BytesIO()
    sf.write(stream, (.3 * np.sin(2 * np.pi * frequency * t))[:, None], 48_000, format="WAV", subtype="PCM_24")
    data = stream.getvalue()
    return audio_assets.import_recording(PROJECT, f"take-{frequency}.wav", io.BytesIO(data), len(data), rights)


@pytest.fixture
def material(project, tmp_path, monkeypatch):  # noqa: F811
    monkeypatch.setattr(paths, "STATE", tmp_path / "state")
    own, external = take(OWN, 220), take(EXTERNAL, 330)
    return project, own, external


def subject(state, identity):
    return next(entry for entry in state["subjects"] if entry["id"] == identity)


def role(state, identity, name):
    return next(item for item in subject(state, identity)["items"] if item["role"] == name)


def frozen(spec):
    folder = paths.project_dir(PROJECT)
    return spec.read_bytes(), (folder / "Assets/Audio/registry.json").read_bytes()


def test_without_a_profile_existing_projects_resolve_without_writing(material, tmp_path):
    spec, own, external = material
    before = frozen(spec)
    profile = call("creator_profile_inspect")
    assert profile == {"schema": "mia.creator-profile/1", "revision": 0, "roles": list(attribution.ROLES),
                       "values": {}, "scope": "machine-local"}
    state = call("credits_inspect", project_id=PROJECT)
    assert state["revision"] == 0 and state["defaults"] == {} and state["historical"] == []
    assert {item["status"] for item in subject(state, "project")["items"]} == {"unresolved"}
    assert role(state, own["id"], "creator") == {"role": "creator", "status": "suggested", "value": "Fixture Performer",
                                                 "origin": "asset", "suggestion": {"value": "Fixture Performer", "origin": "asset"},
                                                 "differs": False}
    assert role(state, own["id"], "performer")["status"] == "unresolved"
    assert subject(state, own["id"])["own"] and not subject(state, external["id"])["own"]
    assert subject(state, own["id"])["permissions"] == {"status": "recorded", "license": OWN["license"],
                                                        "clearance": "private-use-review",
                                                        "restrictions": ["no-commercial", "no-redistribute"]}
    provenance = subject(state, external["id"])["provenance"]
    assert provenance["source"] == "Synthetic library" and provenance["acquired"] == "2026-01-01"
    assert provenance["attribution"] == "Fixture Library (CC0)" and provenance["lineage"] == []
    assert state["summary"]["unresolved_permissions"] == 0
    assert frozen(spec) == before
    assert not (paths.project_dir(PROJECT) / "Attribution").exists() and not (tmp_path / "state").exists()


def test_profile_and_project_defaults_suggest_only_for_own_material(material):
    spec, own, external = material
    before = frozen(spec)
    profile = call("creator_profile_edit", revision=0, values={"creator": " Fixture Owner ", "composer": "Fixture Owner",
                                                                "performer": "Fixture Owner", "language": "en"})
    assert profile["revision"] == 1 and profile["values"]["creator"] == "Fixture Owner"
    state = call("credits_inspect", project_id=PROJECT)
    assert role(state, "project", "composer") == {**role(state, "project", "composer"), "status": "suggested",
                                                  "value": "Fixture Owner", "origin": "profile"}
    # Explicit asset data wins over every default; defaults never claim external material.
    assert role(state, own["id"], "creator")["value"] == "Fixture Performer"
    assert role(state, own["id"], "performer")["origin"] == "profile"
    assert role(state, external["id"], "creator")["origin"] == "asset"
    assert role(state, external["id"], "composer")["status"] == "unresolved"

    state = call("credit_settings_edit", project_id=PROJECT, revision=0,
                 defaults={"composer": "Project Composer", "material_description": "Synthetic song"},
                 items={external["id"]: {"composer": "Library Composer"}})
    assert state["revision"] == 1 and state["exceptions"] == {external["id"]: {"composer": "Library Composer"}}
    assert role(state, "project", "composer")["origin"] == "project"
    assert role(state, own["id"], "material_description")["value"] == "Synthetic song"
    assert role(state, external["id"], "composer") == {**role(state, external["id"], "composer"),
                                                       "value": "Library Composer", "origin": "item"}
    assert role(state, external["id"], "language")["status"] == "unresolved"

    with pytest.raises(ValueError, match="states its own creator"):
        call("credit_settings_edit", project_id=PROJECT, revision=1, items={own["id"]: {"creator": "Someone else"}})
    with pytest.raises(ValueError, match="Unknown project audio asset"):
        call("credit_settings_edit", project_id=PROJECT, revision=1, items={"recording-" + "0" * 64: {"composer": "X"}})
    with pytest.raises(ValueError, match="Attribution changed"):
        call("credit_settings_edit", project_id=PROJECT, revision=0, defaults={"producer": "Late"})
    with pytest.raises(ValueError, match="Invalid arguments"):
        call("credit_settings_edit", project_id=PROJECT, revision=1, defaults={"rights": "cleared"})
    with pytest.raises(ValueError, match="1 to 35 characters"):
        call("credit_settings_edit", project_id=PROJECT, revision=1, defaults={"language": "x" * 36})
    cleared = call("credit_settings_edit", project_id=PROJECT, revision=1, defaults={"composer": None},
                   items={external["id"]: {"composer": None}})
    assert cleared["exceptions"] == {} and role(cleared, "project", "composer")["origin"] == "profile"
    assert frozen(spec) == before


def test_confirmed_credits_survive_profile_changes_and_are_never_rewritten(material, monkeypatch):
    spec, own, external = material
    call("creator_profile_edit", revision=0, values={"composer": "First Name"})
    with pytest.raises(ValueError, match="agent cannot"):
        call("credits_confirm", project_id=PROJECT, revision=0,
             items=[{"subject": "project", "role": "composer", "value": "First Name"}],
             decision={"decided_by": "Claude", "channel": "agent", "human_confirmed": False})
    with pytest.raises(ValueError, match="unresolved"):
        call("credits_confirm", project_id=PROJECT, revision=0,
             items=[{"subject": "project", "role": "producer", "value": "Anyone"}], decision=HUMAN)
    with pytest.raises(ValueError, match="now resolves to 'First Name'"):
        call("credits_confirm", project_id=PROJECT, revision=0,
             items=[{"subject": "project", "role": "composer", "value": "Other"}], decision=HUMAN)
    with pytest.raises(ValueError, match="browser decision cannot arrive"):
        call("credits_confirm", project_id=PROJECT, revision=0,
             items=[{"subject": "project", "role": "composer", "value": "First Name"}],
             decision={**HUMAN, "channel": "browser"})
    state = call("credits_confirm", project_id=PROJECT, revision=0, decision=HUMAN, items=[
        {"subject": "project", "role": "composer", "value": "First Name"},
        {"subject": own["id"], "role": "creator", "value": "Fixture Performer"}])
    assert state["revision"] == 1 and state["summary"]["confirmed"] == 2
    stored = json.loads((paths.project_dir(PROJECT) / "Attribution/attribution.json").read_text())
    first = stored["confirmations"][0]
    assert first["origin"] == "profile" and first["decision"]["human_confirmed"] and first["decision"]["channel"] == "cli"
    assert first["composition_revision"] == studio.sha(spec)
    assert stored["confirmations"][1]["asset_sha256"] == own["sha256"]

    call("creator_profile_edit", revision=1, values={"composer": "Changed Name"})
    after = call("credits_inspect", project_id=PROJECT)
    assert role(after, "project", "composer") == {"role": "composer", "status": "confirmed", "value": "First Name",
                                                  "origin": "confirmed",
                                                  "suggestion": {"value": "Changed Name", "origin": "profile"},
                                                  "differs": True}
    assert json.loads((paths.project_dir(PROJECT) / "Attribution/attribution.json").read_text()) == stored
    # Confirming the new value appends; the earlier confirmation stays in the history.
    again = call("credits_confirm", project_id=PROJECT, revision=1, decision=HUMAN,
                 items=[{"subject": "project", "role": "composer", "value": "Changed Name"}])
    history = json.loads((paths.project_dir(PROJECT) / "Attribution/attribution.json").read_text())["confirmations"]
    assert [entry["value"] for entry in history] == ["First Name", "Fixture Performer", "Changed Name"]
    assert role(again, "project", "composer")["value"] == "Changed Name"
    unchanged = call("credits_confirm", project_id=PROJECT, revision=2, decision=HUMAN,
                     items=[{"subject": "project", "role": "composer", "value": "Changed Name"}])
    assert unchanged["revision"] == 2


def test_provenance_follows_transformations_and_references_across_edits(material):
    spec, own, external = material
    sample = mia_core.dispatch("audio_transform", {**resource(own), "name": "Reversed take", "recipe": {
        "start": 0, "end": 12_000, "steps": [{"op": "reverse"}, {"op": "gain", "db": -3}]}})
    placed = place(spec, sample, source_start=0, source_end=sample["frames"], start=0)["changed"]
    call("credits_confirm", project_id=PROJECT, revision=0, decision=HUMAN,
         items=[{"subject": sample["id"], "role": "creator", "value": "Fixture Performer"}])
    state = call("credits_inspect", project_id=PROJECT)
    derived = subject(state, sample["id"])
    assert derived["kind"] == "audio-recipe" and derived["own"]
    assert derived["permissions"]["restrictions"] == ["no-commercial", "no-redistribute"]
    assert derived["provenance"]["lineage"] == [own["id"]]
    assert derived["provenance"]["transformations"] == [{"asset": sample["id"], "kind": "audio-recipe",
                                                          "steps": ["reverse", "gain"]}]
    assert derived["provenance"]["references"] == [{"kind": "audio-clip", "clip": placed["id"], "track": placed["track"]}]
    # Removing the placement is a score edit; the asset, its provenance and its confirmed credit remain.
    mia_core.dispatch("audio_clip_remove", {"project_id": PROJECT, "revision": studio.sha(spec), "clip_id": placed["id"]})
    after = subject(call("credits_inspect", project_id=PROJECT), sample["id"])
    assert after["provenance"]["references"] == [] and after["provenance"]["lineage"] == [own["id"]]
    assert next(item for item in after["items"] if item["role"] == "creator")["status"] == "confirmed"


def test_unresolved_permissions_stay_unresolved_and_history_is_kept(material, monkeypatch):
    spec, own, external = material
    registry = paths.project_dir(PROJECT) / "Assets/Audio/registry.json"
    records = json.loads(registry.read_text())
    for record in records:
        if record["id"] == external["id"]:
            record["rights"].pop("redistribute")
    registry.write_text(json.dumps(records))
    state = call("credits_inspect", project_id=PROJECT)
    assert subject(state, external["id"])["permissions"]["status"] == "unresolved"
    assert state["summary"]["unresolved_permissions"] == 1
    with pytest.raises(ValueError, match="Invalid arguments"):
        call("credits_confirm", project_id=PROJECT, revision=0, decision=HUMAN,
             items=[{"subject": external["id"], "role": "redistribute", "value": "yes"}])
    call("credits_confirm", project_id=PROJECT, revision=0, decision=HUMAN,
         items=[{"subject": external["id"], "role": "creator", "value": "Fixture Library"}])
    assert call("credits_inspect", project_id=PROJECT)["summary"]["unresolved_permissions"] == 1

    file = paths.project_dir(PROJECT) / "Attribution/attribution.json"
    stored = json.loads(file.read_text())
    stored["confirmations"].append({**stored["confirmations"][0], "subject": "recording-" + "f" * 64})
    file.write_text(json.dumps(stored))
    assert [entry["subject"] for entry in call("credits_inspect", project_id=PROJECT)["historical"]] == ["recording-" + "f" * 64]

    monkeypatch.setattr(attribution, "PROTECTED", {PROJECT})
    assert call("credits_inspect", project_id=PROJECT)["protected"]
    with pytest.raises(ValueError, match="protected"):
        call("credit_settings_edit", project_id=PROJECT, revision=1, defaults={"producer": "Anyone"})


def test_attribution_operations_are_declared_outside_the_score():
    for name in ("creator_profile_edit", "credit_settings_edit", "credits_confirm"):
        assert get(name).effect.value == "attribution" and get(name).contract == "complete"
    assert get("credits_inspect").effect.value == "read" and get("creator_profile_inspect").effect.value == "read"
    assert "unknown-project" not in [kind["kind"] for kind in get("creator_profile_edit").describe(True)["failures"]]
    assert TRANSPORT.get() == "in-process"
