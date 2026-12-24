// SPDX-License-Identifier: GPL-3.0-or-later
// Qualification of the Academy's musical orientation lessons and the model features they use (#109).
//   node .studio/tests/browser/verify-academy-orientation.mjs [--json]
// The orientation path (higher and lower, steps and note names, octaves in both hands, first intervals): sound comes
// before every task, every target resolves through the real LYNXtone mapping in several roots, scales and registers,
// the musical answers are true in each of them (higher is higher, an octave is twelve semitones, a fifth is a fifth),
// two keys that sound one pitch are both right, unplayable targets block their step and never shrink it, hints fade to
// unaided attempts that are counted apart, replays at the unaided levels are heard and not shown, recognition is
// practised apart from finding keys, and every step can be practised again.
import {DEFAULT_SETTINGS, FALLBACK_SCALES, mapLayout} from '../../mia-ui/keyboard-model.js';
import {LYNX_V4} from '../../mia-ui/lynx-v4-layout.js';
import {splitLayout} from './keyboard-fixtures.mjs';
import {LESSONS} from '../../mia-ui/academy-lessons.js';
import {validateLesson, lessonSettings, resolveNote, resolveTarget, demonstration, targetDemonstration, questionEvents, startLesson, remapLesson,
  step, expected, unreachable, question, replayShows, readProgress, recordStep, HINTS} from '../../mia-ui/academy-model.js';

const json = process.argv.includes('--json');
const results = [];
const check = (name, ok, detail = '') => results.push({name, ok: Boolean(ok), detail: ok ? '' : String(detail)});
const throws = (fn, pattern) => { try { fn(); return false; } catch (error) { return pattern.test(error.message); } };
const SCALES = [...FALLBACK_SCALES, {id: 'dorian', name: 'Dorian', steps: [0, 2, 3, 5, 7, 9, 10]}];
const run = (state, ...events) => { let effects = []; for (const e of events) { const r = step(state, e); state = r.state; effects = effects.concat(r.effects); } return {state, effects}; };
const press = (key, extra = {}) => ({type: 'press', key, held: [key], ...extra});

const ORIENTATION = ['higher-and-lower', 'steps-and-names', 'octaves-and-registers', 'first-intervals'];
const byId = Object.fromEntries(LESSONS.map(l => [l.id, validateLesson(l)]));
const lessonMap = (lesson, layout = LYNX_V4, extra = {}) => mapLayout(layout, {...DEFAULT_SETTINGS, ...lessonSettings(lesson), ...extra}, SCALES);

