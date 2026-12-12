// SPDX-License-Identifier: GPL-3.0-or-later
// Cached live graph coefficients (#80): the interpreter's output is bit-identical to computing every coefficient
// every sample.
//   node verify-live-graph-cache.mjs [REFERENCE_INTERPRETER]
// Renders the synthetic programs (live-graph-programs.mjs: lead, dense and every operation with its parameters fixed
// and modulated) note by note at 48 and 44.1 kHz through each voice's life (held, released, tail, fade), sample by
// sample (step) and in blocks of uneven sizes (render), and checks
// that the SHA-256 of every case's 64-bit output equals the pinned digest, which was recorded with the interpreter
// before caching (main at 032976a). With REFERENCE_INTERPRETER (a copy of an earlier live-graph-dsp.js, for example
// `git show 032976a:.studio/mia-ui/live-graph-dsp.js > /tmp/ref.js`) it also compares every sample with it, bit for
// bit (+0 and -0 differ), and reports both interpreters' cost in ns per voice-sample on lead and dense (16 voices,
// 128-frame blocks, median of 5). `--record` prints the digests of the given interpreter instead.
import crypto from 'node:crypto';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import * as current from '../../mia-ui/live-graph-dsp.js';
import {programs, lead, dense} from './live-graph-programs.mjs';

const args = process.argv.slice(2);
const record = args.includes('--record');
const referencePath = args.find(a => !a.startsWith('--'));
const reference = referencePath ? await import(pathToFileURL(path.resolve(referencePath)).href) : null;

// Recorded with main at 032976a (before #80), `node verify-live-graph-cache.mjs --record /tmp/ref.js`.
const PINNED = {
  'lead@48000': 'df36ac751999e19c756f9598ea29ef24d586cdddd6db917905c1663c30141550',
  'lead@44100': '8bce20fc24baf55f6c76076173f0a93e75cebbc55863534c8ac2cbc83a091f30',
  'dense@48000': '5c11bab7528b7d3eb0add213e4b2885f2e1a68a739bf6915002df24336e20ada',
  'dense@44100': '78c5474d525f0de40cb9a9eae7c74bd412cd9512e0638698bd4e1a32087e8875',
  'mono-fixed@48000': '24d72dea680727d0c3f5547bce2510287500bea5fa84c95b2612402082fcf169',
  'mono-fixed@44100': 'b0b4bd17f7e36a1433465c7fb1c04ec00f743b4fae207ae7920af2676713f8ed',
  'mono-modulated@48000': 'd2249e59f158f3272873da75a47c1e60e74373ca67a2c7c74200e2187aa0ae07',
  'mono-modulated@44100': '6a1971b8c6bff2e64e6eb2abf7467e19a6b573b602f7dc62c68b0920372f2573',
  'stereo-fixed@48000': '536b170f313c42bdc540653e94d664317142925dac69920c8c47c76195e07980',
  'stereo-fixed@44100': 'e8f8c24c587b4b07fe1e5da1fe17f00053ccde53bf98434b18e2c74245f6b4a0',
  'stereo-modulated@48000': '8b33fc872bc81d0df43c637bda54af2cbcd148d825481a53dc5f989f4599ace8',
  'stereo-modulated@44100': '8999d1cc592557821052cc4ae6c4ad55ce76519ae90399b6a928ffb30af4acbb',
  'signed-zero@48000': 'f0a5a9c69c387f6d76ecab7c3c9b0a58773735e9bece4f9c0424fd3c97eda805',
  'signed-zero@44100': '30c947105490862fffedd11658ebdb6181c75a557276a401dc2201964f39d10f',
};

const NOTES = [{key: 48, velocity: 100, onset: 0, off: 0.9}, {key: 61, velocity: 64, onset: 0.13, off: 0.35},
  {key: 72, velocity: 127, onset: 0.4, off: 1.4}, {key: 93, velocity: 30, onset: 0.71, off: 0.72}];
const SECONDS = 2;

// Blocks of uneven sizes, so onsets and releases fall anywhere in a block.
const BLOCKS = [128, 37, 1, 90, 128, 5, 64];

