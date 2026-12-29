// SPDX-License-Identifier: GPL-3.0-or-later
import {DEFAULT_SETTINGS, mapLayout, noteName} from './keyboard-model.js';
import {cycleOf, placementReach} from './beat-maker-model.js';

export const BASS_LIMITS = Object.freeze({maxBars: 4, notes: 256, repeats: 16, history: 50, minimum: 1 / 16});
export const BASS_GRIDS = Object.freeze([['1/16', 0.25], ['1/8', 0.5], ['1/4', 1], ['off', 0]]);
export const BASS_REGISTERS = Object.freeze({left: 2, right: 3});
export const BASS_LOW = 1;
export const BASS_HIGH = 4;

const micro = value => Math.round(value * 1e6) / 1e6;
const gridBeats = grid => BASS_GRIDS.find(([id]) => id === grid)?.[1] ?? 0.25;

export function freshLoop() {
  return {bars: 1, grid: '1/16', notes: [], next: 1};
}

export function bassSettings(shared = {}, shift = 0) {
  const clamp = value => Math.max(BASS_LOW, Math.min(BASS_HIGH, value));
  return {...DEFAULT_SETTINGS, ...shared, mapping: 'lynxtone', leftChords: false, rightChords: false, left: clamp(BASS_REGISTERS.left + shift), right: clamp(BASS_REGISTERS.right + shift)};
}

export function bassKeys(layout, settings, scales) {
  const mapped = mapLayout(layout, settings, scales), keys = new Map();
  for (const [id, action] of mapped.actions) {
    if (action.type !== 'note') continue;
    keys.set(id, {key: action.key, degree: action.degree, altered: action.altered || 0, hand: action.hand, name: noteName(action.key, mapped.flats)});
  }
  return {keys, flats: mapped.flats, scale: mapped.scale};
}

export function snapStart(beat, grid, cycleBeats) {
  const step = gridBeats(grid);
  const snapped = step ? Math.round(beat / step) * step : beat;
  return micro(snapped >= cycleBeats - 1e-9 ? 0 : Math.max(0, snapped));
}

export function snapLength(beats, grid) {
  const step = gridBeats(grid) || BASS_LIMITS.minimum;
  return micro(Math.max(step, Math.round(beats / step) * step));
}

export function placeNote(loop, {key, velocity, start, length}, cycleBeats) {
  if (loop.notes.length >= BASS_LIMITS.notes) return {loop, note: null, refused: `A loop holds at most ${BASS_LIMITS.notes} notes.`};
  const onset = snapStart(start, loop.grid, cycleBeats);
  const duration = micro(Math.min(snapLength(length, loop.grid), cycleBeats - onset));
  const note = {id: `n${loop.next}`, key, velocity: Math.max(1, Math.min(127, Math.round(velocity))), onset, duration: Math.max(duration, BASS_LIMITS.minimum)};
  const kept = loop.notes.filter(other => other.key !== key || Math.abs(other.onset - onset) > 1e-9);
  const notes = [...kept, note].sort((a, b) => a.onset - b.onset || a.key - b.key);
  return {loop: {...loop, notes, next: loop.next + 1}, note, refused: null};
}

export function removeNote(loop, id) {
  return {...loop, notes: loop.notes.filter(note => note.id !== id)};
}

export function resizeLoop(loop, bars, beatsPerBar) {
  const total = bars * beatsPerBar;
  const notes = loop.notes.filter(note => note.onset < total - 1e-9).map(note => ({...note, duration: micro(Math.min(note.duration, total - note.onset))}));
  return {...loop, bars, notes};
}

export function loopTiming(loop, map, origin) {
  const cycle = cycleOf(map, origin, loop.bars), zero = map.seconds(cycle.start);
  const at = beat => map.seconds(cycle.start + beat) - zero;
  const events = loop.notes.map(note => ({id: note.id, key: note.key, velocity: note.velocity, onset: note.onset, seconds: at(note.onset),
    gateSeconds: at(note.onset + note.duration) - at(note.onset)})).sort((a, b) => a.seconds - b.seconds || a.key - b.key);
  return {cycle, events};
}

export function noteSpan(loop, cycleBeats) {
  if (!loop.notes.length) return {low: 36, high: 48, beats: cycleBeats};
  const keys = loop.notes.map(note => note.key);
  const low = Math.min(...keys), high = Math.max(...keys);
  const pad = Math.max(0, 12 - (high - low)) / 2;
  return {low: Math.floor(low - pad) - 1, high: Math.ceil(high + pad) + 1, beats: cycleBeats};
}

export function bassPlan({loop, beats, anchor, arrangement, repeats = 1, songEnd, target, name = 'Bass'}) {
  if (!loop.notes.length) throw new RangeError('The loop has no notes yet.');
  const times = Math.round(Number(repeats));
  if (!(times >= 1 && times <= BASS_LIMITS.repeats)) throw new RangeError(`Place the loop 1 to ${BASS_LIMITS.repeats} times.`);
  if (!target || (!target.track && !target.instrument)) throw new RangeError('Choose a Track or an Instrument for the bass.');
  const {start, end, extendBy, songEnd: reached} = placementReach({beats, anchor, arrangement, repeats: times, songEnd});
  const steps = [];
  if (extendBy) steps.push({action: 'section_append', args: {name: name.slice(0, 100), duration: extendBy}});
  let track = target.track;
  if (!track) {
    steps.push({action: 'instrument_track_create', args: {instrument_id: target.instrument, changes: {name: (target.trackName || name).slice(0, 80)}}});
    track = {$ref: [steps.length - 1, 'id']};
  }
  const events = loop.notes.map(note => ({kind: 'note', beat: micro(note.onset), duration: micro(note.duration), key: note.key, velocity: note.velocity}));
  steps.push({action: 'pattern_create', args: {name: name.slice(0, 100), duration: micro(beats), description: `Played on the LYNXtone into Mia's Bass loop, ${loop.bars} bar${loop.bars === 1 ? '' : 's'}, grid ${loop.grid}.`, events}});
  const pattern = steps.length - 1;
  for (let pass = 0; pass < times; pass++)
    steps.push({action: 'clip_place', args: {pattern: {$ref: [pattern, 'id']}, pattern_revision: 1, track, start: micro(start + pass * beats)}});
  return {steps, extendBy, songEnd: reached, first: start, last: end, notes: events.length};
}
