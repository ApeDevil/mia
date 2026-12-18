// SPDX-License-Identifier: GPL-3.0-or-later
// Capture of a performed idea from the musical keyboard (#37), and its plan as one exact-revision batch.
//
// Pure functions, independent of the interface and of storage. The recorder keeps what was performed in elapsed
// time: every note's press, key release and sound end, the velocity fixed by the named dynamics, and the sustain
// pedal. Auditioning without capture records nothing, and nothing here writes the Composition. A capture becomes
// editable material only through `buildCapturePlan`, whose positions come from the Core's TimeMap (time_convert,
// optional time_snap) for the exact revision, applied with composition_apply as one revision and one undo step.
export const MAX_CAPTURE_NOTES = 400;        // time_convert takes 1000 positions: two per note, plus the anchor
export const MAX_CAPTURE_SECONDS = 600;
const exact = value => Math.round(value * 1e6) / 1e6;
const fourFourBarEnd = end => Math.ceil(end / 4 - 1e-9) * 4;

export function createRecorder() {
  let origin = null, stopped = null;
  const events = [];
  return {
    start(at) { events.length = 0; origin = at; stopped = null; },
    stop(at) { if (origin !== null && stopped === null) stopped = at; },
    // type: 'on' (press), 'release' (key up), 'off' (the sound ends: release, or sustain lift), 'sustain' (down).
    record(event) {
      if (origin === null || stopped !== null) return false;
      events.push({...event, t: (event.at - origin) / 1000});
      return true;
    },
    clear() { events.length = 0; origin = null; stopped = null; },
    get recording() { return origin !== null && stopped === null; },
    get events() { return events.slice(); },
    get seconds() { return origin === null ? 0 : ((stopped ?? performance.now()) - origin) / 1000; },
    get length() { return stopped === null ? null : (stopped - origin) / 1000; },
  };
}

// From recorded events to performed notes in seconds after the start of the capture: each note's press (`onset`), key
// release (`release`) and the end of its sound (`end`, later than the release when sustain held it). Notes still held
// when the capture stopped end there and are counted. The events themselves are never changed.
export function performedNotes(events, length) {
  const open = new Map(), notes = [];
  let pedal = 0, heldAtStop = 0;
  for (const event of events) {
    if (event.type === 'on') open.set(event.id, {id: event.id, key: event.key, velocity: event.velocity, onset: event.t, release: null, end: null});
    else if (event.type === 'release') { const n = open.get(event.id); if (n) n.release = event.t; }
    else if (event.type === 'off') { const n = open.get(event.id); if (n) { n.end = event.t; open.delete(event.id); notes.push(n); } }
    else if (event.type === 'sustain' && event.down) pedal++;
  }
  for (const n of open.values()) { n.end = length; if (n.release === null) { n.release = length; heldAtStop++; } notes.push(n); }
  const result = notes.map(n => {
    const end = Math.max(n.end, n.onset + 0.001);
    return {id: n.id, key: n.key, velocity: n.velocity, onset: n.onset, release: Math.min(end, Math.max(n.release ?? n.end, n.onset + 0.001)), end};
  }).sort((a, b) => a.onset - b.onset || a.key - b.key);
  return {notes: result, pedal, heldAtStop};
}

// The notes to place: `sustain` 'sounding' ends each note where its sound ended (sustain lengthens notes, as heard),
// 'keys' ends it at its key release (the pedal is not represented). `notes` are performed notes (above) or the edited
// notes of a take (keyboard-take.js), which have the same fields.
export function placedNotes(notes, sustain = 'sounding') {
  return notes.map(n => ({id: n.id, key: n.key, velocity: n.velocity, onset: n.onset, offset: Math.max(sustain === 'keys' ? n.release : n.end, n.onset + 0.001)}))
    .sort((a, b) => a.onset - b.onset || a.key - b.key).map((n, index) => ({index, ...n}));
}

// Notes and what was represented: {notes, report}. Kept for the plan's callers and checks.
export function captureNotes(events, length, {sustain = 'sounding'} = {}) {
  const performed = performedNotes(events, length);
  const extended = performed.notes.filter(n => n.end - n.release > 1e-6).length;
  return {notes: placedNotes(performed.notes, sustain), report: {pedal: performed.pedal, extended, heldAtStop: performed.heldAtStop, sustain,
    unsupported: ['key pressure and release velocity (computer keys are binary)', ...(sustain === 'keys' && performed.pedal ? ['the sustain pedal (not represented: notes keep their key lengths)'] : [])]}};
}

