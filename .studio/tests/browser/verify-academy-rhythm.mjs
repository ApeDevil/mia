// SPDX-License-Identifier: GPL-3.0-or-later
import {readFileSync} from 'node:fs';
import {BEAT_CONTROLS, DRUMS, beatOf, changeBeat, cycleOfBeat, evenStrokes, patternDifference, placeOf, rhythmOf, strokesOf, tempoDifference, timingOfBeat, validateBeat} from '../../mia-ui/lesson-beat.js';
import {RHYTHM_SURFACE, startRhythmLesson, stepRhythm, validateRhythmLesson} from '../../mia-ui/academy-rhythm-model.js';
import {currentStep, currentTarget, picturesSeen} from '../../mia-ui/academy-loop-model.js';
import {RHYTHM_LESSONS} from '../../mia-ui/academy-rhythm-lessons.js';
import {KEPT_BEATS, KEPT_BEATS_FORMAT, KEPT_BEATS_LIMIT} from '../../mia-ui/kept-beats.js';
import {circleMarkup, stepAtPoint} from '../../mia-ui/rhythm-surface.js';
import {rowPicture, shapeMarkup, timePicture} from '../../mia-ui/rhythm-pictures.js';
import {readProgress, recordStep, recordComplete} from '../../mia-ui/academy-model.js';

const results = [];
const check = (name, ok, detail = '') => results.push({name, ok: Boolean(ok), detail: typeof detail === 'string' ? detail : JSON.stringify(detail)});
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const throws = (fn, pattern) => { try { fn(); return false; } catch (error) { return pattern.test(error.message); } };
const DAY = '2026-12-23';

check('three strokes spread over eight steps leave gaps of 3 + 3 + 2', same(evenStrokes(3, 8), [0, 3, 6]));
check('five strokes over eight steps leave gaps of one and two', same(evenStrokes(5, 8), [0, 2, 4, 5, 7]));
check('four strokes over eight steps are a square', same(evenStrokes(4, 8), [0, 2, 4, 6]));
check('a turned pattern keeps its strokes and moves its start', same(evenStrokes(3, 8, 2), [0, 2, 5]));
check('every spread has the strokes it was asked for', Array.from({length: 16}, (_, n) => n + 1).every(n => Array.from({length: n}, (_, k) => k + 1).every(k => evenStrokes(k, n, n - 1).length === k)));

const hat = {sound: 'hat', steps: 8, hits: [0, 2, 4, 6], edit: true};
const beat = beatOf(null, {tempo: 120, parts: [{sound: 'kick', steps: 4, hits: [2], accents: [0]}, hat]});
check('one bar of 4/4 at 120 lasts two seconds', Math.abs(cycleOfBeat(beat).seconds - 2) < 1e-9);
check('strokes fall on their exact fraction of the bar', same(timingOfBeat(beat).events.filter(e => e.ring === 1).map(e => e.seconds), [0, 0.5, 1, 1.5]));
check('a tap adds a stroke and the same tap takes it away', same(strokesOf(changeBeat(beat, 'strokes', {part: 1, step: 1}).parts[1]), [0, 1, 2, 4, 6])
  && same(changeBeat(changeBeat(beat, 'strokes', {part: 1, step: 1}), 'strokes', {part: 1, step: 1}).parts[1].cells, beat.parts[1].cells));
check('a part that is not the learner’s stays as it is', changeBeat(beat, 'strokes', {part: 0, step: 1}) === beat && changeBeat(beat, 'steps', {part: 0, value: 7}) === beat);
check('any part can be muted, and a muted part is not heard', timingOfBeat(changeBeat(beat, 'mute', {part: 0})).events.every(e => e.ring === 1));
check('new steps keep the strokes that still fall on one', same(strokesOf(changeBeat(beat, 'steps', {part: 1, value: 4}).parts[1]), [0, 1, 2, 3]));
check('a tempo outside the scale is held at its end', changeBeat(beat, 'tempo', 999).tempo === 200 && changeBeat(beat, 'tempo', 1).tempo === 40);
check('an unknown sound, a stroke off the ring and a fifth part are refused', throws(() => beatOf(null, {parts: [{sound: 'gong', steps: 4}]}), /plays one of/)
  && throws(() => beatOf(null, {parts: [{sound: 'kick', steps: 4, hits: [4]}]}), /stroke/) && throws(() => beatOf(null, {parts: Array(5).fill(hat)}), /1 to 4/));
