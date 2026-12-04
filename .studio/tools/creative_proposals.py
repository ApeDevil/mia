# SPDX-License-Identifier: GPL-3.0-or-later
"""Creative Intelligence (Mia 0.11): harmonization and bass-line Proposals.

Both generators are deterministic searches over an explicit vocabulary taken from the knowledge collections, under
the shared constraint contract (`creative_constraints`): hard constraints filter and are reported on every
alternative, preferences rank. They write nothing until an alternative is applied through the shared Proposal code
(`proposals.apply`) with the exact source revision and an explicit decision. Mia never claims that an alternative is
better than another or than the original.

harmonization reads a melody Pattern and offers up to six distinct progressions (beam search; distinct means at least
a quarter of the spans differ), each with its non-chord tones listed, a voiced accompaniment Pattern placed wherever
the melody is placed (minimal motion between voicings), and optional chord annotations with provenance `proposal`.

bass-line reads chords (chord annotations of a span, an offered harmonization alternative, or a chord-candidates
Observation) and offers one line per style, with register and instrument-range checks.
"""
from decimal import ROUND_CEILING, Decimal
from itertools import combinations

from . import creative_constraints, proposals
from .composition import beat
from .mia_sound import digest
from .music_theory.knowledge import entries
from .music_theory.pitch import CLASS_NAMES

HARMONIZATION = {"id": "harmonization", "version": 1}
BASS = {"id": "bass-line", "version": 1}
FUNCTIONS = "harmonic-functions-common-practice"
PREFERENCES = "progression-preferences-common-practice"
QUALITIES = "western-tonal-chord-qualities"
RANGES = "instrument-ranges"
COMPLEXITY = {"triads": {"kinds": {"diatonic"}, "sevenths": False},
              "sevenths": {"kinds": {"diatonic"}, "sevenths": True},
              "chromatic": {"kinds": {"diatonic", "secondary", "mixture", "chromatic"}, "sevenths": True}}
HARMONY_DEFAULTS = {"convention": 1.0, "simplicity": 1.0, "common_tones": .5}
BASS_DEFAULTS = {"smooth_bass": 1.0}
STYLES = {
    "sustained-root": "The root of each chord held for the chord's span.",
    "root-fifth": "Root on the first half of each span, the fifth (nearest octave) on the second half.",
    "inversion-led": "The chord tone nearest the previous bass note, so the line moves by the smallest steps (inversions).",
    "approach": "Root held, with a chromatic approach to the next root on the span's last beat.",
    "arpeggio": "Root, third, fifth and third in quarter notes through each span.",
    "pedal": "The tonic held as a pedal under every chord; chords that do not contain it are listed.",
    "rhythm": "The root on every onset of the chosen rhythm Track within the span.",
}
MAX_SPANS = 64


def _num(value):
    value = Decimal(value).quantize(Decimal("0.000001"))
    return int(value) if value == value.to_integral_value() else float(value)


def _symbol(root, quality):
    suffix = entries(QUALITIES)[quality].suffixes[0]
    return f"{CLASS_NAMES[root]}{suffix}"


def _tones(root, quality):
    return [(root + s) % 12 for s in entries(QUALITIES)[quality].steps]


def _melody(project, pattern_id, pattern_revision=None):
    versions = [p for p in project.patterns if p.id == pattern_id and (pattern_revision is None or p.revision == pattern_revision)]
    if not versions:
        raise ValueError("Unknown melody Pattern revision")
    pattern = max(versions, key=lambda p: p.revision)
    notes = [e for e in pattern.events if e.kind == "note"]
    if len(notes) < 2:
        raise ValueError("The melody needs at least two pitched notes")
    top = {}
    for e in notes:
        if beat(e.beat) not in top or e.key > top[beat(e.beat)].key:
            top[beat(e.beat)] = e
    clips = [c for c in project.clips if c.pattern == pattern.id and c.pattern_revision == pattern.revision]
    return pattern, [top[t] for t in sorted(top)], clips


