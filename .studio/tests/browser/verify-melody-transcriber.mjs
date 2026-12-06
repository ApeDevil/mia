// SPDX-License-Identifier: GPL-3.0-or-later
// Qualification of the on-device melody transcriber (#30) on short synthetic whistle and hum fixtures.
//   node .studio/tests/browser/verify-melody-transcriber.mjs [--json]
// Every fixture is generated here from a fixed seed: no recording, model or network is used. Cases under
// "Limits" document where the method gets things wrong; they are reported, not required to pass.
import {transcribeMelody, renderNotes, MELODY_LIMIT_SECONDS, isCancelled} from '../../mia-ui/melody-transcriber.js';

const json = process.argv.includes('--json');
let seed = 1;
const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const gaussian = () => { let s = 0; for (let i = 0; i < 6; i++) s += random(); return s - 3; };
const hz = key => 440 * 2 ** ((key - 69) / 12);

// voices: [{start, end, pitch: t => midi (t from voice start), timbre, gain (dBFS peak), attack, release, level: t => dB}]
function synth(seconds, rate, voices, {noiseDb = -70, bursts = []} = {}) {
  const out = new Float32Array(Math.round(seconds * rate));
  for (let i = 0; i < out.length; i++) out[i] = 10 ** (noiseDb / 20) * gaussian() / 1.0;
  for (const v of voices) {
    const first = Math.round(v.start * rate), last = Math.round(v.end * rate);
    const attack = (v.attack ?? 0.02) * rate, release = (v.release ?? 0.03) * rate, amp = 10 ** ((v.gain ?? -12) / 20);
    let phase = 0, jitter = 0;
    for (let i = first; i < last && i < out.length; i++) {
      const t = (i - first) / rate;
      jitter = 0.999 * jitter + 0.02 * gaussian();          // slow random pitch wander of a few cents
      const f = hz(v.pitch(t) + jitter * 0.01);
      phase += 2 * Math.PI * f / rate;
      const env = Math.min(1, (i - first) / attack, (last - i) / release) * 10 ** ((v.level?.(t) ?? 0) / 20);
      let s;
      if (v.timbre === 'hum') {
        s = 0;
        for (let k = 1; k <= 14 && k * f < rate / 2; k++) s += Math.sin(k * phase) / k ** 1.4 * (k === 2 ? 1.3 : 1);
        s *= 0.55;
      } else {
        s = Math.sin(phase) + 0.04 * Math.sin(2 * phase) + 0.05 * gaussian();   // whistle: near sine with breath
      }
      out[i] += amp * env * s;
    }
  }
  for (const b of bursts) {   // breath or consonant noise: low-passed noise burst
    let y = 0;
    for (let i = Math.round(b.start * rate); i < Math.round(b.end * rate) && i < out.length; i++) {
      y = 0.7 * y + 0.3 * gaussian();
      const t = (i - b.start * rate) / ((b.end - b.start) * rate);
      out[i] += 10 ** ((b.gain ?? -24) / 20) * Math.sin(Math.PI * t) * y;
    }
  }
  return out;
}

const held = (key) => () => key;
function sequence(keys, {start = 0.2, durations, gap = 0.08, timbre = 'whistle', gain = -12, cents = 0, rate}) {
  const voices = [], expected = [];
  let t = start;
  keys.forEach((key, i) => {
    const d = durations ? durations[i % durations.length] : 0.3;
    voices.push({start: t, end: t + d, pitch: held(key + cents / 100), timbre, gain});
    expected.push({key, onset: t, offset: t + d});
    t += d + gap;
  });
  return {voices, expected, seconds: t + 0.3};
}