check('a beat survives being stored', same(validateBeat(JSON.parse(JSON.stringify(beat))), beat));
check('every drum is short enough to stay apart from the next beat', Object.values(DRUMS).every(d => d.sketch.length <= 0.3));
check('places are said as a musician counts them', same([placeOf(4, 2), placeOf(8, 3), placeOf(16, 5), placeOf(5, 1)], ['beat 3', 'the & of 2', 'the e of 2', 'step 2 of 5']));
check('patterns on different step counts are compared by where they sound', same(patternDifference({steps: 4, cells: ['hit', 'rest', 'hit', 'rest']}, {steps: 8, cells: ['hit', 'rest', 'rest', 'hit', 'hit', 'rest', 'rest', 'rest']}),
  {missing: [], extra: [3], wanted: 2, played: 3}));
check('a tempo within six percent is close, further off is said', tempoDifference(100, 105).close && !tempoDifference(100, 108).close && tempoDifference(100, 108).words === 'a little too fast' && tempoDifference(100, 60).words === 'too slow');

const lessons = RHYTHM_LESSONS.map(validateRhythmLesson);
check('seven rhythm lessons validate', lessons.length === 7);
const titles = new Set(lessons.map(l => l.id));
check('each lesson builds on an earlier one', lessons.every((l, i) => (i === 0 ? l.requires[0] === 'drum-bass-or-melody' : lessons.slice(0, i).some(earlier => earlier.id === l.requires[0]))) && titles.size === 7);

