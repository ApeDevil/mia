// SPDX-License-Identifier: GPL-3.0-or-later
// Qualification of the Academy's musical combinations lessons and the model features they use (issue 110).
//   node .studio/tests/browser/verify-academy-combinations.mjs [--json]
// Scales, intervals, triads, major and minor, the chords on every degree and chord progressions: sound comes before
// every task, every target resolves through the real LYNXtone mapping in several keys (the whole lesson transposed)
// and registers, the note and interval sets are true of the pitches that actually sound (whole and half steps, interval
// sizes, chord qualities, inversions, endings), the major/minor change is one finger, V in root position takes two
// hands, a progression in a second key uses the same shapes, steps in their own key map once per change, the explicit
// chord rules accept equivalent positions and nothing else, simultaneous input completes a chord in any order, recall
// starts without hints, demonstrations stay within the polyphony bound, and unplayable targets block their step.
import {DEFAULT_SETTINGS, FALLBACK_SCALES, mapLayout, chordName} from '../../mia-ui/keyboard-model.js';
import {LYNX_V4} from '../../mia-ui/lynx-v4-layout.js';
import {splitLayout} from './keyboard-fixtures.mjs';
import {LESSONS} from '../../mia-ui/academy-lessons.js';
import {validateLesson, lessonSettings, stepSettings, resolveTarget, demonstration, targetDemonstration, questionEvents, startLesson, remapLesson,
  step, expected, unreachable, accepts, completes, HINTS, LIMITS} from '../../mia-ui/academy-model.js';

const json = process.argv.includes('--json');
const results = [];
const check = (name, ok, detail = '') => results.push({name, ok: Boolean(ok), detail: ok ? '' : String(detail)});
const throws = (fn, pattern) => { try { fn(); return false; } catch (error) { return pattern.test(error.message); } };
const SCALES = [...FALLBACK_SCALES, {id: 'dorian', name: 'Dorian', steps: [0, 2, 3, 5, 7, 9, 10]}];
const run = (state, ...events) => { let effects = []; for (const e of events) { const r = step(state, e); state = r.state; effects = effects.concat(r.effects); } return {state, effects}; };
const pc = k => ((k % 12) + 12) % 12;

const ORIENTATION_END = 'first-intervals';
const COMBINATIONS = ['major-and-minor-scales', 'every-interval', 'building-chords', 'major-and-minor-chords', 'chords-on-every-degree', 'chord-progressions'];
const byId = Object.fromEntries(LESSONS.map(l => [l.id, validateLesson(l)]));
// A mapping factory for a layout and extra settings (registers), as the view supplies it to the runner.
const mapper = (layout = LYNX_V4, extra = {}) => settings => mapLayout(layout, {...DEFAULT_SETTINGS, ...settings, ...extra}, SCALES);
const begin = (lesson, opts = {}, layout = LYNX_V4, extra = {}) => {
  const mapFor = mapper(layout, extra);
  return startLesson(lesson, mapFor(lessonSettings(lesson)), {seed: 3, ...opts, mapFor});
};
const at = (lesson, id) => lesson.steps.findIndex(s => s.id === id);
const stepIn = (lesson, id, layout, extra) => begin(lesson, {index: at(lesson, id)}, layout, extra);
// The whole lesson moved to another key: the lesson's root and every step's own root shift together.
const transpose = (lesson, shift) => validateLesson({...JSON.parse(JSON.stringify(lesson)), tonal: {...lesson.tonal, root: (lesson.tonal.root + shift) % 12},
  steps: lesson.steps.map(s => (s.tonal?.root != null ? {...JSON.parse(JSON.stringify(s)), tonal: {...s.tonal, root: (s.tonal.root + shift) % 12}} : JSON.parse(JSON.stringify(s))))});

