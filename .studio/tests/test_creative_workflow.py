# SPDX-License-Identifier: GPL-3.0-or-later
"""Integrated creative workflows (Mia 0.14) on original synthetic material, through typed Core operations only.

Each test starts from an empty v2 draft created by the `create` operation, the way a person starts, and crosses the
existing subsystems in one project: native Instruments, Patterns and Clips, Musical Time, Performances, Productions,
rendering, Review, a recording's transcription Proposal and a spoken phrase with retained takes. The refusals met on
the way must say what to do in words."""
import io
import json
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from tools import analysis, audio_assets, mastering, mia_review, paths, stem_monitor, studio, workspace
from tools.mia_core import dispatch

import acoustic_fixtures as fx
from native_fixtures import g1_lead, g2_poly

PROJECT = "WF-SYNTH"
AGENT = {"source": "agent", "agent": "creative-workflow-test"}
MELODY = [{"kind": "note", "beat": b, "duration": .9, "key": k, "velocity": 90}
          for b, k in enumerate([60, 62, 64, 67, 69, 67, 64, 62])]
CHORDS = [{"kind": "note", "beat": b, "duration": 4, "key": k, "velocity": 70}
          for b, keys in ((0, (48, 55, 64)), (4, (53, 57, 65))) for k in keys]


@pytest.fixture
def draft(tmp_path, monkeypatch):
    (tmp_path / ".studio").symlink_to(studio.STUDIO, target_is_directory=True)
    for module in (paths, studio):
        monkeypatch.setattr(paths, "WORKSPACE", tmp_path)
    monkeypatch.setattr(paths, "STUDIO", tmp_path / "isolated-cache")
    monkeypatch.setattr(paths, "CACHE", (tmp_path / "isolated-cache") / ".cache")
    monkeypatch.setattr(studio, "STUDIO", tmp_path / ".studio")
    monkeypatch.setenv("MIA_RUNTIME_ROOT", str(tmp_path / "runtime"))
    created = dispatch("create", {"id": PROJECT, "title": "Workflow synthetic", "kind": "composition", "schema_version": 2})
    assert created["project"] == PROJECT
    return tmp_path


def act(operation, **args):
    revision = dispatch("composition_inspect", {"project_id": PROJECT})["revision"]
    return dispatch(operation, {"project_id": PROJECT, "revision": revision, **args})


def score():
    return dispatch("composition_inspect", {"project_id": PROJECT})["project"]


def render(monkeypatch, label, performance=None):
    monkeypatch.setattr(paths, "RUN", label)
    project = studio.load(PROJECT, performance)
    studio.render_project(project, performance=performance)
    return label


def compose():
    """Two native Instruments on two Tracks and two Patterns, placed after the arrangement is extended."""
    dispatch("graph_save", {"project_id": PROJECT, "graph_id": "lead", "name": "Lead", "graph": g1_lead()})
    dispatch("graph_save", {"project_id": PROJECT, "graph_id": "poly", "name": "Poly", "graph": g2_poly()})
    lead = act("native_instrument_create", graph_id="lead", owner_id=PROJECT, name="Lead", voices=1,
               binding={"policy": "legato"})["changed"]["id"]
    pads = act("native_instrument_create", graph_id="poly", owner_id=PROJECT, name="Pads", voices=6)["changed"]["id"]
    lead_track = act("instrument_track_create", instrument_id=lead, changes={"name": "Lead"})["changed"]["id"]
    pad_track = act("instrument_track_create", instrument_id=pads, changes={"name": "Pads"})["changed"]["id"]
    motif = act("pattern_create", name="Motif", duration=8, events=MELODY)["changed"]["id"]
    chords = act("pattern_create", name="Chords", duration=8, events=CHORDS)["changed"]["id"]
    return {"lead": lead_track, "pads": pad_track, "motif": motif, "chords": chords}


