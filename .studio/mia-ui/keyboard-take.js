// SPDX-License-Identifier: GPL-3.0-or-later
// The editable draft of a keyboard capture (#52). Pure functions without DOM, audio or storage.
//
// A capture's recorded events are the immutable original. Its performed notes (keyboard-capture.js performedNotes) are
// derived from them once; a draft is a page-local list of notes derived from those, edited by pure operations that each
// return a new draft (one undoable step). Every note keeps three times in seconds after the start of the take: `onset`
// (the press), `release` (the key release) and `end` (the sound's end; later than the release when sustain held it), so
// sustain stays explicit: moving a note moves all three, resizing it changes the key length and keeps its sustained
// tail. A note keeps its `id` through edits; a copy gets a new id and names the note it came from in `from`. Nothing here
// quantizes: positions stay in performed seconds until a plan converts them through the project's TimeMap.
//
// The module has no imports so it runs unchanged in the page and in Node checks; its limits equal the capture's
// (keyboard-capture.js MAX_CAPTURE_NOTES and MAX_CAPTURE_SECONDS; verify-keyboard-take.mjs checks that they agree).
export const TAKE = Object.freeze({notes: 400, seconds: 600, minimum: 0.02, history: 200});
const exact = value => Math.round(value * 1e6) / 1e6;
let copies = 0;

const sorted = notes => notes.slice().sort((a, b) => a.onset - b.onset || a.key - b.key || (a.id < b.id ? -1 : 1));
const extentOf = notes => notes.reduce((most, n) => Math.max(most, n.end), 0);
function made(previous, notes, {length = null} = {}) {
  if (notes.length > TAKE.notes) throw new RangeError(`A take holds at most ${TAKE.notes} notes`);
  const extent = extentOf(notes);
  if (extent > TAKE.seconds + 1e-6) throw new RangeError(`A take lasts at most ${TAKE.seconds} s`);
  return Object.freeze({notes: Object.freeze(sorted(notes).map(n => Object.freeze(n))), length: exact(Math.max(length ?? previous.length, extent)), rev: previous.rev + 1});
}

// The first draft: the performed notes as they were played.
export function initial(performed, length) {
  return Object.freeze({notes: Object.freeze(sorted(performed.map(n => Object.freeze({id: n.id, from: n.id, key: n.key, velocity: n.velocity,
    onset: n.onset, release: n.release, end: n.end})))), length: exact(Math.max(length, extentOf(performed))), rev: 0});
}

const same = (a, b) => a.id === b.id && a.key === b.key && a.velocity === b.velocity && Math.abs(a.onset - b.onset) < 1e-9
  && Math.abs(a.release - b.release) < 1e-9 && Math.abs(a.end - b.end) < 1e-9;
// Whether a draft still holds exactly the performed notes (its length may differ only through them).
export function unchanged(draft, original) {
  return draft.notes.length === original.notes.length && draft.notes.every((n, i) => same(n, original.notes[i])) && Math.abs(draft.length - original.length) < 1e-9;
}

export const byIds = (draft, ids) => { const set = new Set(ids); return draft.notes.filter(n => set.has(n.id)); };
// The passage a set of notes covers: from the first press to the last sound end.
export function span(notes) {
  if (!notes.length) return null;
  return {start: Math.min(...notes.map(n => n.onset)), end: Math.max(...notes.map(n => n.end))};
}
// The notes that start inside [start, end): a passage selected on the ruler or by dragging across the note lane.
export const inRange = (draft, start, end) => draft.notes.filter(n => n.onset >= start - 1e-9 && n.onset < end - 1e-9).map(n => n.id);

function shifted(n, dt, dk = 0) {
  return {...n, onset: exact(n.onset + dt), release: exact(n.release + dt), end: exact(n.end + dt), key: n.key + dk};
}

