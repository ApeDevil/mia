# SPDX-License-Identifier: GPL-3.0-or-later
"""Compositional Intelligence (Mia 0.11): harmonic function, cadences and voice leading.

Readings are stated within a named tradition (the common-practice knowledge collections) and always with their
alternatives. A chord outside the tradition's vocabulary is reported as unexplained, and a voice-leading pattern the
tradition avoids is reported as "differs from convention X", never as an error. Mia never corrects the score.
"""
from collections import Counter, defaultdict
from decimal import Decimal
from typing import Literal

from pydantic import Field

from .analysis import Method, Outcome, register
from .analysis_symbolic import ChordParameters, _n, chord_spans, distribution, tonal_rows
from .composition import beat
from .music_theory.chords import EXTENDED as QUALITIES
from .music_theory.knowledge import entries
from .music_theory.pitch import CLASS_NAMES

FUNCTIONS = "harmonic-functions-common-practice"
CADENCES = "cadence-patterns-common-practice"
CONVENTIONS = "voice-leading-conventions-common-practice"
INTERVALS = "western-tonal-intervals"
TRADITION = "Western common-practice tonal harmony"

READING_SCORE = {"name": "chord template score", "probability": False, "range": [-1.6, 1.05],
                 "meaning": "The chord-candidates template score of the chord a reading interprets; the Roman numeral adds no score",
                 "comparable": "Only among readings of one span in one observation"}


class FunctionParameters(ChordParameters):
    key: str | None = Field(default=None, description="Assumed key such as 'D minor'; estimated from the scope when omitted")
    readings: int = Field(default=3, ge=1, le=8, description="Chord candidates per span that are read as functions")
    modulation_window: int = Field(default=4, ge=2, le=32, description="Spans per window for local key candidates")
    profile: str = "krumhansl-kessler-1982"
    vocabulary: Literal["basic", "extended"] = "extended"
    inversions: bool = True


def _keys(view, rows, parameters):
    """Assumed keys: the given one (an assumption, not an estimate) or the top estimates of the scope."""
    from .music_theory.keys import key_candidates, parse_key
    if parameters.key:
        parsed, reason = parse_key(parameters.key)
        if parsed is None:
            raise ValueError(f"Unreadable key '{parameters.key}': {reason}")
        return [{"key": parameters.key, "tonic_pitch_class": parsed["tonic_pitch_class"], "mode": parsed["mode"], "basis": "given"}], None
    weights, _ = distribution(rows)
    ranked = key_candidates(weights, parameters.profile)
    if not ranked:
        return [], "No key correlation is defined for this material"
    keys = [{**ranked[0], "basis": "estimated"}]
    if ranked[0]["correlation"] - ranked[1]["correlation"] < .02:
        keys.append({**ranked[1], "basis": "estimated"})
    return keys, None


THIRDS = {3, 4}


def _steps(quality):
    return set(entries(QUALITIES)[quality].steps) if quality in entries(QUALITIES) else None


def _readings(candidate, key, table, sounding=None):
    """Readings of one candidate in one key. When the candidate's third does not sound (an open fifth, or a seventh
    chord without its third), the quality is undetermined: every entry on that root whose tones apart from the third
    are the candidate's is a reading, marked third: absent, so I and i (or V7 and v7) stay alternatives."""
    offset = (candidate["root_pitch_class"] - key["tonic_pitch_class"]) % 12
    steps = _steps(candidate["quality"])
    open_third = sounding is not None and steps is not None and \
        not any((candidate["root_pitch_class"] + t) % 12 in sounding for t in THIRDS)
    found = []
    for entry in table.values():
        if entry.mode != key["mode"] or entry.root != offset:
            continue
        if open_third:
            other = _steps(entry.quality)
            matches = other is not None and other - THIRDS == steps - THIRDS
        else:
            matches = entry.quality == candidate["quality"]
        if matches:
            reading = {"key": key["key"], "numeral": entry.numeral, "function": entry.function, "kind": entry.kind,
                       "chord": candidate.get("symbol") or f"{candidate['root']}:{candidate['quality']}", "score": candidate["score"]}
            if entry.target:
                reading["target"] = entry.target
            bass = (candidate.get("bass") or {}).get("position")
            if bass and bass != "root position":
                reading["position"] = bass
            if open_third:
                reading["third"] = "absent"
            found.append(reading)
    return found


