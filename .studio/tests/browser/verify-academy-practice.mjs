// SPDX-License-Identifier: GPL-3.0-or-later
// Qualification of the Academy's adaptive practice (issue 111): the pure scheduler and skill record of
// academy-practice.js and the runner's first-pass flag it relies on.
//   node .studio/tests/browser/verify-academy-practice.mjs [--json]
// Items from every lesson and their three skills; guided lesson practice never counting as learned; independent checks
// on two different days; the gaps, early successes and misses; deterministic plans; a missed day and a long break;
// reset; weaker items recurring more often than secure ones in a simulated month; transfer to unpractised keys; mixing
// and interleaving; assistance removed again after help; every item playable as a practice step on the LYNX v4 and the
// synthetic split layout in every key a check can use; the session result read back; export and import; purity.
import {DEFAULT_SETTINGS, FALLBACK_SCALES, mapLayout} from '../../mia-ui/keyboard-model.js';
import {LYNX_V4} from '../../mia-ui/lynx-v4-layout.js';
import {splitLayout} from './keyboard-fixtures.mjs';
import {controlOf} from '../../mia-ui/pitch-shape.js';
import {LESSONS} from '../../mia-ui/academy-lessons.js';
import {validateLesson, lessonSettings, startLesson, step, unreachable, readProgress, currentStep, PRACTISED} from '../../mia-ui/academy-model.js';
import {SKILLS, GAPS, TRANSFER_ROOTS, SESSION_SIZE, dayNumber, dayString, addDays, skillOf, catalogue, readSkills, recordGuided, recordCheck,
  outcomeOf, status, isDue, transferred, summary, weakest, checkRoot, modeOf, planSession, helpSession, sessionLesson, exportProgress,
  importProgress, EXPORT_FORMAT} from '../../mia-ui/academy-practice.js';
import {readFileSync} from 'node:fs';

const json = process.argv.includes('--json');
const results = [];
const check = (name, ok, detail = '') => results.push({name, ok: Boolean(ok), detail: ok ? '' : String(detail)});
const throws = (fn, pattern) => { try { fn(); return false; } catch (error) { return pattern.test(error.message); } };
const SCALES = [...FALLBACK_SCALES];
const lessons = LESSONS.map(l => validateLesson(l));
const items = catalogue(lessons);
const byId = id => items.find(i => i.id === id);
const D0 = '2026-12-13';
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---- Days and items ----------------------------------------------------------------------------------------------
check('days count across months and leap years', addDays('2028-02-28', 1) === '2028-02-29' && addDays('2026-12-31', 1) === '2027-01-01' && dayString(dayNumber(D0)) === D0);
check('a malformed day is refused', throws(() => dayNumber('13.12.2026'), /not a day/));
check('every imitate, by-ear and choose step of every lesson is one item, and nothing else',
  items.length === lessons.reduce((n, l) => n + l.steps.filter(s => ['imitate', 'by-ear', 'choose'].includes(s.kind)).length, 0), items.length);
const counts = Object.fromEntries(SKILLS.map(s => [s, items.filter(i => i.skill === s).length]));
check('the three skills are tracked apart and each has items', SKILLS.every(s => counts[s] > 0), JSON.stringify(counts));
check('imitation and finding by name are finding keys; by ear is playing what you hear; choosing is naming it',
  skillOf({kind: 'imitate'}) === 'keys' && skillOf({kind: 'by-ear', cue: 'name'}) === 'keys' && skillOf({kind: 'by-ear', cue: 'sound'}) === 'ear'
  && skillOf({kind: 'choose'}) === 'concept' && skillOf({kind: 'listen'}) === null && skillOf({kind: 'make'}) === null);
check('an item learned in its step\'s own key keeps that key (G in the progression lesson)', byId('chord-progressions/in-g').root === 7 && byId('sound-and-keys/find-home').root === 0);

