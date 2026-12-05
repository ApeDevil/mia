# SPDX-License-Identifier: GPL-3.0-or-later
"""Transcription Proposals (Mia 0.11): estimated notes of a recording become score material only by decision.

The generator reads one current `note-candidates` Observation of an audio subject and offers inert alternatives:

- `measured`: Events at the measured times converted with the interpretation tempo, unquantized;
- `quantized-<grid>` (grid spelled as an identifier, e.g. `quantized-1-16t`): Events moved to a grid, with each Event's displacement listed;
- `performed-<grid>`: the quantized Pattern plus a new named Performance whose `timing.onset` (ms) and `timing.gate`
  directives restore the measured timing. The written score stays on the grid; the interpretation lives in the
  Performance layer, and the record shows both layer diffs.

The project tempo is never changed: the interpretation tempo (the project tempo by default, or a tempo candidate you
choose) only converts seconds to beats. Applying uses the shared Proposal record, preview, apply and reject code in
`proposals.py`, with the exact source revision and an explicit decision. The recording, its Observation and the
Proposal stay unchanged whatever is decided.
"""
from decimal import ROUND_CEILING, Decimal

from . import analysis, creative_constraints, proposals
from .mia_sound import digest

GENERATOR = {"id": "transcription", "version": 1}
GRIDS = {"1/4": Decimal(1), "1/8": Decimal("0.5"), "1/16": Decimal("0.25"), "1/8T": Decimal(1) / 3, "1/16T": Decimal(1) / 6}
LIMITS = [
    "Seconds become beats through the Composition's TimeMap (its Tempo Map when it has one) or through an explicit constant interpretation tempo; an estimated tempo is never adopted. Grids are quarter-note divisions from the anchor, not bar-relative.",
    "Monophonic only: one Event per estimated note; chords and overlapping voices are not transcribed.",
    "Notes shorter than the method's minimum duration stay ornament or transition candidates in the Observation and are not written.",
    "No pitch bends or per-note pitch expression: glides, vibrato and intonation stay in the recording; each Event has the nearest semitone.",
    "Velocity is not measured: every Event gets the requested velocity.",
    "MIDI export quantizes to 480 ticks per quarter note.",
]
MAX_NOTES = 2048


def _num(value):
    value = Decimal(value).quantize(Decimal("0.000001"))
    return int(value) if value == value.to_integral_value() else float(value)


def _snap(value, grid):
    return (value / grid).to_integral_value() * grid


def _observation(project_id, observation_id):
    found = analysis.inspect(project_id, observation_id)
    observation, currency = found["observation"], found["currency"]
    if observation["method"]["id"] != "note-candidates":
        raise ValueError("Transcription reads a note-candidates Observation")
    if currency["status"] != "current":
        raise ValueError(f"The note-candidates Observation is {currency['status']}: {currency.get('reason') or 'analyse the audio again'}")
    if observation["status"] != "ok" or not observation["result"]["notes"]:
        raise ValueError(f"The Observation offers no notes to transcribe ({observation['status']}: {observation.get('reason')})")
    if len(observation["result"]["notes"]) > MAX_NOTES:
        raise ValueError(f"Transcribe at most {MAX_NOTES} notes at once; select a shorter interval")
    return observation


class Constant:
    """Seconds after the anchor to beats at one interpretation tempo (the historical conversion)."""

    def __init__(self, tempo):
        self.tempo = float(tempo)
        self.seconds_per_beat = Decimal(60) / Decimal(str(tempo))

    def beats(self, seconds):
        return Decimal(str(seconds)) / self.seconds_per_beat

    def seconds(self, beats):
        return beats * self.seconds_per_beat

    def ms(self, written, measured):
        """Elapsed milliseconds from the measured to the written position (both anchor-relative beats)."""
        return float((written - measured) * self.seconds_per_beat * 1000)

    def describe(self):
        return f"{self.tempo:g} BPM"


