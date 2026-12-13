// SPDX-License-Identifier: GPL-3.0-or-later
// The Academy's pure lesson model (issue 108): lesson validation, musical targets resolved through the keyboard's own
// mapping, demonstration schedules, the hint ladder, the lesson runner as one reducer and the browser-local progress
// record. No imports, no DOM, no audio and no storage: academy.js renders it and the checks run it in Node
// (tests/browser/verify-academy-model.mjs).
//
// A lesson is versioned data (format mia-academy-lesson/1). Its targets are musical (scale degrees of the lesson's
// key, optionally altered, in one hand), never switches: they are resolved at run time through the effective mapping
// (keyboard-model.js mapLayout), so the same lesson follows the configured layout, root, scale and registers. A target
// the mapping cannot play is reported as unreachable and never replaced by another key. Played notes are judged by
// pitch, so two switches that sound the same note are the same answer.
//
// Each step is one stage of the sound-first loop (docs/roadmap/academy-a0.md section 5):
//   listen   a demonstration is played with its keys lit as demonstrated; nothing is asked
//   imitate  the expected keys are shown at the current hint level; the learner plays them `repeat` times
//   by-ear   Mia plays an item from `pool` with nothing lit; the learner finds it (first tries are counted)
//   explore  free play on the degrees `allow` names; held chords are named
// Nothing is timed. A step waits for the learner.

export const LESSON_FORMAT = 'mia-academy-lesson/1';
export const PROGRESS_FORMAT = 'mia-academy-progress/1';
export const KINDS = Object.freeze(['listen', 'imitate', 'by-ear', 'explore']);
// The hint ladder of an imitate step: all expected keys → only the first key → finger and hand only → nothing.
export const HINTS = Object.freeze(['all', 'first', 'hand', 'none']);
export const LIMITS = Object.freeze({steps: 40, events: 64, notes: 8, sequence: 16, repeat: 12, count: 24, beats: 64, text: 600});
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

// ---- Validation ------------------------------------------------------------------------------------------------

function fail(where, text) { throw new TypeError(`${where}: ${text}`); }
function noteSpec(value, where) {
  if (Number.isInteger(value)) value = {degree: value};
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(where, 'a note is a degree or {degree, altered}');
  const degree = value.degree, altered = value.altered ?? 0;
  if (!Number.isInteger(degree) || degree < 1 || degree > 8) fail(where, 'a degree is an integer from 1 to 8');
  if (![0, -1].includes(altered)) fail(where, 'altered is 0 or -1 (the lower key)');
  return altered ? {degree, altered} : {degree};
}
function notesOf(value, where) {
  if (!Array.isArray(value) || !value.length || value.length > LIMITS.notes) fail(where, `between 1 and ${LIMITS.notes} notes`);
  return value.map((n, i) => noteSpec(n, `${where}[${i}]`));
}
// A target: {notes: [...]} sounds together (one note, or a chord), or {sequence: [...]} one note after another.
function target(value, where) {
  if (!value || typeof value !== 'object') fail(where, 'a target is {notes} or {sequence}');
  const hand = value.hand;
  if (hand != null && !['left', 'right'].includes(hand)) fail(where, 'hand is left or right');
  if ('sequence' in value === 'notes' in value) fail(where, 'a target has either notes or a sequence');
  if (value.sequence) {
    if (!Array.isArray(value.sequence) || !value.sequence.length || value.sequence.length > LIMITS.sequence) fail(where, `a sequence has 1 to ${LIMITS.sequence} notes`);
    return {sequence: value.sequence.map((n, i) => noteSpec(n, `${where}.sequence[${i}]`)), ...(hand ? {hand} : {})};
  }
  return {notes: notesOf(value.notes, `${where}.notes`), ...(hand ? {hand} : {})};
}
function text(texts, id, where) {
  if (typeof id !== 'string' || typeof texts[id] !== 'string') fail(where, `explanation "${id}" is not in the lesson's texts`);
  return id;
}