// ---- Guided and independent ------------------------------------------------------------------------------------
const home = byId('sound-and-keys/find-home'), climb = byId('sound-and-keys/fingers-up'), ear = byId('sound-and-keys/which-finger');
let sk = recordGuided({}, home, D0);
check('a lesson step is guided practice, due the next day', status(sk[home.id]) === 'guided' && sk[home.id].due === addDays(D0, 1) && !isDue(sk[home.id], D0) && isDue(sk[home.id], addDays(D0, 1)));
let many = {};
for (let d = 0; d < 10; d++) many = recordGuided(many, home, addDays(D0, d));
check('lesson success on many days alone never counts as learned', status(many[home.id]) === 'guided' && many[home.id].guided.length === 6, JSON.stringify(many[home.id]));
check('repeating a lesson does not push the item back', many[home.id].due === addDays(D0, 1));
const ok = {ok: true, help: false}, miss = {ok: false, help: false}, help = {ok: false, help: true};
sk = recordCheck(sk, home, ok, addDays(D0, 1), 0);
check('one independent success: learning, next due after the first gap', status(sk[home.id]) === 'learning' && sk[home.id].due === addDays(D0, 2) && sk[home.id].gap === 1, JSON.stringify(sk[home.id]));
const again = recordCheck(sk, home, ok, addDays(D0, 1), 0);
check('a second success on the same day is evidence but neither a second day nor a second gap', status(again[home.id]) === 'learning' && again[home.id].due === addDays(D0, 2) && again[home.id].gap === 1);
sk = recordCheck(sk, home, ok, addDays(D0, 2), 0);
check('independent successes on two different days: learned', status(sk[home.id]) === 'learned' && sk[home.id].due === addDays(D0, 5) && sk[home.id].gap === 2, JSON.stringify(sk[home.id]));
const early = recordCheck(sk, home, ok, addDays(D0, 3), 7);
check('an early success counts but does not move the gap or the due day', early[home.id].due === addDays(D0, 5) && early[home.id].gap === 2 && early[home.id].checks.length === 3);
check('an early success in another key counts as transfer', transferred(early[home.id], home) && !transferred(sk[home.id], home));
let gaps = recordGuided({}, home, D0), d = addDays(D0, 1);
const seen = [];
for (let n = 0; n < 7; n++) { gaps = recordCheck(gaps, home, ok, d, 0); seen.push(between(d, gaps[home.id].due)); d = gaps[home.id].due; }
function between(a, b) { return dayNumber(b) - dayNumber(a); }
check('gaps expand 1, 3, 7, 14, 30 days and stay at 30', same(seen, [1, 3, 7, 14, 30, 30, 30]), seen);
const slip = recordCheck(sk, home, miss, addDays(D0, 5), 7);
check('a miss after learning: slipping, two gaps back, due tomorrow, one lapse', status(slip[home.id]) === 'slipping' && slip[home.id].gap === 0
  && slip[home.id].due === addDays(D0, 6) && slip[home.id].lapses === 1, JSON.stringify(slip[home.id]));
check('a slipping item recalled again is learned again', status(recordCheck(slip, home, ok, addDays(D0, 6), 0)[home.id]) === 'learned');
const helped = recordCheck(slip, home, help, addDays(D0, 5), 0);
check('going over it with help is recorded but never counts and never moves the schedule', status(helped[home.id]) === 'slipping'
  && helped[home.id].due === slip[home.id].due && helped[home.id].gap === slip[home.id].gap && helped[home.id].checks.at(-1).help);

// ---- Outcomes and the runner's first pass ----------------------------------------------------------------------
const recall = {mode: 'recall'}, fade = {mode: 'fade'}, round = {mode: 'round'};
check('an imitation counts only when its first pass was clean from memory', outcomeOf(recall, {kind: 'imitate', first: true}).ok
  && !outcomeOf(recall, {kind: 'imitate', first: false}).ok && !outcomeOf(fade, {kind: 'imitate', first: false, unaided: 1}).ok && outcomeOf(fade, {kind: 'imitate'}).help);
