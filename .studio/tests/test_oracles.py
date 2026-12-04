# SPDX-License-Identifier: GPL-3.0-or-later
"""Cross-checks against mir_eval, an independent reference implementation.

mir_eval is test-only: the image provides it beside Mia's environment and `mia test` adds it. These tests
skip without it, and Mia's runtime never imports it."""
import numpy as np
import pytest

mir_eval = pytest.importorskip("mir_eval", reason="test-only oracle; see environment/test-oracles")

from tools import analysis_acoustic as acoustic  # noqa: E402
from tools.music_theory.keys import key_candidates  # noqa: E402
from tools.music_theory.knowledge import entries  # noqa: E402
from tools.music_theory.pitch import CLASS_NAMES  # noqa: E402

TEMPO = 120


def oracle_name(candidate):
    # mir_eval spells tonics with sharps or flats in ASCII; Mia's labels use the same pitch-class names.
    return candidate["key"].replace("♯", "#").replace("♭", "b")


def test_profile_rotations_score_as_exact_keys():
    """Each rotated profile is its own best key; MIREX weighted scoring agrees it is the same key."""
    table = entries("key-profiles")["krumhansl-kessler-1982"]
    for mode in ("major", "minor"):
        for tonic in range(12):
            weights = np.roll(np.asarray(getattr(table, mode)), tonic)
            best = key_candidates(weights)[0]
            reference = f"{CLASS_NAMES[tonic]} {mode}"
            assert best["tonic_pitch_class"] == tonic and best["mode"] == mode
            assert mir_eval.key.weighted_score(reference, oracle_name(best)) == 1.0


def test_relative_and_fifth_confusions_are_scored_as_mirex_does():
    """Mia reports the runner-up keys; mir_eval documents how such confusions are conventionally scored."""
    assert mir_eval.key.weighted_score("D minor", "F major") == pytest.approx(0.3)   # relative
    assert mir_eval.key.weighted_score("D minor", "A minor") == pytest.approx(0.5)   # fifth
    assert mir_eval.key.weighted_score("D minor", "D major") == pytest.approx(0.2)   # parallel


def clicks(times, length=4.0):
    y = np.zeros(int(length * acoustic.RATE), dtype=np.float32)
    for t in times:
        start = int(t * acoustic.RATE)
        burst = np.random.default_rng(int(t * 1000)).standard_normal(256).astype(np.float32)
        y[start:start + 256] += 0.8 * burst * np.hanning(256).astype(np.float32)
    return y


def test_onset_precision_and_recall_match_mir_eval():
    authored = [0.25, 0.75, 1.25, 1.75, 2.25, 2.75, 3.25]
    played = [0.25, 0.77, 1.25, 1.83, 2.25, 3.25, 3.6]   # one late, one beyond tolerance, one missing, one extra
    y = clicks(played)
    rows = [{"beat": t * TEMPO / 60, "kind": "trigger", "ref": {"kind": "pattern-event", "event": f"e{i}"}}
            for i, t in enumerate(authored)]
    result = acoustic.realize_onsets(y, rows, TEMPO, acoustic.RealizationParameters())
    import librosa
    detected = librosa.onset.onset_detect(y=y, sr=acoustic.RATE, hop_length=acoustic.ONSET_HOP, units="time", backtrack=False)
    _, precision, recall = mir_eval.onset.f_measure(np.asarray(authored), np.asarray(detected), window=0.05)
    summary = result["summary"]
    assert summary["detected"] == len(detected)
    assert summary["recall"] == pytest.approx(recall, abs=1e-4)
    assert summary["precision"] == pytest.approx(precision, abs=1e-4)