// A validated, frozen copy of a lesson, or a TypeError naming the first problem.
export function validateLesson(value) {
  if (!value || typeof value !== 'object') fail('lesson', 'not an object');
  if (value.format !== LESSON_FORMAT) fail('lesson', `format must be ${LESSON_FORMAT}`);
  if (!ID.test(value.id || '')) fail('lesson', 'id must be lower-case letters, digits and hyphens');
  if (!Number.isInteger(value.version) || value.version < 1) fail(value.id, 'version must be a positive integer');
  if (typeof value.title !== 'string' || !value.title.trim()) fail(value.id, 'title is required');
  const texts = value.texts && typeof value.texts === 'object' ? value.texts : fail(value.id, 'texts are required');
  for (const [id, body] of Object.entries(texts)) {
    if (typeof body !== 'string' || !body.trim() || body.length > LIMITS.text) fail(value.id, `text ${id} must be 1 to ${LIMITS.text} characters`);
  }
  const tonal = value.tonal || {};
  if (!Number.isInteger(tonal.root) || tonal.root < 0 || tonal.root > 11) fail(value.id, 'tonal.root is a pitch class 0–11 (0 = C)');
  if (typeof tonal.scale !== 'string' || !tonal.scale) fail(value.id, 'tonal.scale names a scale of the knowledge collection');
  const hands = tonal.hands || ['right'];
  if (!Array.isArray(hands) || !hands.length || hands.some(h => !['left', 'right'].includes(h))) fail(value.id, 'tonal.hands are left and/or right');
  if (!['off', 'flat'].includes(tonal.lowerRow || 'off')) fail(value.id, 'tonal.lowerRow is off or flat');
  for (const hand of ['left', 'right']) if (tonal[hand] != null && (!Number.isInteger(tonal[hand]) || tonal[hand] < 0 || tonal[hand] > 8)) fail(value.id, `tonal.${hand} is a register 0–8`);
  const tempo = value.tempo ?? 90;
  if (!(tempo >= 40 && tempo <= 200)) fail(value.id, 'tempo is 40–200 beats per minute');
  if (!Array.isArray(value.steps) || !value.steps.length || value.steps.length > LIMITS.steps) fail(value.id, `between 1 and ${LIMITS.steps} steps`);
  const seen = new Set();
  const steps = value.steps.map((step, index) => {
    const where = `${value.id} step ${index + 1}`;
    if (!KINDS.includes(step?.kind)) fail(where, `kind is one of ${KINDS.join(', ')}`);
    if (!ID.test(step.id || '') || seen.has(step.id)) fail(where, 'each step has its own id');
    seen.add(step.id);
    const out = {kind: step.kind, id: step.id, explain: text(texts, step.explain, where)};
    if (step.title != null) out.title = String(step.title).slice(0, 80);
    if (step.kind === 'listen') {
      if (!Array.isArray(step.play) || !step.play.length || step.play.length > LIMITS.events) fail(where, `a demonstration has 1 to ${LIMITS.events} events`);
      out.play = step.play.map((e, i) => {
        if (!(e?.at >= 0 && e.at <= LIMITS.beats && e.beats > 0 && e.beats <= 16)) fail(`${where} event ${i + 1}`, 'at and beats are quarter-note beats');
        return {notes: notesOf(e.notes, `${where} event ${i + 1}`), at: e.at, beats: e.beats};
      });
      if (step.hand) out.hand = target({notes: [1], hand: step.hand}, where).hand;
    } else if (step.kind === 'imitate') {
      out.target = target(step.target, where);
      out.hint = step.hint === 'fade' ? 'fade' : 'full';
      out.repeat = step.repeat ?? 1;
      if (!Number.isInteger(out.repeat) || out.repeat < 1 || out.repeat > LIMITS.repeat) fail(where, `repeat is 1 to ${LIMITS.repeat}`);
    } else if (step.kind === 'by-ear') {
      if (!Array.isArray(step.pool) || step.pool.length < 2 || step.pool.length > LIMITS.notes) fail(where, `a pool has 2 to ${LIMITS.notes} items`);
      out.pool = step.pool.map((t, i) => target(t, `${where} pool ${i + 1}`));
      out.count = step.count ?? out.pool.length;
      if (!Number.isInteger(out.count) || out.count < 1 || out.count > LIMITS.count) fail(where, `count is 1 to ${LIMITS.count}`);
      if (step.context) out.context = notesOf(step.context, `${where} context`);
    } else {
      const degrees = step.allow?.degrees ?? [1, 2, 3, 4, 5, 6, 7, 8];
      if (!Array.isArray(degrees) || degrees.some(d => !Number.isInteger(d) || d < 1 || d > 8)) fail(where, 'allow.degrees are 1–8');
      out.allow = {degrees: [...new Set(degrees)].sort((a, b) => a - b)};
    }
    return out;
  });
  const requires = value.requires ?? [];
  if (!Array.isArray(requires) || requires.some(r => !ID.test(r))) fail(value.id, 'requires lists lesson ids');
  return deepFreeze({format: LESSON_FORMAT, id: value.id, version: value.version, title: value.title.trim(), summary: String(value.summary || ''),
    concept: value.concept || value.id, requires, tempo,
    tonal: {root: tonal.root, scale: tonal.scale, hands, lowerRow: tonal.lowerRow || 'off', left: tonal.left ?? 3, right: tonal.right ?? 4},
    steps, texts: {...texts}});
}
function deepFreeze(value) {
  if (value && typeof value === 'object') { for (const v of Object.values(value)) deepFreeze(v); Object.freeze(value); }
  return value;
}

