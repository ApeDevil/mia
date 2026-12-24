// SPDX-License-Identifier: GPL-3.0-or-later
// Qualification of the Academy's pure lesson model (#108).
//   node .studio/tests/browser/verify-academy-model.mjs [--json]
// Lesson validation, targets resolved through the actual LYNXtone mapping (the built-in LYNX v4 and the synthetic
// split layout, several roots, scales and registers), unreachable targets, demonstration schedules, the hint ladder,
// the by-ear round, the runner from listening to unaided recall, and the browser-local progress record.
import {DEFAULT_SETTINGS, FALLBACK_SCALES, mapLayout} from '../../mia-ui/keyboard-model.js';
import {LYNX_V4} from '../../mia-ui/lynx-v4-layout.js';
import {splitLayout} from './keyboard-fixtures.mjs';
import {LESSONS} from '../../mia-ui/academy-lessons.js';
import {LESSON_FORMAT, validateLesson, lessonSettings, resolveNote, resolveTarget, demonstration, targetDemonstration, dealRound, startLesson,
  step, expected, unreachable, readProgress, recordStep, recordComplete, resumeIndex, today, placeText, pictureSeen, continues, nextName} from '../../mia-ui/academy-model.js';
import {readFileSync} from 'node:fs';

const json = process.argv.includes('--json');
const results = [];
const check = (name, ok, detail = '') => results.push({name, ok: Boolean(ok), detail: ok ? '' : String(detail)});
const throws = (fn, pattern) => { try { fn(); return false; } catch (error) { return pattern.test(error.message); } };
const SCALES = [...FALLBACK_SCALES, {id: 'dorian', name: 'Dorian', steps: [0, 2, 3, 5, 7, 9, 10]}];
const SPLIT = splitLayout();
const map = (layout, extra = {}) => mapLayout(layout, {...DEFAULT_SETTINGS, lowerRow: 'off', ...extra}, SCALES);
const run = (state, ...events) => { let effects = []; for (const e of events) { const r = step(state, e); state = r.state; effects = effects.concat(r.effects); } return {state, effects}; };

// ---- The lesson data ---------------------------------------------------------------------------------------------
const lesson = validateLesson(LESSONS[0]);
check('every lesson validates', LESSONS.every(l => { try { validateLesson(l); return true; } catch { return false; } }));
check('the introductory lesson goes from listening to guided and unaided reproduction',
  lesson.steps.map(s => s.kind).join() === 'listen,imitate,predict,move,name,imitate,by-ear,make', lesson.steps.map(s => s.kind));
check('the lesson keeps the lower row off and plays in the right hand', lesson.tonal.lowerRow === 'off' && lesson.tonal.hands.join() === 'right');
check('a validated lesson is frozen', Object.isFrozen(lesson) && Object.isFrozen(lesson.steps[0].play[0].notes));
check('explanations are short texts by id', lesson.steps.every(s => typeof lesson.texts[s.explain] === 'string')
  && Object.values(lesson.texts).every(t => t.length <= 260), Object.values(lesson.texts).map(t => t.length));
