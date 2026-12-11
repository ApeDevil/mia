// SPDX-License-Identifier: GPL-3.0-or-later
// Synchronized keyboard overdubbing's timing model (#66), without a browser: passages and loops through the Tempo
// Map (constant, stepped and ramped tempo, a meter change), metronome clicks and the count-in, the song position heard
// at a playback time, splitting a capture into loop passes (notes across the boundary, the count-in, a partial last
// pass, Stop with held notes, the placement adjustment) and the heard-time reading of an event. Run:
//   node .studio/tests/browser/verify-overdub-model.mjs
import {timeMap} from '../../mia-ui/musical-time.js';
import * as model from '../../mia-ui/overdub-model.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const near = (a, b, tolerance = 1e-6) => Math.abs(a - b) <= tolerance;

try {
  const flat = {tempo: 120, meter: '4/4', beats: 32};
  const stepped = {tempo: 120, meter: '4/4', beats: 32, time: {tempo: [{id: 'a', beat: 0, bpm: 120}, {id: 'b', beat: 8, bpm: 60}], meter: [{id: 'm', beat: 0, numerator: 4, denominator: 4}]}};
  const ramp = {tempo: 100, meter: '4/4', beats: 32, time: {tempo: [{id: 'a', beat: 0, bpm: 100, transition: 'linear'}, {id: 'b', beat: 16, bpm: 140}], meter: [{id: 'm', beat: 0, numerator: 4, denominator: 4}]}};
  const meters = {tempo: 120, meter: '4/4', beats: 32, time: {tempo: [{id: 'a', beat: 0, bpm: 120}], meter: [{id: 'm', beat: 0, numerator: 4, denominator: 4}, {id: 'n', beat: 8, numerator: 6, denominator: 8}]}};

  // ---- Passages.
  const whole = model.passageOf(timeMap(flat), {start: 4, arrangement: 32});
  check('a passage without a loop runs to the end of the arrangement', whole.end === 32 && near(whole.startSeconds, 2) && near(whole.seconds, 14) && !whole.loop, JSON.stringify(whole));
  const loop = model.passageOf(timeMap(flat), {start: 4, bars: 2, loop: true, arrangement: 32});
  check('a two-bar loop at 120 BPM lasts four seconds', loop.end === 12 && near(loop.seconds, 4), JSON.stringify(loop));
  const across = model.passageOf(timeMap(stepped), {start: 4, bars: 2, loop: true, arrangement: 32});
  check('a loop across a tempo change takes its seconds from the Tempo Map', across.end === 12 && near(across.seconds, 2 + 4), JSON.stringify(across));
  const meterLoop = model.passageOf(timeMap(meters), {start: 4, bars: 2, loop: true, arrangement: 32});
  check('loop bars follow a meter change (one 4/4 bar, one 6/8 bar)', meterLoop.end === 11, JSON.stringify(meterLoop));
  let refused = '';
  try { model.passageOf(timeMap(flat), {start: 40, end: 40, arrangement: 32}); } catch (error) { refused = error.message; }
  check('an empty passage is refused', /end after it starts/.test(refused), refused);

  // ---- Metronome and count-in.
  const clicks = model.clickPlan(timeMap(flat), 0, 8);
  check('one click per quarter in 4/4, bar starts accented', clicks.length === 8 && clicks.filter(c => c.accent).map(c => c.beat).join() === '0,4', JSON.stringify(clicks.map(c => c.beat)));
  const rampClicks = model.clickPlan(timeMap(ramp), 0, 16);
  const gaps = rampClicks.slice(1).map((c, i) => c.seconds - rampClicks[i].seconds);
  check('clicks get closer through an accelerating ramp', gaps.every((g, i) => i === 0 || g < gaps[i - 1] + 1e-12) && near(rampClicks[1].seconds, timeMap(ramp).seconds(1)), gaps.map(g => g.toFixed(4)).join());
  const eighths = model.clickPlan(timeMap(meters), 8, 11);
  check('6/8 clicks every eighth, accented on its bar', eighths.length === 6 && eighths[0].accent && !eighths[3].accent && near(eighths[1].beat, 8.5), JSON.stringify(eighths.map(c => [c.beat, c.accent])));
  const step = model.clickPlan(timeMap(stepped), 6, 10).map(c => c.seconds);
  check('clicks follow a stepped tempo change (0.5 s, then 1 s apart)', near(step[1] - step[0], .5) && near(step[3] - step[2], 1), step.join());
  const count = model.countInPlan(timeMap(flat), 4, 1);
  check('a one-bar count-in at 120 BPM: four clicks over two seconds', count.clicks.length === 4 && near(count.seconds, 2) && near(count.clicks[0].offset, -2) && count.clicks[0].accent && !count.clicks[1].accent, JSON.stringify(count));
  const slowCount = model.countInPlan(timeMap(stepped), 8, 2);
  check('a count-in uses the tempo at the start (60 BPM after the change)', near(slowCount.seconds, 8) && slowCount.clicks.length === 8, JSON.stringify(slowCount.seconds));
  check('no count-in is empty', model.countInPlan(timeMap(flat), 0, 0).clicks.length === 0);

  const loopClicks = model.clicksBetween(loop, model.clickPlan(timeMap(flat), loop.start, loop.end), 3.9, 4.6);
  check('loop clicks repeat in the next pass from its start', loopClicks.length === 2 && near(loopClicks[0].at, 4) && loopClicks[0].pass === 1 && loopClicks[0].accent, JSON.stringify(loopClicks));
  check('the heard song position wraps in a loop', near(model.songSeconds(loop, 5), 3) && near(model.songSeconds(whole, 5), 7) && near(model.songSeconds(loop, -1), 2));

  // ---- Passes.
  const on = (id, key, t) => ({type: 'on', id, key, velocity: 90, t});
  const release = (id, t) => ({type: 'release', id, t});
  const off = (id, t) => ({type: 'off', id, t});
  const events = [
    on('pre', 60, -0.4), release('pre', -0.2), off('pre', -0.2),               // ended during the count-in: left out
    on('held', 62, -0.1), release('held', 0.3), off('held', 0.3),             // still sounding at the start: begins at 0
    on('a', 64, 1), release('a', 1.5), off('a', 1.5),
    on('x', 65, 3.5), release('x', 4.6), off('x', 4.6),                       // held across the loop boundary
    on('b', 67, 5), release('b', 5.25), off('b', 5.9),                        // sustain extends the sound
    {type: 'sustain', down: true, t: 5.1},
    on('c', 69, 8.5),                                                         // still held when Stop is pressed
  ];
  const split = model.splitPasses(events, {passage: loop, stop: 9});
  check('three passes; the third is partial', split.passes.length === 3 && split.passes[0].complete && split.passes[1].complete && !split.passes[2].complete && near(split.passes[2].length, 1), JSON.stringify(split.passes.map(p => [p.index, p.length, p.complete])));
  check('a note that ended in the count-in is left out and counted', split.countIn === 1);
  const first = split.passes[0].events;
  const onset = (pass, id) => split.passes[pass].events.find(e => e.id === id && e.type === 'on')?.t;
  const end = (pass, id) => split.passes[pass].events.find(e => e.id === id && e.type === 'off')?.t;
  check('a note held from the count-in begins at the start', onset(0, 'held') === 0 && end(0, 'held') === 0.3, JSON.stringify(first));
  check('a note held across the loop end ends at the boundary and is counted', end(0, 'x') === 4 && split.passes[0].carried === 1 && !split.passes[1].events.some(e => e.id === 'x'), JSON.stringify(split.passes[0]));
  check('pass times are measured from their own start', onset(1, 'b') === 1 && end(1, 'b') === 1.9 && split.passes[1].events.some(e => e.type === 'sustain' && near(e.t, 1.1)), JSON.stringify(split.passes[1].events));
  check('a note held at Stop ends at Stop and is counted as held', onset(2, 'c') === 0.5 && end(2, 'c') === 1 && split.passes[2].held === 1, JSON.stringify(split.passes[2]));
  check('the default pass is the last complete one', model.defaultPass(split.passes) === 1);

  const shifted = model.splitPasses(events, {passage: loop, stop: 9, offset: -0.05});
  check('the placement adjustment moves kept times, never across a pass', onset(1, 'b') === 1 && shifted.passes[1].events.find(e => e.id === 'b' && e.type === 'on').t === 0.95
    && shifted.passes[0].events.find(e => e.id === 'held').t === 0 && shifted.passes[0].clamped === 0, JSON.stringify(shifted.passes[1].events.slice(0, 2)));
  const early = model.splitPasses([on('e', 60, 4.02), off('e', 4.5)], {passage: loop, stop: 8, offset: -0.05});
  check('an onset moved before its pass start stays at the start and is counted', early.passes[0].index === 1 && early.passes[0].events[0].t === 0 && early.passes[0].clamped === 1, JSON.stringify(early.passes));

  const linear = model.splitPasses([on('a', 60, 1), off('a', 2), on('b', 62, 7), off('b', 7.5)], {passage: whole, stop: 8});
  check('without a loop one pass keeps every gap as performed', linear.passes.length === 1 && linear.passes[0].events[0].t === 1
    && linear.passes[0].events.find(e => e.id === 'b').t === 7 && linear.passes[0].length === 8, JSON.stringify(linear.passes[0].events));
  const many = [];
  for (let i = 0; i < 12; i++) many.push(on(`n${i}`, 60, i * 4 + 1), off(`n${i}`, i * 4 + 2));
  const bounded = model.splitPasses(many, {passage: loop, stop: 48});
  check('passes are bounded; later ones are counted as truncated', bounded.passes.length === model.OVERDUB.passes && bounded.truncated === 12 - model.OVERDUB.passes, JSON.stringify([bounded.passes.length, bounded.truncated]));
  const quiet = model.splitPasses([on('a', 60, 5), off('a', 5.5)], {passage: loop, stop: 12});
  check('passes without notes are left out and counted', quiet.passes.length === 1 && quiet.passes[0].index === 1 && quiet.empty === 2);

  // ---- Heard time.
  const stamped = model.heardAt(1000, {stamp: {contextTime: 2, performanceTime: 900}, now: 1010, currentTime: 2.2});
  check('an output timestamp places the event by what was heard', near(stamped.context, 2.1) && stamped.method === 'output-timestamp', JSON.stringify(stamped));
  const estimated = model.heardAt(1000, {stamp: {contextTime: 0, performanceTime: 0}, now: 1010, currentTime: 2.2, baseLatency: .01, outputLatency: .02});
  check('without a timestamp the reported latencies are subtracted', near(estimated.context, 2.16) && estimated.method === 'reported-latency', JSON.stringify(estimated));
  check('spread reports the median and the largest difference', JSON.stringify(model.spread([3, -1, 2])) === JSON.stringify({count: 3, median: 2, max: 3}));
} catch (error) {
  console.error(error.message);
} finally {
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.ok ? '' : ` — ${r.detail}`}`);
  const failed = results.some(r => !r.ok) || !results.length;
  console.log(`${results.filter(r => r.ok).length}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
}
