# SPDX-License-Identifier: GPL-3.0-or-later
"""Vocal expression of a Performance on a synthetic DiffSinger phrase: USTX projection, outcomes, timing on
the tick grid and retained takes. The DiffSinger engine is replaced by a deterministic test double; the
native response is qualified separately on a workstation with the optional runtime."""
import copy
import hashlib
import io

import numpy as np
import pytest
import soundfile as sf

from mi_support import PROJECT, install, manifest, sung
from tools import singing, vocal, vocal_takes
from tools.composition import execution, read_project
from tools.mia_core import dispatch
from tools.performance import NEUTRAL, perform

HUMAN = {"source": "human"}


def two_phrases(value):
    value = sung(value)
    track = value["vocal_tracks"][0]
    second = copy.deepcopy(track["phrases"][0])
    second.update(id="ph-2", start=28)
    track["phrases"].append(second)
    return value


@pytest.fixture
def project(tmp_path, monkeypatch):
    install(tmp_path, monkeypatch, two_phrases(manifest()))
    engine = vocal.RENDERERS["diffsinger"]
    scores = []

    def render_native(request):
        score = singing.project_ustx(request["melody"], request["tempo"], request.get("expression"))
        scores.append(score)
        # A tone whose pitch depends on the derived score, so changed input is audible as changed audio.
        tone = 200 + int(hashlib.sha256(score.encode()).hexdigest()[:4], 16) % 400
        t = np.arange(44100) / 44100
        out = io.BytesIO()
        sf.write(out, (.2 * np.sin(2 * np.pi * tone * t)).astype("float32"), 44100, format="WAV")
        return out.getvalue()

    monkeypatch.setattr(engine, "fingerprint", lambda *_: {"engine": "diffsinger-test-double", "model": "chiaki-v1-6"})
    monkeypatch.setattr(engine, "render_native", render_native)
    return scores


def state():
    return dispatch("composition_inspect", {"project_id": PROJECT})


def act(action, **args):
    return dispatch(action, {"project_id": PROJECT, "revision": state()["revision"], **args})


def performance(*directives, name="Sung"):
    identity = act("performance_create", name=name)["changed"]["id"]
    ids = []
    for target, parameter, value in directives:
        ids.append(act("directive_add", performance_id=identity, directive={
            "target": target, "parameter": parameter, "value": value, "provenance": HUMAN})["changed"]["id"])
    act("performance_select", performance_id=identity)
    return identity, ids


PHRASE = {"kind": "vocal-phrase", "track": "voice-line", "phrase": "ph-1"}


def note(identity):
    return {"kind": "vocal-note", "track": "voice-line", "phrase": "ph-1", "note": identity}


def source():
    from tools.musical_view import source_bytes
    return read_project(source_bytes(PROJECT)[0])


def phrases(project_value):
    track = next(t for t in execution(project_value).tracks if t.id == "voice-line")
    return {p.id: p for p in track.phrases}


def requests(project_value):
    voice = project_value.voices[0]
    return {k: vocal.renderer(voice).settings(voice, p, tempo=project_value.tempo) for k, p in phrases(project_value).items()}


def test_neutral_and_instrumental_performances_keep_the_sung_request(project):
    neutral = requests(source())
    assert all("expression" not in r for r in neutral.values())
    performance((({"kind": "clip", "clip": read_project_clip()}, "dynamics.level", {"mark": "ff"})))
    assert requests(source()) == neutral


def read_project_clip():
    return source().clips[0].id


