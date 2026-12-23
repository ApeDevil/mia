// SPDX-License-Identifier: GPL-3.0-or-later
import {validateSketch} from './sound-sketch-model.js';

export const KEPT_FORMAT = 'mia-kept-sounds/1';
export const KEPT_LIMITS = Object.freeze({sounds: 200, name: 40});
export const KEPT_PREFERENCE = 'kept-sounds';
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const empty = () => ({format: KEPT_FORMAT, next: 1, sounds: []});

function entryOf(value) {
  if (typeof value?.id !== 'string' || typeof value.name !== 'string' || !value.name || !DAY.test(value.day || '')) return null;
  if (typeof value.origin?.lesson !== 'string' || typeof value.origin.title !== 'string' || typeof value.origin.step !== 'string') return null;
  try {
    return {id: value.id, name: value.name.slice(0, KEPT_LIMITS.name), day: value.day, sketch: validateSketch(value.sketch),
      origin: {lesson: value.origin.lesson, title: value.origin.title, step: value.origin.step}};
  } catch { return null; }
}
export function readKept(value) {
  if (value?.format !== KEPT_FORMAT || !Array.isArray(value.sounds)) return empty();
  const sounds = value.sounds.map(entryOf).filter(Boolean).slice(0, KEPT_LIMITS.sounds);
  return {format: KEPT_FORMAT, next: Number.isInteger(value.next) && value.next > 0 ? value.next : sounds.length + 1, sounds};
}
export function keepSound(kept, {name, sketch, lesson, step}, day) {
  if (kept.sounds.length >= KEPT_LIMITS.sounds) throw new RangeError(`The collection holds ${KEPT_LIMITS.sounds} sounds; remove one in the Lab first`);
  const entry = entryOf({id: `kept-${kept.next}`, name: String(name || '').trim() || 'Sound', day, sketch, origin: {lesson: lesson.id, title: lesson.title, step}});
  if (!entry) throw new TypeError('This sound cannot be kept');
  return {format: KEPT_FORMAT, next: kept.next + 1, sounds: [entry, ...kept.sounds]};
}
export const removeKept = (kept, id) => ({...kept, sounds: kept.sounds.filter(sound => sound.id !== id)});
