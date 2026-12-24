// SPDX-License-Identifier: GPL-3.0-or-later
import {changeShape, controlOf, shapeOf, shapeReached, SHAPE_PICTURES} from './pitch-shape.js';

export const LESSON_FORMAT = 'mia-academy-lesson/1';
export const PROGRESS_FORMAT = 'mia-academy-progress/1';
export const KINDS = Object.freeze(['listen', 'predict', 'move', 'name', 'imitate', 'by-ear', 'choose', 'make']);
export const PRACTISED = Object.freeze(['imitate', 'by-ear', 'choose']);
export const CUES = Object.freeze(['sound', 'name']);
// The hint ladder of an imitate step: all expected keys → only the first key → finger and hand only → nothing.
export const HINTS = Object.freeze(['all', 'first', 'hand', 'none']);
// How an imitate step starts: 'full' keeps every key outlined, 'fade' removes one layer per clean pass, 'recall' starts
// from memory (no hint) and, like fade, brings one layer back after a slip.
export const HINT_MODES = Object.freeze(['full', 'fade', 'recall']);
export const MATCHES = Object.freeze(['pitch', 'chord', 'root-position']);
export const LIMITS = Object.freeze({steps: 40, events: 64, notes: 8, pool: 12, options: 6, sequence: 16, repeat: 12, count: 24, beats: 64, text: 400, controls: 3, terms: 5, names: 4});
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

// ---- Validation ------------------------------------------------------------------------------------------------

