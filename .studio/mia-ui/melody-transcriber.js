// SPDX-License-Identifier: GPL-3.0-or-later
// On-device melody transcription (#30): one whistled or hummed line becomes proposed notes.
//
// This module knows nothing about the Mia interface, project storage or the network. Its input is mono audio
// (Float32Array and sample rate); its output is proposed notes in seconds of that audio, with flags, uncertain
// regions where no note is offered, rests and a pitch contour. It runs only when called (in the page's melody
// worker), so recording, audition and light editing never load or run it.
//
// Method: the signal is decimated to about 22-24 kHz; each 6.25 ms frame gets a YIN fundamental estimate (the
// cumulative mean normalized difference over a 30 ms window, computed with an FFT) and its level. Frames with a clear
// periodicity above the level gate are voiced. A Viterbi pass over semitone states plus a rest state groups voiced
// frames into notes; vibrato stays inside a note, a repeated pitch splits at a clear level dip and rise, and steady
// slides, very short stretches, unstable pitch and energy without a clear pitch become uncertain regions instead of
// notes. Times are not quantized and carry no tempo or meter.

export const METHOD = Object.freeze({id: 'mia-melody-yin', version: 1});
export const MELODY_LIMIT_SECONDS = 30;
export const DEFAULTS = Object.freeze({
  reference: 440,          // A4 of the equal-tempered reference, Hz
  fmin: 60,                // lowest fundamental searched, Hz (a low hum)
  fmax: 3400,              // highest fundamental searched, Hz (a high whistle)
  minimumNoteMs: 70,       // shorter pitched stretches are uncertain, never notes
  threshold: 0.15,         // YIN absolute threshold on the normalized difference
  voicedClarity: 0.72,     // a frame is pitched when 1 - d'(tau) reaches this
  switching: 8,            // log-likelihood cost of changing semitone state
  sigma: 0.45,             // semitones: spread of a held pitch around its state
  gateBelowPeakDb: 40,     // frames this far below the loudest frame are silence
  floorDbfs: -60,          // and never below this level
});

const NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
export const noteName = key => `${NAMES[((key % 12) + 12) % 12]}${Math.floor(key / 12) - 1}`;

const FLAG_TEXT = {
  'between-semitones': 'Sung or whistled between two semitones',
  unsteady: 'Pitch wavers more than a held note',
  octave: 'Octave jumps inside the note: the octave may be wrong',
  weak: 'Weak or breathy pitch evidence',
  short: 'Very short note',
  overtones: 'The pitch rests on overtones only (several sounds at once?): the note may be wrong',
};
const REGION_TEXT = {
  'no-clear-pitch': 'Sound without a clear pitch (breath, noise or a consonant): no note offered',
  slide: 'Slide between pitches: no note offered',
  'unstable-pitch': 'Pitch too unstable to be one note: no note offered',
  'too-short': 'Pitched stretch shorter than a note: no note offered',
};
export const describeFlag = flag => FLAG_TEXT[flag] || flag;
export const describeRegion = kind => REGION_TEXT[kind] || kind;

class Cancelled extends Error {
  constructor() { super('Transcription cancelled'); this.name = 'Cancelled'; }
}

// ---- Signal helpers --------------------------------------------------------------------------------------------

function decimate(samples, rate) {
  const factor = Math.max(1, Math.floor(rate / 22050 + 1e-9));
  if (factor === 1) return {signal: Float32Array.from(samples), rate};
  const cutoff = 0.45 / factor, half = 16 * factor, taps = new Float64Array(2 * half + 1);
  let sum = 0;
  for (let i = -half; i <= half; i++) {
    const sinc = i === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * i) / (Math.PI * i);
    const window = 0.42 + 0.5 * Math.cos(Math.PI * i / half) + 0.08 * Math.cos(2 * Math.PI * i / half);
    taps[i + half] = sinc * window;
    sum += taps[i + half];
  }
  for (let i = 0; i < taps.length; i++) taps[i] /= sum;
  const out = new Float32Array(Math.floor(samples.length / factor));
  for (let o = 0; o < out.length; o++) {
    const centre = o * factor;
    let acc = 0;
    for (let k = -half; k <= half; k++) {
      const j = centre + k;
      if (j >= 0 && j < samples.length) acc += samples[j] * taps[k + half];
    }
    out[o] = acc;
  }
  return {signal: out, rate: rate / factor};
}