def test_curves_and_vibrato_project_to_ustx_with_reported_outcomes(project):
    _, (breath, tension, level, shake) = performance(
        (PHRASE, "vocal.breathiness", {"points": [{"beat": 0, "value": 40}]}),
        (note("v2"), "vocal.tension", {"points": [{"beat": 0, "value": -20}, {"beat": 1, "value": 60}]}),
        (PHRASE, "dynamics.curve", {"points": [{"beat": 0, "db": -6}, {"beat": 2, "db": 0}]}),
        (note("v1"), "pitch.vibrato", {"length_percent": 70, "period_ms": 160, "depth_cents": 40}),
    )
    value = source()
    performed = perform(value)
    expression = performed.vocal["voice-line"]["ph-1"]
    assert "ph-2" not in performed.vocal["voice-line"]
    # brec: held over the whole phrase. tenc: ramps in over 10 ticks before the second note (beat 1 = tick 480).
    assert expression["curves"]["brec"] == [[0, 40], [1920, 40]]
    assert expression["curves"]["tenc"] == [[470, 0], [480, -20], [960, 60], [970, 0]]
    assert expression["curves"]["dyn"] == [[0, -60], [960, 0], [1920, 0]]
    assert expression["notes"]["v1"]["vibrato"] == {"length": 70, "period": 160, "depth": 40, "in": 20, "out": 20}
    for identity in (breath, tension, level, shake):
        assert performed.statuses[identity]["outcome"] == "applied", performed.statuses[identity]
    request = requests(value)
    assert "expression" in request["ph-1"] and "expression" not in request["ph-2"]
    score = singing.project_ustx(request["ph-1"]["melody"], value.tempo, request["ph-1"]["expression"])
    assert "  - xs: [0, 1920]\n    ys: [40, 40]\n    abbr: brec\n" in score
    assert "vibrato: {length: 70.0, period: 160.0, depth: 40.0, in: 20.0, out: 20.0," in score
    # Without expression the derived score is exactly the legacy projection.
    plain = singing.project_ustx(request["ph-2"]["melody"], value.tempo)
    assert plain.endswith("  curves: []\nwave_parts: []\n")
    assert source().vocal_tracks[0].phrases[0].melody.notes[0].vibrato is None   # the score is unchanged


def test_dynamics_are_limited_to_the_renderer_range_and_reported(project):
    _, (deep,) = performance((PHRASE, "dynamics.curve", {"points": [{"beat": 0, "db": -30}]}))
    performed = perform(source())
    assert performed.vocal["voice-line"]["ph-1"]["curves"]["dyn"][0][1] == -239
    status = performed.statuses[deep]
    assert status["outcome"] == "approximated" and any("renderer range" in r for r in status["reasons"])


def test_sung_timing_rounds_to_the_tick_grid_and_refuses_impossible_timing(project):
    # 120 bpm: one tick is 1.0417 ms, so 10 ms is 9.6 ticks and rounds to 10.
    _, (late,) = performance((note("v2"), "timing.onset", {"ms": 10}))
    performed = perform(source())
    assert performed.vocal["voice-line"]["ph-1"]["notes"] == {"v2": {"position": 490, "duration": 480}}
    status = performed.statuses[late]
    assert status["outcome"] == "approximated" and any("0.42 ms" in r for r in status["reasons"])

    # Impossible sung timing is refused by the transaction, as instrumental timing is.
    with pytest.raises(ValueError, match="cannot be sung: makes sung notes overlap"):
        performance((note("v2"), "timing.onset", {"beats": -0.5}), name="Overlap")
    # A report of the same Performance read without strictness names the invalid directive.
    value = source().model_dump()
    value["performances"].append({"id": "bad", "name": "Bad", "directives": [{
        "id": "d-early", "target": note("v2"), "parameter": "timing.onset", "value": {"beats": -0.5}, "provenance": HUMAN}]})
    from tools.composition import ProjectV2
    performed = perform(ProjectV2.model_validate(value), "bad", strict=False)
    assert performed.statuses["d-early"]["outcome"] == "invalid" and "ph-1" not in performed.vocal.get("voice-line", {})
    # A melisma (one syllable over two notes) stays joined.
    melody = value["vocal_tracks"][0]["phrases"][0]["melody"]
    melody["syllables"] = melody["syllables"][:1]
    melody["notes"][1]["syllable"] = "s1"
    value["performances"][-1]["directives"] = [{"id": "d-short", "target": note("v1"), "parameter": "timing.gate",
                                                "value": {"factor": 0.5}, "provenance": HUMAN}]
    performed = perform(ProjectV2.model_validate(value), "bad", strict=False)
    assert "separates the notes of a melisma" in performed.statuses["d-short"]["reasons"]

    _, (shorter,) = performance((PHRASE, "timing.gate", {"factor": 0.5}), name="Short")
    performed = perform(source())
    assert performed.vocal["voice-line"]["ph-1"]["notes"]["v1"] == {"position": 0, "duration": 240}
    assert performed.statuses[shorter]["outcome"] == "applied"