function fail(where, text) { throw new TypeError(`${where}: ${text}`); }
function noteSpec(value, where) {
  if (Number.isInteger(value)) value = {degree: value};
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(where, 'a note is a degree or {degree, altered, hand}');
  const degree = value.degree, altered = value.altered ?? 0, hand = value.hand;
  if (!Number.isInteger(degree) || degree < 1 || degree > 8) fail(where, 'a degree is an integer from 1 to 8');
  if (![0, -1].includes(altered)) fail(where, 'altered is 0 or -1 (the lower key)');
  if (hand != null && !['left', 'right'].includes(hand)) fail(where, 'hand is left or right');
  return {degree, ...(altered ? {altered} : {}), ...(hand ? {hand} : {})};
}
// A demonstration event: notes sounding together from `at` for `beats` quarter-note beats, optionally at a velocity.
function playEvent(e, where) {
  if (!(e?.at >= 0 && e.at <= LIMITS.beats && e.beats > 0 && e.beats <= 16)) fail(where, 'at and beats are quarter-note beats');
  if (e.velocity != null && !(Number.isInteger(e.velocity) && e.velocity >= 1 && e.velocity <= 127)) fail(where, 'velocity is 1–127');
  return {notes: notesOf(e.notes, where), at: e.at, beats: e.beats, ...(e.velocity != null ? {velocity: e.velocity} : {})};
}
function playEvents(value, where) {
  if (!Array.isArray(value) || !value.length || value.length > LIMITS.events) fail(where, `a demonstration has 1 to ${LIMITS.events} events`);
  return value.map((e, i) => playEvent(e, `${where} event ${i + 1}`));
}
// Every hand a step names (on a note, a target or the step) must be one of the lesson's hands.
function handsNamed(value, found = new Set()) {
  if (Array.isArray(value)) value.forEach(v => handsNamed(v, found));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) { if (k === 'hand' && typeof v === 'string') found.add(v); else handsNamed(v, found); }
  return found;
}
function notesOf(value, where) {
  if (!Array.isArray(value) || !value.length || value.length > LIMITS.notes) fail(where, `between 1 and ${LIMITS.notes} notes`);
  return value.map((n, i) => noteSpec(n, `${where}[${i}]`));
}
// A target: {notes: [...]} sounds together (one note, or a chord), or {sequence: [...]} one after another, where each
// element is a note or a chord ({notes: [...]}). `match` names the rule for what counts as right (MATCHES).
function target(value, where) {
  if (!value || typeof value !== 'object') fail(where, 'a target is {notes} or {sequence}');
  const hand = value.hand;
  if (hand != null && !['left', 'right'].includes(hand)) fail(where, 'hand is left or right');
  if ('sequence' in value === 'notes' in value) fail(where, 'a target has either notes or a sequence');
  const match = value.match ?? 'pitch';
  if (!MATCHES.includes(match)) fail(where, `match is one of ${MATCHES.join(', ')}`);
  const extra = {...(hand ? {hand} : {}), ...(match !== 'pitch' ? {match} : {})};
  if (value.sequence) {
    if (!Array.isArray(value.sequence) || !value.sequence.length || value.sequence.length > LIMITS.sequence) fail(where, `a sequence has 1 to ${LIMITS.sequence} notes or chords`);
    return {sequence: value.sequence.map((n, i) => (n && typeof n === 'object' && 'notes' in n
      ? {notes: notesOf(n.notes, `${where}.sequence[${i}].notes`)} : noteSpec(n, `${where}.sequence[${i}]`))), ...extra};
  }
  return {notes: notesOf(value.notes, `${where}.notes`), ...extra};
}
function pictureOf(value, hands, where) {
  const kinds = value?.kinds ?? ['ladder'], from = value?.from ?? 'right';
  if (!Array.isArray(kinds) || !kinds.length || new Set(kinds).size !== kinds.length || kinds.some(k => !SHAPE_PICTURES.includes(k))) fail(where, `a picture is drawn as ${SHAPE_PICTURES.join(' and/or ')}`);
  if (!hands.includes(from)) fail(where, 'a picture starts at the home of one of the lesson\'s hands');
  try { return {shape: shapeOf(value?.shape), kinds: [...kinds], from}; } catch (error) { return fail(where, error.message); }
}
function optionsOf(value, where) {
  if (!Array.isArray(value) || value.length < 2 || value.length > LIMITS.options) fail(where, `between 2 and ${LIMITS.options} options`);
  const ids = new Set();
  return value.map((o, i) => {
    if (!ID.test(o?.id || '') || ids.has(o.id)) fail(`${where} option ${i + 1}`, 'each option has its own id');
    if (typeof o.label !== 'string' || !o.label.trim() || o.label.length > 40) fail(`${where} option ${i + 1}`, 'a label is 1 to 40 characters');
    ids.add(o.id);
    return {id: o.id, label: o.label.trim()};
  });
}
function moveOf(step, {shape}, where) {
  const {controls, goal = null} = step;
  if (!Array.isArray(controls) || !controls.length || controls.length > LIMITS.controls || new Set(controls).size !== controls.length) fail(where, `a move step has 1 to ${LIMITS.controls} controls`);
  for (const key of controls) if (!controlOf(shape, key)) fail(where, `a ${shape.kind} has no control "${key}"`);
  if (!goal) return {controls: [...controls], goal};
  for (const [key, value] of Object.entries(goal)) if (!controls.includes(key) || !controlOf(shape, key).values.includes(value)) fail(where, 'the goal is a value of one of its controls');
  if (shapeReached(goal, shape)) fail(where, 'the goal is already reached at the start');
  return {controls: [...controls], goal: {...goal}};
}
// A step's own key: {root, scale, lowerRow}, each optional; registers stay the lesson's.
function stepTonal(value, where) {
  const out = {};
  if (value.root != null) { if (!Number.isInteger(value.root) || value.root < 0 || value.root > 11) fail(where, 'tonal.root is a pitch class 0–11'); out.root = value.root; }
  if (value.scale != null) { if (typeof value.scale !== 'string' || !value.scale) fail(where, 'tonal.scale names a scale'); out.scale = value.scale; }
  if (value.lowerRow != null) { if (!['off', 'flat'].includes(value.lowerRow)) fail(where, 'tonal.lowerRow is off or flat'); out.lowerRow = value.lowerRow; }
  if (!Object.keys(out).length || Object.keys(value).some(k => !['root', 'scale', 'lowerRow'].includes(k))) fail(where, 'a step\'s tonal names root, scale and/or lowerRow');
  return out;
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
    if (step.tonal != null) out.tonal = stepTonal(step.tonal, where);
    if (step.picture != null) {
      if (PRACTISED.includes(step.kind) || step.kind === 'make') fail(where, 'only a listen, predict, move or name step shows a picture');
      out.picture = pictureOf(step.picture, hands, where);
    }
    if (step.kind === 'listen') {
      out.play = playEvents(step.play, where);
      if (step.hand) out.hand = target({notes: [1], hand: step.hand}, where).hand;
    } else if (step.kind === 'predict') {
      out.options = optionsOf(step.options, where);
      if (!out.options.some(o => o.id === step.answer)) fail(where, 'the answer is one of the options');
      Object.assign(out, {answer: step.answer, reveal: text(texts, step.reveal, where), play: playEvents(step.play, where)});
    } else if (step.kind === 'move') {
      if (!out.picture) fail(where, 'a move step has a picture');
      Object.assign(out, moveOf(step, out.picture, where));
    } else if (step.kind === 'name') {
      if (!Array.isArray(step.terms) || !step.terms.length || step.terms.length > LIMITS.terms || step.terms.some(t => typeof t?.term !== 'string' || !t.term)) fail(where, `a name step has 1 to ${LIMITS.terms} terms`);
      out.terms = step.terms.map(t => ({term: t.term, text: text(texts, t.text, where)}));
    } else if (step.kind === 'imitate') {
      out.target = target(step.target, where);
      out.hint = step.hint ?? 'full';
      if (!HINT_MODES.includes(out.hint)) fail(where, `hint is one of ${HINT_MODES.join(', ')}`);
      out.repeat = step.repeat ?? 1;
      if (!Number.isInteger(out.repeat) || out.repeat < 1 || out.repeat > LIMITS.repeat) fail(where, `repeat is 1 to ${LIMITS.repeat}`);
    } else if (step.kind === 'by-ear') {
      if (!Array.isArray(step.pool) || step.pool.length < 2 || step.pool.length > LIMITS.pool) fail(where, `a pool has 2 to ${LIMITS.pool} items`);
      out.pool = step.pool.map((t, i) => target(t, `${where} pool ${i + 1}`));
      out.count = step.count ?? out.pool.length;
      if (!Number.isInteger(out.count) || out.count < 1 || out.count > LIMITS.count) fail(where, `count is 1 to ${LIMITS.count}`);
      out.cue = step.cue ?? 'sound';
      if (!CUES.includes(out.cue)) fail(where, `cue is ${CUES.join(' or ')}`);
      if (step.context) {
        if (out.cue === 'name') fail(where, 'a context is heard, so it belongs to a cue by sound');
        out.context = notesOf(step.context, `${where} context`);
      }
    } else if (step.kind === 'choose') {
      out.options = optionsOf(step.options, where);
      const ids = new Set(out.options.map(o => o.id));
      if (!Array.isArray(step.pool) || step.pool.length < 2 || step.pool.length > LIMITS.pool) fail(where, `a pool has 2 to ${LIMITS.pool} items`);
      out.pool = step.pool.map((item, i) => {
        if (!ids.has(item?.answer)) fail(`${where} pool ${i + 1}`, 'the answer is one of the options');
        return {play: playEvents(item.play, `${where} pool ${i + 1}`), answer: item.answer};
      });
      const answered = new Set(out.pool.map(item => item.answer));
      if (answered.size < 2) fail(where, 'the pool needs at least two different answers');
      out.count = step.count ?? out.pool.length;
      if (!Number.isInteger(out.count) || out.count < 1 || out.count > LIMITS.count) fail(where, `count is 1 to ${LIMITS.count}`);
    } else {
      const degrees = step.allow?.degrees ?? [1, 2, 3, 4, 5, 6, 7, 8];
      if (!Array.isArray(degrees) || degrees.some(d => !Number.isInteger(d) || d < 1 || d > 8)) fail(where, 'allow.degrees are 1–8');
      out.allow = {degrees: [...new Set(degrees)].sort((a, b) => a - b)};
      if (step.allow?.lower) out.allow.lower = true;
      if (step.allow?.hands != null) {
        if (!Array.isArray(step.allow.hands) || !step.allow.hands.length || step.allow.hands.some(h => !hands.includes(h))) fail(where, 'allow.hands are among the lesson\'s hands');
        out.allow.hands = [...new Set(step.allow.hands)];
      }
      out.names = step.names ?? [];
      if (!Array.isArray(out.names) || out.names.length > LIMITS.names || out.names.some(n => typeof n !== 'string' || !n.trim() || n.length > 40)) fail(where, `names are up to ${LIMITS.names} short names`);
    }
    for (const hand of handsNamed(out)) if (!hands.includes(hand)) fail(where, `the ${hand} hand is not one of the lesson's hands (${hands.join(', ')})`);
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
// The settings of one step: the lesson's, with the step's own key (root, scale, lower row) where it names one.
export const stepSettings = (lesson, index, base = {}) => ({...lessonSettings(lesson, base), ...(lesson.steps[index]?.tonal || {})});
const sameSettings = (a, b) => Boolean(a && b) && ['mapping', 'root', 'scale', 'left', 'right', 'lowerRow'].every(k => a[k] === b[k]);

// ---- Targets through the mapping -------------------------------------------------------------------------------

const degreeText = spec => `${spec.altered ? '♭' : ''}${spec.degree}`;
// One musical note resolved through a mapping ({actions: Map id → action}): {spec, key, switches, same, hand} or
// {spec, unreachable: reason}. Only note actions of the note's own hand (or else the given hand) with that degree (and
// alteration) count. `same` lists every other switch, of either hand, that sounds the same pitch: with the default
// registers the left pinky's upper key and the right index home key are both C4, and either is a right answer, because
// played notes are judged by pitch.
export function resolveNote(spec, mapped, hand) {
  if (Number.isInteger(spec)) spec = {degree: spec};
  hand = spec.hand || hand;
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
  const same = [...mapped.actions].filter(([id, a]) => a.type === 'note' && a.key === key && !switches.includes(id)).map(([id]) => id);
  return {spec, hand, key, switches, same};
}
// A target resolved: {kind: 'notes'|'sequence', parts: [[resolved...]...], keys: [[midi...]...], unreachable: [reasons]}.
// A notes target is one part (all together); a sequence is one part per note.
// A sequence has one part per element: a note, or a chord whose notes are held together. `match` is the target's rule
// (MATCHES); `roots` are the pitch classes of each part's first note (the chord's root, for root-position).
export function resolveTarget(value, mapped, hand) {
  const handOf = value.hand || hand;
  const parts = value.sequence ? value.sequence.map(n => (n.notes ? n.notes.map(x => resolveNote(x, mapped, handOf)) : [resolveNote(n, mapped, handOf)]))
    : [value.notes.map(n => resolveNote(n, mapped, handOf))];
  const unreachable = [...new Set(parts.flat().filter(r => r.unreachable).map(r => r.unreachable))];
  return {kind: value.sequence ? 'sequence' : 'notes', hand: handOf, parts, unreachable, match: value.match || 'pitch',
    keys: parts.map(part => [...new Set(part.filter(r => !r.unreachable).map(r => r.key))].sort((a, b) => a - b)),
    roots: parts.map(part => (part[0]?.unreachable ? null : pc(part[0].key)))};
}
const pc = key => ((key % 12) + 12) % 12;
// Whether a played key belongs to a part under the target's rule.
export function accepts(target, pos, key) {
  const want = target.keys[pos] || [];
  return target.match === 'pitch' ? want.includes(key) : want.some(k => pc(k) === pc(key));
}
// Whether the held keys complete a part: every note (pitch) or every pitch class (chord) is held; for root-position the
// lowest held key of the chord is its root. Returns true, false, or 'bass' (complete except for the lowest note).
export function completes(target, pos, held) {
  const want = target.keys[pos] || [];
  if (target.match === 'pitch') return want.every(k => held.includes(k));
  const classes = new Set(held.map(pc));
  if (!want.every(k => classes.has(pc(k)))) return false;
  if (target.match !== 'root-position') return true;
  const inChord = held.filter(k => want.some(w => pc(w) === pc(k)));
  return pc(Math.min(...inChord)) === target.roots[pos] ? true : 'bass';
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
    return {at: e.at * beat, end: (e.at + e.beats) * beat, keys: playable.map(n => n.key), switches: playable.map(n => n.switches[0]),
      ...(e.velocity ? {velocity: e.velocity} : {})};
  });
  return {schedule, length: Math.max(...schedule.map(e => e.end)), unreachable: [...unreachable]};
}
// The demonstration of a target (an imitate or by-ear item): a chord sounds together, a sequence one note per beat.
export function targetDemonstration(value) {
  const own = n => (value.hand && !n.hand ? {...(Number.isInteger(n) ? {degree: n} : n), hand: value.hand} : n);
  if (value.sequence) {
    // A note lasts one beat, a chord two.
    let at = 0;
    return value.sequence.map(n => { const beats = n.notes ? 2 : 1, event = {notes: n.notes ? n.notes.map(own) : [own(n)], at, beats}; at += beats; return event; });
  }
  return [{notes: value.notes.map(own), at: 0, beats: 2}];
}
// What a question of a by-ear or choose step plays (demonstration events): a choose item its own events; a by-ear
// item its target, after the step's context (heard together for one beat, then a short rest) when it has one.
export function questionEvents(step, item) {
  if (step.kind === 'choose') return item.play;
  const events = targetDemonstration(item);
  if (!step.context) return events;
  const offset = 1.5;
  return [{notes: step.context, at: 0, beats: 1}, ...events.map(e => ({...e, at: e.at + offset}))];
}

