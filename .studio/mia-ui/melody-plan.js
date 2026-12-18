// SPDX-License-Identifier: GPL-3.0-or-later
// From proposed melody notes (seconds of the analysed audio) to one exact-revision composition batch (#30).
//
// Pure functions, independent of the interface and of storage. The positions in beats come from the Core
// (time_convert, and time_snap when snapping is chosen) for the exact project revision, so every conversion goes
// through the Composition's TimeMap. The batch uses only existing operations (section_append, instrument_track_create,
// pattern_create, clip_place) and is applied with composition_apply at that same revision: one revision, one undo step.

export const MAX_MELODY_NOTES = 400;     // time_convert takes 1000 positions: two per note, plus the anchor
const exact = value => Math.round(value * 1e6) / 1e6;
const fourFourBarEnd = end => Math.ceil(end / 4 - 1e-9) * 4;

// The positions to ask time_convert for: the anchor, then each note's start and end as seconds of the composition.
export function anchorRequest(anchor) {
  if (!(Number.isFinite(anchor) && anchor >= 0)) throw new RangeError('The insertion point must be a beat at or after 0');
  return [{beat: anchor}];
}
export function noteRequests(notes, anchorSeconds) {
  if (!notes.length) throw new RangeError('Include at least one note');
  if (notes.length > MAX_MELODY_NOTES) throw new RangeError(`Add at most ${MAX_MELODY_NOTES} notes at once; select a shorter region`);
  return notes.flatMap(note => [{seconds: anchorSeconds + note.onset}, {seconds: anchorSeconds + note.offset}]);
}

// notes: included proposed notes in time order; beats: [[start, end], ...] absolute beats from the Core (snapped or
// not); minimum: the shortest written duration in beats (the snap division, or a sixty-fourth when not snapping).
// target: {track} for an existing instrumental Track or {instrument, trackName} for a new Track with an existing
// Instrument. arrangement: the composition's end beat. extend: append a Section when the melody passes the end, up to
// songEnd(beat), the end of the bar that beat falls in (musical-time.js songReach; 4/4 bars without one).
export function buildPlan({notes, beats, anchor, minimum = 1 / 16, transpose = 0, velocity = null, target, arrangement, extend = false, songEnd = fourFourBarEnd,
  name = 'Melody', description = ''}) {
  if (notes.length !== beats.length) throw new Error('Every note needs its converted position');
  if (!target || (!target.track && !target.instrument)) throw new Error('Choose a Track or an Instrument for a new Track');
  const rows = [], merged = [], outside = [];
  notes.forEach((note, i) => {
    const key = note.key + 12 * transpose;
    if (key < 0 || key > 127) { outside.push({note: note.index, reason: 'outside the MIDI key range after transposition'}); return; }
    const start = beats[i][0] - anchor;
    let end = beats[i][1] - anchor;
    if (end - start < minimum) end = start + minimum;
    // velocity: one chosen dynamics for every note (#43), else the estimated performed level.
    rows.push({note: note.index, key, start, end, velocity: velocity ?? note.velocity ?? 96});
  });
  // One melody line: snapping can give two notes the same start (the earlier is kept) and a note ends where the next begins.
  const kept = [];
  for (const row of rows) {
    const previous = kept.at(-1);
    if (previous && exact(row.start) <= exact(previous.start)) { merged.push({note: row.note, into: previous.note}); continue; }
    if (previous && previous.end > row.start) previous.end = row.start;
    kept.push(row);
  }
  const room = arrangement - anchor;
  if (room <= 0 && !extend) throw new RangeError(`The insertion point must lie before the end of the arrangement (beat ${arrangement})`);
  const extent = kept.length ? Math.max(...kept.map(row => row.end)) : 0;
  let extendBy = 0;
  if (extent > room) {
    if (extend) extendBy = exact(songEnd(anchor + extent) - arrangement);
    else for (const row of kept.splice(0)) {
      if (row.start >= room - 1e-9) outside.push({note: row.note, reason: `starts after the end of the arrangement (beat ${arrangement})`});
      else { row.end = Math.min(row.end, room); kept.push(row); }
    }
  }
  if (!kept.length) throw new RangeError('No note remains to add at this insertion point');
  const events = kept.map(row => ({kind: 'note', beat: exact(row.start), duration: exact(row.end - row.start), key: row.key, velocity: row.velocity}));
  const end = Math.max(...events.map(event => exact(event.beat + event.duration)));
  const available = room + extendBy;
  const length = exact(Math.min(Math.max(4, Math.ceil(end / 4 - 1e-9) * 4), Math.max(available, end)));
  const steps = [];
  if (extendBy) steps.push({action: 'section_append', args: {name: name.slice(0, 100), duration: extendBy}});
  let track = target.track;
  if (!track) {
    steps.push({action: 'instrument_track_create', args: {instrument_id: target.instrument, changes: {name: (target.trackName || name).slice(0, 80)}}});
    track = {$ref: [steps.length - 1, 'id']};
  }
  steps.push({action: 'pattern_create', args: {name: name.slice(0, 100), duration: length, ...(description ? {description: description.slice(0, 1000)} : {}), events}});
  steps.push({action: 'clip_place', args: {pattern: {$ref: [steps.length - 1, 'id']}, pattern_revision: 1, track, start: exact(anchor)}});
  return {steps, events, merged, outside, extendBy, first: exact(anchor + events[0].beat), last: exact(anchor + end)};
}

// Tracks and Instruments that can play a pitched melody: a one-sample Instrument at its native pitch plays every
// note at the sample's own pitch, and a Track authored as unpitched is for triggers.
export function melodyTargets(project) {
  const instruments = project.instruments || [];
  const unsuitable = instrument => instrument?.sample_pitch?.mode === 'native'
    ? 'plays its sample at its own pitch' : null;
  const context = new Map((project.track_context || []).map(item => [item.track, item]));
  const tracks = (project.tracks || []).map(track => {
    const instrument = instruments.find(item => item.id === track.instrument);
    const reason = context.get(track.id)?.pitchedness === 'unpitched' ? 'authored as unpitched' : unsuitable(instrument);
    return {id: track.id, name: track.name || track.id, instrument: instrument?.name || track.instrument, reason};
  });
  return {tracks, instruments: instruments.map(item => ({id: item.id, name: item.name || item.id, reason: unsuitable(item)}))};
}