check('a round counts with at least four in five on the first try', outcomeOf(round, {kind: 'by-ear', firstTries: 3, count: 3}).ok
  && !outcomeOf(round, {kind: 'choose', firstTries: 3, count: 4}).ok && outcomeOf(round, {kind: 'choose', firstTries: 4, count: 4}).ok
  && outcomeOf(round, {kind: 'choose', firstTries: 2, count: 4}).got === 2);
check('a skipped step records nothing; a go-over is help', outcomeOf(recall, {kind: 'imitate', skipped: true}) === null && outcomeOf({mode: 'help'}, {kind: 'by-ear', firstTries: 3, count: 3}).help);

const mapper = (layout = LYNX_V4) => settings => mapLayout(layout, {...DEFAULT_SETTINGS, ...settings}, SCALES);
const begin = (lesson, layout = LYNX_V4, index = 0) => { const mapFor = mapper(layout); return startLesson(lesson, mapFor(lessonSettings(lesson)), {seed: 5, index, mapFor}); };
const go = (state, ...events) => { let effects = []; for (const e of events) { const r = step(state, e); state = r.state; effects = effects.concat(r.effects); } return {state, effects}; };
// Plays the current part of an imitation or a by-ear question right (every note held together for a chord).
const playPart = state => { const keys = state.target.keys[state.target.kind === 'sequence' ? state.pos : 0]; let r = {state, effects: []};
  keys.forEach((k, i) => { const x = go(r.state, {type: 'press', key: k, held: keys.slice(0, i + 1)}); r = {state: x.state, effects: r.effects.concat(x.effects)}; }); return r; };
// Finishes the current step right, or with one slip first when `slipFirst`.
function solve(state, {slipFirst = false} = {}) {
  let effects = [];
  const add = r => { state = r.state; effects = effects.concat(r.effects); };
  if (state.kind === 'predict') add(go(state, {type: 'answer', answer: currentStep(state).answer}));
  if (state.kind === 'move') {
    const {controls, goal} = currentStep(state);
    for (const key of controls) add(go(state, {type: 'set', key, value: controlOf(state.shape, key).values.find(value => value !== state.shape[key])}));
    for (const [key, value] of Object.entries(goal || {})) add(go(state, {type: 'set', key, value}));
  }
  if (!PRACTISED.includes(state.kind)) { add(go(state, {type: 'continue'})); return {state, effects}; }
  if (state.kind === 'choose') {
    for (let n = 0; !state.stepDone && n < 40; n++) {
      add(go(state, {type: 'ask'}));
      if (slipFirst && n === 0) { const wrong = currentStep(state).options.find(o => o.id !== state.answer).id; add(go(state, {type: 'answer', answer: wrong})); }
      add(go(state, {type: 'answer', answer: state.answer}));
    }
    return {state, effects};
  }
  if (state.kind === 'by-ear') add(go(state, {type: 'ask'}));
  if (slipFirst) add(go(state, {type: 'press', key: 1, held: [1]}));
  for (let n = 0; !state.stepDone && n < 400; n++) {
    if (state.kind === 'by-ear' && !state.asked) add(go(state, {type: 'ask'}));
    add(playPart(state));
  }
  return {state, effects};
}
const resultOf = effects => effects.find(e => e.type === 'step-done')?.result;
const one = planned => validateLesson(sessionLesson([planned]));
let st = begin(one({item: climb, reason: 'due', root: 0, mode: 'recall'}));
check('a practice imitation from memory starts with nothing outlined and asks one pass', st.hint === 3 && currentStep(st).repeat === 1 && currentStep(st).hint === 'recall');
let res = resultOf(solve(st).effects);
check('a clean first pass from memory is the runner\'s first = true', res?.first === true && outcomeOf({mode: 'recall'}, res).ok, JSON.stringify(res));
res = resultOf(solve(begin(one({item: climb, reason: 'due', root: 0, mode: 'recall'})), {slipFirst: true}).effects);
check('a slip on the first pass is first = false, even though the pass is then completed', res?.first === false && !outcomeOf({mode: 'recall'}, res).ok, JSON.stringify(res));
st = begin(one({item: climb, reason: 'due', root: 0, mode: 'fade'}));
res = resultOf(solve(st).effects);
check('with help the imitation starts with every key outlined, ends at no hint, and counts as help', st.hint === 0 && currentStep(st).repeat === 4 && res.unaided >= 1 && res.first === false && outcomeOf({mode: 'fade'}, res).help);
res = resultOf(solve(begin(one({item: ear, reason: 'due', root: 0, mode: 'round'}))).effects);
check('a practice round asks 3 or 4 questions and reports first tries', res.count === 3 && res.firstTries === 3 && outcomeOf({mode: 'round'}, res).ok, JSON.stringify(res));
res = resultOf(solve(begin(one({item: byId('higher-and-lower/which-way'), reason: 'due', root: 0, mode: 'round'})), {slipFirst: true}).effects);
check('a recognition round with a slip is reported as such, not as recognised', res.count === 4 && res.firstTries === 3 && !outcomeOf({mode: 'round'}, res).ok, JSON.stringify(res));
check('the lesson runner\'s own results gain the flag without changing the lesson record', !('first' in (readProgress({format: 'mia-academy-progress/1', lessons: {}}))));