// ---- The lesson runner (one reducer) ---------------------------------------------------------------------------

// A small deterministic generator, so a by-ear round is reproducible from its seed.
function lcg(seed) { const s = (Math.imul(seed >>> 0, 1664525) + 1013904223) >>> 0; return [s, s / 2 ** 32]; }
// A by-ear round deals every pool item once, then fills up to count, never asking the same item twice in a row.
export function dealRound(pool, count, seed) {
  const order = [];
  let s = seed >>> 0, r;
  while (order.length < count) {
    const deck = pool.map((_, i) => i);
    for (let i = deck.length - 1; i > 0; i--) { [s, r] = lcg(s); const j = Math.floor(r * (i + 1)); [deck[i], deck[j]] = [deck[j], deck[i]]; }
    if (order.length && deck[0] === order.at(-1) && deck.length > 1) [deck[0], deck[1]] = [deck[1], deck[0]];
    order.push(...deck);
  }
  return {order: order.slice(0, count), seed: s};
}

// The runner's state for a lesson, resolved against one mapping. `seed` makes by-ear rounds reproducible. `mapFor`
// (settings → mapping, supplied by the caller so this model stays free of imports) maps a step that plays in its own
// key; without it every step uses `mapped`. state.settings are the settings the current step plays in.
export function startLesson(lesson, mapped, {seed = 1, index = 0, mapFor = null} = {}) {
  return enterStep({lesson, mapped, mapFor, settings: mapFor ? null : lessonSettings(lesson), hand: lesson.tonal.hands[0], seed: seed >>> 0,
    index: Math.min(index, lesson.steps.length - 1), complete: false, log: []});
}
// The same lesson at the same step against another mapping (a changed layout, binding, scale collection or register):
// the step starts again, resolved through the new mapping, so nothing is judged against keys that moved. `mapped` is
// the mapping of the current step's settings; a new `mapFor` replaces the old one (a changed layout or collection).
export function remapLesson(state, mapped, {mapFor} = {}) {
  const next = {...state, mapped, ...(mapFor ? {mapFor} : {})};
  return state.complete ? next : enterStep(next);
}
// What a by-ear or choose step can play: every item of its pool must resolve, or the whole step is unreachable (an
// item is never dropped or replaced in silence).
function poolBlocked(step, mapped, hand) {
  const reasons = new Set();
  for (const item of step.pool) {
    if (step.kind === 'choose') for (const r of demonstration(item.play, mapped, hand, 60).unreachable) reasons.add(r);
    else for (const r of resolveTarget(item, mapped, hand).unreachable) reasons.add(r);
  }
  if (step.context) for (const n of step.context) { const r = resolveNote(n, mapped, hand); if (r.unreachable) reasons.add(r.unreachable); }
  return [...reasons];
}
function enterStep(state) {
  const step = state.lesson.steps[state.index];
  // A step in another key is mapped through its own settings (once per change of key, not per step).
  const settings = stepSettings(state.lesson, state.index);
  if (state.mapFor && !sameSettings(settings, state.settings)) state = {...state, settings, mapped: state.mapFor(settings)};
  else state = {...state, settings};
  const base = {...state, step: step.id, kind: step.kind, played: 0, judged: null, attempts: 0, misses: 0, replays: 0, stepDone: false};
  if (step.kind === 'predict') return {...base, demo: demonstration(step.play, state.mapped, state.hand, state.lesson.tempo), chosen: null, right: null};
  if (step.kind === 'move') return {...base, shape: step.picture.shape, touched: [], reached: !step.goal};
  if (step.kind === 'name') return {...base, stepDone: true};
  if (step.kind === 'listen') return {...base, demo: demonstration(step.play, state.mapped, step.hand || state.hand, state.lesson.tempo), heard: false};
  if (step.kind === 'imitate') {
    const target = resolveTarget(step.target, state.mapped, state.hand);
    // `first` records the first pass only: true when it was played cleanly from memory (no key outlined, nothing
    // missed), false after a slip or with hints showing, null until the first pass ends. Adaptive practice (issue 111)
    // counts only this as independent recall; every later pass has had a chance to learn from the first.
    return {...base, target, pos: 0, reps: 0, hint: step.hint === 'recall' ? HINTS.length - 1 : 0, firstTries: 0, unaided: 0, missedThisRep: false, first: null};
  }
  if (step.kind === 'by-ear' || step.kind === 'choose') {
    const {order, seed} = dealRound(step.pool, step.count, state.seed);
    const question = {...base, seed, order, question: 0, pos: 0, asked: step.kind === 'by-ear' && step.cue === 'name', tries: 0, firstTries: 0,
      revealed: false, results: [], blocked: poolBlocked(step, state.mapped, state.hand)};
    return step.kind === 'choose' ? {...question, answer: step.pool[order[0]].answer, chosen: null}
      : {...question, target: resolveTarget(step.pool[order[0]], state.mapped, state.hand)};
  }
  const allowed = new Set(step.allow.degrees), hands = new Set(step.allow.hands || state.lesson.tonal.hands);
  return {...base, kept: [], allowed: [...state.mapped.actions].filter(([, a]) => a.type === 'note' && allowed.has(a.degree) && (!a.altered || step.allow.lower) && hands.has(a.hand)).map(([id]) => id)};
}
export const currentStep = state => state.lesson.steps[state.index];
export const unreachable = state => state.blocked?.length ? state.blocked : state.target?.unreachable?.length ? state.target.unreachable : state.demo?.unreachable || [];
// The events the current question plays (a by-ear or choose step), or null.
export function question(state) {
  if (!['by-ear', 'choose'].includes(state.kind) || state.stepDone) return null;
  const s = currentStep(state);
  return questionEvents(s, s.pool[state.order[state.question]]);
}
// Whether replaying an imitation lights its keys: only while the hint still shows keys. From the finger-name level on a
// replay is heard, not shown, so hearing the pattern again never turns an unaided try into a guided one.
export const replayShows = state => state.kind === 'imitate' && state.hint < 2;