class Mapped:
    """Seconds after the anchor to beats through the Composition's Tempo Map: the recording starts at the anchor."""

    def __init__(self, time_map, anchor):
        self.map, self.anchor = time_map, anchor
        self.origin = time_map.seconds(float(anchor))

    def beats(self, seconds):
        return Decimal(repr(self.map.beats(self.origin + float(seconds)))) - self.anchor

    def seconds(self, beats):
        return Decimal(repr(self.map.seconds(float(self.anchor + beats)) - self.origin))

    def ms(self, written, measured):
        return (self.map.seconds(float(self.anchor + written)) - self.map.seconds(float(self.anchor + measured))) * 1000

    def describe(self):
        return "the Composition's Tempo Map"


def _events(notes, tempo, grid=None, velocity=96):
    """Pattern-relative Events plus, per note, its measured and written position. ``tempo`` converts seconds."""
    interpretation = tempo if isinstance(tempo, (Constant, Mapped)) else Constant(tempo)
    rows = []
    for index, note in enumerate(notes):
        start = interpretation.beats(note["onset"])
        end = interpretation.beats(note["offset"])
        rows.append({"index": index, "key": int(note["pitch_midi"]), "measured_start": start, "measured_end": end})
    merged = []
    if grid is not None:
        for row in rows:
            row["start"] = _snap(row["measured_start"], grid)
            row["end"] = max(_snap(row["measured_end"], grid), row["start"] + grid)
        kept = []
        for row in rows:
            if kept and kept[-1]["start"] == row["start"]:
                merged.append({"note": row["index"], "into": kept[-1]["index"],
                               "reason": "two notes quantized to the same onset; the earlier is kept"})
                continue
            if kept and kept[-1]["end"] > row["start"]:
                kept[-1]["end"] = row["start"]      # Monophonic: a note ends where the next begins.
            kept.append(row)
        rows = kept
    else:
        for row in rows:
            row["start"], row["end"] = row["measured_start"], row["measured_end"]
        for previous, row in zip(rows, rows[1:]):
            if previous["end"] > row["start"]:
                previous["end"] = row["start"]
    events, placements = [], []
    for row in rows:
        duration = row["end"] - row["start"]
        if duration <= 0:
            merged.append({"note": row["index"], "into": None, "reason": "no duration left after removing overlap"})
            continue
        events.append({"kind": "note", "beat": _num(row["start"]), "duration": _num(duration), "key": row["key"], "velocity": velocity})
        placements.append({"note": row["index"], "key": row["key"], "measured_beat": _num(row["measured_start"]),
                           "written_beat": _num(row["start"]),
                           "displacement_beats": _num(row["start"] - row["measured_start"]),
                           "displacement_ms": round(interpretation.ms(row["start"], row["measured_start"]), 1),
                           "measured_duration_beats": _num(row["measured_end"] - row["measured_start"]),
                           "written_duration_beats": _num(duration)})
    return events, placements, merged


def _restore(placements, tempo, proposal_id, pattern_id, event_ids):
    """Performance directives restoring measured timing, and the notes they cannot restore within bounds."""
    if isinstance(tempo, Mapped):
        restore = lambda p: tempo.ms(Decimal(str(p["measured_beat"])), Decimal(str(p["written_beat"])))
    else:
        ms_per_beat = 60000 / float(tempo.tempo if isinstance(tempo, Constant) else tempo)
        restore = lambda p: -p["displacement_beats"] * ms_per_beat
    directives, unrestored = [], []
    for placement, event_id in zip(placements, event_ids):
        target = {"kind": "pattern-event", "pattern": pattern_id, "pattern_revision": 1, "event": event_id}
        provenance = {"source": "proposal", "proposal": proposal_id}
        offset = restore(placement)
        if abs(offset) > 500:
            unrestored.append({"note": placement["note"], "parameter": "timing.onset",
                               "reason": f"needs {offset:+.0f} ms; timing.onset allows at most ±500 ms"})
        elif abs(offset) >= 1:
            directives.append({"target": target, "parameter": "timing.onset", "value": {"ms": round(offset, 1)}, "provenance": provenance})
        factor = placement["measured_duration_beats"] / placement["written_duration_beats"]
        if not .05 <= factor <= 4:
            unrestored.append({"note": placement["note"], "parameter": "timing.gate",
                               "reason": f"needs a gate factor of {factor:.2f}; timing.gate allows 0.05 to 4"})
        elif abs(factor - 1) >= .01:
            directives.append({"target": target, "parameter": "timing.gate", "value": {"factor": round(factor, 4)}, "provenance": provenance})
    return directives, unrestored


