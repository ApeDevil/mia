// SPDX-License-Identifier: GPL-3.0-or-later
// Musical position of a Step (issue 192, program 189), without a browser: bar, beat, subdivision and spoken count for
// straight, triplet, multi-bar, coarse, compound and uneven grids; the Beat Maker's Step inspector and the Academy's
// counting lesson describing the same Step identically. Run:
//   node .studio/tests/browser/verify-musical-position.mjs
import {gridOf, positionOf, subdivisionName, timeMap} from '../../mia-ui/musical-time.js';
import * as model from '../../mia-ui/beat-maker-model.js';
import {validateRhythmLesson} from '../../mia-ui/academy-rhythm-model.js';
import {RHYTHM_LESSONS} from '../../mia-ui/academy-rhythm-lessons.js';
import {cycleOfBeat, rhythmOf} from '../../mia-ui/lesson-beat.js';
import {countsPicture} from '../../mia-ui/rhythm-pictures.js';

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
  check('the Step inspector\'s grid of a one-bar 16-step Part is the straight sixteenth grid', same(positionOf(model.stepGrid(sixteen.steps, c44), 6), at(s16, 7)));
  check('the Step inspector\'s grid comes from the loop: bars, counts and the meter\'s note value', same(model.stepGrid(16, model.cycleOf(map, 0, 2)), grid(16, 2)));
  const lesson = validateRhythmLesson(RHYTHM_LESSONS.find(l => l.id === 'counting-a-bar'));
  const counts = countsPicture({cycle: cycleOfBeat(lesson.start), rings: rhythmOf(lesson.start).rings.map((ring, i) => ({ring, kind: {id: lesson.start.parts[i].sound, label: lesson.start.parts[i].name}}))});
  const said = [...counts.matchAll(/data-rp-count="(\d+)" data-spoken="([^"]*)"[^>]*>([^<]*)</g)].map(([, step, spoken, label]) => ({step: Number(step), spoken: spoken.replace('&amp;', '&'), label: label.replace('&amp;', '&')}));
  check('the counting lesson says every step as the Step inspector does', said.length === 16 && said.every(({step, spoken, label}) => { const p = positionOf(model.stepGrid(16, c44), step - 1); return p.spoken === spoken && p.label === label; }), JSON.stringify(said));
  const strokesOf = play => play.beat.parts[1].cells.flatMap((cell, i) => (cell === 'hit' ? [at(s16, i + 1).spoken] : [])).join();
  const spokenIn = {'On beat 2': '2', 'On the e of 2': 'e of 2', 'On the and of 2': '& of 2', 'On the a of 2': 'a of 2'};
  const hear = lesson.steps.find(s => s.kind === 'hear');
  check('each example sounds where its name says', hear.play.length === 4 && hear.play.every(play => strokesOf(play) === spokenIn[play.label ?? play.name]), JSON.stringify(hear.play.map(play => [play.label ?? play.name, strokesOf(play)])));
  check('step 7 is halfway between beats 2 and 3', /Step 7/.test(lesson.texts.reveal) && same(at(s16, 7).offset, [1, 2]) && lesson.steps.find(s => s.kind === 'predict').answer === 'seven');

  console.log(JSON.stringify({ok: true, checks: results.length}, null, 1));
} catch (error) {
  console.log(JSON.stringify({ok: false, error: error.message, results}, null, 1));
  process.exitCode = 1;
}
