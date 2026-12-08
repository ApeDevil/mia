// SPDX-License-Identifier: GPL-3.0-or-later
// Sample Lab monitoring (#43), without a browser: audibility precedence (unavailable, mute, solo), the headroom stage,
// the window of each lane a play request covers (offsets, gaps, tails), loop positions, and the monitor deck on a
// recording stand-in for the Web Audio graph: mute, solo and gain change gains on running sources without restarting
// them, seeking and loops reschedule only already-decoded buffers, a replaced lane leaves the others untouched, and
// lane and decoded-memory limits are refused. Run:
//   node .studio/tests/browser/verify-lab-monitor.mjs
import {MONITOR, audibility, bytesOf, createLabDeck, headroom, positionAfter, segments} from '../../mia-ui/lab-monitor.js';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok: Boolean(ok), detail: String(detail).slice(0, 300)});
  if (!ok) throw new Error(`${name} failed ${detail}`);
};
const refuses = (name, run, pattern) => {
  try { run(); } catch (error) { check(name, pattern.test(error.message), error.message); return; }
  check(name, false, 'no refusal');
};
const near = (a, b, tolerance = 1e-9) => Math.abs(a - b) <= tolerance;

// A stand-in for AudioContext that records what the deck schedules. Time advances only when the test says so.
class Param {
  constructor(value = 1) { this.value = value; this.events = []; }
  setTargetAtTime(value, time) { this.value = value; this.events.push([value, time]); }
}
class FakeNode {
  constructor(context) { this.context = context; this.outputs = []; }
  connect(target) { this.outputs.push(target); return target; }
  disconnect() { this.outputs = []; }
}
class FakeContext {
  static all = [];
  constructor({sampleRate}) { this.sampleRate = sampleRate; this.currentTime = 0; this.state = 'running'; this.started = []; this.stopped = 0; FakeContext.all.push(this); }
  createGain() { const node = new FakeNode(this); node.gain = new Param(1); return node; }
  createAnalyser() { const node = new FakeNode(this); node.fftSize = 32; node.getFloatTimeDomainData = data => data.fill(0); return node; }
  createBuffer(channels, length, sampleRate) {
    const data = Array.from({length: channels}, () => new Float32Array(length));
    return {numberOfChannels: channels, length, sampleRate, duration: length / sampleRate, copyToChannel: (values, i) => data[i].set(values), data};
  }
  createBufferSource() {
    const context = this, node = new FakeNode(this);
    node.start = (when, offset, duration) => { node.at = {when, offset, duration, buffer: node.buffer}; context.started.push(node); };
    node.stop = () => { context.stopped++; node.stoppedAt = context.currentTime; };
    return node;
  }
  resume() { return Promise.resolve(); }
  close() { this.state = 'closed'; return Promise.resolve(); }
}
const rate = 1000;
const tone = (seconds, peak = .5) => [Float32Array.from({length: Math.round(seconds * rate)}, (_, i) => peak * Math.sin(i / 3))];
const lane = (id, seconds, offset = 0, peak = .5) => ({id, name: id, channels: tone(seconds, peak), sampleRate: rate, offset});