const partsMatter = ['strokes', 'steps', 'spread', 'turn'];
function solve(state) {
  const step = currentStep(state), target = currentTarget(state).beat;
  const events = [];
  target.parts.forEach((part, i) => {
    if (!part.edit) return;
    const own = state.beat.parts[i];
    for (const key of ['steps', 'spread', 'turn']) if (step.controls.includes(key) && part[key] !== null) events.push({type: 'set', key, value: {part: i, value: part[key]}});
    if (step.controls.includes('strokes')) part.cells.forEach((cell, s) => { if ((cell === 'rest') !== (own.cells[s] === 'rest')) events.push({type: 'set', key: 'strokes', value: {part: i, step: s}}); });
  });
  if (step.controls.includes('tempo')) events.push({type: 'set', key: 'tempo', value: target.tempo});
  return events;
}
for (const lesson of lessons) {
  let state = startRhythmLesson(lesson), progress = readProgress(null), kept = KEPT_BEATS.read(null);
  const spoken = [];
  const send = event => {
    const r = stepRhythm(state, event); state = r.state;
    for (const e of r.effects) {
      if (e.type === 'record') progress = recordStep(progress, lesson, e.index, e.result, DAY);
      if (e.type === 'complete') progress = recordComplete(progress, lesson, DAY);
      if (e.type === 'keep') kept = KEPT_BEATS.keep(kept, e.entry, DAY);
      if (e.type === 'feedback') spoken.push(e.text);
    }
  };
  check(`${lesson.id}: the steps follow hear, predict, move, name, match, make`, same(lesson.steps.map(s => s.kind), ['hear', 'predict', 'move', 'name', 'match', 'make']));
  check(`${lesson.id}: at least two pictures except beside the words, and at most three controls before the make step`, lesson.steps.every(s => (['name', 'predict'].includes(s.kind) || s.pictures.length >= 2) && (s.kind === 'make' || (s.controls || []).length <= 3)));
  check(`${lesson.id}: every text is used`, (() => {
    const used = new Set(['complete', ...lesson.steps.flatMap(s => [s.explain, s.reveal, ...(s.terms || []).map(t => t.text)])]);
    return Object.keys(lesson.texts).every(id => used.has(id)) && Boolean(lesson.texts.complete);
  })());
  for (const step of lesson.steps) {
    if (step.kind === 'hear') { send({type: 'continue'}); check(`${lesson.id}/${step.id}: waits for listening`, state.step === step.id); send({type: 'played'}); }
    if (step.kind === 'predict') { send({type: 'answer', answer: step.answer}); check(`${lesson.id}/${step.id}: judges the prediction`, state.right === true); }
    if (step.kind === 'move') {
      check(`${lesson.id}/${step.id}: the goal is not reached at the start`, !RHYTHM_SURFACE.reached(step.goal, step.start));
      if (step.controls.includes('mute')) { send({type: 'set', key: 'mute', value: {part: 0}}); send({type: 'set', key: 'mute', value: {part: 0}}); }
      if (step.goal.key === 'tempo') send({type: 'set', key: 'tempo', value: (step.goal.range[0] + step.goal.range[1]) / 2});
      else if (step.goal.key === 'strokes') step.start.parts[step.goal.part].cells.forEach((cell, s) => { if ((cell === 'rest') === step.goal.hits.includes(s)) send({type: 'set', key: 'strokes', value: {part: step.goal.part, step: s}}); });
      else {
        for (const key of step.controls) if (partsMatter.includes(key) && key !== step.goal.key) send({type: 'set', key, value: {part: step.goal.part, value: key === 'turn' ? 1 : 12}});
        send({type: 'set', key: step.goal.key, value: {part: step.goal.part, value: step.goal.value}});
      }
      check(`${lesson.id}/${step.id}: trying every control and reaching the goal finishes the step`, state.stepDone, state);
    }
    if (step.kind === 'match') for (const target of step.targets) {
      send({type: 'check'});
      check(`${lesson.id}/${step.id} ${target.name}: a beat that is off is said without naming the places`, !state.solved && /^Not yet: /.test(spoken.at(-1)) && !/ on (beat|the)/.test(spoken.at(-1)), spoken.at(-1));
      check(`${lesson.id}/${step.id} ${target.name}: the target is ${target.see}`, picturesSeen(state) === (target.see === 'hidden' ? 'hidden' : 'shown'));
      for (const event of solve(state)) send(event);
      send({type: 'check'});
      check(`${lesson.id}/${step.id} ${target.name}: rebuilding it solves it`, state.solved && !state.revealed, spoken.at(-1));
      if (!state.stepDone) send({type: 'next'});
    }
    if (step.kind === 'make') { send({type: 'keep', name: ''}); check(`${lesson.id}/${step.id}: the beat is kept with its lesson`, kept.beats[0]?.name === step.names[0] && kept.beats[0].origin.lesson === lesson.id); }
    send({type: 'continue'});
  }
  check(`${lesson.id}: the lesson completes and is recorded`, state.complete && progress.lessons[lesson.id].completed === DAY);
  let skipping = startRhythmLesson(lesson);
  for (let i = 0; i < lesson.steps.length; i++) skipping = stepRhythm(skipping, {type: 'skip'}).state;
  check(`${lesson.id}: every step can be skipped`, skipping.complete);
  let revealing = startRhythmLesson(lesson, {index: 4});
  revealing = stepRhythm(revealing, {type: 'reveal'}).state;
  check(`${lesson.id}: Show me shows the target and does not count as found`, revealing.solved && revealing.revealed && revealing.firstTries === 0 && RHYTHM_SURFACE.compare(currentTarget(revealing), revealing.beat, 1).ok);
}

const rebuild = lessons[1].steps[4];
const once = RHYTHM_SURFACE.compare(rebuild.targets[0], rebuild.start, 1).text, twice = RHYTHM_SURFACE.compare(rebuild.targets[0], rebuild.start, 2).text;
check('the first miss counts, the second names the places', once === 'Not yet: Kick: 2 strokes missing. Snare: 2 strokes missing.' && twice === 'Not yet: Kick is missing on beat 1 and beat 3. Snare is missing on beat 2 and beat 4.', {once, twice});
check('muting a part to listen does not make it wrong', RHYTHM_SURFACE.compare(rebuild.targets[0], changeBeat(rebuild.targets[0].beat, 'mute', {part: 0}), 1).ok);
const altered = change => { const copy = structuredClone(RHYTHM_LESSONS.find(l => l.id === 'even-and-uneven')); change(copy); return () => validateRhythmLesson(copy); };
check('a target the start already matches is refused', throws(altered(l => { l.steps[4].targets[0].beat = l.start; }), /already matched by the starting beat/));
check('an unknown control, picture or goal is refused', throws(altered(l => { l.steps[2].controls = ['pitch']; }), /unknown control/) && throws(altered(l => { l.steps[0].pictures = ['wave']; }), /unknown picture/)
  && throws(altered(l => { l.steps[2].goal = {key: 'tempo', range: [90, 100]}; }), /goal names one of its controls/));