// Each note's voice through its life, voice after voice; returns the samples as [left, right] pairs in order.
// `blocks` renders through render(gv, n) in BLOCKS, otherwise sample by sample through step(gv).
function render(dsp, program, rate, blocks = false) {
  const values = dsp.valuesOf(program), samples = [];
  for (const note of NOTES) {
    const off = Math.round((note.off - note.onset) * rate);
    const voice = dsp.createVoice(program, {values, hz: 440 * 2 ** ((note.key - 69) / 12), sampleRate: rate});
    const life = dsp.lifeOf(program, values, {offFrame: off, sampleRate: rate});
    const velocity = (note.velocity / 127) ** program.binding.velocity_curve;
    const frames = Math.min(life.end + life.fade, Math.round((SECONDS - note.onset) * rate));
    if (!blocks) { for (let f = 0; f < frames; f++) { const out = voice.step(f < off ? velocity : -1); samples.push(out[0], out[1]); } continue; }
    const gv = new Float64Array(128);
    for (let f = 0, b = 0; f < frames; b++) {
      const n = Math.min(BLOCKS[b % BLOCKS.length], frames - f);
      for (let j = 0; j < n; j++) gv[j] = f + j < off ? velocity : -1;
      voice.render(gv, n);
      for (let j = 0; j < n; j++) samples.push(voice.left[j], voice.right[j]);
      f += n;
    }
  }
  return Float64Array.from(samples);
}

const digest = data => crypto.createHash('sha256').update(new Uint8Array(data.buffer)).digest('hex');
function firstDifference(a, b) {
  if (a.length !== b.length) return {index: Math.min(a.length, b.length), reason: `length ${a.length} vs ${b.length}`};
  const x = new BigUint64Array(a.buffer), y = new BigUint64Array(b.buffer);
  let count = 0, first = null;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) { count++; first ??= {index: i, current: a[i], reference: b[i]}; }
  return count ? {count, ...first} : null;
}

const results = [], digests = {};
let failed = 0;
for (const program of programs()) for (const rate of [48000, 44100]) for (const blocks of record ? [false] : [false, true]) {
  const name = `${program.key}@${rate}`;
  const mine = render(record && reference ? reference : current, program, rate, blocks);
  const row = {name, path: blocks ? 'render (blocks)' : 'step', nodes: program.nodes.length, samples: mine.length / 2, digest: digest(mine)};
  digests[name] = row.digest;
  if (!record) {
    row.pinned = PINNED[name] === row.digest;
    if (reference) {
      const difference = firstDifference(mine, render(reference, program, rate));
      row.identical = !difference;
      if (difference) row.difference = difference;
    }
    if (!row.pinned || row.identical === false) failed++;
  }
  results.push(row);
}
if (record) { console.log(JSON.stringify(digests, null, 1)); process.exit(0); }

// Cost: 16 voices of a held chord for 4 s, rendered in 128-frame blocks as the AudioWorklet does.
function cost(dsp, program, rate = 48000, voices = 16, seconds = 4) {
  const values = dsp.valuesOf(program);
  const runs = [];
  for (let r = 0; r < 5; r++) {
    const all = Array.from({length: voices}, (_, i) => dsp.createVoice(program, {values, hz: 110 * 2 ** (i / 7), sampleRate: rate}));
    const frames = seconds * rate, block = new Float32Array(256);
    const started = process.hrtime.bigint();
    const gv = new Float64Array(128).fill(0.8);
    // A block interpreter (#80) renders 128 frames per call; an earlier one is stepped sample by sample.
    if (all[0].render) for (let at = 0; at < frames; at += 128) for (const voice of all) { voice.render(gv, 128); for (let i = 0; i < 128; i++) { block[i] += voice.left[i]; block[128 + i] += voice.right[i]; } }
    else for (let at = 0; at < frames; at += 128) for (const voice of all) for (let i = 0; i < 128; i++) { const out = voice.step(0.8); block[i] += out[0]; block[128 + i] += out[1]; }
    runs.push(Number(process.hrtime.bigint() - started) / (frames * voices));
  }
  runs.sort((a, b) => a - b);
  const ns = runs[2];
  return {ns_per_voice_sample: Number(ns.toFixed(1)), quantum_share_16_voices: Number((ns * voices * 128 / (128 / rate * 1e9)).toFixed(3))};
}
const timing = Object.fromEntries([lead(), dense()].map(p => [p.key, {current: cost(current, p), ...(reference ? {reference: cost(reference, p)} : {})}]));

console.log(JSON.stringify({checked: results.length, failed, reference: referencePath ?? null, results, timing}, null, 1));
process.exit(failed ? 1 : 0);