// Moves notes in time (seconds) and pitch (semitones) together; they stay inside the take's start and MIDI range.
export function move(draft, ids, {dt = 0, dk = 0} = {}) {
  const chosen = byIds(draft, ids);
  if (!chosen.length) throw new RangeError('Select notes to move');
  const first = Math.min(...chosen.map(n => n.onset));
  const low = Math.min(...chosen.map(n => n.key)), high = Math.max(...chosen.map(n => n.key));
  dt = Math.max(dt, -first);
  dk = Math.round(Math.max(-low, Math.min(127 - high, dk)));
  if (Math.abs(dt) < 1e-9 && !dk) return draft;
  const set = new Set(ids);
  return made(draft, draft.notes.map(n => set.has(n.id) ? shifted(n, dt, dk) : n));
}

// Sets a note's key length by its release; the sustained tail after the release (end − release) is kept.
export function resize(draft, id, release) {
  const note = draft.notes.find(n => n.id === id);
  if (!note) throw new RangeError('Select a note to resize');
  const tail = note.end - note.release;
  const next = exact(Math.max(note.onset + TAKE.minimum, Math.min(release, TAKE.seconds - tail)));
  if (Math.abs(next - note.release) < 1e-9) return draft;
  return made(draft, draft.notes.map(n => n.id === id ? {...n, release: next, end: exact(next + tail)} : n));
}

// Precise values for one note: onset and key length in seconds, key, velocity. Undefined fields keep their value.
export function setNote(draft, id, {onset, duration, key, velocity} = {}) {
  const note = draft.notes.find(n => n.id === id);
  if (!note) throw new RangeError('Select a note');
  let next = {...note};
  if (onset != null) {
    if (!Number.isFinite(onset) || onset < 0) throw new RangeError('A note starts at 0 s or later');
    next = shifted(next, onset - note.onset);
  }
  if (duration != null) {
    if (!Number.isFinite(duration) || duration < TAKE.minimum) throw new RangeError(`A note lasts at least ${TAKE.minimum * 1000} ms`);
    const tail = next.end - next.release;
    next.release = exact(next.onset + duration); next.end = exact(next.release + tail);
  }
  if (key != null) { if (!Number.isInteger(key) || key < 0 || key > 127) throw new RangeError('The key is a MIDI note from 0 to 127'); next.key = key; }
  if (velocity != null) { if (!Number.isInteger(velocity) || velocity < 1 || velocity > 127) throw new RangeError('Velocity is from 1 to 127'); next.velocity = velocity; }
  if (same(next, note)) return draft;
  return made(draft, draft.notes.map(n => n.id === id ? next : n));
}

export function setVelocity(draft, ids, velocity) {
  if (!Number.isInteger(velocity) || velocity < 1 || velocity > 127) throw new RangeError('Velocity is from 1 to 127');
  const set = new Set(ids);
  if (!draft.notes.some(n => set.has(n.id) && n.velocity !== velocity)) return draft;
  return made(draft, draft.notes.map(n => set.has(n.id) ? {...n, velocity} : n));
}

export function remove(draft, ids) {
  const set = new Set(ids);
  const kept = draft.notes.filter(n => !set.has(n.id));
  if (kept.length === draft.notes.length) throw new RangeError('Select notes to remove');
  return made(draft, kept);
}

// Copies notes so that the copy starts at `at` (default: where the copied passage ends). `room`: later notes move
// right by the copy's length, so the copy is inserted rather than laid over them. Returns {draft, ids} (the copies).
export function duplicate(draft, ids, {at = null, room = false} = {}) {
  const chosen = byIds(draft, ids);
  if (!chosen.length) throw new RangeError('Select notes to duplicate');
  const passage = span(chosen), length = passage.end - passage.start;
  const start = at ?? passage.end;
  const dt = start - passage.start;
  const copiesMade = chosen.map(n => ({...shifted(n, dt), id: `c${++copies}`, from: n.from}));
  const rest = room ? draft.notes.map(n => n.onset >= start - 1e-9 ? shifted(n, length) : n) : draft.notes;
  return {draft: made(draft, [...rest, ...copiesMade], {length: room ? draft.length + length : null}), ids: copiesMade.map(n => n.id)};
}

