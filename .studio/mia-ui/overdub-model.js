// SPDX-License-Identifier: GPL-3.0-or-later
// Synchronized keyboard overdubbing (#66): the pure timing model. No DOM, audio, storage or imports, so it runs
// unchanged in the page and in Node checks (tests/browser/verify-overdub-model.mjs).
//
// Time domains. Quarter-note beats stay canonical; `map` is the open composition's Tempo Map (musical-time.js
// timeMap), the same projection the arrangement draws with. A practice or capture *passage* is a span of beats; its
// seconds come from the map. While it plays, one audio clock (the Keyboard's AudioContext) runs the accompaniment,
// the metronome and the live notes, so a performed event is placed by what was audible when it happened: its
// *playback time*, seconds since the passage start became audible. A loop repeats the passage; each repetition is
// one *pass* whose events are measured from that pass's own start. Nothing here quantizes or writes the composition.
export const OVERDUB = Object.freeze({
  passes: 8,                 // completed or partial passes kept from one capture
  events: 4000,              // performed events kept from one capture (every pass together)
  seconds: 600,              // the longest capture (the Keyboard's own capture limit)
  minimumLoop: 0.25,         // shortest loop, seconds
  countIn: [0, 1, 2],        // count-in bars offered
  offset: 250,               // placement adjustment bound, milliseconds either way
  lead: 0.06,                // seconds between pressing Play and the first scheduled sample
  carry: 1e-6,
});
const exact = value => Math.round(value * 1e6) / 1e6;

// The passage that plays: from `start` beats, either to the end of the arrangement or, as a loop, `bars` bars long
// (bars follow the meter, so a meter change inside the loop is honoured). Returns beats and seconds.
export function passageOf(map, {start = 0, bars = 0, loop = false, end = null, arrangement}) {
  const from = Math.max(0, Number(start) || 0);
  let to;
  if (end != null) to = Number(end);
  else if (loop) {
    to = from;
    for (let i = 0; i < Math.max(1, Math.round(bars) || 1); i++) to += map.barOf(to + 1e-9).length;
  } else to = Math.max(arrangement, from);
  if (!(to > from)) throw new RangeError('The passage must end after it starts');
  const startSeconds = map.seconds(from), endSeconds = map.seconds(to);
  if (loop && endSeconds - startSeconds < OVERDUB.minimumLoop) throw new RangeError(`A loop lasts at least ${OVERDUB.minimumLoop} s`);
  return {start: exact(from), end: exact(to), startSeconds, endSeconds, seconds: endSeconds - startSeconds, loop: Boolean(loop)};
}

// Metronome clicks inside [from, to) beats: one per meter unit (a quarter in 4/4, an eighth in 6/8), the bar's first
// click accented. Each click carries its beat and its seconds through the Tempo Map, so tempo ramps and changes move
// the clicks exactly as they move the arrangement.
export function clickPlan(map, from, to, limit = 20000) {
  const clicks = [];
  let beat = from;
  // Start at the first unit at or after `from`.
  const first = map.barOf(beat + 1e-9);
  const unit = first.meter.unit;
  const into = first.offset / unit;
  if (Math.abs(into - Math.round(into)) > 1e-6) beat = first.start + Math.ceil(into - 1e-9) * unit;
  while (beat < to - 1e-9 && clicks.length < limit) {
    const bar = map.barOf(beat + 1e-9);
    clicks.push({beat: exact(beat), seconds: map.seconds(beat), accent: bar.offset < 1e-6});
    const next = beat + bar.meter.unit;
    // Never step over a bar line (a meter change starts its own grid there).
    beat = next > bar.start + bar.length - 1e-9 ? bar.start + bar.length : next;
  }
  return clicks;
}