// In-place iterative radix-2 FFT of (re, im), length a power of two.
function fft(re, im, inverse = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const angle = (inverse ? 2 : -2) * Math.PI / size, wr = Math.cos(angle), wi = Math.sin(angle);
    for (let start = 0; start < n; start += size) {
      let cr = 1, ci = 0;
      for (let k = 0; k < size / 2; k++) {
        const a = start + k, b = a + size / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const next = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = next;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

const midiOf = (hz, reference) => 69 + 12 * Math.log2(hz / reference);
const median = values => {
  if (!values.length) return NaN;
  const sorted = Float64Array.from(values).sort();
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const round = (value, digits = 3) => Math.round(value * 10 ** digits) / 10 ** digits;

// ---- Frame analysis --------------------------------------------------------------------------------------------

function frames(signal, rate, options, check) {
  const hop = Math.max(1, Math.round(rate / 160));
  const window = Math.round(rate * 0.03);
  const maxLag = Math.min(Math.floor(rate / options.fmin), Math.floor(rate * 0.02));
  const minLag = Math.max(2, Math.floor(rate / Math.min(options.fmax, rate * 0.45)));
  const length = window + maxLag + 2;
  let size = 1;
  while (size < length) size <<= 1;
  const count = Math.max(0, Math.floor((signal.length - window) / hop) + 1);
  const hz = new Float64Array(count), clarity = new Float64Array(count), level = new Float64Array(count);
  const ar = new Float64Array(size), ai = new Float64Array(size), br = new Float64Array(size), bi = new Float64Array(size);
  const squares = new Float64Array(length + 1), cmndf = new Float64Array(maxLag + 2);
  for (let f = 0; f < count; f++) {
    if (f % 128 === 0) check(f / Math.max(1, count));
    const start = f * hop;
    ar.fill(0); ai.fill(0); br.fill(0); bi.fill(0);
    squares[0] = 0;
    for (let j = 0; j < length; j++) {
      const v = start + j < signal.length ? signal[start + j] : 0;
      br[j] = v;
      if (j < window) ar[j] = v;
      squares[j + 1] = squares[j] + v * v;
    }
    const energy = squares[window];
    level[f] = energy > 0 ? 10 * Math.log10(energy / window) : -200;
    if (energy <= 1e-12) { hz[f] = NaN; clarity[f] = 0; continue; }
    fft(ar, ai); fft(br, bi);
    for (let k = 0; k < size; k++) {
      // conj(A) * B gives the cross-correlation r(tau) = sum_j a_j b_(j+tau).
      const re = ar[k] * br[k] + ai[k] * bi[k], im = ar[k] * bi[k] - ai[k] * br[k];
      ar[k] = re; ai[k] = im;
    }
    fft(ar, ai, true);
    let running = 0;
    cmndf[0] = 1;
    for (let tau = 1; tau <= maxLag + 1; tau++) {
      const d = Math.max(0, energy + (squares[tau + window] - squares[tau]) - 2 * ar[tau]);
      running += d;
      cmndf[tau] = running > 0 ? d * tau / running : 1;
    }
    let chosen = -1;
    for (let tau = minLag; tau <= maxLag; tau++) {
      if (cmndf[tau] < options.threshold) {
        while (tau + 1 <= maxLag && cmndf[tau + 1] < cmndf[tau]) tau++;
        chosen = tau;
        break;
      }
    }
    if (chosen < 0) {
      chosen = minLag;
      for (let tau = minLag + 1; tau <= maxLag; tau++) if (cmndf[tau] < cmndf[chosen]) chosen = tau;
    }
    const a = cmndf[chosen - 1], b = cmndf[chosen], c = cmndf[chosen + 1];
    const curvature = a - 2 * b + c;
    const shift = curvature > 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / curvature)) : 0;
    hz[f] = rate / (chosen + shift);
    clarity[f] = Math.max(0, 1 - b);
  }
  // A frame's time is the centre of its integration window.
  const times = Float64Array.from({length: count}, (_, f) => (f * hop + window / 2) / rate);
  return {hz, clarity, level, times, hop: hop / rate, window: window / rate};
}

// ---- Segmentation ----------------------------------------------------------------------------------------------

function viterbi(midi, voiced, clarity, low, high, options) {
  const states = high - low + 1, rest = states, n = midi.length;
  const back = new Int32Array((states + 1) * n);
  let score = new Float64Array(states + 1), next = new Float64Array(states + 1);
  const emit = (t, s) => {
    if (!voiced[t]) return s === rest ? 0 : -20;
    const prior = Math.log(Math.max(1 - clarity[t], 1e-3)) - 2;
    if (s === rest) return prior;
    const z = (midi[t] - (low + s)) / options.sigma;
    return -0.5 * z * z + Math.log(Math.max(clarity[t], 1e-3));
  };
  for (let s = 0; s <= states; s++) score[s] = emit(0, s);
  for (let t = 1; t < n; t++) {
    let best = 0;
    for (let s = 1; s <= states; s++) if (score[s] > score[best]) best = s;
    const jump = score[best] - options.switching;
    for (let s = 0; s <= states; s++) {
      const stay = score[s] >= jump;
      back[t * (states + 1) + s] = stay ? s : best;
      next[s] = (stay ? score[s] : jump) + emit(t, s);
    }
    [score, next] = [next, score];
  }
  const path = new Int32Array(n);
  let state = 0;
  for (let s = 1; s <= states; s++) if (score[s] > score[state]) state = s;
  for (let t = n - 1; t >= 0; t--) {
    path[t] = state;
    state = back[t * (states + 1) + state];
  }
  return {path, rest};
}

// Re-attacks inside a held pitch: the level dips clearly and rises again (a repeated note without a rest).
function reattacks(level, first, last, perSecond, minimumFrames) {
  const splits = [];
  const look = Math.round(0.12 * perSecond), rise = Math.round(0.08 * perSecond);
  let previous = first;
  for (let i = first + minimumFrames; i < last - minimumFrames; i++) {
    let before = -Infinity;
    for (let j = Math.max(previous, i - look); j < i; j++) before = Math.max(before, level[j]);
    const dip = level[i];
    if (dip > level[i - 1] || dip > level[i + 1]) continue;   // local minimum only
    let after = -Infinity;
    for (let j = i + 1; j <= Math.min(last - 1, i + rise); j++) after = Math.max(after, level[j]);
    if (before - dip >= 6 && after - dip >= 4) {
      splits.push(i);
      previous = i;
      i += minimumFrames;
    }
  }
  return splits;
}

function vibrato(cents, perSecond) {
  // Dominant 3-9 Hz modulation of a detrended cents contour: {rate, depth} or null.
  const n = cents.length;
  if (n < 0.3 * perSecond) return null;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) { sx += i; sy += cents[i]; sxx += i * i; sxy += i * cents[i]; }
  const slope = (n * sxy - sx * sy) / Math.max(1e-9, n * sxx - sx * sx), offset = (sy - slope * sx) / n;
  const x = cents.map((v, i) => v - (offset + slope * i));
  let energy = 0;
  for (const v of x) energy += v * v;
  const deviation = Math.sqrt(energy / n);
  if (deviation < 8) return null;
  let bestRate = 0, bestPower = 0, total = 0;
  for (let k = 1; k < n / 2; k++) {
    let re = 0, im = 0;
    for (let i = 0; i < n; i++) {
      const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1));
      re += x[i] * w * Math.cos(2 * Math.PI * k * i / n);
      im -= x[i] * w * Math.sin(2 * Math.PI * k * i / n);
    }
    const power = re * re + im * im, rate = k * perSecond / n;
    if (rate > 20) break;
    total += power;
    if (rate >= 3 && rate <= 9 && power > bestPower) { bestPower = power; bestRate = rate; }
  }
  if (!bestPower || bestPower < 0.35 * total) return null;
  return {rate_hz: round(bestRate, 2), depth_cents: round(Math.SQRT2 * deviation, 1)};
}

