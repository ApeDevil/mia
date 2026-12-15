// SPDX-License-Identifier: GPL-3.0-or-later
// The Beat Maker's rhythm, without a browser: concentric Rings, each an equal division of one cycle of bars
// into steps that are struck, accented, held (the stroke before it lasts longer) or rest. Every step position is an
// exact fraction of the cycle in quarter-note beats; seconds come only from the composition's Tempo Map, and the n-th
// pass of the loop is placed from the loop origin by n whole cycles, so a long audition never drifts.
// The struck steps are Pattern Events (onset, gate, trigger key, velocity), so the same rhythm can later become a
// Pattern through the composition's revision-checked operations.

export const BEAT_LIMITS = Object.freeze({rings: 4, minSteps: 1, maxSteps: 24, maxBars: 4, lookahead: 0.12, interval: 0.025,
  release: 0.004, window: 512});
export const STROKES = Object.freeze(['hit', 'accent', 'hold', 'rest']);
export const VELOCITY = Object.freeze({hit: 92, accent: 124});
export const TRIGGER_KEYS = Object.freeze([36, 38, 42, 46]);

const SYLLABLES = {2: ['', '&'], 3: ['', 'trip', 'let'], 4: ['', 'e', '&', 'a']};
const sounding = cell => cell === 'hit' || cell === 'accent';
const whole = value => Math.max(BEAT_LIMITS.minSteps, Math.min(BEAT_LIMITS.maxSteps, Math.round(Number(value) || 0)));

export function ring({id, steps, hits = [], accents = [], holds = [], sound = 'click', key, muted = false}) {
  const n = whole(steps), cells = Array(n).fill('rest');
  for (const i of hits) if (i >= 0 && i < n) cells[i] = 'hit';
  for (const i of accents) if (i >= 0 && i < n) cells[i] = 'accent';
  for (const i of holds) if (i > 0 && i < n && cells[i - 1] !== 'rest') cells[i] = 'hold';
  return {id, steps: n, cells, sound, key: key ?? TRIGGER_KEYS[0], muted: Boolean(muted)};
}

export function rhythm({bars = 1, rings = []} = {}) {
  return {bars: Math.max(1, Math.min(BEAT_LIMITS.maxBars, Math.round(bars))), rings: rings.slice(0, BEAT_LIMITS.rings)};
}

const range = (n, every, from = 0) => Array.from({length: n}, (_, i) => i).filter(i => i % every === from);

// Starting points that show what the circle can hold: straight eighths, a shuffled triplet whose first two steps are
// one held stroke, and three against four.
export const PRESETS = Object.freeze({
  straight: {label: 'Straight', make: () => rhythm({rings: [
    ring({id: 'r1', steps: 4, hits: [1, 3], accents: [0, 2], key: 36}),
    ring({id: 'r2', steps: 8, hits: range(8, 1), key: 42}),
  ]})},
  triplet: {label: 'Triplet', make: () => rhythm({rings: [
    ring({id: 'r1', steps: 4, accents: [0, 2], key: 36}),
    ring({id: 'r2', steps: 12, hits: [...range(12, 3), ...range(12, 3, 2)], holds: range(12, 3, 1), key: 42}),
  ]})},
  polyrhythm: {label: '3 : 4', make: () => rhythm({rings: [
    ring({id: 'r1', steps: 4, hits: [1, 2, 3], accents: [0], key: 36}),
    ring({id: 'r2', steps: 3, hits: [1, 2], accents: [0], key: 38}),
  ]})},
});

// A new step count keeps every stroke that falls exactly on a step of the new division (4 → 8 keeps all of them;
// 4 → 3 keeps only the downbeat); a hold whose stroke is gone becomes a rest.
export function resize(current, steps) {
  const n = whole(steps), cells = Array(n).fill('rest');
  current.cells.forEach((cell, i) => {
    if (cell === 'rest' || (i * n) % current.steps) return;
    cells[(i * n) / current.steps] = cell;
  });
  return {...current, steps: n, cells: settle(cells)};
}

// A hold continues the stroke before it; one with nothing to continue is a rest.
function settle(cells) {
  const out = [];
  cells.forEach((cell, i) => out.push(cell === 'hold' && (i === 0 || out[i - 1] === 'rest') ? 'rest' : cell));
  return out;
}

// Applies a stroke to one step; applying the stroke a step already has makes it a rest. Returns {ring, refused}.
export function strike(current, index, stroke) {
  if (!STROKES.includes(stroke) || index < 0 || index >= current.steps) return {ring: current, refused: 'There is no such step.'};
  if (stroke === 'hold' && (index === 0 || current.cells[index - 1] === 'rest'))
    return {ring: current, refused: index === 0 ? 'The first step has no stroke before it to hold.' : 'Hold continues the stroke before it; that step is a rest.'};
  const cells = current.cells.slice();
  cells[index] = cells[index] === stroke ? 'rest' : stroke;
  return {ring: {...current, cells: settle(cells)}, refused: null};
}

// The cycle the rhythm loops over: whole bars of the meter at the loop origin, in beats and in seconds.
export function cycleOf(map, origin, bars) {
  const start = Math.max(0, Number(origin) || 0), bar = map.barOf(start);
  const beats = bars * bar.length;
  return {start, bars, beats, seconds: map.seconds(start + beats) - map.seconds(start), meter: bar.meter,
    counts: Math.round(beats / bar.meter.unit), countsPerBar: bar.meter.numerator, tempo: map.tempoAt(start),
    label: map.label(start), signature: `${bar.meter.numerator}/${bar.meter.denominator}`};
}