// ---- The path ----------------------------------------------------------------------------------------------------
const ids = LESSONS.map(l => l.id);
check('the combinations lessons follow the orientation lessons in order', ids.slice(ids.indexOf(ORIENTATION_END) + 1, ids.indexOf(ORIENTATION_END) + 1 + COMBINATIONS.length).join() === COMBINATIONS.join(), ids);
check('each lesson builds on the one before it', COMBINATIONS.every((id, i) => byId[id].requires.join() === (i ? COMBINATIONS[i - 1] : ORIENTATION_END)));
check('the lessons are plain data that round-trips through JSON', JSON.stringify(JSON.parse(JSON.stringify(LESSONS))) === JSON.stringify(LESSONS));
check('every lesson has its own concept', new Set(LESSONS.map(l => byId[l.id].concept)).size === LESSONS.length);
for (const id of COMBINATIONS) {
  const l = byId[id], kinds = l.steps.map(s => s.kind);
  check(`${id}: sound comes first`, kinds[0] === 'listen');
  check(`${id}: a guess, a control and the words are there`, ['predict', 'move', 'name'].every(k => kinds.includes(k)), kinds);
  check(`${id}: every task follows a demonstration`, kinds.findIndex(k => k !== 'listen') > kinds.indexOf('listen'));
  check(`${id}: guided reproduction comes before finding by ear`, !kinds.includes('by-ear') || kinds.indexOf('imitate') < kinds.indexOf('by-ear'));
  check(`${id}: a phrase of one's own ends the lesson`, kinds.at(-1) === 'make');
  check(`${id}: explanations are short and each is used`, Object.entries(l.texts).every(([k, t]) => t.length <= 260
    && (k === 'complete' || l.steps.some(s => s.explain === k || s.reveal === k || s.terms?.some(term => term.text === k)))), Object.entries(l.texts).filter(([, t]) => t.length > 260).map(([k]) => k));
  check(`${id}: fading hints reach the unaided level`, l.steps.filter(s => s.kind === 'imitate' && s.hint === 'fade').every(s => s.repeat >= HINTS.length - 1));
  check(`${id}: a completion text`, typeof l.texts.complete === 'string');
  // A0 D9: the lower row is on only where a step plays a lowered degree, and never in a minor key.
  const lowered = s => JSON.stringify(s).includes('"altered":-1');
  const flatSteps = l.steps.filter((s, i) => stepSettings(l, i).lowerRow === 'flat');
  check(`${id}: the lower row is on only in a major key and only where a lowered degree is played (A0 D9)`,
    flatSteps.every(s => stepSettings(l, l.steps.indexOf(s)).scale === 'major') && (!flatSteps.length || flatSteps.some(lowered))
    && l.steps.every((s, i) => !lowered(s) || stepSettings(l, i).lowerRow === 'flat'), flatSteps.map(s => s.id));
}
const all = COMBINATIONS.flatMap(id => byId[id].steps.map((s, i) => ({lesson: byId[id], s, i})));
check('the path teaches the minor scale in a step of its own key', all.some(({s}) => s.tonal?.scale === 'natural-minor' && s.kind === 'imitate'));
check('the path transposes: scale and progression played from another home', all.filter(({s}) => s.tonal?.root === 7 && s.kind === 'imitate').length >= 2);
check('the path plays progressions as chord sequences under a chord rule', all.some(({s}) => s.target?.sequence?.every(x => x.notes) && s.target.match === 'chord'));
check('the path asks for unaided recall', all.filter(({s}) => s.hint === 'recall').length >= 2);
check('the path recognises major and minor apart from playing it', all.some(({s}) => s.kind === 'choose' && s.options.some(o => o.id === 'minor')));
check('the path finds chords by ear in any position', all.some(({s}) => s.kind === 'by-ear' && s.pool.every(t => t.match === 'chord')));
check('the path names every interval from the second to the seventh', all.some(({s}) => s.kind === 'choose' && ['second', 'third', 'fourth', 'fifth', 'sixth', 'seventh'].every(o => s.options.some(x => x.id === o))));
check('the path plays V in root position across both hands', all.some(({s}) => s.target?.match === 'root-position' && new Set(s.target.notes.map(n => n.hand)).size === 2));

