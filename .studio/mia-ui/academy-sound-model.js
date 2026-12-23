// SPDX-License-Identifier: GPL-3.0-or-later
import {CONTROLS, SCALES, differences, positionOf, roleFit, roleOf, sketchOf, valueAt, ROLES} from './sound-sketch-model.js';

export const SOUND_LESSON_FORMAT = 'mia-sound-lesson/1';
export const SOUND_KINDS = Object.freeze(['hear', 'predict', 'move', 'name', 'match', 'make']);
export const PLAY_MODES = Object.freeze(['drone', 'strike']);
export const SEEING = Object.freeze(['shown', 'after', 'hidden']);
export const PICTURE_KINDS = Object.freeze(['air', 'wave', 'spectrum', 'envelope', 'ladder', 'roles']);
export const SOUND_LIMITS = Object.freeze({steps: 24, controls: 3, makeControls: 4, options: 4, targets: 6, plays: 8, pictures: 3, terms: 5, text: 400, playSeconds: 4});
const SWITCHES = Object.freeze(['hold']);
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

function fail(where, text) { throw new TypeError(`${where}: ${text}`); }
const listOf = (value, where, max, min = 1) => {
  if (!Array.isArray(value) || value.length < min || value.length > max) fail(where, `takes ${min} to ${max} entries`);
  return value;
};
function textOf(texts, id, where) {
  if (typeof texts[id] !== 'string' || !texts[id].trim() || texts[id].length > SOUND_LIMITS.text) fail(where, `text "${id}" is missing or longer than ${SOUND_LIMITS.text} characters`);
  return id;
}
function sketchWith(base, overrides, where) {
  try { return sketchOf(base, overrides || {}); } catch (error) { fail(where, error.message); }
}
function controlsOf(value, where, max = SOUND_LIMITS.controls) {
  for (const key of listOf(value, `${where} controls`, max)) if (!CONTROLS.includes(key) && !SWITCHES.includes(key)) fail(where, `unknown control "${key}"`);
  if (new Set(value).size !== value.length) fail(where, 'names a control twice');
  return value;
}
function picturesOf(value, where) {
  for (const kind of listOf(value, `${where} pictures`, SOUND_LIMITS.pictures)) if (!PICTURE_KINDS.includes(kind)) fail(where, `unknown picture "${kind}"`);
  return value;
}
function playsOf(value, base, where) {
  return listOf(value, `${where} play`, SOUND_LIMITS.plays).map((play, i) => {
    if (!PLAY_MODES.includes(play.mode)) fail(where, `play ${i + 1} is a drone or a strike`);
    if (play.mode === 'drone' && !(play.seconds > 0 && play.seconds <= SOUND_LIMITS.playSeconds)) fail(where, `play ${i + 1} drones for up to ${SOUND_LIMITS.playSeconds} seconds`);
    if (typeof play.label !== 'string' || !play.label) fail(where, `play ${i + 1} needs a label`);
    if (play.gap != null && !(play.gap > 0 && play.gap <= SOUND_LIMITS.playSeconds)) fail(where, `play ${i + 1} leaves a gap of up to ${SOUND_LIMITS.playSeconds} seconds`);
    return {label: play.label, mode: play.mode, seconds: play.seconds || 0, gap: play.gap ?? null, sketch: sketchWith(base, play.sketch, `${where} play ${i + 1}`)};
  });
}

