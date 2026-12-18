// SPDX-License-Identifier: GPL-3.0-or-later
// Musical Time in the browser (Mia 0.12): the same projection as tools/timemap.py, for display only.
// Quarter-note beats stay canonical. Constant tempo uses the historical expression beat*60/tempo. A ramp is linear
// in musical position, so its elapsed time is the closed form 60/k*ln(1+k*x/t0). Edits always go through Core.

const UNITS = {"1/2": 2, "3/4": 3, "1/4": 1, "3/8": 1.5, "1/8": .5, "3/16": .75, "1/16": .25};
const cache = new WeakMap();

export function quarterBpm(point) {
  return point.bpm * UNITS[point.unit || "1/4"];
}

function defaultGroups(numerator, denominator) {
  if (denominator >= 8 && numerator % 3 === 0 && numerator > 3) return Array(numerator / 3).fill(3);
  if (denominator >= 8 && [5, 7, 11, 13].includes(numerator)) return [...Array((numerator - 3) / 2).fill(2), 3];
  return Array(numerator).fill(1);
}

export function timeMap(project) {
  if (cache.has(project)) return cache.get(project);
  const time = project.time;
  const constant = !time || time.tempo.length === 1;
  const header = project.tempo;
  const segments = [];
  if (!constant) {
    let elapsed = 0;
    time.tempo.forEach((point, index) => {
      const next = time.tempo[index + 1];
      const t0 = quarterBpm(point), t1 = next && point.transition === "linear" ? quarterBpm(next) : null;
      const segment = {start: point.beat, end: next ? next.beat : Infinity, t0, t1, seconds: elapsed, id: point.id};
      segment.k = t1 === null ? 0 : (t1 - t0) / (segment.end - segment.start);
      segments.push(segment);
      if (next) elapsed += span(segment, next.beat - point.beat);
    });
  }
  function span(segment, x) {
    return segment.k ? 60 / segment.k * Math.log1p(segment.k * x / segment.t0) : x * 60 / segment.t0;
  }
  function covered(segment, s) {
    return segment.k ? segment.t0 / segment.k * Math.expm1(segment.k * s / 60) : s * segment.t0 / 60;
  }
  const byBeat = beat => segments[Math.max(0, segments.findLastIndex(s => s.start <= beat))];
  const bySeconds = seconds => segments[Math.max(0, segments.findLastIndex(s => s.seconds <= seconds))];
  const seconds = beat => {
    if (constant) return beat * 60 / header;
    if (beat < 0) return beat * 60 / segments[0].t0;
    const s = byBeat(beat);
    return s.seconds + span(s, beat - s.start);
  };
  const beats = value => {
    if (constant) return value * header / 60;
    if (value < 0) return value * segments[0].t0 / 60;
    const s = bySeconds(value);
    return s.start + covered(s, value - s.seconds);
  };
  const tempoAt = beat => {
    if (constant) return header;
    const s = byBeat(Math.max(0, beat));
    return s.t0 + s.k * (Math.max(0, beat) - s.start);
  };
  // Meter: bars start at the pickup; the pickup is bar 0.
  const [numerator, denominator] = (project.meter || "4/4").split("/").map(Number);
  const points = time ? time.meter : [{id: "header", beat: 0, numerator, denominator}];
  const pickup = time?.pickup || 0;
  const meters = [];
  points.forEach((point, index) => {
    const meter = {...point, barBeats: 4 * point.numerator / point.denominator, unit: 4 / point.denominator,
                   groups: point.grouping || defaultGroups(point.numerator, point.denominator)};
    if (index === 0) { meters.push({start: pickup, meter, bar: 1}); return; }
    const previous = meters[meters.length - 1];
    if (point.beat === previous.start) { previous.meter = meter; return; }
    meters.push({start: point.beat, meter, bar: previous.bar + Math.round((point.beat - previous.start) / previous.meter.barBeats)});
  });
  function barOf(beat) {
    if (beat < pickup) return {bar: 0, start: 0, length: pickup, meter: meters[0].meter, offset: beat};
    const m = meters[Math.max(0, meters.findLastIndex(item => item.start <= beat))];
    const index = Math.floor((beat - m.start) / m.meter.barBeats + 1e-9);
    const start = m.start + index * m.meter.barBeats;
    return {bar: m.bar + index, start, length: m.meter.barBeats, meter: m.meter, offset: beat - start};
  }
  function barLines(from, to) {
    const lines = pickup && from <= 0 ? [0] : [];
    meters.forEach((m, i) => {
      const stop = meters[i + 1]?.start ?? Infinity;
      let position = m.start + Math.max(0, Math.ceil((from - m.start) / m.meter.barBeats - 1e-9)) * m.meter.barBeats;
      for (; position <= to && position < stop; position += m.meter.barBeats) lines.push(position);
    });
    return [...new Set(lines)].sort((a, b) => a - b);
  }
  function label(beat) {
    const where = barOf(beat), unit = where.meter.unit;
    const offset = where.bar === 0 ? where.offset + where.meter.barBeats - pickup : where.offset;
    const index = offset / unit, whole = Math.floor(index + 1e-9), rest = Math.round((index - whole) * 1000) / 1000;
    // Display rounding: a remainder that rounds to a full beat labels the next beat (and its bar or meter).
    if (rest >= 1) return label(beat + (whole + 1 - index) * unit);
    return `${where.bar}.${whole + 1}${rest ? "+" + rest : ""}`;
  }
  function nearestBar(beat) {
    const lines = barLines(Math.max(0, beat - 64), beat + 64);
    return lines.reduce((best, line) => Math.abs(line - beat) < Math.abs(best - beat) ? line : best, lines[0] ?? 0);
  }
  const map = {constant, seconds, beats, tempoAt, barOf, barLines, label, nearestBar, segments, meters, pickup,
               tempoPoints: time ? time.tempo : [{id: null, beat: 0, bpm: header}],
               meterText: beat => barOf(beat).meter.numerator + "/" + barOf(beat).meter.denominator};
  cache.set(project, map);
  return map;
}