// ---- Validation of the new forms -----------------------------------------------------------------------------------
const base = JSON.parse(JSON.stringify(LESSONS.find(l => l.id === 'chord-progressions')));
const bad = change => { const copy = JSON.parse(JSON.stringify(base)); change(copy); return () => validateLesson(copy); };
check('a match rule must be known', throws(bad(l => { l.steps.find(s => s.id === 'one-four-five').target.match = 'loose'; }), /match is one of pitch, chord, root-position/));
check('a hint mode must be known', throws(bad(l => { l.steps.find(s => s.id === 'one-four-five').hint = 'some'; }), /hint is one of full, fade, recall/));
check('a step key names a pitch class', throws(bad(l => { l.steps.find(s => s.id === 'in-g').tonal.root = 12; }), /tonal.root is a pitch class/));
check('a step key names only root, scale and lower row', throws(bad(l => { l.steps.find(s => s.id === 'in-g').tonal = {right: 5}; }), /names root, scale and\/or lowerRow/));
check('a step key\'s lower row is off or flat', throws(bad(l => { l.steps.find(s => s.id === 'in-g').tonal = {lowerRow: 'sharp'}; }), /lowerRow is off or flat/));
check(`a chord in a sequence has at most ${LIMITS.notes} notes`, throws(bad(l => { l.steps.find(s => s.id === 'one-four-five').target.sequence[0].notes = [1, 2, 3, 4, 5, 6, 7, 8, 1]; }), /between 1 and 8 notes/));
check('a chord in a sequence has notes 1 to 8', throws(bad(l => { l.steps.find(s => s.id === 'one-four-five').target.sequence[0].notes = [1, 9]; }), /degree is an integer from 1 to 8/));
check('registers outside 0–8 are refused', throws(bad(l => { l.tonal.right = 9; }), /register 0–8/));
const valid = byId['chord-progressions'], inG = at(valid, 'in-g');
check('a pitch rule is the default and is not written out', !('match' in byId['first-intervals'].steps.find(s => s.kind === 'imitate').target) && valid.steps[at(valid, 'one-four-five')].target.match === 'chord');
check('a step key is kept on the validated lesson, and the settings of a step merge it', valid.steps[inG].tonal.root === 7 && stepSettings(valid, inG).root === 7 && stepSettings(valid, 0).root === 0
  && stepSettings(valid, inG).right === valid.tonal.right);

// ---- Every target through the real mapping, in several keys and registers ------------------------------------------
const KEYS = [['C', 0], ['G', 7], ['D', 2], ['B♭', 10], ['A', 9], ['F♯', 6]];
const REGISTERS = [['registers 2 and 5', {left: 2, right: 5}], ['registers 4 and 4', {left: 4, right: 4}], ['registers 0 and 7', {left: 0, right: 7}]];
const walk = (lesson, layout = LYNX_V4, extra = {}) => lesson.steps.flatMap((s, i) => {
  const state = begin(lesson, {index: i}, layout, extra), problems = [];
  if (unreachable(state).length) problems.push(`${lesson.id}/${state.step}: ${unreachable(state)}`);
  if (state.demo) for (const e of state.demo.schedule) if (e.keys.length !== e.switches.length || !e.keys.length) problems.push(`${lesson.id}/${state.step} event`);
  return problems;
});
for (const [name, shift] of KEYS) {
  const problems = COMBINATIONS.flatMap(id => walk(transpose(byId[id], shift)));
  check(`every combinations target is playable on the LYNX v4 in ${name}`, !problems.length, problems.slice(0, 4).join(' | '));
}
for (const [name, extra] of REGISTERS) {
  const problems = COMBINATIONS.flatMap(id => walk(byId[id], LYNX_V4, extra));
  check(`every combinations target is playable with ${name}`, !problems.length, problems.slice(0, 4).join(' | '));
}