// The count-in before `start`: `bars` bars of the meter in force at the start, at the tempo at the start (a count-in is
// silence plus clicks, never earlier music). Returns {seconds, clicks: [{offset (seconds before the start, negative),
// accent}]}.
export function countInPlan(map, start, bars) {
  const count = Math.max(0, Math.round(bars) || 0);
  if (!count) return {seconds: 0, clicks: []};
  const bar = map.barOf(start + 1e-9), meter = bar.meter;
  const beatSeconds = 60 / map.tempoAt(start);            // seconds per quarter note at the start
  const unitSeconds = beatSeconds * meter.unit, perBar = Math.round(meter.barBeats / meter.unit);
  const total = count * perBar, clicks = [];
  for (let i = 0; i < total; i++) clicks.push({offset: -(total - i) * unitSeconds, accent: i % perBar === 0});
  return {seconds: total * unitSeconds, clicks};
}

// Clicks to schedule between two playback times (seconds since the passage start became audible), for a passage
// that may loop. `clicks` are clickPlan's clicks of the passage. Returns [{at (playback seconds), accent, pass}].
export function clicksBetween(passage, clicks, from, to) {
  const out = [];
  const length = passage.seconds;
  if (!passage.loop) {
    for (const c of clicks) { const at = c.seconds - passage.startSeconds; if (at >= from - 1e-9 && at < to - 1e-9) out.push({at, accent: c.accent, pass: 0}); }
    return out;
  }
  for (let pass = Math.max(0, Math.floor(from / length)); pass * length < to; pass++)
    for (const c of clicks) {
      const at = pass * length + c.seconds - passage.startSeconds;
      if (at >= from - 1e-9 && at < to - 1e-9) out.push({at, accent: c.accent, pass});
    }
  return out;
}

// The song position (seconds of the render) heard at a playback time.
export function songSeconds(passage, playback) {
  if (playback < 0) return passage.startSeconds;
  if (!passage.loop) return passage.startSeconds + playback;
  return passage.startSeconds + (playback % passage.seconds);
}