def _key(project, melody, key):
    from .music_theory.keys import key_candidates, parse_key
    if key:
        parsed, reason = parse_key(key)
        if parsed is None or parsed["mode"] not in {"major", "minor"}:
            raise ValueError(f"Give a major or minor key ({reason or 'modal keys are not in this vocabulary'})")
        return {"key": key, "tonic_pitch_class": parsed["tonic_pitch_class"], "mode": parsed["mode"], "basis": "given"}
    weights = [0.0] * 12
    for e in melody:
        weights[e.key % 12] += float(e.duration)
    ranked = key_candidates(weights)
    if not ranked:
        raise ValueError("No key can be estimated from this melody; give one")
    return {**ranked[0], "basis": "estimated", "margin": round(ranked[0]["correlation"] - ranked[1]["correlation"], 6)}


def _vocabulary(key, complexity):
    rule = COMPLEXITY[complexity]
    chords = []
    for entry in entries(FUNCTIONS).values():
        if entry.mode != key["mode"] or entry.kind not in rule["kinds"] or entry.quality not in entries(QUALITIES):
            continue
        if not rule["sevenths"] and len(entries(QUALITIES)[entry.quality].steps) > 3:
            continue
        root = (key["tonic_pitch_class"] + entry.root) % 12
        chords.append({"numeral": entry.numeral, "function": entry.function, "kind": entry.kind, "target": entry.target,
                       "root": root, "quality": entry.quality, "symbol": _symbol(root, entry.quality),
                       "tones": _tones(root, entry.quality)})
    return chords


def _spans(pattern, melody, size):
    length = beat(pattern.duration)
    count = int((length / size).to_integral_value(rounding=ROUND_CEILING))
    if count > MAX_SPANS:
        raise ValueError(f"At most {MAX_SPANS} harmonic spans; choose a longer harmonic rhythm or a shorter melody")
    spans = []
    for i in range(count):
        low, high = size * i, min(size * (i + 1), length)
        weights, strong = [0.0] * 12, None
        notes = []
        for e in melody:
            start, stop = beat(e.beat), beat(e.beat) + beat(e.duration)
            overlap = min(stop, high) - max(start, low)
            if overlap > 0:
                weights[e.key % 12] += float(overlap)
                notes.append(e)
                if strong is None and start >= low:
                    strong = e
        spans.append({"start": low, "end": high, "weights": weights, "strong": strong, "notes": notes})
    return spans


def _span_cost(span, chord, w):
    total = sum(span["weights"])
    cost = 0.0
    if total:
        off = sum(v for c, v in enumerate(span["weights"]) if c not in chord["tones"])
        cost += 4 * off / total
        if span["strong"] is not None and span["strong"].key % 12 not in chord["tones"]:
            cost += 2
    cost += w.get("simplicity", 0) * ((.3 if len(chord["tones"]) > 3 else 0) + (.5 if chord["kind"] != "diatonic" else 0)
                                      + (.4 if chord["quality"] in {"dim", "hdim7", "dim7"} else 0))
    return cost


def _transition(previous, chord, table, w):
    cost = w.get("convention", 0) * table.get((previous["function"], chord["function"]), 2)
    if previous["symbol"] == chord["symbol"]:
        cost += .75
    if previous["target"] and chord["numeral"].split("/")[0] not in {previous["target"], previous["target"] + "7"} \
            and chord["numeral"] != previous["target"]:
        cost += 2          # A secondary dominant that does not move to its target.
    common = len(set(previous["tones"]) & set(chord["tones"]))
    cost -= w.get("common_tones", 0) * .25 * common
    return cost


def _search(spans, vocabulary, w, beam=200):
    table = {(e.source, e.target): e.cost for e in entries(PREFERENCES).values()}
    paths = [(0.0, [])]
    for index, span in enumerate(spans):
        grown = []
        for cost, path in paths:
            for chord in vocabulary:
                step = _span_cost(span, chord, w) + (_transition(path[-1], chord, table, w) if path else 0)
                if index == len(spans) - 1 and chord["numeral"] not in {"I", "i", "Imaj7", "i7"}:
                    step += 3      # Phrases in this tradition usually end on the tonic chord.
                if index == 0 and chord["function"] != "tonic":
                    step += 1
                grown.append((cost + step, path + [chord]))
        grown.sort(key=lambda item: (round(item[0], 9), [c["numeral"] for c in item[1]]))
        paths = grown[:beam]
    return paths