// The keys expected now at the current hint level: {switches, hint, next}. A sequence shows its next note; a chord
// all its notes. `next` are the switches of the next note whatever the level, for naming its finger and hand in words
// (the 'hand' level shows only that).
export function expected(state) {
  if (!['imitate', 'by-ear'].includes(state.kind) || state.stepDone || unreachable(state).length) return {switches: [], hint: null, next: []};
  const part = state.target.parts[state.target.kind === 'sequence' ? state.pos : 0].filter(r => !r.unreachable);
  const level = state.kind === 'by-ear' ? (state.revealed ? 0 : 3) : state.hint;
  const all = part.map(r => r.switches[0]);
  const switches = level === 0 ? all : level === 1 && state.pos === 0 ? all.slice(0, 1) : [];
  return {switches, hint: HINTS[level], next: all};
}

export const pictureSeen = state => {
  const {picture} = currentStep(state);
  if (!picture || (state.kind === 'predict' && state.chosen === null)) return null;
  return state.kind === 'move' ? {...picture, shape: state.shape} : picture;
};
export const continues = state => state.stepDone || ['listen', 'make'].includes(state.kind);
function answerPrediction(state, s, {answer}, effects, say) {
  if (state.chosen !== null || !s.options.some(o => o.id === answer)) return {state, effects};
  const right = answer === s.answer;
  say(right ? 'good' : 'info', right ? 'Yes. Listen and watch.' : 'Not quite. Listen and watch what happens.');
  return {state: {...state, chosen: answer, right, attempts: 1, misses: right ? 0 : 1, firstTries: right ? 1 : 0, stepDone: true}, effects};
}
function moveShape(state, s, {key, value}, effects, say) {
  if (!s.controls.includes(key)) return {state, effects};
  const shape = changeShape(state.shape, key, value);
  if (shape === state.shape) return {state, effects};
  const touched = state.touched.includes(key) ? state.touched : [...state.touched, key];
  const reached = state.reached || shapeReached(s.goal, shape), stepDone = reached && touched.length === s.controls.length;
  const untried = s.controls.filter(control => !touched.includes(control)).map(control => controlOf(shape, control).label);
  if (stepDone && !state.stepDone) say('good', 'That is it. Try more, or go on when you are ready.');
  else if (reached && !stepDone) say('info', `Now try ${untried.join(' and ')} too.`);
  return {state: {...state, shape, touched, reached, stepDone}, effects};
}
function keepPhrase(state, s, {name, phrase}, effects, say) {
  const label = String(name || nextName(state)).trim().slice(0, 40);
  effects.push({type: 'keep', entry: {name: label, phrase, lesson: {id: state.lesson.id, title: state.lesson.title}, step: state.step}});
  say('good', `Kept as ${label}. You will find it in the Lab, under From lessons.`);
  return {state: {...state, kept: [...state.kept, label]}, effects};
}
export const nextName = state => { const {names} = currentStep(state); return names[state.kept.length] || names.at(-1) || 'My phrase'; };

