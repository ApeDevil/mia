// SPDX-License-Identifier: GPL-3.0-or-later
// Musical position of a Step (issue 192, program 189), without a browser: bar, beat, subdivision and spoken count for
// straight, triplet, multi-bar, coarse, compound and uneven grids; the Beat Maker's Step inspector and the Academy's
// counting lesson describing the same Step identically; and the lesson's grid validation. Run:
//   node .studio/tests/browser/verify-musical-position.mjs
import {gridOf, positionOf, subdivisionName, timeMap} from '../../mia-ui/musical-time.js';
import * as model from '../../mia-ui/beat-maker-model.js';
import {validateLesson} from '../../mia-ui/academy-model.js';
import {LESSONS} from '../../mia-ui/academy-lessons.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const grid = (steps, bars = 1, countsPerBar = 4, denominator = 4) => ({steps, bars, countsPerBar, denominator});
const at = (g, step) => positionOf(g, step - 1);

try {
  // ---- One straight 16-step bar of 4/4 ---------------------------------------------------------------------------
  const s16 = grid(16);
  check('16 steps in 4/4 are sixteenths', gridOf(s16).kind === 'subdivided' && gridOf(s16).per === 4 && gridOf(s16).name === 'sixteenths');
  check('step 5 is beat 2', at(s16, 5).bar === 1 && at(s16, 5).beat === 2 && at(s16, 5).onBeat && at(s16, 5).spoken === '2', JSON.stringify(at(s16, 5)));
  check('step 7 is the & of 2', at(s16, 7).beat === 2 && at(s16, 7).spoken === '& of 2' && same(at(s16, 7).subdivision, {index: 3, of: 4, name: 'sixteenths'}), JSON.stringify(at(s16, 7)));
  check('steps 6 and 8 are the e and the a of 2', at(s16, 6).spoken === 'e of 2' && at(s16, 8).spoken === 'a of 2');
  check('the whole bar is counted 1 e & a … 4 e & a', Array.from({length: 16}, (_, i) => positionOf(s16, i).label).join(' ') === '1 e & a 2 e & a 3 e & a 4 e & a');
  check('the beat\'s counting marks where the step is', same(at(s16, 7).counting, ['2', 'e', '&', 'a']) && at(s16, 7).countingAt === 2);
  check('the subdivision is said in words', at(s16, 7).detail === '3rd of 4 sixteenths in beat 2', at(s16, 7).detail);

  // ---- Triplets -----------------------------------------------------------------------------------------------------
  const t12 = grid(12);
  check('12 steps in 4/4 are eighth-note triplets', gridOf(t12).name === 'eighth-note triplets');
  check('triplet steps are counted 1 trip let', [4, 5, 6].map(n => at(t12, n).spoken).join() === '2,trip of 2,let of 2');
  check('a triplet step is never called an &', !Array.from({length: 12}, (_, i) => positionOf(t12, i).syllable).some(s => s === '&' || s === 'e' || s === 'a'));
  check('24 steps in 4/4 are sixteenth-note triplets; only exact halves and thirds get syllables',
    gridOf(grid(24)).name === 'sixteenth-note triplets' && at(grid(24), 2).spoken === null && at(grid(24), 3).spoken === 'trip of 1' && at(grid(24), 4).spoken === '& of 1');

  // ---- Several bars ----------------------------------------------------------------------------------------------
  const two = grid(16, 2);
  check('16 steps over two bars are eighths and count again from 1 in bar 2', gridOf(two).name === 'eighths'
    && at(two, 11).bar === 2 && at(two, 11).beat === 2 && at(two, 12).spoken === '& of 2' && at(two, 9).text === 'Bar 2 · beat 1', at(two, 9).text);
  check('4 steps over four bars are one step per bar, all on beat 1', gridOf(grid(4, 4)).kind === 'coarse'
    && [1, 2, 3, 4].every(n => at(grid(4, 4), n).bar === n && at(grid(4, 4), n).beat === 1 && at(grid(4, 4), n).onBeat));

  // ---- Unequal grids: no misleading labels ---------------------------------------------------------------------------
  const five = grid(5);
  check('5 steps across 4 beats are uneven', gridOf(five).kind === 'uneven' && gridOf(five).name === null);
  check('an uneven step between beats gets no syllable and no count, only its exact place', at(five, 3).spoken === null && at(five, 3).syllable === null
    && same(at(five, 3).offset, [3, 5]) && at(five, 3).label === '·' && /3\/5 of the way from beat 2 to beat 3/.test(at(five, 3).detail), at(five, 3).detail);
  check('an uneven step that lands on a beat is that beat', at(grid(6), 4).onBeat && at(grid(6), 4).spoken === '3' && /starts on beat 3/.test(at(grid(6), 4).detail));
  check('even a half beat in an uneven grid is not called &', at(grid(12, 2), 2).spoken === null && /2\/3 of the way/.test(at(grid(12, 2), 2).detail), at(grid(12, 2), 2).detail);
  check('3 against 4: steps 2 and 3 fall between beats', [2, 3].every(n => at(grid(3), n).spoken === null) && at(grid(3), 1).spoken === '1');
  check('every step of every grid up to 24 has a whole bar and beat in range', [1, 2, 3, 4].every(bars => [2, 3, 4, 6].every(n => Array.from({length: 24}, (_, k) => k + 1)
    .every(steps => Array.from({length: steps}, (_, i) => positionOf(grid(steps, bars, n), i)).every(p => p.bar >= 1 && p.bar <= bars && p.beat >= 1 && p.beat <= n
      && (p.spoken === null || p.onBeat || gridOf(grid(steps, bars, n)).kind === 'subdivided'))))));

  // ---- Other meters --------------------------------------------------------------------------------------------------
  check('in 6/8 the counted beat is an eighth, so 12 steps are sixteenths', gridOf(grid(12, 1, 6, 8)).name === 'sixteenths' && at(grid(12, 1, 6, 8), 4).spoken === '& of 2');
  check('8 steps over two bars of 3/4 (6 beats) are uneven', gridOf(grid(8, 2, 3)).kind === 'uneven');
  check('subdivision names follow the meter\'s note value', subdivisionName(2, 8) === 'sixteenths' && subdivisionName(3, 8) === 'sixteenth-note triplets' && subdivisionName(5, 4) === 'quintuplets');

  // ---- The Step inspector and the Academy say the same -------------------------------------------------------------
  const map = timeMap({schema_version: 2, tempo: 100, meter: '4/4', beats: 64});
  const c44 = model.cycleOf(map, 0, 1);
  const sixteen = model.ring({id: 'r1', steps: 16, hits: [0, 4, 6, 8, 12]});
  check('the Step inspector shows the shared position', same(model.stepFacts(sixteen, 6, c44).position, at(s16, 7)), JSON.stringify(model.stepFacts(sixteen, 6, c44).position));
  check('the Step inspector\'s grid comes from the loop: bars, counts and the meter\'s note value', same(model.stepGrid(16, model.cycleOf(map, 0, 2)), grid(16, 2)));
  const lesson = validateLesson(LESSONS.find(l => l.id === 'counting-a-bar'));
  check('the counting lesson validates and builds on Sound and keys', lesson.requires.join() === 'sound-and-keys' && lesson.concept === 'musical-position');
  for (const s of lesson.steps.filter(x => x.grid)) {
    const g = grid(s.grid.steps, s.grid.bars, ...s.grid.meter), cycle = model.cycleOf(map, 0, s.grid.bars);
    const facts = model.ring({id: 'r', steps: s.grid.steps});
    check(`lesson step ${s.id}: every Step reads the same as in the Beat Maker`, Array.from({length: s.grid.steps}, (_, i) => same(positionOf(g, i), model.stepFacts(facts, i, cycle).position)).every(Boolean));
  }
  const sixteenSteps = lesson.steps.find(s => s.id === 'sixteen-steps');
  check('the lesson shows step 5 and step 7 of 16', same(sixteenSteps.grid.show, [5, 7]) && /Step 5 is beat 2, and step 7, halfway through beat 2, is the & of 2/.test(lesson.texts['steps.listen']));
  const strokeSteps = sixteenSteps.play.filter(e => (e.notes[0].degree ?? e.notes[0]) === 5).map(e => e.at * 4 + 1);
  check('what the lesson plays high is on the steps it names', same(strokeSteps, [1, 5, 7, 9, 13]), strokeSteps);
  const triplets = lesson.steps.find(s => s.id === 'triplet-steps'), bars = lesson.steps.find(s => s.id === 'two-bars');
  check('the triplet and two-bar texts name what the model says', triplets.grid.show.map(n => at(t12, n).spoken).join() === '2,trip of 2,let of 2'
    && /step 5 the trip of 2 and step 6 the let of 2/.test(lesson.texts['triplets.listen'])
    && bars.grid.show.map(n => at(two, n).text).join() === 'Bar 2 · beat 2,Bar 2 · beat 2 · & of 2' && /step 11 is beat 2 of bar 2 and step 12 the & of 2 in bar 2/.test(lesson.texts['bars.listen']));
  const choose = lesson.steps.find(s => s.id === 'which-count');
  check('each recognition answer is the count of the high note it plays', choose.pool.every(item => {
    const stroke = item.play.find(e => (e.notes[0].degree ?? e.notes[0]) === 5), p = positionOf(s16, stroke.at * 4);
    return choose.options.find(o => o.id === item.answer).label === p.spoken;
  }));

  // ---- Validation ----------------------------------------------------------------------------------------------------
  const base = {format: 'mia-academy-lesson/1', id: 'grid-check', version: 1, title: 'Grid', tonal: {root: 0, scale: 'major'}, texts: {x: 'x'}};
  const refused = grid => { try { validateLesson({...base, steps: [{kind: 'listen', id: 'a', play: [{notes: [1], at: 0, beats: 1}], explain: 'x', grid}]}); return false; } catch { return true; } };
  check('a grid needs 1 to 32 steps, 1 to 4 bars, a real meter and shown steps inside it', refused({steps: 0}) && refused({steps: 33}) && refused({steps: 4, bars: 5})
    && refused({steps: 4, meter: [4, 3]}) && refused({steps: 4, show: [5]}) && !refused({steps: 4, show: [4]}));
  let onImitate = false;
  try { validateLesson({...base, steps: [{kind: 'imitate', id: 'a', target: {notes: [1]}, explain: 'x', grid: {steps: 4}}]}); } catch { onImitate = true; }
  check('only listen and choose steps show a grid', onImitate);

  console.log(JSON.stringify({ok: true, checks: results.length}, null, 1));
} catch (error) {
  console.log(JSON.stringify({ok: false, error: error.message, results}, null, 1));
  process.exitCode = 1;
}