def _distinct(paths, wanted):
    chosen = []
    for cost, path in paths:
        numerals = [c["numeral"] for c in path]
        if all(sum(a != b for a, b in zip(numerals, [c["numeral"] for c in other])) >= max(1, len(numerals) / 4)
               for _, other in chosen):
            chosen.append((cost, path))
        if len(chosen) == wanted:
            break
    return chosen


def _voicings(chord, low, high):
    pitches = [k for k in range(low, high + 1) if k % 12 in chord["tones"]]
    required = {chord["tones"][0], chord["tones"][1]} | ({chord["tones"][3]} if len(chord["tones"]) > 3 else set())
    size = 4 if len(chord["tones"]) > 3 else 3
    result = []
    for combo in combinations(pitches, size):
        classes = {k % 12 for k in combo}
        if required <= classes and combo[-1] - combo[0] <= 19 and len(classes) == len(combo):
            result.append(combo)
    return result


def _voice(path, low, high):
    voiced, previous = [], None
    for chord in path:
        options = _voicings(chord, low, high)
        if not options:
            return None
        if previous is None:
            centre = (low + high) / 2
            best = min(options, key=lambda v: (abs(sum(v) / len(v) - centre), v))
        else:
            def motion(v):
                a, b = sorted(previous), sorted(v)
                if len(a) == len(b):
                    return sum(abs(x - y) for x, y in zip(a, b))
                return sum(min(abs(x - y) for y in a) for x in b)
            best = min(options, key=lambda v: (motion(v), v))
        voiced.append(best)
        previous = best
    return voiced


def _source(project_id, revision):
    return proposals._source(project_id, revision)


def _track_steps(instrument_id, track_id, name, project):
    if (instrument_id is None) == (track_id is None):
        raise ValueError("Choose either an Instrument for a new Track or an existing instrumental Track")
    if track_id is not None:
        if track_id not in {t.id for t in project.tracks}:
            raise ValueError("Unknown instrumental Track")
        return [], track_id
    if instrument_id not in {i.id for i in project.instruments}:
        raise ValueError("Unknown Instrument")
    return [{"action": "instrument_track_create", "args": {"instrument_id": instrument_id, "changes": {"name": name}}}], {"$ref": [0, "id"]}


def _predict(project_id, revision, proposal_id, identifier, steps):
    from .composition_ops import apply_batch, checksum
    from .performance_proposals import APPLYING
    seed = digest({"proposal": proposal_id, "alternative": identifier})
    token = APPLYING.set(proposal_id)
    try:
        predicted = apply_batch(project_id, revision, steps, identity_seed=seed, dry_run=True)
    finally:
        APPLYING.reset(token)
    return seed, predicted, {"diff": predicted["diff"], "anchor": predicted["anchor"],
                             "revision": checksum(predicted["manifest"]), "changed": predicted["changed"]}


def _finish(item, project, predicted, preserve, melody_ref):
    checks = creative_constraints.preserved(project.model_dump(), predicted["project"], preserve, [melody_ref] if melody_ref else None)
    item["constraints"] = item["constraints"] + checks
    failed = [c["name"] for c in item["constraints"] if not c["passed"]]
    if failed:
        for key in ("steps", "identity_seed", "predicted"):
            item.pop(key, None)
        item.update(status="excluded", reason="Fails constraints: " + ", ".join(failed))
    return item