const reaches = (target, sketch) => (target.role ? roleFit(sketch, target.role).missing.length === 0 : differences(target.sketch, sketch, target.keys).every(d => d.close));
export function validateSoundLesson(value) {
  const where = `Sound lesson ${value?.id || '?'}`;
  if (value?.format !== SOUND_LESSON_FORMAT) fail(where, `format is ${SOUND_LESSON_FORMAT}`);
  if (!ID.test(value.id || '')) fail(where, 'id uses lower-case letters, digits and hyphens');
  if (!Number.isInteger(value.version) || value.version < 1) fail(where, 'version is a whole number from 1');
  for (const field of ['title', 'summary']) if (typeof value[field] !== 'string' || !value[field].trim()) fail(where, `${field} is missing`);
  const texts = value.texts || {};
  const base = sketchWith({}, value.start, where);
  const seen = new Set();
  const steps = listOf(value.steps, `${where} steps`, SOUND_LIMITS.steps).map((raw, i) => {
    const at = `${where} step ${i + 1}`;
    if (!ID.test(raw.id || '') || seen.has(raw.id)) fail(at, 'id is missing, malformed or repeated');
    seen.add(raw.id);
    if (!SOUND_KINDS.includes(raw.kind)) fail(at, `kind is one of ${SOUND_KINDS.join(', ')}`);
    if (typeof raw.title !== 'string' || !raw.title.trim()) fail(at, 'title is missing');
    const start = sketchWith(base, raw.start, at);
    const step = {id: raw.id, kind: raw.kind, title: raw.title, explain: textOf(texts, raw.explain, at), start,
      pictures: picturesOf(raw.pictures, at), labels: raw.labels || []};
    if (raw.kind === 'hear') return {...step, play: playsOf(raw.play, start, at)};
    if (raw.kind === 'predict') {
      const options = listOf(raw.options, `${at} options`, SOUND_LIMITS.options, 2);
      if (!options.every(o => ID.test(o.id || '') && typeof o.label === 'string' && o.label)) fail(at, 'every option has an id and a label');
      if (!options.some(o => o.id === raw.answer)) fail(at, 'the answer is one of the options');
      return {...step, options, answer: raw.answer, reveal: textOf(texts, raw.reveal, at), play: playsOf(raw.play, start, at)};
    }
    if (raw.kind === 'name') {
      const terms = listOf(raw.terms, `${at} terms`, SOUND_LIMITS.terms);
      return {...step, terms: terms.map(t => ({term: t.term, text: textOf(texts, t.text, at)})), labels: terms.map(t => t.term)};
    }
    if (!PLAY_MODES.includes(raw.mode)) fail(at, 'mode is drone or strike');
    const controls = controlsOf(raw.controls, at, raw.kind === 'make' ? SOUND_LIMITS.makeControls : SOUND_LIMITS.controls);
    if (raw.kind === 'move') {
      const goal = raw.goal ? {key: raw.goal.key, range: raw.goal.range} : null;
      if (goal && (!controls.includes(goal.key) || !(goal.range?.[0] <= goal.range?.[1]))) fail(at, 'the goal names one of its controls and a range');
      return {...step, mode: raw.mode, controls, goal};
    }
    if (raw.kind === 'match') {
      const keys = controls.filter(key => CONTROLS.includes(key));
      const targets = listOf(raw.targets, `${at} targets`, SOUND_LIMITS.targets).map((t, n) => {
        if (typeof t.name !== 'string' || !t.name) fail(at, `target ${n + 1} needs a name`);
        if (t.see && !SEEING.includes(t.see)) fail(at, `target ${n + 1} is seen ${SEEING.join(', ')}`);
        if (t.role && !ROLES[t.role]) fail(at, `target ${n + 1} names an unknown role`);
        if (t.keys && !t.keys.every(key => keys.includes(key))) fail(at, `target ${n + 1} is matched on its step's controls`);
        const target = {name: t.name, see: t.see || 'after', role: t.role || null, keys: t.keys || keys, sketch: sketchWith(start, t.sketch, `${at} target ${n + 1}`)};
        if (reaches(target, start)) fail(at, `target ${n + 1} is already matched by the starting sound`);
        if (!reaches(target, target.sketch)) fail(at, `target ${n + 1} does not match itself`);
        return target;
      });
      return {...step, mode: raw.mode, controls, keys, targets};
    }
    return {...step, mode: raw.mode, controls, names: raw.names || [], byRole: raw.byRole === true};
  });
  return Object.freeze({format: value.format, id: value.id, version: value.version, title: value.title, summary: value.summary,
    requires: value.requires || [], texts: {...texts}, start: base, steps});
}

function enterStep(lesson, index) {
  const step = lesson.steps[index];
  const base = {lesson, index, step: step.id, kind: step.kind, sketch: step.start, stepDone: false, complete: false, attempts: 0, misses: 0, firstTries: 0};
  if (step.kind === 'hear') return {...base, heard: false};
  if (step.kind === 'predict') return {...base, chosen: null, right: null};
  if (step.kind === 'name') return {...base, stepDone: true};
  if (step.kind === 'move') return {...base, touched: [], reached: !step.goal};
  if (step.kind === 'match') return {...base, target: 0, tries: 0, revealed: false, solved: false, differences: null};
  return {...base, stepDone: true, kept: []};
}
export const startSoundLesson = (lesson, {index = 0} = {}) => enterStep(lesson, Math.min(Math.max(0, index), lesson.steps.length - 1));
export const currentSoundStep = state => state.lesson.steps[state.index];
export const currentTarget = state => (state.kind === 'match' ? currentSoundStep(state).targets[state.target] : null);

export function picturesSeen(state) {
  if (state.kind !== 'match') return 'shown';
  const see = currentTarget(state).see;
  return see === 'shown' || state.solved ? 'shown' : see === 'after' && state.tries > 0 ? 'shown' : 'hidden';
}
export const suggestedName = state => {
  const step = currentSoundStep(state);
  if (step.byRole) return ROLES[roleOf(state.sketch)]?.name || 'Sound';
  return step.names[state.kept.length] || step.names.at(-1) || 'Sound';
};