// Share of the energy of harmonics 1-10 of a frequency that harmonics 1-3 carry, over a note (at most 0.4 s of it).
// Almost none means the pitch rests on overtones alone: several sounds at once, or a missing fundamental.
function support(signal, rate, start, end, hz) {
  const first = Math.max(0, Math.round(start * rate)), last = Math.min(signal.length, first + Math.round(0.4 * rate), Math.round(end * rate));
  const n = last - first;
  if (n < 256 || !(hz > 0)) return null;
  const power = [];
  for (let k = 1; k <= 10 && k * hz < rate * 0.45; k++) {
    const w = 2 * Math.PI * k * hz / rate, c = 2 * Math.cos(w);
    let s1 = 0, s2 = 0;
    for (let i = 0; i < n; i++) {
      const s0 = signal[first + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1))) + c * s1 - s2;
      s2 = s1; s1 = s0;
    }
    power.push(s1 * s1 + s2 * s2 - c * s1 * s2);
  }
  const total = power.reduce((a, b) => a + b, 0);
  return total > 0 ? power.slice(0, 3).reduce((a, b) => a + b, 0) / total : null;
}

function fit(values) {
  const n = values.length;
  if (n < 4) return 0;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) { sx += i; sy += values[i]; sxx += i * i; sxy += i * values[i]; }
  return (n * sxy - sx * sy) / Math.max(1e-9, n * sxx - sx * sx);
}