def harmonize(project_id, revision, pattern_id, pattern_revision=None, key=None, harmonic_rhythm="bar", complexity="sevenths",
              alternatives=4, instrument_id=None, track_id=None, track_name=None, annotations=False, velocity=70,
              constraints=None):
    project = _source(project_id, revision)
    pattern, melody, clips = _melody(project, pattern_id, pattern_revision)
    if not clips:
        raise ValueError("Place the melody in the arrangement first; the accompaniment is placed wherever the melody plays")
    if harmonic_rhythm not in {"bar", "half-bar"}:
        raise ValueError("Harmonic rhythm is bar or half-bar")
    if complexity not in COMPLEXITY:
        raise ValueError(f"Complexity is one of {sorted(COMPLEXITY)}")
    if not 1 <= int(alternatives) <= 6:
        raise ValueError("Offer 1 to 6 alternatives")
    constraints = constraints or {}
    hard = constraints.get("hard") or {}
    w = creative_constraints.weights(constraints, HARMONY_DEFAULTS)
    tonality = _key(project, melody, key)
    request = {"pattern_id": pattern.id, "pattern_revision": pattern.revision, "key": key, "harmonic_rhythm": harmonic_rhythm,
               "complexity": complexity, "alternatives": int(alternatives), "instrument_id": instrument_id, "track_id": track_id,
               "track_name": track_name, "annotations": bool(annotations), "velocity": int(velocity), "constraints": constraints}
    proposal_id = digest({"project": project.id, "source": revision, "generator": HARMONIZATION, "request": request})
    existing = proposals.folder(project_id, proposal_id) / "proposal.json"
    if existing.exists():
        return proposals.inspect(project_id, proposal_id)
    size = Decimal(4 if harmonic_rhythm == "bar" else 2)
    spans = _spans(pattern, melody, size)
    vocabulary = _vocabulary(tonality, complexity)
    lowest = min(e.key for e in melody)
    low, high = hard.get("key_range") or (max(36, lowest - 17), max(48, lowest - 1))
    if high - low < 12:
        low, high = 48, 64
    paths = _distinct(_search(spans, vocabulary, w), int(alternatives))
    offered = []
    all_checks = []
    for index, (cost, path) in enumerate(paths, 1):
        identifier = f"alt-{index}"
        progression = [{"start": _num(s["start"]), "end": _num(s["end"]), "numeral": c["numeral"], "function": c["function"],
                        "kind": c["kind"], "root_pitch_class": c["root"], "quality": c["quality"], "symbol": c["symbol"]}
                       for s, c in zip(spans, path)]
        nonchord = [{"span": i, "notes": [{"beat": _num(beat(e.beat)), "key": e.key} for e in s["notes"] if e.key % 12 not in c["tones"]]}
                    for i, (s, c) in enumerate(zip(spans, path))]
        voiced = _voice(path, low, high)
        item = {"id": identifier, "layer": "composition", "progression": progression,
                "non_chord_tones": [n for n in nonchord if n["notes"]], "ranking_cost": round(cost, 4),
                "rationale": "Progression " + " ".join(c["numeral"] for c in path) + f" in {tonality['key']}; the accompaniment moves "
                             "each voice to the nearest chord tone of the next chord."}
        if voiced is None:
            offered.append({**item, "status": "excluded", "constraints": [],
                            "reason": f"No voicing of every chord fits the register {low}-{high}"})
            continue
        events = [{"kind": "note", "beat": _num(s["start"]), "duration": _num(s["end"] - s["start"]), "key": k, "velocity": int(velocity)}
                  for s, v in zip(spans, voiced) for k in v]
        item["voicing_register"] = [low, high]
        item["constraints"] = creative_constraints.check(events, None, {k: v for k, v in hard.items() if k != "preserve"})
        all_checks.append(item["constraints"])
        if any(not c["passed"] for c in item["constraints"]):
            offered.append({**item, "status": "excluded", "reason": "Fails constraints: " + ", ".join(c["name"] for c in item["constraints"] if not c["passed"])})
            continue
        steps, track = _track_steps(instrument_id, track_id, track_name or "Harmonization", project)
        steps.append({"action": "pattern_create", "args": {"name": f"Harmonization {index}: {pattern.name or pattern.id}",
                                                          "duration": _num(beat(pattern.duration)), "events": events,
                                                          "description": f"Proposal {proposal_id[:10]}, alternative {identifier}"}})
        created = len(steps) - 1
        for clip in clips:
            steps.append({"action": "clip_place", "args": {"pattern": {"$ref": [created, "id"]}, "pattern_revision": 1, "track": track,
                                                           "start": clip.start, "source_start": clip.source_start, "duration": clip.duration}})
        notes = []
        if annotations:
            labels = [(clip, s) for clip in clips for s in progression]
            if len(labels) > 128:
                notes.append("More than 128 chord labels would be needed; no annotations are added")
            else:
                for clip, s in labels:
                    low_b = max(Decimal(str(s["start"])), Decimal(str(clip.source_start)))
                    high_b = min(Decimal(str(s["end"])), Decimal(str(clip.source_start)) + Decimal(str(clip.duration)))
                    if high_b <= low_b:
                        continue
                    offset = Decimal(str(clip.start)) - Decimal(str(clip.source_start))
                    steps.append({"action": "annotation_add", "args": {"annotation": {
                        "kind": "chord", "value": {"symbol": s["symbol"]},
                        "target": {"type": "span", "start": _num(low_b + offset), "end": _num(high_b + offset)},
                        "provenance": {"source": "proposal", "proposal": proposal_id,
                                       "note": f"{s['numeral']} in {tonality['key']} ({tonality['basis']} key)"}}}})
        if len(steps) > 64:
            offered.append({**item, "status": "excluded", "reason": "The change needs more than 64 steps; place fewer copies of the melody or omit annotations"})
            continue
        try:
            seed, result, predicted = _predict(project_id, revision, proposal_id, identifier, steps)
        except ValueError as error:
            offered.append({**item, "status": "excluded", "reason": f"The score would be invalid: {proposals._readable(error)}"})
            continue
        item.update(status="offered", steps=steps, identity_seed=seed, predicted=predicted, notes=notes,
                    annotations=sum(s["action"] == "annotation_add" for s in steps))
        offered.append(_finish(item, project, result, hard.get("preserve", ["tracks", "melody"]), (pattern.id, pattern.revision)))
    record_notes = [f"Key {tonality['key']} ({tonality['basis']}); readings and costs follow {FUNCTIONS} and {PREFERENCES}, "
                    "a stylistic heuristic of one tradition."]
    if not any(a["status"] == "offered" for a in offered):
        conflict = creative_constraints.conflicts(all_checks)
        record_notes.append("No alternative meets every hard constraint" + (f"; conflicting: {', '.join(conflict)}" if conflict else "")
                            + ". Nothing was relaxed.")
    record = {
        "schema_version": 1, "id": proposal_id, "kind": "proposal", "category": "proposal", "project_id": project.id,
        "source": {"revision": revision, "project_revision": project.revision},
        "scope": {"kind": "harmonization", "pattern_id": pattern.id, "pattern_revision": pattern.revision,
                  "original": {"notes": len(melody), "spans": len(spans)}},
        "generator": HARMONIZATION, "request": request, "rationale": proposals.NOT_BETTER, "created_at": proposals.now(),
        "key": tonality, "preferences": w, "alternatives": offered, "notes": record_notes,
    }
    proposals.write_once(existing, record)
    return proposals.inspect(project_id, proposal_id)


