// SPDX-License-Identifier: GPL-3.0-or-later
export const PHRASE_LIMITS = Object.freeze({notes: 64, seconds: 60, pause: 2, shortest: 0.05});
export const EMPTY_PHRASE = Object.freeze({notes: Object.freeze([])});
const endOf = notes => Math.max(0, ...notes.map(note => note.at + (note.seconds ?? 0)));
export const phraseSeconds = phrase => endOf(phrase.notes);
const isOpen = note => note.seconds === null;

export function phraseOf(value) {
  if (!Array.isArray(value?.notes) || !value.notes.length || value.notes.length > PHRASE_LIMITS.notes) throw new TypeError(`A phrase has 1 to ${PHRASE_LIMITS.notes} notes`);
  const notes = value.notes.map(({key, at, seconds, velocity}) => {
    if (!Number.isInteger(key) || key < 0 || key > 127 || !(at >= 0) || !(seconds > 0) || at + seconds > PHRASE_LIMITS.seconds + PHRASE_LIMITS.pause) throw new RangeError('A note of the phrase is out of range');
    return Object.freeze({key, at, seconds, velocity: Number.isInteger(velocity) && velocity > 0 && velocity < 128 ? velocity : 80});
  });
  return Object.freeze({notes: Object.freeze(notes)});
}
export function startRecording() { return {notes: [], origin: null}; }
export function recordPress(recording, {key, at, velocity}) {
  const {notes} = recording;
  let origin = recording.origin ?? at;
  if (notes.length && !notes.some(isOpen)) origin += Math.max(0, at - origin - endOf(notes) - PHRASE_LIMITS.pause);
  const place = at - origin;
  if (notes.length >= PHRASE_LIMITS.notes || place > PHRASE_LIMITS.seconds) return recording;
  return {origin, notes: [...notes, {key, at: place, seconds: null, velocity}]};
}
export function recordLift(recording, {key, at}) {
  const index = recording.notes.findLastIndex(note => note.key === key && isOpen(note));
  if (index < 0) return recording;
  const note = recording.notes[index], seconds = Math.min(PHRASE_LIMITS.seconds + PHRASE_LIMITS.pause - note.at, Math.max(PHRASE_LIMITS.shortest, at - recording.origin - note.at));
  return {...recording, notes: recording.notes.with(index, {...note, seconds})};
}
export const finishedPhrase = recording => { const notes = recording.notes.filter(note => !isOpen(note)); return notes.length ? phraseOf({notes}) : EMPTY_PHRASE; };