// ---- The complete beginner path: every lesson, start to end, then practice ---------------------------------------
// Each lesson is played through the runner in order, from an empty record; every finished step is guided practice of
// its item; then a week of daily sessions with every check right.
let path = {}, pathDay = D0, unfinished = [];
for (const lesson of lessons) {
  let state = begin(lesson);
  for (let n = 0; n < 60 && !state.complete; n++) {
    const r = solve(state);
    for (const e of r.effects) if (e.type === 'step-done' && !e.result.skipped) { const item = byId(`${lesson.id}/${e.result.step}`); if (item) path = recordGuided(path, item, pathDay); }
    state = r.state;
    if (!state.complete && PRACTISED.includes(state.kind) && state.stepDone) {
      const x = go(state, {type: 'continue'});
      for (const e of x.effects) if (e.type === 'step-done' && !e.result.skipped) { const item = byId(`${lesson.id}/${e.result.step}`); if (item) path = recordGuided(path, item, pathDay); }
      state = x.state;
    }
  }
  if (!state.complete) unfinished.push(lesson.id);
}
check('the complete path: every lesson runs from its first step to complete on the LYNX v4', !unfinished.length, unfinished);
check('every item of every lesson is met on the way, all with help only', items.every(i => status(path[i.id]) === 'guided'), items.filter(i => !path[i.id]).map(i => i.id));
let week = path;
for (let n = 1; n <= 7; n++) {
  const dayN = addDays(D0, n);
  for (const p of planSession(week, items, dayN)) {
    const lesson = validateLesson(sessionLesson([p]));
    const r = solve(begin(lesson));
    week = recordCheck(week, p.item, outcomeOf(p, resultOf(r.effects)), dayN, p.root);
  }
}
const weekSummary = summary(week, items, addDays(D0, 7));
check('a week of daily sessions played right through the runner turns help into independent evidence; nothing is called learned before two days of it',
  SKILLS.reduce((n, s) => n + weekSummary[s].learning + weekSummary[s].learned, 0) >= 30 && SKILLS.every(s => weekSummary[s].slipping === 0), JSON.stringify(weekSummary));

// ---- Assistance removed gradually ------------------------------------------------------------------------------
let a = recordGuided({}, climb, D0);
check('an imitation is asked from memory at first', modeOf(climb, a[climb.id]) === 'recall');
a = recordCheck(a, climb, miss, addDays(D0, 1), 0);
check('after a missed check it is asked once with help (every key outlined, fading)', modeOf(climb, a[climb.id]) === 'fade');
a = recordCheck(a, climb, help, addDays(D0, 2), 0);
check('after the helped pass it is asked from memory again', modeOf(climb, a[climb.id]) === 'recall');
check('questions are always a round', modeOf(ear, a[ear.id]) === 'round');