// Cuts the passage [start, end): notes that start inside it are removed; a note that started before it and still sounds
// into it is shortened to end at `start` (its sustained tail too). `close`: later material moves left by the passage's
// length (the take gets shorter); otherwise a silent gap stays. Returns {draft, removed, shortened, moved}.
export function cut(draft, start, end, {close = false} = {}) {
  start = Math.max(0, start); end = Math.min(draft.length, end);
  if (end - start < TAKE.minimum) throw new RangeError('Select a passage of at least 20 ms to cut');
  const width = end - start;
  let removed = 0, shortened = 0, moved = 0;
  const notes = [];
  for (const n of draft.notes) {
    if (n.onset >= start - 1e-9 && n.onset < end - 1e-9) { removed++; continue; }
    if (n.onset < start && n.end > start + 1e-9) {
      shortened++;
      notes.push({...n, release: exact(Math.max(n.onset + 0.001, Math.min(n.release, start))), end: exact(Math.max(n.onset + 0.001, start))});
      continue;
    }
    if (close && n.onset >= end - 1e-9) { moved++; notes.push(shifted(n, -width)); continue; }
    notes.push(n);
  }
  if (!removed && !shortened && !moved && !close) throw new RangeError('Nothing sounds in this passage');
  return {draft: made(draft, notes, {length: close ? draft.length - width : null}), removed, shortened, moved};
}

// Removes the silence before the first press and after the last sound. Returns {draft, lead, tail}.
export function trimSilence(draft) {
  if (!draft.notes.length) throw new RangeError('The take has no notes');
  const lead = Math.min(...draft.notes.map(n => n.onset));
  const moved = draft.notes.map(n => shifted(n, -lead));
  const extent = extentOf(moved), tail = draft.length - lead - extent;
  if (lead < 1e-6 && tail < 1e-6) throw new RangeError('There is no silence to trim');
  const next = made(draft, moved, {length: extent});
  return {draft: Object.freeze({...next, length: exact(extent)}), lead: exact(lead), tail: exact(Math.max(0, tail))};
}

// What the artist should know before preparing: equal keys that overlap (a re-strike while the earlier one still
// sounds), which a plan shortens where the next one starts, and very short notes.
export function issues(draft) {
  const last = new Map(), overlaps = [];
  for (const n of draft.notes) {
    const previous = last.get(n.key);
    if (previous && previous.end > n.onset + 1e-6) overlaps.push([previous.id, n.id]);
    if (!previous || n.end > previous.end) last.set(n.key, n);
  }
  return {overlaps, short: draft.notes.filter(n => n.release - n.onset < TAKE.minimum).map(n => n.id)};
}

// What changed from the original, for the artist: counts of moved, resized, removed, added and re-pitched notes.
export function changes(draft, original) {
  const before = new Map(original.notes.map(n => [n.id, n]));
  const out = {moved: 0, resized: 0, pitch: 0, velocity: 0, removed: 0, added: 0};
  const present = new Set();
  for (const n of draft.notes) {
    const o = before.get(n.id);
    if (!o) { out.added++; continue; }
    present.add(n.id);
    if (Math.abs(n.onset - o.onset) > 1e-9) out.moved++;
    if (Math.abs((n.release - n.onset) - (o.release - o.onset)) > 1e-9) out.resized++;
    if (n.key !== o.key) out.pitch++;
    if (n.velocity !== o.velocity) out.velocity++;
  }
  out.removed = original.notes.filter(n => !present.has(n.id)).length;
  return out;
}

