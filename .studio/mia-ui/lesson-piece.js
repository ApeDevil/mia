// SPDX-License-Identifier: GPL-3.0-or-later
import {DRUMS, TEMPO, tempoDifference} from './lesson-beat.js';
import {VELOCITY} from './beat-maker-model.js';
import {sketchOf} from './sound-sketch-model.js';

export const HOME = 60;
export const OCTAVE = 12;
export const BEATS_IN_BAR = 4;
export const LAYERS = Object.freeze({
  tune: Object.freeze({label: 'Tune', colour: 'cyan'}),
  chords: Object.freeze({label: 'Chords', colour: 'purple'}),
  bass: Object.freeze({label: 'Bass', colour: 'orange'}),
  beat: Object.freeze({label: 'Beat', colour: 'grey'}),
});
export const LAYER_NAMES = Object.freeze(Object.keys(LAYERS));
const MAJOR = Object.freeze([0, 2, 4, 5, 7, 9, 11, 12]);
const rungSet = (label, notes) => Object.freeze({label, notes: Object.freeze(notes)});
export const RUNGS = Object.freeze({
  twelve: rungSet('All 12', Array.from({length: OCTAVE + 1}, (_, i) => i)),
  seven: rungSet('7 notes', MAJOR),
  five: rungSet('5 notes', [0, 2, 4, 7, 9, 12]),
  three: rungSet('3 notes', [0, 7, 12]),
});
export const CHORD_CHOICES = Object.freeze([1, 4, 5, 6]);
export const PIECE_CONTROLS = Object.freeze(['layers', 'tune', 'rungs', 'chords', 'bass', 'tempo']);
const BARS = Object.freeze([1, 2, 4]);
const GRIDS = Object.freeze([4, 8]);
const LOWEST = Object.freeze({bass: 36, chords: 48});
const KICK_BEATS = Object.freeze([0, 1.5, 2]);
const SNARE_BEATS = Object.freeze([1, 3]);
const HAT_BEATS = Object.freeze([0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5]);
const LONGEST_TUNE_NOTE = 2;
const VOICES = Object.freeze({
  tune: {level: 0.42, harmonics: 6, brightness: 0.7, attack: 0.008, length: 1.4, hold: true},
  chords: {level: 0.14, harmonics: 4, brightness: 0.5, attack: 0.04, length: 3, hold: true},
  bass: {level: 0.45, harmonics: 8, brightness: 0.6, attack: 0.006, length: 1},
});

export const degreeNote = degree => MAJOR[(degree - 1) % 7] + OCTAVE * Math.floor((degree - 1) / 7);
export const chordNotes = degree => [0, 2, 4].map(third => LOWEST.chords + degreeNote(degree + third));
export const bassNote = degree => LOWEST.bass + degreeNote(degree);
export const degreeOf = note => { const at = MAJOR.indexOf(note); return at < 0 ? null : (at % 7) + 1; };
export const hertz = midi => 440 * 2 ** ((midi - 69) / 12);
export const nearestRung = (note, rungs) => RUNGS[rungs].notes.reduce((best, rung) => (Math.abs(rung - note) < Math.abs(best - note) ? rung : best));

const listOf = (value, length, allowed, name) => {
  if (!Array.isArray(value) || value.length !== length || !value.every(allowed)) throw new RangeError(`${name} takes ${length} fitting entries`);
  return Object.freeze([...value]);
};
const oneOf = (value, options, name) => { if (!options.includes(value)) throw new RangeError(`${name} is one of ${options.join(', ')}`); return value; };
const degree = value => Number.isInteger(value) && value >= 1 && value <= 7;