// ---- The path ----------------------------------------------------------------------------------------------------
check('the orientation lessons follow the introductory lesson in order', LESSONS.slice(0, 5).map(l => l.id).join() === ['sound-and-keys', ...ORIENTATION].join(), LESSONS.map(l => l.id));
check('each lesson builds on the one before it', ORIENTATION.every((id, i) => byId[id].requires.join() === (i ? ORIENTATION[i - 1] : 'sound-and-keys')));
check('the lessons are plain data that round-trips through JSON', JSON.stringify(JSON.parse(JSON.stringify(LESSONS))) === JSON.stringify(LESSONS));
check('every lesson has its own concept', new Set(LESSONS.map(l => byId[l.id].concept)).size === LESSONS.length);
for (const id of ORIENTATION) {
  const l = byId[id], kinds = l.steps.map(s => s.kind);
  check(`${id}: sound comes first`, kinds[0] === 'listen');
  // Every task a learner meets (imitate, by-ear, choose) comes after at least one demonstration in the same lesson.
  check(`${id}: a guess, a control and the words come before the first unaided task`, ['predict', 'move', 'name'].every(k => kinds.indexOf(k) > 0 && kinds.indexOf(k) < kinds.indexOf('by-ear')), kinds);
  check(`${id}: every task follows a demonstration`, kinds.findIndex(k => k !== 'listen') > kinds.indexOf('listen'));
  // Finding keys without hints comes after guided reproduction; recognising (choose) needs no keys and may come first.
  check(`${id}: guided reproduction comes before finding keys without hints`, kinds.indexOf('imitate') < kinds.indexOf('by-ear'));
  check(`${id}: a phrase of one's own ends the lesson`, kinds.at(-1) === 'make');
  check(`${id}: the lower row stays off (A0 D9)`, l.tonal.lowerRow === 'off');
  check(`${id}: explanations are short and each is used`, Object.entries(l.texts).every(([k, t]) => t.length <= 260
    && (k === 'complete' || l.steps.some(s => s.explain === k || s.reveal === k || s.terms?.some(term => term.text === k)))), Object.entries(l.texts).filter(([, t]) => t.length > 260).map(([k]) => k));
  check(`${id}: fading hints reach the unaided level`, l.steps.filter(s => s.kind === 'imitate' && s.hint === 'fade').every(s => s.repeat >= HINTS.length - 1));
  check(`${id}: a completion text`, typeof l.texts.complete === 'string');
}
const concepts = {
  'higher-and-lower': s => s.some(x => x.kind === 'choose' && x.options.some(o => o.id === 'same')) && s.some(x => x.play?.some(e => e.velocity)),
  'steps-and-names': s => s.some(x => x.kind === 'by-ear' && x.cue === 'name') && s.some(x => x.target?.sequence?.length === 8),
  'octaves-and-registers': s => s.some(x => x.target?.notes?.map(n => n.degree).join() === '1,8') && s.some(x => x.kind === 'by-ear' && x.pool.some(t => t.notes?.[0]?.hand === 'left')),
  'first-intervals': s => s.some(x => x.kind === 'choose' && x.options.length === 4) && s.some(x => x.context) && s.some(x => x.kind === 'by-ear' && x.pool.every(t => t.notes?.length === 2)),
};
check('the path covers pitch from loudness, names, octaves across hands and intervals apart and together', ORIENTATION.every(id => concepts[id](byId[id].steps)));

