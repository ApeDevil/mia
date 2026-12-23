// SPDX-License-Identifier: GPL-3.0-or-later
export const LESSON_KINDS = Object.freeze(['hear', 'predict', 'move', 'name', 'match', 'make']);
export const SEEING = Object.freeze(['shown', 'after', 'hidden']);
export const LESSON_LIMITS = Object.freeze({steps: 24, controls: 3, makeControls: 4, options: 4, targets: 6, plays: 8, pictures: 3, terms: 5, text: 400});
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const HANDS_ON = Object.freeze(['move', 'match', 'make']);

export function fail(where, text) { throw new TypeError(`${where}: ${text}`); }
export function listOf(value, where, max, min = 1) {
  if (!Array.isArray(value) || value.length < min || value.length > max) fail(where, `takes ${min} to ${max} entries`);
  return value;
}
function textOf(texts, id, where) {
  if (typeof texts[id] !== 'string' || !texts[id].trim() || texts[id].length > LESSON_LIMITS.text) fail(where, `text "${id}" is missing or longer than ${LESSON_LIMITS.text} characters`);
  return id;
}
function namesOf(value, known, noun, where, max) {
  for (const name of listOf(value, `${where} ${noun}s`, max)) if (!known.includes(name)) fail(where, `unknown ${noun} "${name}"`);
  if (new Set(value).size !== value.length) fail(where, `names a ${noun} twice`);
  return value;
}

export function validateLesson(surface, value) {
  const where = `${surface.noun} lesson ${value?.id || '?'}`;
  if (value?.format !== surface.format) fail(where, `format is ${surface.format}`);
  if (!ID.test(value.id || '')) fail(where, 'id uses lower-case letters, digits and hyphens');
  if (!Number.isInteger(value.version) || value.version < 1) fail(where, 'version is a whole number from 1');
  for (const field of ['title', 'summary']) if (typeof value[field] !== 'string' || !value[field].trim()) fail(where, `${field} is missing`);
  const texts = value.texts || {}, key = surface.material;
  const materialWith = (base, overrides, at) => { try { return surface.materialOf(base, overrides || {}); } catch (error) { return fail(at, error.message); } };
  const playsOf = (plays, start, at) => listOf(plays, `${at} play`, LESSON_LIMITS.plays).map((play, i) => {
    if (typeof play.label !== 'string' || !play.label) fail(at, `play ${i + 1} needs a label`);
    return {label: play.label, ...surface.playOf(play, `${at} play ${i + 1}`), [key]: materialWith(start, play[key], `${at} play ${i + 1}`)};
  });
  const base = materialWith(null, value.start, where);
  const seen = new Set();
  const steps = listOf(value.steps, `${where} steps`, LESSON_LIMITS.steps).map((raw, i) => {
    const at = `${where} step ${i + 1}`;
    if (!ID.test(raw.id || '') || seen.has(raw.id)) fail(at, 'id is missing, malformed or repeated');
    seen.add(raw.id);
    if (!LESSON_KINDS.includes(raw.kind)) fail(at, `kind is one of ${LESSON_KINDS.join(', ')}`);
    if (typeof raw.title !== 'string' || !raw.title.trim()) fail(at, 'title is missing');
    const start = materialWith(base, raw.start, at);
    const step = {id: raw.id, kind: raw.kind, title: raw.title, explain: textOf(texts, raw.explain, at), start,
      pictures: namesOf(raw.pictures, surface.pictures, 'picture', at, LESSON_LIMITS.pictures), labels: raw.labels || []};
    if (raw.kind === 'hear') return {...step, play: playsOf(raw.play, start, at)};
    if (raw.kind === 'predict') {
      const options = listOf(raw.options, `${at} options`, LESSON_LIMITS.options, 2);
      if (!options.every(o => ID.test(o.id || '') && typeof o.label === 'string' && o.label)) fail(at, 'every option has an id and a label');
      if (!options.some(o => o.id === raw.answer)) fail(at, 'the answer is one of the options');
      return {...step, options, answer: raw.answer, reveal: textOf(texts, raw.reveal, at), play: playsOf(raw.play, start, at)};
    }
    if (raw.kind === 'name') {
      const terms = listOf(raw.terms, `${at} terms`, LESSON_LIMITS.terms);
      return {...step, terms: terms.map(t => ({term: t.term, text: textOf(texts, t.text, at)})), labels: terms.map(t => t.term)};
    }
    const controls = namesOf(raw.controls, surface.controls, 'control', at, raw.kind === 'make' ? LESSON_LIMITS.makeControls : LESSON_LIMITS.controls);
    const active = {...step, ...surface.stepOf(raw, {controls, start}, at), controls};
    if (raw.kind === 'move') return {...active, goal: raw.goal ? surface.goalOf(raw.goal, active, at) : null};
    if (raw.kind === 'match') {
      const targets = listOf(raw.targets, `${at} targets`, LESSON_LIMITS.targets).map((t, n) => {
        const on = `${at} target ${n + 1}`;
        if (typeof t.name !== 'string' || !t.name) fail(at, `target ${n + 1} needs a name`);
        if (t.see && !SEEING.includes(t.see)) fail(at, `target ${n + 1} is seen ${SEEING.join(', ')}`);
        const target = {name: t.name, see: t.see || 'after', ...surface.targetOf(t, active, on), [key]: materialWith(start, t[key], on)};
        if (surface.compare(target, start, 1).ok) fail(at, `target ${n + 1} is already matched by the starting ${surface.thing}`);
        if (!surface.compare(target, target[key], 1).ok) fail(at, `target ${n + 1} does not match itself`);
        return target;
      });
      return {...active, targets};
    }
    return {...active, names: raw.names || [], byRole: raw.byRole === true};
  });
  return Object.freeze({format: value.format, id: value.id, version: value.version, title: value.title, summary: value.summary,
    requires: value.requires || [], texts: {...texts}, start: base, steps});
}