def function_spans(view, rows, parameters):
    tonal, assumptions = tonal_rows(view, rows, parameters)
    keys, problem = _keys(view, tonal, parameters)
    if problem:
        return None, assumptions, problem, keys
    spans, assumptions = chord_spans(view, rows, parameters)
    table = entries(FUNCTIONS)
    result = []
    for span in spans:
        item = {"start": span["start"], "end": span["end"], "readings": [], "unexplained": []}
        for candidate in span["candidates"][:parameters.readings]:
            sounding = {c for c, w in enumerate(span.get("weights") or []) if w > 0} if span.get("weights") else None
            readings = [r for key in keys for r in _readings(candidate, key, table, sounding)]
            if readings:
                item["readings"] += readings
            else:
                item["unexplained"].append(candidate.get("symbol") or f"{candidate['root']}:{candidate['quality']}")
        item["status"] = ("no-material" if span["status"] == "no-material" else "unexplained" if not item["readings"]
                          else "ambiguous" if span["status"] == "ambiguous" else "ok")
        result.append(item)
    return result, assumptions, None, keys


def _local_keys(view, rows, spans, parameters):
    """Key candidates per window of spans: modulation candidates where the local top differs from the global one."""
    from .music_theory.keys import key_candidates
    tonal, _ = tonal_rows(view, rows, parameters)
    windows = []
    for i in range(0, len(spans), parameters.modulation_window):
        low, high = beat(spans[i]["start"]), beat(spans[min(i + parameters.modulation_window, len(spans)) - 1]["end"])
        inside = [r for r in tonal if low <= beat(r["beat"]) < high]
        ranked = key_candidates(distribution(inside)[0], parameters.profile) if inside else []
        if ranked:
            windows.append({"start": _n(low), "end": _n(high), "top": ranked[0]["key"], "correlation": ranked[0]["correlation"],
                            "margin": round(ranked[0]["correlation"] - ranked[1]["correlation"], 6)})
    return windows


def compute_functions(view, rows, parameters):
    if not parameters.key and parameters.profile not in entries("key-profiles"):
        return Outcome("unsupported", None, [], f"Unknown key profile {parameters.profile}")
    spans, assumptions, problem, keys = function_spans(view, rows, parameters)
    if problem:
        return Outcome("insufficient_evidence", None, assumptions, problem)
    if not spans or all(s["status"] == "no-material" for s in spans):
        return Outcome("not_applicable", None, assumptions, "No pitched material in scope")
    assumptions = assumptions + [
        f"Readings follow the {TRADITION} collection {FUNCTIONS}; a chord it does not list is reported as unexplained, not wrong",
        "Keys: " + "; ".join(f"{k['key']} ({k['basis']})" for k in keys)]
    windows = [] if parameters.key else _local_keys(view, rows, spans, parameters)
    top = keys[0]["key"]
    modulations = [w for w in windows if w["top"] != top and w["margin"] >= .02]
    counts = Counter(s["status"] for s in spans)
    result = {"keys": keys, "spans": spans, "counts": dict(sorted(counts.items())), "local_keys": windows,
              "modulation_candidates": modulations, "tradition": TRADITION}
    explained = [s for s in spans if s["readings"]]
    if not explained:
        return Outcome("no_qualifying_result", result, assumptions, "No span has a reading in this tradition's vocabulary")
    if len(keys) > 1:
        return Outcome("ambiguous", result, assumptions, "Two keys fit almost equally; readings in both are shown")
    return Outcome("ok", result, assumptions)


def _knowledge_functions(p):
    # The extended qualities are read for third-less candidates in either vocabulary.
    chords = ("western-tonal-chord-qualities-extended",) if p.vocabulary == "extended" else ("western-tonal-chord-qualities", QUALITIES)
    return chords + (FUNCTIONS,) + (() if p.key else ("key-profiles",))


register(Method(
    id="harmonic-function", version=2, category="estimated", level="meso",
    purpose="Read chord candidates as Roman numerals with tonic, predominant or dominant function in a given or estimated key, "
            "including secondary dominants and mixture, with local key windows as modulation candidates.",
    facets=("selection", "pitch", "timing", "track_context", "legacy_tonal", "annotations", "sections", "tempo"),
    compute=compute_functions, parameters=FunctionParameters, knowledge=_knowledge_functions, score=READING_SCORE,
    applicability="Tonal music in the common-practice major/minor system. Modal, atonal or extended-tonal music yields "
                  "unexplained spans or no qualifying result; the readings never claim the composer's intent."))