# ---- Bass lines -------------------------------------------------------------------------------------------

def _chords_from(project_id, project, source):
    """Absolute-beat chord spans [{start, end, root, quality, symbol, bass?}] from a declared source."""
    kind = source.get("kind")
    if kind == "annotations":
        from .music_theory.chords import parse_chord
        low, high = Decimal(str(source.get("start", 0))), Decimal(str(source.get("end", 1e9)))
        result = []
        sections = {s.id: s for s in project.sections}
        for a in project.annotations:
            if a.kind != "chord":
                continue
            target = a.target.model_dump()
            if target["type"] == "section" and target["section"] in sections:
                target = {"start": sections[target["section"]].start, "end": sections[target["section"]].end}
            elif target["type"] != "span":
                continue
            start, end = Decimal(str(target["start"])), Decimal(str(target["end"]))
            if start < low or end > high:
                continue
            parsed, _ = parse_chord(a.value["symbol"])
            result.append({"start": start, "end": end, "root": parsed.root.pitch_class, "quality": parsed.quality,
                           "symbol": a.value["symbol"], "bass": None if parsed.bass is None else parsed.bass.pitch_class})
        return sorted(result, key=lambda c: c["start"]), "authored chord annotations"
    if kind == "proposal":
        record = proposals.load(project_id, source["proposal_id"])
        alternative = next((a for a in record["alternatives"] if a["id"] == source.get("alternative_id")), None)
        if record["generator"]["id"] != HARMONIZATION["id"] or alternative is None or "progression" not in alternative:
            raise ValueError("Choose an alternative of a harmonization Proposal")
        pattern = next(p for p in project.patterns if p.id == record["scope"]["pattern_id"] and p.revision == record["scope"]["pattern_revision"])
        clips = [c for c in project.clips if c.pattern == pattern.id and c.pattern_revision == pattern.revision]
        result = []
        for clip in clips:
            offset = Decimal(str(clip.start)) - Decimal(str(clip.source_start))
            for s in alternative["progression"]:
                start = max(Decimal(str(s["start"])), Decimal(str(clip.source_start))) + offset
                end = min(Decimal(str(s["end"])), Decimal(str(clip.source_start)) + Decimal(str(clip.duration))) + offset
                if end > start:
                    result.append({"start": start, "end": end, "root": s["root_pitch_class"], "quality": s["quality"],
                                   "symbol": s["symbol"], "bass": None})
        return sorted(result, key=lambda c: c["start"]), f"harmonization Proposal {record['id'][:10]} {alternative['id']} (not applied)"
    if kind == "observation":
        from . import analysis
        found = analysis.inspect(project_id, source["observation_id"])
        observation = found["observation"]
        if observation["method"]["id"] != "chord-candidates" or found["currency"]["status"] != "current":
            raise ValueError("Use a current chord-candidates Observation")
        result = []
        for s in observation["result"]["spans"]:
            if s["candidates"]:
                c = s["candidates"][0]
                quality = c["quality"] if c["quality"] in entries(QUALITIES) else None
                if quality:
                    result.append({"start": Decimal(str(s["start"])), "end": Decimal(str(s["end"])), "root": c["root_pitch_class"],
                                   "quality": quality, "symbol": _symbol(c["root_pitch_class"], quality),
                                   "bass": (c.get("bass") or {}).get("bass_pitch_class")})
        return result, f"chord-candidates Observation {observation['id'][:10]} (estimated)"
    raise ValueError("Chords come from annotations, a harmonization Proposal or a chord-candidates Observation")