// The bounded voice allocation of the live audition (keyboard-audition.js), applied to a list of sounding notes: at most
// `voices` sound; a new note steals the voice that has been releasing longest, else the oldest held one, with a short
// fade. A released voice keeps its slot until its release fade ends. Returns, per note (in the given order), when its
// release begins (`stop`, seconds) and how long it fades (`fade`); a stolen voice also has `cut`, when the steal fade
// begins (a held voice is cut at once, a releasing one part-way through its release).
// `release` is one fade for every note, or a function of the note's index (a sampled sound's own release); `natural`
// (optional) gives a note's natural end in seconds (a sample that ends by itself), after which its voice is free.
export function voicePlan(notes, {voices = 16, release = 0.18, steal = 0.012, natural = null} = {}) {
  const order = notes.map((n, i) => i).sort((a, b) => notes[a].onset - notes[b].onset || a - b);
  const fadeOf = typeof release === 'function' ? release : () => release;
  const plan = notes.map((n, i) => ({stop: n.end, fade: fadeOf(i), cut: null}));
  const ends = j => Math.min(plan[j].cut != null ? plan[j].cut + steal : plan[j].stop + plan[j].fade, natural ? natural(j) : Infinity);
  const active = [];      // indices of notes whose voice still occupies a slot
  for (const i of order) {
    const at = notes[i].onset;
    for (let j = active.length - 1; j >= 0; j--) if (ends(active[j]) <= at + 1e-9) active.splice(j, 1);
    if (active.length >= voices) {
      const releasing = active.filter(j => plan[j].stop <= at + 1e-9).sort((a, b) => notes[a].onset - notes[b].onset);
      const victim = releasing[0] ?? active.slice().sort((a, b) => notes[a].onset - notes[b].onset)[0];
      plan[victim] = {...plan[victim], cut: at};
      active.splice(active.indexOf(victim), 1);
    }
    active.push(i);
  }
  return plan;
}

// ---- Instrument variations (#60): the same notes realized with another Instrument.
// A variation never changes the notes: it names an Instrument, a mode (`live`: reconstructed in this page by the live
// provider; `offline`: realized by Core through the production engine) and two preview settings, an octave shift and
// an optional fixed velocity (the melody audition's own settings). Its audio is current only for the exact draft
// revision, Instrument identity, mode and settings it was rendered from (`realizationKey`).
export const VARIATIONS = Object.freeze({count: 4, octave: 2, offline: Object.freeze({notes: 400, seconds: 75})});

export function checkSettings({octave = 0, velocity = null} = {}) {
  if (!Number.isInteger(octave) || Math.abs(octave) > VARIATIONS.octave) throw new RangeError(`The octave shift is between -${VARIATIONS.octave} and +${VARIATIONS.octave}`);
  if (velocity != null && (!Number.isInteger(velocity) || velocity < 1 || velocity > 127)) throw new RangeError('Dynamics is a MIDI velocity from 1 to 127, or the performed dynamics');
  return {octave, velocity: velocity ?? null};
}

// The notes a realization plays: each note shifted by whole octaves and, when a velocity is fixed, played at it. A
// note the shift would move outside the MIDI keys is left out and named in `outside` (never folded back).
export function realized(notes, settings = {}) {
  const {octave, velocity} = checkSettings(settings);
  const kept = [], outside = [];
  for (const n of notes) {
    const key = n.key + 12 * octave;
    if (key < 0 || key > 127) { outside.push(n.id); continue; }
    kept.push({...n, key, velocity: velocity ?? n.velocity});
  }
  return {notes: kept, outside};
}

// The exact identity of one variation's audio: what was realized (draft revision), how and with what.
export const realizationKey = ({rev, mode, identity, octave = 0, velocity = null}) => [rev, mode, identity, octave, velocity ?? 'performed'].join('|');

// Whether Core's offline realization accepts these notes (its melody audition bounds), with the reason when not.
export function offlineFits(notes) {
  if (!notes.length) return 'there are no notes to realize';
  if (notes.length > VARIATIONS.offline.notes) return `the offline realization takes at most ${VARIATIONS.offline.notes} notes`;
  const end = Math.max(...notes.map(n => n.end));
  if (end > VARIATIONS.offline.seconds) return `the offline realization takes at most ${VARIATIONS.offline.seconds} s of notes (these end at ${end.toFixed(1)} s); cut or trim the capture first`;
  return '';
}