# ---- Cadences -----------------------------------------------------------------------------------------

class CadenceParameters(FunctionParameters):
    phrase_beats: float | None = Field(default=None, gt=0, le=256, description="Also treat every N beats as a phrase end; "
                                       "section ends and the end of the scope always are")


def _phrase_ends(view, spans, parameters):
    ends = {beat(s["end"]) for s in view["sections"]} | {beat(spans[-1]["end"])}
    if parameters.phrase_beats:
        step, mark = Decimal(str(parameters.phrase_beats)), Decimal(str(parameters.phrase_beats))
        while mark < beat(spans[-1]["end"]):
            ends.add(mark)
            mark += step
    return sorted(ends)


def _matches(names, reading):
    return "*" in names or reading["numeral"] in names or reading["function"] in names


def compute_cadences(view, rows, parameters):
    spans, assumptions, problem, keys = function_spans(view, rows, parameters)
    if problem:
        return Outcome("insufficient_evidence", None, assumptions, problem)
    if not spans or all(s["status"] == "no-material" for s in spans):
        return Outcome("not_applicable", None, assumptions, "No pitched material in scope")
    patterns = entries(CADENCES)
    by_end = {beat(s["end"]): i for i, s in enumerate(spans)}
    found = []
    for end in _phrase_ends(view, spans, parameters):
        index = by_end.get(end)
        if index is None or index == 0:
            continue
        last, before = spans[index], spans[index - 1]
        for pattern in patterns.values():
            for final in last["readings"]:
                if not _matches(pattern.final, final):
                    continue
                if pattern.final_bass_degree is not None and final.get("position"):
                    continue          # A perfect authentic or plagal arrival needs the root in the bass.
                for penultimate in before["readings"]:
                    if penultimate["key"] != final["key"] or not _matches(pattern.penultimate, penultimate):
                        continue
                    found.append({"cadence": pattern.id, "name": pattern.name, "key": final["key"], "end": last["end"],
                                  "spans": [before["start"], last["end"]],
                                  "evidence": {"penultimate": penultimate, "final": final}})
    # A half cadence matches any penultimate chord; report it only when nothing more specific ends there.
    ends = defaultdict(list)
    for item in found:
        ends[(item["end"], item["key"])].append(item)
    kept = []
    for group in ends.values():
        specific = [g for g in group if g["cadence"] != "half"]
        kept += specific or group
    unique = {(k["cadence"], k["key"], k["end"]): k for k in kept}
    result = {"keys": keys, "phrase_ends": [_n(e) for e in _phrase_ends(view, spans, parameters)],
              "cadences": sorted(unique.values(), key=lambda k: (beat(k["end"]), k["cadence"])), "tradition": TRADITION}
    assumptions = assumptions + ["Phrase ends are section ends, the end of the scope and the optional phrase_beats grid; "
                                 "Mia does not detect phrases", f"Cadence types follow {CADENCES}"]
    if not result["cadences"]:
        return Outcome("no_qualifying_result", result, assumptions, "No listed cadence pattern ends a phrase in this scope")
    return Outcome("ok", result, assumptions)


register(Method(
    id="cadence-candidates", version=2, category="estimated", level="macro",
    purpose="Authentic, half, plagal and deceptive cadence candidates at phrase ends, with the function readings that support each.",
    facets=("selection", "pitch", "timing", "track_context", "legacy_tonal", "annotations", "sections", "tempo"),
    compute=compute_cadences, parameters=CadenceParameters, score=READING_SCORE,
    knowledge=lambda p: _knowledge_functions(p) + (CADENCES,),
    applicability="Tonal phrases ending at section boundaries, the end of the scope or a declared phrase grid."))


# ---- Voice leading ------------------------------------------------------------------------------------

class VoiceParameters(ChordParameters):
    conventions: list[str] | None = Field(default=None, max_length=16, description="Convention ids to check; all when omitted")
    max_voices: int = Field(default=4, ge=2, le=8, description="Largest number of voices inferred from one polyphonic Track")