// The struck steps of one Ring: onset and gate in beats within the cycle. A gate covers the step and every hold after it.
export function ringEvents(current, beats, ringIndex = 0) {
  const events = [], step = beats / current.steps;
  current.cells.forEach((cell, i) => {
    if (!sounding(cell)) return;
    let held = 1;
    while (i + held < current.steps && current.cells[i + held] === 'hold') held++;
    events.push({ring: ringIndex, id: current.id, step: i, onset: (i * beats) / current.steps, gate: held * step,
      key: current.key, velocity: VELOCITY[cell], accent: cell === 'accent'});
  });
  return events;
}

// The rhythm as Pattern material: an extent of one cycle and its Events in onset order (Ring order at equal onsets).
export function patternOf(value, beats) {
  const events = value.rings.flatMap((r, i) => r.muted ? [] : ringEvents(r, beats, i));
  events.sort((a, b) => a.onset - b.onset || a.ring - b.ring);
  return {extent: beats, events: events.map(({onset, gate, key, velocity}) => ({onset, gate, key, velocity}))};
}

// Every Event placed in seconds from the loop origin through the Tempo Map; the same for every pass.
export function timingOf(value, map, origin) {
  const cycle = cycleOf(map, origin, value.bars), zero = map.seconds(cycle.start);
  const at = beat => map.seconds(cycle.start + beat) - zero;
  const events = value.rings.flatMap((r, i) => r.muted ? [] : ringEvents(r, cycle.beats, i))
    .map(e => ({...e, seconds: at(e.onset), gateSeconds: at(e.onset + e.gate) - at(e.onset)}))
    .sort((a, b) => a.seconds - b.seconds || a.ring - b.ring);
  return {cycle, events};
}

// The Events that start in [from, to) of the audio clock when pass 0 starts at `origin`: pass n starts at
// origin + n·cycle. At most BEAT_LIMITS.window Events, so a stalled page never schedules without bound.
export function scheduleWindow(timing, origin, from, to) {
  const out = [], length = timing.cycle.seconds;
  if (!(length > 0) || !timing.events.length || to <= from) return out;
  const first = Math.max(0, Math.floor((from - origin) / length));
  for (let pass = first; origin + pass * length < to && out.length < BEAT_LIMITS.window; pass++) {
    const start = origin + pass * length;
    for (const event of timing.events) {
      const at = start + event.seconds;
      if (at >= from && at < to) out.push({...event, pass, at});
      if (out.length >= BEAT_LIMITS.window) break;
    }
  }
  return out;
}

// Where the loop is at audio time `t`: the pass and the fraction of the cycle (by beats, so the circle turns evenly
// in musical time even where the Tempo Map changes tempo inside the cycle).
export function phaseAt(timing, origin, t, map) {
  const length = timing.cycle.seconds;
  if (!(length > 0)) return {pass: 0, fraction: 0, seconds: 0};
  const elapsed = Math.max(0, t - origin), pass = Math.floor(elapsed / length), seconds = elapsed - pass * length;
  const beat = map ? map.beats(map.seconds(timing.cycle.start) + seconds) - timing.cycle.start : seconds / length * timing.cycle.beats;
  return {pass, seconds, fraction: Math.min(1, Math.max(0, beat / timing.cycle.beats))};
}

// How a step is counted aloud. Steps that divide the counted beat use its syllables (1 & 2 &, 1 trip let, 1 e & a);
// steps longer than a count use the count they fall on; any other division (three across four) counts its own steps.
export function countOf(steps, cycle, index) {
  const per = steps / cycle.counts, bar = cycle.countsPerBar;
  const numbered = count => {
    const inBar = count % bar;
    return cycle.bars > 1 ? `${Math.floor(count / bar) + 1}:${inBar + 1}` : String(inBar + 1);
  };
  if (Number.isInteger(per) && SYLLABLES[per] && per > 1) {
    const sub = index % per;
    return {label: sub ? SYLLABLES[per][sub] : numbered(Math.floor(index / per)), onCount: !sub, scheme: 'subdivision'};
  }
  if (per === 1) return {label: numbered(index), onCount: true, scheme: 'counts'};
  if (Number.isInteger(cycle.counts / steps)) return {label: numbered(index * cycle.counts / steps), onCount: true, scheme: 'counts'};
  return {label: String(index + 1), onCount: false, scheme: 'own'};
}

// The cycle's counted beats, for the outer scale: [{fraction, label, bar}].
export function countMarks(cycle) {
  return Array.from({length: cycle.counts}, (_, i) => ({fraction: i / cycle.counts, label: String((i % cycle.countsPerBar) + 1),
    bar: i % cycle.countsPerBar === 0}));
}

// The step of a Ring sounding at a fraction of the cycle.
export const stepAt = (steps, fraction) => Math.min(steps - 1, Math.floor(fraction * steps + 1e-9));

// A short text of a Ring for its accessible name: "4 steps: hit, rest, …".
export function describeRing(current) {
  const struck = current.cells.filter(sounding).length, held = current.cells.filter(c => c === 'hold').length;
  return `${current.steps} step${current.steps === 1 ? '' : 's'}, ${struck} struck${held ? `, ${held} held` : ''}`;
}
