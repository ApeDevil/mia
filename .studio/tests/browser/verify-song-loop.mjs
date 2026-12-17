// SPDX-License-Identifier: GPL-3.0-or-later
// Marks, selections and looping of the live song transport, without a browser: where a mark lands on the Snap grid,
// what Play covers, and that a looped passage repeats every onset exactly once per repetition without drift, also
// across a tempo change. Run:
//   node .studio/tests/browser/verify-song-loop.mjs
import {barSpan, barsFrom, dueBetween, legAt, legShift, markBeat, playEnd, playRange, rangeOf, rangeText, songOf, songSeconds, startIn, stepBeat,
  timeline, windowsBetween} from '../../mia-ui/song-model.js';
import {timeMap} from '../../mia-ui/musical-time.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

const ring = (id, beats) => ({id, revision: 1, duration: 4, events: beats.map((beat, i) => ({id: `${id}-e${i}`, kind: 'trigger', beat, duration: .25, key: 36, velocity: 100}))});
const project = (extra = {}) => ({schema_version: 2, beats: 32, tempo: 96, meter: '4/4',
  instruments: [{id: 'kick'}, {id: 'pin'}],
  tracks: [{id: 'r1', name: 'Ring 1', instrument: 'kick'}, {id: 'r2', name: 'Ring 2', instrument: 'pin'}],
  patterns: [ring('p1', [0, 1, 2, 3]), ring('p2', [.5, 1.5, 2.5, 3.5])],
  clips: [...Array.from({length: 8}, (_, k) => ({id: `a${k}`, pattern: 'p1', pattern_revision: 1, track: 'r1', start: 4 * k, source_start: 0, duration: 4})),
    ...Array.from({length: 8}, (_, k) => ({id: `b${k}`, pattern: 'p2', pattern_revision: 1, track: 'r2', start: 4 * k, source_start: 0, duration: 4}))],
  sections: [], ...extra});

// The player's scheduler without audio: ticks at uneven intervals, each scheduling the elapsed window up to a
// look-ahead, as song-player.js does. Returns every scheduled onset {id, leg, when} in elapsed seconds.
function simulate(events, plan, start, seconds, {lookahead = .25, seed = 7} = {}) {
  const out = [];
  let horizon = 0, now = 0, random = seed;
  const jitter = () => { random = (random * 16807) % 2147483647; return random / 2147483647; };
  while (now < seconds) {
    const until = Math.min(playEnd(plan, start) + 1e-6, now + lookahead);
    if (until > horizon) {
      for (const window of windowsBetween(plan, start, horizon, until))
        for (const event of dueBetween(events, window.from, window.until)) out.push({id: event.id, leg: window.leg, when: window.shift + event.at, at: event.at});
      horizon = until;
    }
    now += .01 + .06 * jitter();
  }
  return out;
}

