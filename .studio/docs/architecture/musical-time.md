# Musical Time (0.12)

Musical position stays the quarter-note beat. A v2 composition can author an optional **Tempo Map** and **Meter
Map** in `time`; bars, beats in a bar, subdivisions, MIDI ticks, seconds and sample frames are projections of the
beat through one **TimeMap** (`tools/timemap.py`, version 2). A composition without `time` has a constant tempo
and meter, serializes nothing new and renders bit-identically to earlier versions: no migration exists or is needed.

## Decision record (D1–D7)

| # | Decision | Contract |
|---|---|---|
| D1 | A ramp is linear in musical position (quarter-note beats). | `transition: "linear"` on the starting point ramps to the next point's tempo. Elapsed time is the closed form `s(b) = 60 L / (t1 − t0) · ln(t(b) / t0)`, computed as `60/k · log1p(k·x/t0)` with its inverse `t0/k · expm1(k·s/60)`. The last point is always a step and holds. |
| D2 | Meter belongs to the score; changes lie on bar lines. | Meter points have ids, numerator, denominator and optional `grouping` (in denominator units, e.g. 2+2+3). The first group is strong, other group starts medium. A change must sit on a bar line of the meter before it, so a meter edit relabels bars and never moves material. An optional `pickup` (quarter notes) is bar 0. |
| D3 | A Performance tempo layer is deferred. | Performances keep beat and millisecond deviations; milliseconds apply in elapsed time after the beat conversion, through the map. |
| D4 | Historical Audio Clips stay beat-anchored and unstretched. | New `anchor: "time"` with `start_seconds` keeps an elapsed start under every tempo edit. Tempo-adaptive stretching is deferred. Fades stay in frames. |
| D5 | Vocal takes bind to the phrase-local tempo slice. | A sung request carries only the tempo inside its phrase, rebased to the phrase start. A phrase in a region of constant tempo keeps the historical request, so its takes stay valid. |
| D6 | MIDI and USTX ramps are steps. | Steps divide a ramp at tick boundaries until the largest error against the closed form is under 1 ms; each step takes exactly the ramp's elapsed time, and MIDI microseconds are chosen against the accumulated time, so nothing drifts. The measured maximum error is reported. |
| D7 | The tempo range stays 20–300 quarter notes per minute, exclusive. | Points carry a value and a reference unit (`1/2`, `3/4`, `1/4`, `3/8`, `1/8`, `3/16`, `1/16`); the range is checked on the quarter-note tempo at both ends of a ramp. |

## Schema

```json
"tempo": 120, "meter": "4/4",
"time": {
  "tempo": [{"id": "a", "beat": 0, "bpm": 120},
            {"id": "b", "beat": 16, "bpm": 120, "transition": "linear"},
            {"id": "c", "beat": 24, "bpm": 60, "unit": "3/8"}],
  "meter": [{"id": "m0", "beat": 0, "numerator": 4, "denominator": 4},
            {"id": "m1", "beat": 9, "numerator": 7, "denominator": 8, "grouping": [2, 2, 3]}],
  "pickup": 1
}
```

Validation refuses: duplicate ids, a first point not at beat 0, positions that are not strictly increasing, a
quarter-note tempo outside (20, 300), a ramp on the last point, a grouping that does not fill its bar, a pickup of
a bar or more, a meter change off a bar line, and points or a pickup at or after the arrangement end. The header
`tempo` (quarter notes per minute) and `meter` always equal the first points. A map that says nothing beyond the
header (one quarter-note tempo, one meter without grouping, no pickup) is removed by every edit.

## TimeMap operations

`TimeMap.of(project)` is constant without `time` or with one tempo point (then only the Meter Map differs), and
otherwise a piecewise map. Constant tempo keeps every historical expression (`beat*60/tempo`, the decimal Audio
Clip boundary, DawDreamer truncation, `round(beat*960)`). The piecewise map accumulates segment start times as
exact rationals (steps are exact, ramps use the closed form), so precision does not drift with the number of points.

- `seconds(beat)` / `beats(seconds)`, exact variants and decimal variants (Performance)
- `duration_seconds(beat, duration)` / `interval_beats(beat, seconds)`: intervals depend on where they start
- `frame_float_round`, `frame_decimal_half_up`, `engine_frame`, `beat_of_frame`, `beats_of_frames` (vectorized), `ticks`
- `bar_of`, `position(bar, offset)`, `bar_lines`, `grid` (bar, beat, group, or a step: straight, triplet, dotted), `accents`, `label` (`3.2+1/2`)
- `tempo_at`, `meter_at`, `segments`, `tempo_slice`, `tempo_steps`, `tempo_identity`, `describe`

## Core operations