const DEFAULT_PIECE = Object.freeze({tempo: 100, bars: 2, grid: 4, rungs: 'seven', layers: ['tune'], muted: [], open: null, slide: false});
const LENGTH_BOUND = Object.freeze({tune: null, chords: null, bass: null, open: null});
export const sameList = (a, b) => a.length === b.length && a.every((value, i) => value === b[i]);
function basisFor(base, overrides) {
  if (!base) return DEFAULT_PIECE;
  const changed = key => overrides[key] !== undefined && overrides[key] !== base[key];
  if (changed('bars')) return {...base, ...LENGTH_BOUND};
  const resized = changed('grid') ? {...base, tune: null, open: null} : base;
  return overrides.chords && sameList(base.bass, base.chords) ? {...resized, bass: null} : resized;
}
export function pieceOf(base, overrides = {}) {
  const value = {...DEFAULT_PIECE, ...basisFor(base, overrides), ...overrides};
  const {bars, grid, layers} = value;
  if (!Number.isFinite(value.tempo) || value.tempo < TEMPO.min || value.tempo > TEMPO.max) throw new RangeError(`Tempo takes ${TEMPO.min} to ${TEMPO.max} beats per minute`);
  oneOf(bars, BARS, 'Bars'); oneOf(grid, GRIDS, 'Grid'); oneOf(value.rungs, Object.keys(RUNGS), 'The ladder');
  if (!Array.isArray(layers) || !layers.length || new Set(layers).size !== layers.length || !layers.every(name => LAYERS[name])) throw new TypeError(`Layers are ${LAYER_NAMES.join(', ')}`);
  if (!Array.isArray(value.muted) || !value.muted.every(name => layers.includes(name))) throw new TypeError('Only a layer of the piece can be silent');
  const columns = bars * grid, notes = RUNGS[value.rungs].notes;
  const tune = listOf(value.tune || Array(columns).fill(null), columns, note => note === null || notes.includes(note), 'The tune');
  const chords = listOf(value.chords || Array(bars).fill(1), bars, degree, 'The chords');
  const bass = listOf(value.bass || chords, bars, degree, 'The bass');
  const open = value.open === null ? null : Object.freeze([...value.open]);
  if (open && !open.every(column => Number.isInteger(column) && column >= 0 && column < columns)) throw new RangeError('Open columns are columns of the tune');
  return Object.freeze({tempo: value.tempo, bars, grid, rungs: value.rungs, layers: Object.freeze(LAYER_NAMES.filter(name => layers.includes(name))),
    muted: Object.freeze(LAYER_NAMES.filter(name => value.muted.includes(name))), open, slide: value.slide === true, tune, chords, bass});
}
export const validatePiece = value => pieceOf(null, value);
export const heardLayers = piece => piece.layers.filter(name => !piece.muted.includes(name));
export const isOpen = (piece, column) => !piece.open || piece.open.includes(column);

export function notesOf(piece) {
  const beats = piece.bars * BEATS_IN_BAR, column = BEATS_IN_BAR / piece.grid;
  const tune = piece.slide ? [] : piece.tune.flatMap((note, i) => {
    if (note === null) return [];
    const after = piece.tune.findIndex((other, j) => j > i && other !== null), end = after < 0 ? beats : after * column;
    return [{layer: 'tune', at: i * column, beats: Math.min(LONGEST_TUNE_NOTE, end - i * column), midi: HOME + note, column: i}];
  });
  const everyBar = place => Array.from({length: piece.bars}, (_, bar) => place(bar)).flat();
  return {
    tune,
    chords: everyBar(bar => chordNotes(piece.chords[bar]).map(midi => ({layer: 'chords', at: bar * BEATS_IN_BAR, beats: BEATS_IN_BAR, midi, bar}))),
    bass: everyBar(bar => KICK_BEATS.map((at, i) => ({layer: 'bass', at: bar * BEATS_IN_BAR + at, beats: i === 1 ? 0.5 : 1.25, midi: bassNote(piece.bass[bar]), bar}))),
    beat: everyBar(bar => Object.entries({kick: KICK_BEATS, snare: SNARE_BEATS, hat: HAT_BEATS}).flatMap(([drum, places]) => places.map(at => ({layer: 'beat', at: bar * BEATS_IN_BAR + at, beats: 0.25, drum})))),
  };
}
export const cycleOfPiece = piece => ({start: 0, beats: piece.bars * BEATS_IN_BAR, seconds: piece.bars * BEATS_IN_BAR * 60 / piece.tempo});