// The keyboard settings a lesson plays in (the Academy's own; never the Keyboard workspace's saved settings).
export const lessonSettings = (lesson, base = {}) => ({...base, mapping: 'lynxtone', root: lesson.tonal.root, scale: lesson.tonal.scale,
  left: lesson.tonal.left, right: lesson.tonal.right, lowerRow: lesson.tonal.lowerRow});

// ---- Targets through the mapping -------------------------------------------------------------------------------

const degreeText = spec => `${spec.altered ? '♭' : ''}${spec.degree}`;
// One musical note resolved through a mapping ({actions: Map id → action}): {spec, key, switches, hand} or
// {spec, unreachable: reason}. Only note actions of the given hand with that degree (and alteration) count.
export function resolveNote(spec, mapped, hand) {
  if (Number.isInteger(spec)) spec = {degree: spec};
  const switches = [];
  let key = null;
  for (const [id, action] of mapped.actions) {
    if (action.type !== 'note' || action.degree !== spec.degree || (action.altered || 0) !== (spec.altered || 0)) continue;
    if (hand && action.hand !== hand) continue;
    switches.push(id);
    key ??= action.key;
  }
  if (!switches.length) {
    return {spec, hand, unreachable: spec.altered ? `degree ${degreeText(spec)} needs the lower keys, which this mapping leaves unassigned`
      : `no key of the ${hand || 'current'} hand plays degree ${spec.degree} in this mapping`};
  }
  return {spec, hand, key, switches};
}
// A target resolved: {kind: 'notes'|'sequence', parts: [[resolved...]...], keys: [[midi...]...], unreachable: [reasons]}.
// A notes target is one part (all together); a sequence is one part per note.
export function resolveTarget(value, mapped, hand) {
  const handOf = value.hand || hand;
  const parts = value.sequence ? value.sequence.map(n => [resolveNote(n, mapped, handOf)]) : [value.notes.map(n => resolveNote(n, mapped, handOf))];
  const unreachable = [...new Set(parts.flat().filter(r => r.unreachable).map(r => r.unreachable))];
  return {kind: value.sequence ? 'sequence' : 'notes', hand: handOf, parts, unreachable,
    keys: parts.map(part => [...new Set(part.filter(r => !r.unreachable).map(r => r.key))].sort((a, b) => a - b))};
}
// A demonstration in seconds: [{at, end, keys, switches}], or unreachable reasons. Highlights and sound come from
// this one schedule.
export function demonstration(events, mapped, hand, tempo) {
  const beat = 60 / tempo;
  const unreachable = new Set();
  const schedule = events.map(e => {
    const notes = e.notes.map(n => resolveNote(n, mapped, hand));
    for (const n of notes) if (n.unreachable) unreachable.add(n.unreachable);
    const playable = notes.filter(n => !n.unreachable);
    return {at: e.at * beat, end: (e.at + e.beats) * beat, keys: playable.map(n => n.key), switches: playable.map(n => n.switches[0])};
  });
  return {schedule, length: Math.max(...schedule.map(e => e.end)), unreachable: [...unreachable]};
}
// The demonstration of a target (an imitate or by-ear item): a chord sounds together, a sequence one note per beat.
export function targetDemonstration(value) {
  if (value.sequence) return value.sequence.map((n, i) => ({notes: [n], at: i, beats: 1}));
  return [{notes: value.notes, at: 0, beats: 2}];
}

