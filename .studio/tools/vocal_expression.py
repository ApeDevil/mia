# SPDX-License-Identifier: GPL-3.0-or-later
"""Vocal expression: realize Performance directives on sung phrases (see performance.py).

A directive on a vocal phrase or sung note becomes renderer input for that one phrase: note timing and
vibrato overrides on the 480-tick grid, and the USTX curves dyn, brec and tenc. The authored phrase is
never changed. A phrase without effective expression is omitted, so its synthesis request, intent and
retained take are exactly those of the neutral interpretation. Only DiffSinger realizes vocal
expression; directives on other Voices are reported unsupported.
"""
from collections import defaultdict
from decimal import Decimal, ROUND_HALF_UP

TICKS = 480
RAMP_TICKS = 10
CURVES = {"dynamics.curve": "dyn", "vocal.breathiness": "brec", "vocal.tension": "tenc"}
# Renderer ranges (OpenUtau 2005b96): dyn in 0.1 dB, where its minimum -240 means silence; brec and tenc -100..100.
LIMITS = {"dyn": (-239, 120), "brec": (-100, 100), "tenc": (-100, 100)}
# Qualified per voicebank. Chiaki v1.6 declares breathiness and tension embeddings and no energy embedding.
QUALIFIED = {"chiaki-v1-6": {"dyn", "brec", "tenc"}}


def D(value):
    return Decimal(str(value))


def _round(value):
    """Exact Decimal rounded half up to an integer; returns (integer, rounding error)."""
    rounded = value.quantize(Decimal(1), rounding=ROUND_HALF_UP)
    return int(rounded), value - rounded


def _mark(status, outcome, reason):
    status["outcomes"][outcome] = status["outcomes"].get(outcome, 0) + 1
    status["reasons"] = sorted({*status["reasons"], reason})


def _shape(points, low, high, ramp, key):
    """Knots (tick, value) of one contribution: held inside [low, high], ramped to 0 over `ramp` ticks outside."""
    scale = 10 if key == "db" else 1   # dyn is in tenths of a decibel
    xs = [D(low) + D(p["beat"]) * TICKS for p in points]
    ys = [D(p[key]) * scale for p in points]

    def inner(x):
        if x <= xs[0]:
            return ys[0]
        if x >= xs[-1]:
            return ys[-1]
        for a, b, va, vb in zip(xs, xs[1:], ys, ys[1:]):
            if a <= x <= b:
                return va + (vb - va) * (x - a) / (b - a)
    low, high = D(low), D(high)
    knots = [(low, inner(low))] + [(x, y) for x, y in zip(xs, ys) if low < x < high] + [(high, inner(high))]
    if ramp:
        knots = [(low - ramp, Decimal(0)), *knots, (high + ramp, Decimal(0))]
    return knots


def _value(knots, x):
    if x < knots[0][0] or x > knots[-1][0]:
        return Decimal(0)
    for (a, va), (b, vb) in zip(knots, knots[1:]):
        if a <= x <= b:
            return va if b == a else va + (vb - va) * (x - a) / (b - a)
    return knots[-1][1]


def resolve(project, performance, statuses, errors=None):
    """Per vocal Track and phrase: {"notes": {id: overrides}, "curves": {abbr: [[tick, value], ...]}, "directives": [...]}."""
    from .performance import summarize
    result = {}
    if performance is None:
        return result
    tracks = {t.id: t for t in getattr(project, "vocal_tracks", [])}
    voices = {v.id: v for v in getattr(project, "voices", [])}
    from .timemap import TimeMap
    time_map = TimeMap.of(project)
    work = defaultdict(list)
    for order, directive in enumerate(performance.directives):
        if directive.target.kind not in ("vocal-phrase", "vocal-note"):
            continue
        if statuses[directive.id]["applicability"] == "current":
            level = 0 if directive.target.kind == "vocal-phrase" else 1
            work[(directive.target.track, directive.target.phrase)].append((level, order, directive))
    for (track_id, phrase_id), items in work.items():
        track = tracks[track_id]
        voice = voices.get(track.voice)
        phrase = next(p for p in track.phrases if p.id == phrase_id)
        items.sort(key=lambda item: (item[0], item[1]))
        if voice is None or voice.renderer != "diffsinger" or phrase.melody is None:
            engine = voice.renderer if voice else "this"
            for _, _, directive in items:
                _mark(statuses[directive.id], "unsupported",
                      f"the {engine} Voice does not realize vocal expression; only DiffSinger sung phrases do")
        else:
            realized = _phrase(phrase, voice, items, statuses, _local_tempo(project, time_map, phrase.start))
            for _, _, directive in items:
                if statuses[directive.id]["outcomes"].get("invalid") and errors is not None:
                    errors.append(f"Vocal directive {directive.id} on phrase {phrase_id} cannot be sung: "
                                  + "; ".join(statuses[directive.id]["reasons"]))
            if realized:
                result.setdefault(track_id, {})[phrase_id] = realized
        for _, _, directive in items:
            statuses[directive.id]["outcome"] = summarize(statuses[directive.id])
    return {k: dict(sorted(v.items())) for k, v in sorted(result.items())}


def _local_tempo(project, time_map, start):
    """Quarter BPM at a beat of the phrase (Decimal). Constant tempo keeps the historical Decimal(header tempo)."""
    if time_map.constant_tempo:
        constant = D(project.tempo)
        return lambda beat: constant
    return lambda beat: D(repr(time_map.tempo_at(start + float(beat))))