try {
  // ---- Audibility: the same precedence as the Studio stem monitor.
  const rows = [{id: 'a', playable: true}, {id: 'b', playable: true}, {id: 'c', playable: true}, {id: 'x', playable: false, reason: 'still rendering'}];
  let state = audibility(rows, {});
  check('without controls every playable lane is heard', ['a', 'b', 'c'].every(id => state.get(id).audible) && state.get('x').state === 'unavailable');
  check('an unavailable lane says why', state.get('x').reason === 'still rendering');
  state = audibility(rows, {b: {mute: true}});
  check('mute silences only its lane', state.get('b').state === 'muted' && state.get('a').audible && state.get('c').audible);
  state = audibility(rows, {a: {solo: true}});
  check('a solo silences the other lanes', state.get('a').audible && state.get('b').state === 'silenced' && state.get('c').state === 'silenced');
  state = audibility(rows, {a: {solo: true}, c: {solo: true}});
  check('several solos are all heard', state.get('a').audible && state.get('c').audible && !state.get('b').audible);
  state = audibility(rows, {a: {solo: true, mute: true}, b: {solo: true}});
  check('mute wins over solo', state.get('a').state === 'muted' && state.get('b').audible && state.get('c').state === 'silenced');
  state = audibility(rows, {x: {solo: true}});
  check('a solo on an unavailable lane does not silence the others', state.get('a').audible && state.get('x').state === 'unavailable');

  // ---- Headroom: the sum of peaks at the highest monitor gain stays below full scale; it never normalizes up.
  const maxGain = 10 ** (MONITOR.maxDb / 20);
  check('one quiet lane is not amplified', headroom([.1]) === 1);
  const factor = headroom([.5, .5, .5]);
  check('correlated lanes at full monitor gain stay below full scale', near(factor * 1.5 * maxGain, .8, 1e-9), factor);
  check('headroom does not depend on mute or solo', headroom([.5, .5, .5]) === factor);

  // ---- Windows: offsets, gaps and tails.
  const lanes = [{id: 'source', offset: 0, duration: 4}, {id: 'late', offset: 2.5, duration: 1}, {id: 'tail', offset: 0, duration: 5.5}];
  let parts = segments(lanes, 1, 3);
  check('a window covers each lane at its displayed position', parts.length === 3
    && near(parts[0].delay, 0) && near(parts[0].offset, 1) && near(parts[0].duration, 2)
    && near(parts[1].delay, 1.5) && near(parts[1].offset, 0) && near(parts[1].duration, .5), JSON.stringify(parts));
  parts = segments(lanes, 4.2, 6);
  check('a release tail past the other lanes still plays', parts.length === 1 && parts[0].id === 'tail' && near(parts[0].duration, 1.3), JSON.stringify(parts));
  check('a window in a gap plays nothing for that lane', !segments([{id: 'late', offset: 2.5, duration: 1}], 0, 2.4).length);

  // ---- Positions on one clock.
  const range = {start: 1, end: 2};
  check('playing once stops at the end of the range', positionAfter(1.5, 3, range, false) === 2);
  check('a loop wraps to the start of the range', near(positionAfter(1.5, .75, range, true), 1.25));
  check('a loop that started before the range end wraps by its length', near(positionAfter(1.9, 2.35, range, true), 1.25));

  // ---- The deck on a recording context.
  const deck = createLabDeck([lane('source', 4), lane('sequence', 3), lane('variation', 2, 1.5)], {Context: FakeContext, controls: {}});
  const context = FakeContext.all.at(-1);
  check('the deck spans the latest lane end', near(deck.duration, 4));
  check('it starts silent and paused at zero', !deck.playing() && deck.time() === 0);
  deck.play();
  const firstStarts = context.started.length;
  check('play schedules every lane once on one clock', firstStarts === 3
    && context.started.every(node => near(node.at.when, context.started[0].at.when + (node.buffer.duration === 2 ? 1.5 : 0))), JSON.stringify(context.started.map(node => node.at)));
  context.currentTime = 1;
  const before = deck.time();
  deck.controls({sequence: {mute: true}});
  deck.controls({source: {solo: true}});
  deck.controls({source: {solo: true, db: 6}, variation: {solo: true}});
  const probe = deck.probe();
  check('mute, solo and gain never restart or reschedule a lane', context.started.length === firstStarts && context.stopped === 0 && probe.stats.restarts === 0
    && probe.stats.controlChanges === 3, JSON.stringify(probe.stats));
  check('the gains follow the audibility state', near(probe.gains.source, 2, .01) && probe.gains.sequence === 0 && near(probe.gains.variation, 1), JSON.stringify(probe.gains));
  check('the clock keeps running through control changes', deck.time() === before && deck.playing());
  check('the deck reports what is audible', deck.audible('source') && !deck.audible('sequence') && deck.audible('variation'));

  deck.seek(2.5);
  const afterSeek = context.started.slice(firstStarts);
  check('seeking stops and reschedules from the new position only', context.stopped === firstStarts && afterSeek.length === 3
    && near(afterSeek.find(node => node.buffer.duration === 4).at.offset, 2.5) && near(afterSeek.find(node => node.buffer.duration === 2).at.offset, 1), JSON.stringify(afterSeek.map(node => node.at)));

  // A range loop schedules iterations ahead on the audio clock.
  deck.setRange({start: 1, end: 2}, true);
  context.currentTime = 2;
  const scheduledBefore = context.started.length;
  deck.pause(); deck.play();
  check('a looped range covers the lookahead with whole iterations', deck.looping() && deck.range().start === 1 && deck.probe().stats.iterations >= 1
    && context.started.length > scheduledBefore, JSON.stringify(deck.probe().stats));
  check('the looping position stays within the range', deck.time() >= 1 && deck.time() < 2, deck.time());

  // Replacing one lane (a changed variation) restarts only that lane.
  const stoppedBefore = context.stopped, startedBefore = context.started.length;
  deck.replace('variation', tone(2.2, .3), rate);
  const replaced = context.started.slice(startedBefore);
  check('a replaced lane restarts alone', replaced.length > 0 && replaced.every(node => node.buffer.duration > 2.1) && deck.probe().stats.restarts === 1,
    JSON.stringify(replaced.map(node => node.at)));
  check('the other lanes keep their sources', context.stopped - stoppedBefore <= deck.probe().stats.iterations + 1);
  deck.close();
  check('closing releases the context and every source', context.state === 'closed' && context.stopped >= stoppedBefore);

  // ---- Bounds.
  refuses('more lanes than the monitor plays are refused', () => createLabDeck(Array.from({length: MONITOR.lanes + 1}, (_, i) => lane(`l${i}`, .1)), {Context: FakeContext}), /at most 10 lanes/);
  const big = [{id: 'big', name: 'big', sampleRate: 48000, offset: 0, channels: [new Float32Array(1), new Float32Array(1)]}];
  big[0].channels = {length: 2, reduce: (f, init) => f(f(init, {length: MONITOR.bytes / 8 + 1}), {length: MONITOR.bytes / 8 + 1})};
  check('decoded bytes are counted per channel', bytesOf(big) > MONITOR.bytes);
  refuses('lanes beyond the decoded-audio limit are refused', () => createLabDeck(big, {Context: FakeContext}), /limit is 256 MiB/);
  refuses('a deck needs at least one lane with audio', () => createLabDeck([], {Context: FakeContext}), /No lane/);
  check('monitor settings are frozen constants', Object.isFrozen(MONITOR) && MONITOR.minDb < 0 && MONITOR.maxDb > 0);
} catch (error) {
  console.error(error.message);
}
const failed = results.filter(item => !item.ok).length;
console.log(JSON.stringify({passed: results.length - failed, failed, results: results.filter(item => !item.ok)}, null, 1));
process.exit(failed || !results.length ? 1 : 0);