function enterStep(surface, lesson, index) {
  const step = lesson.steps[index];
  const base = {lesson, index, step: step.id, kind: step.kind, [surface.material]: step.start, stepDone: false, complete: false, attempts: 0, misses: 0, firstTries: 0};
  if (step.kind === 'hear') return {...base, heard: false};
  if (step.kind === 'predict') return {...base, chosen: null, right: null};
  if (step.kind === 'name') return {...base, stepDone: true};
  if (step.kind === 'move') return {...base, touched: [], reached: !step.goal};
  if (step.kind === 'match') return {...base, target: 0, tries: 0, revealed: false, solved: false, differences: null};
  return {...base, stepDone: true, kept: []};
}
export const startLesson = (surface, lesson, {index = 0} = {}) => enterStep(surface, lesson, Math.min(Math.max(0, index), lesson.steps.length - 1));
export const currentStep = state => state.lesson.steps[state.index];
export const currentTarget = state => (state.kind === 'match' ? currentStep(state).targets[state.target] : null);

export function picturesSeen(state) {
  if (state.kind !== 'match') return 'shown';
  const see = currentTarget(state).see;
  return see === 'shown' || state.solved ? 'shown' : see === 'after' && state.tries > 0 ? 'shown' : 'hidden';
}

function resultOf(state, skipped) {
  return {step: state.step, kind: state.kind, skipped, attempts: state.attempts, misses: state.misses, firstTries: state.firstTries,
    ...(state.kind === 'predict' ? {right: state.right === true} : {}), ...(state.kind === 'make' ? {kept: state.kept.length} : {})};
}

export function stepLesson(surface, state, event) {
  const effects = [], say = (tone, text) => effects.push({type: 'feedback', tone, text});
  const step = currentStep(state), key = surface.material;
  if (state.complete) return {state, effects};
  if (event.type === 'continue' || event.type === 'skip') {
    const skipped = event.type === 'skip';
    if (!skipped && !state.stepDone) return {state, effects};
    effects.push({type: 'record', index: state.index, result: resultOf(state, skipped)});
    if (state.index + 1 >= state.lesson.steps.length) { effects.push({type: 'complete'}); return {state: {...state, complete: true}, effects}; }
    return {state: enterStep(surface, state.lesson, state.index + 1), effects};
  }
  if (event.type === 'played' && state.kind === 'hear') return {state: {...state, heard: true, stepDone: true}, effects};
  if (event.type === 'answer' && state.kind === 'predict' && state.chosen === null) {
    if (!step.options.some(o => o.id === event.answer)) return {state, effects};
    const right = event.answer === step.answer;
    say(right ? 'good' : 'info', right ? 'Yes. Listen and watch.' : 'Not quite. Listen and watch what happens.');
    return {state: {...state, chosen: event.answer, right, attempts: 1, misses: right ? 0 : 1, firstTries: right ? 1 : 0, stepDone: true}, effects};
  }
  if (event.type === 'set' && HANDS_ON.includes(state.kind) && step.controls.includes(event.key)) {
    if (state.kind === 'match' && state.solved) return {state, effects};
    const material = surface.change(state[key], event.key, event.value);
    if (material === state[key]) return {state, effects};
    if (state.kind !== 'move') return {state: {...state, [key]: material}, effects};
    const touched = state.touched.includes(event.key) ? state.touched : [...state.touched, event.key];
    const reached = Boolean(state.reached || (step.goal && surface.reached(step.goal, material)));
    const stepDone = touched.length === step.controls.length && reached;
    if (stepDone && !state.stepDone) say('good', 'You have tried every control. Go on when you are ready.');
    return {state: {...state, [key]: material, touched, reached, stepDone}, effects};
  }
  if (state.kind === 'match') {
    const target = currentTarget(state), last = state.target + 1 >= step.targets.length;
    if (event.type === 'check' && !state.solved) {
      const {ok, text, differences} = surface.compare(target, state[key], state.tries + 1);
      if (ok) say('good', last ? `That is the ${target.name}. All found.` : `That is the ${target.name}.`);
      else say('miss', text);
      return {state: {...state, differences, tries: state.tries + 1, attempts: state.attempts + 1, misses: state.misses + (ok ? 0 : 1),
        firstTries: state.firstTries + (ok && state.tries === 0 ? 1 : 0), solved: ok, stepDone: ok && last}, effects};
    }
    if (event.type === 'reveal' && !state.solved) {
      say('info', `This is the ${target.name}. It does not count as found by ear.`);
      return {state: {...state, [key]: surface.show(state[key], target, step), revealed: true, solved: true, tries: state.tries + 1, stepDone: last}, effects};
    }
    if (event.type === 'next' && state.solved && !last)
      return {state: {...state, target: state.target + 1, tries: 0, revealed: false, solved: false, differences: null, [key]: step.start}, effects};
  }
  if (event.type === 'keep' && state.kind === 'make') {
    const name = String(event.name || surface.nameOf(state, step)).trim().slice(0, 40) || surface.noun;
    effects.push({type: 'keep', entry: {name, [key]: state[key], lesson: {id: state.lesson.id, title: state.lesson.title}, step: state.step}});
    say('good', `Kept as ${name}. You will find it in the Lab, under From lessons.`);
    return {state: {...state, kept: [...state.kept, name]}, effects};
  }
  return {state, effects};
}