// The positions to ask time_convert for: each note's start and end as seconds of the composition.
export function noteRequests(notes, anchorSeconds) {
  if (!notes.length) throw new RangeError('The capture has no notes');
  if (notes.length > MAX_CAPTURE_NOTES) throw new RangeError(`Add at most ${MAX_CAPTURE_NOTES} notes at once; capture a shorter idea`);
  return notes.flatMap(note => [{seconds: anchorSeconds + note.onset}, {seconds: anchorSeconds + note.offset}]);
}

// notes: captured notes (overlaps and chords allowed); beats: [[start, end], ...] absolute beats from the Core;
// minimum: the shortest written duration in beats. target: {track} or {instrument, trackName}. Equal keys that
// overlap (a re-strike while sustained) end where the next one starts. extend appends a Section up to songEnd(beat),
// the end of the bar that beat falls in (musical-time.js songReach). Returns {steps, events, trimmed, outside,
// extendBy, first, last}.
export function buildCapturePlan({notes, beats, anchor, minimum = 1 / 16, target, arrangement, extend = false, songEnd = fourFourBarEnd, name = 'Keyboard idea', description = ''}) {
  if (notes.length !== beats.length) throw new Error('Every note needs its converted position');
  if (!target || (!target.track && !target.instrument)) throw new Error('Choose a Track or an Instrument for a new Track');
  let rows = notes.map((note, i) => {
    const start = beats[i][0] - anchor;
    let end = beats[i][1] - anchor;
    if (end - start < minimum) end = start + minimum;
    return {note: note.index, key: note.key, velocity: Math.max(1, Math.min(127, Math.round(note.velocity))), start, end};
  });
  const outside = [], trimmed = [];
  rows.sort((a, b) => a.start - b.start || a.key - b.key);
  const last = new Map();
  rows = rows.filter(row => {
    const previous = last.get(row.key);
    if (previous && exact(row.start) <= exact(previous.start)) { trimmed.push({note: row.note, into: previous.note, merged: true}); return false; }
    if (previous && previous.end > row.start) { previous.end = row.start; trimmed.push({note: previous.note}); }
    last.set(row.key, row);
    return true;
  });
  const room = arrangement - anchor;
  if (room <= 0 && !extend) throw new RangeError(`The insertion point must lie before the end of the arrangement (beat ${arrangement})`);
  const extent = rows.length ? Math.max(...rows.map(row => row.end)) : 0;
  let extendBy = 0;
  if (extent > room) {
    if (extend) extendBy = exact(songEnd(anchor + extent) - arrangement);
    else rows = rows.filter(row => {
      if (row.start >= room - 1e-9) { outside.push({note: row.note, reason: `starts after the end of the arrangement (beat ${arrangement})`}); return false; }
      row.end = Math.min(row.end, room);
      return true;
    });
  }
  if (!rows.length) throw new RangeError('No note remains to add at this insertion point');
  const events = rows.map(row => ({kind: 'note', beat: exact(row.start), duration: exact(row.end - row.start), key: row.key, velocity: row.velocity}));
  const end = Math.max(...events.map(event => exact(event.beat + event.duration)));
  const length = exact(Math.min(Math.max(4, Math.ceil(end / 4 - 1e-9) * 4), Math.max(room + extendBy, end)));
  const steps = [];
  if (extendBy) steps.push({action: 'section_append', args: {name: name.slice(0, 100), duration: extendBy}});
  let track = target.track;
  if (!track) {
    steps.push({action: 'instrument_track_create', args: {instrument_id: target.instrument, changes: {name: (target.trackName || name).slice(0, 80)}}});
    track = {$ref: [steps.length - 1, 'id']};
  }
  steps.push({action: 'pattern_create', args: {name: name.slice(0, 100), duration: length, ...(description ? {description: description.slice(0, 1000)} : {}), events}});
  steps.push({action: 'clip_place', args: {pattern: {$ref: [steps.length - 1, 'id']}, pattern_revision: 1, track, start: exact(anchor)}});
  return {steps, events, trimmed, outside, extendBy, first: exact(anchor + Math.min(...events.map(e => e.beat))), last: exact(anchor + end)};
}