// ---- Public entry ----------------------------------------------------------------------------------------------

// transcribeMelody(samples, sampleRate, {progress(fraction), cancelled(), ...DEFAULTS}) -> result (see the module notes).
export function transcribeMelody(samples, sampleRate, settings = {}) {
  const {progress = () => {}, cancelled = () => false, ...rest} = settings;
  const options = {...DEFAULTS, ...rest};
  if (!(samples instanceof Float32Array)) throw new TypeError('Melody transcription reads mono Float32Array samples');
  if (!(sampleRate >= 8000 && sampleRate <= 192000)) throw new RangeError('The sample rate must lie between 8 and 192 kHz');
  const seconds = samples.length / sampleRate;
  if (seconds > MELODY_LIMIT_SECONDS + 1e-6) throw new RangeError(`Select at most ${MELODY_LIMIT_SECONDS} s of audio to transcribe`);
  const check = fraction => {
    if (cancelled()) throw new Cancelled();
    progress(Math.min(0.95, fraction));
  };
  const base = {method: METHOD, seconds: round(seconds, 4), sample_rate: sampleRate, reference_hz: options.reference,
    notes: [], regions: [], rests: [], contour: [], tuning_cents: 0};
  let peak = 0;
  for (const v of samples) { const a = Math.abs(v); if (a > peak) peak = a; }
  if (!samples.length || peak < 10 ** (options.floorDbfs / 20)) {
    progress(1);
    return {...base, status: 'silent', reason: 'The selection is silent. Nothing to transcribe.'};
  }
  check(0);
  const {signal, rate} = decimate(samples, sampleRate);
  check(0.05);
  const frame = frames(signal, rate, options, f => check(0.05 + 0.8 * f));
  const n = frame.times.length, perSecond = 1 / frame.hop;
  if (!n) {
    progress(1);
    return {...base, status: 'no-melody', reason: 'The selection is too short to analyse.'};
  }
  const loudest = Math.max(...frame.level);
  // Steady background noise raises the gate: the typical level of clearly unpitched frames, when there are enough
  // of them to tell (a selection that is all melody has none), plus 6 dB, never closer than 12 dB to the loudest.
  const unpitched = [];
  for (let t = 0; t < n; t++) if (frame.clarity[t] < 0.5 && frame.level[t] > -150) unpitched.push(frame.level[t]);
  const background = unpitched.length >= 0.1 * n ? median(unpitched) + 6 : -Infinity;
  const gate = Math.max(options.floorDbfs, loudest - options.gateBelowPeakDb, Math.min(background, loudest - 12));
  const nyquistKey = midiOf(Math.min(options.fmax, rate * 0.45), options.reference);
  const midi = new Float64Array(n), voiced = new Uint8Array(n), loud = new Uint8Array(n);
  for (let t = 0; t < n; t++) {
    midi[t] = Number.isFinite(frame.hz[t]) ? midiOf(frame.hz[t], options.reference) : NaN;
    loud[t] = frame.level[t] >= gate ? 1 : 0;
    voiced[t] = loud[t] && frame.clarity[t] >= options.voicedClarity && Number.isFinite(midi[t]) && midi[t] <= nyquistKey ? 1 : 0;
  }
  const low = Math.floor(midiOf(options.fmin, options.reference)), high = Math.ceil(nyquistKey);
  const {path, rest: restState} = viterbi(midi, voiced, frame.clarity, low, high, options);
  check(0.9);

  const minimumFrames = Math.max(2, Math.round(options.minimumNoteMs / 1000 * perSecond));
  const candidates = [], regions = [];
  const addRegion = (first, last, kind, key = null) => regions.push({first, last, kind, key});
  for (let start = 0, t = 1; t <= n; t++) {
    if (t < n && path[t] === path[start]) continue;
    if (path[start] !== restState) {
      const pieces = [start, ...reattacks(frame.level, start, t, perSecond, minimumFrames), t];
      for (let p = 0; p + 1 < pieces.length; p++) candidates.push({first: pieces[p], last: pieces[p + 1]});
    }
    start = t;
  }
  const notes = [];
  for (const {first, last} of candidates) {
    // The held part ends where the level falls 24 dB below the note's own peak (a fading tail is not the note).
    let top = -Infinity;
    for (let t = first; t < last; t++) top = Math.max(top, frame.level[t]);
    let end = last;
    while (end - 1 > first && frame.level[end - 1] < top - 24) end--;
    const values = [];
    for (let t = first; t < end; t++) if (voiced[t]) values.push(midi[t]);
    const frames_ = end - first;
    if (frames_ < minimumFrames || values.length < 2) { if (values.length) addRegion(first, end, 'too-short', path[first]); continue; }
    const centre = median(values);
    const trim = values.length > 10 ? 2 : 0;
    const inner = values.slice(trim, values.length - trim);
    const slope = fit(inner) * perSecond;                           // semitones per second
    if (Math.abs(slope) > 6 && Math.abs(slope) * inner.length / perSecond >= 0.5) { addRegion(first, end, 'slide'); continue; }
    const cents = values.map(v => (v - centre) * 100);
    const vib = vibrato(cents, perSecond);
    const octaveFrames = values.filter(v => Math.abs(v - centre) > 9).length / values.length;
    let spread = 0;
    for (const v of values) if (Math.abs(v - centre) <= 9) spread += (v - centre) ** 2;
    const stability = Math.sqrt(spread / Math.max(1, values.length - octaveFrames * values.length)) * 100;
    if (!vib && stability > 90) { addRegion(first, end, 'unstable-pitch'); continue; }
    let level = -Infinity, clear = 0;
    for (let t = first; t < end; t++) { level = Math.max(level, frame.level[t]); clear += frame.clarity[t]; }
    notes.push({first, end, centre, stability, vibrato: vib, octaveFrames, level, clarity: clear / frames_,
      voicedShare: values.length / frames_, support: support(signal, rate, frame.times[first], frame.times[end - 1],
        options.reference * 2 ** ((centre - 69) / 12))});
  }
  // Energy above the gate that no note or region explains: no clear pitch.
  const covered = new Uint8Array(n);
  for (const item of [...notes, ...regions.map(r => ({first: r.first, end: r.last}))]) covered.fill(1, item.first, item.end);
  for (let t = 0; t < n;) {
    if (!loud[t] || covered[t] || voiced[t]) { t++; continue; }
    let u = t;
    while (u < n && loud[u] && !covered[u] && !voiced[u]) u++;
    if ((u - t) / perSecond >= 0.04) addRegion(t, u, 'no-clear-pitch');
    t = u;
  }
  check(0.95);

  // A global tuning offset (whistlers are rarely at A4 = 440 Hz) needs at least three steady notes.
  const steady = notes.filter(item => item.stability < 40 && !item.vibrato);
  const deviations = steady.map(item => item.centre - Math.round(item.centre));
  const tuning = steady.length >= 3 && Math.abs(median(deviations)) >= 0.15 ? median(deviations) : 0;
  const levels = notes.map(item => item.level), typical = median(levels);
  const time = t => t < n ? frame.times[t] : frame.times[n - 1] + frame.hop;
  const out = notes.map((item, index) => {
    // The onset moves back over a short unpitched attack (breath or consonant) directly before the pitch.
    let first = item.first;
    const floor = index ? notes[index - 1].end : 0;
    while (first - 1 >= floor && loud[first - 1] && !voiced[first - 1] && item.first - first < Math.round(0.06 * perSecond)) first--;
    const key = Math.round(item.centre - tuning);
    const deviation = (item.centre - tuning - key) * 100;
    const flags = [];
    if (Math.abs(deviation) > 35) flags.push('between-semitones');
    if (!item.vibrato && item.stability > 45) flags.push('unsteady');
    if (item.octaveFrames > 0.15) flags.push('octave');
    if (item.clarity < 0.82 || item.voicedShare < 0.7) flags.push('weak');
    if ((item.end - item.first) / perSecond < 0.1) flags.push('short');
    if (item.support !== null && item.support < 0.15) flags.push('overtones');
    const confidence = Math.max(0, Math.min(1, item.clarity * item.voicedShare * (1 - Math.min(1, item.stability / 150))
      * (flags.includes('octave') || flags.includes('overtones') ? 0.5 : 1)));
    const velocity = Math.max(30, Math.min(127, Math.round(96 + 2 * (item.level - typical))));
    return {index, onset: round(time(first), 4), offset: round(time(item.end - 1) + frame.hop / 2, 4), key,
      name: noteName(key), frequency_hz: round(options.reference * 2 ** ((item.centre - 69) / 12), 2),
      deviation_cents: round(deviation, 1), stability_cents: round(item.stability, 1), confidence: round(confidence, 3),
      velocity, ...(item.vibrato ? {vibrato: item.vibrato} : {}), flags};
  });
  for (let i = 1; i < out.length; i++) if (out[i - 1].offset > out[i].onset) out[i - 1].offset = out[i].onset;
  regions.sort((a, b) => a.first - b.first);
  const merged = [];
  const near = Math.round(0.03 * perSecond);
  for (const region of regions) {
    const last = merged.at(-1);
    // Several short pitched stretches in a row at different pitches are a slide, not separate events.
    const passing = last && region.kind === 'too-short' && ['too-short', 'slide'].includes(last.kind) && region.first - last.last <= near
      && region.key !== last.key;
    if (passing) { last.kind = 'slide'; last.last = Math.max(last.last, region.last); last.key = region.key; }
    else if (last && last.kind === region.kind && region.first - last.last <= near) last.last = Math.max(last.last, region.last);
    else merged.push({...region});
  }
  const rests = [];
  for (let i = 0; i <= out.length; i++) {
    const start = i ? out[i - 1].offset : 0, end = i < out.length ? out[i].onset : seconds;
    if (end - start >= 0.05 && (i || out.length)) rests.push({start: round(start, 4), end: round(end, 4)});
  }
  const step = Math.max(1, Math.ceil(n / 1500)), contour = [];
  for (let t = 0; t < n; t += step) {
    const pitched = [];
    let clear = 0;
    for (let u = t; u < Math.min(n, t + step); u++) { if (voiced[u]) pitched.push(midi[u]); clear = Math.max(clear, frame.clarity[u]); }
    contour.push([round(frame.times[t], 4), pitched.length ? round(median(pitched) - tuning, 3) : null, round(clear, 3)]);
  }
  progress(1);
  const result = {...base, notes: out, rests: out.length ? rests : [], contour, tuning_cents: round(tuning * 100, 1),
    regions: merged.map(r => ({start: round(time(r.first), 4), end: round(time(r.last - 1) + frame.hop / 2, 4), kind: r.kind,
      reason: describeRegion(r.kind)})),
    frame_seconds: round(frame.hop, 5), window_seconds: round(frame.window, 4), level_gate_dbfs: round(gate, 1)};
  if (!out.length) return {...result, status: 'no-melody',
    reason: 'No clear melody: the selection has sound but no stable single pitch long enough to be a note.'};
  return {...result, status: 'ok', reason: ''};
}

