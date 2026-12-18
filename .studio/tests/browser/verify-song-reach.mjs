// SPDX-License-Identifier: GPL-3.0-or-later
// One song-end rule for every way material reaches the arrangement (issue 196, program 193), without a browser: a
// Keyboard idea, a transcribed melody, a Beat Maker loop and a Sample Lab or Voice placement that pass the end extend
// the song to the end of the bar they end in, in the meter there, and leave it alone when they fit. Run:
//   node .studio/tests/browser/verify-song-reach.mjs
import {audioReach, songReach} from '../../mia-ui/musical-time.js';
import {buildCapturePlan} from '../../mia-ui/keyboard-capture.js';
import {buildPlan} from '../../mia-ui/melody-plan.js';
import {placementReach} from '../../mia-ui/beat-maker-model.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const fourFour = {schema_version: 2, tempo: 96, meter: '4/4', beats: 4, sample_rate: 48000};
const waltz = {schema_version: 2, tempo: 120, meter: '4/4', beats: 16, sample_rate: 48000,
  time: {tempo: [{id: 't0', beat: 0, bpm: 120}], meter: [{id: 'm0', beat: 0, numerator: 4, denominator: 4}, {id: 'm1', beat: 16, numerator: 3, denominator: 4}]}};
const reachOf = project => end => songReach(project, end).songEnd;
const note = (index, key, onset, offset) => ({index, key, velocity: 90, onset, offset});

try {
  check('material that fits leaves the song end alone', same(songReach(fourFour, 4), {end: 4, songEnd: 4, extendBy: 0}));
  check('material past the end extends to the end of that bar', same(songReach(fourFour, 9.5), {end: 9.5, songEnd: 12, extendBy: 8}));
  check('material ending on a bar line extends exactly to it', songReach(fourFour, 8).songEnd === 8);
  check('after a meter change the bar is a 3/4 bar', same(songReach(waltz, 17), {end: 17, songEnd: 19, extendBy: 3}), JSON.stringify(songReach(waltz, 17)));
  const take = audioReach(fourFour, 0, 8.81);
  check('an 8.81 s take at bar 1 at 96 BPM extends a one-bar song to the end of bar 4', take.songEnd === 16 && take.extendBy === 12 && take.start === 0, JSON.stringify(take));

  const beats = [[2, 3], [3, 6.5]];
  const notes = [note(0, 60, 0, .5), note(1, 64, .5, 2.25)];
  const idea = buildCapturePlan({notes, beats, anchor: 2, target: {track: 't1'}, arrangement: 4, extend: true, songEnd: reachOf(fourFour)});
  check('a Keyboard idea past the end appends one Section to the bar end before its notes',
    same(idea.steps.map(s => s.action), ['section_append', 'pattern_create', 'clip_place']) && idea.extendBy === 4 && idea.steps[0].args.duration === 4, JSON.stringify(idea.steps[0]));
  check('the Keyboard idea keeps its notes where they were played', idea.events.map(e => e.beat).join() === '0,1' && idea.steps.at(-1).args.start === 2);
  const late = buildCapturePlan({notes, beats: beats.map(([a, b]) => [a + 14, b + 14]), anchor: 16, target: {track: 't1'}, arrangement: 16, extend: true, songEnd: reachOf(waltz)});
  check('a Keyboard idea after a meter change ends the song on a 3/4 bar line', late.extendBy === 6 && 16 + late.extendBy === 22, JSON.stringify({extendBy: late.extendBy}));
  const fits = buildCapturePlan({notes, beats, anchor: 2, target: {track: 't1'}, arrangement: 8, extend: true, songEnd: reachOf(fourFour)});
  check('a Keyboard idea that fits does not extend', fits.extendBy === 0 && fits.steps[0].action === 'pattern_create');

  const melody = buildPlan({notes, beats, anchor: 2, target: {track: 't1'}, arrangement: 4, extend: true, songEnd: reachOf(fourFour)});
  check('a transcribed melody follows the same song end', melody.extendBy === 4 && melody.steps[0].action === 'section_append');

  const loop = placementReach({beats: 4, anchor: 2, arrangement: 4, repeats: 1, songEnd: reachOf(fourFour)});
  check('a Beat Maker loop from mid-bar extends to the bar end, not only to where it stops', same(loop, {start: 2, end: 6, songEnd: 8, extendBy: 4}), JSON.stringify(loop));
  const whole = placementReach({beats: 4, anchor: 0, arrangement: 4, repeats: 8, songEnd: reachOf(fourFour)});
  check('a whole-bar loop extends exactly to where it stops', whole.songEnd === 32 && whole.extendBy === 28);
  check('a loop that fits keeps the song end', placementReach({beats: 4, anchor: 0, arrangement: 8, repeats: 2, songEnd: reachOf(fourFour)}).extendBy === 0);
} catch (error) {
  console.error(error.message);
}
const failed = results.filter(r => !r.ok).length + (results.length === 13 ? 0 : 1);
for (const r of results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.ok ? '' : ` ${r.detail}`}`);
console.log(`${results.filter(r => r.ok).length}/13 checks passed`);
process.exit(failed ? 1 : 0);