const slideOf = piece => ({slide: {from: hertz(HOME), to: hertz(HOME + OCTAVE), seconds: cycleOfPiece(piece).seconds}});
export const sketchOfNote = note => (note.drum ? DRUMS[note.drum].sketch : sketchOf(VOICES[note.layer], {pitch: hertz(note.midi)}));
export function soundingOf(piece) {
  const voices = [], places = new Map(), perBeat = 60 / piece.tempo, notes = notesOf(piece);
  const placeOf = voice => { const key = JSON.stringify(voice); if (!places.has(key)) { places.set(key, voices.length); voices.push(voice); } return places.get(key); };
  const event = (voice, at, beats, rings) => ({ring: placeOf(voice), onset: at, seconds: at * perBeat, gateSeconds: beats * perBeat, velocity: rings ? VELOCITY.hit : VELOCITY.accent, rings});
  const events = heardLayers(piece).flatMap(layer => notes[layer].map(note => event(sketchOfNote(note), note.at, note.beats, Boolean(note.drum))));
  if (piece.slide && !piece.muted.includes('tune')) events.push(event(slideOf(piece), 0, piece.bars * BEATS_IN_BAR, false));
  return {voices, timing: {cycle: cycleOfPiece(piece), events: events.sort((a, b) => a.seconds - b.seconds || a.ring - b.ring)}};
}

const swap = (list, at, value) => list.map((entry, i) => (i === at ? value : entry));
const EDITS = Object.freeze({
  layers: (piece, {layer}) => (piece.layers.includes(layer) ? {muted: piece.muted.includes(layer) ? piece.muted.filter(name => name !== layer) : [...piece.muted, layer]} : null),
  tune: (piece, {column, note}) => (isOpen(piece, column) && column in piece.tune && RUNGS[piece.rungs].notes.includes(note) ? {tune: swap(piece.tune, column, piece.tune[column] === note ? null : note)} : null),
  rungs: (piece, {rungs}) => (RUNGS[rungs] && rungs !== piece.rungs ? {rungs, tune: piece.tune.map(note => (note === null ? null : nearestRung(note, rungs)))} : null),
  chords: (piece, {bar, degree: value}) => (bar in piece.chords && value !== piece.chords[bar]
    ? {chords: swap(piece.chords, bar, value), bass: piece.bass[bar] === piece.chords[bar] ? swap(piece.bass, bar, value) : piece.bass} : null),
  bass: (piece, {bar, degree: value}) => (bar in piece.bass && value !== piece.bass[bar] ? {bass: swap(piece.bass, bar, value)} : null),
  tempo: (piece, value) => ({tempo: Math.min(TEMPO.max, Math.max(TEMPO.min, Math.round(value)))}),
});
export function changePiece(piece, key, value) {
  const change = EDITS[key]?.(piece, value);
  return change ? pieceOf(piece, change) : piece;
}

export const lastNote = piece => piece.tune.findLast(note => note !== null) ?? null;
export const isHome = note => note !== null && note % OCTAVE === 0;
export const beatOfColumn = (piece, column) => ({bar: Math.floor(column / piece.grid) + 1, beat: Math.floor((column % piece.grid) * BEATS_IN_BAR / piece.grid) + 1, half: (column % piece.grid) * BEATS_IN_BAR / piece.grid % 1 !== 0});
export function tuneDifference(target, own) {
  return target.tune.flatMap((wanted, column) => {
    const played = own.tune[column];
    if (wanted === played) return [];
    return [{column, words: wanted === null ? 'should be silent' : played === null ? 'is missing' : played < wanted ? 'is too low' : 'is too high'}];
  });
}
export const barsApart = (target, own) => target.flatMap((value, bar) => (value === own[bar] ? [] : [bar]));
export {TEMPO, tempoDifference};