// The musical claims are true of the pitches that sound, in every key.
const QUALITY = {major: [0, 4, 7], minor: [0, 3, 7], diminished: [0, 3, 6]};
const quality = keys => {
  const classes = [...new Set(keys.map(pc))];
  for (const root of classes) {
    const set = classes.map(c => pc(c - root)).sort((a, b) => a - b).join();
    const found = Object.entries(QUALITY).find(([, steps]) => steps.join() === set);
    if (found) return {quality: found[0], root};
  }
  return null;
};
const INTERVALS = {second: 2, third: 4, fourth: 5, fifth: 7, sixth: 9, seventh: 11};
for (const [name, shift] of KEYS) {
  const wrong = [];
  for (const id of COMBINATIONS) {
    const lesson = transpose(byId[id], shift);
    lesson.steps.forEach((s, i) => {
      if (s.kind !== 'choose') return;
      const settings = stepSettings(lesson, i), mapped = mapper()(settings), tonic = pc(settings.root);
      for (const item of s.pool) {
        const sched = demonstration(item.play, mapped, 'right', lesson.tempo).schedule, keys = sched.flatMap(e => e.keys);
        const [a, b] = [sched[0].keys[0], sched[1]?.keys[0] ?? sched[0].keys.at(-1)];
        let ok;
        if (s.id === 'step-size') ok = Math.abs(b - a) === (item.answer === 'whole' ? 2 : 1);
        else if (s.id === 'name-it') ok = Math.abs(b - a) === INTERVALS[item.answer];
        else if (s.id === 'third-size') ok = Math.abs(sched[0].keys[1] - sched[0].keys[0]) === (item.answer === 'major-third' ? 4 : 3);
        else if (s.id === 'finished') { const last = quality(sched.at(-1).keys); ok = (last.root === tonic && last.quality === 'major') === (item.answer === 'home'); }
        else if (s.id === 'major-or-minor') { const rel = new Set(keys.map(k => pc(k - tonic))); ok = item.answer === 'major' ? rel.has(4) && !rel.has(3) : rel.has(3) && !rel.has(4); }
        else ok = quality(keys)?.quality === item.answer;
        if (!ok) wrong.push(`${id}/${s.id} ${item.answer} ${keys.join('-')}`);
      }
    });
  }
  check(`every recognition answer is true of what sounds in ${name}`, !wrong.length, wrong.slice(0, 4).join(' | '));
}

// Scales: whole and half steps where the lessons say, the minor scale with the same switches, a scale from a new home.
const scales = byId['major-and-minor-scales'];
const keysOf = (lesson, id, extra) => stepIn(lesson, id, LYNX_V4, extra).target;
for (const [name, shift] of KEYS) {
  const l = transpose(scales, shift);
  const major = resolveTarget({sequence: [1, 2, 3, 4, 5, 6, 7, 8]}, mapper()(stepSettings(l, 0)), 'right').keys.map(k => k[0]);
  const minor = keysOf(l, 'minor-up');
  const steps = k => k.slice(1).map((x, i) => x - k[i]).join('');
  const moved = keysOf(l, 'new-home');
  check(`${name}: the major scale is W W H W W W H and the minor scale W H W W H W W, on the same switches`, steps(major) === '2212221' && steps(minor.keys.map(k => k[0])) === '2122122'
    && minor.parts.map(p => p[0].switches[0]).join() === 'Ri2,Ri1,Rm2,Rm1,Rr2,Rr1,Rp2,Rp1', `${steps(major)} ${steps(minor.keys.map(k => k[0]))}`);
  check(`${name}: the scale from a new home keeps its steps and its switches, a fifth higher`, steps(moved.keys.map(k => k[0])) === '2212221' && pc(moved.keys[0][0] - major[0]) === 7
    && moved.parts.map(p => p[0].switches[0]).join() === minor.parts.map(p => p[0].switches[0]).join());
}