def _voices(rows, infer, max_voices):
    """Voices: each monophonic Track is one authored voice; a polyphonic Track yields inferred voices only when every
    onset sounds the same number of notes (ordered by pitch), otherwise it is reported as not separable."""
    by_track = defaultdict(list)
    for r in rows:
        by_track[r["ref"]["track"]].append(r)
    voices, skipped = {}, []
    for track, items in sorted(by_track.items()):
        items.sort(key=lambda r: (beat(r["beat"]), r["key"]))
        chords = defaultdict(list)
        for r in items:
            chords[beat(r["beat"])].append(r)
        overlapping = any(beat(a["beat"]) + beat(a["duration"]) > beat(b["beat"]) for a, b in zip(items, items[1:])
                          if beat(a["beat"]) != beat(b["beat"])) or any(len(c) > 1 for c in chords.values())
        if not overlapping:
            voices[track] = {"basis": "track", "notes": [(beat(r["beat"]), beat(r["beat"]) + beat(r["duration"]), r["key"]) for r in items]}
            continue
        sizes = {len(c) for c in chords.values()}
        if not infer:
            skipped.append({"track": track, "reason": "polyphonic Track; enable inferred voices (voice-leading-inferred)"})
        elif len(sizes) != 1 or next(iter(sizes)) > max_voices:
            skipped.append({"track": track, "reason": "the number of simultaneous notes changes, so voices are not separable "
                                                      "without guessing; abstained"})
        else:
            n = next(iter(sizes))
            for k in range(n):
                notes = [(onset, onset + beat(sorted(c, key=lambda r: r["key"])[k]["duration"]), sorted(c, key=lambda r: r["key"])[k]["key"])
                         for onset, c in sorted(chords.items())]
                voices[f"{track}#{k + 1}"] = {"basis": "inferred", "notes": notes}
    return voices, skipped


def _at(notes, t):
    for start, end, key in notes:
        if start <= t < end:
            return key
    return None