// ---- Plans ---------------------------------------------------------------------------------------------------------
const met = (lessonIds, day = D0) => { let s = {}; for (const i of items.filter(x => lessonIds.includes(x.lesson.id))) s = recordGuided(s, i, day); return s; };
check('nothing met: nothing to plan', planSession({}, items, D0).length === 0);
const first = met(['sound-and-keys']);
check('on the lesson\'s day nothing is due yet', items.every(i => !isDue(first[i.id], D0)) && summary(first, items, D0).keys.due === 0);
const p1 = planSession(first, items, addDays(D0, 1)), p1b = planSession(first, items, addDays(D0, 1));
check('the next day the lesson\'s items are due and planned', p1.length === 3 && p1.every(p => p.reason === 'due'), JSON.stringify(p1.map(p => p.item.id)));
check('a plan is deterministic for the same record and day', same(p1.map(p => [p.item.id, p.root, p.mode]), p1b.map(p => [p.item.id, p.root, p.mode])));
check('first checks are in the key the item was learned in', p1.every(p => p.root === p.item.root));
check('practising anyway on the lesson\'s day plans the same items as review', planSession(first, items, D0).every(p => p.reason === 'review') && planSession(first, items, D0).length === 3);
const wide = met(lessons.map(l => l.id));
const pw = planSession(wide, items, addDays(D0, 1));
check('a session holds at most six items', pw.length === SESSION_SIZE);
const adjacent = pw.slice(1).filter((p, i) => p.item.lesson.id === pw[i].item.lesson.id).length;
check('a session interleaves: no lesson twice in a row', adjacent === 0, pw.map(p => p.item.id));
check('and changes skill between neighbouring items where it can', pw.slice(1).filter((p, i) => p.item.skill === pw[i].item.skill).length <= 2, pw.map(p => p.item.skill));
// A recently missed item comes first, then the most overdue relative to its gap.
let pr = met(['sound-and-keys', 'higher-and-lower']);
pr = recordCheck(pr, byId('higher-and-lower/climb-down'), miss, addDays(D0, 1), 0);
const pp = planSession(pr, items, addDays(D0, 2));
check('a missed item is planned first the next day', pp[0].item.id === 'higher-and-lower/climb-down' && pp[0].mode === 'fade', pp.map(p => p.item.id));
// Neighbours: a due item brings unlearned items of its own lesson along.
let nb = met(['major-and-minor-chords']);
for (const i of items.filter(x => x.lesson.id === 'major-and-minor-chords')) nb[i.id] = {...nb[i.id], due: addDays(D0, 9)};
nb[byId('major-and-minor-chords/which-colour').id].due = addDays(D0, 1);
const pn = planSession(nb, items, addDays(D0, 1));
check('a due item comes with not-yet-learned neighbours from its own lesson (confusable material mixed)', pn[0].reason === 'due' || pn.some(p => p.reason === 'due'),
  pn.map(p => `${p.item.id}:${p.reason}`));
check('the neighbours are from the same lesson', pn.filter(p => p.reason === 'neighbour').every(p => p.item.lesson.id === 'major-and-minor-chords') && pn.some(p => p.reason === 'neighbour'));

// ---- A missed day and a long break -------------------------------------------------------------------------------
const before = met(lessons.map(l => l.id));
const later = addDays(D0, 40);
const back = planSession(before, items, later);
check('after a 40-day break nothing is deleted or downgraded', Object.keys(before).length === items.length && items.every(i => status(before[i.id]) === 'guided'));
check('every item met is due, and a session still takes six', summary(before, items, later).keys.due + summary(before, items, later).ear.due + summary(before, items, later).concept.due === items.length && back.length === 6);
let walk = before, rounds = 0;
for (let n = 0; n < 20 && planSession(walk, items, addDays(later, n)).some(p => p.reason === 'due'); n++) {
  for (const p of planSession(walk, items, addDays(later, n))) walk = recordCheck(walk, p.item, ok, addDays(later, n), p.root);
  rounds++;
}
check('the backlog clears a session a day, without a flood and without a penalty', rounds >= Math.ceil(items.length / 6) - 1 && rounds <= 20, rounds);
const skipped = recordCheck(met(['sound-and-keys']), home, ok, addDays(D0, 1), 0);
check('a missed session keeps the item due on later days', isDue(skipped[home.id], addDays(D0, 9)) && status(skipped[home.id]) === 'learning');