function score(result, expected, tolerance = 0.06) {
  const used = new Set(), matched = [];
  for (const e of expected) {
    let best = -1;
    result.notes.forEach((n, i) => {
      if (used.has(i) || n.key !== e.key || Math.abs(n.onset - e.onset) > tolerance) return;
      if (best < 0 || Math.abs(n.onset - e.onset) < Math.abs(result.notes[best].onset - e.onset)) best = i;
    });
    if (best >= 0) { used.add(best); matched.push({e, n: result.notes[best]}); }
  }
  const onset = matched.map(m => Math.abs(m.n.onset - m.e.onset)), offset = matched.map(m => Math.abs(m.n.offset - m.e.offset));
  const max = values => values.length ? Math.max(...values) : 0;
  return {expected: expected.length, found: result.notes.length, matched: matched.length,
    extra: result.notes.length - matched.length, missed: expected.length - matched.length,
    onset_max_ms: Math.round(max(onset) * 1000), offset_max_ms: Math.round(max(offset) * 1000),
    onset_mean_ms: onset.length ? Math.round(onset.reduce((a, b) => a + b, 0) / onset.length * 1000) : 0};
}

const checks = [], limits = [];
function check(name, ok, detail) { checks.push({name, ok: Boolean(ok), detail}); }
function run(audio, rate, options) {
  const started = performance.now();
  const result = transcribeMelody(audio, rate, options);
  return {result, ms: Math.round(performance.now() - started)};
}
function melodyCase(name, spec, {rate = 48000, onsetMs = 35, offsetMs = 70, extra = {}, limit = false} = {}) {
  const audio = synth(spec.seconds, rate, spec.voices, extra);
  const {result, ms} = run(audio, rate);
  const s = score(result, spec.expected);
  const ok = s.missed === 0 && s.extra === 0 && s.onset_max_ms <= onsetMs && s.offset_max_ms <= offsetMs;
  const row = {name, rate, seconds: Math.round(spec.seconds * 100) / 100, analysis_ms: ms, ...s,
    regions: result.regions.map(r => r.kind), flagged: result.notes.filter(n => n.flags.length).length, status: result.status};
  if (limit) limits.push({...row, outcome: ok ? 'correct' : result.notes.length && result.notes.every(n => n.flags.length) ? 'flagged' : 'wrong'});
  else check(name, ok, row);
  return {result, row};
}

// ---- Required behaviour ---------------------------------------------------------------------------------------
const whistleKeys = [81, 83, 84, 86, 88, 86, 84, 93];
melodyCase('whistle melody (A5-A6, rests between notes)', sequence(whistleKeys, {durations: [0.25, 0.4, 0.3, 0.55]}));
melodyCase('whistle melody at 44.1 kHz', sequence(whistleKeys, {durations: [0.25, 0.4]}), {rate: 44100});
melodyCase('whistle melody at 22.05 kHz', sequence(whistleKeys, {durations: [0.3]}), {rate: 22050});
melodyCase('high whistle (up to C7)', sequence([91, 93, 95, 96], {durations: [0.3]}));
melodyCase('hum melody, legato (C3-C4, no rests)', sequence([48, 50, 52, 53, 55, 57, 59, 60], {timbre: 'hum', gap: 0, durations: [0.35, 0.3]}),
  {onsetMs: 45});
