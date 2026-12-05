# SPDX-License-Identifier: GPL-3.0-or-later
"""Acoustic Intelligence robustness (after Mia 0.11): low bass, octave uncertainty, fast notes and tempo.

Thresholds are checked on the QUALIFICATION fixtures, which were not used to find causes or tune corrections
(tests/robustness_fixtures.py). Each check states the 0.11 value it replaced, measured on the same material."""
import numpy as np
import pytest

from acoustic_fixtures import RATE
from robustness_fixtures import SAW, metrical_matches, pitch_cases, render, tempo_cases, tempo_negatives
from robustness_report import score_notes
from tools import analysis_audio as audio

SUBJECT = {"sample_rate": RATE}


def notes(y, **parameters):
    outcome = audio.note_candidates(y, RATE, {**SUBJECT, "frames": [0, len(y)]}, audio.NoteParameters(**parameters))
    return outcome, (outcome.result or {}).get("notes") or []


def tempo(y):
    return audio.tempo_candidates(y, RATE, {**SUBJECT, "frames": [0, len(y)]}, audio.TempoParameters())


@pytest.fixture(scope="module")
def qualification():
    return pitch_cases("qualification")


@pytest.mark.parametrize("name", ["fast-legato", "fast-detached", "fast-repeated"])
def test_fast_notes_are_segmented(qualification, name):
    # 0.11: F1 0.61 (legato) and 0.44 (detached); the onset window reached back to the previous note's attack.
    y, reference, _ = qualification[name]
    outcome, found = notes(y)
    score = score_notes(reference, found)
    assert outcome.status == "ok" and score["f1"] >= .9 and score["precision"] >= .95, score


def test_sub_bass_is_voiced_with_a_longer_window(qualification):
    # 0.11: pYIN's voicing probability fell with pitch at a 93 ms frame; a pure sub-bass line was withheld on the
    # development set (mean 0.30). The low-register window restores the evidence and every note.
    y, reference, _ = qualification["bass-sub"]
    outcome, found = notes(y)
    assert outcome.status == "ok", outcome.reason
    assert outcome.result["analysis_window_seconds"] == pytest.approx(audio.LOW_REGISTER_FRAME / audio.RATE, abs=1e-3)
    assert score_notes(reference, found)["f1"] >= .9


def test_sparse_bass_is_judged_by_its_notes_not_its_rests():
    # A short-note bass that sounds a fraction of the time, with quiet tails between notes: the voicing gate is the
    # evidence of the sounding notes, not an average that also measures the rests.
    y, reference = render([(.2 + i * .8, .2, k) for i, k in enumerate([33, 33, 36, 31, 33, 38, 36, 33])], SAW, decay=4, release=.03)
    y = y + (.0005 * np.random.default_rng(3).standard_normal(len(y))).astype(np.float32)
    outcome, found = notes(y)
    assert outcome.status == "ok", (outcome.reason, outcome.result)
    assert score_notes(reference, found)["recall"] >= .85


def test_a_near_silent_residue_is_never_voiced():
    # A residue far below audibility after the phrase must not become notes.
    y, reference = render([(.2, .4, 64), (.7, .4, 67)], SAW[:6], tail=.2)
    residue = (10 ** (-140 / 20) * np.sin(2 * np.pi * 261.6 * np.arange(RATE * 3) / RATE)).astype(np.float32)
    outcome, found = notes(np.concatenate([y, residue]))
    assert [n["pitch_midi"] for n in found] == [64, 67]


def test_an_absent_fundamental_marks_the_octave_uncertain(qualification):
    # A sound with partials at f, 3f/2, 2f and 3f reads an octave low (they are harmonics of f/2). The pitch estimate is
    # kept and every such note says its octave is uncertain, naming the octave above.
    y, reference, _ = qualification["sub-octave-partial"]
    outcome, found = notes(y)
    score = score_notes(reference, found)
    assert score["octave_errors"] == len(reference)
    assert all(n.get("octave_uncertain", {}).get("alternative_pitch_midi") == n["pitch_midi"] + 12 for n in found)
    assert outcome.result["octave_uncertain_notes"] == len(found)


@pytest.mark.parametrize("name", ["bass-bright", "weak-fundamental", "fast-legato"])
def test_present_fundamentals_are_not_marked(qualification, name):
    y, _, _ = qualification[name]
    _, found = notes(y)
    assert found and not any("octave_uncertain" in n for n in found)


@pytest.fixture(scope="module")
def tempo_material():
    return tempo_cases("qualification")


def test_a_melodic_line_leads_with_its_own_pulse(tempo_material):
    # 0.11 led with an unrelated 79.9 BPM (2:3) on this 120 BPM line: a false positive.
    y, truth = tempo_material["melodic-line"]
    outcome = tempo(y)
    assert outcome.status == "ok"
    assert metrical_matches(outcome.result["beat_candidates"]["bpm"], truth) == "same"


@pytest.mark.parametrize("name", ["drums-rock", "drums-half-time", "drums-sparse", "drums-swing", "drums-drift"])
def test_a_steady_groove_leads_with_a_metrical_relative(tempo_material, name):
    y, truth = tempo_material[name]
    outcome = tempo(y)
    assert outcome.status == "ok", (outcome.reason, outcome.result["candidates"])
    assert metrical_matches(outcome.result["beat_candidates"]["bpm"], truth), outcome.result["beat_candidates"]["bpm"]


def test_competing_unrelated_pulses_are_ambiguous(tempo_material):
    # 0.11 led with the double; a 4:3 pulse also explains the syncopated onsets through its triplets, so the result is
    # ambiguous, names both and offers no beat grid.
    y, truth = tempo_material["drums-syncopated"]
    outcome = tempo(y)
    assert outcome.status == "ambiguous" and "beat_candidates" not in outcome.result
    assert any(metrical_matches(b, truth) == "same" for b in outcome.result["competing_pulses"])


@pytest.mark.parametrize("kind", ["development", "qualification"])
def test_material_without_a_steady_pulse_abstains(kind):
    for name, y in tempo_negatives(kind).items():
        outcome = tempo(y)
        assert outcome.status == "insufficient_evidence", (kind, name, outcome.result["candidates"])


def test_release_tails_far_below_the_notes_are_not_offered():
    # Echoes of each bass note 30 dB down, 0.4 s later: listed as quiet candidates, never as notes.
    played = [(.2 + i * .9, .25, k) for i, k in enumerate([33, 36, 31, 38, 33, 36])]
    y, reference = render(played, SAW, decay=2)
    echo, _ = render([(o + .45, .2, k) for o, _, k in played], SAW, decay=2, level=.4 * 10 ** (-30 / 20))
    y = y + np.pad(echo, (0, max(0, len(y) - len(echo))))[:len(y)]
    outcome, found = notes(y)
    assert outcome.status == "ok"
    assert len(found) == len(reference) and score_notes(reference, found)["f1"] == 1.0
    assert len(outcome.result["quiet_candidates"]) >= 4
