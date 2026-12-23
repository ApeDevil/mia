// SPDX-License-Identifier: GPL-3.0-or-later
import {CONTROLS, SCALES, differences, positionOf, roleFit, roleOf, sketchOf, valueAt, ROLES} from './sound-sketch-model.js';
import {LESSON_KINDS, LESSON_LIMITS, currentStep, fail, startLesson, stepLesson, validateLesson} from './academy-loop-model.js';

export {SEEING, currentStep as currentSoundStep, currentTarget, picturesSeen} from './academy-loop-model.js';
export const SOUND_LESSON_FORMAT = 'mia-sound-lesson/1';
export const SOUND_KINDS = LESSON_KINDS;
export const PLAY_MODES = Object.freeze(['drone', 'strike']);
export const PICTURE_KINDS = Object.freeze(['air', 'wave', 'spectrum', 'envelope', 'ladder', 'roles']);
export const SOUND_LIMITS = Object.freeze({...LESSON_LIMITS, playSeconds: 4});
const SWITCHES = Object.freeze(['hold']);

function playOf(play, where) {
  if (!PLAY_MODES.includes(play.mode)) fail(where, 'is a drone or a strike');
  if (play.mode === 'drone' && !(play.seconds > 0 && play.seconds <= SOUND_LIMITS.playSeconds)) fail(where, `drones for up to ${SOUND_LIMITS.playSeconds} seconds`);
  if (play.gap != null && !(play.gap > 0 && play.gap <= SOUND_LIMITS.playSeconds)) fail(where, `leaves a gap of up to ${SOUND_LIMITS.playSeconds} seconds`);
  return {mode: play.mode, seconds: play.seconds || 0, gap: play.gap ?? null};
}
function stepOf(raw, {controls}, where) {
  if (!PLAY_MODES.includes(raw.mode)) fail(where, 'mode is drone or strike');
  return {mode: raw.mode, keys: controls.filter(key => CONTROLS.includes(key))};
}
function goalOf(goal, {controls}, where) {
  if (!controls.includes(goal.key) || !(goal.range?.[0] <= goal.range?.[1])) fail(where, 'the goal names one of its controls and a range');
  return {key: goal.key, range: goal.range};
}
function targetOf(target, {keys}, where) {
  if (target.role && !ROLES[target.role]) fail(where, 'names an unknown role');
  if (target.keys && !target.keys.every(key => keys.includes(key))) fail(where, "is matched on its step's controls");
  return {role: target.role || null, keys: target.keys || keys};
}
function compare(target, sketch) {
  const found = differences(target.sketch, sketch, target.keys);
  if (target.role) {
    const missing = roleFit(sketch, target.role).missing;
    return {ok: missing.length === 0, differences: found, text: `Not a ${target.name} yet: ${missing.map(m => m.advice).join(', ')}.`};
  }
  const apart = found.filter(d => !d.close);
  return {ok: apart.length === 0, differences: found, text: `Not yet: ${apart.map(d => d.words).join(', ')}.`};
}
function change(sketch, key, value) {
  if (key === 'hold') return sketchOf({...sketch, hold: Boolean(value)});
  return sketchOf({...sketch, [key]: valueAt(key, positionOf(key, Math.min(SCALES[key].max, Math.max(SCALES[key].min, value))))});
}
function show(sketch, target, step) {
  return sketchOf({...sketch, ...Object.fromEntries(step.controls.map(key => [key, target.sketch[key]]))});
}
function nameOf(state, step) {
  if (step.byRole) return ROLES[roleOf(state.sketch)]?.name || 'Sound';
  return step.names[state.kept.length] || step.names.at(-1) || 'Sound';
}

export const SOUND_SURFACE = Object.freeze({
  noun: 'Sound', thing: 'sound', format: SOUND_LESSON_FORMAT, material: 'sketch', pictures: PICTURE_KINDS, controls: Object.freeze([...CONTROLS, ...SWITCHES]),
  materialOf: (base, overrides) => sketchOf(base || {}, overrides),
  playOf, stepOf, goalOf, targetOf, compare, change, show, nameOf,
  reached: (goal, sketch) => sketch[goal.key] >= goal.range[0] && sketch[goal.key] <= goal.range[1],
});

export const validateSoundLesson = value => validateLesson(SOUND_SURFACE, value);
export const startSoundLesson = (lesson, options) => startLesson(SOUND_SURFACE, lesson, options);
export const stepSound = (state, event) => stepLesson(SOUND_SURFACE, state, event);
export const suggestedName = state => nameOf(state, currentStep(state));