melodyCase('low hum (E2-B2)', sequence([40, 43, 45, 47], {timbre: 'hum', gap: 0.1, durations: [0.45]}), {onsetMs: 45});
melodyCase('repeated whistled note with short rests', sequence([84, 84, 84, 84], {gap: 0.06, durations: [0.22]}));
{
  // A hummed repeated note without silence: the level dips by 15 dB for about 50 ms between notes.
  const level = t => { const local = t % 0.4; return local > 0.35 ? -15 : 0; };
  const voices = [{start: 0.2, end: 1.4, pitch: held(55), timbre: 'hum', gain: -12, level}];
  const expected = [0, 1, 2].map(i => ({key: 55, onset: 0.2 + i * 0.4, offset: 0.2 + i * 0.4 + 0.35}));
  melodyCase('repeated hummed note without a rest (level dips)', {voices, expected, seconds: 1.7}, {onsetMs: 50, offsetMs: 90});
}
{
  const vib = (key, rate, depth) => t => key + depth / 100 * Math.sin(2 * Math.PI * rate * t);
  const spec = {seconds: 2.8, voices: [{start: 0.2, end: 1.3, pitch: vib(86, 5.5, 45), timbre: 'whistle'},
    {start: 1.5, end: 2.6, pitch: vib(57, 5, 60), timbre: 'hum'}],
  expected: [{key: 86, onset: 0.2, offset: 1.3}, {key: 57, onset: 1.5, offset: 2.6}]};
  const {result} = melodyCase('vibrato stays one note (whistle ±45, hum ±60 cents)', spec, {onsetMs: 45});
  check('vibrato is reported on both notes', result.notes.length === 2 && result.notes.every(n => n.vibrato && n.vibrato.rate_hz >= 4 && n.vibrato.rate_hz <= 6.5),
    result.notes.map(n => n.vibrato));
}
{
  // A slide: A5 held, a 250 ms glide up five semitones, then D6 held.
  const pitch = t => t < 0.4 ? 81 : t < 0.65 ? 81 + 5 * (t - 0.4) / 0.25 : 86;
  const spec = {seconds: 1.4, voices: [{start: 0.2, end: 1.25, pitch, timbre: 'whistle'}],
    expected: [{key: 81, onset: 0.2, offset: 0.6}, {key: 86, onset: 0.85, offset: 1.25}]};
  const audio = synth(spec.seconds, 48000, spec.voices);
  const {result} = run(audio, 48000);
  const s = score(result, spec.expected, 0.09);
  const slide = result.regions.find(r => r.kind === 'slide');
  const inside = result.notes.filter(n => n.onset > 0.62 && n.onset < 0.8);
  check('slide: both held notes found, no note invented in the glide, glide flagged', s.missed === 0 && !inside.length && slide &&
    slide.start < 0.8 && slide.end > 0.65, {...s, regions: result.regions, notes: result.notes.map(n => [n.name, n.onset, n.offset])});
}
{
  const audio = synth(2, 48000, [], {noiseDb: -90});
  const {result} = run(audio, 48000);
  check('silence: no notes, status silent', result.status === 'silent' && !result.notes.length, {status: result.status});
  const empty = run(new Float32Array(0), 48000).result;
  check('empty selection: no notes', !empty.notes.length && empty.status === 'silent', {status: empty.status});
}
{
  const audio = synth(2, 48000, [], {noiseDb: -22});
  const {result} = run(audio, 48000);
  check('white noise: no notes, flagged as no clear pitch', result.status === 'no-melody' && !result.notes.length &&
    result.regions.some(r => r.kind === 'no-clear-pitch'), {status: result.status, regions: result.regions.length});
}
{
  const spec = sequence([84, 86, 88], {gap: 0.35, durations: [0.3]});
  const bursts = [{start: 0.55, end: 0.8, gain: -20}, {start: 1.2, end: 1.45, gain: -20}];
  const {result, row} = melodyCase('breath bursts between whistled notes', spec, {extra: {bursts}});
  check('breath bursts are uncertain regions, never notes', result.regions.filter(r => r.kind === 'no-clear-pitch').length >= 2, row.regions);
}
{
  const spec = sequence([81, 83, 85, 86, 88], {durations: [0.35], cents: 38});
  const {result} = melodyCase('out-of-tune whistle (+38 cents throughout)', spec);
  check('global tuning offset is reported', Math.abs(result.tuning_cents - 38) <= 8, {tuning_cents: result.tuning_cents});
}
melodyCase('whistle in steady background noise (about 20 dB SNR)', sequence([79, 81, 83, 84, 86], {durations: [0.35]}), {extra: {noiseDb: -34}});
{
  // Round trip: the pitched playback of proposed notes transcribes back to the same notes.
  const spec = sequence([60, 64, 67, 72, 67], {durations: [0.3]});
  const notes = spec.expected.map((e, index) => ({...e, index, velocity: 96}));
  const audio = renderNotes(notes, {sampleRate: 44100});
  const {result} = run(audio, 44100);
  const s = score(result, spec.expected);
  check('pitched playback round trip', s.missed === 0 && s.extra === 0, s);
}
{
  let threw = null;
  try { transcribeMelody(new Float32Array(48000 * (MELODY_LIMIT_SECONDS + 1)), 48000); } catch (error) { threw = error.message; }
  check(`selection longer than ${MELODY_LIMIT_SECONDS} s is refused`, threw && /at most/.test(threw), threw);
  const audio = synth(3, 48000, sequence([84, 86], {}).voices);
  let calls = 0, cancelled = null;
  try { transcribeMelody(audio, 48000, {cancelled: () => ++calls > 3}); } catch (error) { cancelled = isCancelled(error); }
  check('cancellation stops the analysis without a result', cancelled === true, {calls});
  const progress = [];
  transcribeMelody(audio, 48000, {progress: f => progress.push(f)});
  check('progress rises to 1', progress.at(-1) === 1 && progress.every((v, i) => !i || v >= progress[i - 1]), progress.length);
}
{
  // Cost: a 30 s whistle at 48 kHz (the take limit).
  const keys = Array.from({length: 60}, (_, i) => 79 + (i * 5) % 14);
  const spec = sequence(keys, {durations: [0.35, 0.2], gap: 0.12});
  const audio = synth(Math.min(MELODY_LIMIT_SECONDS, spec.seconds), 48000, spec.voices);
  const {result, ms} = run(audio, 48000);
  const s = score(result, spec.expected.filter(e => e.offset < MELODY_LIMIT_SECONDS));
  check('30 s take: notes correct and analysis bounded', s.missed <= 1 && s.extra === 0 && ms < 15000, {...s, analysis_ms: ms, seconds: audio.length / 48000});
}