// ---- Reset ----------------------------------------------------------------------------------------------------------
const cleared = readProgress(null);
check('clearing gives an empty record: no lesson, no item, nothing to plan', same(cleared, {format: 'mia-academy-progress/1', lessons: {}})
  && planSession(readSkills(cleared.skills), items, D0).length === 0 && summary(readSkills(cleared.skills), items, D0).keys.met === 0);
check('after a reset, a lesson starts the schedule again from the next day', planSession(recordGuided(readSkills(cleared.skills), home, later), items, addDays(later, 1)).length === 1);

// ---- Weaker skills recur; secure ones are tested in unfamiliar keys ------------------------------------------------
// A simulated month: every lesson met on day 0, one practice session a day; the learner always misses one item and
// succeeds on the rest.
const WEAK = 'first-intervals/third-together';
let sim = met(lessons.map(l => l.id)), shown = {}, transfer = [];
for (let n = 1; n <= 30; n++) {
  const dayN = addDays(D0, n);
  for (const p of planSession(sim, items, dayN)) {
    shown[p.item.id] = (shown[p.item.id] || 0) + 1;
    if (p.root !== p.item.root) transfer.push(p);
    const outcome = p.item.id === WEAK ? (p.mode === 'fade' ? help : miss) : ok;
    sim = recordCheck(sim, p.item, outcome, dayN, p.root);
  }
}
const learnedNow = items.filter(i => status(sim[i.id]) === 'learned');
const others = items.filter(i => i.id !== WEAK).map(i => shown[i.id] || 0);
check('the weak item recurs more often than any secure one', shown[WEAK] > Math.max(...others), `${shown[WEAK]} vs ${Math.max(...others)}`);
check('the weak item never becomes learned and is listed first as coming back more often', status(sim[WEAK]) !== 'learned' && weakest(sim, items)[0].id === WEAK);
check('most items become learned over the month', learnedNow.length >= items.length * 0.8, `${learnedNow.length}/${items.length}`);
check('every item met comes back within the month (older concepts are revisited)', items.every(i => shown[i.id] >= 2), items.filter(i => !(shown[i.id] >= 2)).map(i => i.id));
check('items recalled on an earlier day are checked in keys they were not learned in', transfer.length > 20 && transfer.every(p => TRANSFER_ROOTS.includes(p.root) && p.root !== p.item.root), transfer.length);
check('transfer successes show per skill', SKILLS.every(s => summary(sim, items, addDays(D0, 30))[s].transferred > 0), JSON.stringify(summary(sim, items, addDays(D0, 30))));
const tr = checkRoot(home, sim[home.id], addDays(D0, 31), 3);
check('a transfer key avoids keys the item already succeeded in while one is left',
  !sim[home.id].checks.filter(c => c.ok).map(c => c.root).includes(tr) || new Set(sim[home.id].checks.filter(c => c.ok).map(c => c.root)).size >= TRANSFER_ROOTS.length - 1, tr);
check('the first independent check is in the home key, the next in another', checkRoot(home, recordGuided({}, home, D0)[home.id], addDays(D0, 1)) === 0
  && checkRoot(home, recordCheck(recordGuided({}, home, D0), home, ok, addDays(D0, 1), 0)[home.id], addDays(D0, 2)) !== 0);