def generate(project_id, revision, observation_id, instrument_id=None, track_id=None, track_name=None, tempo=None,
             anchor_beat=0, grids=None, velocity=96, measured=True, performed=True, constraints=None):
    from .composition_ops import apply_batch, checksum
    project = proposals._source(project_id, revision)
    observation = _observation(project_id, observation_id)
    if (instrument_id is None) == (track_id is None):
        raise ValueError("Choose either an Instrument for a new Track or an existing instrumental Track")
    if track_id is not None and track_id not in {t.id for t in project.tracks}:
        raise ValueError("Unknown instrumental Track")
    if instrument_id is not None and instrument_id not in {i.id for i in project.instruments}:
        raise ValueError("Unknown Instrument")
    grids = list(dict.fromkeys(grids or ["1/16"]))
    if set(grids) - set(GRIDS):
        raise ValueError(f"Grids are {sorted(GRIDS)}")
    from .timemap import TimeMap
    time_map = TimeMap.of(project)
    interpretation = float(tempo or project.tempo)
    if not 20 <= interpretation <= 400:
        raise ValueError("The interpretation tempo must lie between 20 and 400 BPM")
    # Without an explicit tempo a Tempo Map interprets the recording from the anchor; an estimate is never adopted.
    mapped = tempo is None and not time_map.constant_tempo
    if not 1 <= int(velocity) <= 127:
        raise ValueError("Velocity is 1 to 127")
    anchor = Decimal(str(anchor_beat))
    if anchor < 0:
        raise ValueError("The anchor beat cannot be negative")
    constraints = constraints or {}
    request = {"observation_id": observation_id, "instrument_id": instrument_id, "track_id": track_id,
               "track_name": track_name, "tempo": interpretation, "anchor_beat": _num(anchor), "grids": grids,
               "velocity": int(velocity), "measured": bool(measured), "performed": bool(performed), "constraints": constraints}
    if mapped:
        request.update(tempo=None, tempo_map=time_map.tempo_identity())
    proposal_id = digest({"project": project.id, "source": revision, "generator": GENERATOR, "request": request})
    existing = proposals.folder(project_id, proposal_id) / "proposal.json"
    if existing.exists():
        return proposals.inspect(project_id, proposal_id)
    # A render ends with its tail after the arrangement; notes that would start at or after the arrangement's end are
    # listed and not written, and the last written note ends at the end. The arrangement is never lengthened.
    room = Decimal(str(project.beats)) - anchor
    if room <= 0:
        raise ValueError(f"The anchor beat must lie before the end of the arrangement (beat {project.beats:g})")
    converter = Mapped(time_map, anchor) if mapped else Constant(interpretation)
    notes, outside = [], []
    for index, note in enumerate(observation["result"]["notes"]):
        if converter.beats(note["onset"]) >= room:
            outside.append({"note": index, "onset": note["onset"], "pitch_midi": note["pitch_midi"]})
            continue
        end = min(Decimal(str(note["offset"])), converter.seconds(room))
        notes.append({**note, "offset": float(end)})
    if not notes:
        raise ValueError(f"Every note starts after the end of the arrangement (beat {project.beats:g}) at this anchor and tempo")
    subject = observation["subject"]
    name = track_name or "Transcription"
    hard = (constraints or {}).get("hard") or {}
    # Alternative ids are identifiers: the grid 1/16T is spelled 1-16t ("quantized-1-16t"); the grid stays in "grid".
    slug = lambda g: g.replace("/", "-").lower()
    plans = ([("measured", None)] if measured else []) + [(f"quantized-{slug(g)}", g) for g in grids] \
        + ([(f"performed-{slug(g)}", g) for g in grids] if performed else [])
    if not plans:
        raise ValueError("Offer at least one alternative")
    alternatives, checks_seen = [], []
    for identifier, grid in plans:
        events, placements, merged = _events(notes, converter, GRIDS.get(grid), int(velocity))
        # Quantization can move a last onset or end onto or past the arrangement's end: end it there instead.
        kept = []
        for event, placement in zip(events, placements):
            start = Decimal(str(event["beat"]))
            if start >= room:
                merged.append({"note": placement["note"], "into": None, "reason": "quantized onto the end of the arrangement"})
                continue
            if start + Decimal(str(event["duration"])) > room:
                event["duration"] = _num(room - start)
                placement["written_duration_beats"] = event["duration"]
            kept.append((event, placement))
        events, placements = [e for e, _ in kept], [p for _, p in kept]
        extent = max(Decimal(str(e["beat"])) + Decimal(str(e["duration"])) for e in events)
        length = min(max(Decimal(4), (extent / 4).to_integral_value(rounding=ROUND_CEILING) * 4), max(room, extent))
        steps = []
        if instrument_id is not None:
            steps.append({"action": "instrument_track_create", "args": {"instrument_id": instrument_id, "changes": {"name": name}}})
            track = {"$ref": [0, "id"]}
        else:
            track = track_id
        steps.append({"action": "pattern_create", "args": {"name": f"{name} ({identifier.replace('-', ' ')})", "duration": _num(length),
                                                          "description": f"Transcribed from {subject['kind']} {subject['id']} by Proposal {proposal_id[:10]}",
                                                          "events": events}})
        pattern_step = len(steps) - 1
        steps.append({"action": "clip_place", "args": {"pattern": {"$ref": [pattern_step, "id"]}, "pattern_revision": 1,
                                                       "track": track, "start": _num(anchor)}})
        seed = digest({"proposal": proposal_id, "alternative": identifier})
        checks = creative_constraints.check(events, None, hard)
        checks_seen.append(checks)
        item = {"id": identifier, "grid": grid, "layer": "composition", "placements": placements, "merged": merged,
                "constraints": checks, "rationale": _rationale(identifier, grid, converter)}
        if any(not c["passed"] for c in checks):
            alternatives.append({**item, "status": "excluded", "reason": "Fails constraints: " + ", ".join(c["name"] for c in checks if not c["passed"])})
            continue
        try:
            if identifier.startswith("performed-"):
                trial = apply_batch(project_id, revision, steps, identity_seed=seed, dry_run=True)
                pattern_id, event_ids = _created(trial, events)
                directives, unrestored = _restore(placements, converter, proposal_id, pattern_id, event_ids)
                steps.append({"action": "performance_create", "args": {"name": f"{name}: measured timing"}})
                performance = {"$ref": [len(steps) - 1, "id"]}
                if directives:
                    steps.append({"action": "directives_add", "args": {"performance_id": performance, "directives": directives}})
                steps.append({"action": "performance_select", "args": {"performance_id": performance}})
                item.update(layer="composition+performance", directives=len(directives), unrestored=unrestored)
            from .performance_proposals import APPLYING
            token = APPLYING.set(proposal_id)
            try:
                predicted = apply_batch(project_id, revision, steps, identity_seed=seed, dry_run=True)
            finally:
                APPLYING.reset(token)
        except ValueError as error:
            alternatives.append({**item, "status": "excluded", "reason": f"The score would be invalid: {proposals._readable(error)}"})
            continue
        before = project.model_dump()
        item["constraints"] = checks + creative_constraints.preserved(before, _manifest(predicted), hard.get("preserve", ["tracks"]))
        layers = sorted({_layer(d["type"]) for d in predicted["diff"]})
        item.update(status="offered", steps=steps, identity_seed=seed, layers=layers,
                    predicted={"diff": predicted["diff"], "anchor": predicted["anchor"],
                               "revision": checksum(predicted["manifest"]), "changed": predicted["changed"]})
        if any(not c["passed"] for c in item["constraints"]):
            item.update(status="excluded", reason="Fails constraints: " + ", ".join(c["name"] for c in item["constraints"] if not c["passed"]))
            for key in ("steps", "identity_seed", "predicted"):
                item.pop(key)
        alternatives.append(item)
    notes_out = []
    if not any(a["status"] == "offered" for a in alternatives):
        conflict = creative_constraints.conflicts(checks_seen)
        if conflict:
            notes_out.append(f"No alternative meets every hard constraint; conflicting: {', '.join(conflict)}. Nothing was relaxed.")
    ornaments = [t for t in observation["result"].get("transitions", [])]
    # Notes whose fundamental is absent keep their estimated pitch; the octave alternative is listed, never chosen.
    uncertain = [{"note": i, "pitch_midi": n["pitch_midi"], "alternative_pitch_midi": n["octave_uncertain"]["alternative_pitch_midi"]}
                 for i, n in enumerate(notes) if "octave_uncertain" in n]
    if uncertain:
        notes_out.append(f"{len(uncertain)} notes have an absent fundamental: their octave is uncertain and may be one higher.")
    record = {
        "schema_version": 1, "id": proposal_id, "kind": "proposal", "category": "proposal", "project_id": project.id,
        "source": {"revision": revision, "project_revision": project.revision},
        "scope": {"kind": "transcription", "observation": observation_id, "subject": subject,
                  "original": {"interval_seconds": [notes[0]["onset"], notes[-1]["offset"]], "notes": len(notes)}},
        "generator": GENERATOR, "request": request, "rationale": proposals.NOT_BETTER, "created_at": proposals.now(),
        "alternatives": alternatives, "limits": LIMITS,
        "evidence": {"observation": observation_id, "method": observation["method"], "category": observation["category"],
                     "tuning_offset_cents": observation["result"].get("tuning_offset_cents"),
                     "ornament_or_transition_candidates": len(ornaments)},
        "outside_arrangement": outside,
        "octave_uncertain": uncertain,
        "notes": notes_out + ([f"{len(outside)} estimated notes start after the end of the arrangement (beat {project.beats:g}) and are not written."] if outside else []) + [
            (f"Interpretation tempo {interpretation:g} BPM converts seconds to beats; the project tempo ({project.tempo:g} BPM) is unchanged."
             if not mapped else "The Composition's Tempo Map converts seconds after the anchor to beats; it is unchanged."),
            "Estimated notes are not authored until an alternative is applied; the recording and its Observation stay unchanged."],
    }
    proposals.write_once(existing, record)
    return proposals.inspect(project_id, proposal_id)


def _rationale(identifier, grid, tempo):
    if identifier == "measured":
        through = tempo.describe() if isinstance(tempo, (Constant, Mapped)) else f"{tempo:g} BPM"
        return f"Every estimated note at its measured time, converted at {through} without quantization."
    if identifier.startswith("quantized-"):
        return f"Onsets and ends moved to the nearest {grid} grid position; each Event's displacement is listed."
    return (f"The {grid} quantized Pattern with a new Performance whose timing.onset and timing.gate directives restore "
            "the measured timing; the score stays on the grid.")


def _manifest(result):
    return result["project"]


def _created(trial, events):
    """The Pattern this batch creates and, in the order of `events`, the ids it gave them (dry-run result)."""
    created = next(d for d in trial["diff"] if d["type"] == "pattern_created")
    by_position = {(float(e["beat"]), e["key"]): e["id"] for e in created["after"]["events"]}
    return created["id"], [by_position[(float(e["beat"]), e["key"])] for e in events]


def _layer(change):
    if change.startswith(("performance", "directive", "selected_performance")):
        return "performance"
    return "composition"