export function step(state, event) {
  const effects = [];
  const say = (tone, text) => effects.push({type: 'feedback', tone, text});
  const s = currentStep(state);
  if (state.complete) return {state, effects};
  if (event.type === 'continue' || event.type === 'skip') {
    if (event.type === 'continue' ? !continues(state) : state.stepDone) return {state, effects};
    if (!state.stepDone || !PRACTISED.includes(state.kind)) effects.push({type: 'step-done', result: stepResult(state, event.type === 'skip')});
    if (state.index + 1 >= state.lesson.steps.length) { effects.push({type: 'complete'}); return {state: {...state, stepDone: true, complete: true}, effects}; }
    return {state: enterStep({...state, index: state.index + 1, seed: state.seed}), effects};
  }
  if (event.type === 'again') {
    if (!PRACTISED.includes(state.kind) || unreachable(state).length) return {state, effects};
    const [seed] = lcg(state.seed + 1);
    say('info', state.kind === 'imitate' ? (s.hint === 'recall' ? 'Again from the start, from memory.' : 'Again from the start, with every hint back.') : 'A new round: listen to the first one.');
    return {state: enterStep({...state, seed}), effects};
  }
  if (event.type === 'demo-played' && state.kind === 'listen') {
    return {state: {...state, heard: true}, effects};
  }
  if (event.type === 'replay' && state.kind === 'imitate' && !state.stepDone) return {state: {...state, replays: state.replays + 1}, effects};
  if (event.type === 'ask' && ['by-ear', 'choose'].includes(state.kind) && !state.stepDone && !unreachable(state).length) {
    return {state: {...state, asked: true, replays: state.replays + (state.asked ? 1 : 0)}, effects};
  }
  if (event.type === 'reveal' && ['by-ear', 'choose'].includes(state.kind) && !state.stepDone && state.asked) {
    if (state.kind === 'choose') say('info', `It was: ${s.options.find(o => o.id === state.answer).label}. Choose it to go on; this question does not count as recognised.`);
    else say('info', 'Here it is: the outlined key. Play it to go on; this question does not count as found by ear.');
    return {state: {...state, revealed: true}, effects};
  }
  if (event.type === 'set' && state.kind === 'move') return moveShape(state, s, event, effects, say);
  if (event.type === 'keep' && state.kind === 'make') return keepPhrase(state, s, event, effects, say);
  if (event.type === 'answer' && state.kind === 'predict') return answerPrediction(state, s, event, effects, say);
  if (event.type === 'answer') {
    if (state.kind !== 'choose' || state.stepDone || !state.asked || unreachable(state).length) return {state, effects};
    const next = {...state, chosen: event.answer};
    if (event.answer !== state.answer) {
      next.judged = 'miss';
      next.attempts++; next.misses++; next.tries++;
      say('miss', next.tries >= 2 && !state.revealed ? 'Not that one. Play it again to hear it, or show the answer.' : 'Not that one. Listen again and choose again.');
      return {state: next, effects};
    }
    next.judged = 'match';
    return answered(state, next, s, effects, say);
  }
  if (event.type !== 'press') return {state, effects};
  const next = {...state, played: state.played + 1};
  if (!['imitate', 'by-ear'].includes(state.kind) || state.stepDone || unreachable(state).length) return {state: next, effects};
  if (state.kind === 'by-ear' && !state.asked) return {state: next, effects};
  // Judge the press: a sequence wants its next note or chord; a chord wants only its notes (under the target's match
  // rule), complete when all are held.
  const at = state.target.kind === 'sequence' ? state.pos : 0;
  const want = state.target.keys[at];
  const held = [...new Set([...(event.held || []), event.key])];
  if (!accepts(state.target, at, event.key)) {
    next.judged = 'miss';
    next.attempts++; next.misses++;
    if (state.kind === 'imitate') {
      if (state.reps === 0) next.first = false;
      next.missedThisRep = true;
      next.pos = 0;
      if (s.hint !== 'full' && next.hint > 0) next.hint--;          // one layer of hint back after a miss
      say('miss', state.target.kind === 'sequence' && state.pos > 0 ? 'Not that note: start the pattern again from its first note.' : 'Not that note. Listen and try again: the outlined key shows where.');
    } else {
      next.tries++;
      next.pos = 0;
      say('miss', next.tries >= 2 && !state.revealed ? 'Not that one. Play it again to hear it, or show the answer.' : 'Not that one. Listen again and try another key.');
    }
    return {state: next, effects};
  }
  next.judged = 'match';
  // Two keys, one note: a key that sounds the expected pitch is a right answer, and the learner is told why. Under a
  // chord rule a note in another octave or hand is right too.
  const part = state.target.parts[at];
  const chordRule = state.target.match !== 'pitch';
  const elsewhere = chordRule ? !want.includes(event.key) : event.switch && !part.some(r => r.switches?.includes(event.switch));
  const partDone = completes(state.target, at, held);
  if (partDone === 'bass') {
    say('info', 'All the notes are there, but another one is lowest: in this exercise the chord\'s root goes at the bottom.');
    return {state: next, effects};
  }
  if (!partDone) return {state: next, effects};
  const lastPart = state.target.kind === 'notes' || state.pos + 1 >= state.target.parts.length;
  if (!lastPart) {
    next.pos = state.pos + 1;
    if (elsewhere) say('info', chordRule ? 'Right: that chord counts in any octave or order. Go on.' : 'Right note on another key: that key sounds the same pitch. Go on.');
    return {state: next, effects};
  }
  // The item is complete.
  next.pos = 0;
  if (state.kind === 'imitate') {
    next.reps = state.reps + 1;
    if (state.reps === 0 && state.first === null) next.first = !state.missedThisRep && state.hint === HINTS.length - 1;
    next.attempts++;
    if (!state.missedThisRep) next.firstTries++;
    if (!state.missedThisRep && state.hint === HINTS.length - 1) next.unaided++;
    next.missedThisRep = false;
    if (s.hint !== 'full' && !state.missedThisRep) next.hint = Math.min(HINTS.length - 1, state.hint + 1);
    const same = elsewhere ? (chordRule ? ' (in another octave or order, which counts here)' : ' (on another key that sounds the same note)') : '';
    if (next.reps >= s.repeat) {
      next.stepDone = true;
      say('good', s.repeat > 1 ? `Yes${same}. ${s.repeat} times: you can go on, or practise it again.` : `Yes, that is it${same}. You can go on.`);
      effects.push({type: 'step-done', result: stepResult(next, false)});
    } else say('good', next.hint > state.hint ? `Yes${same}. Again, now with ${next.hint >= 2 ? 'no key outlined' : 'fewer keys outlined'}.` : `Yes${same}. Again.`);
    return {state: next, effects};
  }
  if (elsewhere && !chordRule) say('info', 'Right note on another key: that key sounds the same pitch.');
  return answered(state, next, s, effects, say);
}
// A by-ear or choose question answered: a first try counts only when nothing was lit or revealed and nothing was missed.
function answered(state, next, s, effects, say) {
  const first = next.tries === 0 && !state.revealed;
  const by = state.kind === 'choose' ? 'recognised' : s.cue === 'name' ? 'found by name' : 'found by ear';
  next.attempts++;
  if (first) next.firstTries++;
  next.results = [...state.results, {item: state.order[state.question], first}];
  next.question = state.question + 1;
  next.tries = 0; next.revealed = false; next.asked = state.kind === 'by-ear' && s.cue === 'name';
  if (next.question >= s.count) {
    next.stepDone = true;
    say('good', `Done: ${next.firstTries} of ${s.count} ${by} on the first try.`);
    effects.push({type: 'step-done', result: stepResult(next, false)});
  } else {
    const item = s.pool[state.order[next.question]];
    if (state.kind === 'choose') { next.answer = item.answer; next.chosen = null; } else next.target = resolveTarget(item, state.mapped, state.hand);
    say('good', first ? `Yes, ${by}. ${s.cue === 'name' ? 'Find the next one.' : 'Listen to the next one.'}` : `Yes. ${s.cue === 'name' ? 'Find the next one.' : 'Listen to the next one.'}`);
  }
  return {state: next, effects};
}
function stepResult(state, skipped) {
  return {step: state.step, kind: state.kind, skipped, attempts: state.attempts, misses: state.misses, firstTries: state.firstTries ?? null,
    unaided: state.unaided ?? null, replays: state.replays ?? 0, ...(state.kind === 'imitate' ? {first: state.first === true} : {}),
    ...(state.kind === 'by-ear' || state.kind === 'choose' ? {count: state.results.length} : {}),
    ...(state.kind === 'predict' ? {right: state.right === true} : {}), ...(state.kind === 'make' ? {kept: state.kept.length} : {})};
}