def test_a_draft_becomes_a_rendered_delivery_candidate(draft, monkeypatch):
    material = compose()
    before = score()
    # The new draft is four beats long: placing an eight-beat Pattern says how to continue, without pydantic framing.
    with pytest.raises(ValueError) as refused:
        act("clip_place", pattern=material["motif"], track=material["lead"], start=0)
    message = str(refused.value)
    assert "would end at beat 8" in message and "append a Section" in message
    assert "validation error" not in message and "pydantic" not in message
    assert score() == before                                    # nothing was written

    act("section_append", name="A", duration=12)
    act("section_append", name="B", duration=16)
    first = act("clip_place", pattern=material["motif"], track=material["lead"], start=0)["changed"]["id"]
    act("clip_place", pattern=material["motif"], track=material["lead"], start=8)
    for start in (0, 8):
        act("clip_place", pattern=material["chords"], track=material["pads"], start=start)

    # Musical Time: the ramp's arrival first (a ramp cannot start at the last point, and the refusal says so).
    with pytest.raises(ValueError, match="Set the tempo point where the ramp arrives first"):
        act("tempo_point_set", beat=8, bpm=104, transition="linear")
    act("tempo_point_set", beat=16, bpm=120)
    act("tempo_point_set", beat=8, bpm=104, transition="linear")
    act("meter_point_set", beat=16, numerator=3, denominator=4)
    assert dispatch("time_describe", {"project_id": PROJECT})["map"]["kind"] == "piecewise"

    # A Performance and a Production, selected; the Composition is untouched by both.
    composed = score()
    performance = act("performance_create", name="Gentle")["changed"]["id"]
    act("directive_add", performance_id=performance, directive={
        "target": {"kind": "clip", "clip": first}, "parameter": "dynamics.level", "value": {"mark": "pp"},
        "provenance": AGENT})
    status = dispatch("performance_status", {"project_id": PROJECT, "performance_id": performance})
    assert [d["outcome"] for d in status["directives"]] == ["applied"] and status["renderable"]
    production = act("production_create", name="Wide", derive="legacy")["changed"]["id"]
    act("production_select", production_id=production)
    act("performance_select", performance_id=performance)
    after = score()
    assert after["patterns"] == composed["patterns"] and after["clips"] == composed["clips"]

    # Render the selection, and the neutral interpretation as an alternative that changes no selection. A legato
    # lead whose release outlasts the gap between notes renders (it was refused before 0.14).
    selected = render(monkeypatch, "selected")
    neutral = render(monkeypatch, "neutral", performance="neutral")
    renders = {r["run"]: r for r in dispatch("production_review", {"project_id": PROJECT})["renders"]}
    assert renders[selected]["current"] and not renders[neutral]["current"]
    assert renders[neutral]["outdated"] == ["another Performance is selected"]
    assert renders[selected]["production"]["id"] == renders[neutral]["production"]["id"] == production
    stems = [sf.read(paths.audio_path(studio.load(PROJECT), f"{name}.wav"), always_2d=True)[0]
             for name in (material["lead"], material["pads"])]
    assert all(np.isfinite(s).all() and np.abs(s).max() > 1e-3 for s in stems)

    # Without a run, Mixer monitoring, the master report and passage audition use the current render (0.14).
    monkeypatch.setattr(paths, "RUN", None)
    monitored = stem_monitor.manifest(PROJECT)
    assert monitored["run"] == selected and {s["id"] for s in monitored["stems"]} >= {material["lead"], material["pads"]}
    report = mastering.report(PROJECT)
    assert report["run"] == selected and report["available"] and report["current"]
    assert mia_review.default_run(studio.load(PROJECT), neutral) == neutral          # an explicit run is kept

    # A delivery candidate is not an accepted Master: promotion needs an explicit human acceptance record.
    with pytest.raises(ValueError, match="human acceptance"):
        workspace.promote_master(studio.load(PROJECT), None)
    assert workspace.list_masters() == []

    # Undo and redo are new revisions; the redone source equals the rendered one, so the render stays current.
    revision = score()["revision"]
    act("composition_undo")
    assert score().get("selected_performance") is None           # undo reverses the last edit only
    act("composition_redo")
    assert score()["revision"] == revision + 2
    assert dispatch("project", {"project_id": PROJECT})["current_candidate"]["run"] == selected


