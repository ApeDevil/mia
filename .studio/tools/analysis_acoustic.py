# SPDX-License-Identifier: GPL-3.0-or-later
"""Acoustic realization: compare authored intent with one render of exactly the same revision.

Timing terms are kept separate:

- authored time: the Event's beat converted through the authored TimeMap (never replaced by an estimate);
- acoustic onset: where the onset estimator places the attack in the stem;
- attack: the instrument's rise time, which is part of what the estimator sees and is not separated;
- render latency: Mia renders offline with frame-aligned stems starting at frame 0, so none is declared;
- estimator latency: the detector's own bias, calibrated on ideal impulses and reported, not removed
  from the raw offset;
- intended pitch: the authored MIDI key's 12-TET frequency (A4 = 440 Hz);
- estimated pitch: the pYIN median f0 inside a guarded window of the note.

Differences are measurements with a declared estimator. They are not labelled production defects:
a large deviation can be an estimator error as easily as a realization difference.
"""
import hashlib
from functools import lru_cache
from typing import Literal

import numpy as np
from pydantic import Field

from . import paths
from .analysis import Method, Outcome, Parameters, register
from .composition import beat
from .mia_sound import digest

RATE = 22050
PITCH_HOP = 256
ONSET_HOP = 64
NEAREST_SEARCH = 0.25  # Seconds searched around an unmatched authored onset; reported, never matched.


class RealizationParameters(Parameters):
    run: str | None = Field(default=None, pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]*$",
                            description="Render job; the project's current render when omitted")
    unknown_pitchedness: Literal["include", "exclude"] = "include"
    onset_tolerance_ms: float = Field(default=50, gt=0, le=200)
    attack_guard_ms: float = Field(default=40, ge=0, le=500)
    release_guard_ms: float = Field(default=120, ge=0, le=2000,
                                    description="Time after the previous note's end that may still contain its release tail")
    minimum_window_ms: float = Field(default=60, gt=0, le=2000)
    maximum_seconds: float = Field(default=1200, gt=0, le=7200, description="Longest stem analysed")


def project_and_record(view, run):
    from . import mia_review, studio
    project = studio.load(view["source"]["project_id"])
    try:
        record = mia_review.manifest(project, run)
    except (FileNotFoundError, ValueError):
        record = {}
    return project, record


def bound(view, record):
    """Whether a render manifest realizes the analysed composition revision: produced from exactly it, or (0.10)
    its recorded render dependency equals the revision's, so edits the audio does not depend on (an inactive
    Performance, an unrelated take selection, context) keep acoustic Observations current."""
    from . import studio
    from .mia_review import render_dependency_current
    spec = paths.locate(view["source"]["project_id"])
    key = spec.relative_to(paths.ROOT).as_posix()
    inputs = record.get("relocated_source_checksums") or record.get("source_checksums") or {}
    if inputs.get(key) == view["source"]["revision"]:
        return True
    raw = spec.read_bytes()
    if hashlib.sha256(raw).hexdigest() != view["source"]["revision"]:
        return False
    return render_dependency_current(record, studio.read_project(raw))[0]


def render_dependency(view, parameters):
    _, record = project_and_record(view, parameters.run)
    if not record:
        return {"render": digest({"run": parameters.run, "render": None})}
    # Binding to the analysed revision is part of the dependency: an edit after the render makes it stale.
    return {"render": digest({"run": parameters.run, "outputs": record.get("outputs"), "bound": bound(view, record),
                              "sources": record.get("source_checksums")})}


@lru_cache(maxsize=16)
def _mono(path, sha):
    import librosa
    import soundfile as sf
    audio, rate = sf.read(path, dtype="float32", always_2d=True)
    return librosa.resample(audio.mean(axis=1), orig_sr=rate, target_sr=RATE)