def _nearest(pitch_class, previous, low, high):
    options = [k for k in range(low, high + 1) if k % 12 == pitch_class]
    if not options:
        return None
    return min(options, key=lambda k: (abs(k - previous), k))


def _line(style, chords, low, high, tonic, rhythm_onsets):
    notes, previous, warnings = [], low + 7, []
    for index, chord in enumerate(chords):
        start, end = chord["start"], chord["end"]
        length = end - start
        tones = _tones(chord["root"], chord["quality"])
        root = _nearest(chord["root"], previous, low, high)
        if root is None:
            return None, ["no root fits the register"]
        if style == "sustained-root":
            notes.append((start, length, root))
        elif style == "root-fifth":
            fifth = _nearest(tones[2] if len(tones) > 2 else tones[0], root, low, high)
            half = length / 2
            notes += [(start, half, root), (start + half, half, fifth)]
        elif style == "inversion-led":
            choice = chord["bass"] if chord.get("bass") is not None else min(tones, key=lambda t: min(abs(k - previous) for k in range(low, high + 1) if k % 12 == t))
            pitch = _nearest(choice, previous, low, high)
            notes.append((start, length, pitch))
            root = pitch
        elif style == "approach":
            following = chords[index + 1] if index + 1 < len(chords) else None
            if following is None or length <= 1:
                notes.append((start, length, root))
            else:
                target = _nearest(following["root"], root, low, high)
                lead = target - 1 if target - 1 >= low and target > root else target + 1 if target + 1 <= high else target - 1
                notes += [(start, length - 1, root), (end - 1, Decimal(1), lead)]
        elif style == "arpeggio":
            cycle = [tones[0], tones[1], tones[2 if len(tones) > 2 else 0], tones[1]]
            t, i, pitch = start, 0, root
            while t < end:
                step = min(Decimal(1), end - t)
                pitch = _nearest(cycle[i % 4], pitch, low, high)
                notes.append((t, step, pitch))
                t, i = t + step, i + 1
            root = pitch
        elif style == "pedal":
            pedal = _nearest(tonic, low + 5, low, high)
            notes.append((start, length, pedal))
            if tonic not in tones:
                warnings.append(f"{chord['symbol']} at beat {_num(start)} does not contain the pedal tone")
            root = pedal
        elif style == "rhythm":
            onsets = [t for t in rhythm_onsets if start <= t < end] or [start]
            for a, b in zip(onsets, onsets[1:] + [end]):
                notes.append((a, b - a, root))
        previous = root
    return notes, warnings