// Chords: every diatonic triad, its quality, its position in one hand, and the one-finger change from major to minor.
const PATTERN = ['major', 'minor', 'minor', 'major', 'major', 'minor', 'diminished'];
const SHAPES = [[1, 3, 5], [2, 4, 6], [3, 5, 7], [4, 6, 8], [5, 7, 2], [6, 8, 3], [7, 2, 4]];
const degreeLesson = byId['chords-on-every-degree'];
for (const [name, shift] of KEYS) {
  const l = transpose(degreeLesson, shift), mapped = mapper()(lessonSettings(l));
  const triads = SHAPES.map(shape => resolveTarget({notes: shape}, mapped, 'right'));
  const scaleClasses = resolveTarget({sequence: [1, 2, 3, 4, 5, 6, 7]}, mapped, 'right').keys.map(k => pc(k[0]));
  const qualities = triads.map(t => quality(t.keys[0]));
  check(`${name}: the triads on 1 to 7 are major, minor, minor, major, major, minor, diminished`, qualities.map(q => q?.quality).join() === PATTERN.join(), qualities.map(q => q?.quality));
  check(`${name}: each triad's root is its degree`, qualities.every((q, i) => q.root === scaleClasses[i]));
  check(`${name}: 1 to 4 are in root position in one hand, 5 to 7 inverted`, triads.every((t, i) => (pc(t.keys[0][0]) === qualities[i].root) === (i < 4)));
  check(`${name}: every triad is three keys of one hand`, triads.every(t => t.parts[0].every(r => /^R/.test(r.switches[0])) && t.keys[0].length === 3));
  const root = resolveTarget(l.steps[at(l, 'five-root-position')].target, mapped, 'right');
  check(`${name}: V in root position takes both hands, with its root lowest`, new Set(root.parts[0].map(r => r.switches[0][0])).size === 2 && pc(root.keys[0][0]) === qualities[4].root
    && quality(root.keys[0]).quality === 'major');
  const mm = transpose(byId['major-and-minor-chords'], shift), flat = mapper()(lessonSettings(mm));
  const [maj, min] = [resolveTarget({notes: [1, 3, 5]}, flat, 'right'), resolveTarget({notes: [1, {degree: 3, altered: -1}, 5]}, flat, 'right')];
  const moved = maj.parts[0].map((r, i) => r.switches[0] !== min.parts[0][i].switches[0]);
  check(`${name}: major becomes minor by one finger, the middle finger's lower key`, moved.filter(Boolean).length === 1 && min.parts[0][1].switches[0] === 'Rm3'
    && quality(maj.keys[0]).quality === 'major' && quality(min.keys[0]).quality === 'minor' && quality(min.keys[0]).root === quality(maj.keys[0]).root);
  // A chord name the Keyboard shows agrees with the lesson's claim.
  check(`${name}: the held-chord name agrees (major, minor and diminished)`, /^[A-G][♯♭]?(\/|$)/.test(chordName(triads[0].keys[0])) && /^[A-G][♯♭]?m(\/|$)/.test(chordName(triads[1].keys[0]))
    && /°/.test(chordName(triads[6].keys[0])), [chordName(triads[0].keys[0]), chordName(triads[1].keys[0]), chordName(triads[6].keys[0])]);
}
// Progressions: the shapes that move least, and the same switches in the second key.
const progLesson = byId['chord-progressions'];
const progC = stepIn(progLesson, 'one-four-five').target, progG = stepIn(progLesson, 'in-g').target;
const roman = t => t.keys.map(k => quality(k)).map(q => `${q.quality}:${q.root}`).join();
check('I IV V I is C, F, G, C in C and G, C, D, G in G', roman(progC) === 'major:0,major:5,major:7,major:0' && roman(progG) === 'major:7,major:0,major:2,major:7', [roman(progC), roman(progG)]);
check('the progression in G uses the same switches as in C', progC.parts.map(p => p.map(r => r.switches[0]).join('+')).join() === progG.parts.map(p => p.map(r => r.switches[0]).join('+')).join());
check('neighbouring chords of a progression keep their shared notes on the same keys', progC.parts.slice(1).every((p, i) => {
  const before = new Set(progC.parts[i].map(r => r.switches[0])), shared = progC.keys[i + 1].filter(k => progC.keys[i].includes(k));
  return shared.every(k => before.has(p.find(r => r.key === k).switches[0]));
}));
const sixFour = stepIn(progLesson, 'one-six-four-five-one').target;
check('I vi IV V I: from I to vi only one finger moves', sixFour.parts[0].filter((r, i) => r.switches[0] !== sixFour.parts[1][i].switches[0]).length === 1
  && roman(sixFour) === 'major:0,minor:9,major:5,major:7,major:0', roman(sixFour));

