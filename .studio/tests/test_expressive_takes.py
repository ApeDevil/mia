# SPDX-License-Identifier: GPL-3.0-or-later
"""Intent-keyed expressive vocal takes (Mia 0.10, M1) on the synthetic DiffSinger test double.

A retained take is immutable evidence of one effective synthesis intent. Retaining never selects; selecting is
an exact-revision transaction keyed by the intent Mia computes. The neutral intent keeps its single authority
(the phrase's `retained_take`); every other intent lives in the manifest's `take_selections`."""
import pytest

from test_vocal_expression import PHRASE, act, performance, project, source, state, value_folder  # noqa: F401
from tools import composition_ops, vocal, vocal_takes
from tools.composition import execution
from tools.mia_core import dispatch
from tools.mia_review import retained_choices
from tools.performance import NEUTRAL, render_dependency
from mi_support import PROJECT

BREATH = {"points": [{"beat": 0, "value": 30}]}


def sing(project_value, phrase_id="ph-1"):
    track = next(t for t in execution(project_value).tracks if t.id == "voice-line")
    phrase = next(p for p in track.phrases if p.id == phrase_id)
    return vocal.synthesize(project_value.voices[0], phrase, tempo=project_value.tempo, project=project_value)


def retain(project_value, phrase_id="ph-1", **provenance):
    _, info = sing(project_value, phrase_id)
    return vocal_takes.retain(project_value, info, info["wav_sha256"],
                              provenance={"phrase": phrase_id, **provenance})["id"]


def evidence(project_value):
    track = next(t for t in execution(project_value).tracks if t.id == "voice-line")
    _, rows = vocal.render_track(track, project_value.voices[0], project_value.tempo, 40, project=project_value)
    return {row["phrase"]: row for row in rows}


def strip(manifest):
    return {key: value for key, value in manifest.items() if key not in ("revision", "journal")}


def history():
    return sorted((p.name, p.read_bytes()) for p in (value_folder() / "History/VocalTakes").iterdir())


def test_an_expressive_take_is_retained_selected_and_replayed_without_synthesis(project):
    identity, (directive,) = performance((PHRASE, "vocal.breathiness", BREATH))
    take = retain(source(), performance=identity, directives=[directive])
    assert state()["project"].get("take_selections") is None          # retaining never selects
    meta = vocal_takes.metadata(source(), take)
    assert meta["provenance"] == {"phrase": "ph-1", "performance": identity, "directives": [directive]}

    selected = act("vocal_take_select", phrase_id="ph-1", take=take)
    _, intent, neutral = composition_ops.take_intents(source(), "ph-1")
    assert intent != neutral and selected["project"]["take_selections"] == [
        {"phrase": "ph-1", "intent": intent, "take": take}]
    assert all(p.get("retained_take") is None for p in selected["project"]["vocal_tracks"][0]["phrases"])

    renders = len(project)
    rows = evidence(source())
    assert rows["ph-1"]["retained_take"] == take and rows["ph-1"]["take_selection"] == {"intent": intent, "take": take}
    assert len(project) == renders + 1                                  # only ph-2 is sung; ph-1 is replayed
    wav, _, _ = vocal_takes.load(source(), take, intent)
    assert vocal_takes.digest(wav) == meta["wav_sha256"]

    inspected = dispatch("vocal_take_inspect", {"project_id": PROJECT, "phrase_id": "ph-1", "take": take})
    assert inspected["compatible"] and inspected["selected"] and inspected["provenance"]["performance"] == identity