// ---- Every item playable as a practice step in every key -----------------------------------------------------------
const problems = [];
for (const layout of [LYNX_V4, splitLayout()]) {
  for (const item of items) for (const root of [...new Set([item.root, ...TRANSFER_ROOTS])]) {
    for (const mode of item.step.kind === 'imitate' ? ['recall', 'fade'] : ['round']) {
      let lesson;
      try { lesson = validateLesson(sessionLesson([{item, reason: 'due', root, mode}])); } catch (error) { problems.push(`${item.id} ${root} ${mode}: ${error.message}`); continue; }
      const state = begin(lesson, layout);
      if (unreachable(state).length) problems.push(`${layout.id} ${item.id} in ${root}: ${unreachable(state).join('; ')}`);
      else if (state.settings.root !== root || state.settings.scale !== (item.step.tonal?.scale ?? item.lesson.tonal.scale)) problems.push(`${item.id}: settings ${JSON.stringify(state.settings)}`);
      else if (layout === LYNX_V4 && root === TRANSFER_ROOTS[0]) { const r = resultOf(solve(state).effects); if (!r || r.skipped) problems.push(`${item.id}: not completed`); }
    }
  }
}
check('every item validates and plays as a practice step in its key and every transfer key, on the LYNX v4 and the split layout', !problems.length, problems.slice(0, 4));
const session = validateLesson(sessionLesson(pw));
check('a whole session is one valid lesson, its steps in order, with the explanations copied', session.steps.length === pw.length
  && session.steps.every((s, i) => session.texts[s.explain] === pw[i].item.lesson.texts[pw[i].item.step.explain]));
check('a session asks only steps that practise', session.steps.every(s => ['imitate', 'by-ear', 'choose'].includes(s.kind)));
const hs = helpSession(pw.slice(0, 2));
check('going over missed items is asked with help, in their own key', hs.every(p => p.mode === 'help' && p.reason === 'again' && p.root === p.item.root)
  && validateLesson(sessionLesson(hs)).steps.filter(s => s.kind === 'imitate').every(s => s.hint === 'fade'));

// ---- The record in the browser, export and import -------------------------------------------------------------------
const stored = {format: 'mia-academy-progress/1', lessons: {'sound-and-keys': {version: 1, reached: 2, steps: {}}}, skills: sim};
const read = readProgress(JSON.parse(JSON.stringify(stored)));
check('the progress record keeps the skill record across a reload', same(readSkills(read.skills), sim));
check('a record without skills (from A1–A3) reads as before', same(readProgress({format: 'mia-academy-progress/1', lessons: {}}), {format: 'mia-academy-progress/1', lessons: {}}));
const junk = readSkills({'bad id': {}, 'a/b': {guided: ['x', D0], checks: [{day: D0, ok: 'yes'}, {day: D0, ok: true, root: 99}], gap: 99, due: 'soon', lapses: -1}});
check('a damaged skill record is cleaned, never trusted', same(Object.keys(junk), ['a/b']) && same(junk['a/b'].guided, [D0]) && junk['a/b'].checks.length === 1
  && junk['a/b'].checks[0].root === null && junk['a/b'].gap === GAPS.length - 1 && junk['a/b'].due === null && junk['a/b'].lapses === 0);
check('readSkills of nothing is empty', same(readSkills(null), {}) && same(readSkills([]), {}));
const exported = JSON.parse(JSON.stringify(exportProgress(stored, D0)));
const imported = importProgress(exported, readProgress);
check('export and import round-trip the lessons and the skills', exported.format === EXPORT_FORMAT && same(imported.lessons, stored.lessons) && same(imported.skills, sim));
check('import refuses anything else', throws(() => importProgress({format: 'other'}, readProgress), /not an exported/) && throws(() => importProgress(null, readProgress), /not an exported/));

// ---- Purity ---------------------------------------------------------------------------------------------------------
const source = readFileSync(new URL('../../mia-ui/academy-practice.js', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '');
check('the scheduler has no imports, storage, clock, randomness or requests',
  !/^\s*import\b/m.test(source) && !/\b(fetch|localStorage|document|window|Date\.now|Math\.random|new Date\(\))/.test(source));
check('it names no accuracy, probability or streak', !/accuracy|probabil|streak|points|badge/i.test(source));

const failed = results.filter(r => !r.ok);
if (json) console.log(JSON.stringify({passed: results.length - failed.length, failed: failed.length, results}, null, 2));
else {
  for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.ok ? '' : ` — ${r.detail}`}`);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
}
process.exit(failed.length ? 1 : 0);