try {
  const p = project(), map = timeMap(p);
  // ---- Marks on the Snap grid ------------------------------------------------------------------------------------
  check('with Snap off a mark lands on the nearest beat', markBeat(16.3, {snap: '0', map}) === 16 && markBeat(15.6, {snap: '0', map}) === 16);
  check('with Snap at a bar a mark lands on the nearest bar line: heard a little late or early, bar 5 stays bar 5',
    markBeat(16.9, {snap: 'bar', map}) === 16 && markBeat(15.2, {snap: 'bar', map}) === 16 && map.label(markBeat(17.4, {snap: 'bar', map})) === '5.1');
  check('a fractional Snap unit is respected', markBeat(16.3, {snap: '0.25', map}) === 16.25 && markBeat(16.3, {snap: '0.5', map}) === 16.5);
  check('exact keeps the position; marks stay inside the song', markBeat(16.3, {exact: true, map}) === 16.3 && markBeat(40, {snap: 'bar', map, total: 32}) === 32 && markBeat(-2, {map}) === 0);
  const waltz = timeMap({...p, time: {tempo: [{id: 't0', beat: 0, bpm: 96}], meter: [{id: 'm0', beat: 0, numerator: 4, denominator: 4}, {id: 'm1', beat: 16, numerator: 3, denominator: 4}]}});
  check('a bar Snap follows the Meter Map', markBeat(20.2, {snap: 'bar', map: waltz}) === 19 && waltz.label(19) === '6.1');
  check('arrow steps move by the Snap unit, a beat with Snap off, a bar with Shift or Snap at a bar',
    stepBeat(16, 1, {snap: '0', map}) === 17 && stepBeat(16.5, -1, {snap: '0', map}) === 16 && stepBeat(16, 1, {snap: '0.25', map}) === 16.25
    && stepBeat(16, 1, {snap: '0', bar: true, map}) === 20 && stepBeat(17, -1, {snap: 'bar', map}) === 16 && stepBeat(16, -1, {snap: 'bar', map}) === 12
    && stepBeat(0, -1, {snap: '0', map}) === 0);

  // ---- Selections and what Play covers -----------------------------------------------------------------------------
  check('a selection is ordered, inside the song and never empty', JSON.stringify(rangeOf(28, 16, 32)) === '{"start":16,"end":28}'
    && JSON.stringify(rangeOf(30, 40, 32)) === '{"start":30,"end":32}' && rangeOf(5, 5, 32) === null && rangeOf(NaN, 4, 32) === null);
  const bars58 = barsFrom(map, 16, 4, p.beats);
  check('four bars from the mark at bar 5 are bars 5–8', bars58.start === 16 && bars58.end === 32 && rangeText(map, bars58) === 'bars 5–8', JSON.stringify(bars58));
  check('four bars from inside bar 5 start at its bar line; near the end they stop at the song end',
    barsFrom(map, 17.5, 4, 32).start === 16 && barsFrom(map, 28, 4, 32).end === 32 && rangeText(map, barsFrom(map, 28, 4, 32)) === 'bar 8');
  check('typed bars give their span; bars outside the song give none', JSON.stringify(barSpan(map, 5, 8, 32)) === '{"start":16,"end":32}'
    && JSON.stringify(barSpan(map, 8, 5, 32)) === '{"start":16,"end":32}' && barSpan(map, 5, 12, 32) === null);
  const song = playRange(map, 32), selection = playRange(map, 32, {mode: 'selection', range: bars58, loop: true});
  check('Song covers the whole song; Selection covers bars 5–8 in seconds', song.from === 0 && near(song.to, 20) && !song.loop
    && near(selection.from, 10) && near(selection.to, 20) && selection.loop && selection.mode === 'selection');
  check('Selection without a selection covers the song', playRange(map, 32, {mode: 'selection', range: null}).mode === 'song');
  check('Play starts at the position, or at the start when at or past the end; a position before the selection plays into it',
    startIn(12, selection) === 12 && startIn(20, selection) === 10 && startIn(25, selection) === 10 && startIn(3, selection) === 3 && startIn(20, song) === 0);

  // ---- The unrolled clock ------------------------------------------------------------------------------------------
  check('from bar 5 the loop of bars 5–8 wraps every 10 s back to 10 s', near(songSeconds(selection, 10, 0), 10) && near(songSeconds(selection, 10, 9.99), 19.99)
    && near(songSeconds(selection, 10, 10), 10) && near(songSeconds(selection, 10, 25), 15) && legAt(selection, 10, 25) === 2);
  check('from bar 2 the song plays into the loop, then repeats bars 5–8', near(songSeconds(selection, 2.5, 7), 9.5) && near(songSeconds(selection, 2.5, 17.5), 10)
    && legAt(selection, 2.5, 17.4) === 0 && legAt(selection, 2.5, 17.5) === 1);
  check('without Loop, playback ends at the end of what Play covers', playEnd({...selection, loop: false}, 12) === 8 && songSeconds({...selection, loop: false}, 12, 30) === 20
    && playEnd(selection, 12) === Infinity);
  check('a leg’s shift is computed from its index', near(legShift(selection, 10, 0), -10) && near(legShift(selection, 10, 100), 990));

  // ---- Repeated bars 5–8: no duplicate, no missing, no drift --------------------------------------------------------
  const events = timeline(songOf(p), beat => map.seconds(beat));
  const passage = events.filter(event => event.at >= 10 - 1e-9 && event.at < 20 - 1e-9);
  const legs = 60, heard = simulate(events, selection, 10, legs * 10 + 1);
  const byLeg = new Map();
  for (const item of heard) byLeg.set(item.leg, [...(byLeg.get(item.leg) || []), item]);
  const full = [...byLeg.entries()].filter(([leg]) => leg < legs);
  check('every repetition of bars 5–8 sounds each of its 32 strokes exactly once', full.length === legs
    && full.every(([, items]) => items.length === passage.length && new Set(items.map(item => item.id)).size === passage.length), full.map(([, items]) => items.length).join());
  const drift = Math.max(...heard.map(item => Math.abs(item.when - (item.leg * 10 + item.at - 10))));
  check('after 60 repetitions every onset is where the Tempo Map puts it: no drift', drift < 1e-9, drift);
  check('a stroke on the loop end belongs after the loop, the loop start sounds on every repetition',
    !heard.some(item => near(item.at, 20)) && full.every(([, items]) => items.some(item => near(item.at, 10))));
  const gaps = heard.map(item => item.when).sort((a, b) => a - b).map((when, i, all) => i ? when - all[i - 1] : .3125).filter(gap => !near(gap, .3125, 1e-6));
  check('the strokes stay evenly spaced across every wrap', gaps.length === 0, gaps.slice(0, 5).join());

  // ---- Across a tempo change inside the loop -----------------------------------------------------------------------
  const changing = {...p, time: {tempo: [{id: 't0', beat: 0, bpm: 96}, {id: 't1', beat: 24, bpm: 120}], meter: [{id: 'm0', beat: 0, numerator: 4, denominator: 4}]}};
  const tmap = timeMap(changing), tevents = timeline(songOf(changing), beat => tmap.seconds(beat));
  const tplan = playRange(tmap, 32, {mode: 'selection', range: barSpan(tmap, 5, 8, 32), loop: true});
  const length = tplan.to - tplan.from;
  check('with a tempo change at bar 7 the loop lasts 5 s at 96 BPM plus 4 s at 120 BPM', near(tplan.from, 10) && near(length, 9));
  const theard = simulate(tevents, tplan, tplan.from, 40 * length + 1, {seed: 11});
  const tlegs = new Map();
  for (const item of theard) tlegs.set(item.leg, (tlegs.get(item.leg) || 0) + 1);
  const tdrift = Math.max(...theard.map(item => Math.abs(item.when - (item.leg * length + tmap.seconds(tmap.beats(item.at)) - tplan.from))));
  check('across the tempo change each repetition sounds 32 strokes at their Tempo Map times', [...tlegs.entries()].filter(([leg]) => leg < 40).every(([, n]) => n === 32)
    && tdrift < 1e-9 && near(theard.find(item => item.leg === 3 && near(item.at, tmap.seconds(24))).when, 3 * 9 + 5), JSON.stringify([...tlegs.entries()].slice(0, 5)));

  // ---- Playing into the loop from bar 2, and a stopped selection ----------------------------------------------------
  const into = simulate(events, selection, 2.5, 30);
  check('from bar 2 the song sounds bars 2–8 once, then bars 5–8 again: nothing doubled at the wrap',
    into.filter(item => item.leg === 0).length === events.filter(event => event.at >= 2.5 - 1e-9 && event.at < 20 - 1e-9).length
    && into.filter(item => item.leg === 1).length === 32 && new Set(into.map(item => `${item.leg}|${item.id}`)).size === into.length);
  const once = simulate(events, {...selection, loop: false}, 10, 30);
  check('Selection without Loop plays bars 5–8 once and stops', once.length === 32 && once.every(item => item.leg === 0));
  console.log(JSON.stringify({ok: true, checks: results.length}));
} catch (error) {
  console.log(JSON.stringify({ok: false, error: error.message, results}, null, 1));
  process.exitCode = 1;
}