def test_vocal_expression_on_a_spoken_voice_is_unsupported(project):
    value = state()["project"]
    value["voices"][0].update(renderer="espeak-ng", profile="neutral")
    phrase = value["vocal_tracks"][0]["phrases"][0]
    phrase.update(delivery="spoken")
    phrase.pop("melody")
    from tools.composition import ProjectV2
    project_value = ProjectV2.model_validate({**value, "vocal_tracks": [{**value["vocal_tracks"][0], "phrases": [phrase]}],
                                              "performances": [{"id": "p1", "name": "Spoken", "directives": [{
                                                  "id": "d1", "target": PHRASE, "parameter": "vocal.tension",
                                                  "value": {"points": [{"beat": 0, "value": 10}]}, "provenance": HUMAN}]}],
                                              "selected_performance": "p1"})
    performed = perform(project_value)
    assert performed.vocal == {} and performed.statuses["d1"]["outcome"] == "unsupported"


def test_retained_takes_stay_selected_and_only_changed_phrases_are_sung_again(project):
    value = source()
    take_ids = {}
    for phrase_id in ("ph-1", "ph-2"):
        track = next(t for t in execution(value).tracks if t.id == "voice-line")
        phrase = next(p for p in track.phrases if p.id == phrase_id)
        voice = value.voices[0]
        _, info = vocal.synthesize(voice, phrase, tempo=value.tempo, project=value)
        take_ids[phrase_id] = vocal_takes.retain(value, info, info["wav_sha256"])["id"]
        act("vocal_take_select", phrase_id=phrase_id, take=take_ids[phrase_id])
    history = sorted((p.name, p.read_bytes()) for p in (value_folder() / "History/VocalTakes").iterdir())
    renders = len(project)

    performance((PHRASE, "vocal.breathiness", {"points": [{"beat": 0, "value": 30}]}))
    current = source()
    assert {p.id: p.retained_take for p in current.vocal_tracks[0].phrases} == take_ids   # still selected
    track = next(t for t in execution(current).tracks if t.id == "voice-line")
    _, evidence = vocal.render_track(track, current.voices[0], current.tempo, 40, project=current)
    rows = {row["phrase"]: row for row in evidence}
    assert rows["ph-1"]["retained_take_bypassed"]["take"] == take_ids["ph-1"]
    assert rows["ph-1"]["performance_directives"] and "retained_take" not in rows["ph-1"]
    assert rows["ph-2"]["retained_take"] == take_ids["ph-2"] and "retained_take_bypassed" not in rows["ph-2"]
    assert len(project) == renders + 1   # only the changed phrase was synthesized
    assert sorted((p.name, p.read_bytes()) for p in (value_folder() / "History/VocalTakes").iterdir()) == history

    # Back to neutral: both retained takes are used again, byte for byte.
    act("performance_select", performance_id=NEUTRAL)
    neutral = source()
    track = next(t for t in execution(neutral).tracks if t.id == "voice-line")
    _, evidence = vocal.render_track(track, neutral.voices[0], neutral.tempo, 40, project=neutral)
    assert {row["phrase"]: row["retained_take"] for row in evidence} == take_ids
    assert len(project) == renders + 1


def value_folder():
    from tools import paths
    return paths.locate(PROJECT).parent.parent