function setControl(state, key, value) {
  if (key === 'hold') return {...state.sketch, hold: Boolean(value)};
  return {...state.sketch, [key]: valueAt(key, positionOf(key, Math.min(SCALES[key].max, Math.max(SCALES[key].min, value))))};
}
function result(state, skipped) {
  return {step: state.step, kind: state.kind, skipped, attempts: state.attempts, misses: state.misses, firstTries: state.firstTries,
    ...(state.kind === 'predict' ? {right: state.right === true} : {}), ...(state.kind === 'make' ? {kept: state.kept.length} : {})};
}

export function stepSound(state, event) {
  const effects = [], say = (tone, text) => effects.push({type: 'feedback', tone, text});
  const step = currentSoundStep(state);
  if (state.complete) return {state, effects};
  if (event.type === 'continue' || event.type === 'skip') {
    const skipped = event.type === 'skip';
    if (!skipped && !state.stepDone) return {state, effects};
    effects.push({type: 'record', index: state.index, result: result(state, skipped)});
    if (state.index + 1 >= state.lesson.steps.length) { effects.push({type: 'complete'}); return {state: {...state, complete: true}, effects}; }
    return {state: enterStep(state.lesson, state.index + 1), effects};
  }
  if (event.type === 'played' && state.kind === 'hear') return {state: {...state, heard: true, stepDone: true}, effects};
  if (event.type === 'answer' && state.kind === 'predict' && state.chosen === null) {
    if (!step.options.some(o => o.id === event.answer)) return {state, effects};
    const right = event.answer === step.answer;
    say(right ? 'good' : 'info', right ? 'Yes. Listen and watch.' : 'Not quite. Listen and watch what happens.');
    return {state: {...state, chosen: event.answer, right, attempts: 1, misses: right ? 0 : 1, firstTries: right ? 1 : 0, stepDone: true}, effects};
  }
  if (event.type === 'set' && ['move', 'match', 'make'].includes(state.kind) && step.controls.includes(event.key)) {
    if (state.kind === 'match' && state.solved) return {state, effects};
    const sketch = sketchOf(setControl(state, event.key, event.value));
    if (state.kind !== 'move') return {state: {...state, sketch}, effects};
    const touched = state.touched.includes(event.key) ? state.touched : [...state.touched, event.key];
    const reached = state.reached || (step.goal && sketch[step.goal.key] >= step.goal.range[0] && sketch[step.goal.key] <= step.goal.range[1]);
    const stepDone = touched.length === step.controls.length && Boolean(reached);
    if (stepDone && !state.stepDone) say('good', 'You have tried every control. Go on when you are ready.');
    return {state: {...state, sketch, touched, reached: Boolean(reached), stepDone}, effects};
  }
  if (state.kind === 'match') {
    const target = currentTarget(state), last = state.target + 1 >= step.targets.length;
    if (event.type === 'check' && !state.solved) {
      const found = differences(target.sketch, state.sketch, target.keys);
      const roleMissing = target.role ? roleFit(state.sketch, target.role).missing : [];
      const ok = reaches(target, state.sketch);
      const first = ok && state.tries === 0;
      if (ok) say('good', last ? `That is the ${target.name}. All found.` : `That is the ${target.name}.`);
      else say('miss', target.role ? `Not a ${target.name} yet: ${roleMissing.map(m => m.advice).join(', ')}.` : `Not yet: ${found.filter(d => !d.close).map(d => d.words).join(', ')}.`);
      return {state: {...state, differences: found, tries: state.tries + 1, attempts: state.attempts + 1, misses: state.misses + (ok ? 0 : 1),
        firstTries: state.firstTries + (first ? 1 : 0), solved: ok, stepDone: ok && last}, effects};
    }
    if (event.type === 'reveal' && !state.solved) {
      say('info', `This is the ${target.name}. It does not count as found by ear.`);
      const shown = {...state.sketch};
      for (const key of step.controls) shown[key] = target.sketch[key];
      return {state: {...state, sketch: sketchOf(shown), revealed: true, solved: true, tries: state.tries + 1, stepDone: last}, effects};
    }
    if (event.type === 'next' && state.solved && !last)
      return {state: {...state, target: state.target + 1, tries: 0, revealed: false, solved: false, differences: null, sketch: step.start}, effects};
  }
  if (event.type === 'keep' && state.kind === 'make') {
    const name = String(event.name || suggestedName(state)).trim().slice(0, 40) || 'Sound';
    effects.push({type: 'keep', entry: {name, sketch: state.sketch, lesson: {id: state.lesson.id, title: state.lesson.title}, step: state.step}});
    say('good', `Kept as ${name}. You will find it in the Lab, under From lessons.`);
    return {state: {...state, kept: [...state.kept, name]}, effects};
  }
  return {state, effects};
}
