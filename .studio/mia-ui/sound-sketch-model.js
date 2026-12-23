// SPDX-License-Identifier: GPL-3.0-or-later
export const SKETCH_FORMAT = 'mia-sound-sketch/1';
export const SOURCES = Object.freeze(['clicks', 'tone']);

const scale = (key, label, min, max, {log = false, unit = '', digits = 2, whole = false} = {}) =>
  Object.freeze({key, label, min, max, log, unit, digits, whole});

export const SCALES = Object.freeze({
  rate: scale('rate', 'Speed', 1, 200, {log: true, unit: 'per second', digits: 0}),
  pitch: scale('pitch', 'Pitch', 30, 4000, {log: true, unit: 'Hz', digits: 0}),
  level: scale('level', 'Level', 0, 1),
  attack: scale('attack', 'Attack', 0.001, 1, {log: true, unit: 's', digits: 3}),
  length: scale('length', 'Length', 0.02, 3, {log: true, unit: 's'}),
  harmonics: scale('harmonics', 'Harmonics', 1, 32, {whole: true, digits: 0}),
  brightness: scale('brightness', 'Brightness', 0, 1),
  noise: scale('noise', 'Noise', 0, 1),
  drop: scale('drop', 'Pitch drop', 0, 24, {unit: 'semitones', digits: 0, whole: true}),
});
export const CONTROLS = Object.freeze(Object.keys(SCALES));

export const DEFAULT_SKETCH = Object.freeze({source: 'tone', rate: 2, pitch: 220, level: 0.6, attack: 0.005, length: 0.6, hold: false,
  harmonics: 1, brightness: 1, noise: 0, drop: 0});

export const TIMING = Object.freeze({holdSeconds: 0.5, dropSeconds: 0.06, silence: 0.001, clickSeconds: 0.001});
export const SPECTRUM_RANGE = Object.freeze([20, 20000]);
const DARKEST_TILT = 2;
const NOISE_CEILING = Object.freeze([400, 16000]);

export function validateSketch(value) {
  if (!value || typeof value !== 'object') throw new TypeError('A Sound Sketch is an object of values');
  if (!SOURCES.includes(value.source)) throw new TypeError(`A Sound Sketch source is one of ${SOURCES.join(', ')}`);
  if (typeof value.hold !== 'boolean') throw new TypeError('Hold is on or off');
  const sketch = {source: value.source, hold: value.hold};
  for (const key of CONTROLS) {
    const s = SCALES[key], v = value[key];
    if (!Number.isFinite(v) || v < s.min || v > s.max) throw new RangeError(`${s.label} takes ${s.min} to ${s.max}${s.unit ? ` ${s.unit}` : ''}`);
    if (s.whole && v !== Math.round(v)) throw new RangeError(`${s.label} takes whole numbers`);
    sketch[key] = v;
  }
  return Object.freeze(sketch);
}
export const sketchOf = (...overrides) => validateSketch(Object.assign({}, DEFAULT_SKETCH, ...overrides));

export function positionOf(key, value) {
  const s = SCALES[key];
  return s.log ? Math.log(value / s.min) / Math.log(s.max / s.min) : (value - s.min) / (s.max - s.min);
}
export function valueAt(key, position) {
  const s = SCALES[key], p = Math.min(1, Math.max(0, position));
  const value = s.log ? s.min * (s.max / s.min) ** p : s.min + p * (s.max - s.min);
  return Math.min(s.max, Math.max(s.min, s.whole ? Math.round(value) : value));
}
export function formatValue(key, value) {
  const s = SCALES[key];
  const digits = s.log && value >= 10 ? 0 : s.digits;
  return `${value.toFixed(digits)}${s.unit ? ` ${s.unit}` : ''}`;
}

export function harmonicLevels(sketch) {
  const tilt = 1 + (1 - sketch.brightness) * DARKEST_TILT;
  return Array.from({length: sketch.harmonics}, (_, i) => 1 / (i + 1) ** tilt);
}
const peakOf = levels => {
  let peak = 0;
  for (let i = 0; i < 256; i++) {
    const phase = (i / 256) * 2 * Math.PI;
    peak = Math.max(peak, Math.abs(levels.reduce((sum, a, n) => sum + a * Math.sin((n + 1) * phase), 0)));
  }
  return peak || 1;
};
export const noiseBand = sketch => [Math.min(sketch.pitch, NOISE_CEILING[1] / 2),
  NOISE_CEILING[0] * (NOISE_CEILING[1] / NOISE_CEILING[0]) ** sketch.brightness];

function seededNoise(seed) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 31 - 1; };
}

export function waveform(sketch, {seconds = 0.02, points = 240} = {}) {
  const levels = harmonicLevels(sketch), peak = peakOf(levels), random = seededNoise(7);
  return Array.from({length: points}, (_, i) => {
    const t = (i / (points - 1)) * seconds;
    if (sketch.source === 'clicks') return [t, (t * sketch.rate) % 1 < Math.max(TIMING.clickSeconds * sketch.rate, 1 / points) ? sketch.level : 0];
    const tone = levels.reduce((sum, a, n) => sum + a * Math.sin(2 * Math.PI * (n + 1) * sketch.pitch * t), 0) / peak;
    return [t, sketch.level * ((1 - sketch.noise) * tone + sketch.noise * random())];
  });
}