def test_the_take_follows_its_intent_and_is_never_deleted(project):
    identity, (directive,) = performance((PHRASE, "vocal.breathiness", BREATH))
    take = retain(source(), performance=identity)
    act("vocal_take_select", phrase_id="ph-1", take=take)
    files = history()

    # An unrelated instrumental directive keeps the expressive take selected and resolved.
    clip = source().clips[0].id
    act("directive_add", performance_id=identity, directive={
        "target": {"kind": "clip", "clip": clip}, "parameter": "dynamics.level", "value": {"mark": "ff"},
        "provenance": {"source": "human"}})
    assert evidence(source())["ph-1"]["retained_take"] == take

    # Changing the sung expression makes the take historical; the selection and the files remain.
    act("directive_edit", performance_id=identity, directive_id=directive, changes={"value": {"points": [{"beat": 0, "value": 60}]}})
    rows = evidence(source())
    assert rows["ph-1"].get("retained_take") != take
    assert state()["project"]["take_selections"][0]["take"] == take
    choice = next(row for row in retained_choices(execution(source())) if row["phrase"] == "ph-1")
    assert take in choice["historical"] and take not in choice["choices"]
    assert not dispatch("vocal_take_inspect", {"project_id": PROJECT, "phrase_id": "ph-1", "take": take})["compatible"]

    # Restoring the expression resolves the same take again, byte for byte.
    act("directive_edit", performance_id=identity, directive_id=directive, changes={"value": BREATH})
    assert evidence(source())["ph-1"]["retained_take"] == take

    # Removing the Performance never deletes audio; neutral renders ignore the expressive selection.
    act("performance_select", performance_id=NEUTRAL)
    act("performance_remove", performance_id=identity)
    assert "retained_take" not in evidence(source())["ph-1"]
    assert history() == files


def test_selection_is_an_exact_revision_transaction_with_undo_and_redo(project):
    identity, _ = performance((PHRASE, "vocal.breathiness", BREATH))
    take = retain(source(), performance=identity)
    before = state()["revision"]
    with pytest.raises(ValueError, match="changed"):
        dispatch("vocal_take_select", {"project_id": PROJECT, "revision": "0" * 64, "phrase_id": "ph-1", "take": take})
    with pytest.raises(ValueError):   # the intent is computed by Mia, never supplied
        dispatch("vocal_take_select", {"project_id": PROJECT, "revision": before, "phrase_id": "ph-1",
                                       "take": take, "intent": "0" * 64})
    unselected = state()["project"]
    act("vocal_take_select", phrase_id="ph-1", take=take)
    act("composition_undo")     # a new validated revision restoring the previous content
    assert strip(state()["project"]) == strip(unselected) and state()["project"].get("take_selections") is None
    act("composition_redo")
    assert state()["project"]["take_selections"][0]["take"] == take
    act("vocal_take_unselect", phrase_id="ph-1")
    assert state()["project"].get("take_selections") is None
    act("composition_undo")
    assert state()["project"]["take_selections"][0]["take"] == take
    with pytest.raises(ValueError):
        act("vocal_take_unselect", phrase_id="ph-1", performance_id=NEUTRAL)   # nothing selected for neutral


def test_a_take_for_another_intent_is_refused_and_the_neutral_take_keeps_its_authority(project):
    neutral_take = retain(source())
    identity, _ = performance((PHRASE, "vocal.breathiness", BREATH))
    with pytest.raises(ValueError, match="different"):
        act("vocal_take_select", phrase_id="ph-1", take=neutral_take)      # selected Performance is expressive
    act("vocal_take_select", phrase_id="ph-1", take=neutral_take, performance_id=NEUTRAL)
    authored = state()["project"]
    assert authored["vocal_tracks"][0]["phrases"][0]["retained_take"] == neutral_take
    assert authored.get("take_selections") is None
    # Under the expressive Performance without a selection the neutral take is bypassed, never deleted.
    row = evidence(source())["ph-1"]
    assert row["retained_take_bypassed"]["take"] == neutral_take
    act("performance_select", performance_id=NEUTRAL)
    assert evidence(source())["ph-1"]["retained_take"] == neutral_take
    assert identity


def test_unrelated_selections_do_not_change_the_render_dependency(project):
    identity, _ = performance((PHRASE, "vocal.breathiness", BREATH))
    other, _ = performance(({"kind": "vocal-phrase", "track": "voice-line", "phrase": "ph-2"}, "vocal.breathiness", BREATH),
                           name="Other")
    act("performance_select", performance_id=identity)
    baseline = render_dependency(source())
    # A take selected for ph-2 under the other Performance is irrelevant to this Performance's render.
    act("performance_select", performance_id=other)
    take = retain(source(), "ph-2", performance=other)
    act("vocal_take_select", phrase_id="ph-2", take=take)
    act("performance_select", performance_id=identity)
    assert render_dependency(source()) == baseline
    act("performance_select", performance_id=other)
    assert render_dependency(source()) != render_dependency(source().model_copy(update={"take_selections": []}))