// ---- Browser-local progress ------------------------------------------------------------------------------------

// The empty record, or a stored one checked: anything unrecognised starts again from empty (it is only a record of
// practice in this browser).
export function readProgress(value) {
  if (!value || value.format !== PROGRESS_FORMAT || typeof value.lessons !== 'object' || !value.lessons) return {format: PROGRESS_FORMAT, lessons: {}};
  // `skills` is adaptive practice's record (academy-practice.js readSkills checks it); it is kept as it was stored.
  const skills = value.skills && typeof value.skills === 'object' && !Array.isArray(value.skills) ? {skills: {...value.skills}} : {};
  return {format: PROGRESS_FORMAT, lessons: {...value.lessons}, ...skills};
}
// The record after a finished (or skipped) step, written once per step, never per key press. A new lesson version
// keeps the earlier record but marks it as from that version.
export function recordStep(progress, lesson, index, result, day) {
  const earlier = progress.lessons[lesson.id];
  const current = earlier && earlier.version === lesson.version ? earlier : {version: lesson.version, reached: 0, completed: null, steps: {}, ...(earlier ? {earlier: {version: earlier.version, completed: earlier.completed}} : {})};
  const steps = {...current.steps, [result.step]: {kind: result.kind, skipped: result.skipped, attempts: result.attempts, misses: result.misses,
    firstTries: result.firstTries, ...(result.unaided != null ? {unaided: result.unaided} : {}), ...(result.replays ? {replays: result.replays} : {}), day}};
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