export const isCancelled = error => error?.name === 'Cancelled';

// A plain pitched rendering of proposed notes, for listening before anything is written: a soft additive tone with
// short attack and release at each note's pitch and relative velocity. Returns mono Float32Array samples.
export function renderNotes(notes, {sampleRate = 44100, seconds = null, transpose = 0, reference = 440} = {}) {
  const end = seconds ?? Math.max(0, ...notes.map(n => n.offset)) + 0.3;
  const out = new Float32Array(Math.max(1, Math.ceil(end * sampleRate)));
  const attack = Math.round(0.012 * sampleRate), release = Math.round(0.05 * sampleRate);
  for (const note of notes) {
    const hz = reference * 2 ** ((note.key + 12 * transpose - 69) / 12);
    const first = Math.round(note.onset * sampleRate), held = Math.max(1, Math.round((note.offset - note.onset) * sampleRate));
    const amplitude = 0.28 * ((note.velocity ?? 96) / 127);
    for (let i = 0; i < held + release && first + i < out.length; i++) {
      const envelope = Math.min(1, i / attack) * (i < held ? 1 : 1 - (i - held) / release);
      const phase = 2 * Math.PI * hz * i / sampleRate;
      out[first + i] += amplitude * envelope * (Math.sin(phase) + 0.25 * Math.sin(2 * phase) + 0.08 * Math.sin(3 * phase));
    }
  }
  return out;
}