// ---- The lesson runner (one reducer) ---------------------------------------------------------------------------

// A small deterministic generator, so a by-ear round is reproducible from its seed.
function next(seed) { const s = (Math.imul(seed >>> 0, 1664525) + 1013904223) >>> 0; return [s, s / 2 ** 32]; }
// A by-ear round deals every pool item once, then fills up to count, never asking the same item twice in a row.
export function dealRound(pool, count, seed) {
  const order = [];
  let s = seed >>> 0, r;
  while (order.length < count) {
    const deck = pool.map((_, i) => i);
    for (let i = deck.length - 1; i > 0; i--) { [s, r] = next(s); const j = Math.floor(r * (i + 1)); [deck[i], deck[j]] = [deck[j], deck[i]]; }
    if (order.length && deck[0] === order.at(-1) && deck.length > 1) [deck[0], deck[1]] = [deck[1], deck[0]];
    order.push(...deck);
  }
  return {order: order.slice(0, count), seed: s};
}

// The runner's state for a lesson, resolved against one mapping. `seed` makes by-ear rounds reproducible.
export function startLesson(lesson, mapped, {seed = 1, index = 0} = {}) {
  return enterStep({lesson, mapped, hand: lesson.tonal.hands[0], seed: seed >>> 0, index: Math.min(index, lesson.steps.length - 1), complete: false, log: []});
}
function enterStep(state) {
  const step = state.lesson.steps[state.index];
  const base = {...state, step: step.id, kind: step.kind, played: 0, judged: null, attempts: 0, misses: 0, stepDone: false};
  if (step.kind === 'listen') return {...base, demo: demonstration(step.play, state.mapped, step.hand || state.hand, state.lesson.tempo), heard: false};
  if (step.kind === 'imitate') {
    const target = resolveTarget(step.target, state.mapped, state.hand);
    return {...base, target, pos: 0, reps: 0, hint: 0, firstTries: 0, missedThisRep: false};
  }
  if (step.kind === 'by-ear') {
    const {order, seed} = dealRound(step.pool, step.count, state.seed);
    return {...base, seed, order, question: 0, target: resolveTarget(step.pool[order[0]], state.mapped, state.hand), pos: 0, asked: false,
      tries: 0, firstTries: 0, revealed: false, results: []};
  }
  const allowed = new Set(step.allow.degrees);
  return {...base, allowed: [...state.mapped.actions].filter(([, a]) => a.type === 'note' && allowed.has(a.degree) && !a.altered && (!state.hand || a.hand === state.hand)).map(([id]) => id)};
}
export const currentStep = state => state.lesson.steps[state.index];
export const unreachable = state => state.target?.unreachable?.length ? state.target.unreachable : state.demo?.unreachable || [];

// The keys expected now at the current hint level: {switches, hint, next}. A sequence shows its next note; a chord
// all its notes. `next` are the switches of the next note whatever the level, for naming its finger and hand in words
// (the 'hand' level shows only that).
export function expected(state) {
  if (!['imitate', 'by-ear'].includes(state.kind) || state.stepDone) return {switches: [], hint: null, next: []};
  const part = state.target.parts[state.target.kind === 'sequence' ? state.pos : 0].filter(r => !r.unreachable);
  const level = state.kind === 'by-ear' ? (state.revealed ? 0 : 3) : state.hint;
  const all = part.map(r => r.switches[0]);
  const switches = level === 0 ? all : level === 1 && state.pos === 0 ? all.slice(0, 1) : [];
  return {switches, hint: HINTS[level], next: all};
}