check('strokes cannot be both tapped and spread in one step', throws(altered(l => { l.steps[2].controls = ['strokes', 'spread']; }), /either set one by one or spread/));

const partsOf = b => rhythmOf(b).rings.map((ring, i) => ({ring, kind: {id: b.parts[i].sound, label: b.parts[i].name}}));
const polyrhythm = lessons.find(l => l.id === 'two-against-each-other').steps[0].play[2].beat, cycle = cycleOfBeat(polyrhythm);
const circle = circleMarkup({cycle, rings: partsOf(polyrhythm), selectable: false, editable: i => i === 1, centre: shapeMarkup(partsOf(polyrhythm))});
check('only the learner’s steps are buttons', (circle.match(/role="button"/g) || []).length === 3 && (circle.match(/role="img"/g) || []).length === 4 && !circle.includes('data-beat="ring"'));
check('the shapes are a square and a triangle', [...circle.matchAll(/points="([^"]+)"/g)].map(m => m[1].split(' ').length).join() === '4,3');
check('a point on a ring finds its step and a point between rings none', stepAtPoint({x: 132, y: 0}, {index: 1, count: 2, steps: 4}) === 1 && stepAtPoint({x: 40, y: 0}, {index: 1, count: 2, steps: 4}) === -1);
check('the row draws every step of every part', (rowPicture({cycle, rings: partsOf(polyrhythm)}).match(/class="beat-step"/g) || []).length === 7);
const strokesIn = tempo => { const b = beatOf(null, {tempo, parts: [{sound: 'low', steps: 4, fill: true}]}); return (timePicture({timing: timingOfBeat(b), rings: partsOf(b)}).match(/rp-stroke/g) || []).length; };
check('the time line holds twice the strokes at twice the tempo', strokesIn(60) === 6 && strokesIn(120) === 12, [strokesIn(60), strokesIn(120)]);

const entry = {name: 'Loop', beat, lesson: lessons[0], step: 'your-pulse'};
const store = KEPT_BEATS.keep(KEPT_BEATS.read(null), entry, DAY);
check('a kept beat names its format, lesson and day', store.format === KEPT_BEATS_FORMAT && store.beats[0].origin.title === 'Pulse and tempo' && store.beats[0].day === DAY);
check('damaged kept beats are dropped and the rest stay', KEPT_BEATS.read({...store, beats: [{...store.beats[0], beat: {tempo: 5}}, store.beats[0]]}).beats.length === 1 && KEPT_BEATS.read({format: 'other'}).beats.length === 0);
check('the collection of beats is bounded', (() => { let full = KEPT_BEATS.read(null); for (let i = 0; i < KEPT_BEATS_LIMIT; i++) full = KEPT_BEATS.keep(full, entry, DAY); return throws(() => KEPT_BEATS.keep(full, entry, DAY), /holds 200 beats/); })());
check('every control the lessons use is one the beat knows', lessons.every(l => l.steps.every(s => (s.controls || []).every(key => BEAT_CONTROLS.includes(key)))));
check('no lesson text carries a dash that reads as an aside', RHYTHM_LESSONS.every(l => Object.values(l.texts).every(text => !/—|--/.test(text))));
check('the lesson data draws on no other module than its model', !/from '(?!\.\/academy-rhythm-model\.js)/.test(readFileSync(new URL('../../mia-ui/academy-rhythm-lessons.js', import.meta.url), 'utf8')));

const failed = results.filter(r => !r.ok);
for (const f of failed) console.log(`FAIL ${f.name} ${f.detail.slice(0, 400)}`);
console.log(`${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