// ---- Validation of the new step and note forms ---------------------------------------------------------------------
const base = JSON.parse(JSON.stringify(LESSONS.find(l => l.id === 'first-intervals')));
const chooseIndex = base.steps.findIndex(s => s.kind === 'choose');
const bad = change => { const copy = JSON.parse(JSON.stringify(base)); change(copy); return () => validateLesson(copy); };
check('a choose answer must be one of its options', throws(bad(l => { l.steps[chooseIndex].pool[0].answer = 'sixth'; }), /answer is one of the options/));
check('choose options have their own ids', throws(bad(l => { l.steps[chooseIndex].options[1].id = 'step'; }), /own id/));
check('a choose pool needs two different answers', throws(bad(l => { l.steps[chooseIndex].pool = l.steps[chooseIndex].pool.slice(0, 2).map(p => ({...p, answer: 'step'})); }), /two different answers/));
check('a cue is sound or name', throws(bad(l => { l.steps.find(s => s.context).cue = 'colour'; }), /cue is sound or name/));
check('a context belongs to a question by sound', throws(bad(l => { l.steps.find(s => s.context).cue = 'name'; }), /context is heard/));
check('a note may only name one of the lesson\'s hands', throws(bad(l => { l.steps.find(s => s.target).target = {sequence: [1, {degree: 3, hand: 'left'}]}; }), /left hand is not one of the lesson's hands/));
check('a demonstration velocity is 1–127', throws(bad(l => { l.steps[0].play[0].velocity = 200; }), /velocity is 1–127/));
check('the hands of a phrase are among the lesson\'s hands', throws(bad(l => { l.steps.at(-1).allow = {hands: ['left']}; }), /allow.hands/));
check('a note\'s hand is kept on the validated lesson', byId['octaves-and-registers'].steps.find(s => s.id === 'three-homes').target.sequence[0].hand === 'left');

// ---- Every target through the real mapping, in several keys and registers ------------------------------------------
const SETTINGS = [
  ['C major', {}], ['G major', {root: 7}], ['A natural minor', {root: 9, scale: 'natural-minor'}], ['D dorian', {root: 2, scale: 'dorian'}],
  ['registers 2 and 5', {left: 2, right: 5}], ['Bb major, registers 4 and 4', {root: 10, left: 4, right: 4}],
];
for (const [name, extra] of SETTINGS) {
  let problems = [];
  for (const id of ORIENTATION) {
    const lesson = byId[id], mapped = lessonMap(lesson, LYNX_V4, extra);
    let state = startLesson(lesson, mapped, {seed: 3});
    for (let i = 0; i < lesson.steps.length; i++) {
      if (unreachable(state).length) problems.push(`${id}/${state.step}: ${unreachable(state)}`);
      const s = lesson.steps[i];
      if (state.demo) for (const e of state.demo.schedule) if (e.keys.length !== e.switches.length || !e.keys.length) problems.push(`${id}/${s.id} event`);
      if (i + 1 < lesson.steps.length) state = remapLesson({...state, index: i + 1}, mapped);
    }
  }
  check(`every orientation target is playable on the LYNX v4 in ${name}`, !problems.length, problems.slice(0, 4).join(' | '));
}
// A changed key or register moves the pitch, never the switch: the lessons follow the configured mapping.
const ladder = byId['steps-and-names'].steps.find(s => s.id === 'ladder-up').target;
const switchesIn = extra => resolveTarget(ladder, lessonMap(byId['steps-and-names'], LYNX_V4, extra), 'right').parts.map(p => p[0].switches[0]).join();
const keysIn = extra => resolveTarget(ladder, lessonMap(byId['steps-and-names'], LYNX_V4, extra), 'right').keys.map(k => k[0]);
check('the ladder is the same eight switches in every key and register', SETTINGS.every(([, extra]) => switchesIn(extra) === 'Ri2,Ri1,Rm2,Rm1,Rr2,Rr1,Rp2,Rp1'));
check('the ladder sounds the configured scale: C major from C4, G major from G4, A minor from A4', keysIn({}).join() === '60,62,64,65,67,69,71,72'
  && keysIn({root: 7}).join() === '67,69,71,72,74,76,78,79' && keysIn({root: 9, scale: 'natural-minor'}).join() === '69,71,72,74,76,77,79,81', keysIn({root: 9, scale: 'natural-minor'}));
check('the ladder climbs in every key, and ends an octave above home', SETTINGS.every(([, extra]) => { const k = keysIn(extra); return k.every((x, i) => !i || x > k[i - 1]) && k[7] - k[0] === 12; }));

// The musical claims hold in every key: a choose answer is true of the notes the mapping actually plays.
const INTERVAL = {step: [1, 2], third: [3, 4], fifth: [7, 7], octave: [12, 12]};
for (const [name, extra] of SETTINGS) {
  const wrong = [];
  for (const id of ['higher-and-lower', 'first-intervals']) {
    const lesson = byId[id], mapped = lessonMap(lesson, LYNX_V4, extra);
    for (const s of lesson.steps.filter(x => x.kind === 'choose')) for (const item of s.pool) {
      const sched = demonstration(item.play, mapped, 'right', lesson.tempo).schedule;
      const keys = sched.flatMap(e => e.keys), [a, b] = sched.length > 1 ? [sched[0].keys[0], sched[1].keys[0]] : [Math.min(...keys), Math.max(...keys)];
      const ok = item.answer === 'higher' ? b > a : item.answer === 'lower' ? b < a : item.answer === 'same' ? a === b
        : b - a >= INTERVAL[item.answer][0] && b - a <= INTERVAL[item.answer][1];
      if (!ok) wrong.push(`${id} ${item.answer} ${a}→${b}`);
    }
  }
  check(`every recognition answer is true of what sounds in ${name}`, !wrong.length, wrong.join(' | '));
}
const loud = byId['higher-and-lower'].steps.find(s => s.kind === 'choose').pool.filter(i => i.answer === 'same');
check('the "same" questions differ only in loudness', loud.length >= 2 && loud.every(i => i.play[0].velocity !== i.play[1].velocity));
const louder = demonstration(byId['higher-and-lower'].steps[0].play, lessonMap(byId['higher-and-lower']), 'right', 84).schedule;
check('the first demonstration plays one note soft, then loud', louder.length === 2 && louder[0].keys[0] === louder[1].keys[0] && louder[0].velocity < louder[1].velocity);

// ---- Octaves, both hands, and two keys that sound one pitch ---------------------------------------------------------
const octLesson = byId['octaves-and-registers'], oct = lessonMap(octLesson);
const homes = resolveTarget(octLesson.steps.find(s => s.id === 'three-homes').target, oct, 'right');
check('the three homes are C3, C4 and C5 on left index, right index and right pinky', homes.keys.map(k => k[0]).join() === '48,60,72'
  && homes.parts.map(p => p[0].switches[0]).join() === 'Li2,Ri2,Rp1', JSON.stringify(homes.keys));
check('an octave held together is twelve semitones', resolveTarget({notes: [1, 8]}, oct, 'right').keys[0].join() === '60,72');
const leftEight = resolveNote({degree: 8, hand: 'left'}, oct), rightOne = resolveNote({degree: 1, hand: 'right'}, oct);
check('with the default registers the left pinky upper key and right index home sound one pitch, and each names the other', leftEight.key === 60 && rightOne.key === 60
  && leftEight.same.includes('Ri2') && rightOne.same.includes('Lp1'), JSON.stringify({leftEight, rightOne}));
const apart = lessonMap(octLesson, LYNX_V4, {left: 2});
check('with the left hand a register lower there is no shared pitch', resolveNote({degree: 1, hand: 'right'}, apart).same.length === 0 && resolveNote({degree: 8, hand: 'left'}, apart).key === 48);
check('a demonstration lights each note in its own hand', demonstration(octLesson.steps.find(s => s.id === 'two-keys').play, oct, 'right', 84).schedule.map(e => e.switches.join('+')).join() === 'Lp1,Ri2,Lp1+Ri2');
check('a target demonstration keeps its target\'s hand', targetDemonstration({notes: [1], hand: 'left'})[0].notes[0].hand === 'left');
let state = startLesson(octLesson, oct, {index: octLesson.steps.findIndex(s => s.id === 'three-homes')});
let r = run(state, press(48, {switch: 'Li2'}), press(60, {switch: 'Lp1'}));
check('the duplicate key counts by pitch and the learner is told why', r.state.pos === 2 && r.effects.some(e => e.tone === 'info' && /same pitch/.test(e.text)), JSON.stringify(r.effects));
r = run(r.state, press(72, {switch: 'Rp1'}));
check('a rep finished through the duplicate key is still a clean rep', r.state.reps === 1 && r.state.firstTries === 1);
state = startLesson(octLesson, oct, {index: octLesson.steps.findIndex(s => s.id === 'find-the-height')});
check('a question by name is asked at once and nothing is outlined', state.asked && state.kind === 'by-ear' && !expected(state).switches.length);
const want = s => s.target.keys[0][0];
const notWant = s => [48, 52, 55, 60, 64, 67, 72].find(k => k !== want(s));
r = run(state, press(want(state)));
check('found by name on the first try counts', r.state.firstTries === 1 && r.state.question === 1 && r.state.asked && /found by name/.test(r.effects.at(-1).text));
r = run(r.state, press(notWant(r.state)));
check('a wrong key by name is a miss', r.state.tries === 1 && r.state.judged === 'miss');
r = run(r.state, {type: 'reveal'});
check('revealing a name question outlines its key', r.state.revealed && expected(r.state).switches.length === 1);
r = run(r.state, press(want(r.state)));
check('a revealed find is not a first try', r.state.results[1].first === false && r.state.firstTries === 1);
const make = startLesson(octLesson, oct, {index: octLesson.steps.length - 1});
check('a phrase in a two-hand lesson may use both hands', make.allowed.length === 16 && make.allowed.some(id => id.startsWith('L')) && make.allowed.some(id => id.startsWith('R')));

// ---- Hints, replays and unaided attempts ----------------------------------------------------------------------------
const hl = byId['higher-and-lower'], hm = lessonMap(hl);
state = startLesson(hl, hm, {index: hl.steps.findIndex(s => s.id === 'climb-up')});
const climb = [60, 62, 64].map(k => press(k));
check('a replay shows the keys while the hint still does', replayShows(state));
r = run(state, ...climb, ...climb);
check('after two clean reps the hint names the finger only, and a replay is heard, not shown', r.state.hint === 2 && !replayShows(r.state));
r = run(r.state, {type: 'replay'}, ...climb);
check('a replay is counted', r.state.replays === 1 && r.state.hint === 3);
r = run(r.state, ...climb);
check('a clean rep at the unaided level is counted as unaided', r.state.stepDone && r.state.unaided === 1 && r.state.firstTries === 4, JSON.stringify({u: r.state.unaided, f: r.state.firstTries}));
const result = r.effects.find(e => e.type === 'step-done').result;
check('the step result keeps unaided attempts and replays', result.unaided === 1 && result.replays === 1);
const progress = recordStep(readProgress(null), hl, hl.steps.findIndex(s => s.id === 'climb-up'), result, '2026-12-13');
check('progress records unaided attempts and replays, and still no key log', progress.lessons['higher-and-lower'].steps['climb-up'].unaided === 1
  && progress.lessons['higher-and-lower'].steps['climb-up'].replays === 1 && !/"(keys?|audio|events|code)"\s*:/.test(JSON.stringify(progress)));
r = run(state, ...climb, ...climb, press(65));
check('a slip at the finger-name level brings one hint back', r.state.hint === 1 && r.state.unaided === 0);
r = run(r.state, {type: 'again'});
check('practise again restarts the step with every hint back', r.state.reps === 0 && r.state.hint === 0 && r.state.index === state.index && r.effects[0].tone === 'info');

// ---- Recognition: choose ---------------------------------------------------------------------------------------------
state = startLesson(hl, hm, {index: hl.steps.findIndex(s => s.kind === 'choose'), seed: 5});
const ch = hl.steps[state.index];
check('a recognition round deals every item', state.order.length === ch.count && new Set(state.order).size === ch.pool.length);
check('a recognition question expects no key and lights nothing', !expected(state).switches.length && question(state).length === 2);
check('an answer before the question is heard is ignored', step(state, {type: 'answer', answer: state.answer}).state === state);
const other = s => ch.options.find(o => o.id !== s.answer).id;
r = run(state, {type: 'ask'}, {type: 'answer', answer: other(state)});
check('a wrong answer is a miss and is marked', r.state.judged === 'miss' && r.state.chosen === other(state) && r.state.tries === 1);
r = run(r.state, {type: 'ask'});
check('hearing it again is counted as a replay', r.state.replays === 1);
r = run(r.state, {type: 'reveal'});
check('revealing names the answer', r.state.revealed && r.effects[0].text.includes(ch.options.find(o => o.id === r.state.answer).label));
r = run(r.state, {type: 'answer', answer: r.state.answer});
check('the revealed answer does not count as recognised', r.state.question === 1 && r.state.firstTries === 0 && !r.state.asked);
for (let i = 1; i < ch.count; i++) r = run(r.state, {type: 'ask'}, {type: 'answer', answer: r.state.answer});
check('the round ends with its first-try count', r.state.stepDone && r.state.firstTries === ch.count - 1 && /recognised on the first try/.test(r.effects.at(-2).text));
const again = run(r.state, {type: 'again'}).state;
check('a new round deals again from a new seed', !again.stepDone && again.question === 0 && again.seed !== r.state.seed);

// ---- By ear with a context, and intervals together ----------------------------------------------------------------------
const fi = byId['first-intervals'], fm = lessonMap(fi);
const ctxStep = fi.steps.find(s => s.context);
const events = questionEvents(ctxStep, {notes: [5]});
check('a question with a context plays home first, then the note after a rest', events.length === 2 && events[0].notes[0].degree === 1 && events[1].at === 1.5);
state = startLesson(fi, fm, {index: fi.steps.indexOf(ctxStep), seed: 9});
r = run(state, {type: 'ask'}, press(60));
check('the context note is not the answer', r.state.judged === 'miss');
const both = fi.steps.find(s => s.id === 'play-both');
state = startLesson(fi, fm, {index: fi.steps.indexOf(both), seed: 9});
const [lo, hi] = state.target.keys[0];
r = run(state, {type: 'ask'}, {type: 'press', key: lo, held: [lo]});
check('an interval together waits for both notes', r.state.judged === 'match' && r.state.question === 0);
r = run(r.state, {type: 'press', key: hi, held: [lo, hi]});
check('holding both finds it by ear', r.state.question === 1 && r.state.firstTries === 1);

// ---- Unplayable targets block their step, never shrink it -------------------------------------------------------------
const rightOnly = splitLayout();
rightOnly.keys = rightOnly.keys.filter(k => k.hand !== 'left'); rightOnly.id = 'right-only';
const ro = lessonMap(octLesson, rightOnly);
state = startLesson(octLesson, ro, {index: octLesson.steps.findIndex(s => s.id === 'left-hand')});
check('a demonstration in a missing hand says so', unreachable(state).some(t => /left hand/.test(t)));
state = startLesson(octLesson, ro, {index: octLesson.steps.findIndex(s => s.id === 'find-the-height')});
check('one unplayable item blocks the whole by-ear step', unreachable(state).length > 0 && !expected(state).switches.length);
check('a blocked question is never judged', step(state, press(60)).state.judged === null);
r = run(state, {type: 'skip'});
check('a blocked step can be skipped and is recorded as skipped', r.state.step === octLesson.steps[octLesson.steps.findIndex(s => s.id === 'find-the-height') + 1].id && r.effects.some(e => e.type === 'step-done' && e.result.skipped));
const noPinky = splitLayout();
noPinky.keys = noPinky.keys.filter(k => !(k.hand === 'right' && k.finger === 'pinky')); noPinky.id = 'no-right-pinky';
state = startLesson(fi, lessonMap(fi, noPinky), {index: fi.steps.findIndex(s => s.kind === 'choose')});
check('a recognition step with an unplayable item is blocked too', unreachable(state).length > 0 && step(state, {type: 'ask'}).state.asked === false);
check('practise again is refused on a blocked step', step(state, {type: 'again'}).state === state);
check('the split layout plays the whole octave lesson', octLesson.steps.every((s, i) => !unreachable(startLesson(octLesson, lessonMap(octLesson, splitLayout()), {index: i})).length));

// ---- A changed mapping re-resolves the current step ---------------------------------------------------------------
state = startLesson(hl, hm, {index: hl.steps.findIndex(s => s.id === 'climb-up')});
r = run(state, press(60), press(62));
const moved = remapLesson(r.state, lessonMap(hl, LYNX_V4, {root: 7}));
check('a changed mapping restarts the step through the new mapping', moved.pos === 0 && moved.target.keys.map(k => k[0]).join() === '67,69,71' && moved.index === state.index);
check('a complete lesson only takes the new mapping', remapLesson({...state, complete: true}, oct).complete === true);

const failed = results.filter(r => !r.ok);
if (json) console.log(JSON.stringify({passed: results.length - failed.length, failed: failed.length, results}, null, 2));
else {
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.ok ? '' : ` — ${r.detail}`}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
}
process.exit(failed.length ? 1 : 0);
