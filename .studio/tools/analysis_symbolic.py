# SPDX-License-Identifier: GPL-3.0-or-later
"""Symbolic analysis methods over the identity-preserving musical view.

Methods read authored beat time and authored keys only. They never correct the score: where an
estimate disagrees with authored context, both are reported with their evidence.
"""
from collections import Counter, defaultdict
from decimal import Decimal
from statistics import median
from typing import Literal

from pydantic import Field

from .analysis import Method, Outcome, Parameters, register
from .composition import beat
from .musical_view import ref_key
from .music_theory.interval import IntervalSize
from .music_theory.keys import key_candidates, parse_key, profile_ids
from .music_theory.pitch import CLASS_NAMES


class Tonal(Parameters):
    exclude_tracks: list[str] = Field(default_factory=list, max_length=64)
    unknown_pitchedness: Literal["include", "exclude"] = Field(
        default="include", description="How note events on Tracks without authored pitchedness are treated")


def tonal_rows(view, rows, parameters):
    """Pitched material for tonal methods, with every inclusion assumption made explicit.

    Trigger events are never tonal. Tracks authored as unpitched are excluded; mixed and undeclared
    Tracks follow the parameters and are recorded as assumptions, never inferred from instrument names."""
    contexts = {t["id"]: t["context"] for t in view["tracks"]}
    assumptions, kept = [], []
    audio = view.get("audio_clips") or []
    if audio:
        lanes = sorted({a["ref"]["track"] for a in audio})
        assumptions.append(f"{len(audio)} Audio Clips on {', '.join(lanes)} are recorded audio and are not part of symbolic analysis")
    triggers = sum(r["kind"] == "trigger" for r in rows)
    if triggers:
        assumptions.append(f"{triggers} trigger events are not pitched material and were excluded")
    by_track = defaultdict(list)
    for row in rows:
        if row["kind"] != "trigger":
            by_track[row["ref"]["track"]].append(row)
    for track, items in sorted(by_track.items()):
        pitchedness = contexts[track]["pitchedness"]
        if track in parameters.exclude_tracks:
            assumptions.append(f"Track {track} excluded by parameter")
        elif pitchedness == "unpitched":
            assumptions.append(f"Track {track} is authored as unpitched and was excluded")
        elif pitchedness == "unknown" and parameters.unknown_pitchedness == "exclude":
            assumptions.append(f"Track {track} has no authored pitchedness and was excluded")
        else:
            if pitchedness == "unknown":
                assumptions.append(f"Track {track} has no authored pitchedness; its {len(items)} note events were treated as pitched")
            elif pitchedness == "mixed":
                assumptions.append(f"Track {track} is authored as mixed; its note events were treated as pitched")
            kept.extend(items)
    kept.sort(key=lambda r: (beat(r["beat"]), r["ref"]["track"], r["key"]))
    return kept, assumptions


def distribution(rows):
    weights, counts = [0.0] * 12, [0] * 12
    for row in rows:
        weights[row["key"] % 12] += float(row["duration"])
        counts[row["key"] % 12] += 1
    return [round(w, 9) for w in weights], counts


def compute_distribution(view, rows, parameters):
    rows, assumptions = tonal_rows(view, rows, parameters)
    if not rows:
        return Outcome("not_applicable", None, assumptions, "No pitched material in scope")
    weights, counts = distribution(rows)
    return Outcome("ok", {"pitch_classes": CLASS_NAMES, "duration_weights": weights, "counts": counts,
                          "occurrences": len(rows), "tracks": sorted({r["ref"]["track"] for r in rows})}, assumptions)


register(Method(
    id="pitch-class-distribution", version=1, category="derived", level="meso",
    purpose="Duration-weighted and counted pitch-class content of the selected pitched material.",
    facets=("selection", "pitch", "timing", "track_context"), compute=compute_distribution, parameters=Tonal,
    applicability="Pitched note events and sung vocal notes; triggers and unpitched tracks are excluded."))


class KeyParameters(Tonal):
    profile: str = Field(default="krumhansl-kessler-1982", description="A key-profiles collection entry")
    minimum_occurrences: int = Field(default=8, ge=1, le=10_000)
    ambiguity_margin: float = Field(default=.02, ge=0, le=1,
                                    description="Correlation difference below which the top keys are reported as ambiguous")
    top: int = Field(default=6, ge=1, le=24)