// ---- Steps in their own key -----------------------------------------------------------------------------------------
let calls = 0;
const counting = settings => { calls++; return mapper()(settings); };
let state = startLesson(scales, mapper()(lessonSettings(scales)), {mapFor: counting});
const firstMapped = state.mapped;
state = run(state, {type: 'continue'}).state;
check('a step in the lesson\'s key reuses its mapping', state.mapped === firstMapped && calls === 1, calls);
state = startLesson(scales, null, {mapFor: counting, index: at(scales, 'minor-ladder')});
check('a step in its own key is mapped through it', state.settings.scale === 'natural-minor' && state.mapped.scale.id === 'natural-minor' && state.demo.schedule[2].keys[0] === 63);
const callsBefore = calls;
state = run({...state, stepDone: true}, {type: 'continue'}).state;
check('the next step in the same key keeps the mapping', calls === callsBefore && state.step === 'minor-up' && state.settings.scale === 'natural-minor');
state = run({...state, stepDone: true}, {type: 'continue'}).state;
check('back in the lesson\'s major key with the lower row on, the mapping follows', state.step === 'major-or-minor' && state.settings.scale === 'major' && state.settings.lowerRow === 'flat'
  && calls === callsBefore + 1);
const g = startLesson(scales, null, {mapFor: mapper(), index: at(scales, 'new-home')});
check('a step from another home plays G major from G4', g.target.keys.map(k => k[0]).join() === '67,69,71,72,74,76,78,79');
const remapped = remapLesson(g, mapper(LYNX_V4, {right: 5})(g.settings), {mapFor: mapper(LYNX_V4, {right: 5})});
check('a changed register re-resolves a step in its own key through the new mapping', remapped.target.keys[0][0] === 79 && remapped.settings.root === 7);
check('without a mapping factory the given mapping is used', startLesson(scales, mapper()(lessonSettings(scales)), {index: 0}).mapped.scale.id === 'major');

// ---- Chord rules: equivalent positions count, nothing else does -------------------------------------------------------
const chords = byId['building-chords'];
const press = (key, held, extra = {}) => ({type: 'press', key, held, ...extra});
const chordStep = stepIn(chords, 'c-chord-anywhere');
const target = chordStep.target;
check('a chord rule accepts the chord\'s notes in any octave', [48, 52, 55, 60, 64, 67, 72].every(k => accepts(target, 0, k)) && !accepts(target, 0, 62) && !accepts(target, 0, 50));
check('a chord rule is complete with every pitch class, in any octave, order, hand or doubling', completes(target, 0, [48, 52, 55]) === true && completes(target, 0, [55, 60, 64]) === true
  && completes(target, 0, [48, 60, 64, 67]) === true && completes(target, 0, [52, 55, 72]) === true);