export function spectrum(sketch) {
  if (sketch.source === 'clicks') return {partials: [], noise: null};
  const levels = harmonicLevels(sketch);
  const partials = levels.map((a, n) => ({harmonic: n + 1, hz: (n + 1) * sketch.pitch, level: a * (1 - sketch.noise) * sketch.level}))
    .filter(p => p.hz <= SPECTRUM_RANGE[1]);
  const [low, high] = noiseBand(sketch);
  return {partials, noise: sketch.noise > 0 ? {low, high, level: sketch.noise * sketch.level} : null};
}
export function spectralCentroid(sketch) {
  const {partials, noise} = spectrum(sketch);
  let weight = 0, sum = 0;
  for (const p of partials) { weight += p.level; sum += p.level * Math.log2(p.hz); }
  if (noise) { weight += noise.level; sum += noise.level * (Math.log2(noise.low) + Math.log2(noise.high)) / 2; }
  return weight ? 2 ** (sum / weight) : 0;
}

export const soundingSeconds = sketch => sketch.attack + (sketch.hold ? TIMING.holdSeconds : 0) + sketch.length;
const decayAt = (sketch, sinceDecay) => TIMING.silence ** Math.min(1, sinceDecay / sketch.length);

export function envelopeAt(sketch, t) {
  if (t < 0) return 0;
  if (t < sketch.attack) return t / sketch.attack;
  const held = sketch.hold ? TIMING.holdSeconds : 0;
  if (t < sketch.attack + held) return 1;
  return decayAt(sketch, t - sketch.attack - held);
}
export function envelope(sketch, points = 120) {
  const total = soundingSeconds(sketch);
  return Array.from({length: points}, (_, i) => { const t = (i / (points - 1)) * total; return [t, envelopeAt(sketch, t) * sketch.level]; });
}
export const pitchAt = (sketch, t) => sketch.pitch * 2 ** ((sketch.drop / 12) * Math.max(0, 1 - t / TIMING.dropSeconds));

export const ROLES = Object.freeze({
  kick: {name: 'Kick', pitch: [30, 90], seconds: [0.05, 0.5], noise: [0, 0.3], drop: [6, 24], attack: [0.001, 0.02]},
  hat: {name: 'Hi-hat', pitch: [2000, 4000], seconds: [0.02, 0.3], noise: [0.7, 1], drop: [0, 24], attack: [0.001, 0.02]},
  bass: {name: 'Bass', pitch: [30, 130], seconds: [0.15, 4.5], noise: [0, 0.2], drop: [0, 2], attack: [0.001, 0.2]},
  lead: {name: 'Lead', pitch: [260, 1500], seconds: [0.1, 4.5], noise: [0, 0.2], drop: [0, 2], attack: [0.001, 0.3], harmonics: [3, 32]},
});
const ROLE_WORDS = Object.freeze({
  pitch: ['raise it', 'lower it'], seconds: ['make it longer', 'make it shorter'], noise: ['add noise', 'take noise out'],
  drop: ['add a pitch drop', 'take the pitch drop out'], attack: ['let it start more slowly', 'let it start at once'],
  harmonics: ['add harmonics', 'take harmonics out'],
});
const roleFeatures = sketch => ({pitch: sketch.pitch, seconds: soundingSeconds(sketch), noise: sketch.noise, drop: sketch.drop,
  attack: sketch.attack, harmonics: sketch.harmonics});

export function roleFit(sketch, roleId) {
  const role = ROLES[roleId], features = roleFeatures(sketch), missing = [];
  for (const [feature, value] of Object.entries(features)) {
    const range = role[feature];
    if (!range) continue;
    if (value < range[0]) missing.push({feature, advice: ROLE_WORDS[feature][0]});
    else if (value > range[1]) missing.push({feature, advice: ROLE_WORDS[feature][1]});
  }
  return {role: roleId, name: role.name, fits: missing.length === 0, missing};
}
export const roleOf = sketch => Object.keys(ROLES).find(id => roleFit(sketch, id).fits) || null;

const semitones = (a, b) => 12 * Math.log2(a / b);
const ratioSteps = (a, b) => Math.log2(a / b);
export const TOLERANCE = Object.freeze({rate: 0.2, pitch: 1, level: 0.15, attack: 1.2, length: 0.7, harmonics: 0.6, brightness: 0.2, noise: 0.2, drop: 3});
const DISTANCE = Object.freeze({
  rate: ratioSteps, pitch: semitones, attack: ratioSteps, length: ratioSteps, harmonics: ratioSteps,
  level: (a, b) => a - b, brightness: (a, b) => a - b, noise: (a, b) => a - b, drop: (a, b) => a - b,
});
const DIFFERENCE_WORDS = Object.freeze({
  rate: ['too slow', 'too fast'], pitch: ['too low', 'too high'], level: ['too soft', 'too loud'],
  attack: ['starts too suddenly', 'starts too slowly'], length: ['too short', 'too long'],
  harmonics: ['too few harmonics', 'too many harmonics'], brightness: ['too dark', 'too bright'],
  noise: ['too little noise', 'too much noise'], drop: ['too little pitch drop', 'too much pitch drop'],
});

export function differences(target, attempt, keys, tolerance = TOLERANCE) {
  return keys.map(key => {
    const distance = DISTANCE[key](attempt[key], target[key]);
    const close = Math.abs(distance) <= tolerance[key] + 1e-9;
    return {key, distance, close, words: close ? '' : DIFFERENCE_WORDS[key][distance < 0 ? 0 : 1]};
  });
}
export const matches = (target, attempt, keys, tolerance = TOLERANCE) => differences(target, attempt, keys, tolerance).every(d => d.close);