def compute_voice_leading(view, rows, parameters, infer=False):
    tonal, assumptions = tonal_rows(view, rows, parameters)
    voices, skipped = _voices(tonal, infer, parameters.max_voices)
    if len(voices) < 2:
        return Outcome("not_applicable", {"voices": {k: v["basis"] for k, v in voices.items()}, "not_separated": skipped},
                       assumptions, "Voice leading needs at least two voices")
    conventions = entries(CONVENTIONS)
    chosen = parameters.conventions or list(conventions)
    unknown = sorted(set(chosen) - set(conventions))
    if unknown:
        return Outcome("unsupported", None, assumptions, f"Unknown conventions: {unknown}")
    order = sorted(voices, key=lambda v: -sorted(k for _, _, k in voices[v]["notes"])[len(voices[v]["notes"]) // 2])  # High to low.
    times = sorted({start for v in voices.values() for start, _, _ in v["notes"]})
    motion, differences, common = Counter(), [], 0
    outer = (order[0], order[-1])
    for a, b in zip(times, times[1:]):
        sounding_a = {v: _at(voices[v]["notes"], a) for v in order}
        sounding_b = {v: _at(voices[v]["notes"], b) for v in order}
        for i, upper in enumerate(order):
            for lower in order[i + 1:]:
                pa, qa, pb, qb = sounding_a[upper], sounding_a[lower], sounding_b[upper], sounding_b[lower]
                if None in (pa, qa, pb, qb):
                    continue
                du, dl = pb - pa, qb - qa
                if du == 0 and dl == 0:
                    continue
                kind = ("oblique" if du == 0 or dl == 0 else "contrary" if du * dl < 0 else
                        "parallel" if (pa - qa) == (pb - qb) else "similar")
                motion[kind] += 1
                before, after = (pa - qa) % 12, (pb - qb) % 12
                for cid in chosen:
                    c = conventions[cid]
                    if c.check == "parallel" and kind in {"parallel", "similar"} and before in c.intervals and after in c.intervals \
                            and before == after and du != 0:
                        differences.append(_difference(c, b, [upper, lower], f"{_ic(before)} to {_ic(after)}"))
                    elif c.check == "hidden" and (upper, lower) == outer and kind == "similar" and after in c.intervals \
                            and before not in c.intervals and abs(du) > 2:
                        differences.append(_difference(c, b, [upper, lower], f"similar motion into {_ic(after)} with an upper-voice leap"))
                    elif c.check == "crossing" and pb < qb and not pa < qa:
                        differences.append(_difference(c, b, [upper, lower], f"{CLASS_NAMES[pb % 12]} below {CLASS_NAMES[qb % 12]}"))
                    elif c.check == "overlap" and (pb < qa or qb > pa) and not pb < qb:
                        differences.append(_difference(c, b, [upper, lower], "moves past the adjacent voice's previous pitch"))
        for v in order:
            if sounding_a[v] is not None and sounding_a[v] == sounding_b[v]:
                common += 1
        upper_voices = [v for v in order[:-1] if sounding_b[v] is not None]
        for cid in chosen:
            c = conventions[cid]
            if c.check == "spacing":
                for x, y in zip(upper_voices, upper_voices[1:]):
                    if sounding_b[x] - sounding_b[y] > c.limit:
                        differences.append(_difference(c, b, [x, y], f"{sounding_b[x] - sounding_b[y]} semitones apart"))
    for cid in chosen:
        c = conventions[cid]
        if c.check == "leap":
            for v in order:
                notes = voices[v]["notes"]
                for (s1, _, k1), (s2, _, k2) in zip(notes, notes[1:]):
                    if abs(k2 - k1) > c.limit:
                        differences.append(_difference(c, s2, [v], f"leap of {abs(k2 - k1)} semitones"))
    leaps = Counter()
    for v in order:
        notes = voices[v]["notes"]
        for (_, _, k1), (_, _, k2) in zip(notes, notes[1:]):
            leaps["step" if 0 < abs(k2 - k1) <= 2 else "repeat" if k1 == k2 else "leap"] += 1
    differences.sort(key=lambda d: (beat(d["beat"]), d["convention"], d["voices"]))
    result = {"voices": {v: {"basis": voices[v]["basis"], "notes": len(voices[v]["notes"]),
                             "range": [min(k for _, _, k in voices[v]["notes"]), max(k for _, _, k in voices[v]["notes"])]} for v in order},
              "order_high_to_low": order, "not_separated": skipped, "motion": dict(sorted(motion.items())),
              "melodic_motion": dict(sorted(leaps.items())), "common_tones": common,
              "differences": differences[:500], "differences_total": len(differences),
              "conventions_checked": chosen, "tradition": TRADITION}
    assumptions = assumptions + [
        "Voices are Tracks (one line each)" + ("; polyphonic Tracks give inferred voices ordered by pitch where the number of "
                                               "simultaneous notes is constant" if infer else ""),
        "Execution lanes and Clip layering are never voices",
        f"Differences are stated against {CONVENTIONS}; other styles deliberately differ from these conventions"]
    return Outcome("ok", result, assumptions)


def _ic(value):
    return {0: "octave or unison", 7: "perfect fifth", 5: "perfect fourth"}.get(value, f"interval class {value}")


def _difference(convention, at, voices, detail):
    return {"convention": convention.id, "beat": _n(at), "voices": voices, "detail": detail,
            "statement": f"differs from convention '{convention.name}' of {TRADITION}"}


register(Method(
    id="voice-leading", version=1, category="derived", level="micro",
    purpose="Motion types, common tones, steps and leaps, and differences from voice-leading conventions between authored voices (one per monophonic Track).",
    facets=("selection", "pitch", "timing", "track_context"), compute=compute_voice_leading, parameters=VoiceParameters,
    knowledge=lambda p: (CONVENTIONS,),
    applicability="Two or more monophonic pitched Tracks. Polyphonic Tracks are listed as not separated; use voice-leading-inferred for them."))

register(Method(
    id="voice-leading-inferred", version=1, category="estimated", level="micro",
    purpose="Voice leading as in voice-leading, with voices inferred from polyphonic Tracks by pitch order where the texture allows it.",
    facets=("selection", "pitch", "timing", "track_context"), compute=lambda v, r, p: compute_voice_leading(v, r, p, infer=True),
    parameters=VoiceParameters, knowledge=lambda p: (CONVENTIONS,),
    applicability="Block-chord or chorale textures with a constant number of simultaneous notes; abstains for changing textures."))