check('a chord rule is not complete with a pitch class missing', completes(target, 0, [48, 60, 64]) === false);
let r = run(chordStep, press(48, [48], {switch: 'Li2'}), press(52, [48, 52], {switch: 'Lm2'}), press(55, [48, 52, 55], {switch: 'Lr2'}));
check('the C chord in the left hand counts, and the learner is told why', r.state.reps === 1 && r.state.firstTries === 1 && r.effects.some(e => /another octave or order/.test(e.text)), JSON.stringify(r.effects));
r = run(chordStep, press(64, [64]), press(67, [64, 67]), press(72, [64, 67, 72]));
check('an inversion counts (E at the bottom)', r.state.reps === 1 && r.state.missedThisRep === false);
r = run(chordStep, press(60, [60]), press(62, [60, 62]));
check('a note outside the chord is a slip', r.state.judged === 'miss' && r.state.misses === 1 && r.state.hint === 0);
check('the expected outline under a chord rule is the demonstrated shape', expected(chordStep).switches.join() === 'Ri2,Rm2,Rr2');
const exact = stepIn(chords, 'home-triad');
r = run(exact, press(48, [48]));
check('under the default pitch rule the same chord an octave lower is a slip', r.state.judged === 'miss' && !accepts(exact.target, 0, 48) && accepts(exact.target, 0, 60));
// Simultaneous input: the three keys of a chord arrive as separate presses in any order; the chord is complete when the last
// one is held, whatever the order.
const orders = [[60, 64, 67], [67, 60, 64], [64, 67, 60]];
check('a chord pressed at once completes in any arrival order', orders.every(order => {
  const out = run(exact, ...order.map((k, i) => press(k, order.slice(0, i + 1))));
  return out.state.reps === 1 && out.state.misses === 0;
}));
check('a chord is not complete until all its notes are held', run(exact, press(60, [60]), press(64, [60, 64])).state.reps === 0);
// Root position across two hands.
const rootStep = stepIn(degreeLesson, 'five-root-position');
check('root position accepts G at the bottom in any voicing', completes(rootStep.target, 0, [55, 59, 62]) === true && completes(rootStep.target, 0, [43, 62, 71]) === true);
check('root position with another note lowest is complete except for the bass', completes(rootStep.target, 0, [59, 62, 67]) === 'bass' && completes(rootStep.target, 0, [50, 55, 59]) === 'bass');
r = run(rootStep, press(59, [59]), press(62, [59, 62]), press(67, [59, 62, 67]));
check('an inverted G chord asks for the root at the bottom without counting a slip', r.state.reps === 0 && r.state.misses === 0 && r.effects.some(e => /root goes at the bottom/.test(e.text)));
r = run(r.state, press(55, [59, 62, 67, 55]));
check('adding G below completes it', r.state.reps === 1 && r.state.firstTries === 1);
// A progression: one chord after another, shared notes may stay held.
const prog = stepIn(progLesson, 'one-four-five');
r = run(prog, press(60, [60]), press(64, [60, 64]), press(67, [60, 64, 67]));
check('the first chord of a progression moves to the next', r.state.pos === 1);
r = run(r.state, press(65, [60, 65]), press(69, [60, 65, 69]));
check('the shared note held over completes the next chord', r.state.pos === 2);
r = run(r.state, press(64, [64]));
check('a note outside the current chord restarts the progression', r.state.pos === 0 && r.state.judged === 'miss');
const whole = [[60, 64, 67], [60, 65, 69], [62, 67, 71], [60, 64, 67]];
r = run(prog, ...whole.flatMap(c => c.map((k, i) => press(k, c.slice(0, i + 1)))));
check('the whole progression completes a rep', r.state.reps === 1 && r.state.pos === 0 && r.state.firstTries === 1);
const voiced = [[48, 64, 67], [53, 60, 69], [55, 62, 71], [48, 55, 64]];
r = run(prog, ...voiced.flatMap(c => c.map((k, i) => press(k, c.slice(0, i + 1)))));
check('the progression in other positions and both hands counts under its chord rule', r.state.reps === 1 && r.state.misses === 0);
check('a progression is demonstrated two beats per chord', targetDemonstration(progLesson.steps[at(progLesson, 'one-four-five')].target).map(e => `${e.at}:${e.beats}:${e.notes.length}`).join() === '0:2:3,2:2:3,4:2:3,6:2:3');
// By ear: a chord found in any position is a first try.
const ear = stepIn(degreeLesson, 'find-any-position');
const asked = run(ear, {type: 'ask'}).state;
const wanted = asked.target.keys[0].map(k => k - 12);
r = run(asked, ...wanted.map((k, i) => press(k, wanted.slice(0, i + 1))));
check('a chord heard and found an octave lower counts as found by ear', r.state.question === 1 && r.state.firstTries === 1, JSON.stringify(r.state.results));

// ---- Recall: starting without hints -----------------------------------------------------------------------------------
const recall = startLesson(scales, null, {mapFor: mapper(), index: at(scales, 'from-memory')});
check('a recall step starts with no hint', HINTS[recall.hint] === 'none' && !expected(recall).switches.length);
const gScale = recall.target.keys.map(k => k[0]);
r = run(recall, ...gScale.map(k => press(k, [k])));
check('a clean pass from memory counts as unaided', r.state.reps === 1 && r.state.unaided === 1);
r = run(recall, press(gScale[0], [gScale[0]]), press(gScale[0] + 1, [gScale[0] + 1]));
check('a slip in recall brings one hint back', HINTS[r.state.hint] === 'hand' && r.state.pos === 0);
r = run(r.state, ...gScale.map(k => press(k, [k])));
check('the pass with the slip keeps the hint, and it is not unaided', HINTS[r.state.hint] === 'hand' && r.state.reps === 1 && r.state.unaided === 0);
r = run(r.state, ...gScale.map(k => press(k, [k])));
check('a clean pass after it fades the hint again', HINTS[r.state.hint] === 'none' && r.state.stepDone && r.state.unaided === 0);
r = run({...r.state, stepDone: true}, {type: 'again'});
check('practise again in recall starts from memory again', HINTS[r.state.hint] === 'none' && /from memory/.test(r.effects[0].text));