// One event in, the next state and the effects out. Events:
//   {type: 'continue'}                          go on to the next step (allowed once the step is done; listen and explore always)
//   {type: 'demo-played'}                       a demonstration finished sounding (a listen step counts as heard)
//   {type: 'ask'}                               a by-ear question was played
//   {type: 'reveal'}                            show the answer of a by-ear question (it no longer counts as a first try)
//   {type: 'press', key, held}                  a played note (MIDI key) and every note held now (MIDI keys)
//   {type: 'skip'}                              leave a step that cannot be played (an unreachable target)
// Effects: {type: 'feedback', tone: 'good'|'miss'|'info', text}, {type: 'step-done', result}, {type: 'complete'}.
export function step(state, event) {
  const effects = [];
  const say = (tone, text) => effects.push({type: 'feedback', tone, text});
  const s = currentStep(state);
  if (state.complete) return {state, effects};
  if (event.type === 'continue' || event.type === 'skip') {
    const blocked = event.type === 'continue' && !state.stepDone && !['listen', 'explore'].includes(state.kind);
    if (blocked || (event.type === 'skip' && !unreachable(state).length)) return {state, effects};
    if (!state.stepDone) effects.push({type: 'step-done', result: stepResult(state, event.type === 'skip')});
    if (state.index + 1 >= state.lesson.steps.length) { effects.push({type: 'complete'}); return {state: {...state, stepDone: true, complete: true}, effects}; }
    return {state: enterStep({...state, index: state.index + 1, seed: state.seed}), effects};
  }
  if (event.type === 'demo-played' && state.kind === 'listen') {
    return {state: {...state, heard: true}, effects};
  }
  if (event.type === 'ask' && state.kind === 'by-ear' && !state.stepDone) return {state: {...state, asked: true}, effects};
  if (event.type === 'reveal' && state.kind === 'by-ear' && !state.stepDone) {
    say('info', 'Here it is: the outlined key. Play it to go on; this question does not count as found by ear.');
    return {state: {...state, revealed: true}, effects};
  }
  if (event.type !== 'press') return {state, effects};
  const next = {...state, played: state.played + 1};
  if (!['imitate', 'by-ear'].includes(state.kind) || state.stepDone || state.target.unreachable.length) return {state: next, effects};
  if (state.kind === 'by-ear' && !state.asked) return {state: next, effects};
  // Judge the press: a sequence wants its next note; a chord wants only its notes, complete when all are held.
  const want = state.target.keys[state.target.kind === 'sequence' ? state.pos : 0];
  const held = new Set([...(event.held || []), event.key]);
  if (!want.includes(event.key)) {
    next.judged = 'miss';
    next.attempts++; next.misses++;
    if (state.kind === 'imitate') {
      next.missedThisRep = true;
      next.pos = 0;
      if (s.hint === 'fade' && next.hint > 0) next.hint--;          // one layer of hint back after a miss
      say('miss', state.target.kind === 'sequence' && state.pos > 0 ? 'Not that note: start the pattern again from its first note.' : 'Not that note. Listen and try again: the outlined key shows where.');
    } else {
      next.tries++;
      next.pos = 0;
      say('miss', next.tries >= 2 && !state.revealed ? 'Not that one. Play it again to hear it, or show the answer.' : 'Not that one. Listen again and try another key.');
    }
    return {state: next, effects};
  }
  next.judged = 'match';
  const partDone = state.target.kind === 'sequence' || want.every(k => held.has(k));
  if (!partDone) return {state: next, effects};
  const lastPart = state.target.kind === 'notes' || state.pos + 1 >= state.target.parts.length;
  if (!lastPart) { next.pos = state.pos + 1; return {state: next, effects}; }
  // The item is complete.
  next.pos = 0;
  if (state.kind === 'imitate') {
    next.reps = state.reps + 1;
    next.attempts++;
    if (!state.missedThisRep) next.firstTries++;
    next.missedThisRep = false;
    if (s.hint === 'fade' && !state.missedThisRep) next.hint = Math.min(HINTS.length - 1, state.hint + 1);
    if (next.reps >= s.repeat) {
      next.stepDone = true;
      say('good', s.repeat > 1 ? `Yes. ${s.repeat} times in a row: you can go on.` : 'Yes, that is it. You can go on.');
      effects.push({type: 'step-done', result: stepResult(next, false)});
    } else say('good', next.hint > state.hint ? `Yes. Again, now with ${next.hint >= 2 ? 'no key outlined' : 'fewer keys outlined'}.` : 'Yes. Again.');
    return {state: next, effects};
  }
  // By ear: a first try counts only when nothing was lit and nothing was missed.
  const first = next.tries === 0 && !state.revealed;
  next.attempts++;
  if (first) next.firstTries++;
  next.results = [...state.results, {item: state.order[state.question], first}];
  next.question = state.question + 1;
  next.tries = 0; next.revealed = false; next.asked = false;
  if (next.question >= s.count) {
    next.stepDone = true;
    say('good', `Done: ${next.firstTries} of ${s.count} found on the first try by ear.`);
    effects.push({type: 'step-done', result: stepResult(next, false)});
  } else {
    next.target = resolveTarget(s.pool[state.order[next.question]], state.mapped, state.hand);
    say('good', first ? 'Yes, found by ear. Listen to the next one.' : 'Yes. Listen to the next one.');
  }
  return {state: next, effects};
}
function stepResult(state, skipped) {
  return {step: state.step, kind: state.kind, skipped, attempts: state.attempts, misses: state.misses, firstTries: state.firstTries ?? null};
}