def compute_keys(view, rows, parameters):
    if parameters.profile not in profile_ids():
        return Outcome("unsupported", None, [], f"Unknown key profile {parameters.profile}")
    rows, assumptions = tonal_rows(view, rows, parameters)
    authored_text = view["authored_context"]["key"]
    authored, unparsed = parse_key(authored_text)
    comparison = {"text": authored_text, "parsed": authored, "unparsed_reason": unparsed}
    weights, _ = distribution(rows)
    if len(rows) < parameters.minimum_occurrences or sum(w > 0 for w in weights) < 3:
        return Outcome("insufficient_evidence", {"authored": comparison, "candidates": []}, assumptions,
                       f"{len(rows)} pitched events and {sum(w > 0 for w in weights)} pitch classes are below the minimum")
    ranked = key_candidates(weights, parameters.profile)
    if not ranked:
        return Outcome("insufficient_evidence", {"authored": comparison, "candidates": []}, assumptions,
                       "Every pitch class has the same weight, so no key correlation is defined")
    if authored:
        position = next(i for i, c in enumerate(ranked) if c["tonic_pitch_class"] == authored["tonic_pitch_class"]
                        and c["mode"] == authored["mode"])
        comparison.update(rank=position + 1, correlation=ranked[position]["correlation"],
                          agrees_with_top=position == 0)
    margin = round(ranked[0]["correlation"] - ranked[1]["correlation"], 6)
    typed = []
    for item in view["authored_context"]["annotations"]:
        if item["kind"] != "key" or item["value"]["mode"] not in {"major", "minor"}:
            continue
        from .music_theory.pitch import parse_spelling
        tonic = parse_spelling(item["value"]["tonic"]).pitch_class
        rank = next(i + 1 for i, c in enumerate(ranked) if c["tonic_pitch_class"] == tonic and c["mode"] == item["value"]["mode"])
        typed.append({"annotation": item["id"], "key": f"{item['value']['tonic']} {item['value']['mode']}",
                      "target": item["target"], "rank": rank})
    result = {"candidates": ranked[:parameters.top], "margin": margin, "authored": comparison,
              "annotations": typed, "weights": weights}
    if margin < parameters.ambiguity_margin:
        return Outcome("ambiguous", result, assumptions,
                       f"The top two keys differ by {margin} correlation, below the margin {parameters.ambiguity_margin}")
    return Outcome("ok", result, assumptions)


register(Method(
    id="key-candidates", version=1, category="estimated", level="meso",
    purpose="Rank the 24 major and minor keys by correlating duration-weighted pitch-class content with a published key profile, and compare with the authored key text.",
    facets=("selection", "pitch", "timing", "track_context", "legacy_tonal", "annotations"), compute=compute_keys,
    parameters=KeyParameters, knowledge=lambda p: ("key-profiles",),
    applicability="Tonal material in the major/minor system; modal, atonal or very short material gives weak or ambiguous rankings.",
    score={"name": "correlation", "range": [-1, 1], "probability": False,
           "meaning": "Pearson correlation between the scope's pitch-class weights and a rotated profile",
           "comparable": "Only among candidates of one observation; not across scopes, profiles or projects"}))


def lines(rows):
    by_track = defaultdict(list)
    for row in rows:
        by_track[row["ref"]["track"]].append(row)
    return by_track


def compute_intervals(view, rows, parameters):
    rows, assumptions = tonal_rows(view, rows, parameters)
    if not rows:
        return Outcome("not_applicable", None, assumptions, "No pitched material in scope")
    tracks = {}
    for track, items in sorted(lines(rows).items()):
        onsets = defaultdict(list)
        for row in items:
            onsets[beat(row["beat"])].append(row)
        ordered = sorted(onsets.items())
        steps, simultaneities = [], 0
        for (_, left), (_, right) in zip(ordered, ordered[1:]):
            if len(left) > 1 or len(right) > 1:
                simultaneities += 1
                continue
            a, b = left[0], right[0]
            size = IntervalSize(semitones=b["key"] - a["key"])
            steps.append({"from": a["ref"], "to": b["ref"], "semitones": size.semitones,
                          "interval_class": size.interval_class, "direction": size.direction,
                          "onset_gap": float(beat(b["beat"]) - beat(a["beat"])),
                          "rest": float(beat(b["beat"]) - beat(a["beat"]) - beat(a["duration"])) > 0})
        histogram = Counter(abs(s["semitones"]) for s in steps)
        tracks[track] = {"steps": steps, "skipped_simultaneities": simultaneities,
                         "contour": "".join({"up": "U", "down": "D", "unison": "R"}[s["direction"]] for s in steps),
                         "size_histogram": {str(k): v for k, v in sorted(histogram.items())},
                         "conjunct": sum(abs(s["semitones"]) <= 2 for s in steps),
                         "disjunct": sum(abs(s["semitones"]) > 2 for s in steps)}
        if simultaneities:
            assumptions.append(f"Track {track}: {simultaneities} successions involving simultaneous onsets were skipped; no voice separation is attempted")
    if not any(t["steps"] for t in tracks.values()):
        return Outcome("no_qualifying_result", {"tracks": tracks}, assumptions, "No successive single-note onsets in scope")
    return Outcome("ok", {"tracks": tracks}, assumptions)