def bass_line(project_id, revision, chords, styles=None, bass_range=None, range_entry="electric-bass", instrument_id=None,
              track_id=None, track_name=None, rhythm_track=None, velocity=96, key=None, constraints=None):
    project = _source(project_id, revision)
    spans, basis = _chords_from(project_id, project, chords)
    if not spans:
        raise ValueError("No chords in the chosen source")
    if len(spans) > 256:
        raise ValueError("At most 256 chord spans")
    ranges = entries(RANGES)
    if range_entry not in ranges:
        raise ValueError(f"Unknown instrument range {range_entry}")
    practical, extreme = ranges[range_entry].practical, ranges[range_entry].extreme
    constraints = constraints or {}
    hard = constraints.get("hard") or {}
    low, high = bass_range or hard.get("key_range") or practical
    if high - low < 12:
        raise ValueError("The bass register must span at least an octave")
    chosen = list(dict.fromkeys(styles or [s for s in STYLES if s != "rhythm" or rhythm_track]))
    if set(chosen) - set(STYLES):
        raise ValueError(f"Styles are {sorted(STYLES)}")
    if "rhythm" in chosen and not rhythm_track:
        raise ValueError("The rhythm style needs a rhythm Track")
    onsets = []
    if rhythm_track:
        pattern_by = {(p.id, p.revision): p for p in project.patterns}
        for clip in project.clips:
            if clip.track != rhythm_track:
                continue
            pattern = pattern_by[(clip.pattern, clip.pattern_revision)]
            for e in pattern.events:
                t = beat(e.beat) - beat(clip.source_start)
                if 0 <= t < beat(clip.duration):
                    onsets.append(beat(clip.start) + t)
        onsets = sorted(set(onsets))
        if not onsets:
            raise ValueError("The rhythm Track has no onsets")
    tonic = None
    if "pedal" in chosen:
        from .music_theory.keys import parse_key
        parsed, _ = parse_key(key or project.key or "")
        if parsed is None:
            raise ValueError("The pedal style needs a key")
        tonic = parsed["tonic_pitch_class"]
    request = {"chords": chords, "styles": chosen, "register": [low, high], "range_entry": range_entry, "instrument_id": instrument_id,
               "track_id": track_id, "track_name": track_name, "rhythm_track": rhythm_track, "velocity": int(velocity), "key": key,
               "constraints": constraints}
    proposal_id = digest({"project": project.id, "source": revision, "generator": BASS, "request": request})
    existing = proposals.folder(project_id, proposal_id) / "proposal.json"
    if existing.exists():
        return proposals.inspect(project_id, proposal_id)
    origin = spans[0]["start"]
    end = max(c["end"] for c in spans)
    alternatives, all_checks = [], []
    for index, style in enumerate(chosen, 1):
        identifier = f"alt-{index}"
        line, warnings = _line(style, spans, low, high, tonic, onsets)
        item = {"id": identifier, "style": style, "layer": "composition", "rationale": STYLES[style], "chords": basis}
        if line is None:
            alternatives.append({**item, "status": "excluded", "constraints": [], "reason": "; ".join(warnings)})
            continue
        events = [{"kind": "note", "beat": _num(t - origin), "duration": _num(d), "key": k, "velocity": int(velocity)} for t, d, k in line if d > 0]
        keys = [e["key"] for e in events]
        outside = [k for k in keys if not extreme[0] <= k <= extreme[1]]
        unusual = [k for k in keys if not practical[0] <= k <= practical[1]]
        item["range"] = {"entry": range_entry, "lowest": min(keys), "highest": max(keys),
                         "outside_practical": len(unusual), "outside_extreme": len(outside)}
        item["warnings"] = warnings + ([f"{len(unusual)} notes outside the practical range of {ranges[range_entry].name}"] if unusual else [])
        item["constraints"] = creative_constraints.check(events, None, {k: v for k, v in hard.items() if k != "preserve"}) + [
            {"name": "instrument_range", "passed": not outside,
             "detail": f"{len(outside)} notes outside the extreme range" if outside else "inside the extreme range"}]
        all_checks.append(item["constraints"])
        if any(not c["passed"] for c in item["constraints"]):
            alternatives.append({**item, "status": "excluded", "reason": "Fails constraints: " + ", ".join(c["name"] for c in item["constraints"] if not c["passed"])})
            continue
        steps, track = _track_steps(instrument_id, track_id, track_name or "Bass line", project)
        length = max(Decimal(4), ((end - origin) / 4).to_integral_value(rounding=ROUND_CEILING) * 4)
        steps.append({"action": "pattern_create", "args": {"name": f"Bass line: {style}", "duration": _num(length), "events": events,
                                                          "description": f"Proposal {proposal_id[:10]}, alternative {identifier}"}})
        steps.append({"action": "clip_place", "args": {"pattern": {"$ref": [len(steps) - 1, "id"]}, "pattern_revision": 1,
                                                       "track": track, "start": _num(origin)}})
        try:
            seed, result, predicted = _predict(project_id, revision, proposal_id, identifier, steps)
        except ValueError as error:
            alternatives.append({**item, "status": "excluded", "reason": f"The score would be invalid: {proposals._readable(error)}"})
            continue
        item.update(status="offered", steps=steps, identity_seed=seed, predicted=predicted)
        alternatives.append(_finish(item, project, result, hard.get("preserve", ["tracks"]), None))
    notes = [f"Chords from {basis}.", f"Register {low}-{high}; range checks use {range_entry} from {RANGES}."]
    if not any(a["status"] == "offered" for a in alternatives):
        conflict = creative_constraints.conflicts(all_checks)
        notes.append("No alternative meets every hard constraint" + (f"; conflicting: {', '.join(conflict)}" if conflict else "") + ". Nothing was relaxed.")
    record = {
        "schema_version": 1, "id": proposal_id, "kind": "proposal", "category": "proposal", "project_id": project.id,
        "source": {"revision": revision, "project_revision": project.revision},
        "scope": {"kind": "bass-line", "chords": chords, "original": {"spans": len(spans), "start": _num(origin), "end": _num(end)}},
        "generator": BASS, "request": request, "rationale": proposals.NOT_BETTER, "created_at": proposals.now(),
        "alternatives": alternatives, "notes": notes,
    }
    proposals.write_once(existing, record)
    return proposals.inspect(project_id, proposal_id)


def styles():
    return {"generator": BASS, "styles": STYLES, "harmonization": {"generator": HARMONIZATION, "complexity": sorted(COMPLEXITY)},
            "constraints": creative_constraints.describe()}