// ---- Bounded polyphony ------------------------------------------------------------------------------------------------
let peak = 0, widest = 0;
for (const id of COMBINATIONS) {
  const lesson = byId[id];
  lesson.steps.forEach((s, i) => {
    const mapped = mapper()(stepSettings(lesson, i));
    const lists = s.play ? [s.play] : s.kind === 'choose' ? s.pool.map(p => p.play) : s.kind === 'imitate' ? [targetDemonstration(s.target)]
      : s.kind === 'by-ear' ? s.pool.map(t => questionEvents(s, t)) : [];
    for (const events of lists) {
      const sched = demonstration(events, mapped, 'right', lesson.tempo).schedule;
      for (const e of sched) { widest = Math.max(widest, e.keys.length); peak = Math.max(peak, sched.filter(x => x.at <= e.at && x.end > e.at).reduce((n, x) => n + x.keys.length, 0)); }
    }
  });
}
check('no demonstration sounds more than four notes at once, well inside the sixteen voices of the audition', peak <= 4 && widest <= 4, `${peak} ${widest}`);

// ---- Unplayable targets block their step, never shrink it -------------------------------------------------------------
const rightOnly = splitLayout();
rightOnly.keys = rightOnly.keys.filter(k => k.hand !== 'left'); rightOnly.id = 'right-only';
state = stepIn(degreeLesson, 'five-root-position', rightOnly);
check('V in root position says so when the layout has no left hand', unreachable(state).some(t => /left hand/.test(t)) && !expected(state).switches.length);
check('a blocked chord is never judged', step(state, press(55, [55])).state.judged === null);
r = run(state, {type: 'skip'});
check('it can be skipped and is recorded as skipped', r.state.step === 'which-quality' && r.effects.some(e => e.type === 'step-done' && e.result.skipped));
state = stepIn(chords, 'any-octave', rightOnly);
check('a demonstration in a missing hand says so', unreachable(state).some(t => /left hand/.test(t)));
const noLower = JSON.parse(JSON.stringify(LYNX_V4));
noLower.keys = noLower.keys.filter(k => k.role !== 'lower'); noLower.id = 'no-lower-row';
const mmLesson = byId['major-and-minor-chords'];
state = stepIn(mmLesson, 'minor-chord', noLower);
check('a minor chord on a layout without lower keys is blocked, and no other key is played in its place', unreachable(state).some(t => /lower keys/.test(t)) && state.target.keys[0].length === 2);
state = stepIn(mmLesson, 'find-major-or-minor', noLower);
check('one unplayable chord blocks the whole by-ear step', unreachable(state).length > 0 && step(state, {type: 'ask'}).state.asked === false);
state = stepIn(mmLesson, 'which-colour', noLower);
check('a recognition step with an unplayable chord is blocked too', unreachable(state).length > 0);
check('the split layout plays every combinations lesson', COMBINATIONS.every(id => !walk(byId[id], splitLayout()).length), COMBINATIONS.flatMap(id => walk(byId[id], splitLayout())).slice(0, 3));
// A phrase with the lower row: its keys are offered only where the step says so.
state = stepIn(mmLesson, 'your-phrase');
check('a phrase in the major/minor chord lesson offers the lower keys', state.allowed.includes('Rm3') && state.allowed.length === 12);
state = stepIn(scales, 'your-phrase');
check('a phrase in C minor offers its eight keys, in its own key', state.allowed.length === 8 && state.settings.scale === 'natural-minor');

const failed = results.filter(r => !r.ok);
if (json) console.log(JSON.stringify({passed: results.length - failed.length, failed: failed.length, results}, null, 2));
else {
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.ok ? '' : ` — ${r.detail}`}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
}
process.exit(failed.length ? 1 : 0);
