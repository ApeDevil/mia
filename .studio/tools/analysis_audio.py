# SPDX-License-Identifier: GPL-3.0-or-later
"""General Acoustic Intelligence (Mia 0.11, P1): analysis of audio that need not be a render of the score.

Every method reads one audio subject (``audio_subjects.py``): a recording, a derived Sample, a retained vocal take or
audio indexed by a render, at an exact frame interval. Results are measurements (``measured``) or ranked hypotheses
(``estimated``), never authored facts: an estimated note, tempo or key becomes musical material only through an
explicit, applied Proposal.

Terms are kept apart:

- frequency: the estimator's fundamental-frequency value in Hz for one analysis frame;
- pitch: that frequency on the MIDI scale (12-TET, A4 = ``reference_hz``), a real number;
- pitch class: pitch modulo the octave;
- note candidate: a stretch of frames the segmentation groups under one semitone state; its ``pitch_midi`` is the
  nearest equal-tempered key and ``deviation_cents`` how far the stretch's median lies from it;
- vibrato: periodic pitch modulation inside one note candidate (3–9 Hz), reported, never split into notes;
- transition: a stretch whose pitch moves steadily (a glide); reported separately and never offered as a note;
- acoustic instability: frame-to-frame scatter (``stability_cents``).

Times are seconds from the start of the analysed interval; ``source_frame`` values are frames of the source file.
"""
from typing import Literal

import numpy as np
from pydantic import Field

from .analysis import Method, Outcome, Parameters, register

RATE = 22050
PITCH_HOP = 256
ONSET_HOP = 128
BLOCK_SECONDS = 30.0
OVERLAP_SECONDS = 1.0
CONTOUR_POINTS = 4000
REATTACK_LEAD = 0.1  # seconds; repeated notes closer than this are reported as one note

NOT_PROBABILITY = {"probability": False, "kind": "measurement"}


def _resample(signal, rate):
    import librosa
    signal = np.asarray(signal, dtype=np.float32)
    return signal if rate == RATE else librosa.resample(signal, orig_sr=rate, target_sr=RATE).astype(np.float32)


def _source_frame(subject, seconds):
    return int(subject["frames"][0] + round(seconds * subject["sample_rate"]))


def _silent(y):
    return not y.size or float(np.max(np.abs(y))) < 1e-5


# ---- Fundamental frequency ----------------------------------------------------------------------------------------

class PitchParameters(Parameters):
    fmin_hz: float = Field(default=40.0, ge=25, le=1000, description="Lowest fundamental searched")
    fmax_hz: float = Field(default=2000.0, ge=60, le=4000, description="Highest fundamental searched")
    reference_hz: float = Field(default=440.0, ge=400, le=480, description="A4 of the equal-tempered reference")
    maximum_seconds: float = Field(default=600, gt=0, le=3600, description="Longest interval analysed")