// Splits performed events into passes. `events`: {type: 'on'|'release'|'off'|'sustain', id, key, velocity, down, t}
// with `t` the playback time in seconds (negative during the count-in). `stop`: playback time when the capture
// stopped. A loop makes one pass per repetition; otherwise there is one pass. Rules, stated to the artist:
//   - a note belongs to the pass in which it was pressed; a note pressed during the count-in and still sounding at the
//     start begins at the start (like a note held when a capture starts); one that ended during the count-in is left
//     out and counted;
//   - a note still sounding at its pass's end (held across the loop boundary) ends there and is counted as carried;
//     it does not start again in the next pass;
//   - the last pass is partial when the capture stopped before its end; notes still sounding at Stop end there.
// Each pass: {index, start (playback seconds), length, complete, events (t from the pass start), notes, carried,
// held, clamped}. Passes without a note are left out and counted. `offset` (seconds, the placement adjustment) moves
// every kept time after the boundaries were decided on the performed times; a time it moves outside its pass stays at
// the pass's start or end (`clamped` counts onsets moved before the start).
export function splitPasses(events, {passage, stop, offset = 0} = {}) {
  const length = passage.loop ? passage.seconds : Math.max(0, stop);
  const count = passage.loop ? Math.max(1, Math.ceil(stop / length - 1e-9)) : 1;
  const passes = [];
  for (let index = 0; index < Math.min(count, OVERDUB.passes); index++) {
    const start = passage.loop ? index * length : 0;
    const end = passage.loop ? Math.min(start + length, stop) : stop;
    passes.push({index, start, length: exact(end - start), complete: !passage.loop ? true : end >= start + length - 1e-6, events: [], notes: 0, carried: 0, held: 0, clamped: 0});
  }
  const by = new Map();             // note id → {event, pass, release, end} (raw playback times)
  let countIn = 0, dropped = 0;
  const passAt = t => passage.loop ? Math.min(passes.length - 1, Math.max(0, Math.floor((t + 1e-9) / length))) : 0;
  for (const event of events) {
    if (event.type === 'on') { by.set(event.id, {event, pass: event.t < 0 ? -1 : passAt(event.t)}); continue; }
    if (event.type === 'sustain') {
      if (event.down && event.t >= 0) { const p = passes[passAt(event.t)]; if (p) p.events.push({type: 'sustain', down: true, t: exact(Math.max(0, event.t + offset - p.start))}); }
      continue;
    }
    const note = by.get(event.id);
    if (!note) continue;
    if (event.type === 'release') note.release = event.t;
    if (event.type === 'off') { note.end = event.t; finish(note); by.delete(event.id); }
  }
  for (const note of by.values()) finish(note);
  // Boundaries are decided on the performed (raw) times; the placement adjustment then moves the kept times.
  function finish(note) {
    const end = note.end ?? Infinity;
    let pass = note.pass;
    if (pass === -1) {
      if (end <= 1e-9) { countIn++; return; }
      pass = 0;
    }
    const p = passes[pass];
    if (!p) { dropped++; return; }
    const passEnd = p.start + p.length;
    const onset = Math.max(p.start, note.event.t);
    if (onset >= passEnd - 1e-9) { dropped++; return; }
    let sounding = note.end ?? null;
    if (sounding == null || sounding > passEnd + 1e-9) {
      if (sounding == null && !(passage.loop && p.complete)) p.held++; else p.carried++;
      sounding = passEnd;
    }
    const release = Math.min(note.release ?? sounding, sounding);
    const at = value => {
      const shifted = value + offset - p.start;
      return exact(Math.max(0, Math.min(p.length, shifted)));
    };
    if (note.event.t >= p.start && onset + offset < p.start - 1e-9) p.clamped++;
    const on = at(onset);
    p.events.push({type: 'on', id: note.event.id, key: note.event.key, velocity: note.event.velocity, t: on});
    p.events.push({type: 'release', id: note.event.id, t: Math.max(on, at(Math.max(onset, release)))});
    p.events.push({type: 'off', id: note.event.id, t: Math.max(on, at(Math.max(onset, sounding)))});
    p.notes++;
  }
  const order = {on: 0, sustain: 1, release: 2, off: 3};
  for (const p of passes) p.events.sort((a, b) => a.t - b.t || order[a.type] - order[b.type]);
  const kept = passes.filter(p => p.notes);
  return {passes: kept, empty: passes.length - kept.length, countIn, dropped, truncated: Math.max(0, count - passes.length)};
}

// The default pass to use after a capture: the last complete pass with notes, else the last pass.
export function defaultPass(passes) {
  const complete = passes.filter(p => p.complete);
  return (complete.at(-1) || passes.at(-1))?.index ?? null;
}

// The audio clock reading for a performed event. The browser's output timestamp pairs a context time with the
// performance time at which it is heard; an event at performance time `at` (ms) heard the context time
// `stamp.contextTime + (at - stamp.performanceTime) / 1000`. Without a usable stamp the estimate is the current
// context time minus the latencies the browser reports. Returns {context, method}.
export function heardAt(at, {stamp = null, now, currentTime, baseLatency = 0, outputLatency = 0}) {
  if (stamp && stamp.performanceTime > 0 && Number.isFinite(stamp.contextTime) && stamp.contextTime > 0)
    return {context: stamp.contextTime + (at - stamp.performanceTime) / 1000, method: 'output-timestamp'};
  return {context: currentTime - (baseLatency || 0) - (outputLatency || 0) - (now - at) / 1000, method: 'reported-latency'};
}

// Summary statistics of measured differences (milliseconds): count, median, largest absolute value.
export function spread(values) {
  const s = values.filter(Number.isFinite).slice().sort((a, b) => a - b);
  if (!s.length) return {count: 0, median: null, max: null};
  return {count: s.length, median: s[Math.floor(s.length / 2)], max: Math.max(...s.map(Math.abs))};
}