def _phrase(phrase, voice, items, statuses, tempo):
    notes = phrase.melody.notes
    authored = {n.id: (int(D(n.beat) * TICKS), int(D(n.duration) * TICKS)) for n in notes}
    beats = {n.id: n.beat for n in notes}
    timing = {n.id: [Decimal(0), Decimal(1)] for n in notes}   # tick offset, gate factor
    touched = defaultdict(set)                                    # note -> directives changing its timing
    vibrato, curves, used = {}, defaultdict(list), []
    qualified = QUALIFIED.get(voice.profile, set())
    for level, _, directive in items:
        status = statuses[directive.id]
        scope = [n.id for n in notes] if level == 0 else [directive.target.note]
        value = directive.value
        status["occurrences"] = len(scope)
        if directive.parameter == "timing.onset":
            # Beats are converted to ticks exactly; milliseconds through the tempo; one rounding at the grid.
            # Under a Tempo Map milliseconds use the local tempo at the note.
            for note in scope:
                offset = D(value.get("beats", 0)) * TICKS + D(value.get("ms", 0)) * tempo(beats[note]) * TICKS / 60000
                timing[note][0] += offset
                touched[note].add(directive.id)
        elif directive.parameter == "timing.gate":
            for note in scope:
                timing[note][1] *= D(value["factor"])
                touched[note].add(directive.id)
        elif directive.parameter == "pitch.vibrato":
            for note in scope:
                vibrato[note] = value
            _mark(status, "applied", "OpenUtau note vibrato")
            used.append(directive.id)
        elif directive.parameter in CURVES:
            abbr = CURVES[directive.parameter]
            if abbr not in qualified:
                _mark(status, "unqualified", f"{abbr} is not qualified for the {voice.profile} voicebank")
                continue
            if level == 0:
                low, high, ramp = 0, int(D(phrase.duration) * TICKS), 0
            else:
                low, length = authored[directive.target.note]
                high, ramp = low + length, RAMP_TICKS
            if D(value["points"][-1]["beat"]) * TICKS > high - low:
                _mark(status, "invalid", "A curve point lies after the end of its target")
                continue
            curves[abbr].append((directive.id, _shape(value["points"], low, high, ramp, "db" if abbr == "dyn" else "value")))
            used.append(directive.id)
        else:
            _mark(status, "unsupported", f"{directive.parameter} has no sung realization")
    overrides = _timing(phrase, notes, authored, timing, touched, statuses, tempo, used)
    for note, value in vibrato.items():
        overrides.setdefault(note, {})["vibrato"] = {
            "length": value["length_percent"], "period": value["period_ms"], "depth": value["depth_cents"],
            "in": value["fade_in_percent"], "out": value["fade_out_percent"]}
    combined = {}
    for abbr, shapes in sorted(curves.items()):
        low, high = LIMITS[abbr]
        merged = {}
        for x in sorted({x for _, knots in shapes for x, _ in knots}):
            total, _ = _round(sum(_value(knots, x) for _, knots in shapes))
            limited = min(max(total, low), high)
            if limited != total:
                for directive, _ in shapes:
                    _mark(statuses[directive], "approximated", f"{abbr} limited to the renderer range {low}..{high}")
            merged[_round(x)[0]] = limited
        combined[abbr] = [[x, y] for x, y in sorted(merged.items())]
        for directive, _ in shapes:
            if not statuses[directive]["outcomes"].get("approximated"):
                _mark(statuses[directive], "applied", f"USTX {abbr} curve")
    if not (overrides or combined):
        return None
    return {"notes": dict(sorted(overrides.items())), "curves": combined, "directives": sorted(set(used))}


def _timing(phrase, notes, authored, timing, touched, statuses, tempo, used):
    """Sung note positions on the 480-tick grid; impossible timing invalidates the directives that caused it."""
    window = int(D(phrase.duration) * TICKS)
    placed, rounding = [], defaultdict(Decimal)
    for note in notes:
        start, length = authored[note.id]
        offset, factor = timing[note.id]
        new_start, error_a = _round(start + offset)
        new_length, error_b = _round(length * factor)
        for directive in touched[note.id]:
            rounding[directive] = max(rounding[directive], abs(error_a), abs(error_b))
        placed.append((note, new_start, new_length))
    problems = []
    for index, (note, start, length) in enumerate(placed):
        involved = {note.id}
        if length <= 0:
            problems.append((involved, "leaves a sung note without duration"))
        if start < 0 or start + length > window:
            problems.append((involved, "moves a sung note outside its phrase window"))
        if index:
            previous, p_start, p_length = placed[index - 1]
            pair = {note.id, previous.id}
            if start < p_start + p_length:
                problems.append((pair, "makes sung notes overlap; a Voice sings one note at a time"))
            if note.syllable == previous.syllable and start != p_start + p_length:
                problems.append((pair, "separates the notes of a melisma"))
    invalid = set()
    for involved, reason in problems:
        for directive in {d for n in involved for d in touched[n]}:
            invalid.add(directive)
            _mark(statuses[directive], "invalid", reason)
    timed = {d for ids in touched.values() for d in ids}
    for directive in sorted(timed - invalid):
        if rounding[directive]:
            ms = float(rounding[directive]) * 60000 / float(tempo(0)) / TICKS
            _mark(statuses[directive], "approximated", f"rounded to the 480-tick grid (up to {ms:.2f} ms)")
        else:
            _mark(statuses[directive], "applied", "sung note timing on the 480-tick grid")
    used.extend(sorted(timed - invalid))
    if invalid:
        # A phrase is sung as one unit: no partial timing is applied when any of it is impossible.
        used[:] = [d for d in used if d not in timed]
        return {}
    return {note.id: {"position": start, "duration": length} for note, start, length in placed
            if (start, length) != authored[note.id]}