def _pyin(y, parameters):
    """pYIN in bounded blocks: frame times, f0 (Hz, NaN when unvoiced), voiced flags and voicing probabilities.
    Each block is analysed with one second of context on both sides, so memory stays bounded and block edges match."""
    import librosa
    block = int(BLOCK_SECONDS * RATE) // PITCH_HOP * PITCH_HOP
    context = int(OVERLAP_SECONDS * RATE) // PITCH_HOP * PITCH_HOP
    total = 1 + len(y) // PITCH_HOP
    f0, voiced, prob = np.full(total, np.nan), np.zeros(total, bool), np.zeros(total)
    for start in range(0, len(y), block):
        lead = min(context, start)
        chunk = y[start - lead:min(len(y), start + block + context)]
        a, b, c = librosa.pyin(chunk, fmin=parameters.fmin_hz, fmax=parameters.fmax_hz, sr=RATE,
                               frame_length=2048, hop_length=PITCH_HOP)
        first, skip = start // PITCH_HOP, lead // PITCH_HOP
        count = min(block // PITCH_HOP, total - first, len(a) - skip)
        f0[first:first + count] = a[skip:skip + count]
        voiced[first:first + count] = b[skip:skip + count]
        prob[first:first + count] = c[skip:skip + count]
    return np.arange(total) * PITCH_HOP / RATE, f0, voiced & ~np.isnan(f0), prob


def _midi(f0, reference):
    return 69 + 12 * np.log2(np.where(np.isnan(f0), np.nan, f0) / reference)


def _vibrato(cents, fps):
    """Dominant 3–9 Hz modulation of a detrended cents contour: (rate Hz, depth cents) or None.
    Reported when that band holds at least 40 % of the modulation energy and the scatter exceeds 5 cents."""
    if len(cents) < int(0.3 * fps):
        return None
    x = cents - np.polyval(np.polyfit(np.arange(len(cents)), cents, 1), np.arange(len(cents)))
    if np.std(x) < 5:
        return None
    power = np.abs(np.fft.rfft(x * np.hanning(len(x)))) ** 2
    freqs = np.fft.rfftfreq(len(x), 1 / fps)
    band = (freqs >= 3) & (freqs <= 9)
    if not band.any() or power[1:].sum() == 0 or power[band].sum() < 0.4 * power[1:].sum():
        return None
    peak = int(np.argmax(np.where(band, power, 0)))
    return round(float(freqs[peak]), 2), round(float(np.sqrt(2) * np.std(x)), 1)


def _harmonic_support(y, onset, offset, hz):
    """Share of the energy of harmonics 1–10 carried by harmonics 1–3 of a frequency, in one note window.
    A low share means the frequency is probably a common subharmonic of several simultaneous tones."""
    a, b = int(onset * RATE), int(offset * RATE)
    window = y[a:b]
    if len(window) < 1024 or not hz:
        return None
    spectrum = np.abs(np.fft.rfft(window * np.hanning(len(window)))) ** 2
    freqs = np.fft.rfftfreq(len(window), 1 / RATE)
    energy = []
    for k in range(1, 11):
        target = k * hz
        if target >= RATE / 2:
            break
        mask = np.abs(freqs - target) <= max(3.0, 0.03 * target)
        energy.append(float(spectrum[mask].sum()))
    total = sum(energy)
    return None if not total else sum(energy[:3]) / total


def _segment(y, times, f0, voiced, prob, parameters, minimum_note=0.05, switch=6.0, sigma=0.45, glide=6.0):
    """Viterbi over semitone states plus a rest state, then splits of repeated notes at re-attacks."""
    import librosa
    n = len(f0)
    fps = RATE / PITCH_HOP
    midi = _midi(f0, parameters.reference_hz)
    lo = int(np.floor(69 + 12 * np.log2(parameters.fmin_hz / parameters.reference_hz)))
    hi = int(np.ceil(69 + 12 * np.log2(parameters.fmax_hz / parameters.reference_hz)))
    states = np.arange(lo, hi + 1)
    rest = len(states)
    safe = np.where(np.isnan(midi), -100.0, midi)
    ll = np.empty((len(states) + 1, n))
    ll[:-1] = -0.5 * ((safe[None, :] - states[:, None]) / sigma) ** 2 + np.log(np.maximum(prob, 1e-3))[None, :]
    ll[:-1, ~voiced] = -20.0
    ll[-1] = np.where(voiced, np.log(np.maximum(1 - prob, 1e-3)) - 2, 0.0)
    score = ll[:, 0].copy()
    back = np.zeros((len(states) + 1, n), dtype=np.int32)
    index = np.arange(len(states) + 1)
    for t in range(1, n):
        best = int(np.argmax(score))
        jump = score[best] - switch
        stay = score >= jump
        back[:, t] = np.where(stay, index, best)
        score = np.where(stay, score, jump) + ll[:, t]
    path = np.empty(n, dtype=np.int32)
    path[-1] = int(np.argmax(score))
    for t in range(n - 1, 0, -1):
        path[t - 1] = back[path[t], t]
    # Re-attacks: onsets (at the finer onset hop) where the level rises clearly, mapped to pitch frames.
    envelope = librosa.onset.onset_strength(y=y, sr=RATE, hop_length=ONSET_HOP)
    rms = librosa.feature.rms(y=y, frame_length=1024, hop_length=PITCH_HOP)[0]
    rms = np.pad(rms, (0, max(0, n - len(rms))))[:n]
    raw = librosa.onset.onset_detect(onset_envelope=envelope, sr=RATE, hop_length=ONSET_HOP, units="time")
    # A re-attack needs a dip and a rise of the level: the previous sound decays (at least 3 dB below its recent
    # level) and the new one rises again. Spectral change alone (vibrato, timbre) never splits a note.
    attacks = set()
    for t in raw:
        i = int(round(t * fps))
        if not 8 < i < n:
            continue
        before = rms[max(0, i - 25):i - 4].max(initial=0)
        low = max(0, i - 6)
        window = rms[low:i + 2]
        if not len(window):
            continue
        j = low + int(np.argmin(window))
        dip = rms[j]
        after = rms[j + 1:j + 9].max(initial=0)  # The rise must follow the dip; a decaying tail never rises.
        if before > 0 and dip < before * 0.7 and after > 1.25 * max(dip, 1e-6):
            attacks.add(i)
    # Pitch evidence starts after the attack (the estimator needs periods to lock), so a note candidate's onset moves
    # to the earliest acoustic onset found up to 70 ms before it, when there is one: an attack that settles can give a
    # second spectral-flux peak, and the attack is the first.
    acoustic = np.asarray(raw)

    def attack_time(seconds):
        earlier = acoustic[(acoustic <= seconds + 0.01) & (acoustic >= seconds - 0.07)]
        return float(earlier[0]) if len(earlier) else seconds

    notes, transitions, start = [], [], 0
    for i in range(1, n + 1):
        # A repeated note splits only after REATTACK_LEAD of its own sound: pitch evidence leads an attack by up to half
        # the 93 ms pYIN window, so a shorter same-pitch run before a re-attack is the window reaching the new note.
        boundary = i == n or path[i] != path[start] or (path[i] != rest and i in attacks and (i - start) / fps > max(minimum_note, REATTACK_LEAD))
        if not boundary:
            continue
        if path[start] != rest:
            peak = rms[start:i].max(initial=0)
            keep = np.flatnonzero(rms[start:i] >= peak * 10 ** (-24 / 20)) if peak > 0 else []
            end = start + int(keep[-1]) + 1 if len(keep) else i
            segment = midi[start:end][voiced[start:end]]
            duration = (end - start) / fps
            if len(segment) and duration >= minimum_note:
                centre = float(np.median(segment))
                key = int(states[path[start]])
                slope = float(np.polyfit(np.arange(len(segment)) / fps, segment, 1)[0]) if len(segment) > 3 else 0.0
                item = {"onset": round(attack_time(float(times[start])), 4), "offset": round(float(times[end - 1] + 1 / fps), 4),
                        "pitch_midi": key, "frequency_hz": round(float(parameters.reference_hz * 2 ** ((centre - 69) / 12)), 2),
                        "deviation_cents": round((centre - key) * 100, 1), "stability_cents": round(float(np.std(segment)) * 100, 1),
                        "voicing": round(float(np.mean(prob[start:end])), 3)}
                if abs(slope) > glide:
                    transitions.append({**item, "slope_semitones_per_second": round(slope, 2)})
                else:
                    vib = _vibrato((segment - centre) * 100, fps)
                    if vib:
                        item["vibrato"] = {"rate_hz": vib[0], "depth_cents": vib[1]}
                    notes.append(item)
            elif len(segment):
                transitions.append({"onset": round(float(times[start]), 4), "offset": round(float(times[end - 1] + 1 / fps), 4),
                                    "pitch_midi": int(states[path[start]]), "kind": "shorter than the minimum note"})
        start = i
    return notes, transitions


class NoteParameters(PitchParameters):
    minimum_note_ms: float = Field(default=50, ge=20, le=500, description="Shorter stretches are reported as ornament or transition candidates, not notes")
    switching_cost: float = Field(default=6.0, ge=1, le=30, description="Log-likelihood cost of changing semitone state; higher merges more")


def _pitch_evidence(signal, rate, parameters):
    y = _resample(signal, rate)
    if len(y) / RATE > parameters.maximum_seconds:
        return None, None, Outcome("unsupported", None, [], f"The interval is longer than maximum_seconds ({parameters.maximum_seconds} s)")
    if _silent(y):
        return None, None, Outcome("no_qualifying_result", {"voiced_fraction": 0.0, "notes": []}, [], "The interval is silent")
    return y, _pyin(y, parameters), None


def _applicability(y, notes, transitions, voiced, prob):
    """Status of a pitch result from its own evidence. Returns (status, reason, evidence)."""
    voiced_fraction = float(np.mean(voiced)) if len(voiced) else 0.0
    mean_probability = float(np.mean(prob[voiced])) if voiced.any() else 0.0
    note_time = sum(n["offset"] - n["onset"] for n in notes)
    glide_time = sum(t["offset"] - t["onset"] for t in transitions if "slope_semitones_per_second" in t)
    support = [s for s in (_harmonic_support(y, n["onset"], n["offset"], n["frequency_hz"]) for n in notes) if s is not None]
    evidence = {"voiced_fraction": round(voiced_fraction, 3), "mean_voicing_probability": round(mean_probability, 3),
                "note_seconds": round(note_time, 3), "transition_seconds": round(glide_time, 3),
                "low_harmonic_share_median": None if not support else round(float(np.median(support)), 3)}
    if voiced_fraction < 0.03:
        return "no_qualifying_result", "No pitched (voiced) frames", evidence
    if mean_probability < 0.3:
        return "insufficient_evidence", "Voicing is too weak for pitch estimates (noise, breath or unpitched sound)", evidence
    if support and np.median(support) < 0.12:
        return "unsupported", ("The estimated fundamentals carry almost none of their own low harmonics: probably several "
                               "simultaneous pitches. This method estimates one pitch at a time"), evidence
    if glide_time > max(note_time, 1e-9):
        return "ambiguous", "Most voiced material glides; no stable notes to report as candidates", evidence
    return "ok", None, evidence


def pitch_contour(signal, rate, subject, parameters):
    y, evidence, early = _pitch_evidence(signal, rate, parameters)
    if early:
        return early
    times, f0, voiced, prob = evidence
    notes, transitions = _segment(y, times, f0, voiced, prob, parameters)
    status, reason, facts = _applicability(y, notes, transitions, voiced, prob)
    midi = _midi(f0, parameters.reference_hz)
    step = max(1, int(np.ceil(len(times) / CONTOUR_POINTS)))
    contour = []
    for i in range(0, len(times), step):
        chunk = midi[i:i + step][voiced[i:i + step]]
        contour.append([round(float(times[i]), 3), None if not len(chunk) else round(float(np.median(chunk)), 3),
                         round(float(np.max(prob[i:i + step])), 3)])
    intervals, start = [], None
    for i, v in enumerate(list(voiced) + [False]):
        if v and start is None:
            start = i
        elif not v and start is not None:
            intervals.append([round(float(times[start]), 3), round(float(times[i - 1] + PITCH_HOP / RATE), 3)])
            start = None
    stable = [n for n in notes if n["stability_cents"] < 40]
    tuning = None if not stable else round(float(np.median([n["deviation_cents"] for n in stable])), 1)
    result = {**facts, "reference_hz": parameters.reference_hz, "frame_seconds": round(PITCH_HOP / RATE, 5),
              "contour": {"columns": ["seconds", "pitch_midi", "voicing_probability"], "resolution_frames": step, "points": contour},
              "voiced_intervals": intervals,
              "tuning_offset_cents": tuning,
              "pitch_range_midi": None if not voiced.any() else [round(float(np.nanmin(midi[voiced])), 2), round(float(np.nanmax(midi[voiced])), 2)]}
    assumptions = ["pYIN single-fundamental estimate; one pitch at a time",
                   f"Equal temperament with A4 = {parameters.reference_hz} Hz; tuning offset is the median deviation of stable note candidates",
                   "Octave errors are possible on weak fundamentals; frequencies below fmin_hz or above fmax_hz are not searched"]
    return Outcome(status, result, assumptions, reason)


def note_candidates(signal, rate, subject, parameters):
    y, evidence, early = _pitch_evidence(signal, rate, parameters)
    if early:
        return early
    times, f0, voiced, prob = evidence
    notes, transitions = _segment(y, times, f0, voiced, prob, parameters, minimum_note=parameters.minimum_note_ms / 1000,
                                  switch=parameters.switching_cost)
    status, reason, facts = _applicability(y, notes, transitions, voiced, prob)
    for item in notes + transitions:
        item["source_frames"] = [_source_frame(subject, item["onset"]), _source_frame(subject, item["offset"])]
    stable = [n for n in notes if n["stability_cents"] < 40]
    result = {**facts, "reference_hz": parameters.reference_hz,
              "tuning_offset_cents": None if not stable else round(float(np.median([n["deviation_cents"] for n in stable])), 1),
              "notes": notes if status == "ok" else [], "withheld_notes": [] if status == "ok" else notes,
              "transitions": transitions}
    assumptions = ["Monophonic material: one sounding pitch at a time",
                   "Notes are semitone states of a Viterbi segmentation of pYIN frames; repeated notes split only at a clear re-attack at least 100 ms into the note",
                   "Onsets and offsets are acoustic estimates in seconds of the interval; they are not quantized and carry no meter",
                   "Vibrato is reported inside a note and never split; steady glides are transitions, not notes",
                   f"Stretches shorter than {parameters.minimum_note_ms:g} ms (for example grace notes) are reported as transitions only"]
    if status != "ok":
        assumptions.append("Candidates found despite the status are listed under withheld_notes for inspection and are not offered as notes")
    return Outcome(status, result, assumptions, reason)


register(Method(
    id="pitch-contour", version=1, category="measured", level="acoustic", subject="audio",
    purpose="Fundamental frequency over time with voicing, voiced intervals, pitch range and tuning offset of one audio interval.",
    facets=(), compute=pitch_contour, parameters=PitchParameters,
    applicability="Monophonic pitched material (a melody, bass line, sustained Sound or isolated voice). Abstains on silence, noise, chords and gliding material.",
    score={**NOT_PROBABILITY, "name": "voicing probability per frame",
           "meaning": "pYIN's voicing probability: an algorithmic posterior under its own model, not a calibrated probability of a pitch",
           "comparable": "Between frames of one Observation"}))

register(Method(
    id="note-candidates", version=1, category="estimated", level="acoustic", subject="audio",
    purpose="Candidate notes (onset, offset, pitch, deviation, stability, vibrato) and transitions of monophonic audio.",
    facets=(), compute=note_candidates, parameters=NoteParameters,
    applicability="Monophonic pitched material. Polyphony is unsupported; silence gives no result; noise is insufficient evidence; mostly gliding material is ambiguous.",
    score={"probability": False, "kind": "heuristic-rank", "name": "voicing",
           "meaning": "Mean pYIN voicing probability over a candidate: evidence strength, not the probability that the note is right",
           "comparable": "Between candidates of one Observation"}))


# ---- Onsets ---------------------------------------------------------------------------------------------------------

class OnsetParameters(Parameters):
    maximum_seconds: float = Field(default=600, gt=0, le=3600)
    delta: float = Field(default=0.07, ge=0.0, le=1.0, description="Peak-picking threshold above the local mean of normalized onset strength")
    minimum_interval_seconds: float = Field(default=0.03, ge=0.0, le=1.0, description=(
        "Shortest time between two reported onsets; a later peak inside it is ignored. Raise it (e.g. 0.12) for "
        "synthetic or legato material where the settling of one attack gives a second peak"))


def _onsets(y, delta=0.07, minimum_interval=0.03):
    import librosa
    envelope = librosa.onset.onset_strength(y=y, sr=RATE, hop_length=ONSET_HOP)
    if envelope.max(initial=0) <= 1e-9:
        return envelope, np.array([]), np.array([])
    frames = librosa.onset.onset_detect(onset_envelope=envelope, sr=RATE, hop_length=ONSET_HOP, delta=delta,
                                        wait=max(1, int(round(minimum_interval * RATE / ONSET_HOP))))
    return envelope, librosa.frames_to_time(frames, sr=RATE, hop_length=ONSET_HOP), envelope[frames] / envelope.max()


def onsets(signal, rate, subject, parameters):
    y = _resample(signal, rate)
    if len(y) / RATE > parameters.maximum_seconds:
        return Outcome("unsupported", None, [], f"The interval is longer than maximum_seconds ({parameters.maximum_seconds} s)")
    if _silent(y):
        return Outcome("no_qualifying_result", {"onsets": []}, [], "The interval is silent")
    _, times, strength = _onsets(y, parameters.delta, parameters.minimum_interval_seconds)
    rows = [{"seconds": round(float(t), 4), "source_frame": _source_frame(subject, float(t)), "strength": round(float(s), 3)}
            for t, s in zip(times, strength)]
    seconds = len(y) / RATE
    result = {"onsets": rows, "count": len(rows), "density_per_second": round(len(rows) / seconds, 3) if seconds else None,
              "resolution_seconds": round(ONSET_HOP / RATE, 5)}
    return Outcome("ok" if rows else "no_qualifying_result", result,
                   ["Spectral-flux onset strength; an onset is a change in the spectrum, not necessarily a musical note",
                    "Soft or slowly rising attacks can be missed; strong timbral changes inside one sound can be reported"],
                   None if rows else "No onset rose above the threshold")


register(Method(
    id="onsets", version=1, category="measured", level="acoustic", subject="audio",
    purpose="Onset times and strengths of one audio interval, with onset density.",
    facets=(), compute=onsets, parameters=OnsetParameters,
    applicability="Any audio; slowly evolving material may have few or no onsets, which is a valid result.",
    score={**NOT_PROBABILITY, "name": "strength", "meaning": "Onset strength normalized to the strongest onset of this interval",
           "comparable": "Between onsets of one Observation"}))


# ---- Tempo -----------------------------------------------------------------------------------------------------------

class TempoParameters(Parameters):
    minimum_bpm: float = Field(default=30, ge=20, le=200)
    maximum_bpm: float = Field(default=320, ge=60, le=600)
    candidates: int = Field(default=4, ge=1, le=8)
    tolerance_ms: float = Field(default=35, ge=5, le=100, description="An onset within this distance of a grid position supports it")
    maximum_seconds: float = Field(default=900, gt=0, le=3600)


RELATIONS = (("same", 1.0), ("double", 2.0), ("half", 0.5), ("triple", 3.0), ("third", 1 / 3), ("3:2", 1.5), ("2:3", 2 / 3))


def _grid(onset_times, bpm, tolerance, span):
    """Best period near bpm and phase: (refined bpm, phase s, support = share of grid positions with an onset,
    coverage = share of onsets on the grid)."""
    best = (0.0, 0.0, bpm, 0.0)
    for candidate in np.linspace(bpm * 0.97, bpm * 1.03, 61):
        period = 60 / candidate
        for phase in np.linspace(0, period, 32, endpoint=False):
            distance = np.abs(((onset_times - phase + period / 2) % period) - period / 2)
            coverage = float(np.mean(distance < tolerance))
            grid = np.arange(phase, span[1] + 1e-9, period)
            grid = grid[(grid >= span[0] - tolerance) & (grid <= span[1] + tolerance)]
            if not len(grid):
                continue
            nearest = np.min(np.abs(grid[:, None] - onset_times[None, :]), axis=1)
            support = float(np.mean(nearest < tolerance))
            if (support, coverage) > best[:2]:
                best = (support, coverage, float(candidate), float(phase))
    support, coverage, refined, phase = best
    return refined, phase, support, coverage


def tempo_candidates(signal, rate, subject, parameters):
    import librosa
    y = _resample(signal, rate)
    if len(y) / RATE > parameters.maximum_seconds:
        return Outcome("unsupported", None, [], f"The interval is longer than maximum_seconds ({parameters.maximum_seconds} s)")
    if _silent(y):
        return Outcome("no_qualifying_result", {"candidates": []}, [], "The interval is silent")
    hop = 256
    envelope = librosa.onset.onset_strength(y=y, sr=RATE, hop_length=hop)
    _, onset_times, _ = _onsets(y)
    assumptions = ["Tempo is a periodicity of onsets; the metrical level (which pulse is the beat) is not decidable from audio alone",
                   "Candidates assume a steady pulse; gradual tempo change lowers grid support and leads to abstention",
                   "Nothing here changes a project's authored tempo"]
    if len(onset_times) < 8:
        return Outcome("insufficient_evidence", {"onsets": int(len(onset_times)), "candidates": []}, assumptions,
                       "Fewer than eight onsets: no pulse can be established")
    tempogram = librosa.feature.tempogram(onset_envelope=envelope, sr=RATE, hop_length=hop, win_length=384)
    strength = tempogram.mean(axis=1)
    bpms = librosa.tempo_frequencies(len(strength), sr=RATE, hop_length=hop)
    keep = np.flatnonzero((bpms >= parameters.minimum_bpm) & (bpms <= parameters.maximum_bpm))
    a, b = strength[keep], bpms[keep]
    peaks = sorted((i for i in range(1, len(a) - 1) if a[i] >= a[i - 1] and a[i] >= a[i + 1]), key=lambda i: -a[i])
    clarity = float(a[peaks[0]] / (a.mean() + 1e-12)) if peaks else 0.0
    span = (float(onset_times[0]), float(onset_times[-1]))
    candidates = []
    for i in peaks:
        bpm = float(b[i])
        if any(abs(bpm - c["periodicity_bpm"]) / c["periodicity_bpm"] < 0.04 for c in candidates):
            continue
        refined, phase, support, coverage = _grid(onset_times, bpm, parameters.tolerance_ms / 1000, span)
        candidates.append({"periodicity_bpm": round(bpm, 2), "bpm": round(refined, 2), "salience": round(float(a[i] / a[peaks[0]]), 3),
                           "grid_support": round(support, 3), "onset_coverage": round(coverage, 3), "phase_seconds": round(phase, 4)})
        if len(candidates) >= parameters.candidates:
            break
    for c in candidates:
        ratio = c["bpm"] / candidates[0]["bpm"]
        c["relation_to_first"] = next((name for name, value in RELATIONS if abs(ratio - value) / value < 0.04), "other")
        # A pulse is consistent when onsets occupy most of its grid positions and a fair share of the onsets lies on it;
        # support alone is easy to reach by searching period and phase over sparse, irregular onsets.
        c["consistent"] = c["grid_support"] >= 0.75 and c["onset_coverage"] >= 0.45
    consistent = [c for c in candidates if c["consistent"]]
    result = {"onsets": int(len(onset_times)), "pulse_clarity": round(clarity, 2), "candidates": candidates}
    if not consistent or clarity < 2.0:
        return Outcome("insufficient_evidence", result, assumptions,
                       "No candidate pulse has onsets at three quarters of its grid positions with at least 45 % of the onsets on its grid (rubato, irregular timing, or no pulse)")
    related = [c for c in consistent[1:] if c["relation_to_first"] in {"double", "half", "triple", "third", "3:2", "2:3"} and c["salience"] >= 0.5]
    result["metrical_level_ambiguous"] = bool(related)
    lead = consistent[0]
    period = 60 / lead["bpm"]
    beats = np.arange(lead["phase_seconds"], len(y) / RATE, period)
    result["beat_candidates"] = {"bpm": lead["bpm"], "seconds": [round(float(t), 4) for t in beats[:4000]],
                                 "truncated": bool(len(beats) > 4000)}
    # Grouping evidence: periodicity of onset strength sampled at the beat candidates (not a meter claim).
    at = np.clip((beats * RATE / hop).astype(int), 0, len(envelope) - 1)
    accents = envelope[at] - envelope[at].mean()
    grouping = {}
    if len(accents) >= 16 and np.any(accents):
        for lag in (2, 3, 4):
            grouping[str(lag)] = round(float(np.dot(accents[:-lag], accents[lag:]) / np.dot(accents, accents)), 3)
    result["accent_periodicity"] = {"by_beats": grouping,
                                    "meaning": "Normalized autocorrelation of onset strength at beat candidates; a hint about grouping, not a meter"}
    return Outcome("ok", result, assumptions)


register(Method(
    id="tempo-candidates", version=1, category="estimated", level="acoustic", subject="audio",
    purpose="Ranked tempo candidates with their metrical relations, grid support, beat candidates and accent periodicity.",
    facets=(), compute=tempo_candidates, parameters=TempoParameters,
    applicability="Material with a steady pulse. Abstains on rubato, drones, sparse or noisy material. Meter is not estimated.",
    score={"probability": False, "kind": "heuristic-rank", "name": "salience and grid support",
           "meaning": "Salience is tempogram strength relative to the strongest periodicity; grid support is the share of grid positions with an onset. "
                      "Neither says which candidate is 'the' tempo",
           "comparable": "Between candidates of one Observation"}))


# ---- Tonal candidates ------------------------------------------------------------------------------------------------

class TonalParameters(Parameters):
    profile: Literal["krumhansl-kessler-1982", "temperley-kostka-payne-2007"] = "krumhansl-kessler-1982"
    candidates: int = Field(default=6, ge=1, le=24)
    chord_segment_seconds: float | None = Field(default=None, gt=0.1, le=8, description="Estimate chord candidates per fixed segment; omit for keys only")
    minimum_correlation: float = Field(default=0.5, ge=0, le=1, description="Below this no key reading is offered")
    maximum_seconds: float = Field(default=900, gt=0, le=3600)


def _profiles(parameters):
    from .music_theory.knowledge import load
    collection, _ = load("key-profiles")
    entry = next(e for e in collection.typed() if e.id == parameters.profile)
    return np.array(entry.major), np.array(entry.minor)


def _qualities():
    from .music_theory.knowledge import load
    collection, _ = load("western-tonal-chord-qualities")
    return [(q.id, q.harte, q.steps) for q in collection.typed() if len(q.steps) <= 4]


NAMES = ("C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B")


def tonal_candidates(signal, rate, subject, parameters):
    import librosa
    y = _resample(signal, rate)
    if len(y) / RATE > parameters.maximum_seconds:
        return Outcome("unsupported", None, [], f"The interval is longer than maximum_seconds ({parameters.maximum_seconds} s)")
    if _silent(y):
        return Outcome("no_qualifying_result", {"candidates": []}, [], "The interval is silent")
    hop = 1024
    chroma = librosa.feature.chroma_cqt(y=y, sr=RATE, hop_length=hop, tuning=0.0)
    distribution = chroma.sum(axis=1)
    distribution = distribution / distribution.sum()
    major, minor = _profiles(parameters)
    readings = []
    for mode, profile in (("major", major), ("minor", minor)):
        for tonic in range(12):
            r = float(np.corrcoef(distribution, np.roll(profile, tonic))[0, 1])
            readings.append({"tonic_pitch_class": tonic, "tonic": NAMES[tonic], "mode": mode, "correlation": round(r, 4)})
    readings.sort(key=lambda r: -r["correlation"])
    result = {"pitch_class_distribution": [round(float(v), 4) for v in distribution], "profile": parameters.profile,
              "candidates": readings[:parameters.candidates]}
    assumptions = ["Constant-Q chroma folds every octave into twelve equal-tempered pitch classes at A4 = 440 Hz; harmonics add energy to related classes",
                   "Key readings are correlations with a Western tonal key profile; they are interpretations within that tradition"]
    if parameters.chord_segment_seconds:
        templates = _qualities()
        frames = max(1, int(round(parameters.chord_segment_seconds * RATE / hop)))
        segments = []
        for start in range(0, chroma.shape[1], frames):
            vector = chroma[:, start:start + frames].mean(axis=1)
            norm = np.linalg.norm(vector)
            if norm < 1e-9:
                continue
            scored = []
            for quality, harte, steps in templates:
                for root in range(12):
                    template = np.zeros(12)
                    template[[(root + s) % 12 for s in steps]] = 1
                    scored.append((float(vector @ template / (norm * np.linalg.norm(template))), root, quality, harte))
            scored.sort(key=lambda s: -s[0])
            segments.append({"seconds": [round(start * hop / RATE, 3), round(min(chroma.shape[1], start + frames) * hop / RATE, 3)],
                             "candidates": [{"root": NAMES[root], "quality": quality, "label": f"{NAMES[root]}:{harte}", "similarity": round(score, 4)}
                                            for score, root, quality, harte in scored[:3]]})
        result["chords"] = {"segments": segments, "similarity": "cosine of mean chroma and a binary chord template"}
        assumptions.append("Chord candidates are template matches on controlled material; on full mixes they are weak evidence, not a transcription")
    best = readings[0]["correlation"]
    if best < parameters.minimum_correlation:
        return Outcome("no_qualifying_result", result, assumptions,
                       f"No key profile correlates above {parameters.minimum_correlation} (non-tonal or ambiguous pitch content)")
    if readings[1]["correlation"] >= best - 0.03:
        return Outcome("ambiguous", result, assumptions, "The first two key readings are not separable")
    return Outcome("ok", result, assumptions)


register(Method(
    id="tonal-candidates", version=1, category="estimated", level="acoustic", subject="audio",
    purpose="Pitch-class distribution, ranked key readings and optional chord candidates of one audio interval.",
    facets=(), compute=tonal_candidates, parameters=TonalParameters,
    knowledge=lambda p: ("key-profiles", "western-tonal-chord-qualities") if p.chord_segment_seconds else ("key-profiles",),
    applicability="Pitched material in 12-tone equal temperament. Non-tonal, unpitched or microtonal material gives no reading.",
    score={"probability": False, "kind": "similarity", "name": "correlation",
           "meaning": "Pearson correlation of the chroma distribution with a rotated key profile (-1 to 1); chord similarity is a cosine (0 to 1)",
           "comparable": "Between candidates of one Observation"}))