Exact-revision composition transactions, each one revision with undo and redo; the map lives in the composition,
never in a separate file. Batches (`composition_apply`) may contain them.

| Operation | Effect |
|---|---|
| `time_describe`, `time_convert`, `time_grid`, `time_snap` | Read the map; convert beat, seconds, frame and bar positions; list grid positions with labels and accents; snap (nearest, floor, ceil, free). |
| `time_preview` | A tempo, meter or pickup edit without writing: the new map, the diff, retimed Clip starts, the retained takes it would unselect and the exact revision the edit will produce (new point ids are seeded by the revision and request). |
| `tempo_point_set`, `tempo_point_remove` | Create, change or remove a tempo point (value, unit, step or linear). |
| `meter_point_set`, `meter_point_remove`, `pickup_set` | Meter changes (by beat or bar) with grouping, and the pickup. They never move material. |

Editing semantics: `preserve: "position"` (default) keeps every beat position; sound moves in time.
`preserve: "time"` is an explicit ripple: Clip starts, beat-anchored Audio Clips, vocal phrases, Sections, later
points and the arrangement end at or after the edit move so their elapsed start is unchanged. Events inside a
Pattern never move; a Clip that spans the edit keeps its length, and the arrangement is never shortened below its
material. A ripple that would move a later meter change off a bar line, split a ramp or change a point that ends a
ramp is refused.

## Execution

- **Instruments.** Faust and Surge notes are scheduled in seconds through the map (`performed_seconds`,
  `duration_seconds`); the Faust first-frame guard uses the same scheduled frames. sfizz places notes with the map's
  float boundary. DawDreamer receives the initial tempo only (host tempo for tempo-synced plugins).
- **Vocals.** A tempo edit that changes the tempo inside a sung phrase unselects its retained take (the files stay in
  History, undo restores the selection); the preview lists these phrases. OpenUtau USTX 0.10 has a list of step tempos and no ramps; Mia writes the phrase's own steps.
  eSpeak NG and Piper ignore tempo; the phrase window follows the map.
- **Audio Clips.** Beat-anchored Clips start at the map's decimal boundary and stay unstretched; their musical
  length follows the map. Time-anchored Clips start at `start_seconds`. Changing the anchor converts the start so
  the Clip keeps where it sounds.
- **Automation and level curves** are evaluated at each frame's musical position through the map; curve boundary
  ramps last their seconds wherever they lie.
- **Identities.** A realization request adds `tempo_map` (the digest of the tempo points) only for a non-constant map;
  meter never enters, so a meter-only edit reuses every stage.
- **Musical Intelligence** reads `time` in the musical view (only where authored); the `tempo` facet includes it.
  Acoustic realization and Performance timing convert through the map. Transcription interprets a recording
  through the map from its anchor unless an explicit tempo is given; an estimated tempo is never adopted.
- **MIDI** writes tempo steps and time signatures (a pickup is a short bar before bar 1, reported); irregular
  groupings are reported as not representable. **Ardour** receives stems and section markers at exact elapsed
  times; its tempo map and meters are not written (reported in the projection).
- **Studio** shows Tempo and Meter lanes under the sections, bar numbers and clock times from the map, bar lines
  for non-4/4 meters, a playhead, seeking and scrubbing through the map (one render, one clock; the render's own timing is
  verified first, see the creative workspace), snapping to the Meter Map's
  bars and straight or triplet divisions, and inspector editing of points, meter changes and the pickup.

## Counting a step

The browser's `mia-ui/musical-time.js` also names where one step of an even grid falls, for display only ([issue 192](https://github.com/ApeDevil/mia/issues/192)): `positionOf({steps, bars, countsPerBar, denominator}, index)` gives the bar, the counted beat of the meter, the beat's subdivision (sixteenths, eighth-note triplets…) and the spoken count (`2`, `e of 2`, `& of 2`, `a of 2`, `trip of 2`, `let of 2`) in exact integer arithmetic. A grid whose steps do not divide the beats evenly gets no syllable, only its exact fraction of the way between two beats. The Beat Maker's Step inspector and the Academy's counting lesson both read it, so they name every step identically. It never changes a position, which stays the quarter-note beat.

## Limits

Tempo-adaptive Audio Clips, a Performance tempo layer, ramps in DawDreamer's host tempo, Ardour tempo and meter
maps, MIDI pickup semantics and irregular grouping, and MusicXML are not implemented. Grids are quarter-note
divisions from each bar start; dotted-unit (compound) beat display uses the denominator unit. A very large map
(thousands of ramps) costs seconds to export as MIDI steps. Track stages span the whole arrangement, so any tempo
edit re-renders every track stage even where the audio before the edit is unchanged (meter-only edits reuse all).