def stem(project, record, run, track):
    from . import mia_review
    relative = f"Stems/{track}.wav"
    expected = (record.get("outputs") or {}).get(relative)
    if expected is None:
        return None, "This render has no stem for the Track (an empty Track or a render without stems)"
    file = mia_review.archived_audio(project, run, "Stems", f"{track}.wav", record=record)
    actual = hashlib.sha256(file.read_bytes()).hexdigest()
    if actual != expected:
        return None, "The stem's checksum differs from its render manifest"
    return (str(file), actual), None


from .timemap import of_view


def _time_map(tempo):
    from .timemap import TimeMap
    return tempo if isinstance(tempo, TimeMap) else TimeMap(tempo)


def seconds(value, tempo):
    """Seconds of a beat position; ``tempo`` is the view's TimeMap or a constant BPM."""
    return _time_map(tempo).seconds(float(beat(value)))


def overlapping(rows):
    ordered = sorted(rows, key=lambda r: beat(r["beat"]))
    return sum(beat(b["beat"]) < beat(a["beat"]) + beat(a["duration"]) for a, b in zip(ordered, ordered[1:]))


@lru_cache(maxsize=256)
def pitch_bias_cents(key, low, high):
    """YIN's own deviation on a pure tone at the intended frequency, with the same frame settings."""
    import librosa
    from .music_theory.pitch import cents_between, nominal_frequency
    frequency = nominal_frequency(key)
    t = np.arange(int(1.5 * RATE)) / RATE
    tone = (0.3 * np.sin(2 * np.pi * frequency * t)).astype(np.float32)
    f0 = librosa.yin(tone, fmin=low, fmax=high, sr=RATE, frame_length=2048, hop_length=PITCH_HOP)
    return cents_between(float(np.median(f0[8:-8])), frequency)


def realize_pitch(y, rows, tempo, parameters):
    import librosa
    from .music_theory.pitch import cents_between, nominal_frequency
    ordered = sorted(rows, key=lambda r: beat(r["beat"]))
    keys = [r["key"] for r in ordered]
    low, high = float(nominal_frequency(min(keys) - 14)), float(nominal_frequency(max(keys) + 14))
    # pYIN decides voicing; its f0 is quantized to 10-cent bins, so the value is YIN's continuous
    # (parabolically interpolated) estimate on the same frames.
    _, voiced, _ = librosa.pyin(y, fmin=low, fmax=high, sr=RATE, frame_length=2048, hop_length=PITCH_HOP)
    f0 = librosa.yin(y, fmin=low, fmax=high, sr=RATE, frame_length=2048, hop_length=PITCH_HOP)
    times = librosa.times_like(f0, sr=RATE, hop_length=PITCH_HOP)
    notes, previous_end = [], None
    for row in ordered:
        onset = seconds(row["beat"], tempo)
        length = _time_map(tempo).duration_seconds(float(beat(row["beat"])), float(beat(row["duration"])))
        start = onset + max(parameters.attack_guard_ms / 1000, .15 * length)
        end = onset + .9 * length
        if previous_end is not None:
            start = max(start, previous_end + parameters.release_guard_ms / 1000)
        previous_end = onset + length
        item = {"ref": row["ref"], "intended_key": row["key"], "intended_hz": round(nominal_frequency(row["key"]), 4),
                "window": [round(start, 4), round(end, 4)]}
        if end - start < parameters.minimum_window_ms / 1000:
            notes.append({**item, "status": "insufficient-window"})
            continue
        mask = (times >= start) & (times < end) & voiced & np.isfinite(f0)
        if mask.sum() < 3:
            notes.append({**item, "status": "unvoiced"})
            continue
        estimate = float(np.median(f0[mask]))
        raw = cents_between(estimate, nominal_frequency(row["key"]))
        bias = pitch_bias_cents(row["key"], low, high)
        cents = raw - bias
        notes.append({**item, "estimated_hz": round(estimate, 4), "raw_cents": round(raw, 2), "estimator_bias_cents": round(bias, 2),
                      "deviation_cents": round(cents, 2), "frames": int(mask.sum()),
                      "status": _pitch_status(cents)})
    measured = [n["deviation_cents"] for n in notes if n["status"] == "measured"]
    summary = {"notes": len(notes), "measured": len(measured),
               "octave_ambiguous": sum(n["status"] == "octave-ambiguous" for n in notes),
               "within_50_cents": sum(abs(c) <= 50 for c in measured),
               "large_deviation": sum(n["status"] == "large-deviation" for n in notes),
               "unvoiced": sum(n["status"] == "unvoiced" for n in notes),
               "insufficient_window": sum(n["status"] == "insufficient-window" for n in notes)}
    if measured:
        q1, q3 = np.percentile(measured, [25, 75])
        summary.update(median_cents=round(float(np.median(measured)), 2), iqr_cents=round(float(q3 - q1), 2))
    return {"estimator": {"name": "pYIN voicing with YIN f0", "implementation": f"librosa {librosa.__version__}", "sample_rate": RATE,
                          "hop_seconds": PITCH_HOP / RATE, "frame_length": 2048,
                          "reference": "12-TET nominal frequency of the authored key, A4 = 440 Hz",
                          "calibration": "deviation_cents = raw_cents - the estimator's deviation on a pure tone at the intended frequency"},
            "summary": summary, "notes": notes}