// The musical extent of a placed Audio Clip: unstretched audio covers more beats where the tempo is faster.
export function audioClipPlacement(clip, project) {
  const map = timeMap(project);
  const start = clip.anchor === "time" ? map.beats(clip.start_seconds) : clip.start;
  const frames = Math.ceil((clip.source_end - clip.source_start) * clip.repeats * project.sample_rate / clip.source_rate);
  const end = map.beats(map.seconds(start) + frames / project.sample_rate);
  return {start, duration: end - start};
}

// The song end that holds material reaching beat `end`: the arrangement end when it already does, else the end of
// the bar `end` falls in, in the meter there. extendBy is the length of the Section to append, rounded up to a
// microbeat; existing placements never move.
export function songReach(project, end) {
  if (end <= project.beats) return {end, songEnd: project.beats, extendBy: 0};
  const bar = timeMap(project).barOf(end);
  const songEnd = bar.offset > 1e-9 ? bar.start + bar.length : bar.start;
  const extendBy = Math.ceil((songEnd - project.beats) * 1e6 - 1e-6) / 1e6;
  return {end, songEnd: project.beats + extendBy, extendBy};
}

// How far audio of `seconds` placed at `start` reaches, and the song end that holds it. `margin` frames at
// `sampleRate` absorb the render's frame rounding at the boundary.
export function audioReach(project, start, seconds, {sampleRate = project.sample_rate || 48000, margin = 4} = {}) {
  const map = timeMap(project);
  return {start, ...songReach(project, map.beats(map.seconds(start) + seconds + margin / sampleRate))};
}

// ---- Position of a Step ------------------------------------------------------------------------------------
// Where one Step of an even grid falls in musical time, as a musician counts it: bar, Beat (the counted pulse of the
// meter, numerator per bar), the subdivision of that Beat and the spoken count ("2", "e of 2", "& of 2", "a of 2",
// "trip of 2", "let of 2"). Exact integer arithmetic, shared by the Beat Maker's Step inspector and the
// Academy's counting lesson so both say the same thing about the same Step.
//
// A grid is {steps, bars, countsPerBar, denominator}: `steps` equal Steps over `bars` bars of countsPerBar/denominator.
// It is one of:
//   beats        one Step per Beat
//   coarse       a Step lasts a whole number of Beats; every Step starts on a Beat
//   subdivided   a whole number of Steps per Beat (eighths, sixteenths, triplets...); off-beat Steps get a syllable
//   uneven       the Steps do not divide the Beats evenly (5 across 4): no syllable is invented, the exact fraction of
//                the way from one Beat to the next is given instead