// ---- Browser-local progress ------------------------------------------------------------------------------------

// The empty record, or a stored one checked: anything unrecognised starts again from empty (it is only a record of
// practice in this browser).
export function readProgress(value) {
  if (!value || value.format !== PROGRESS_FORMAT || typeof value.lessons !== 'object' || !value.lessons) return {format: PROGRESS_FORMAT, lessons: {}};
  return {format: PROGRESS_FORMAT, lessons: {...value.lessons}};
}
// The record after a finished (or skipped) step, written once per step, never per key press. A new lesson version
// keeps the earlier record but marks it as from that version.
export function recordStep(progress, lesson, index, result, day) {
  const earlier = progress.lessons[lesson.id];
  const current = earlier && earlier.version === lesson.version ? earlier : {version: lesson.version, reached: 0, completed: null, steps: {}, ...(earlier ? {earlier: {version: earlier.version, completed: earlier.completed}} : {})};
  const steps = {...current.steps, [result.step]: {kind: result.kind, skipped: result.skipped, attempts: result.attempts, misses: result.misses,
    firstTries: result.firstTries, day}};
  const reached = Math.max(current.reached, Math.min(index + 1, lesson.steps.length - 1));
  return {...progress, lessons: {...progress.lessons, [lesson.id]: {...current, steps, reached}}};
}
export function recordComplete(progress, lesson, day) {
  const current = progress.lessons[lesson.id] || {version: lesson.version, reached: 0, steps: {}};
  return {...progress, lessons: {...progress.lessons, [lesson.id]: {...current, version: lesson.version, reached: 0, completed: day}}};
}
// Where a lesson continues: the first step not yet finished in this version (0 after completion).
export const resumeIndex = (progress, lesson) => {
  const record = progress.lessons[lesson.id];
  return record && record.version === lesson.version && !record.completed ? record.reached : 0;
};
// A day as YYYY-MM-DD in the learner's own time zone.
export const today = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

// The finger and hand of a switch, in words ("right index finger, home key").
export function placeText(key) {
  if (!key) return '';
  const role = {home: 'home key', reach: 'upper key', lower: 'lower key'}[key.role] || '';
  return `${key.hand ? `${key.hand} ` : ''}${key.finger ? `${key.finger}${key.finger === 'thumb' ? '' : ' finger'}` : ''}${role ? `, ${role}` : ''}`.trim();
}
