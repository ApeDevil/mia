// SPDX-License-Identifier: GPL-3.0-or-later
import {BEAT_CONTROLS, PATTERN_CONTROLS, STEP_RANGE, TEMPO, beatOf, changeBeat, patternDifference, placeOf, tempoDifference} from './lesson-beat.js';
import {fail, listOf, startLesson, stepLesson, validateLesson} from './academy-loop-model.js';

export const RHYTHM_LESSON_FORMAT = 'mia-rhythm-lesson/1';
export const RHYTHM_PICTURES = Object.freeze(['ring', 'shape', 'row', 'counts', 'time']);
const PLAY_ROUNDS = 4;
const GOALS = Object.freeze(['tempo', ...PATTERN_CONTROLS]);
const editable = beat => beat.parts.flatMap((part, i) => (part.edit ? [i] : []));

function playOf(play, where) {
  const rounds = play.rounds ?? 2;
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > PLAY_ROUNDS) fail(where, `goes round 1 to ${PLAY_ROUNDS} times`);
  return {rounds};
}
function stepOf(raw, {controls, start}, where) {
  if (controls.some(key => PATTERN_CONTROLS.includes(key)) && !editable(start).length) fail(where, 'needs a part the learner may change');
  if (controls.includes('strokes') && controls.some(key => key === 'spread' || key === 'turn')) fail(where, 'strokes are either set one by one or spread evenly');
  if (controls.some(key => key === 'spread' || key === 'turn') && !editable(start).every(i => start.parts[i].spread !== null)) fail(where, 'spreads strokes only on a part that starts spread');
  const choices = raw.choices ? listOf(raw.choices, `${where} choices`, 6, 2) : null;
  if (choices && !choices.every(n => Number.isInteger(n) && n >= STEP_RANGE.min && n <= STEP_RANGE.max)) fail(where, `offers ${STEP_RANGE.min} to ${STEP_RANGE.max} steps`);
  return {choices};
}
function goalOf(goal, {controls, start}, where) {
  if (!GOALS.includes(goal.key) || !controls.includes(goal.key)) fail(where, 'the goal names one of its controls');
  if (goal.key === 'tempo') {
    if (!(goal.range?.[0] >= TEMPO.min && goal.range[0] <= goal.range[1] && goal.range[1] <= TEMPO.max)) fail(where, 'a tempo goal is a range of tempos');
    return {key: 'tempo', range: goal.range};
  }
  if (!start.parts[goal.part]?.edit) fail(where, 'the goal is on a part the learner may change');
  if (goal.key === 'strokes') return {key: 'strokes', part: goal.part, hits: listOf(goal.hits, `${where} goal`, STEP_RANGE.max)};
  if (!Number.isInteger(goal.value)) fail(where, 'the goal is a whole number');
  return {key: goal.key, part: goal.part, value: goal.value};
}
function reached(goal, beat) {
  if (goal.key === 'tempo') return beat.tempo >= goal.range[0] && beat.tempo <= goal.range[1];
  const part = beat.parts[goal.part];
  if (goal.key !== 'strokes') return part[goal.key] === goal.value;
  const {missing, extra} = patternDifference({steps: part.steps, cells: part.cells.map((_, i) => (goal.hits.includes(i) ? 'hit' : 'rest'))}, part);
  return !missing.length && !extra.length;
}
function targetOf(target, {controls}) {
  return {tempo: controls.includes('tempo'), pattern: controls.some(key => PATTERN_CONTROLS.includes(key)), byPlace: controls.includes('strokes')};
}

const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const inWords = places => (places.length < 2 ? places.join('') : `${places.slice(0, -1).join(', ')} and ${places.at(-1)}`);
function patternWords(part, own, found, {byPlace, tries}) {
  if (!byPlace) {
    if (found.wanted === found.played) return `${part.name} has the right number of strokes, but they start somewhere else`;
    return `${part.name} needs ${found.wanted > found.played ? 'more' : 'fewer'} strokes in the bar`;
  }
  const {missing, extra} = found;
  if (tries > 1) return [missing.length ? `${part.name} is missing on ${inWords(missing.map(i => placeOf(part.steps, i)))}` : '',
    extra.length ? `${part.name} should be silent on ${inWords(extra.map(i => placeOf(own.steps, i)))}` : ''].filter(Boolean).join(', ');
  return `${part.name}: ${[missing.length ? `${count(missing.length, 'stroke')} missing` : '', extra.length ? `${count(extra.length, 'stroke')} too many` : ''].filter(Boolean).join(', ')}`;
}
function compare(target, beat, tries) {
  const wanted = target.beat, words = [];
  const parts = target.pattern ? editable(wanted).map(i => ({part: i, ...patternDifference(wanted.parts[i], beat.parts[i])})) : [];
  for (const found of parts) if (found.missing.length || found.extra.length) words.push(patternWords(wanted.parts[found.part], beat.parts[found.part], found, {byPlace: target.byPlace, tries}));
  const tempo = target.tempo ? tempoDifference(wanted.tempo, beat.tempo) : null;
  if (tempo && !tempo.close) words.push(`the pulse is ${tempo.words}`);
  return {ok: words.length === 0, text: `Not yet: ${words.join('. ')}.`, differences: {parts, tempo}};
}
const show = (beat, target) => beatOf(target.beat, {tempo: target.tempo ? target.beat.tempo : beat.tempo});

export const RHYTHM_SURFACE = Object.freeze({
  noun: 'Rhythm', thing: 'beat', format: RHYTHM_LESSON_FORMAT, material: 'beat', pictures: RHYTHM_PICTURES, controls: BEAT_CONTROLS,
  materialOf: beatOf, playOf, stepOf, goalOf, targetOf, compare, change: changeBeat, reached, show,
  nameOf: (state, step) => step.names[state.kept.length] || step.names.at(-1) || 'Beat',
});
export const validateRhythmLesson = value => validateLesson(RHYTHM_SURFACE, value);
export const startRhythmLesson = (lesson, options) => startLesson(RHYTHM_SURFACE, lesson, options);
export const stepRhythm = (state, event) => stepLesson(RHYTHM_SURFACE, state, event);
