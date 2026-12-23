// SPDX-License-Identifier: GPL-3.0-or-later
import {BEAT_LIMITS, STROKES, cycleOf, resize, rhythm, ring, stepGrid, timingOf, TRIGGER_KEYS} from './beat-maker-model.js';
import {positionOf, timeMap} from './musical-time.js';
import {sketchOf, validateSketch} from './sound-sketch-model.js';

export const TEMPO = Object.freeze({min: 40, max: 200, close: 0.06, near: 0.15});
export const STEP_RANGE = Object.freeze({min: 2, max: 16});
export const PARTS_MAX = BEAT_LIMITS.rings;
export const METER = '4/4';
const drum = (label, glyph, sketch) => Object.freeze({label, glyph, sketch: sketchOf(sketch)});
export const DRUMS = Object.freeze({
  kick: drum('Kick', 'kick', {pitch: 50, level: 1, attack: 0.002, length: 0.28, drop: 14}),
  snare: drum('Snare', 'snare', {pitch: 190, level: 0.8, harmonics: 3, attack: 0.001, length: 0.18, noise: 0.7, brightness: 0.75, drop: 4}),
  hat: drum('Hi-hat', 'hat', {pitch: 4000, level: 0.45, attack: 0.001, length: 0.06, noise: 1}),
  low: drum('Low block', 'percussion', {pitch: 440, level: 0.8, harmonics: 2, attack: 0.001, length: 0.09}),
  high: drum('High block', 'percussion', {pitch: 990, level: 0.6, harmonics: 2, attack: 0.001, length: 0.07}),
});

const sounding = cell => cell === 'hit' || cell === 'accent';
export const strokesOf = part => part.cells.flatMap((cell, i) => (sounding(cell) ? [i] : []));
export function evenStrokes(strokes, steps, turn = 0) {
  return Array.from({length: steps}, (_, i) => i).filter(i => (i * strokes) % steps < strokes).map(i => (i + turn) % steps).sort((a, b) => a - b);
}
const wholeIn = (value, min, max, name) => {
  if (!Number.isInteger(value) || value < min || value > max) throw new RangeError(`${name} takes whole numbers from ${min} to ${max}`);
  return value;
};

function cellsOf(part) {
  if (part.spread != null) return ring({steps: part.steps, hits: evenStrokes(part.spread, part.steps, part.turn)}).cells;
  if (part.fill) return ring({steps: part.steps, hits: Array.from({length: part.steps}, (_, i) => i)}).cells;
  if (part.cells) return [...part.cells];
  return ring({steps: part.steps, hits: part.hits, accents: part.accents}).cells;
}
function partOf(value) {
  if (!DRUMS[value?.sound]) throw new TypeError(`A part plays one of ${Object.keys(DRUMS).join(', ')}`);
  const steps = wholeIn(value.steps, 1, STEP_RANGE.max, 'Steps');
  for (const i of [...(value.hits || []), ...(value.accents || [])]) wholeIn(i, 0, steps - 1, 'A stroke');
  const spread = value.spread == null ? null : wholeIn(value.spread, 1, steps, 'Strokes');
  const turn = spread === null ? 0 : wholeIn(value.turn ?? 0, 0, steps - 1, 'Turn');
  const part = {sound: value.sound, name: String(value.name || DRUMS[value.sound].label).slice(0, 40), sketch: value.sketch ? validateSketch(value.sketch) : null,
    steps, spread, turn, fill: value.fill === true, edit: value.edit === true, muted: value.muted === true};
  const cells = cellsOf({...value, ...part});
  if (cells.length !== steps || !cells.every(cell => STROKES.includes(cell))) throw new TypeError('A part has one cell for each step');
  return Object.freeze({...part, cells: Object.freeze(cells)});
}
export function beatOf(base, overrides = {}) {
  const value = {tempo: 96, parts: [], ...base, ...overrides};
  if (!Number.isFinite(value.tempo) || value.tempo < TEMPO.min || value.tempo > TEMPO.max) throw new RangeError(`Tempo takes ${TEMPO.min} to ${TEMPO.max} beats per minute`);
  if (!Array.isArray(value.parts) || value.parts.length < 1 || value.parts.length > PARTS_MAX) throw new RangeError(`A beat has 1 to ${PARTS_MAX} parts`);
  return Object.freeze({tempo: value.tempo, parts: Object.freeze(value.parts.map(partOf))});
}
export const validateBeat = value => beatOf(null, value);

