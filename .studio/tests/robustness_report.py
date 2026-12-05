# SPDX-License-Identifier: GPL-3.0-or-later
"""Measure note-candidates and tempo-candidates on the robustness fixtures.

    python tests/robustness_report.py [development|qualification] [--json PATH]

Reports per case: status, precision, recall, F1, octave errors (pitch class right, octave wrong), missed notes and,
for tempo, the status, the leading consistent candidate and where the true tempo (or a metrical relative) ranks."""
import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from robustness_fixtures import metrical_matches, pitch_cases, tempo_cases, tempo_negatives  # noqa: E402
from tools import analysis_audio as audio  # noqa: E402
from acoustic_fixtures import RATE  # noqa: E402

SUBJECT = {"frames": [0, 0], "sample_rate": RATE}


def score_notes(reference, notes, onset_tolerance=.05):
    used, hits, octave = set(), 0, 0
    for onset, _, key in reference:
        best = None
        for i, n in enumerate(notes):
            if i in used or abs(n["onset"] - onset) > onset_tolerance:
                continue
            if n["pitch_midi"] == key:
                best = (i, "hit")
                break
            if (n["pitch_midi"] - key) % 12 == 0 and best is None:
                best = (i, "octave")
        if best:
            used.add(best[0])
            hits += best[1] == "hit"
            octave += best[1] == "octave"
    precision = hits / len(notes) if notes else 0.0
    recall = hits / len(reference)
    f1 = 2 * precision * recall / (precision + recall) if hits else 0.0
    return {"reference": len(reference), "found": len(notes), "hits": hits, "octave_errors": octave,
            "precision": round(precision, 3), "recall": round(recall, 3), "f1": round(f1, 3)}


def pitch_report(kind, parameters=None):
    rows = {}
    for name, (y, reference, category) in pitch_cases(kind).items():
        p = audio.NoteParameters(**(parameters or {}))
        started = time.perf_counter()
        outcome = audio.note_candidates(y, RATE, {**SUBJECT, "frames": [0, len(y)]}, p)
        result = outcome.result or {}
        notes = result.get("notes") or result.get("withheld_notes") or []
        row = {"category": category, "status": outcome.status, "reason": outcome.reason,
               "seconds": round(time.perf_counter() - started, 2), **score_notes(reference, notes),
               "withheld": not result.get("notes") and bool(result.get("withheld_notes")),
               "octave_uncertain": sum("octave_uncertain" in n for n in notes),
               "evidence": {k: result.get(k) for k in ("voiced_fraction", "mean_voicing_probability", "low_harmonic_share_median")}}
        rows[name] = row
    return rows


def tempo_report(kind, parameters=None):
    rows = {}
    for name, (y, truth) in tempo_cases(kind).items():
        outcome = audio.tempo_candidates(y, RATE, {**SUBJECT, "frames": [0, len(y)]}, audio.TempoParameters(**(parameters or {})))
        candidates = (outcome.result or {}).get("candidates") or []
        ranks = [(i + 1, c["bpm"], metrical_matches(c["bpm"], truth), c["consistent"]) for i, c in enumerate(candidates)]
        lead_bpm = ((outcome.result or {}).get("beat_candidates") or {}).get("bpm")
        lead = next((c for c in candidates if c["bpm"] == lead_bpm), None)
        rows[name] = {"truth": truth, "status": outcome.status, "lead": lead and lead["bpm"],
                      "lead_relation": lead and metrical_matches(lead["bpm"], truth),
                      "true_rank": next((r for r, _, m, _ in ranks if m == "same"), None),
                      "related_rank": next((r for r, _, m, _ in ranks if m), None),
                      "clarity": (outcome.result or {}).get("pulse_clarity"),
                      "candidates": [{k: c[k] for k in ("bpm", "salience", "grid_support", "onset_coverage", "subdivision", "explained_onsets", "chance_explained", "consistent") if k in c} for c in candidates]}
    for name, y in tempo_negatives(kind).items():
        outcome = audio.tempo_candidates(y, RATE, {**SUBJECT, "frames": [0, len(y)]}, audio.TempoParameters(**(parameters or {})))
        candidates = (outcome.result or {}).get("candidates") or []
        lead_bpm = ((outcome.result or {}).get("beat_candidates") or {}).get("bpm")
        lead = next((c for c in candidates if c["bpm"] == lead_bpm), None)
        rows[f"no-pulse/{name}"] = {"truth": 0, "status": outcome.status, "lead": lead and lead["bpm"], "lead_relation": None,
                                    "true_rank": None, "related_rank": None, "clarity": (outcome.result or {}).get("pulse_clarity"),
                                    "candidates": [{k: c[k] for k in ("bpm", "salience", "grid_support", "onset_coverage", "subdivision", "explained_onsets", "chance_explained", "consistent") if k in c} for c in candidates]}
    return rows


def summary(pitch, tempo):
    lines = []
    for name, r in pitch.items():
        lines.append(f"{name:22s} {r['status']:22s} P {r['precision']:.2f} R {r['recall']:.2f} F {r['f1']:.2f} "
                     f"oct {r['octave_errors']:2d} flagged {r['octave_uncertain']:2d} found {r['found']:3d}/{r['reference']:3d}{' (withheld)' if r['withheld'] else ''}")
    for name, r in tempo.items():
        lines.append(f"{name:22s} {r['status']:22s} truth {r['truth']:5g} lead {r['lead']} ({r['lead_relation']}) "
                     f"true rank {r['true_rank']} related rank {r['related_rank']} clarity {r['clarity']}")
    return "\n".join(lines)


if __name__ == "__main__":
    kind = sys.argv[1] if len(sys.argv) > 1 else "development"
    pitch, tempo = pitch_report(kind), tempo_report(kind)
    print(summary(pitch, tempo))
    if "--json" in sys.argv:
        Path(sys.argv[sys.argv.index("--json") + 1]).write_text(json.dumps({"pitch": pitch, "tempo": tempo}, indent=1))