check('lessons name no switch, host key or letter', !/"(Ri|Rm|Rr|Rp|Li|Lm|Lr|Lp)\d|Key[A-Z]|KC_/.test(readFileSync(new URL('../../mia-ui/academy-lessons.js', import.meta.url), 'utf8')));
check('the lesson settings are the lesson\'s own', JSON.stringify(lessonSettings(lesson)) === JSON.stringify({mapping: 'lynxtone', root: 0, scale: 'major', left: 3, right: 4, lowerRow: 'off'}));

const base = JSON.parse(JSON.stringify(LESSONS[0]));
const bad = change => { const copy = JSON.parse(JSON.stringify(base)); change(copy); return () => validateLesson(copy); };
check('format is required', throws(bad(l => { l.format = 'x'; }), new RegExp(LESSON_FORMAT)));
check('a missing explanation is refused', throws(bad(l => { l.steps[0].explain = 'nope'; }), /explanation "nope"/));
check('degrees outside 1–8 are refused', throws(bad(l => { l.steps[1].target = {notes: [9]}; }), /degree is an integer from 1 to 8/));
check('only the lower key is an alteration', throws(bad(l => { l.steps[1].target = {notes: [{degree: 3, altered: 1}]}; }), /altered is 0 or -1/));
check('a target is notes or a sequence, not both', throws(bad(l => { l.steps[1].target = {notes: [1], sequence: [1]}; }), /either notes or a sequence/));
check('duplicate step ids are refused', throws(bad(l => { l.steps[1].id = l.steps[0].id; }), /own id/));
check('a by-ear pool has at least two items', throws(bad(l => { l.steps[6].pool = [{notes: [1]}]; }), /pool has 2/));
check('unknown step kinds are refused', throws(bad(l => { l.steps[0].kind = 'quiz'; }), /kind is one of/));
check('tempo is bounded', throws(bad(l => { l.tempo = 400; }), /tempo/));

// ---- Targets through the mapping ---------------------------------------------------------------------------------
const lynx = map(LYNX_V4);
const one = (d, hand = 'right', m = lynx) => resolveNote(typeof d === 'number' ? {degree: d} : d, m, hand);
check('LYNX v4: home is the right index home key, C4', one(1).key === 60 && one(1).switches.join() === 'Ri2', JSON.stringify(one(1)));
check('LYNX v4: degrees 1–8 of the right hand are its home and upper keys',
  [1, 2, 3, 4, 5, 6, 7, 8].map(d => one(d).switches[0]).join() === 'Ri2,Ri1,Rm2,Rm1,Rr2,Rr1,Rp2,Rp1', [1, 2, 3, 4, 5, 6, 7, 8].map(d => one(d).switches));
check('LYNX v4: the scale ladder sounds C major from C4', [1, 2, 3, 4, 5, 6, 7, 8].map(d => one(d).key).join() === '60,62,64,65,67,69,71,72');
check('LYNX v4: the left hand plays the same degrees an octave lower', one(1, 'left').key === 48 && one(1, 'left').switches.join() === 'Li2');
check('with the lower row off a lowered degree is unreachable, never replaced', one({degree: 3, altered: -1}).unreachable?.includes('lower keys'));
check('with the lower row on it is the middle finger\'s lower key', one({degree: 3, altered: -1}, 'right', map(LYNX_V4, {lowerRow: 'flat'})).switches.join() === 'Rm3');
check('in G major home is G4 on the same switch', one(1, 'right', map(LYNX_V4, {root: 7})).key === 67 && one(1, 'right', map(LYNX_V4, {root: 7})).switches.join() === 'Ri2');
check('in D dorian degree 3 is F4, still the middle home key', one(3, 'right', map(LYNX_V4, {root: 2, scale: 'dorian'})).key === 65 && one(3, 'right', map(LYNX_V4, {root: 2, scale: 'dorian'})).switches.join() === 'Rm2');
check('a register change moves the pitch, not the switch', one(1, 'right', map(LYNX_V4, {right: 5})).key === 72 && one(1, 'right', map(LYNX_V4, {right: 5})).switches.join() === 'Ri2');
const split = map(SPLIT);
check('synthetic split layout: home resolves to its right index home switch', one(1, 'right', split).switches.join() === 'R-index-home' && one(1, 'right', split).key === 60);
check('synthetic split layout: the four home keys are degrees 1 3 5 7', [1, 3, 5, 7].map(d => one(d, 'right', split).switches[0]).join() === 'R-index-home,R-middle-home,R-ring-home,R-pinky-home');
const chord = resolveTarget({notes: [1, 3, 5]}, lynx, 'right');
check('a chord target is one part of three keys', chord.kind === 'notes' && chord.keys[0].join() === '60,64,67' && !chord.unreachable.length);
const ladder = resolveTarget({sequence: [1, 3, 5, 7]}, lynx, 'right');
check('a sequence target is one part per note', ladder.kind === 'sequence' && ladder.keys.map(k => k[0]).join() === '60,64,67,71');
check('a target names its own hand', resolveTarget({notes: [1], hand: 'left'}, lynx, 'right').keys[0].join() === '48');
const noHands = {...SPLIT, keys: SPLIT.keys.filter(k => k.hand !== 'right')};
check('a layout without the lesson hand reports every target as unreachable', resolveTarget({notes: [1]}, map(noHands), 'right').unreachable.length === 1);
check('placeText names hand, finger and row', placeText(LYNX_V4.keys.find(k => k.id === 'Ri2')) === 'right index finger, home key', placeText(LYNX_V4.keys.find(k => k.id === 'Ri2')));

// ---- Demonstrations -----------------------------------------------------------------------------------------------
const home = demonstration(lesson.steps[0].play, lynx, 'right', lesson.tempo);
const beat = 60 / lesson.tempo;
check('a demonstration is one schedule of sound and lights in seconds', home.schedule.length === 6 && Math.abs(home.schedule[1].at - 3 * beat) < 1e-9
  && home.schedule.every(e => e.keys.length === e.switches.length) && home.schedule[0].switches.join() === 'Ri2');
check('the home demonstration wanders and comes back to home', home.schedule.map(e => e.keys[0]).join() === '60,60,62,64,62,60');
check('its length is the end of its last note', Math.abs(home.length - 9 * beat) < 1e-9);
check('a chord demonstration sounds together', targetDemonstration({notes: [1, 3, 5]}).length === 1);
check('a sequence demonstration plays one note per beat', targetDemonstration({sequence: [1, 3, 5]}).map(e => e.at).join() === '0,1,2');

// ---- The runner: listen, imitate with fading hints, by ear, make ----------------------------------------------
let state = startLesson(lesson, lynx, {seed: 11});
check('the lesson starts listening; nothing is expected', state.kind === 'listen' && !expected(state).switches.length);
check('a press while listening is not judged', step(state, {type: 'press', key: 61}).state.judged === null);
let r = run(state, {type: 'demo-played'}, {type: 'continue'});
state = r.state;
check('continue after listening enters the first imitation with all keys shown', state.kind === 'imitate' && expected(state).switches.join() === 'Ri2' && expected(state).hint === 'all');
check('continue is refused until the imitation is done', step(state, {type: 'continue'}).state.index === state.index);
r = run(state, {type: 'press', key: 62, held: [62]});
check('a wrong note is a miss with feedback and nothing else changes', r.state.judged === 'miss' && r.state.reps === 0 && r.effects[0].tone === 'miss');
r = run(r.state, {type: 'press', key: 60, held: [60]}, {type: 'press', key: 60, held: [60]});
check('two correct homes finish the step and record it', r.state.stepDone && r.effects.some(e => e.type === 'step-done' && e.result.attempts === 3 && e.result.misses === 1));
check('a full-hint step keeps its hint', r.state.hint === 0);
state = startLesson(lesson, lynx, {seed: 11, index: 5});
check('the climbing step starts with every key of its first note shown', state.step === 'fingers-up' && expected(state).switches.join() === 'Ri2');
r = run(state, ...[60, 64, 67].map(key => ({type: 'press', key, held: [key]})));
check('a sequence advances note by note and shows the next', r.state.pos === 3 && expected(r.state).switches.join() === 'Rp2');
r = run(r.state, {type: 'press', key: 71, held: [71]});
check('after a clean pass one layer of hint falls away', r.state.reps === 1 && r.state.hint === 1 && expected(r.state).switches.join() === 'Ri2');
r = run(r.state, {type: 'press', key: 60, held: [60]});
check('at the first-key level only the first note is shown', r.state.pos === 1 && !expected(r.state).switches.length && expected(r.state).next.join() === 'Rm2');
r = run(r.state, {type: 'press', key: 62, held: [62]});
check('a slip restarts the pattern and brings one hint back', r.state.pos === 0 && r.state.hint === 0 && r.effects[0].tone === 'miss');
r = run(r.state, ...[60, 64, 67, 71].map(key => ({type: 'press', key, held: [key]})));
check('a pass with a slip does not lower the hint', r.state.reps === 2 && r.state.hint === 0 && r.state.firstTries === 1);
r = run(r.state, ...[60, 64, 67, 71, 60, 64, 67, 71].map(key => ({type: 'press', key, held: [key]})));
check('clean passes fade the hints to finger names', r.state.stepDone && r.state.reps === 4 && r.state.firstTries === 3 && r.state.hint === 2, JSON.stringify({reps: r.state.reps, hint: r.state.hint, first: r.state.firstTries}));
state = run(r.state, {type: 'continue'}).state;
check('the by-ear step deals every item before repeating', state.kind === 'by-ear' && [...new Set(state.order.slice(0, 3))].length === 3 && state.order.length === 6);
check('nothing is lit by ear', !expected(state).switches.length);
check('a press before the question is played is not judged', step(state, {type: 'press', key: 60}).state.judged === null);
const answer = s => s.target.keys[0][0];
r = run(state, {type: 'ask'}, {type: 'press', key: answer(state), held: [answer(state)]});
check('a first-try find counts as found by ear', r.state.firstTries === 1 && r.state.question === 1 && !r.state.asked);
const wrong = s => [60, 64, 67].find(k => k !== answer(s));
r = run(r.state, {type: 'ask'}, {type: 'press', key: wrong(r.state), held: []});
check('a miss by ear asks to listen again', r.state.judged === 'miss' && r.state.tries === 1);
r = run(r.state, {type: 'press', key: wrong(r.state), held: []}, {type: 'reveal'});
check('revealing lights the answer', expected(r.state).switches.length === 1 && expected(r.state).hint === 'all');
r = run(r.state, {type: 'press', key: answer(r.state), held: []});
check('a revealed find is not a first try', r.state.firstTries === 1 && r.state.question === 2 && r.state.results[1].first === false);
for (let i = 2; i < 6; i++) r = run(r.state, {type: 'ask'}, {type: 'press', key: answer(r.state), held: []});
check('the round ends with its first-try count', r.state.stepDone && r.state.firstTries === 5 && r.effects.some(e => e.type === 'step-done' && e.result.firstTries === 5));
state = run(r.state, {type: 'continue'}).state;
check('making a phrase allows the right hand\'s home and upper keys', state.kind === 'make' && state.allowed.length === 8 && state.allowed.every(id => id.startsWith('R')));
r = run(state, {type: 'continue'});
check('finishing the last step completes the lesson', r.state.complete && r.effects.some(e => e.type === 'complete'));
check('a complete lesson ignores further events', step(r.state, {type: 'press', key: 60}).state === r.state);
check('the same seed deals the same round', dealRound([1, 2, 3], 6, 5).order.join() === dealRound([1, 2, 3], 6, 5).order.join() && dealRound([1, 2, 3], 6, 5).order.every((x, i, a) => i === 0 || x !== a[i - 1]));

// Chords and unreachable targets.
const chordLesson = validateLesson({...base, id: 'chord-check', steps: [{kind: 'imitate', id: 'c', target: {notes: [1, 3, 5]}, explain: 'find'},
  {kind: 'imitate', id: 'flat', target: {notes: [{degree: 3, altered: -1}]}, explain: 'find'}]});
state = startLesson(chordLesson, lynx);
r = run(state, {type: 'press', key: 60, held: [60]}, {type: 'press', key: 64, held: [60, 64]});
check('a chord waits until every note is held', r.state.judged === 'match' && !r.state.stepDone);
r = run(r.state, {type: 'press', key: 67, held: [60, 64, 67]});
check('the chord is complete when all three are held', r.state.stepDone);
state = run(r.state, {type: 'continue'}).state;
check('an unreachable step says why and expects nothing', unreachable(state).length === 1 && !expected(state).switches.length);
check('a press on an unreachable step is not judged', step(state, {type: 'press', key: 63}).state.judged === null);
r = run(state, {type: 'skip'});
check('an unreachable step can be skipped and is recorded as skipped', r.state.complete && r.effects.some(e => e.type === 'step-done' && e.result.skipped));
r = run(startLesson(lesson, lynx), {type: 'continue'}, {type: 'skip'});
check('a step the learner does not want can be skipped and is recorded as skipped', r.state.step === 'next-finger' && r.effects.some(e => e.type === 'step-done' && e.result.step === 'find-home' && e.result.skipped));
check('a finished step is continued, not skipped', step({...startLesson(lesson, lynx, {index: 1}), stepDone: true}, {type: 'skip'}).state.index === 1);

// ---- Guess, move, name, make ---------------------------------------------------------------------------------------
const at = id => startLesson(lesson, lynx, {index: lesson.steps.findIndex(s => s.id === id)});
state = at('next-finger');
check('the picture of a guess stays hidden until the learner has guessed', pictureSeen(state) === null && !continues(state));
r = run(state, {type: 'answer', answer: 'lower'});
check('a wrong guess explains, shows the picture and lets the learner go on', r.state.right === false && r.state.stepDone && pictureSeen(r.state) !== null && continues(r.state));
check('a guess counts once', step(r.state, {type: 'answer', answer: 'skip'}).state.chosen === 'lower');
check('the first guess is recorded', run(r.state, {type: 'continue'}).effects.some(e => e.type === 'step-done' && e.result.right === false));
state = at('walk-the-ladder');
r = run(state, {type: 'set', key: 'degree', value: 5});
check('a control changes the shape', r.state.shape.degree === 5 && state.shape.degree === 1 && !r.state.reached);
check('a move step waits for its goal', !continues(r.state) && step(r.state, {type: 'continue'}).state.step === 'walk-the-ladder');
r = run(r.state, {type: 'set', key: 'degree', value: 8});
check('reaching the goal finishes the step', r.state.reached && continues(r.state) && r.effects.some(e => e.tone === 'good'));
check('only the step\'s own controls change the shape', step(state, {type: 'set', key: 'velocity', value: 110}).state.shape === state.shape);
check('words are read, not tested', continues(at('words')) && pictureSeen(at('words')).shape.kind === 'scale');
state = at('your-phrase');
const phrase = {notes: [{key: 60, at: 0, seconds: .4, velocity: 100}]};
check('a phrase is suggested a name and may be left out', nextName(state) === 'My first phrase' && continues(state));
r = run(state, {type: 'keep', name: 'Mine', phrase});
check('a kept phrase carries its lesson and step', r.effects.some(e => e.type === 'keep' && e.entry.name === 'Mine' && e.entry.lesson.id === 'sound-and-keys' && e.entry.step === 'your-phrase' && e.entry.phrase.notes.length === 1), JSON.stringify(r.effects));
check('a picture belongs to steps that show, never to steps that test', throws(bad(l => { l.steps[1].picture = {shape: {kind: 'note'}}; }), /only a listen, predict, move or name step/));
check('a guess needs its answer among the options', throws(bad(l => { l.steps[2].answer = 'nope'; }), /answer is one of the options/));
check('a goal the start already meets is refused', throws(bad(l => { l.steps[3].goal = {degree: 1}; }), /already reached/));
check('an unknown control is refused', throws(bad(l => { l.steps[3].controls = ['colour']; }), /no control "colour"/));

// ---- Progress ----------------------------------------------------------------------------------------------------
let progress = readProgress(null);
check('an unknown record starts empty', JSON.stringify(readProgress({format: 'other'})) === JSON.stringify({format: 'mia-academy-progress/1', lessons: {}}));
progress = recordStep(progress, lesson, 0, {step: 'home', kind: 'listen', skipped: false, attempts: 0, misses: 0, firstTries: null}, '2026-12-13');
progress = recordStep(progress, lesson, 1, {step: 'find-home', kind: 'imitate', skipped: false, attempts: 3, misses: 1, firstTries: 1}, '2026-12-13');
check('progress records finished steps and where to continue', resumeIndex(progress, lesson) === 2 && progress.lessons['sound-and-keys'].steps['find-home'].misses === 1);
check('progress holds no audio and no key log', !/"(keys?|audio|pcm|events|code)"\s*:/i.test(JSON.stringify(progress)), JSON.stringify(progress));
const stored = JSON.parse(JSON.stringify(progress));
check('progress round-trips as JSON', resumeIndex(readProgress(stored), lesson) === 2);
progress = recordComplete(progress, lesson, '2026-12-13');
check('a completed lesson starts again from its first step', resumeIndex(progress, lesson) === 0 && progress.lessons['sound-and-keys'].completed === '2026-12-13');
const next = validateLesson({...base, version: lesson.version + 1});
check('a new lesson version keeps the earlier record and starts again', resumeIndex(progress, next) === 0
  && recordStep(progress, next, 0, {step: 'home', kind: 'listen', skipped: false, attempts: 0, misses: 0, firstTries: null}, '2026-12-14').lessons['sound-and-keys'].earlier.version === lesson.version);
check('a day is local YYYY-MM-DD', /^\d{4}-\d{2}-\d{2}$/.test(today()) && today(new Date(2026, 0, 5)) === '2026-01-05');

// ---- The model stays pure ----------------------------------------------------------------------------------------
const source = readFileSync(new URL('../../mia-ui/academy-model.js', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '');
check('the model imports only the pure pitch shape', [...source.matchAll(/^import .* from '([^']+)'/gm)].map(m => m[1]).join() === './pitch-shape.js');
check('the model has no requests, storage, DOM or audio', !/fetch\(|localStorage|document\.|window\.|AudioContext|setTimeout/m.test(source));

const failed = results.filter(r => !r.ok);
if (json) console.log(JSON.stringify({passed: results.length - failed.length, failed: failed.length, results}, null, 2));
else {
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.ok ? '' : ` — ${r.detail}`}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
}
process.exit(failed.length ? 1 : 0);