// ---- Limits (reported, not required) ---------------------------------------------------------------------------
melodyCase('limit: fast run of 50 ms notes (shorter than a note)', sequence([84, 86, 88, 89, 91, 89, 88, 86], {durations: [0.05], gap: 0}), {limit: true});
melodyCase('limit: deep vibrato ±120 cents', {seconds: 1.5, voices: [{start: 0.2, end: 1.3, pitch: t => 84 + 1.2 * Math.sin(2 * Math.PI * 5.5 * t), timbre: 'whistle'}],
  expected: [{key: 84, onset: 0.2, offset: 1.3}]}, {limit: true});
melodyCase('limit: breathy whistle at about 6 dB SNR', sequence([81, 84, 86, 88], {durations: [0.35]}), {limit: true, extra: {noiseDb: -18}});
melodyCase('limit: legato whistle, semitone steps without rests', sequence([84, 85, 86, 87, 88], {durations: [0.15], gap: 0}), {limit: true});
melodyCase('limit: quarter-tone between C6 and C♯6', sequence([84], {durations: [0.6], cents: 50}), {limit: true});
{
  // Two simultaneous whistles (out of scope: one melody line).
  const voices = [{start: 0.2, end: 1.2, pitch: held(84), timbre: 'whistle'}, {start: 0.2, end: 1.2, pitch: held(88), timbre: 'whistle'}];
  const audio = synth(1.4, 48000, voices);
  const {result} = run(audio, 48000);
  limits.push({name: 'limit: two simultaneous whistles (polyphony, out of scope)', status: result.status,
    found: result.notes.map(n => `${n.name} [${n.flags.join(', ')}]`), regions: result.regions.map(r => r.kind),
    outcome: result.notes.every(n => n.flags.length) ? 'flagged' : 'wrong'});
}

const failed = checks.filter(c => !c.ok);
if (json) console.log(JSON.stringify({checks, limits}, null, 1));
else {
  for (const c of checks) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}${c.ok ? '' : ' ' + JSON.stringify(c.detail)}`);
  console.log('\nLimits (reported, not required):');
  for (const l of limits) console.log(`  ${l.outcome.padEnd(8)} ${l.name} ${JSON.stringify(Object.fromEntries(Object.entries(l).filter(([k]) => !['name', 'outcome'].includes(k))))}`);
  console.log(`\n${checks.length - failed.length} of ${checks.length} checks passed`);
}
if (failed.length) process.exit(1);