def test_a_recording_becomes_score_material_through_an_explicit_decision(draft, monkeypatch):
    material = compose()
    act("section_append", name="A", duration=28)
    played = [(.02, .23, 60), (.51, .2, 62), (1.03, .45, 64), (1.49, .22, 65), (2.0, .9, 67)]
    y, _ = fx.melody(played, tail=.5)
    data = fx.wav(y)
    record = audio_assets.import_recording(PROJECT, "phrase.wav", io.BytesIO(data), len(data), fx.RIGHTS)
    subject = {"kind": "asset", "id": record["id"], "expected": record["sha256"]}
    observation = analysis.run(PROJECT, "note-candidates", subject=subject)["observation"]
    assert observation["status"] == "ok" and observation["category"] == "estimated"
    tempo = analysis.run(PROJECT, "tempo-candidates", subject=subject)["observation"]
    assert tempo["category"] == "estimated"                    # estimated, never adopted as the project tempo

    before = score()
    proposal = act("transcription_proposal_generate", observation_id=observation["id"], track_id=material["lead"],
                   anchor_beat=16, grids=["1/8"])["proposal"]
    assert score() == before                                    # a Proposal is inert
    offered = {a["id"]: a for a in proposal["alternatives"] if a["status"] == "offered"}
    assert {"measured", "quantized-1-8"} <= set(offered) and proposal["limits"]
    measured = offered["measured"]["placements"]
    assert [p["key"] for p in measured] == [60, 62, 64, 65, 67]
    assert all(p["displacement_beats"] == 0 for p in measured)        # measured timing is kept exactly

    applied = act("proposal_apply", proposal_id=proposal["id"], alternative_id="measured",
                  decision={"decided_by": "creative-workflow-test", "channel": "agent"})
    clip = next(c for c in applied["project"]["clips"] if c["start"] == 16)
    assert clip["track"] == material["lead"]
    decision = dispatch("proposal_inspect", {"project_id": PROJECT, "proposal_id": proposal["id"]})["decisions"][-1]
    assert decision["kind"] == "applied" and decision["human_confirmed"] is False
    act("composition_undo")
    assert not any(c["start"] == 16 for c in score()["clips"])
    act("composition_redo")

    # The recording itself on an Audio Track: past the end the refusal names the end and the remedy.
    clip_args = {"asset": record["id"], "sha256": record["sha256"], "source_rate": record["sample_rate"],
                 "source_start": 0, "source_end": record["frames"]}
    with pytest.raises(ValueError, match=r"after the end of the arrangement at beat 32: append a Section"):
        act("audio_clip_add", start=30, new_track="Recording", **clip_args)
    with pytest.raises(ValueError, match=r"Unexpected editing fields: asset_id; accepted: .*asset"):
        act("audio_clip_add", start=0, new_track="Recording", asset_id=record["id"])
    act("audio_clip_add", start=0, new_track="Recording", **clip_args)
    label = render(monkeypatch, "with-recording")
    assert dispatch("production_review", {"project_id": PROJECT})["renders"][0]["run"] == label


def test_a_spoken_phrase_keeps_its_retained_take_through_interpretation(draft, monkeypatch):
    capabilities = {item["id"]: item for item in dispatch("vocal_capabilities", {})}
    if not capabilities["espeak-ng"]["available"]:
        pytest.skip("eSpeak NG is part of the container; this environment has no speech runtime")
    compose()
    act("section_append", name="A", duration=12)
    part = act("vocal_part_create", name="Narrator", voice_profile="espeak-ng-neutral",
               phrase={"text": "Echoes return.", "language": "en", "start": 2, "duration": 3})["changed"]
    phrase = part["phrases"][0]["id"]
    audition = act("vocal_phrase_audition", phrase_id=phrase, new_take=True, retain=True)
    take = audition["retained"]["id"]
    assert audition["fits"] and score()["vocal_tracks"][0]["phrases"][0].get("retained_take") is None
    act("vocal_take_select", phrase_id=phrase, take=take)

    performance = act("performance_create", name="Breathy")["changed"]["id"]
    act("performance_select", performance_id=performance)
    act("directive_add", performance_id=performance, directive={
        "target": {"kind": "vocal-phrase", "track": part["id"], "phrase": phrase}, "parameter": "vocal.breathiness",
        "value": {"points": [{"beat": 0, "value": 30}]}, "provenance": AGENT})
    status = dispatch("performance_status", {"project_id": PROJECT, "performance_id": performance})
    (directive,) = status["directives"]
    assert directive["outcome"] == "unsupported" and "espeak-ng" in directive["reasons"][0]   # reported, not faked

    label = render(monkeypatch, "spoken")
    (retained,) = dispatch("production_review", {"project_id": PROJECT})["retained"]
    assert retained["take"] == take and retained["phrase"] == phrase
    manifest = json.loads((mia_review.review_path(studio.load(PROJECT), label) / "render.json").read_text())
    assert take in json.dumps(manifest)

    moved = act("vocal_phrase_edit", track_id=part["id"], phrase_id=phrase, changes={"start": 4})
    assert moved["project"]["vocal_tracks"][0]["phrases"][0]["retained_take"] == take
    edited = act("vocal_phrase_edit", track_id=part["id"], phrase_id=phrase, changes={"text": "Echoes fade."})
    assert edited["invalidated_takes"] == [phrase]
    history = Path(paths.project_dir(studio.load(PROJECT))) / "History/VocalTakes"
    assert any(take in item.name for item in history.iterdir())                  # the take files are kept
    assert act("composition_undo")["project"]["vocal_tracks"][0]["phrases"][0]["retained_take"] == take


def test_refusals_name_what_to_change(draft):
    with pytest.raises(ValueError, match=r"Invalid arguments for audio_instrument_create: missing a required argument: 'expected'"):
        act("audio_instrument_create", asset_id="recording-" + "0" * 64, sample_pitch={"mode": "native"})
    with pytest.raises(ValueError) as refused:
        act("pattern_create", name="Motif", duration=4, events=[{"kind": "note", "beat": 0, "duration": 1, "key": "C", "velocity": 1}])
    assert "events.0.key" in str(refused.value) and "input_value" not in str(refused.value)
    with pytest.raises(ValueError, match="Nothing to render yet"):
        studio.validate(studio.load(PROJECT))