export const sketchOfPart = part => part.sketch || DRUMS[part.sound].sketch;
export const rhythmOf = beat => rhythm({bars: 1, rings: beat.parts.map((part, i) => ({id: `p${i + 1}`, steps: part.steps, cells: part.cells, sound: part.sound,
  key: TRIGGER_KEYS[i], muted: part.muted, soloed: false}))});
const mapOf = beat => timeMap({tempo: beat.tempo, meter: METER});
export const cycleOfBeat = beat => cycleOf(mapOf(beat), 0, 1);
export const timingOfBeat = beat => timingOf(rhythmOf(beat), mapOf(beat), 0);

const EDITS = Object.freeze({
  strokes: (part, {step}) => {
    if (!(step in part.cells)) return part;
    const cells = part.cells.map((cell, i) => (i === step ? (sounding(cell) ? 'rest' : 'hit') : cell));
    return {...part, cells, spread: null, turn: 0, fill: false};
  },
  steps: (part, {value}) => {
    const steps = Math.min(STEP_RANGE.max, Math.max(STEP_RANGE.min, Math.round(value)));
    if (part.spread !== null) return {...part, steps, spread: Math.min(part.spread, steps), turn: part.turn % steps};
    return part.fill ? {...part, steps} : {...part, steps, cells: resize(part, steps).cells};
  },
  spread: (part, {value}) => (part.spread === null ? part : {...part, spread: Math.min(part.steps, Math.max(1, Math.round(value)))}),
  turn: (part, {value}) => (part.spread === null ? part : {...part, turn: Math.min(part.steps - 1, Math.max(0, Math.round(value)))}),
  sound: (part, {sketch = null, name = ''}) => ({...part, sketch, name: name || DRUMS[part.sound].label}),
});
export const BEAT_CONTROLS = Object.freeze(['tempo', 'mute', ...Object.keys(EDITS)]);
export const PATTERN_CONTROLS = Object.freeze(['strokes', 'steps', 'spread', 'turn']);

export function changeBeat(beat, key, value) {
  if (key === 'tempo') return beatOf(beat, {tempo: Math.min(TEMPO.max, Math.max(TEMPO.min, Math.round(value)))});
  const part = beat.parts[value?.part];
  if (!part) return beat;
  const next = key === 'mute' ? {...part, muted: !part.muted} : part.edit && EDITS[key] ? EDITS[key](part, value) : part;
  return next === part ? beat : beatOf(beat, {parts: beat.parts.map((p, i) => (i === value.part ? next : p))});
}

export function placeOf(steps, index) {
  const at = positionOf(stepGrid(steps, cycleOfBeat({tempo: 96})), index);
  return at.onBeat ? `beat ${at.beat}` : at.spoken ? `the ${at.spoken}` : `step ${index + 1} of ${steps}`;
}
const onset = (index, steps) => (index / steps).toFixed(6);
export function patternDifference(target, own) {
  const wanted = strokesOf(target), played = strokesOf(own);
  const at = new Set(played.map(i => onset(i, own.steps))), due = new Set(wanted.map(i => onset(i, target.steps)));
  return {missing: wanted.filter(i => !at.has(onset(i, target.steps))), extra: played.filter(i => !due.has(onset(i, own.steps))), wanted: wanted.length, played: played.length};
}
export function tempoDifference(target, own) {
  const ratio = own / target, off = Math.abs(ratio - 1);
  return {ratio, close: off <= TEMPO.close, words: `${off <= TEMPO.near ? 'a little ' : ''}too ${ratio < 1 ? 'slow' : 'fast'}`};
}
