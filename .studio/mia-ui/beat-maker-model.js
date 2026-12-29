// SPDX-License-Identifier: GPL-3.0-or-later
// The Beat Maker's rhythm, without a browser: Parts drawn as concentric rings, Part 1 innermost and each later Part
// outside the one before. Each Part is an equal division of one cycle of bars into steps that are struck, accented, held (the stroke before it lasts longer) or rest. Every step position is an
// exact fraction of the cycle in quarter-note beats; seconds come only from the composition's Tempo Map, and the n-th
// pass of the loop is placed from the loop origin by n whole cycles, so a long audition never drifts.
// The struck steps are Pattern Events (onset, gate, trigger key, velocity), so the same rhythm can later become a
// Pattern through the composition's revision-checked operations.

import {SHAPE_CODE, isNeutral, readShapeCode, shapeCode, shapedSound} from './beat-shape.js';

export const BEAT_LIMITS = Object.freeze({rings: 4, minSteps: 1, maxSteps: 24, maxBars: 4, lookahead: 0.12, interval: 0.025,
  release: 0.004, window: 512});
export const STROKES = Object.freeze(['hit', 'accent', 'hold', 'rest']);
export const VELOCITY = Object.freeze({hit: 92, accent: 124});
export const TRIGGER_KEYS = Object.freeze([36, 38, 42, 46]);
const TRIGGER_KINDS = Object.freeze({36: 'kick', 38: 'snare', 42: 'hat', 46: 'hat'});

// The percussion Sound Object to offer a Part that has none: one of the kind its trigger key names, not yet taken by
// another Part, else any free one. sounds: library items {id, graph, kind: {id}}; only graph ones can be placed.
export function suggestSound(key, sounds, taken = new Set()) {
  const graph = (sounds || []).filter(item => item.graph);
  return graph.find(item => item.kind?.id === TRIGGER_KINDS[key] && !taken.has(item.id)) || graph.find(item => !taken.has(item.id)) || graph[0] || null;
}

const SYLLABLES = {2: ['', '&'], 3: ['', 'trip', 'let'], 4: ['', 'e', '&', 'a']};
const sounding = cell => cell === 'hit' || cell === 'accent';
const whole = value => Math.max(BEAT_LIMITS.minSteps, Math.min(BEAT_LIMITS.maxSteps, Math.round(Number(value) || 0)));

// A Part's colour is a named swatch of the presentation palette, resolved by the theme; these four sit about a
// quarter of the hue circle apart, so neighbouring Parts never look alike.
export const RING_COLOURS = Object.freeze(['cyan', 'orange', 'purple', 'lime']);

export function ring({id, steps, hits = [], accents = [], holds = [], sound = 'click', key, muted = false, soloed = false, colour = null, shape = null}) {
  const n = whole(steps), cells = Array(n).fill('rest');
  for (const i of hits) if (i >= 0 && i < n) cells[i] = 'hit';
  for (const i of accents) if (i >= 0 && i < n) cells[i] = 'accent';
  for (const i of holds) if (i > 0 && i < n && cells[i - 1] !== 'rest') cells[i] = 'hold';
  return {id, steps: n, cells, sound, key: key ?? TRIGGER_KEYS[0], muted: Boolean(muted), soloed: Boolean(soloed), colour, shape: isNeutral(shape) ? null : shape};
}

// The first Part colour no other Part wears, else the one after the last Part's.
export function freeColour(rings) {
  const worn = new Set(rings.map(r => r.colour));
  return RING_COLOURS.find(colour => !worn.has(colour)) || RING_COLOURS[rings.length % RING_COLOURS.length];
}

export function rhythm({bars = 1, rings = []} = {}) {
  const coloured = [];
  for (const r of rings.slice(0, BEAT_LIMITS.rings)) coloured.push(r.colour ? r : {...r, colour: freeColour(coloured)});
  return {bars: Math.max(1, Math.min(BEAT_LIMITS.maxBars, Math.round(bars))), rings: coloured};
}

// A new draft: one Part that strikes every counted beat of one bar, accented on the downbeat (four in 4/4), on the
// kick's trigger key, so Play sounds at once.
export function freshRhythm(countsPerBar = 4) {
  const steps = whole(countsPerBar);
  return rhythm({rings: [ring({id: 'r1', steps, accents: [0], hits: Array.from({length: steps - 1}, (_, i) => i + 1), key: TRIGGER_KEYS[0]})]});
}

// A copy of a Part appended outermost, with the next free id and colour, so every existing Part keeps its number;
// refused at the Part limit.
export function duplicateRing(value, index) {
  const source = value.rings[index];
  if (!source || value.rings.length >= BEAT_LIMITS.rings) return null;
  const copy = {...source, id: freeRingId(value.rings), cells: source.cells.slice(), soloed: false, colour: freeColour(value.rings)};
  return {value: {...value, rings: [...value.rings, copy]}, index: value.rings.length};
}

export function freeRingId(rings) {
  const used = new Set(rings.map(r => r.id));
  let n = 1; while (used.has(`r${n}`)) n++;
  return `r${n}`;
}

// Part n is numbered n everywhere and sits on the n-th ring from the centre; the outermost ring keeps the circle's
// full radius, so a single Part is drawn as large as the circle allows.
export const ringRadius = (index, count, {outer, gap}) => outer - (count - 1 - index) * gap;

// The Parts heard in the audition: with any Part soloed only the soloed ones, and never a muted one. Solo is for
// listening only; what is added to the arrangement follows mute alone.
export function heardRings(value) {
  const soloing = value.rings.some(r => r.soloed && !r.muted);
  return value.rings.map(r => !r.muted && (!soloing || r.soloed));
}

const range = (n, every, from = 0) => Array.from({length: n}, (_, i) => i).filter(i => i % every === from);