register(Method(
    id="melodic-intervals", version=1, category="derived", level="micro",
    purpose="Successive melodic intervals, contour and conjunct/disjunct motion per Track.",
    facets=("selection", "pitch", "timing", "track_context"), compute=compute_intervals, parameters=Tonal,
    applicability="Monophonic successions per Track; successions touching simultaneous onsets are skipped and counted."))


def compute_register(view, rows, parameters):
    rows, assumptions = tonal_rows(view, rows, parameters)
    if not rows:
        return Outcome("not_applicable", None, assumptions, "No pitched material in scope")
    result = {}
    for track, items in sorted(lines(rows).items()):
        keys = [r["key"] for r in items]
        octaves = Counter(k // 12 - 1 for k in keys)
        result[track] = {"lowest": min(keys), "highest": max(keys), "span": max(keys) - min(keys),
                         "median": median(keys), "octaves": {str(k): v for k, v in sorted(octaves.items())}}
    keys = [r["key"] for r in rows]
    return Outcome("ok", {"tracks": result, "overall": {"lowest": min(keys), "highest": max(keys),
                                                        "median": median(keys)}}, assumptions)


register(Method(
    id="register", version=1, category="derived", level="micro",
    purpose="Lowest, highest, median and octave distribution of pitched material per Track (MIDI keys; octave 4 contains key 60).",
    facets=("selection", "pitch", "track_context"), compute=compute_register, parameters=Tonal,
    applicability="Pitched note events and sung vocal notes."))


# ---- Micro: rhythm and dynamics ---------------------------------------------------------------

def metric_position(value, meter_beats=4):
    """Classify an onset in 4/4: downbeat, beat, eighth offbeat, sixteenth, or other subdivision."""
    position = beat(value) % meter_beats
    if position == 0:
        return "downbeat"
    if position % 1 == 0:
        return "beat"
    if position % 1 == beat(.5):
        return "eighth-offbeat"
    if (position * 4) % 1 == 0:
        return "sixteenth"
    return "other"


class Rhythm(Parameters):
    include_triggers: bool = Field(default=True, description="Trigger events have rhythm even though they are not pitched")


def compute_rhythm(view, rows, parameters):
    rows = [r for r in rows if parameters.include_triggers or r["kind"] != "trigger"]
    if not rows:
        return Outcome("not_applicable", None, [], "No events in scope")
    result = {}
    for track, items in sorted(lines(rows).items()):
        onsets = sorted({beat(r["beat"]) for r in items})
        iois = Counter(str(_n(b - a)) for a, b in zip(onsets, onsets[1:]))
        positions = Counter(metric_position(r["beat"]) for r in items)
        syncopated = sum(1 for r in items if metric_position(r["beat"]) in {"eighth-offbeat", "sixteenth", "other"}
                         and beat(r["beat"]) // 1 != (beat(r["beat"]) + beat(r["duration"])) // 1
                         and (beat(r["beat"]) + beat(r["duration"])) % 1 != 0)
        result[track] = {"events": len(items), "onsets": len(onsets),
                         "durations": {str(k): v for k, v in sorted(Counter(_n(beat(r["duration"])) for r in items).items())},
                         "inter_onset_intervals": dict(sorted(iois.items(), key=lambda kv: float(kv[0]))),
                         "metric_positions": dict(sorted(positions.items())),
                         "syncopated_onsets": syncopated}
    return Outcome("ok", {"tracks": result, "meter": view["meter"]},
                   ["Metric positions assume the authored 4/4 meter with beat 0 as a downbeat",
                    "A syncopated onset starts off the beat and sustains across the next beat"])


def _n(value):
    value = float(value)
    return int(value) if value.is_integer() else value


register(Method(
    id="rhythm-profile", version=1, category="derived", level="micro",
    purpose="Durations, inter-onset intervals, metric positions and syncopated onsets per Track.",
    facets=("selection", "timing", "tempo"), compute=compute_rhythm, parameters=Rhythm,
    applicability="All events, including triggers; authored 4/4 meter only."))


def compute_dynamics(view, rows, parameters):
    rows = [r for r in rows if r["velocity"] is not None]
    if not rows:
        return Outcome("not_applicable", None, [], "No events with authored velocity in scope (vocal notes have none)")
    result = {}
    for track, items in sorted(lines(rows).items()):
        values = [r["velocity"] for r in items]
        result[track] = {"events": len(values), "lowest": min(values), "highest": max(values),
                         "median": median(values), "mean": round(sum(values) / len(values), 3)}
    sections = {}
    for section in view["sections"]:
        inside = [r["velocity"] for r in rows if beat(section["start"]) <= beat(r["beat"]) < beat(section["end"])]
        if inside:
            sections[section["id"]] = {"events": len(inside), "median": median(inside)}
    return Outcome("ok", {"tracks": result, "sections": sections},
                   ["Velocity is authored MIDI intent (1-127), not measured loudness"])


register(Method(
    id="dynamics", version=1, category="derived", level="micro",
    purpose="Authored velocity range and centre per Track and per section.",
    facets=("selection", "velocity", "timing", "sections"), compute=compute_dynamics,
    applicability="Events with authored velocity; vocal notes have none."))


# ---- Meso: chords and authored harmony ------------------------------------------------------------

def windows(view, segmentation, size):
    """Contiguous analysis spans with an explicit alignment basis."""
    end = beat(view["beats"])
    if segmentation == "authored-harmony":
        labels = view["authored_context"]["harmony"]
        if not labels:
            return [], "The score has no authored harmony labels"
        step = end / len(labels)
        return [(step * i, step * (i + 1), labels[i]) for i in range(len(labels))], (
            f"Legacy harmony has no authored timing; its {len(labels)} labels were aligned to equal spans of {_n(step)} beats")
    if segmentation == "annotations":
        spans = []
        sections = {item["id"]: item for item in view["sections"]}
        for item in view["authored_context"]["annotations"]:
            target = item["target"]
            if item["kind"] != "chord" or target["type"] not in {"span", "section"}:
                continue
            if target["type"] == "section":
                if target["section"] not in sections:
                    continue
                target = {"start": sections[target["section"]]["start"], "end": sections[target["section"]]["end"]}
            spans.append((beat(target["start"]), beat(target["end"]), item["value"]["symbol"]))
        spans.sort(key=lambda span: (span[0], span[1]))
        if not spans:
            return [], "The score has no chord annotations on spans or sections"
        return spans, "Authored chord annotations define the spans; Track filters of annotations are not applied"
    if segmentation == "sections":
        return [(beat(s["start"]), beat(s["end"]), None) for s in view["sections"]], None
    size = beat(size)
    spans, start = [], beat(0)
    while start < end:
        spans.append((start, min(start + size, end), None))
        start += size
    return spans, None


def sounding(rows, low, high):
    """Duration-weighted pitch classes sounding inside [low, high), including sustained notes."""
    weights, lowest = [0.0] * 12, None
    for r in rows:
        start, stop = beat(r["beat"]), beat(r["beat"]) + beat(r["duration"])
        overlap = min(stop, high) - max(start, low)
        if overlap > 0:
            weights[r["key"] % 12] += float(overlap)
            lowest = r["key"] if lowest is None else min(lowest, r["key"])
    return weights, lowest


class ChordParameters(Tonal):
    segmentation: Literal["bars", "beats", "sections", "authored-harmony", "annotations"] = "bars"
    vocabulary: Literal["basic", "extended"] = Field(default="basic", description="basic: triads, sixths and sevenths; extended "
                                                     "adds ninths, added tones, 7sus4, 7b9 and power chords (0.11)")
    inversions: bool = Field(default=False, description="Name the sounding bass of each reading: root position, an inversion "
                                                        "(slash chord) or a bass outside the chord (0.11)")
    span: float = Field(default=4, gt=0, le=64, description="Span in beats for 'beats'; 'bars' uses 4")
    ambiguity_margin: float = Field(default=.05, ge=0, le=1)
    top: int = Field(default=3, ge=1, le=168)


CHORD_SCORE = {"name": "template score", "probability": False, "range": [-1.6, 1.05],
               "meaning": "(weight on chord tones - weight off chord tones)/total, minus 0.15 per absent chord tone and 0.02 per chord tone, plus 0.05 when the lowest sounding pitch class is the root",
               "comparable": "Only among candidates of one span in one observation"}


def chord_spans(view, rows, parameters):
    tonal, assumptions = tonal_rows(view, rows, parameters)
    spans, note = windows(view, parameters.segmentation, 4 if parameters.segmentation == "bars" else parameters.span)
    if note:
        assumptions.append(note)
    assumptions.append("Sustained notes count in every span they sound in; no voice leading or non-chord-tone reduction is applied")
    from .music_theory.chords import template_candidates
    result = []
    for low, high, label in spans:
        weights, lowest = sounding(tonal, low, high)
        from .music_theory.chords import EXTENDED, QUALITIES
        candidates = template_candidates(weights, None if lowest is None else lowest % 12, top=max(parameters.top, 2),
                                         collection=EXTENDED if parameters.vocabulary == "extended" else QUALITIES,
                                         inversions=parameters.inversions)
        item = {"start": _n(low), "end": _n(high), "candidates": candidates[:parameters.top], "weights": [round(w, 6) for w in weights]}
        if label is not None:
            item["authored"] = label
        if not candidates:
            item["status"] = "no-material"
        elif candidates[0]["score"] - candidates[1]["score"] < parameters.ambiguity_margin:
            item["status"] = "ambiguous"
        else:
            item["status"] = "ok"
        result.append(item)
    return result, assumptions


def compute_chords(view, rows, parameters):
    spans, assumptions = chord_spans(view, rows, parameters)
    if not spans:
        return Outcome("not_applicable", None, assumptions, "No spans to analyze")
    if all(s["status"] == "no-material" for s in spans):
        return Outcome("not_applicable", {"spans": spans}, assumptions, "No pitched material in scope")
    counts = Counter(s["status"] for s in spans)
    return Outcome("ok", {"spans": spans, "counts": dict(sorted(counts.items()))}, assumptions)


register(Method(
    id="chord-candidates", version=3, category="estimated", level="meso",
    purpose="Rank chord root and quality templates for each span of sounding pitched material, optionally with ninths, suspensions and the sounding bass (inversions).",
    # Segmentation reads authored harmony, chord annotations, sections or the arrangement length and meter.
    facets=("selection", "pitch", "timing", "track_context", "legacy_tonal", "annotations", "sections", "tempo"), compute=compute_chords,
    parameters=ChordParameters, score=CHORD_SCORE,
    knowledge=lambda p: ("western-tonal-chord-qualities-extended" if p.vocabulary == "extended" else "western-tonal-chord-qualities",),
    applicability="Tertian and suspended chords in the collection; other sonorities rank poorly. Spans are not musical phrase boundaries."))


class HarmonyParameters(Tonal):
    ambiguity_margin: float = Field(default=.05, ge=0, le=1)
    source: Literal["auto", "legacy", "annotations"] = Field(
        default="auto", description="Authored harmony to compare: typed chord annotations when present ('auto'), or legacy text")


def compute_harmony(view, rows, parameters):
    """Compare each authored harmony label with the sounding material of its span. Never corrects either."""
    from .music_theory.chords import parse_chord
    typed = any(a["kind"] == "chord" for a in view["authored_context"]["annotations"])
    source = parameters.source if parameters.source != "auto" else ("annotations" if typed else "legacy")
    if source == "legacy" and not view["authored_context"]["harmony"]:
        return Outcome("not_applicable", None, [], "The score has no authored harmony labels")
    if source == "annotations" and not typed:
        return Outcome("not_applicable", None, [], "The score has no chord annotations")
    chord_parameters = ChordParameters(segmentation="authored-harmony" if source == "legacy" else "annotations", top=168, exclude_tracks=parameters.exclude_tracks,
                                       unknown_pitchedness=parameters.unknown_pitchedness,
                                       ambiguity_margin=parameters.ambiguity_margin)
    spans, assumptions = chord_spans(view, rows, chord_parameters)
    result, tally = [], Counter()
    for span in spans:
        parsed, reason = parse_chord(span["authored"])
        item = {"start": span["start"], "end": span["end"], "authored": span["authored"]}
        total = sum(span["weights"])
        if parsed is None:
            item.update(comparison="unparsed", reason=reason)
        elif total == 0:
            item.update(comparison="no-material")
        else:
            tones = set(parsed.pitch_classes)
            rank = next((i + 1 for i, c in enumerate(span["candidates"])
                         if c["root_pitch_class"] == parsed.root.pitch_class and c["quality"] == parsed.quality), None)
            top = span["candidates"][0]
            item.update(
                parsed=parsed.describe(), chord_tone_weight=round(sum(span["weights"][c] for c in tones) / total, 4),
                missing_chord_tones=sorted(c for c in tones if span["weights"][c] == 0),
                estimate=top, authored_rank=rank, root_agrees=top["root_pitch_class"] == parsed.root.pitch_class,
                comparison="agrees" if rank == 1 else "differs")
            if rank != 1 and span["status"] == "ambiguous":
                item["comparison"] = "ambiguous"
        tally[item["comparison"]] += 1
        result.append(item)
    value = {"source": source, "spans": result, "counts": dict(sorted(tally.items()))}
    if source == "legacy" and spans:
        step = beat(view["beats"]) / len(spans)
        if step % 4:
            # Equal spans that do not fall on whole bars are an unsupported alignment, not evidence: the labels
            # probably summarise the progression rather than follow the timeline.
            return Outcome("insufficient_evidence", value, assumptions,
                           f"Legacy harmony has no timing and its {len(spans)} labels do not divide the arrangement into whole "
                           f"bars ({_n(step)} beats each); the comparison per span is shown but is not reliable evidence")
    return Outcome("ok", value, assumptions)


register(Method(
    id="harmony-comparison", version=1, category="estimated", level="meso",
    purpose="Compare authored harmony labels with chord estimates of the material sounding in their spans, with the evidence for each disagreement.",
    facets=("selection", "pitch", "timing", "track_context", "legacy_tonal", "annotations"), compute=compute_harmony,
    parameters=HarmonyParameters, knowledge=lambda p: ("western-tonal-chord-qualities",), score=CHORD_SCORE,
    applicability="Scores with typed chord annotations, or legacy harmony labels whose timing is assumed to divide the arrangement equally."))


def compute_harmonic_rhythm(view, rows, parameters):
    from .music_theory.chords import parse_chord
    labels = view["authored_context"]["harmony"]
    if not labels:
        return Outcome("not_applicable", None, [], "The score has no authored harmony labels")
    spans, note = windows(view, "authored-harmony", 0)
    changes = [spans[i][0] for i in range(1, len(labels)) if labels[i] != labels[i - 1]]
    sections = []
    for s in view["sections"]:
        low, high = beat(s["start"]), beat(s["end"])
        inside = [c for c in changes if low <= c < high]
        sections.append({"section": s["id"], "changes": len(inside), "beats": _n(high - low),
                         "changes_per_bar": round(len(inside) / float((high - low) / 4), 4)})
    unparsed = sorted({label for label in labels if parse_chord(label)[0] is None})
    return Outcome("ok", {"changes": [_n(c) for c in changes], "sections": sections, "labels": len(labels),
                          "unparsed_labels": unparsed}, [note, "A change is a different label text from the previous span"])


register(Method(
    id="harmonic-rhythm", version=1, category="derived", level="macro",
    purpose="Where the authored harmony changes and how often per section.",
    facets=("legacy_tonal", "sections", "tempo"), compute=compute_harmonic_rhythm,
    applicability="Scores with authored harmony labels; label timing is assumed to divide the arrangement equally."))


# ---- Macro: sections ----------------------------------------------------------------------------

def section_rows(view, rows):
    for s in view["sections"]:
        low, high = beat(s["start"]), beat(s["end"])
        yield s, [r for r in rows if low <= beat(r["beat"]) < high]


def polyphony(rows, low, high):
    """Time-weighted mean and maximum number of simultaneously sounding events (sweep line)."""
    changes = Counter()
    for r in rows:
        start = max(low, beat(r["beat"]))
        stop = min(high, beat(r["beat"]) + beat(r["duration"]))
        if stop > start:
            changes[start] += 1
            changes[stop] -= 1
    total, peak, count, previous = Decimal(0), 0, 0, low
    for mark in sorted(changes):
        total += count * (mark - previous)
        count += changes[mark]
        peak = max(peak, count)
        previous = mark
    return float(total / (high - low)) if high > low else 0.0, peak


def compute_sections(view, rows, parameters):
    pitched, assumptions = tonal_rows(view, rows, parameters)
    pitched_keys = {ref_key(r["ref"]) for r in pitched}
    result = []
    for section, inside in section_rows(view, rows):
        low, high = beat(section["start"]), beat(section["end"])
        tones = [r for r in inside if ref_key(r["ref"]) in pitched_keys]
        mean, peak = polyphony(tones, low, high)
        keys = [r["key"] for r in tones]
        result.append({
            "section": section["id"], "name": section["name"], "start": section["start"], "end": section["end"],
            "events": len(inside), "pitched": len(tones), "triggers": sum(r["kind"] == "trigger" for r in inside),
            "active_tracks": sorted({r["ref"]["track"] for r in inside}),
            "onset_density": round(len({(r["ref"]["track"], r["beat"]) for r in inside}) / float(high - low), 4),
            "mean_sounding_pitched": round(mean, 4), "peak_sounding_pitched": peak,
            "register": None if not keys else {"lowest": min(keys), "highest": max(keys), "median": median(keys)}})
    return Outcome("ok", {"sections": result}, assumptions + [
        "Onset density counts distinct (Track, onset) pairs per beat; texture counts sounding pitched events"])


register(Method(
    id="section-profile", version=1, category="derived", level="macro",
    purpose="Activity, onset density, texture (sounding pitched events) and register per section.",
    facets=("selection", "pitch", "timing", "track_context", "sections"), compute=compute_sections, parameters=Tonal,
    applicability="Every score with sections; tracks without authored pitchedness follow the tonal parameters for texture and register."))


def cosine(a, b):
    na, nb = sum(x * x for x in a) ** .5, sum(x * x for x in b) ** .5
    return None if na == 0 or nb == 0 else round(sum(x * y for x, y in zip(a, b)) / (na * nb), 4)


def compute_similarity(view, rows, parameters):
    pitched, assumptions = tonal_rows(view, rows, parameters)
    tracks = sorted({t["id"] for t in view["tracks"]})
    profiles = []
    for section, inside in section_rows(view, rows):
        tones = [r for r in pitched if beat(section["start"]) <= beat(r["beat"]) < beat(section["end"])]
        length = float(beat(section["end"]) - beat(section["start"]))
        profiles.append({"id": section["id"], "pcs": distribution(tones)[0],
                         "density": [sum(r["ref"]["track"] == t for r in inside) / length for t in tracks],
                         "patterns": {r["ref"].get("pattern") for r in inside} - {None}})
    pairs = []
    for i, a in enumerate(profiles):
        for b in profiles[i + 1:]:
            union = a["patterns"] | b["patterns"]
            pairs.append({"sections": [a["id"], b["id"]], "pitch_class_cosine": cosine(a["pcs"], b["pcs"]),
                          "track_density_cosine": cosine(a["density"], b["density"]),
                          "shared_pattern_families": round(len(a["patterns"] & b["patterns"]) / len(union), 4) if union else None})
    if not pairs:
        return Outcome("not_applicable", None, assumptions, "Fewer than two sections")
    return Outcome("ok", {"pairs": pairs}, assumptions + [
        "Three separate similarities are reported; they are not combined into one score"])


register(Method(
    id="section-similarity", version=1, category="derived", level="macro",
    purpose="Pairwise section similarity of pitch-class content, per-Track activity and shared Pattern families, reported separately.",
    facets=("selection", "pitch", "timing", "track_context", "sections"), compute=compute_similarity, parameters=Tonal,
    applicability="Scores with at least two sections.",
    score={"name": "cosine and Jaccard", "probability": False, "range": [0, 1],
           "meaning": "Cosine of duration-weighted pitch classes; cosine of per-Track events per beat; Jaccard of Pattern families",
           "comparable": "Each measure only with the same measure among sections of one observation"}))