const gcd = (a, b) => (b ? gcd(b, a % b) : Math.abs(a));
const SYLLABLES = Object.freeze({'1/2': '&', '1/4': 'e', '3/4': 'a', '1/3': 'trip', '2/3': 'let'});
const COUNTING = Object.freeze({2: ['', '&'], 3: ['', 'trip', 'let'], 4: ['', 'e', '&', 'a']});
const NOTE_VALUES = Object.freeze({1: 'whole', 2: 'half', 4: 'quarter', 8: 'eighth', 16: 'sixteenth', 32: 'thirty-second', 64: 'sixty-fourth'});
const ordinal = n => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;
const powerOfTwo = n => n > 0 && (n & (n - 1)) === 0;

// The name of `per` equal Steps in a Beat whose note value is 1/denominator: "sixteenths", "eighth-note triplets".
export function subdivisionName(per, denominator) {
  if (powerOfTwo(per) && NOTE_VALUES[denominator * per]) return `${NOTE_VALUES[denominator * per]}s`;
  if (per % 3 === 0 && powerOfTwo(per / 3) && NOTE_VALUES[denominator * per / 3 * 2]) return `${NOTE_VALUES[denominator * per / 3 * 2]}-note triplets`;
  if (per === 5) return 'quintuplets';
  return `${per} equal steps`;
}

export function gridOf({steps, bars = 1, countsPerBar, denominator = 4}) {
  const counts = bars * countsPerBar;
  const kind = steps === counts ? 'beats' : steps % counts === 0 ? 'subdivided' : counts % steps === 0 ? 'coarse' : 'uneven';
  return {steps, bars, countsPerBar, denominator, counts, kind, per: kind === 'subdivided' ? steps / counts : kind === 'beats' ? 1 : null,
    beatsPerStep: kind === 'coarse' ? counts / steps : null,
    name: kind === 'subdivided' ? subdivisionName(steps / counts, denominator) : kind === 'beats' ? `${NOTE_VALUES[denominator] || `1/${denominator}`}s` : null};
}

// The position of Step `index` (from 0) of the grid.
export function positionOf(grid, index) {
  const g = grid.kind ? grid : gridOf(grid);
  const ticks = index * g.counts, beatIndex = Math.floor(ticks / g.steps), rest = ticks % g.steps;
  const common = gcd(rest, g.steps), offset = rest ? [rest / common, g.steps / common] : [0, 1];
  const bar = Math.floor(beatIndex / g.countsPerBar) + 1, beat = (beatIndex % g.countsPerBar) + 1;
  const onBeat = rest === 0;
  const syllable = onBeat ? '' : g.kind === 'subdivided' ? SYLLABLES[`${offset[0]}/${offset[1]}`] || null : null;
  const spoken = onBeat ? String(beat) : syllable ? `${syllable} of ${beat}` : null;
  const subdivision = g.kind === 'subdivided' ? {index: (index % g.per) + 1, of: g.per, name: g.name} : null;
  const next = beat === g.countsPerBar ? (bar < g.bars ? `beat 1 of bar ${bar + 1}` : 'the end of the loop') : `beat ${beat + 1}`;
  let detail;
  if (g.kind === 'subdivided') detail = `${ordinal(subdivision.index)} of ${g.per} ${g.name} in beat ${beat}`;
  else if (g.kind === 'beats') detail = 'On the beat: one step per beat';
  else if (g.kind === 'coarse') detail = `On the beat: one step every ${g.beatsPerStep} beats`;
  else detail = `${g.steps} steps across ${g.counts} beats do not divide them evenly; ${onBeat ? `this step starts on beat ${beat}` : `${offset[0]}/${offset[1]} of the way from beat ${beat} to ${next}`}`;
  const counting = COUNTING[g.per] ? COUNTING[g.per].map((s, i) => (i ? s : String(beat))) : null;
  return {step: index + 1, bar, bars: g.bars, beat, beats: g.countsPerBar, onBeat, offset, syllable, spoken, subdivision, detail,
    counting, countingAt: counting ? index % g.per : -1, grid: g.kind,
    label: onBeat ? String(beat) : syllable || '·',
    text: `Bar ${bar} · beat ${beat}${onBeat ? '' : spoken ? ` · ${spoken}` : ` + ${offset[0]}/${offset[1]}`}`};
}