// Starting points that show what the circle can hold: one silent Part on the counted beats to draw or record into,
// straight eighths, a shuffled triplet whose first two steps are one held stroke, and three against four.
export const PRESETS = Object.freeze({
  empty: {label: 'Empty', make: (countsPerBar = 4) => rhythm({rings: [ring({id: 'r1', steps: countsPerBar, key: TRIGGER_KEYS[0]})]})},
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

// ---- Snap or free --------------------------------------------------------------------------------------------------
// A Part places its strokes exactly on its steps (Snap) or anywhere on its ring (Free). A free Part carries `offsets`:
// for each struck step, how far its stroke sits from it, in steps (negative is earlier); a snapped Part has none.
export const FREE_LIMITS = Object.freeze({perStep: 1000, apart: 1 / 16, nudge: 0.05});
const around = (at, steps) => ((at % steps) + steps) % steps;
const toFreeGrid = at => Math.round(at * FREE_LIMITS.perStep) / FREE_LIMITS.perStep;
// The way round the ring from one place to another, the shorter side: negative is anticlockwise.
export function turnBetween(from, to, steps) {
  const forward = around(to - from, steps);
  return forward > steps / 2 ? forward - steps : forward;
}
export const isFree = current => Array.isArray(current.offsets);
const offsetOf = (current, index) => current.offsets?.[index] || 0;

export function setFree(current, free) {
  if (free === isFree(current)) return current;
  if (free) return {...current, offsets: current.cells.map(() => 0)};
  const {offsets, ...snapped} = current;
  return snapped;
}

// The Part with other cells: a step that stays struck keeps its place, a newly struck one starts exactly on its step.
export function withCells(current, cells) {
  const next = {...current, cells};
  if (isFree(current)) next.offsets = cells.map((cell, i) => sounding(cell) && sounding(current.cells[i]) ? offsetOf(current, i) : 0);
  return next;
}

// Where a step is drawn on the ring, in steps from the top: a held step goes with its stroke, a rest stays on the grid.
export function placeOf(current, index) {
  const stroke = strokeOf(current, index);
  return stroke < 0 ? index : around(toFreeGrid(index + offsetOf(current, stroke)), current.steps);
}
export const stepOffset = (current, index) => sounding(current.cells[index]) ? offsetOf(current, index) : 0;

// Puts the stroke of step `from` at `place` (in steps from the top) and leaves every other stroke where it is. The
// stroke then belongs to the nearest step no other stroke has: {ring, at: that step, refused}.
export function slideStroke(current, from, place) {
  if (!isFree(current)) return {ring: current, at: from, refused: 'This Part snaps to its steps.'};
  if (!sounding(current.cells[from])) return {ring: current, at: from, refused: 'Only a struck step can be moved.'};
  const {steps, cells} = current, others = cells.flatMap((cell, i) => sounding(cell) && i !== from ? [placeOf(current, i)] : []);
  const near = at => others.find(other => Math.abs(turnBetween(other, at, steps)) < FREE_LIMITS.apart - 1e-9);
  let at = around(toFreeGrid(place), steps);
  const close = near(at);
  if (close !== undefined) at = around(toFreeGrid(close + (turnBetween(close, at, steps) < 0 ? -1 : 1) * Math.ceil(FREE_LIMITS.apart * FREE_LIMITS.perStep) / FREE_LIMITS.perStep), steps);
  if (near(at) !== undefined) return {ring: current, at: from, refused: 'There is no room between those two strokes.'};
  const free = cells.flatMap((cell, i) => sounding(cell) && i !== from ? [] : [i]);
  const home = free.reduce((best, i) => Math.abs(turnBetween(i, at, steps)) < Math.abs(turnBetween(best, at, steps)) - 1e-9 ? i : best);
  const moved = moveStroke(current, from, home).ring, offsets = moved.offsets.slice();
  offsets[home] = toFreeGrid(turnBetween(home, at, steps));
  return {ring: {...moved, offsets}, at: home, refused: null};
}

// When each stroke starts and how long it lasts, in steps from the top and in order: it lasts its own step and its
// holds, but never past the next stroke or the end of the loop.
export function strokeSpans(current) {
  const starts = current.cells.flatMap((cell, step) => sounding(cell) ? [{step, at: placeOf(current, step)}] : []).sort((a, b) => a.at - b.at);
  return starts.map((start, i) => ({...start, lasts: Math.min(lengthOf(current, start.step), (starts[i + 1]?.at ?? current.steps) - start.at)}))
    .filter(span => span.lasts > 0);
}

// The step whose place the loop passed last, at a fraction of the cycle.
export function litStep(current, fraction) {
  if (!isFree(current)) return stepAt(current.steps, fraction);
  const now = fraction * current.steps + 1e-9, places = current.cells.map((_, i) => placeOf(current, i));
  const latest = list => list.reduce((best, i) => best < 0 || places[i] > places[best] ? i : best, -1);
  const passed = latest(places.flatMap((at, i) => at <= now ? [i] : []));
  return passed < 0 ? latest(places.map((_, i) => i)) : passed;
}

// ---- Part patterns -------------------------------------------------------------------------------------------
// A starting pattern for one Part, made for the meter at the loop's start: one bar of it, repeated for every bar of
// the loop. Straight, Offbeat, Syncopated and Euclidean sit on halves of the counted beat (Euclidean on quarters
// where the Part has room), Triplet and Shuffle on thirds, Four-on-the-floor on the counts; Empty keeps the Part's
// steps and rests them all. A pattern the meter cannot hold says why instead of being made.
const groupsOfThree = halves => {
  const groups = [];
  let left = halves;
  while (left > 4) { groups.push(3); left -= 3; }
  if (left === 4) groups.push(2, 2); else if (left) groups.push(left);
  return groups;
};
const coprime = (a, b) => divisor(a, b) === 1;
const compoundMeter = meter => meter.denominator === 8 && meter.numerator % 3 === 0 && meter.numerator > 3;

export const RING_PATTERNS = Object.freeze({
  straight: {label: 'Straight', hint: 'Every half count, the bar’s first accented', per: 2,
    bar: n => ({hits: range(n, 1)})},
  offbeat: {label: 'Offbeat', hint: 'Between the counts only: the “&”s', per: 2,
    bar: n => ({hits: range(n, 2, 1), accented: false})},
  triplet: {label: 'Triplet', hint: 'Three even strokes to every count', per: 3,
    bar: n => ({hits: range(n, 1)})},
  syncopated: {label: 'Syncopated', hint: 'Halves grouped 3 + 3 + 2, so strokes land off the count', per: 2,
    bar: n => {
      const hits = [];
      groupsOfThree(n).reduce((at, size) => { hits.push(at); return at + size; }, 0);
      return hits.every(at => at % 2 === 0) ? {refused: 'the bar is too short to move a stroke off its counts'} : {hits};
    }},
  four: {label: 'Four-on-the-floor', hint: 'One stroke on every count', per: 1,
    bar: (n, meter) => compoundMeter(meter) ? {refused: `${meter.numerator}/${meter.denominator} is counted in threes: try Shuffle or Straight`}
      : n % 2 ? {refused: `it needs an even number of counts in the bar, and ${meter.numerator}/${meter.denominator} has ${n}`} : {hits: range(n, 1)}},
  shuffle: {label: 'Shuffle', hint: 'Long–short: the first two thirds of each count held', per: 3,
    bar: (n, meter) => compoundMeter(meter) ? {refused: `${meter.numerator}/${meter.denominator} already moves in threes: try Straight`}
      : {hits: [...range(n, 3), ...range(n, 3, 2)], holds: range(n, 3, 1)}},
  euclidean: {label: 'Euclidean', hint: 'Strokes spread as evenly as the steps allow', per: [4, 2],
    bar: n => {
      const ideal = n * 5 / 16, near = [];
      for (let k = 2; k < n; k++) if (coprime(k, n)) near.push(k);
      const k = near.sort((a, b) => Math.abs(a - ideal) - Math.abs(b - ideal) || a - b)[0];
      return k ? {hits: range(n, 1).filter(i => (i * k) % n < k), spread: k} : {refused: 'the bar has too few steps to spread strokes unevenly'};
    }},
  empty: {label: 'Empty', hint: 'Every step a rest; the steps stay', per: 0, bar: () => ({hits: []})},
});

// The pattern for `current` in the loop's cycle ({bars, countsPerBar, meter}): {ring} keeping the Part's identity,
// sound, key, colour, mute and solo, or {refused} with the reason.
export function ringPattern(id, current, cycle) {
  const pattern = RING_PATTERNS[id];
  if (!pattern || !current) return {refused: 'There is no such pattern.'};
  const bars = cycle.bars, counts = cycle.countsPerBar;
  if (!pattern.per) return {ring: withCells(current, current.cells.map(() => 'rest'))};
  const options = [pattern.per].flat(), per = options.find(p => counts * p * bars <= BEAT_LIMITS.maxSteps) ?? options.at(-1);
  const n = counts * per, total = n * bars;
  if (total > BEAT_LIMITS.maxSteps) {
    return {refused: `${pattern.label} needs ${total} steps for ${bars} bar${bars === 1 ? '' : 's'} of ${cycle.meter.numerator}/${cycle.meter.denominator}; a Part holds at most ${BEAT_LIMITS.maxSteps}: choose fewer bars.`};
  }
  const made = pattern.bar(n, cycle.meter);
  if (made.refused) return {refused: `${pattern.label}: ${made.refused}.`};
  const every = list => Array.from({length: bars}, (_, b) => (list || []).map(i => i + b * n)).flat();
  const accents = made.accented === false ? [] : Array.from({length: bars}, (_, b) => b * n).filter(i => (made.hits || []).includes(i % n));
  const cells = ring({id: current.id, steps: total, hits: every(made.hits), accents, holds: every(made.holds)}).cells;
  return {ring: {...current, steps: total, cells, ...(isFree(current) ? {offsets: cells.map(() => 0)} : {})}};
}

// Every pattern with whether it fits the cycle: [{id, label, hint, ring, refused}].
export const ringPatterns = (current, cycle) => Object.entries(RING_PATTERNS).map(([id, p]) => ({id, label: p.label, hint: p.hint, ...ringPattern(id, current, cycle)}));

// A new step count keeps every stroke that falls exactly on a step of the new division (4 → 8 keeps all of them;
// 4 → 3 keeps only the downbeat); a hold whose stroke is gone becomes a rest.
export function resize(current, steps) {
  const n = whole(steps), cells = Array(n).fill('rest');
  current.cells.forEach((cell, i) => {
    if (cell === 'rest' || (i * n) % current.steps) return;
    cells[(i * n) / current.steps] = cell;
  });
  const resized = {...current, steps: n, cells: settle(cells)};
  if (isFree(current)) resized.offsets = resized.cells.map((cell, i) => sounding(cell) ? toFreeGrid(offsetOf(current, i * current.steps / n) * n / current.steps) : 0);
  return resized;
}

// A hold continues the stroke before it; one with nothing to continue is a rest.
const divisor = (a, b) => b ? divisor(b, a % b) : a;

// Triplet when the Part's steps per counted beat, as a reduced fraction, have a factor of three.
export function divisionOf(steps, counts) {
  return (steps / divisor(steps, Math.max(1, counts))) % 3 === 0 ? 'triplet' : 'straight';
}

export function swapDivision(current, counts) {
  const triplet = divisionOf(current.steps, counts) === 'triplet';
  const steps = triplet ? current.steps * 2 / 3 : current.steps * 3 / 2;
  if (!Number.isInteger(steps) || steps < BEAT_LIMITS.minSteps || steps > BEAT_LIMITS.maxSteps) {
    return {ring: current, refused: `${current.steps} steps have no ${triplet ? 'straight' : 'triplet'} counterpart within ${BEAT_LIMITS.minSteps} to ${BEAT_LIMITS.maxSteps} steps.`};
  }
  return {ring: resize(current, steps), refused: ''};
}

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
  return {ring: withCells(current, settle(cells)), refused: null};
}

// ---- One step: inspected, set and drawn ----------------------------------------------------------------------------
// A step's base is hit, hold or rest; Accent is the emphasis of a hit. Its velocity is its stroke's, and its length
// the steps its stroke lasts: the stroke's own and every hold after it, up to the next stroke or the end of the Part.
export function strokeOf(current, index) {
  let at = index;
  while (at > 0 && current.cells[at] === 'hold') at--;
  return sounding(current.cells[at]) ? at : -1;
}
export function lengthOf(current, index) {
  let held = 1;
  while (index + held < current.steps && current.cells[index + held] === 'hold') held++;
  return held;
}
export function roomOf(current, index) {
  let room = 1;
  while (index + room < current.steps && !sounding(current.cells[index + room])) room++;
  return room;
}

// Everything the Step inspector shows of one step, in beats of the cycle; stepGrid is the grid its counting reads.
export function stepFacts(current, index, cycle) {
  const cell = current.cells[index], step = cycle.beats / current.steps, onset = placeOf(current, index) * step;
  const stroke = strokeOf(current, index), length = stroke < 0 ? 0 : lengthOf(current, stroke);
  return {cell, base: sounding(cell) ? 'hit' : cell, accent: cell === 'accent', stroke, length, room: stroke < 0 ? 0 : roomOf(current, stroke),
    velocity: stroke < 0 ? 0 : VELOCITY[current.cells[stroke]], onset, step, offset: stroke < 0 ? 0 : offsetOf(current, stroke), gate: (strokeSpans(current).find(span => span.step === stroke)?.lasts ?? 0) * step, holdable: index > 0 && current.cells[index - 1] !== 'rest'};
}
export const stepGrid = (steps, cycle) => ({steps, bars: cycle.bars, countsPerBar: cycle.countsPerBar, denominator: cycle.meter.denominator});

// Gives one step a cell (hit, accent, hold or rest) whatever it had: the same cell again changes nothing.
export function setCell(current, index, cell) {
  if (!STROKES.includes(cell) || index < 0 || index >= current.steps) return {ring: current, refused: 'There is no such step.'};
  if (cell === 'hold' && (index === 0 || current.cells[index - 1] === 'rest'))
    return {ring: current, refused: index === 0 ? 'The first step has no stroke before it to hold.' : 'Hold continues the stroke before it; that step is a rest.'};
  if (current.cells[index] === cell) return {ring: current, refused: null};
  const cells = current.cells.slice();
  cells[index] = cell;
  return {ring: withCells(current, settle(cells)), refused: null};
}

// Makes the stroke at `index` last `length` steps: the steps after it up to the next stroke become holds or rests.
// No other stroke changes.
export function setLength(current, index, length) {
  if (!sounding(current.cells[index])) return {ring: current, refused: 'Only a struck step has a length.'};
  const room = roomOf(current, index), n = Math.round(Number(length));
  if (n < 1 || n > room) return {ring: current, refused: `This stroke can last 1 to ${room} step${room === 1 ? '' : 's'} before the next stroke.`};
  const cells = current.cells.slice();
  for (let k = 1; k < room; k++) cells[index + k] = k < n ? 'hold' : 'rest';
  return {ring: withCells(current, cells), refused: null};
}

// Moves the stroke on `from`, with its holds, to `to` on the same Part; a stroke already on `to` takes its place on
// `from`, so the two swap and no stroke is lost. Each keeps its length as far as the next stroke allows.
export function moveStroke(current, from, to) {
  if (![from, to].every(i => Number.isInteger(i) && i >= 0 && i < current.steps)) return {ring: current, refused: 'There is no such step.'};
  if (!sounding(current.cells[from])) return {ring: current, refused: 'Only a struck step can be moved.'};
  if (from === to) return {ring: current, refused: null};
  const strokes = current.cells.flatMap((cell, at) => sounding(cell) ? [{at, cell, length: lengthOf(current, at), offset: offsetOf(current, at)}] : []);
  const moved = strokes.find(s => s.at === from), displaced = strokes.find(s => s.at === to);
  moved.at = to;
  if (displaced) displaced.at = from;
  const cells = Array(current.steps).fill('rest');
  for (const s of strokes) cells[s.at] = s.cell;
  for (const s of strokes) for (let k = 1; k < s.length && s.at + k < current.steps && cells[s.at + k] === 'rest'; k++) cells[s.at + k] = 'hold';
  const next = {...current, cells};
  if (isFree(current)) {
    next.offsets = cells.map(() => 0);
    for (const s of strokes) next.offsets[s.at] = s.offset;
  }
  return {ring: next, refused: null};
}

// What a drag in Draw mode does, decided on its first step: it adds the drawing stroke, or erases where the first step
// already has it. Revisiting a step in the same drag changes nothing more.
export const drawAction = (cell, stroke) => cell === stroke ? 'erase' : 'add';
export const drawCell = (action, stroke) => action === 'erase' ? 'rest' : stroke;

// The steps of a Part that an edit changed: [[index, before, after]], with the offsets before and after where a stroke
// slid; undoing writes only these back.
export function cellChanges(before, after) {
  if (before.steps !== after.steps) return null;
  return before.cells.flatMap((cell, i) => {
    const slid = [offsetOf(before, i), offsetOf(after, i)];
    if (slid[0] !== slid[1]) return [[i, cell, after.cells[i], ...slid]];
    return cell === after.cells[i] ? [] : [[i, cell, after.cells[i]]];
  });
}
const changedOffset = (current, change, side) => change[side + 2] ?? offsetOf(current, change[0]);
export const showsChanges = (current, changes, side) => changes.every(change => current.cells[change[0]] === change[side] && offsetOf(current, change[0]) === changedOffset(current, change, side));
export function revertCells(current, changes, side = 1, free = isFree(current)) {
  const cells = current.cells.slice();
  for (const change of changes) cells[change[0]] = change[side];
  const next = withCells(setFree(current, free), settle(cells));
  if (free) for (const change of changes) if (sounding(next.cells[change[0]])) next.offsets[change[0]] = changedOffset(current, change, side);
  return next;
}

// ---- Comparing sounds and strokes --------------------------------------------------------------------------------
// While a Part's sounds are compared, the running loop plays the Part as if every stroke on it were the candidate
// stroke: Hit and Accent set every struck step's loudness, Hold lets each stroke last until the next is due (on a
// Part struck on every step, every second stroke holds the one before), and Rest silences the Part. The Part itself
// is unchanged; only Apply writes its sound.
export function previewRing(current, stroke) {
  if (stroke === 'rest') return withCells(current, current.cells.map(() => 'rest'));
  if (stroke === 'hit' || stroke === 'accent') return withCells(current, current.cells.map(cell => sounding(cell) ? stroke : cell));
  if (stroke !== 'hold') return current;
  const out = [];
  current.cells.forEach((cell, i) => {
    const before = i ? out[i - 1] : 'rest';
    out.push(sounding(cell) ? (sounding(before) ? 'hold' : cell) : before === 'rest' ? 'rest' : 'hold');
  });
  return withCells(current, out);
}

// One stroke heard alone, a step of `step` seconds long: its strokes ({at, gate, velocity} in seconds) and how long
// it lasts. Hold is heard in context: the stroke alone for one step, a step of rest, then held through the next step.
export function strokeDemo(stroke, step) {
  const one = (at, steps, velocity = VELOCITY.hit) => ({at: at * step, gate: steps * step, velocity});
  const strokes = {hit: [one(0, 1)], accent: [one(0, 1, VELOCITY.accent)], hold: [one(0, 1), one(2, 2)], rest: []}[stroke] || [];
  return {strokes, seconds: (stroke === 'hold' ? 4 : 1) * step};
}

// Whether a stroke can be told apart with a sound: {state, note}. state 'ok', 'same' (heard exactly as Hit, because
// the sound ends within one step) or 'silent' (Rest). seconds: the sound's length, or null while it is not known.
export function strokeFit(stroke, {name, seconds = null, step}) {
  if (stroke === 'rest') return {state: 'silent', note: 'Rest is silence: nothing sounds for the step.'};
  if (stroke !== 'hold') return {state: 'ok', note: ''};
  if (seconds !== null && seconds <= step + BEAT_LIMITS.release) {
    return {state: 'same', note: `${name} ends within one step (${seconds.toFixed(2)} s of ${step.toFixed(2)} s), so Hold sounds like Hit.`};
  }
  return {state: 'ok', note: ''};
}

// The cycle the rhythm loops over: whole bars of the meter at the loop origin, in beats and in seconds.
export function cycleOf(map, origin, bars) {
  const start = Math.max(0, Number(origin) || 0), bar = map.barOf(start);
  const beats = bars * bar.length;
  return {start, bars, beats, seconds: map.seconds(start + beats) - map.seconds(start), meter: bar.meter,
    counts: Math.round(beats / bar.meter.unit), countsPerBar: bar.meter.numerator, tempo: map.tempoAt(start),
    label: map.label(start), signature: `${bar.meter.numerator}/${bar.meter.denominator}`};
}

// The struck steps of one Part: onset and gate in beats within the cycle. A gate covers the step and every hold after it.
export function ringEvents(current, beats, ringIndex = 0) {
  const step = beats / current.steps;
  return strokeSpans(current).map(span => {
    const cell = current.cells[span.step];
    return {ring: ringIndex, id: current.id, step: span.step, onset: (span.at * beats) / current.steps, gate: span.lasts * step,
      key: current.key, velocity: VELOCITY[cell], accent: cell === 'accent'};
  });
}

// The rhythm as Pattern material: an extent of one cycle and its Events in onset order (Part order at equal onsets).
export function patternOf(value, beats) {
  const events = value.rings.flatMap((r, i) => r.muted ? [] : ringEvents(r, beats, i));
  events.sort((a, b) => a.onset - b.onset || a.ring - b.ring);
  return {extent: beats, events: events.map(({onset, gate, key, velocity}) => ({onset, gate, key, velocity}))};
}

// Every Event placed in seconds from the loop origin through the Tempo Map; the same for every pass.
export function timingOf(value, map, origin) {
  const cycle = cycleOf(map, origin, value.bars), zero = map.seconds(cycle.start);
  const at = beat => map.seconds(cycle.start + beat) - zero, heard = heardRings(value);
  const events = value.rings.flatMap((r, i) => heard[i] ? ringEvents(r, cycle.beats, i) : [])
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

// The step of a Part sounding at a fraction of the cycle.
export const stepAt = (steps, fraction) => Math.min(steps - 1, Math.floor(fraction * steps + 1e-9));

// A short text of a Part for its accessible name: "4 steps: hit, rest, …".
export function describeRing(current) {
  const struck = current.cells.filter(sounding).length, held = current.cells.filter(c => c === 'hold').length;
  return `${current.steps} step${current.steps === 1 ? '' : 's'}, ${struck} struck${held ? `, ${held} held` : ''}`;
}

// ---- The rhythm in the arrangement ---------------------------------------------------------------------------
// A beat is one Pattern of trigger Events on one Beat Track, whose kit Instrument plays each Part's sound on the
// Part's own trigger key; it is placed as Clips from the insertion point. A Part sent to a chosen percussion Track is
// its own Pattern there instead, as every Part was before kits. The Pattern's description carries one line per Part
// that the Beat Maker reads back, so a placed beat can be opened again; the Events stay the authority for what sounds.

export const ARRANGE_LIMITS = Object.freeze({repeats: 8});
export const RHYTHM_MARK = 'Beat Maker rhythm';
const CELL_CODES = Object.freeze({hit: 'x', accent: 'X', hold: '-', rest: '.'});
const CODE_CELLS = Object.freeze(Object.fromEntries(Object.entries(CELL_CODES).map(([cell, code]) => [code, cell])));
const RING_LINE = new RegExp('^Beat Maker rhythm · ring (\\d) · (\\d) bars? · (\\d{1,2}) steps? · ([xX.-]{1,24}) · key (\\d{1,3})(?: · sound (\\S+))?(?: · (free)(?: ([0-9a-z-]+))?)?(?: · shape (' + SHAPE_CODE + '))?');
const PLACE_WIDTH = 3;
const DESCRIPTION_LIMIT = 1000;
const micro = value => Math.round(value * 1e6) / 1e6;
const sounds = r => !r.muted && r.cells.some(sounding);

// A free Part's places for its line, one per struck step in step order: '-' on the step, else three base-36 digits.
function placesText(current) {
  return current.cells.flatMap((cell, i) => sounding(cell) ? [offsetOf(current, i)
    ? Math.round(placeOf(current, i) * FREE_LIMITS.perStep).toString(36).padStart(PLACE_WIDTH, '0') : '-'] : []).join('');
}
function readPlaces(text, cells) {
  const places = (text || '').match(/-|[0-9a-z]{3}/g) || [];
  let at = 0;
  return cells.map((cell, i) => {
    const place = sounding(cell) ? places[at++] ?? '-' : '-';
    return place === '-' ? 0 : toFreeGrid(turnBetween(i, around(parseInt(place, 36) / FREE_LIMITS.perStep, cells.length), cells.length));
  });
}

export function ringLine(current, {index, bars, sound = '', shape = null}) {
  const cells = current.cells.map(cell => CELL_CODES[cell]).join(''), places = isFree(current) ? placesText(current) : '';
  return `${RHYTHM_MARK} · ring ${index + 1} · ${bars} bar${bars === 1 ? '' : 's'} · ${current.steps} step${current.steps === 1 ? '' : 's'} · ${cells} · key ${current.key}${sound ? ` · sound ${sound}` : ''}${isFree(current) ? ` · free${places ? ` ${places}` : ''}` : ''}${isNeutral(shape) ? '' : ` · shape ${shapeCode(shape)}`}`;
}

// The Part a Pattern description carries, or null when the Pattern was not made by the Beat Maker.
export function readRingLine(text) {
  const found = RING_LINE.exec(text || '');
  if (!found) return null;
  const [, index, bars, steps, codes, key, sound, free, places, shape] = found;
  if (codes.length !== Number(steps) || Number(key) > 127 || Number(bars) > BEAT_LIMITS.maxBars || Number(index) > BEAT_LIMITS.rings) return null;
  const cells = settle([...codes].map(code => CODE_CELLS[code]));
  return {index: Number(index) - 1, bars: Number(bars), steps: Number(steps), cells, key: Number(key), sound: sound || '', shape: readShapeCode(shape),
    ...(free ? {offsets: readPlaces(places, cells)} : {})};
}

const ringOfLine = (id, line) => ({...ring({id, steps: line.steps, key: line.key, shape: line.shape}), cells: line.cells, ...(isFree(line) ? {offsets: line.offsets} : {})});

// A Part's struck steps as trigger Events in quarter-note beats of one cycle, rounded to a millionth of a beat so a
// gate that ends where the next stroke starts meets it exactly.
export function ringTriggers(current, beats) {
  const at = step => micro(step * beats / current.steps);
  return strokeSpans(current).map(span => {
    const onset = at(span.at);
    return {kind: 'trigger', beat: onset, duration: micro(at(span.at + span.lasts) - onset), key: current.key, velocity: VELOCITY[current.cells[span.step]]};
  }).filter(event => event.duration > 0);
}

export function readRingLines(text) {
  return String(text || '').split('\n').map(readRingLine).filter(Boolean);
}

export const KIT_PATH = 'project:Assets/GraphKits/';
export const KIT_LIMITS = Object.freeze({members: 16});
export const KIT_KEYS = Object.freeze([...TRIGGER_KEYS, ...Array.from({length: 47}, (_, i) => 35 + i).filter(key => !TRIGGER_KEYS.includes(key))]);
export const isKitInstrument = instrument => instrument?.engine === 'sfizz' && String(instrument.path || '').startsWith(KIT_PATH);
const trackInstrument = (project, trackId) => {
  const track = (project.tracks || []).find(item => item.id === trackId);
  return (project.instruments || []).find(item => item.id === track?.instrument) || null;
};
export const isKitTrack = (project, trackId) => isKitInstrument(trackInstrument(project, trackId));
export const kitTracks = project => (project.tracks || []).filter(track => isKitTrack(project, track.id)).map(track => ({id: track.id, name: track.name || track.id}));
const patternOfClip = (project, clip) => (project.patterns || []).find(item => item.id === clip.pattern && item.revision === clip.pattern_revision);

// The kit a Beat Track plays, as the Beat Maker wrote it: trigger key → sound in its shape (shapedSound), from the lines of every Pattern placed
// on the Track.
export function trackKit(project, trackId) {
  const kit = new Map();
  for (const clip of project.clips || []) {
    if (clip.track !== trackId) continue;
    for (const line of readRingLines(patternOfClip(project, clip)?.description)) if (line.sound && !kit.has(line.key)) kit.set(line.key, shapedSound(line.sound, line.shape));
  }
  return kit;
}

// Trigger keys for the Parts of one beat on a kit. A Part keeps its key while the kit plays its sound there or the key
// is free; otherwise it takes a key the kit already plays its sound on, or the next free key, so the kit only grows and
// every other Clip on the Track keeps sounding as it did. parts: [{index, key, sound}].
export function allocateKit(parts, kit = new Map()) {
  const next = new Map(kit), used = new Set(), keys = {};
  for (const {index, key, sound} of parts) {
    const fits = candidate => !used.has(candidate) && (!next.has(candidate) || next.get(candidate) === sound);
    let chosen = fits(key) ? key : [...next].find(([candidate, plays]) => plays === sound && !used.has(candidate))?.[0];
    if (chosen === undefined) chosen = KIT_KEYS.find(candidate => !next.has(candidate) && !used.has(candidate));
    if (chosen === undefined || (!next.has(chosen) && next.size >= KIT_LIMITS.members)) throw new RangeError(`The Beat Track's kit plays ${KIT_LIMITS.members} sounds at most: place this beat on a new Beat Track.`);
    used.add(chosen);
    next.set(chosen, sound);
    keys[index] = chosen;
  }
  const grown = next.size !== kit.size || [...next].some(([key, sound]) => kit.get(key) !== sound);
  return {keys, kit: next, grown};
}

// The Events and Part lines of one beat. parts: [{index, ring, key, sound}] in Part order; a part with `kept` (the
// Events of a muted placed Part) keeps them as they are.
function beatContent(parts, {bars, beats}) {
  const events = [], lines = [];
  for (const part of parts) {
    const r = {...part.ring, key: part.key};
    events.push(...(part.kept || ringTriggers(r, beats)));
    lines.push(ringLine(r, {index: part.index, bars, sound: part.sound, shape: r.shape}));
  }
  events.sort((a, b) => a.beat - b.beat || a.key - b.key);
  const description = lines.join('\n');
  if (description.length > DESCRIPTION_LIMIT) throw new RangeError('This beat has too many freely placed strokes to be stored: set one Part back to Snap.');
  return {events, description};
}

export const soundingRings = value => value.rings.map((r, index) => ({ring: r, index})).filter(({ring: r}) => sounds(r));

// Where `repeats` placements of a `beats`-long loop from `anchor` end, and the song end that holds them: the
// arrangement's end, or songEnd(end), the end of the bar the loop ends in (musical-time.js songReach).
export function placementReach({beats, anchor, arrangement, repeats = 1, songEnd = end => end}) {
  const start = micro(Math.max(0, Number(anchor) || 0)), end = micro(start + Math.round(Number(repeats)) * beats);
  if (end <= arrangement + 1e-9) return {start, end, songEnd: arrangement, extendBy: 0};
  const reached = micro(Math.max(end, songEnd(end)));
  return {start, end, songEnd: reached, extendBy: micro(reached - arrangement)};
}

// One revision that adds the rhythm: per sounding Part a new percussion Track (or the chosen Track), its Pattern and
// `repeats` Clips one cycle apart from `anchor`. targets[index]: {track} or {instrument, trackName}. A loop that passes
// the arrangement's end is refused unless `extend`, which appends one Section exactly long enough.
// targets[index] may also be {kit: true}: the Part joins the beat on `beat`, {track, assign?, keys} (a Beat Track,
// changed to the kit Instrument `assign` when its kit grows) or {instrument, trackName, keys} (a new Beat Track).
export function arrangePlan({value, beats, anchor, arrangement, repeats = 1, extend = false, songEnd, targets, beat = null, sounds: soundOf = () => '', name = 'Beat'}) {
  const rings = soundingRings(value);
  if (!rings.length) throw new RangeError('Every Part is silent or muted: strike a step first.');
  const times = Math.round(Number(repeats));
  if (!(times >= 1 && times <= ARRANGE_LIMITS.repeats)) throw new RangeError(`Place the loop 1 to ${ARRANGE_LIMITS.repeats} times.`);
  const {start, end, extendBy, songEnd: reached} = placementReach({beats, anchor, arrangement, repeats: times, songEnd});
  if (extendBy && !extend) throw new RangeError(`The loop would end at beat ${end}, after the end of the arrangement at beat ${micro(arrangement)}: choose Extend song, place it earlier or fewer times.`);
  const steps = [];
  if (extendBy) steps.push({action: 'section_append', args: {name: name.slice(0, 100), duration: extendBy}});
  const placed = [];
  const kitted = rings.filter(({index}) => targets[index]?.kit);
  if (kitted.length) {
    if (!beat || (!beat.track && !beat.instrument)) throw new RangeError('The beat has no Beat Track to play on.');
    let track = beat.track;
    if (!track) {
      steps.push({action: 'instrument_track_create', args: {instrument_id: beat.instrument, changes: {name: (beat.trackName || name).slice(0, 80)}}});
      track = {$ref: [steps.length - 1, 'id']};
      steps.push({action: 'track_context_set', args: {track_id: track, roles: ['percussion'], pitchedness: 'unpitched'}});
    } else if (beat.assign) steps.push({action: 'instrument_track_assign', args: {instrument_id: beat.assign, track_id: track}});
    const content = beatContent(kitted.map(({ring: r, index}) => ({index, ring: r, key: beat.keys[index], sound: soundOf(index)})), {bars: value.bars, beats});
    steps.push({action: 'pattern_create', args: {name: name.slice(0, 100), duration: micro(beats), ...content}});
    const pattern = steps.length - 1;
    for (let pass = 0; pass < times; pass++)
      steps.push({action: 'clip_place', args: {pattern: {$ref: [pattern, 'id']}, pattern_revision: 1, track, start: micro(start + pass * beats)}});
    for (const {index} of kitted) placed.push({ring: index, pattern});
  }
  for (const {ring: r, index} of rings) {
    const target = targets[index];
    if (target?.kit) continue;
    if (!target || (!target.track && !target.instrument)) throw new RangeError(`Part ${index + 1} has no Track to play on.`);
    let track = target.track;
    if (!track) {
      steps.push({action: 'instrument_track_create', args: {instrument_id: target.instrument, changes: {name: (target.trackName || `${name} ${index + 1}`).slice(0, 80)}}});
      track = {$ref: [steps.length - 1, 'id']};
      steps.push({action: 'track_context_set', args: {track_id: track, roles: ['percussion'], pitchedness: 'unpitched'}});
    }
    steps.push({action: 'pattern_create', args: {name: `${name} · Part ${index + 1}`.slice(0, 100), duration: micro(beats),
      description: ringLine(r, {index, bars: value.bars, sound: soundOf(index)}), events: ringTriggers(r, beats)}});
    const pattern = steps.length - 1;
    for (let pass = 0; pass < times; pass++)
      steps.push({action: 'clip_place', args: {pattern: {$ref: [pattern, 'id']}, pattern_revision: 1, track, start: micro(start + pass * beats)}});
    placed.push({ring: index, pattern});
  }
  return {steps, extendBy, songEnd: reached, rings: placed, first: start, last: end};
}

// One revision that writes the edited Parts of a placed rhythm. origins[index]: {clip, pattern, revision, others}
// for a Part opened from the arrangement (`others`: the other Clips of that Pattern, updated only when `everywhere`).
// An opened Part becomes the next revision of its Pattern, keeping the identity of every Event that is unchanged in
// onset and key; a Part without an origin is added at `anchor` like a new rhythm; a muted or unchanged Part is left as
// it is (`kept`).
// beat: the opened beat on its Beat Track, {origin, keys, assign?}: every Part in `keys` is written into the next
// revision of its one Pattern (a muted placed Part keeps its Events), and the Track changes to the kit `assign` first.
export function revisePlan({value, beats, anchor, origins, sources, targets = [], beat = null, everywhere = false, sounds: soundOf = () => '', name = 'Beat'}) {
  const steps = [], revised = [], added = [], kept = [];
  if (beat) {
    const {origin} = beat, source = origin.source || {events: []};
    const parts = value.rings.map((r, index) => ({r, index})).filter(({index}) => index in beat.keys).map(({r, index}) => {
      const placed = origins[index];
      if (r.muted && placed?.line) {
        const line = placed.line;
        kept.push(index);
        return {index, ring: ringOfLine(r.id, line), key: line.key, sound: line.sound,
          kept: source.events.filter(event => event.key === line.key)};
      }
      if (placed) revised.push({ring: index, clips: 0}); else added.push(index);
      return {index, ring: r, key: beat.keys[index], sound: soundOf(index) || placed?.line?.sound || ''};
    });
    const content = beatContent(parts, {bars: value.bars, beats});
    const unused = [...source.events];
    const events = content.events.map(event => {
      if (event.id) { const at = unused.findIndex(old => old.id === event.id); if (at >= 0) unused.splice(at, 1); return event; }
      const same = unused.findIndex(old => old.key === event.key && Math.abs(old.beat - event.beat) < 1e-6);
      return same < 0 ? event : {id: unused.splice(same, 1)[0].id, ...event};
    });
    const same = (a, b) => a.length === b.length && a.every((e, i) => e.beat === b[i].beat && e.duration === b[i].duration && e.key === b[i].key && e.velocity === b[i].velocity && e.kind === b[i].kind);
    if (beat.assign) steps.push({action: 'instrument_track_assign', args: {instrument_id: beat.assign, track_id: origin.track}});
    if (beat.assign || content.description !== source.description || !same(events, source.events)) {
      steps.push({action: 'pattern_derive', args: {pattern_id: origin.pattern, pattern_revision: origin.revision, mode: 'revision', events, description: content.description}});
      const derived = {$ref: [steps.length - 1, 'revision']};
      const clips = everywhere ? [origin.clip, ...(origin.others || [])] : [origin.clip];
      steps.push(clips.length > 1 ? {action: 'clip_update_many', args: {clip_ids: clips, pattern_revision: derived}}
        : {action: 'clip_update', args: {clip_id: origin.clip, pattern_revision: derived}});
      revised.forEach(entry => { entry.clips = clips.length; });
    } else {
      kept.push(...revised.map(entry => entry.ring), ...added);
      revised.length = 0; added.length = 0;
    }
  }
  value.rings.forEach((r, index) => {
    if (beat && index in beat.keys) return;
    const origin = origins[index];
    if (r.muted) { kept.push(index); return; }
    if (!origin) {
      if (!r.cells.some(sounding)) return;
      const target = targets[index];
      if (!target || (!target.track && !target.instrument)) throw new RangeError(`Part ${index + 1} has no Track to play on.`);
      let track = target.track;
      if (!track) {
        steps.push({action: 'instrument_track_create', args: {instrument_id: target.instrument, changes: {name: (target.trackName || `${name} ${index + 1}`).slice(0, 80)}}});
        track = {$ref: [steps.length - 1, 'id']};
        steps.push({action: 'track_context_set', args: {track_id: track, roles: ['percussion'], pitchedness: 'unpitched'}});
      }
      steps.push({action: 'pattern_create', args: {name: `${name} · Part ${index + 1}`.slice(0, 100), duration: micro(beats),
        description: ringLine(r, {index, bars: value.bars, sound: soundOf(index)}), events: ringTriggers(r, beats)}});
      steps.push({action: 'clip_place', args: {pattern: {$ref: [steps.length - 1, 'id']}, pattern_revision: 1, track, start: micro(anchor)}});
      added.push(index);
      return;
    }
    const source = sources[index] || {events: []};
    const unused = [...source.events];
    const events = ringTriggers(r, beats).map(event => {
      const same = unused.findIndex(old => old.key === event.key && Math.abs(old.beat - event.beat) < 1e-6);
      return same < 0 ? event : {id: unused.splice(same, 1)[0].id, ...event};
    });
    const description = ringLine(r, {index, bars: value.bars, sound: soundOf(index)});
    const same = (a, b) => a.length === b.length && a.every((e, i) => e.beat === b[i].beat && e.duration === b[i].duration && e.key === b[i].key && e.velocity === b[i].velocity && e.kind === b[i].kind);
    if (description === source.description && same(events, source.events)) { kept.push(index); return; }
    steps.push({action: 'pattern_derive', args: {pattern_id: origin.pattern, pattern_revision: origin.revision, mode: 'revision', events, description}});
    const derived = {$ref: [steps.length - 1, 'revision']};
    const clips = everywhere ? [origin.clip, ...(origin.others || [])] : [origin.clip];
    steps.push(clips.length > 1 ? {action: 'clip_update_many', args: {clip_ids: clips, pattern_revision: derived}}
      : {action: 'clip_update', args: {clip_id: origin.clip, pattern_revision: derived}});
    revised.push({ring: index, clips: clips.length});
  });
  if (!steps.length) throw new RangeError('Nothing to update: no Part changed.');
  return {steps, revised, added, kept};
}

// The Clips of a rhythm placed together: the Beat Maker Patterns whose Clips start where `clip` starts and last as
// long, one per Part, in Part order. Each carries its Part, its pinned Pattern revision and the other Clips of it.
export function placedRhythm(project, clipId) {
  const clip = (project.clips || []).find(item => item.id === clipId);
  if (!clip) return null;
  const pattern = (id, revision) => (project.patterns || []).find(item => item.id === id && item.revision === revision);
  const own = readRingLine(pattern(clip.pattern, clip.pattern_revision)?.description);
  if (!own) return null;
  if (isKitTrack(project, clip.track)) {
    const source = pattern(clip.pattern, clip.pattern_revision);
    const others = (project.clips || []).filter(other => other.pattern === clip.pattern && other.id !== clip.id).map(other => other.id);
    const lines = readRingLines(source.description).filter(line => line.bars === own.bars).sort((a, b) => a.index - b.index);
    const rings = lines.filter((line, i) => i === 0 || line.index !== lines[i - 1].index)
      .map(line => ({clip: clip.id, track: clip.track, pattern: clip.pattern, revision: clip.pattern_revision, source, line, others, kit: true}));
    return {start: clip.start, bars: own.bars, beats: clip.duration, rings, kit: {track: clip.track, clip: clip.id}};
  }
  const members = new Map();
  for (const item of project.clips || []) {
    if (Math.abs(item.start - clip.start) > 1e-9 || Math.abs(item.duration - clip.duration) > 1e-9) continue;
    const source = pattern(item.pattern, item.pattern_revision), line = readRingLine(source?.description);
    if (!line || line.bars !== own.bars || members.has(line.index) && item.id !== clip.id) continue;
    members.set(line.index, {clip: item.id, track: item.track, pattern: item.pattern, revision: item.pattern_revision, source, line,
      others: (project.clips || []).filter(other => other.pattern === item.pattern && other.id !== item.id).map(other => other.id)});
  }
  const rings = [...members.values()].sort((a, b) => a.line.index - b.line.index);
  return {start: clip.start, bars: own.bars, beats: clip.duration, rings};
}

// The editable rhythm of a placed rhythm: one Part per member, in Part order, with its origin.
export function rhythmOfPlaced(placed) {
  const rings = placed.rings.slice(0, BEAT_LIMITS.rings).map((member, i) => ringOfLine(`r${i + 1}`, member.line));
  return {value: rhythm({bars: placed.bars, rings}), origins: placed.rings.slice(0, BEAT_LIMITS.rings)};
}

// Tracks that play triggers: a native-speed sampler (it plays its sample whatever the key) or a Track authored as
// unpitched. A chromatic sampler would read a trigger key as a pitch, so it is not offered.
export function percussionTracks(project) {
  const instruments = new Map((project.instruments || []).map(item => [item.id, item]));
  const context = new Map((project.track_context || []).map(item => [item.track, item]));
  return (project.tracks || []).filter(track => {
    const instrument = instruments.get(track.instrument);
    if (isKitInstrument(instrument)) return false;
    if (instrument?.sample_pitch) return instrument.sample_pitch.mode === 'native';
    return context.get(track.id)?.pitchedness === 'unpitched';
  }).map(track => ({id: track.id, name: track.name || track.id}));
}

// The project Instrument already made from a graph Sound Object at native speed, so a second rhythm with the same
// sound reuses it instead of registering it again. assets: the project's asset records.
export function soundInstrument(project, assets, sound) {
  const made = new Set((assets || []).filter(asset => asset.origin_kind === 'graph-sound' && asset.source === sound.resource
    && !asset.shape && (asset.sound_owner ?? null) === (sound.owner ?? null) && asset.sample_pitch?.mode === 'native').map(asset => asset.id));
  return (project.instruments || []).find(item => item.engine === 'sfizz' && item.sample_pitch?.mode === 'native' && item.assets?.length === 1 && made.has(item.assets[0])) || null;
}

export const INPUT_FINGERS = Object.freeze(['index', 'middle', 'ring', 'pinky']);
export const INPUT_STROKES = Object.freeze({home: 'hit', reach: 'accent'});

export function inputKeys(layout, rings) {
  const keys = new Map();
  for (const key of layout.keys) {
    const part = INPUT_FINGERS.indexOf(key.finger), stroke = INPUT_STROKES[key.role];
    if (part < 0 || !stroke || !key.hand || part >= rings.length) continue;
    keys.set(key.id, {part, ring: rings[part].id, stroke, hand: key.hand});
  }
  return keys;
}

export function heardStep(steps, fraction) {
  const nearest = Math.round(fraction * steps);
  return {step: nearest % steps, wraps: nearest >= steps, ahead: nearest / steps > fraction + 1e-9};
}