def _pitch_status(cents):
    """An estimate one or more octaves from the intended pitch is reported as octave-ambiguous, never as a
    measured deviation: single-f0 estimators commonly lock onto a subharmonic or harmonic."""
    octaves = round(cents / 1200)
    if octaves and abs(cents - 1200 * octaves) <= 50:
        return "octave-ambiguous"
    return "large-deviation" if abs(cents) > 600 else "measured"


@lru_cache(maxsize=1)
def estimator_bias_ms():
    """Median detector offset on ideal impulses at known times: the estimator's own latency."""
    import librosa
    truth = np.arange(.5, 4.5, .5)
    signal = np.zeros(int(5 * RATE), dtype=np.float32)
    signal[(truth * RATE).astype(int)] = 1
    found = librosa.onset.onset_detect(y=signal, sr=RATE, hop_length=ONSET_HOP, units="time", backtrack=False)
    offsets = [found[np.argmin(np.abs(found - t))] - t for t in truth]
    return round(float(np.median(offsets)) * 1000, 2)


def realize_onsets(y, rows, tempo, parameters):
    import librosa
    detected = librosa.onset.onset_detect(y=y, sr=RATE, hop_length=ONSET_HOP, units="time", backtrack=False)
    tolerance = parameters.onset_tolerance_ms / 1000
    used, events = set(), []
    authored = sorted({(seconds(r["beat"], tempo), tuple(sorted(r["ref"].items()))): r for r in rows}.items())
    for (time, _), row in authored:
        candidates = [(abs(d - time), i) for i, d in enumerate(detected) if i not in used and abs(d - time) <= tolerance]
        item = {"ref": row["ref"], "authored_seconds": round(time, 5)}
        if candidates:
            _, index = min(candidates)
            used.add(index)
            item.update(acoustic_onset_seconds=round(float(detected[index]), 5),
                        offset_ms=round((float(detected[index]) - time) * 1000, 2), status="matched")
        else:
            item["status"] = "unmatched"
        events.append(item)
    # An offset larger than the tolerance must not disappear as a missed detection: report the nearest
    # unclaimed onset within the search window so a systematic shift stays visible.
    for item in events:
        if item["status"] != "unmatched":
            continue
        nearby = [d - item["authored_seconds"] for i, d in enumerate(detected)
                  if i not in used and abs(d - item["authored_seconds"]) <= NEAREST_SEARCH]
        if nearby:
            item["nearest_unclaimed_offset_ms"] = round(float(min(nearby, key=abs)) * 1000, 2)
    offsets = [e["offset_ms"] for e in events if e["status"] == "matched"]
    nearest = [e["nearest_unclaimed_offset_ms"] for e in events if "nearest_unclaimed_offset_ms" in e]
    bias = estimator_bias_ms()
    summary = {"authored": len(events), "detected": len(detected), "matched": len(offsets),
               "recall": round(len(offsets) / len(events), 4) if events else None,
               "precision": round(len(offsets) / len(detected), 4) if len(detected) else None,
               "estimator_bias_ms": bias, "unmatched_with_nearby_onset": len(nearest)}
    if offsets:
        summary.update(median_offset_ms=round(float(np.median(offsets)), 2),
                       median_offset_after_estimator_bias_ms=round(float(np.median(offsets)) - bias, 2))
    if nearest:
        summary["median_nearest_unclaimed_offset_ms"] = round(float(np.median(nearest)), 2)
        if len(nearest) >= max(3, len(events) // 2):
            summary["warning"] = ("Most authored onsets have an unclaimed acoustic onset outside the tolerance; "
                                  "this may be a systematic offset larger than the tolerance rather than missed detections")
    return {"estimator": {"name": "spectral-flux onset detection", "implementation": f"librosa {librosa.__version__}",
                          "sample_rate": RATE, "hop_seconds": ONSET_HOP / RATE, "tolerance_ms": parameters.onset_tolerance_ms},
            "summary": summary, "events": events}


def section_energy(project, record, run, view, tracks):
    import soundfile as sf
    from . import mia_review
    result = []
    files = {}
    for name in ("unmastered.wav",):
        relative = next((k for k in (record.get("outputs") or {}) if k.endswith("/" + name) or k == name), None)
        if relative:
            group, _, filename = relative.rpartition("/")
            try:
                files["mix"] = mia_review.archived_audio(project, run, group, filename, record=record)
            except (FileNotFoundError, ValueError):
                pass
    for track in tracks:
        relative = f"Stems/{track}.wav"
        if relative in (record.get("outputs") or {}):
            files[track] = mia_review.archived_audio(project, run, "Stems", f"{track}.wav", record=record)
    for section in view["sections"]:
        item = {"section": section["id"], "rms_dbfs": {}}
        for name, file in files.items():
            info = sf.info(str(file))
            start, stop = (int(seconds(section[k], of_view(view)) * info.samplerate) for k in ("start", "end"))
            audio, _ = sf.read(str(file), start=start, stop=min(stop, info.frames), dtype="float32", always_2d=True)
            rms = float(np.sqrt(np.mean(np.square(audio)))) if audio.size else 0.0
            item["rms_dbfs"][name] = round(20 * np.log10(rms), 2) if rms > 0 else None
        result.append(item)
    return result


TERMS = {
    "authored_seconds": "Authored beat converted through the authored TimeMap (constant tempo or Tempo Map)",
    "acoustic_onset_seconds": "Onset estimator position in the stem (includes instrument attack)",
    "offset_ms": "acoustic onset minus authored time: render latency + attack + estimator latency, not separable here",
    "estimator_bias_ms": "Detector offset on ideal impulses; a lower bound of estimator latency",
    "nearest_unclaimed_offset_ms": "For an unmatched onset: the nearest unclaimed acoustic onset within 250 ms, reported so offsets beyond the tolerance stay visible; never counted as a match",
    "render_latency": "None declared: offline frame-aligned render with stems starting at frame 0",
    "deviation_cents": "Estimated pitch relative to the intended 12-TET frequency, after subtracting the estimator's bias on a pure tone",
    "raw_cents": "Estimated pitch relative to the intended frequency before that calibration",
}


def bound_runs(view, project):
    """Named render runs whose production manifest was made from exactly this revision."""
    from . import mia_review
    try:
        runs = mia_review.review_path(project, None) / "Runs"
    except (OSError, ValueError):
        return []
    found = []
    for folder in sorted(runs.iterdir()) if runs.is_dir() else []:
        try:
            record = mia_review.manifest(project, folder.name)
        except (OSError, ValueError):
            continue
        if record and bound(view, record):
            found.append(folder.name)
    return found[:8]


def compute_realization(view, rows, parameters):
    project, record = project_and_record(view, parameters.run)
    others = [] if parameters.run else None
    if not record:
        others = bound_runs(view, project) if others is None else others
        hint = f"; named runs bound to this revision: {', '.join(others)} (pass parameters.run)" if others else ""
        return Outcome("unavailable", None, [], "No finished render with a production manifest; render this revision first" + hint)
    if not bound(view, record):
        others = bound_runs(view, project) if others is None else others
        hint = f"; named runs bound to this revision: {', '.join(others)} (pass parameters.run)" if others else ""
        return Outcome("unavailable", None, [], "The render was made from a different composition revision; render this revision" + hint)
    if record.get("duration", 0) > parameters.maximum_seconds:
        return Outcome("unsupported", None, [], f"The render is longer than maximum_seconds {parameters.maximum_seconds}")
    lanes = {t["id"]: t for t in view["tracks"]}
    by_track = {}
    for row in rows:
        by_track.setdefault(row["ref"]["track"], []).append(row)
    tracks, skipped, assumptions = {}, [], []
    for track, items in sorted(by_track.items()):
        lane, context = lanes[track]["lane"], lanes[track]["context"]
        if lane == "vocal":
            skipped.append({"track": track, "reason": "Vocal realization is not analysed in this milestone"})
            continue
        audio, why = stem(project, record, parameters.run, track)
        if audio is None:
            skipped.append({"track": track, "reason": why})
            continue
        y = _mono(*audio)
        entry = {"lane": lane, "pitchedness": context["pitchedness"], "stem_sha256": audio[1]}
        notes = [r for r in items if r["kind"] == "note"]
        triggers = [r for r in items if r["kind"] == "trigger"]
        pitchedness = context["pitchedness"]
        if notes:
            if pitchedness in {"unpitched", "mixed"}:
                entry["pitch"] = {"skipped": f"The Track is authored as {pitchedness}"}
            elif pitchedness == "unknown" and parameters.unknown_pitchedness == "exclude":
                entry["pitch"] = {"skipped": "The Track has no authored pitchedness"}
            elif overlapping(notes):
                entry["pitch"] = {"skipped": f"Polyphonic: {overlapping(notes)} authored notes overlap; single-f0 estimation does not apply"}
            else:
                if pitchedness == "unknown":
                    assumptions.append(f"Track {track} has no authored pitchedness; its notes were treated as pitched")
                entry["pitch"] = realize_pitch(y, notes, of_view(view), parameters)
        if triggers or (notes and pitchedness == "unpitched"):
            entry["onsets"] = realize_onsets(y, triggers or notes, of_view(view), parameters)
        if "pitch" not in entry and "onsets" not in entry:
            skipped.append({"track": track, "reason": "No eligible material for pitch or onset realization"})
            continue
        tracks[track] = entry
    if not tracks:
        return Outcome("not_applicable", {"skipped": skipped}, assumptions, "No Track in scope is eligible for realization")
    result = {"render": {"run": parameters.run, "source_revision": view["source"]["revision"],
                         "sample_rate": record.get("sample_rate"), "duration": record.get("duration")},
              "terms": TERMS, "tracks": tracks, "skipped": skipped,
              "sections": section_energy(project, record, parameters.run, view, list(tracks))}
    return Outcome("ok", result, assumptions + ["Tempo is the authored tempo (or Tempo Map); no tempo is estimated from audio"])


register(Method(
    id="realization", version=1, category="measured", level="acoustic",
    purpose="Compare authored pitch and onsets with one render of the same revision, with explicit estimators and skip reasons.",
    facets=("selection", "pitch", "timing", "tempo", "track_context"), compute=compute_realization,
    parameters=RealizationParameters, extra=render_dependency,
    applicability="Monophonic pitched lines for pitch; triggers and unpitched Tracks for onsets; requires a render of exactly this revision.",
    score={"name": "cents and milliseconds", "probability": False,
           "meaning": "Deviation of estimated pitch from the intended 12-TET pitch; offset of estimated onsets from authored time",
           "comparable": "Across renders and revisions only with the same estimator and parameters"}))


def realization(project_id, revision=None, scope=None, parameters=None):
    from .analysis import run
    return run(project_id, "realization", revision=revision, scope=scope, parameters=parameters)
